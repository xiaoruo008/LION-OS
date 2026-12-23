/**
 * 开发模式：Vite dev server + Electron（LION_DEV_SERVER 指向 dev server）。
 * 主进程仍用 esbuild 产物，改主进程需重新运行本命令。
 */

import { spawn } from 'node:child_process';
import { createServer } from 'vite';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');
const outDir = path.join(appRoot, 'dist-electron');

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  logLevel: 'warning',
  external: ['electron'],
  define: { 'process.env.NODE_ENV': '"development"' },
};

await build({
  ...common,
  entryPoints: [path.join(appRoot, 'electron', 'main.ts')],
  outfile: path.join(outDir, 'main.mjs'),
  format: 'esm',
});
await build({
  ...common,
  entryPoints: [path.join(appRoot, 'electron', 'preload.ts')],
  outfile: path.join(outDir, 'preload.cjs'),
  format: 'cjs',
});

const server = await createServer({ configFile: path.join(appRoot, 'vite.config.mjs') });
await server.listen();
const info = server.resolvedUrls;
const url = info?.local?.[0] ?? `http://localhost:${server.config.server.port}`;
console.log(`[dev] renderer: ${url}`);

const electronBin = path.join(appRoot, '..', '..', 'node_modules', 'electron', 'cli.js');
const child = spawn(process.execPath, [electronBin, appRoot], {
  stdio: 'inherit',
  env: { ...process.env, LION_DEV_SERVER: url },
});

child.on('exit', async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
