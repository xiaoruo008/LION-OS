/**
 * 可靠的 Electron 启动器。
 *
 * 关键：当前机器环境存在全局 ELECTRON_RUN_AS_NODE=1（由宿主工具注入）。
 * 这个变量会让 electron.exe 退化成纯 Node —— 没有 GUI、process.versions.electron
 * 为空、require('electron') 只返回二进制路径。必须在子进程里显式清除。
 */

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');
const repoRoot = path.resolve(appRoot, '..', '..');

const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (!/^(PATH|PATHEXT|WINDIR|SYSTEMROOT|SYSTEMDRIVE|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|COMSPEC|OS|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|LANG|HOME)$/i.test(key)) delete env[key];
}
const home = path.join(repoRoot,'.local');
fs.mkdirSync(home,{recursive:true});
for(const k of Object.keys(env)) if(/^(LION_|GH_|GITHUB_|.*(?:TOKEN|API_KEY|SECRET|PASSWORD)$)/i.test(k)) delete env[k];
env.LION_APP_DATA=home;
env.LION_LOCAL_STACK=path.join(home,'stack');
env.LION_EXPLICIT_OFFLINE='1';
delete env.ELECTRON_RUN_AS_NODE;

const mainEntry = path.join(appRoot, 'dist-electron', 'main.mjs');
if (!fs.existsSync(mainEntry)) {
  console.error(`[start] 缺少构建产物：${mainEntry}\n请先运行: npm run build`);
  process.exit(1);
}

const electronCli = path.join(repoRoot, 'node_modules', 'electron', 'cli.js');
if (!fs.existsSync(electronCli)) {
  console.error(`[start] 未安装 electron：${electronCli}`);
  process.exit(1);
}

// 用本地 node 运行 electron 的 cli.js，由它再拉起真正的 electron.exe
// LOOP26.1：可选 CDP 调试端口，供 UI 自动化验收使用（不设置时行为不变）。
const cdpPort = process.env.LION_CDP_PORT;
const cdpArgs = cdpPort ? [`--remote-debugging-port=${cdpPort}`] : [];
const child = spawn(process.execPath, [electronCli, appRoot, "--user-data-dir="+path.join(home,"profile"), ...cdpArgs, ...process.argv.slice(2)], {
  stdio: 'inherit',
  env,
});

child.on('exit', (code, signal) => {
  if (signal) console.error(`[start] electron 被信号 ${signal} 终止`);
  process.exit(code ?? 0);
});
