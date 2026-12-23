/**
 * 构建产物：
 *   dist-electron/main.mjs    — Electron 主进程（ESM）
 *   dist-electron/preload.cjs — Preload（sandbox 要求 CJS）
 *   dist/                     — React renderer（Vite）
 */

import { build } from 'esbuild';
import { build as viteBuild } from 'vite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');
const customerOutput = process.env.LION_BUILD_DESKTOP_OUTPUT?.trim();
const outputRoot = customerOutput ? path.resolve(customerOutput) : appRoot;
const outDir = path.join(outputRoot, 'dist-electron');

if (!customerOutput) fs.rmSync(outDir, { recursive: true, force: true });
else if (fs.existsSync(outDir) || fs.existsSync(path.join(outputRoot, 'dist'))) {
  throw new Error('LION_BUILD_DESKTOP_OUTPUT must identify a fresh output directory');
}
fs.mkdirSync(outDir, { recursive: true });

const reviewDev = process.env.LION_BUILD_REVIEW_DEV === '1';
const clean = true;
const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  sourcemap: !customerOutput,
  minifySyntax: !reviewDev && Boolean(customerOutput),
  logLevel: 'info',
  external: ['electron'],
  define: { 'process.env.LION_CLEAN_TEMPLATE':JSON.stringify(clean?'1':'0'), __LION_REVIEW_DEV__: String(reviewDev), 'process.env.NODE_ENV': '"production"' },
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

await viteBuild({
  define: { __LION_REVIEW_DEV__: String(reviewDev) },
  root: appRoot,
  configFile: path.join(appRoot, 'vite.config.mjs'),
  ...(customerOutput ? { build: { outDir: path.join(outputRoot, 'dist') } } : {}),
});

if (reviewDev) fs.copyFileSync(path.join(here,'review-gateway.py'),path.join(outDir,'review-gateway.py'));
console.log('\n[build] dist-electron + dist 完成');
