// Trusted local media only. The source release runs from outside the destination.
import fs from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
// Windows scanners may briefly hold files after the staged health check.
async function moveFolder(source, destination){
 for(const ms of [0,250,500,1000,2000,3000,5000]){
   if(ms)await delay(ms);
   plain(source);
   check(!fs.existsSync(destination),'目标文件夹已经存在。请保留现有资料并核对安装位置。');
   try{fs.renameSync(source,destination);return}
   catch(e){
     if(ms===5000||!['EPERM','EBUSY','EACCES'].includes(e.code))throw e
   }
 }
}
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {acquire} from './lease.mjs';
const file='SHA256SUMS.txt';
const get=p=>fs.readFileSync(p,'utf8');
// Copy only ordinary file content into a new private staging tree. Do not import
// filesystem metadata, alternate streams or links. The caller checks the digest.
function copyNew(src,dest){
 const input=fs.openSync(src,'r');
 try{
   const output=fs.openSync(dest,'wx');
   try{
     const size=fs.fstatSync(input).size;
     const buf=Buffer.allocUnsafe(Math.min(1024*1024,size||1));
     let n,total=0;
     while((n=fs.readSync(input,buf,0,buf.length,null))>0){
       for(let off=0;off<n;){
         const written=fs.writeSync(output,buf,off,n-off);
         check(written>0);off+=written;
       }
       total+=n;
     }
     check(total===size);
   }finally{fs.closeSync(output)}
 }finally{fs.closeSync(input)}
}
function sha(p){
 const hash=createHash('sha256'),fd=fs.openSync(p,'r'),buf=Buffer.allocUnsafe(Math.min(1024*1024,fs.fstatSync(fd).size||1));
 try{let n;while((n=fs.readSync(fd,buf,0,buf.length,null))>0)hash.update(buf.subarray(0,n));return hash.digest('hex')}finally{fs.closeSync(fd)}
}
const check=(ok,message='检查未通过，未覆盖旧版。')=>{if(!ok)throw Error(message)};
function plain(f){
 const st=fs.lstatSync(f);
 check(!st.isSymbolicLink()&&fs.realpathSync.native(f)===f&&(st.isDirectory()||st.isFile()&&st.nlink===1));
 return st
}
function inventory(base){
 const rows=new Map();
 for(const line of get(path.join(base,file)).trimEnd().split(/\r?\n/)){
   const n=line.slice(66);
   check(/^[0-9a-f]{64}  /.test(line)&&!/[\\:]/.test(n)&&!n.split('/').some(x=>!x||x==='..'||x==='.')&&!/^(?:customer-data|backups|\.)/i.test(n)&&!rows.has(n));
   rows.set(n,line.slice(0,64))
 }
 return rows
}
function verifyDB(p){
 const db=new DatabaseSync(p,{readOnly:true});
 try{
   check(db.prepare('PRAGMA user_version').get().user_version===13);
   check(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok'&&!db.prepare('PRAGMA foreign_key_check').all().length);
   return db.prepare('select count(*) n from asset').get().n
 }finally{db.close()}
}
function files(dir,base=dir){
 let out=[];
 for(const item of fs.readdirSync(dir)){
   const f=path.join(dir,item);
   const n=path.relative(base,f).split(path.sep).join('/');
   if(/^customer-data\/(?:acceptance|tmp|cache|logs)$/.test(n)||/^customer-data\/profile\/.*\/INetCache$/i.test(n))continue;
   if(plain(f).isDirectory())out.push(...files(f,base));else out.push(f)
 }
 return out
}
export async function upgrade(root,from,pin){
 const target=path.resolve(from),parent=path.dirname(target);
 check(pin&&/^[a-f0-9]{64}$/.test(pin)&&sha(path.join(root,file))===pin,'需要由服务人员核对新版本摘要。');
 check(path.isAbsolute(from)&&!target.startsWith('\\\\')&&parent!==target&&![root,target].some((p,i)=>[target,root][i].toLowerCase().startsWith(p.toLowerCase()+path.sep))&&target.toLowerCase()!==root.toLowerCase());
 plain(root);plain(parent);
 const suffix=path.basename(target),work=path.join(parent,'.'+suffix+'.pending'),retained=path.join(parent,'.'+suffix+'.rollback');
 const gate=await acquire(path.join(parent,'.'+suffix+'.upgrade'));
 try{
   if(!fs.existsSync(target)&&fs.existsSync(retained)){
     plain(retained);check(sha(path.join(retained,file))==='710a3465865b8b285ba7cc9fb9dfa22fc4791bcae7b697a637fa033ea9eb55b7');
     await moveFolder(retained,target);return {restored:true}
   }
   plain(target);
   check(!fs.existsSync(retained),'已保留回退副本，请核对安装状态。');
   const release=inventory(root),old=inventory(target);
   check(sha(path.join(target,file))==='710a3465865b8b285ba7cc9fb9dfa22fc4791bcae7b697a637fa033ea9eb55b7','仅支持从完整的 rc142 升级。');
   const releaseSize=Array.from(release.keys()).reduce((a,n)=>a+plain(path.join(root,n)).size,0);
   const disk=fs.statfsSync(parent);
   check(disk.bsize*disk.bavail>releaseSize+2147483648,'磁盘空间不足，请保留完整副本所需空间。');
   const unlock=await acquire(path.join(target,'.operation-lock'));
   let switched=false;
   try{
    check(!fs.existsSync(path.join(target,'.lion-update.json')));
    const report={source:'V14-rc142-customer',digest:pin,reused:0,replaced:0,personalFiles:0,dataBytes:0,retained,unknown:[],removed:[...old.keys()].filter(n=>!release.has(n))};
    const personal=[];
    for(const f of files(target)){
      const n=path.relative(target,f).replaceAll('\\','/');
      if(/^(customer-data|backups)\//.test(n)){
       if(!/^customer-data\/(?:acceptance|cache|tmp|logs)\//.test(n)&&!/^customer-data\/data\/works\.db-(?:wal|shm)$/.test(n)){personal.push(n);report.dataBytes+=fs.statSync(f).size}
      }else if(!old.has(n)&&![file,'.operation-lock'].includes(n))report.unknown.push(n)
    }
    check(disk.bsize*disk.bavail>releaseSize+report.dataBytes+2147483648,'请先腾出数据副本和安装所需空间。');
    if(fs.existsSync(work)){plain(work);fs.renameSync(work,work+'-incomplete-'+randomUUID())}
    fs.mkdirSync(work);
    for(const [n,digest] of release){
      const src=path.join(old.get(n)===digest?target:root,n),dest=path.join(work,n);
      plain(src);fs.mkdirSync(path.dirname(dest),{recursive:true});
      copyNew(src,dest);check(sha(dest)===digest);
      if(old.get(n)===digest)report.reused++;else report.replaced++
    }
    copyNew(path.join(root,file),path.join(work,file));check(sha(path.join(work,file))===pin);
    for(const n of personal){
      const a=path.join(target,n),b=path.join(work,n);
      fs.mkdirSync(path.dirname(b),{recursive:true});
      if(n==='customer-data/data/works.db'){
        const db=new DatabaseSync(a,{readOnly:true});
        try{db.prepare('VACUUM INTO ?').run(b)}finally{db.close()}
        report.assets=verifyDB(b);check(report.assets===verifyDB(a))
      }else{copyNew(a,b);check(sha(a)===sha(b))}
      report.personalFiles++
    }
    const run=spawnSync(path.join(work,'runtime/node/node.exe'),['scripts/portable.mjs','verify'],{cwd:work,windowsHide:true,timeout:600000,encoding:'utf8'});
    check(run.status===0,'新版检查未通过。原版和作品仍保留。');
    report.health=JSON.parse(run.stdout).runtimeImportsPassed;
    check(report.health&&sha(path.join(target,file))==='710a3465865b8b285ba7cc9fb9dfa22fc4791bcae7b697a637fa033ea9eb55b7');
    await moveFolder(target,retained);switched=true;
    try{await moveFolder(work,target)}catch(e){await moveFolder(retained,target);switched=false;throw e}
    return report
   }finally{
     if(switched)fs.unlinkSync(path.join(retained,'.operation-lock'));else await unlock()
   }
 }finally{await gate()}
}

