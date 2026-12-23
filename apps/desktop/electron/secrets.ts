/**
 * 凭证装载器（零依赖）。
 *
 * 安全铁律：
 * - 只在主进程执行；渲染层永远拿不到值，只能拿到状态。
 * - 绝不把值写日志、写审计、写数据库、回显到 IPC 返回体。
 * - 系统环境变量优先；文件只补缺，不覆盖已存在的真实环境变量。
 * - 文件本身由 .gitignore 排除（.env / .env.*）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { appDataRoot } from './paths.ts';

export type CredentialStatus = 'CONFIGURED' | 'NOT_CONFIGURED';
export type CredentialSource = 'SYSTEM_ENV' | 'ENV_FILE' | 'DPAPI_VAULT' | 'NONE';
export type CredentialLane = 'VIDEO' | 'IMAGE' | 'LLM' | 'BUDGET';

/**
 * 凭证"可用性"探测结果 —— 与"有没有值"严格分开。
 *
 * 有值 ≠ 服务端认。二者必须分两个字段，否则 UI 会给人一个假的安心。
 */
export type ProbeStatus = 'NOT_PROBED' | 'VALID' | 'INVALID';

export interface ProbeRecord {
  readonly status: ProbeStatus;
  /** 服务端原话（已脱敏、已截断），用于"为什么无效"。 */
  readonly detail: string;
  readonly httpStatus: number | null;
  readonly at: string;
  readonly endpoint: string;
  readonly videoModels?: readonly string[];
}

export interface CredentialSlot {
  readonly lane: CredentialLane;
  readonly env: string;
  readonly label: string;
  readonly status: CredentialStatus;
  readonly source: CredentialSource;
  /** 只给"是不是贴错了"这类粗判用，不含任何可还原字符。 */
  readonly lengthBand: 'EMPTY' | 'TOO_SHORT' | 'NORMAL';
  /** 最近一次真实探测的结果。没探测过就是 NOT_PROBED，绝不假设有效。 */
  readonly probe: ProbeRecord;
}

const NOT_PROBED: ProbeRecord = {
  status: 'NOT_PROBED',
  detail: '尚未做真实探测',
  httpStatus: null,
  at: '',
  endpoint: '',
};

/** 已知凭证槽位。新增 Provider 时在这里登记，UI 自动显示。 */
export const CREDENTIAL_SLOTS: ReadonlyArray<{
  lane: CredentialLane;
  env: string;
  label: string;
}> = [
  { lane: 'VIDEO', env: 'MOYU_API_TOKEN', label: '魔芋 AI（Seedance 视频）' },
  { lane: 'IMAGE', env: 'OPENAI_API_KEY', label: '图片生成（OpenAI 兼容接口）' },
  { lane: 'LLM', env: 'DEEPSEEK_API_KEY', label: 'DeepSeek（文本推理）' },
  { lane: 'BUDGET', env: 'LIONOS_BUDGET_APPROVED', label: '付费预算批准（需显式设为 1）' },
];

/** 记录每个 env 的来源，仅用于状态展示，不记录值。 */
const sources = new Map<string, CredentialSource>();

let loaded = false;

export interface SecretsLoadReport {
  readonly loaded: boolean;
  readonly files: ReadonlyArray<{ path: string; exists: boolean; applied: number }>;
  readonly appliedKeys: readonly string[];
  readonly skippedKeys: readonly string[];
}

interface VaultEntry {
  readonly value: string;
  readonly enabled: boolean;
  readonly updatedAt: string;
}

interface VaultFile {
  readonly version: 1;
  readonly entries: Record<string, VaultEntry>;
}

function vaultPath(): string {
  return path.join(appDataRoot(), 'secrets.vault.json');
}

function validKey(key: string): boolean {
  return /^[A-Z][A-Z0-9_]*$/.test(key);
}

// Video BYOK credentials are supplied only by the adapter, never inherited by
// Hermes, Worker or other child processes through the environment.
const isAdapterOnlyKey = (key: string) => key.toUpperCase() === 'LAZU_API_KEY' || key.startsWith('LION_VIDEO_BYOK_') || key === 'LION_EXTERNAL_ORDER_APPROVAL' || key === 'LION_VIDEO_VERIFIED_COST_BOUNDS' || key === 'LION_FORMAL_ORDER_COMMAND';

function readVault(): VaultFile {
  try {
    const parsed = JSON.parse(fs.readFileSync(vaultPath(), 'utf-8')) as VaultFile;
    if (parsed?.version !== 1 || typeof parsed.entries !== 'object' || parsed.entries === null) {
      return { version: 1, entries: {} };
    }
    return { version: 1, entries: parsed.entries };
  } catch {
    return { version: 1, entries: {} };
  }
}

function writeVault(vault: VaultFile): void {
  fs.mkdirSync(appDataRoot(), { recursive: true });
  const tmp = `${vaultPath()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(vault, null, 2), 'utf-8');
  fs.renameSync(tmp, vaultPath());
}

/**
 * Windows DPAPI（CurrentUser）。值只通过 stdin 传给 PowerShell，
 * 不进入命令行、日志、报告或 renderer。
 */
function dpapiProtect(plain: string): string {
  if (process.platform !== 'win32') throw new Error('DPAPI 仅支持 Windows 客户机');
  const script =
    'Add-Type -AssemblyName System.Security; ' +
    '$p=[Console]::In.ReadToEnd(); ' +
    '$b=[Text.Encoding]::UTF8.GetBytes($p); ' +
    '[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect(' +
    '$b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))';
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: plain,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'ignore'],
  }).trim();
}

function dpapiUnprotect(cipher: string): string {
  if (process.platform !== 'win32') throw new Error('DPAPI 仅支持 Windows 客户机');
  const script =
    'Add-Type -AssemblyName System.Security; ' +
    '$b=[Console]::In.ReadToEnd().Trim(); ' +
    '[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect(' +
    '[Convert]::FromBase64String($b),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))';
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: cipher,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'ignore'],
  }).trim();
}

/** 保存后从旧明文 secrets.env 移除同名键，避免明文凭证残留。 */
function stripPlaintextKey(key: string): void {
  const file = path.join(appDataRoot(), 'secrets.env');
  try {
    const text = fs.readFileSync(file, 'utf-8');
    const next = text
      .split(/\r?\n/)
      .filter((line) => !new RegExp(`^\\s*${key}\\s*=`).test(line))
      .join('\n');
    fs.writeFileSync(file, next, 'utf-8');
  } catch {
    /* 无明文文件时不处理 */
  }
}

function parseEnvFile(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    // 允许 "值" / '值'，但不做任何字符替换 —— 值必须原样落库。
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    if (value.length === 0) continue;
    out.set(key, value);
  }
  return out;
}

/**
 * 装载凭证文件。
 *
 * 查找顺序（先到先用，已存在的变量不覆盖）：
 *   1. <repoRoot>/.env.local       —— 开发态
 *   2. <appData>/secrets.env       —— 打包态（LOCALAPPDATA\LIONOS）
 *
 * 只读、只解析、只报告计数。任何异常都不得拖垮启动。
 */
export function loadSecrets(repoRoot: string): SecretsLoadReport {
  const candidates = [path.join(repoRoot, '.env.local'), path.join(appDataRoot(), 'secrets.env')];
  const files: Array<{ path: string; exists: boolean; applied: number }> = [];
  const appliedKeys: string[] = [];
  const skippedKeys: string[] = [];

  for (const file of candidates) {
    let text = '';
    let existsHere = false;
    try {
      text = fs.readFileSync(file, 'utf-8');
      existsHere = true;
    } catch {
      files.push({ path: file, exists: false, applied: 0 });
      continue;
    }
    let applied = 0;
    for (const [key, value] of parseEnvFile(text)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      if (isAdapterOnlyKey(key)) continue;
      const existing = process.env[key];
      if (typeof existing === 'string' && existing.trim().length > 0) {
        sources.set(key, 'SYSTEM_ENV');
        skippedKeys.push(key);
        continue;
      }
      process.env[key] = value;
      sources.set(key, 'ENV_FILE');
      applied += 1;
      appliedKeys.push(key);
    }
    files.push({ path: file, exists: existsHere, applied });
  }

  // 客户配置中心写入的 DPAPI 保管库优先级高于明文文件，但低于真实系统环境变量。
  let vaultApplied = 0;
  try {
    const entries = Object.entries(readVault().entries);
    for (const [key, entry] of entries) {
      if (!validKey(key) || !entry.enabled || isAdapterOnlyKey(key)) continue;
      const existing = process.env[key];
      if (typeof existing === 'string' && existing.trim().length > 0) continue;
      const plain = dpapiUnprotect(entry.value);
      if (!plain) continue;
      process.env[key] = plain;
      sources.set(key, 'DPAPI_VAULT');
      vaultApplied += 1;
      appliedKeys.push(key);
    }
  } catch {
    /* 保管库损坏或 DPAPI 不可用时不得拖垮启动，状态会在配置中心显示 */
  }
  files.push({ path: vaultPath(), exists: fs.existsSync(vaultPath()), applied: vaultApplied });

  // 未出现在文件里的已设置变量，也标为 SYSTEM_ENV
  for (const slot of CREDENTIAL_SLOTS) {
    const v = process.env[slot.env];
    if (typeof v === 'string' && v.trim().length > 0 && !sources.has(slot.env)) {
      sources.set(slot.env, 'SYSTEM_ENV');
    }
  }

  loaded = true;
  return { loaded, files, appliedKeys, skippedKeys };
}

/** 只判状态，不返回值。 */
export function credentialSlot(env: string): CredentialSlot {
  const meta =
    CREDENTIAL_SLOTS.find((s) => s.env === env) ??
    ({ lane: 'LLM' as CredentialLane, env, label: env });
  const v = process.env[env];
  const has = typeof v === 'string' && v.trim().length > 0;
  const len = has ? (v as string).trim().length : 0;
  return {
    lane: meta.lane,
    env,
    label: meta.label,
    status: has && len > 8 ? 'CONFIGURED' : 'NOT_CONFIGURED',
    source: has ? (sources.get(env) ?? 'SYSTEM_ENV') : 'NONE',
    lengthBand: len === 0 ? 'EMPTY' : len <= 8 ? 'TOO_SHORT' : 'NORMAL',
    probe: loadProbes()[env] ?? NOT_PROBED,
  };
}

/* ─── 探测结果持久化 ────────────────────────────────────────────────────── */

function probeFilePath(): string {
  return path.join(appDataRoot(), 'credentials-probe.json');
}

let probeCache: Record<string, ProbeRecord> | null = null;

/** 读最近一次探测结果。文件不存在或损坏都当"没探测过"，不猜。 */
export function loadProbes(): Record<string, ProbeRecord> {
  if (probeCache !== null) return probeCache;
  try {
    const raw = fs.readFileSync(probeFilePath(), 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, ProbeRecord>;
    probeCache = parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    probeCache = {};
  }
  return probeCache;
}

/** 记录一次探测结果。只存状态与服务端原话，不存凭证值。 */
export function recordProbe(env: string, rec: ProbeRecord): void {
  const all = { ...loadProbes(), [env]: rec };
  probeCache = all;
  try {
    fs.mkdirSync(path.dirname(probeFilePath()), { recursive: true });
    fs.writeFileSync(probeFilePath(), JSON.stringify(all, null, 2), 'utf-8');
  } catch {
    /* 探测结果落盘失败不得影响业务 */
  }
}

/** 全量状态（供 UI 只读展示）。返回体不含任何值。 */
export function credentialReport(): {
  loaded: boolean;
  slots: readonly CredentialSlot[];
  configuredCount: number;
  validCount: number;
  invalidCount: number;
  budgetApproved: boolean;
} {
  const slots = CREDENTIAL_SLOTS.map((s) => credentialSlot(s.env));
  const usable = slots.filter((s) => s.status === 'CONFIGURED');
  return {
    loaded,
    slots,
    configuredCount: usable.length,
    validCount: usable.filter((s) => s.probe.status === 'VALID').length,
    invalidCount: usable.filter((s) => s.probe.status === 'INVALID').length,
    budgetApproved: process.env.LIONOS_BUDGET_APPROVED === '1',
  };
}

/** 供 Provider 层判断"该变量是否有值"，不暴露值本身。 */
export function hasCredential(env: string): boolean {
  const v = process.env[env];
  return typeof v === 'string' && v.trim().length > 8;
}

/* ─── LOOP05 客户 API 配置中心：DPAPI 保管库写入 / 删除 / 启停 ─────────── */

export interface VaultMeta {
  readonly stored: boolean;
  readonly enabled: boolean;
  readonly updatedAt: string | null;
}

export function vaultMeta(env: string): VaultMeta {
  const entry = readVault().entries[env];
  return entry
    ? { stored: true, enabled: entry.enabled, updatedAt: entry.updatedAt }
    : { stored: false, enabled: false, updatedAt: null };
}

export function saveVaultSecret(env: string, value: string, enabled = true): VaultMeta {
  if (!validKey(env)) throw new Error(`非法配置键：${env}`);
  const plain = value.trim();
  if (!plain) throw new Error('配置值不能为空');
  const cipher = dpapiProtect(plain);
  const vault = readVault();
  const updatedAt = new Date().toISOString();
  vault.entries[env] = { value: cipher, enabled, updatedAt };
  writeVault(vault);
  stripPlaintextKey(env);
  if (!isAdapterOnlyKey(env)) process.env[env] = plain;
  sources.set(env, 'DPAPI_VAULT');
  return { stored: true, enabled, updatedAt };
}

export function deleteVaultSecret(env: string): void {
  if (!validKey(env)) throw new Error(`非法配置键：${env}`);
  const vault = readVault();
  delete vault.entries[env];
  writeVault(vault);
  delete process.env[env];
  sources.delete(env);
}

export function setVaultSecretEnabled(env: string, enabled: boolean): VaultMeta {
  if (!validKey(env)) throw new Error(`非法配置键：${env}`);
  const vault = readVault();
  const entry = vault.entries[env];
  if (!entry) return { stored: false, enabled: false, updatedAt: null };
  const next = { ...entry, enabled, updatedAt: new Date().toISOString() };
  vault.entries[env] = next;
  writeVault(vault);
  if (enabled && !isAdapterOnlyKey(env)) {
    const plain = dpapiUnprotect(entry.value);
    if (plain) {
      process.env[env] = plain;
      sources.set(env, 'DPAPI_VAULT');
    }
  } else {
    delete process.env[env];
    sources.delete(env);
  }
  return { stored: true, enabled, updatedAt: next.updatedAt };
}

/** 仅主进程内部测试连接时解密；绝不通过 IPC 返回给 renderer。 */
export function readVaultSecret(env: string): string | null {
  const entry = readVault().entries[env];
  if (!entry?.enabled) return null;
  return dpapiUnprotect(entry.value) || null;
}
