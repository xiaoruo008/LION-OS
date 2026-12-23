import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { acquire } from './lease.mjs';
import { root, data, deploymentEnv } from './portable-env.mjs';

const portable = path.join(root, 'runtime', 'comfyui');
const app = path.join(portable, 'app');
const state = path.join(data, 'comfyui');
const copies = Object.fromEntries(['input', 'output', 'temp', 'user'].map(name => [name, path.join(state, name)]));
for (const dir of [...Object.values(copies), path.join(data, 'tmp')]) await mkdir(dir, { recursive: true });
const unlock = await acquire(path.join(state, 'engine.lock'));
try {
  const options = new Set(process.argv.slice(2));
  const cleanEnvironment = deploymentEnv(undefined, { offline: options.has('--offline') });
  const child = spawn(path.join(portable, 'python', 'python.exe'), [
    '-s', '-c', 'import os,runpy,sys; entry=sys.argv.pop(1); sys.path.insert(0,os.path.dirname(entry)); sys.argv[0]=entry; runpy.run_path(entry,run_name="__main__")',
    path.join(app, 'main.py'), '--listen', '127.0.0.1', '--port', '8188',
    '--disable-auto-launch', '--disable-all-custom-nodes', '--disable-api-nodes',
    '--input-directory', copies.input, '--output-directory', copies.output,
    '--temp-directory', copies.temp, '--user-directory', copies.user,
    ...(options.has('--cpu') ? ['--cpu'] : ['--lowvram', '--disable-smart-memory']),
  ], { env: cleanEnvironment, cwd: app, stdio: 'inherit' });
  process.exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', code => resolve(code ?? 1));
  });
} finally { await unlock(); }
