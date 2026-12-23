// Offline candidate installer. The host supplies a trusted Ed25519 public key,
// never a key or a command from the signed payload itself.
import fs from 'node:fs';
import path from 'node:path';
import {createHash, verify, randomUUID} from 'node:crypto';
import {acquire} from './lease.mjs';
const digest = buf=>createHash('sha256').update(buf).digest('hex');
const ledger = 'SHA256SUMS.txt';
const check=(ok,why)=>{if(!ok)throw new Error(why)};
function validatedPath(root,rel){
  check(typeof rel==='string'&&/^(?:apps\/desktop\/(?:dist|dist-electron)\/|scripts\/|tools\/|services\/worker\/|runtime\/|core\/|licenses\/|RELEASE_MANIFEST\.json$|SHA256SUMS\.txt$)/.test(rel),'OUTSIDE_COMPONENT');
  const parts=rel.split('/');
  let at=root;
  for(const name of parts){
    check(name&&name!=='.'&&!/[:\\<>|?*"\u0000-\u001f]|[. ]$/.test(name)&&!/^(customer-data.*|backups|\.env|secrets\.vault\.json|con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name),'BAD_PATH');
    at=path.join(at,name);
    try{const stat=fs.lstatSync(at);check(!stat.isSymbolicLink()&&(stat.isDirectory()||stat.isFile()),'LINK')}
    catch(e){if(e.code!=='ENOENT')throw e}
  }
  check(at.startsWith(root+path.sep),'ROOT');
  return at;
}
// Large local weights can exceed the size of a single Buffer.
function hashFile(file) {
  const fd=fs.openSync(file,'r'), buf=Buffer.allocUnsafe(1024*1024), hash=createHash('sha256');
  try { let n; while ((n=fs.readSync(fd,buf))) hash.update(buf.subarray(0,n)); }
  finally { fs.closeSync(fd); }
  return hash.digest('hex');
}
function syncFile(file) {
  const fd=fs.openSync(file,'r+');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function parse(buf) {
  const map=new Map(), names=new Set();
  for (const line of buf.toString().trimEnd().split(/\r?\n/)) {
    const item=/^([a-f0-9]{64})  (.+)$/.exec(line);
    check(item && !names.has(item[2].toLowerCase()),'LEDGER_FORMAT');
    names.add(item[2].toLowerCase()); map.set(item[2],item[1]);
  }
  return map;
}
function durableCopy(from,to) {
  fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL);
  syncFile(to);
}
const activeJournal='.lion-update.json';
const plainFile=f=>check(fs.lstatSync(f).isFile()&&fs.lstatSync(f).nlink===1,'INVALID_JOURNAL_FILE');
function finishJournal(root,backup,state) {
  fs.renameSync(path.join(root,activeJournal),path.join(backup,state+'.json'));
}

// Caller owns the installation lease. Validate all backup bytes and destination
// hashes before recovery. A second interruption replays the same intent.
export function recoverPendingLocked(root) {
  const marker=path.join(root,activeJournal);
  if (!fs.existsSync(marker)) return false;
  plainFile(marker);
  const {id,from,to,records}=JSON.parse(fs.readFileSync(marker,'utf8'));
  check(/^\.lion-rollback-[a-f0-9-]{36}$/.test(id) && Array.isArray(records) &&
    records.length && records.at(-1).name===ledger,'INVALID_JOURNAL');
  const backup=path.join(root,id);
  check(fs.lstatSync(backup).isDirectory(),'INVALID_BACKUP');
  const oldLedger=path.join(backup,String(records.length-1));
  plainFile(oldLedger);
  check(hashFile(oldLedger)===from,'DAMAGED_BASE');
  const previous=parse(fs.readFileSync(oldLedger));
  const proposed=path.join(backup,'next-ledger');
  plainFile(proposed);
  check(hashFile(proposed)===to,'DAMAGED_PROPOSAL');
  const next=parse(fs.readFileSync(proposed));
  const paths=new Set();
  const restore=records.map(({name},index)=>{
    const dest=validatedPath(root,name), saved=path.join(backup,String(index));
    check(!paths.has(name.toLowerCase()),'DUPLICATE_RECOVERY_PATH');
    paths.add(name.toLowerCase());
    const was=name===ledger?from:previous.get(name);
    const replacement=name===ledger?to:next.get(name);
    check(was||replacement,'UNKNOWN_FILE');
    if(was){plainFile(saved);check(hashFile(saved)===was,'DAMAGED_BACKUP')}
    const current=fs.existsSync(dest)?hashFile(dest):undefined;
    check(current===was||current===replacement,'RECOVERY_LOCAL_CHANGE');
    return {dest,saved,was,current};
  });
  for(const {dest,saved,was,current}of restore){
    if (current===was)continue;
    if(was){
      const temp=path.join(backup,'restore-'+randomUUID());
      durableCopy(saved,temp);
      fs.renameSync(temp,dest);
      check(hashFile(dest)===was,'RECOVERY_DIGEST');
    }else fs.renameSync(dest,path.join(backup,'rejected-'+randomUUID()));
  }
  check(hashFile(path.join(root,ledger))===from,'RECOVERY_LEDGER');
  finishJournal(root,backup,'rolled-back');
  return {from,to,backup,restored:restore.filter(x=>x.current!==x.was).length};
}
export async function recoverPending(root) {
  root=fs.realpathSync(root);
  const release=await acquire(path.join(root,'.operation-lock'));
  try { return recoverPendingLocked(root); } finally { await release(); }
}

export async function applyCandidate({root,work,body,signature,trustedKey,fetchRange,health,beforeCommit}){
  check(trustedKey?.asymmetricKeyType==='ed25519'&&verify(null,body,trustedKey,signature),'BAD_SIGNATURE');
  const data=JSON.parse(body);
  check(data.channel==='internal-review'&&data.schema===1&&data.migration==='none'&&Array.isArray(data.delta)&&data.delta.length>0,'CHANNEL');
  root=fs.realpathSync(root);work=fs.realpathSync(work);
  check(path.parse(root).root===path.parse(work).root&&root!==work&&!work.startsWith(root+path.sep)&&!root.startsWith(work+path.sep),'WORK');
  const release=await acquire(path.join(root,'.operation-lock'));
  const partial=path.join(work,digest(body));
  let pending=false;
  try{
    recoverPendingLocked(root);
    const current=validatedPath(root,ledger);
    check(hashFile(current)===data.from,'BASE_CHANGED');
    const old=parse(fs.readFileSync(current));
    const names=new Set();
    let size=0,resumed=0;
    for(const c of data.delta){
      const target=validatedPath(root,c.path);
      check(c.path.toLowerCase()!=='core/release-trust.json','TRUST_ANCHOR');
      check(!names.has(c.path.toLowerCase())&&Number.isSafeInteger(c.bytes)&&c.bytes>=0&&/^[a-f0-9]{64}$/.test(c.sha),'ENTRY');
      names.add(c.path.toLowerCase());size+=c.bytes;
      if (fs.existsSync(target)) check(fs.lstatSync(target).isFile(),'NOT_FILE');
      if(c.path!==ledger)check(old.has(c.path)?hashFile(target)===old.get(c.path):!fs.existsSync(target),'LOCAL_CHANGE');
    }
    check(data.delta.at(-1).path===ledger&&data.delta.at(-1).sha===data.to,'NO_LEDGER');
    const capacity=fs.statfsSync(root);
    check(capacity.bavail*capacity.bsize>2*size+16*1024*1024,'SPACE');
    if(!fs.existsSync(partial))fs.mkdirSync(partial);
    check(!fs.lstatSync(partial).isSymbolicLink(),'LINK');
    for(const [i,c] of data.delta.entries()){
      const stage=path.join(partial,String(i));
      if(!fs.existsSync(stage))fs.writeFileSync(stage,'',{flag:'wx'});
      const info=fs.lstatSync(stage);
      check(info.isFile()&&info.nlink===1&&info.size<=c.bytes,'PARTIAL');
      resumed+=info.size;
      let offset=info.size;
      while(offset<c.bytes){
        const piece=await fetchRange(c.path,offset,Math.min(c.bytes-offset,1024*1024));
        check(Buffer.isBuffer(piece)&&piece.length&&offset+piece.length<=c.bytes,'PARTIAL_READ');
        fs.appendFileSync(stage,piece);offset+=piece.length;
      }
      if(hashFile(stage)!==c.sha){fs.renameSync(stage,stage+'.bad-'+randomUUID());throw Error('BAD_DIGEST')}
      syncFile(stage);
    }
    const next=parse(fs.readFileSync(path.join(partial,String(data.delta.length-1))));
    for(const c of data.delta.slice(0,-1))check(next.get(c.path)===c.sha,'LEDGER_ENTRY');
    for(const [rel,h]of next)check(h===old.get(rel)||data.delta.some(d=>d.path===rel&&d.sha===h),'MISSING_DELTA');
    for(const rel of old.keys())if(!next.has(rel)){
      check(/^apps\/desktop\/dist(?:-electron)?\//.test(rel),'PROTECTED_REMOVAL');
      check(hashFile(validatedPath(root,rel))===old.get(rel),'LOCAL_CHANGE');
    }
    if(beforeCommit)await beforeCommit(root);
    const retired=[...old.keys()].filter(p=>!next.has(p));
    const records=[...retired,...data.delta.map(c=>c.path)].map(name=>({name}));
    check(new Set(records.map(r=>r.name.toLowerCase())).size===records.length,'CASE_ALIAS');
    const previousBytes=records.reduce((n,{name})=>n+((old.has(name)||name===ledger)?fs.statSync(validatedPath(root,name)).size:0),0);
    const available=fs.statfsSync(root);
    check(available.bavail*available.bsize>2*previousBytes+data.delta.at(-1).bytes+16*1024*1024,'BACKUP_SPACE');
    const id='.lion-rollback-'+randomUUID(), backup=path.join(root,id);
    fs.mkdirSync(backup);
    fs.writeFileSync(path.join(backup,'manifest.json'),body,{flag:'wx',flush:true});
    durableCopy(path.join(partial,String(data.delta.length-1)),path.join(backup,'next-ledger'));
    for(const [index,{name}] of records.entries()){
      const dest=validatedPath(root,name), saved=path.join(backup,String(index));
      const expected=name===ledger?data.from:old.get(name);
      if(expected){
        durableCopy(dest,saved);
        check(hashFile(saved)===expected,'BACKUP_CHANGED');
      }else check(!fs.existsSync(dest),'LOCAL_CHANGE');
    }
    const intent=path.join(backup,'intent.json');
    fs.writeFileSync(intent,JSON.stringify({id,from:data.from,to:data.to,records}),{flag:'wx',flush:true});
    fs.renameSync(intent,path.join(root,activeJournal));
    pending=true;
    // The validated checksum ledger is replaced last. No running client is
    // allowed to view the in-progress version while this operation owns its lease.
    for(const [i,c]of data.delta.entries()){
      if(c.path===ledger){
        for(const name of retired)fs.renameSync(validatedPath(root,name),path.join(backup,'retired-'+randomUUID()));
      }
      const dest=validatedPath(root,c.path);
      fs.mkdirSync(path.dirname(dest),{recursive:true});
      fs.renameSync(path.join(partial,String(i)),dest);
      check(hashFile(dest)===c.sha,'POST_COPY');
    }
    check(await health(root),'HEALTH');
    finishJournal(root,backup,'committed');
    pending=false;
    return {from:data.from,to:data.to,bytes:size,resumed,files:data.delta.length,backup};
  }catch(e){
    if (pending) recoverPendingLocked(root);
    throw e;
  }finally{await release()}
}

// Offline files are inert bytes in manifest order. A public key can only be
// provided by the host's trusted configuration, never by this folder.
export async function applyOffline({root,work,directory,trustedKey,health,beforeCommit}){
  const base=fs.realpathSync(directory);
  const read=name=>{
    const p=path.join(base,name);plainFile(p);
    return fs.readFileSync(p);
  };
  const body=read('manifest.json'),signature=read('signature.ed25519');
  let files;
  return applyCandidate({root,work,body,signature,trustedKey,health,beforeCommit,fetchRange:async(name,offset,bytes)=>{
    files??=new Map(JSON.parse(body).delta.map(({path},i)=>[path,String(i)]));
    const p=path.join(base,files.get(name));plainFile(p);
    const fd=fs.openSync(p,'r'), data=Buffer.alloc(bytes);
    try {check(fs.readSync(fd,data,0,bytes,offset)===bytes,'OFFLINE_READ');return data;}
    finally {fs.closeSync(fd);}
  }});
}
