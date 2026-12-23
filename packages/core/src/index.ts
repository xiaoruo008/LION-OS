/**
 * @lion-os/core — 共享契约与领域模型。
 *
 * 本包**零运行时依赖**，可被 Electron 主进程、Renderer、Node 工具共同引用。
 * 不包含任何 I/O：不读文件、不发请求、不起进程。
 */

export * from './authority/port.ts';
export * from './authority/null-adapter.ts';
export * from './authority/availability.ts';
export * from './works/types.ts';
export * from './works/guard.ts';
export * from './ipc/contract.ts';
export * from './loop28/contracts.ts';
export * from './loop30/contracts.ts';
