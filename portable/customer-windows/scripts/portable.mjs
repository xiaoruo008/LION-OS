import { copyFile, cp, lstat, mkdir, readFile, readdir, rename, statfs, unlink, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { existsSync, createReadStream } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID, createPublicKey } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { acquire } from './lease.mjs';
import { recoverPending, recoverPendingLocked, applyOffline } from './component-update.mjs';
import { root, data, stack, python, electron, ffmpeg, hermes, windows, nvencCompatibility, deploymentEnv } from './portable-env.mjs';

const [, , command = 'start', ...options] = process.argv;
const customerDb = path.join(data, 'data', 'works.db');
const backupRoot = path.join(root, 'backups');
const lockPath = path.join(root, '.operation-lock');
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8);
const checksum = async file => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
};
const isInside = (parent, child) => {
  const relative = path.relative(parent, child);
  return !!relative && !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative);
};
async function checkPlainTree(target) {
  const info = await lstat(target);
  if (info.isSymbolicLink()) throw new Error(`Junctions and symbolic links are unsupported in this operation: ${target}`);
  if (!info.isDirectory()) return;
  for (const entry of await readdir(target)) await checkPlainTree(path.join(target, entry));
}

async function readLedger() {
  const raw = await readFile(path.join(root, 'SHA256SUMS.txt'), 'utf8');
  const entries = new Map();
  for (const line of raw.split(/\r?\n/).filter(Boolean)) {
    const match = /^([0-9a-f]{64})  (.+)$/.exec(line);
    if (!match) throw new Error('Malformed distribution checksum');
    const file = path.resolve(root, match[2]);
    if (!isInside(root, file)) throw new Error('Checksum target outside this folder');
    const rel = path.relative(root, file).replaceAll('\\', '/');
    if (entries.has(rel)) throw new Error('Duplicate checksum target');
    entries.set(rel, match[1]);
  }
  if (entries.size < 30) throw new Error('Incomplete distribution checksum list');
  return entries;
}

async function verifyFiles() {
  const entries = await readLedger();
  for (const [rel, sha256] of entries) {
    const file = path.resolve(root, rel);
    await checkPlainTree(file);
    if (sha256 !== await checksum(file)) throw new Error(`Integrity mismatch: ${rel}`);
  }
  return entries.size;
}

// Check the root and every descendant, including parent directories of missing files.
async function regularFileAt(base, rel) {
  let file = base;
  const parts = rel.split('/');
  for (const part of ['', ...parts]) {
    file = path.join(file, part);
    const info = await lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
    if (!info) return false;
    if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) throw new Error('Repair must use plain directories and files');
    if (file === path.join(base, rel) && !info.isFile()) throw new Error(`Repair target is not a file: ${rel}`);
  }
  return true;
}

async function repairFrom(source, selected) {
  const origin = path.resolve(source);
  if (origin.toLowerCase() === root.toLowerCase() || isInside(root, origin) || isInside(origin, root)) {
    throw new Error('Repair source must be a separate local installation');
  }
  const ledger = await readLedger();
  const repaired = [];
  // These shipped modules share a prefix with private storage. Only ledger-pinned paths qualify.
  const shippedModules = new Set([
    'runtime/hermes/agent/hermes_cli/secrets_cli.py',
    'runtime/hermes/agent/hermes_cli/subcommands/secrets.py',
    'runtime/hermes/agent/plugin-catalog/secretshield.yaml',
    'runtime/hermes/python/Lib/secrets.py',
    'runtime/local-stack/python/Lib/site-packages/Cryptodome/Protocol/SecretSharing.py',
    'runtime/local-stack/python/Lib/site-packages/Cryptodome/Protocol/SecretSharing.pyi',
  ]);
  const requested = [...new Set(selected.length ? selected : ledger.keys())];
  for (const rel of requested) {
    if (!ledger.has(rel) || !distributedPath(rel) ||
        /(?:^|\/)(?:profile|\.env(?:\.[^/]*)?)(?:\/|$)/i.test(rel) ||
        (/(?:^|\/)secrets[^/]*(?:\/|$)/i.test(rel) && !shippedModules.has(rel))) {
      throw new Error(`Repair may only restore distributed files: ${rel}`);
    }
  }
  for (const rel of requested) {
    const target = path.join(root, rel);
    const targetExists = await regularFileAt(root, rel);
    const expected = ledger.get(rel);
    if (targetExists && await checksum(target) === expected) continue;
    if (!await regularFileAt(origin, rel) || await checksum(path.join(origin, rel)) !== expected) {
      throw new Error(`Repair source does not match this installation: ${rel}`);
    }
    const pending = `${target}.repair-${randomUUID()}`;
    const retained = targetExists ? `${target}.before-repair-${randomUUID()}` : null;
    await mkdir(path.dirname(target), { recursive: true });
    await regularFileAt(root, rel);
    try {
      await copyFile(path.join(origin, rel), pending, constants.COPYFILE_EXCL);
      if (await checksum(pending) !== expected) throw new Error(`Repair source changed: ${rel}`);
      if (retained) await copyFile(target, retained, constants.COPYFILE_EXCL);
      await rename(pending, target);
      repaired.push({ file: rel, retained });
    } finally {
      await unlink(pending).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  }
  return { repaired, checkedFiles: selected.length ? new Set(selected).size : ledger.size };
}

function distributedPath(rel) {
  if (/(?:^|\/)(?:customer-data[^/]*|backups|\.codex|\.workbuddy|\.openadapt|\.env|local\.env|auth\.json|secrets\.vault\.json)(?:\/|$)/i.test(rel) ||
      /(?:^|\/)Cookies(?:-journal)?$/i.test(rel) ||
      /\.(?:sqlite3?|db|pfx|key)(?:-wal|-shm)?$/i.test(rel) || rel.includes(':')) return false;
  return /^(?:apps\/desktop\/|core\/|licenses\/|runtime\/|scripts\/|services\/worker\/|tools\/)/.test(rel) ||
    /^(?:(?:START(?:_COMFYUI)?|ACCEPT|DEPLOY|VERIFY|REPAIR|BACKUP|RESTORE|UPDATE)(?:_LIONOS)?\.cmd|[A-Z_]+\.(?:json|md|csv))$/.test(rel);
}

// Retry transient Windows access failures only before any staged file exists.
async function stageExclusive(from,to) {
  for(let attempt=0;;attempt++){
    try { return await copyFile(from,to,constants.COPYFILE_EXCL); }
    catch(error) {
      if(process.platform!=='win32'||attempt>=3||existsSync(to)||!['EACCES','EPERM','EBUSY'].includes(error.code))throw error;
      await new Promise(resolve=>setTimeout(resolve,200*2**attempt));
    }
  }
}

async function deployTo(argument, expectedLedger, preflight) {
  let destination = argument;
  if (!destination) {
    const { createInterface } = await import('node:readline/promises');
    const prompt = createInterface({ input:process.stdin,output:process.stdout });
    try { destination=(await prompt.question('请输入新运行目录的完整路径（留空取消）: ')).trim().replace(/^"|"$/g,''); }
    finally { prompt.close(); }
    if (!destination) return { canceled:true };
  }
  if (!/^[a-z]:[\\/]/i.test(destination)) throw new Error('Use an absolute local drive path for deployment.');
  const target = path.resolve(destination);
  if (target.toLowerCase()===root.toLowerCase() || isInside(root,target) || isInside(target,root) || target===path.parse(target).root) {
    throw new Error('Deployment target must be separate from the source folder.');
  }
  const ledgerPath = path.join(root,'SHA256SUMS.txt');
  const ledgerSha256 = await checksum(ledgerPath);
  if (expectedLedger && ledgerSha256!==expectedLedger) throw new Error('The selected distribution manifest does not match the approved fingerprint.');
  const entries = await readLedger();
  let bytes = 0;
  for (const [rel] of entries) {
    if (!distributedPath(rel)) throw new Error(`A distribution entry is excluded by the deployment policy: ${rel}`);
    if (!await regularFileAt(root,rel)) throw new Error(`The required source file is missing: ${rel}`);
    if (/\.pem$/i.test(rel) && /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(await readFile(path.join(root,rel),'utf8'))) {
      throw new Error(`A private key may not be included in a distribution: ${rel}`);
    }
    bytes += (await lstat(path.join(root,rel))).size;
  }
  if (existsSync(target)) {
    if (!await regularFileAt(target,'SHA256SUMS.txt') || await checksum(path.join(target,'SHA256SUMS.txt'))!==ledgerSha256) {
      throw new Error('The target already exists. Select a new folder to preserve its data.');
    }
    for (const [rel,sha] of entries) {
      if (!await regularFileAt(target,rel) || await checksum(path.join(target,rel))!==sha) throw new Error(`Existing deployment needs Repair: ${rel}`);
    }
    return { destination:target, alreadyInstalled:true, files:entries.size, ledgerSha256 };
  }
  const parent = path.dirname(target);
  const parentInfo = await lstat(parent);
  if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink()) throw new Error('Deployment parent must be an existing plain directory.');
  const disk = await statfs(parent);
  if (disk.bavail * disk.bsize < bytes + 2 * 1024 ** 3) throw new Error('Not enough free space for this distribution and a first-start data reserve.');
  if (preflight) return { destination:target, files:entries.size, bytes, ledgerSha256, customerDataCopied:false, preflight:true };
  const staged = path.join(parent,path.basename(target)+'.deploy-'+randomUUID());
  await mkdir(staged);
  for (const [rel,sha] of entries) {
    const destinationFile = path.join(staged,rel);
    await mkdir(path.dirname(destinationFile),{recursive:true});
    await stageExclusive(path.join(root,rel),destinationFile);
    if (await checksum(destinationFile)!==sha) throw new Error(`Distribution integrity mismatch: ${rel}. Staged copy retained at ${staged}`);
  }
  await stageExclusive(ledgerPath,path.join(staged,'SHA256SUMS.txt'));
  if (await checksum(path.join(staged,'SHA256SUMS.txt'))!==ledgerSha256) throw new Error('Distribution manifest changed during deployment.');
  // Windows scanners can briefly hold the fully copied directory open.
  for (let attempt = 0; ; attempt++) {
    if (existsSync(target)) throw new Error(`A target folder appeared during deployment. Staged copy retained at ${staged}`);
    try {
      await rename(staged,target);
      break;
    } catch (error) {
      if (process.platform !== 'win32' || attempt === 2 || !['EACCES','EPERM','EBUSY'].includes(error.code)) {
        throw new Error(`Cannot publish the verified deployment. Staged copy retained at ${staged}. ${error.message}`, { cause:error });
      }
      await delay(attempt === 0 ? 500 : 1500);
    }
  }
  return { destination:target, start:path.join(target,'START_LIONOS.cmd'), files:entries.size, bytes, ledgerSha256, customerDataCopied:false };
}

function databaseIntegrity(database) {
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').all();
    const fk = db.prepare('PRAGMA foreign_key_check').all();
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok' || fk.length) {
      throw new Error(`Database integrity failed: ${database}`);
    }
    return { schema: db.prepare('PRAGMA user_version').get().user_version, integrity: 'ok' };
  } finally { db.close(); }
}

function snapshot(from, to) {
  const source = new DatabaseSync(from, { readOnly: true });
  try { source.prepare('VACUUM INTO ?').run(to); } finally { source.close(); }
  return databaseIntegrity(to);
}

function probe(file, args, timeout = 12000) {
  return spawnSync(file, args, {
    encoding: 'utf8', env: { ...deploymentEnv(), CUDA_CACHE_DISABLE: '1' },
    timeout, windowsHide: true, maxBuffer: 2 * 1024 * 1024,
  });
}

async function hardware() {
  const disk = await statfs(root);
  const gpu = probe(path.join(windows, 'System32', 'nvidia-smi.exe'), [
    '--query-gpu=name,memory.total,memory.free,driver_version', '--format=csv,noheader,nounits',
  ]);
  const isMac = process.platform === 'darwin';
  const ffmpegExe = isMac ? (process.env.LION_FFMPEG || '/opt/homebrew/bin/ffmpeg') : path.join(ffmpeg, 'ffmpeg.exe');
  const hwaccels = probe(ffmpegExe, ['-hide_banner', '-hwaccels']);
  const source = ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=640x360:r=24:d=0.25'];
  const encode = (bin, codec) => probe(bin, [...source, '-c:v', codec, '-f', 'null', '-']).status === 0;
  const primaryNvenc = gpu.status === 0 && encode(ffmpegExe, 'h264_nvenc');
  const legacyNvenc = !primaryNvenc && gpu.status === 0 && existsSync(nvencCompatibility) && encode(nvencCompatibility, 'h264_nvenc');
  const networkPresent = Object.values(os.networkInterfaces()).some(v=>v?.some(x=>!x.internal));
  const appleSilicon = isMac && os.arch()==='arm64';
  const availableWeights = [];
  for (const group of ['llm','vlm','embedding','asr']) {
    const dir=path.join(stack,'models',group);
    for (const item of await readdir(dir,{withFileTypes:true}).catch(()=>[])) {
      if ((item.isFile() && /\.gguf$/i.test(item.name)) || (group==='asr' && item.isDirectory() && existsSync(path.join(dir,item.name,'model.bin')))) {
        availableWeights.push({group,name:item.name});
      }
    }
  }
  return {
    platform: process.platform, windows:process.platform==='win32'?os.release():null, osVersion:os.release(), architecture: os.arch(),
    logicalCpus: os.availableParallelism(), cpu: os.cpus()[0]?.model, memoryBytes: os.totalmem(), freeMemoryBytes: os.freemem(),
    network: { externalInterfacePresent:networkPresent, offlineRequested:options.includes('--offline'), providerConnectivity:'UNVERIFIED' },
    availableWeights, appleSilicon, videoToolboxEncode:isMac?encode(ffmpegExe,'h264_videotoolbox'):null,
    appleInference: appleSilicon?'UNVERIFIED':'NOT_APPLICABLE',
    freeDiskBytes: disk.bsize * disk.bavail,
    nvidia: gpu.status === 0 ? gpu.stdout.trim().split(/\r?\n/).map(line => {
      const [name, total, free, driver] = line.split(',').map(value => value.trim());
      return { name, totalMiB: Number(total), freeMiB: Number(free), driver };
    }) : [],
    ffmpegAcceleration: (hwaccels.stdout ?? '').split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.endsWith(':')),
    ffmpegNvencActualEncode: primaryNvenc || legacyNvenc,
    nvencExecutable: primaryNvenc ? ffmpegExe : legacyNvenc ? nvencCompatibility : null,
    ffmpegCpuActualEncode: encode(ffmpegExe, 'libx264'),
  };
}

async function prepareData() {
  for (const relative of [
    'data', 'assets', 'logs', 'tmp', 'cache', 'analysis', 'render', 'hermes', 'profile/Local', 'profile/Roaming',
    'profile/Desktop', 'profile/Documents', 'profile/Downloads', 'profile/Pictures', 'profile/Videos', 'profile/Music',
  ]) await mkdir(path.join(data, relative), { recursive: true });
  const hermesConfig = path.join(data, 'hermes', 'config.yaml');
  try {
    await writeFile(hermesConfig, 'gateway:\n  unmanaged_idle_exit_seconds: 20\n', { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}

const dataDirectories = ['assets', 'analysis', 'render', 'workflows', 'exports', path.join('hermes', 'sessions')];
async function waitForHermesExit() {
  const home = path.join(data, 'hermes');
  const receiptPath = path.join(home, 'gateway.pid');
  const deadline = Date.now() + 42000;
  while (existsSync(receiptPath)) {
    let receipt;
    try { receipt = JSON.parse(await readFile(receiptPath, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    if (!Number.isSafeInteger(receipt.pid) || receipt.pid < 1 || path.resolve(receipt.hermes_home ?? '') !== home) return;
    try { process.kill(receipt.pid, 0); } catch (state) {
      if (state.code === 'ESRCH') return;
      throw state;
    }
    if (Date.now() >= deadline) throw new Error('Hermes is finishing an isolated session. Retry maintenance when it has stopped.');
    await delay(800);
  }
}
async function copyContents(from, to) {
  for (const relative of dataDirectories) {
    const source = path.join(from, relative);
    if (!existsSync(source)) continue;
    await checkPlainTree(source);
    await mkdir(path.dirname(path.join(to, relative)), { recursive: true });
    await cp(source, path.join(to, relative), { recursive: true, errorOnExist: true, force: false });
  }
}

// Profile caches and acceptance sandboxes may contain Windows-protected junctions.
// Never traverse them. Validate the database path, session root and every copied tree.
async function checkCustomerRoots() {
  for (const target of [data, path.dirname(customerDb), path.join(data, 'hermes')]) {
    const info = await lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
    if (info && (!info.isDirectory() || info.isSymbolicLink())) throw Error('Customer storage must be a plain directory');
  }
  if (existsSync(customerDb)) await checkPlainTree(customerDb);
}

async function backup() {
  if (!existsSync(customerDb)) throw new Error('Start LION OS once before backing up.');
  await checkCustomerRoots();
  await waitForHermesExit();
  const label = stamp();
  await mkdir(backupRoot, { recursive: true });
  await checkPlainTree(backupRoot);
  const pending = path.join(backupRoot, '.incomplete-' + label);
  const destination = path.join(backupRoot, label);
  await mkdir(path.join(pending, 'data'), { recursive: true });
  const database = path.join(pending, 'data', 'works.db');
  const facts = snapshot(customerDb, database);
  await copyContents(data, pending);
  const files = [];
  const collect = async directory => {
    for (const ent of await readdir(directory, { withFileTypes: true })) {
      const target = path.join(directory, ent.name);
      if (ent.isDirectory()) await collect(target);
      else if (ent.isFile()) files.push({ path: path.relative(pending, target).replaceAll('\\', '/'), sha256: await checksum(target) });
    }
  };
  await collect(pending);
  await writeFile(path.join(pending, 'snapshot.json'), JSON.stringify({ createdAt: new Date().toISOString(), credentialsIncluded: false, ...facts, files }, null, 2), { flag: 'wx' });
  await rename(pending, destination);
  return { backup: destination, ...facts, files: files.length };
}

async function restore() {
  const chosen = options.find(arg => !arg.startsWith('--'));
  if (!chosen || !/^[0-9]{4}-[0-9TZA-Za-z-]+$/.test(chosen)) {
    const candidates = (await readdir(backupRoot, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    })).filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => entry.name).sort().reverse();
    console.log('Backups available:', candidates.join('\n') || 'none');
    if (!candidates.length) throw new Error('Create a backup before restoring.');
    const { createInterface } = await import('node:readline/promises');
    const input = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const response = (await input.question('Type the full backup name above to restore it, or Enter to cancel: ')).trim();
      if (!response) return { cancelled: true };
      if (!candidates.includes(response)) throw new Error('Unknown backup name.');
      options.unshift(response);
    } finally { input.close(); }
    return restore();
  }
  const source = path.resolve(backupRoot, chosen);
  if (!isInside(backupRoot, source)) throw new Error('Backup outside this installation.');
  if (options.includes('--non-interactive') && !options.includes('--confirmed')) throw new Error('Restore confirmation required.');
  if (existsSync(data)) await checkCustomerRoots();
  await waitForHermesExit();
  await checkPlainTree(source);
  const manifest = JSON.parse(await readFile(path.join(source, 'snapshot.json'), 'utf8'));
  if (!manifest.files?.some(file => file.path === 'data/works.db')) throw new Error('Backup database missing from snapshot.');
  for (const file of manifest.files) {
    const original = path.resolve(source, file.path);
    if (!isInside(source, original) || file.sha256 !== await checksum(original)) throw new Error('Backup integrity mismatch.');
  }
  const old = path.join(root, 'customer-data.before-restore-' + stamp());
  const staged = path.join(root, '.restore-' + stamp());
  await mkdir(path.join(staged, 'data'), { recursive: true });
  const facts = snapshot(path.join(source, 'data', 'works.db'), path.join(staged, 'data', 'works.db'));
  await copyContents(source, staged);
  const vault = path.join(data, 'secrets.vault.json');
  if (existsSync(vault)) {
    await checkPlainTree(vault);
    await cp(vault, path.join(staged, 'secrets.vault.json'), { errorOnExist: true, force: false });
  }
  const hadData = existsSync(data);
  if (hadData) {
    await checkCustomerRoots();
    await rename(data, old);
  }
  try { await rename(staged, data); }
  catch (error) {
    if (hadData) await rename(old, data);
    throw error;
  }
  return { restored: source, previousDataRetained: hadData ? old : null, ...facts };
}

// Local recovery images are pinned by the same release ledger as the live files.
async function firstUse() {
  const boot=Date.now(),ledger=await readLedger();
  const {build,components}=JSON.parse(await readFile(path.join(root,'RELEASE_MANIFEST.json'),'utf8'));
  const mark=path.join(data,'acceptance','DEVICE.json');
  const machine=createHash('sha256').update('LION|'+os.hostname()+'|'+os.cpus()[0].model).digest('hex').slice(0,16);
  const signature=await checksum(path.join(root,'SHA256SUMS.txt'));
  let previous;
  try { previous=JSON.parse(await readFile(mark,'utf8')) } catch (e) {
    if(e.code!=='ENOENT' && !(e instanceof SyntaxError))throw e;
  }
  const fresh=previous?.signature!==signature||previous?.machine!==machine||
    previous?.checks?.imports!==true||!Number.isFinite(previous?.firstCheckMs);
  const restored=[];
  const stop=await acquire(lockPath);
  try{
   const index='core/recovery/index.json',file=path.join(root,index);
   if(!await regularFileAt(root,index)||await checksum(file)!==ledger.get(index))throw Error('恢复清单损坏，请重新复制可信安装包。');
   for(const [rel,backup] of Object.entries(JSON.parse(await readFile(file,'utf8')))){
    if(!ledger.has(rel)||!distributedPath(rel)||!backup.startsWith('core/recovery/')||!ledger.has(backup))throw Error('恢复清单无效。');
    const dest=path.join(root,rel),source=path.join(root,backup);
    const present=await regularFileAt(root,rel);
    if(present&&await checksum(dest)===ledger.get(rel))continue;
    if(!await regularFileAt(root,backup)||await checksum(source)!==ledger.get(rel))throw Error('请使用同版本文件夹修复缺少的组件。');
    await mkdir(path.dirname(dest),{recursive:true});
    const tmp=dest+'.new-'+randomUUID();
    await copyFile(source,tmp,constants.COPYFILE_EXCL);
    if(await checksum(tmp)!==ledger.get(rel))throw Error('组件校验失败。');
    if(present){
     const quarantined=path.join(root,'backups','repair-'+randomUUID());
     await mkdir(quarantined,{recursive:true});await copyFile(dest,path.join(quarantined,path.basename(dest)+'.saved'),constants.COPYFILE_EXCL);
    }
    await rename(tmp,dest);restored.push(rel)
   }
  }finally{await stop()}
  const report={build,machine,signature,os:os.release(),arch:os.arch(),cores:os.cpus().length,ram:os.totalmem(),components,node:process.versions.node,downloadBytes:0,restored,externalPc:'UNVERIFIED'};
  if(fresh){
   console.log('第一次使用，正在检查和试播。请保持窗口打开，完成后将自动进入首页。');
   const test=spawnSync(process.execPath,[path.join(root,'scripts/accept.mjs')],{cwd:root,timeout:900000,windowsHide:true,encoding:'utf8'});
   const receipt=test.stdout?.match(/Receipt: (.+)/)?.[1]?.trim();
   const x=receipt&&isInside(path.join(data,'acceptance'),receipt)?JSON.parse(await readFile(receipt,'utf8')):{};
   if(!x.runtimeImportsPassed||!x.ffmpegCpuActualEncode||!x.newWorksPersisted)throw Error('首次检查未完成。请检查空间和权限，从同版本安装包修复后再试。');
   report.checks={playback:x.playback,decode:x.decode,model:x.localAnswer4,sapi:x.englishVoice,imports:x.runtimeImportsPassed};
   report.firstCheckMs=Date.now()-boot;
   report.python=x.python;
   report.gpu=x.nvidia?.map(({name,totalMiB,driver})=>({name,totalMiB,driver}))??[];
  }else{
   report.firstCheckMs=previous.firstCheckMs;
   report.python=previous.python;
   report.gpu=previous.gpu;
   report.checks=previous.checks;
   report.nextCheckMs=Date.now()-boot;
  }
  const tmp=mark+'.'+randomUUID();await writeFile(tmp,JSON.stringify(report,null,2));await rename(tmp,mark)
}

async function main() {
  if (command==='profile') {
    console.log(JSON.stringify(await hardware(),null,2));
    return;
  }
  if (existsSync(path.join(root,'.lion-update.json'))) {
    const recovery=await recoverPending(root);
    if(recovery)console.error('已恢复中断更新前的版本。');
  }
  if(command==='start'&&data===path.join(root,'customer-data')){
    const release=await acquire(path.join(root,'.first-use'));
    try{await firstUse()}finally{await release()}
    if(options.includes("--device-check-only"))return;
  }
  if (command==='update') {
    const from=options.find(x=>x.startsWith('--from='))?.slice(7);
    if(from){
      const {upgrade}=await import('./folder-upgrade.mjs');
      console.log(JSON.stringify(await upgrade(root,from,options.find(x=>x.startsWith('--sha256='))?.slice(9)),null,2));return
    }
    const keyFile='core/release-trust.json';
    const ledger=await readLedger();
    const trusted=ledger.has(keyFile) && await regularFileAt(root,keyFile) && await checksum(path.join(root,keyFile))===ledger.get(keyFile);
    const bundle=options.find(x=>x.startsWith('--bundle='))?.slice(9);
    if (!bundle) {
      const current=JSON.parse(await readFile(path.join(root,'RELEASE_MANIFEST.json'),'utf8'));
      console.log(JSON.stringify({build:current.build,components:current.components,offlineUpdate:trusted?'READY':'TRUST_NOT_PROVISIONED',remoteEnabled:false},null,2));
      console.log(trusted?'已启用离线更新。请由服务人员指定已签名的更新目录。':'当前版本尚未启用签名更新。原版本及作品保持不变。');
      return;
    }
    if (!trusted) throw Error('未配置受信任的签名，请联系服务方。没有运行更新包。');
    const key=JSON.parse(await readFile(path.join(root,keyFile),'utf8'));
    const work=path.join(path.dirname(root),'.lion-stage-'+createHash('sha256').update(root).digest('hex').slice(0,16));
    await mkdir(work,{recursive:true});
    if(!(await lstat(work)).isDirectory())throw Error('Invalid staging directory.');
    let snapshotName;
    const installed=await applyOffline({
      root,work,directory:path.resolve(bundle),trustedKey:createPublicKey(key.publicKey),
      beforeCommit:async()=>{if(existsSync(customerDb))snapshotName=(await backup()).backup},
      health:async()=>{
        await verifyFiles();
        const valid=['scripts/portable.mjs','scripts/component-update.mjs','apps/desktop/dist-electron/main.mjs'].every(name=>probe(process.execPath,['--check',path.join(root,name)]).status===0);
        return valid && (await hardware()).ffmpegCpuActualEncode && (!existsSync(customerDb)||databaseIntegrity(customerDb).integrity==='ok');
      }
    });
    console.log(JSON.stringify({installed,snapshotName},null,2));
    return;
  }
  if (command==='recover-update') {
    console.log('No pending component change.');
    return;
  }
  if (command === 'deploy') {
    const target = options.find(option=>!option.startsWith('--'));
    const sha = options.find(option=>option.startsWith('--sha256='))?.slice('--sha256='.length);
    if (sha && !/^[a-f0-9]{64}$/.test(sha)) throw new Error('Invalid distribution fingerprint.');
    console.log(JSON.stringify(await deployTo(target,sha,options.includes('--preflight')),null,2));
    return;
  }
  if (command === 'verify') {
    const paths = await verifyFiles();
    if (existsSync(customerDb)) await checkPlainTree(customerDb);
    const health = await hardware();
    const py = probe(python, ['-c', 'import json, platform, PIL, cv2, rapidocr_onnxruntime, faster_whisper, imageio_ffmpeg; print(json.dumps({"python": platform.python_version(), "pillow": PIL.__version__}))']);
    const versions = py.status === 0 ? JSON.parse(py.stdout.trim().split(/\r?\n/).at(-1)) : {};
    const facts = { files: paths, ...versions, runtimeImportsPassed: py.status === 0,
      database: existsSync(customerDb) ? databaseIntegrity(customerDb) : 'NEW_CUSTOMER_DATABASE_ON_FIRST_START', ...health };
    if (py.status !== 0 || !health.ffmpegCpuActualEncode) throw new Error(JSON.stringify(facts));
    console.log(JSON.stringify(facts, null, 2));
    return;
  }
  const unlock = await acquire(lockPath);
  try {
    recoverPendingLocked(root);
    if (command === 'start') {
      await prepareData();
      const health = await hardware();
      const env = deploymentEnv(health, { forceCpu: options.includes('--cpu'), offline: options.includes('--offline') });
      if (options.includes('--record-this-window') && options.includes('--offline')) env.LION_OWNED_WINDOW_QA='1';
      if (options.includes('--budget-approved')) throw new Error('Use an order-scoped authorization.');
      const required=[electron, python, path.join(hermes, 'python', 'python.exe'), path.join(stack, 'models', 'llm', env.LION_PORTABLE_MODEL),
        path.join(root,'apps','desktop','dist','index.html'),path.join(root,'apps','desktop','dist-electron','main.mjs'),
        path.join(root,'services','worker','worker.py'),path.join(ffmpeg,'ffmpeg.exe')];
      const missing=required.filter(file=>!existsSync(file)).map(file=>path.relative(root,file).replaceAll('\\','/'));
      if (missing.length) {
        const source=options.find(x=>x.startsWith('--repair-source='))?.slice('--repair-source='.length);
        if(!source)throw new Error('缺少运行组件，请从同版本空白包执行 REPAIR_LIONOS.cmd 修复。');
        await repairFrom(source,missing);
        if(missing.some(x=>x.endsWith('/ffmpeg.exe')))Object.assign(health,await hardware());
      }
      await writeFile(path.join(data, 'logs', 'hardware.json'), JSON.stringify({
        ...health, profile: { llama: env.LION_LLAMA_BIN_DIR, llm: env.LION_LOCAL_TEXT_MODEL_ID,
          vlm: env.LION_LOCAL_VISION_MODEL_ID, asr: env.LION_CTRANSLATE2_CUDA ?? 'CPU', offline: options.includes('--offline') },
      }, null, 2));
      if (!health.ffmpegCpuActualEncode) throw new Error('FFmpeg CPU processing failed. Run VERIFY_LIONOS.cmd for diagnostics.');
      if (health.freeDiskBytes < 2 * 1024 ** 3) throw new Error('At least 2 GB free space is required to open this workspace.');
      const args = [path.join(root, 'apps', 'desktop'), `--user-data-dir=${path.join(data, 'electron-profile')}`];
      if (options.includes('--offline')) args.push('--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=localhost;127.0.0.1');
      const debug = options.find(arg => /^--qa-debug=\d{4,5}$/.test(arg));
      if (debug) args.push('--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + debug.split('=')[1]);
      const child = spawn(electron, args, { cwd: root, env, stdio: 'inherit' });
      process.exitCode = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', code => resolve(code ?? 1));
      });
    } else if (command === 'backup') {
      console.log(JSON.stringify(await backup(), null, 2));
    } else if (command === 'restore') {
      console.log(JSON.stringify(await restore(), null, 2));
    } else if (command === 'repair') {
      if (existsSync(customerDb)) databaseIntegrity(customerDb);
      const source = options.find(option => option.startsWith('--source='))?.slice('--source='.length);
      const selected = options.filter(option => option.startsWith('--file=')).map(option => option.slice('--file='.length));
      if (selected.length && !source) throw new Error('A file repair requires --source=<trusted same-version folder>');
      const result = source ? await repairFrom(source, selected) : { repaired: [], checkedFiles: await verifyFiles() };
      await prepareData();
      console.log(JSON.stringify({ ...result, ...(!selected.length ? { verifiedRuntimeFiles: result.checkedFiles } : {}), databasePreserved: true }));
    } else {
      throw new Error('Unknown operation.');
    }
  } finally { await unlock(); }
}

try { await main(); } catch (error) { const message = error.message || '';
  console.error(command !== 'start' ? message :
    /another maintenance/.test(message) ? '程序正在运行或维护中。请先回到已打开的窗口，退出后再重试。' :
    /[\u4e00-\u9fff]/.test(message) ? message :
    /[Ss]pace|disk|ENOSPC/.test(message) ? '磁盘空间不足，请先腾出空间再启动。' :
    '启动检查未完成。请确认可写权限和安装包完整，保留原有资料并联系售后。');
  process.exitCode = 1; }
