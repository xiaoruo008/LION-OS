/**
 * Electron 主进程 API 的 ESM 安全入口。
 *
 * electron 包是 CJS，在 ESM 下只有 default 导出；直接
 * `import { BrowserWindow } from 'electron'` 会在运行期抛
 * "does not provide an export named 'BrowserWindow'"。
 */

import { createRequire } from 'node:module';
import type * as ElectronNs from 'electron';

const req = createRequire(import.meta.url);
const electron = req('electron') as typeof ElectronNs;

export const app = electron.app;
export const BrowserWindow = electron.BrowserWindow;
export const dialog = electron.dialog;
export const ipcMain = electron.ipcMain;
export const shell = electron.shell;
export const nativeImage = electron.nativeImage;
