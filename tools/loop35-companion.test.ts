/**
 * LOOP35 测试：软件知识库落库/检索 + 伴侣问答降级逻辑。
 * 真实临时 SQLite，数据来自扫描生成的 knowledge JSON；纯本地、零模型、零费用。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { SCHEMA_VERSION, WorksDb } from '../apps/desktop/electron/works-db.ts';
import { loadKnowledge, knowledgeStats, queryKnowledgeDb } from '../apps/desktop/electron/knowledge-service.ts';
import { companionAsk, type CompanionDeps } from '../apps/desktop/electron/companion-service.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const KB_PATH = path.resolve(here, '..', 'apps', 'desktop', 'knowledge', 'software-knowledge.json');

function tmpDb(tag: string): WorksDb {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `lion35-${tag}-`));
  return new WorksDb({ dbPath: path.join(dir, 'works.db'), now: () => '2026-11-27T00:00:00.000Z' });
}

test('LOOP35 知识库 JSON 存在且结构合法', () => {
  assert.ok(fs.existsSync(KB_PATH), `缺少知识库：${KB_PATH}`);
  const data = JSON.parse(fs.readFileSync(KB_PATH, 'utf-8')) as {
    schemaVersion: number; entries: { id: string; scope: string; answer: string }[];
  };
  assert.equal(data.schemaVersion, 1);
  assert.ok(data.entries.length >= 45, `条目过少：${data.entries.length}`);
  const ids = new Set(data.entries.map((e) => e.id));
  assert.equal(ids.size, data.entries.length, 'id 必须唯一');
  for (const e of data.entries) {
    assert.ok(e.id && e.scope && e.answer, `条目字段缺失：${e.id}`);
  }
});

test('LOOP35 知识库幂等落库，统计由真实行推导', () => {
  const db = tmpDb('load');
  const first = loadKnowledge(db, KB_PATH);
  assert.ok(first.total >= 45, `落库条目过少：${first.total}`);
  assert.ok(Object.keys(first.byScope).length >= 5, `scope 覆盖不足：${JSON.stringify(first.byScope)}`);
  const second = loadKnowledge(db, KB_PATH);
  assert.equal(second.total, first.total, '二次装载不得重复');
  assert.equal(db.userVersion(), SCHEMA_VERSION, '应应用当前全部迁移');
  assert.equal(db.integrity().ok, true);
  db.close();
});

test('LOOP35 关键词检索命中真实条目且可溯源', () => {
  const db = tmpDb('query');
  loadKnowledge(db, KB_PATH);
  const hits = queryKnowledgeDb(db, '工作台', undefined, 6);
  assert.ok(hits.length > 0, '「工作台」应有命中');
  assert.ok(hits[0]!.score > 0);
  assert.ok(hits[0]!.id.startsWith('kb-'));
  assert.ok(hits[0]!.answer.length > 0);
  // scope 过滤
  const bounded = queryKnowledgeDb(db, '能力', 'boundary', 6);
  for (const h of bounded) assert.equal(h.scope, 'boundary');
  // 空 query 不返回
  assert.equal(queryKnowledgeDb(db, '').length, 0);
  db.close();
});

test('LOOP35 伴侣问答：命中知识库且 LLM 不可用降级为原文（不编造）', async () => {
  const db = tmpDb('ask');
  loadKnowledge(db, KB_PATH);
  const calls: string[] = [];
  const deps: CompanionDeps = {
    db,
    modelCall: async (cap) => {
      calls.push(cap);
      return { ok: false, capability: cap, model: null, device: null, output: null,
        durationMs: 1, error: 'SIMULATED_LLM_UNAVAILABLE' };
    },
  };
  const res = await companionAsk(deps, '工作台怎么用');
  assert.equal(res.source, 'knowledge', 'LLM 不可用时必须降级为知识原文');
  assert.ok(res.answer.length > 0);
  assert.ok(res.hits.length > 0);
  assert.ok(calls.includes('llm'), '应尝试过本地 LLM');
  // LOOP38：降级原因仍如实上报，但必须过人话层，不能把 SIMULATED_LLM_UNAVAILABLE 裸奔给客户。
  assert.ok(res.error && res.error.length > 0, '降级原因应如实上报');
  assert.ok(!/SIMULATED|stderr|HTTP \d{3}|kb-/.test(res.error), '错误不能裸露技术文本');
  assert.ok(!/BAAI|GGUF|SHA256|DOWNLOADED|kb-model-/.test(res.answer), '回答不能裸露技术术语');
  db.close();
});

test('LOOP35 伴侣问答：无命中时说明边界，不编造页面', async () => {
  const db = tmpDb('nomatch');
  loadKnowledge(db, KB_PATH);
  const deps: CompanionDeps = {
    db,
    modelCall: async (cap) => ({ ok: true, capability: cap, model: 'm', device: 'cpu',
      output: { response: '编造的页面' }, durationMs: 1, error: null }),
  };
  const res = await companionAsk(deps, 'qzxwvkqq9391');
  assert.equal(res.source, 'none');
  assert.equal(res.hits.length, 0);
  assert.ok(res.answer.includes('没有找到'), '无命中应说明边界');
  assert.ok(!res.answer.includes('编造的页面'), '不得调用 LLM 编造');
  db.close();
});

test('LOOP35 文件缺失时 knowledgeStats 如实报错，不伪造成功', () => {
  const db = tmpDb('missing');
  const stats = knowledgeStats(db, path.join(os.tmpdir(), 'no-such-kb-file.json'));
  assert.equal(stats.total, 0);
  assert.ok(stats.source.includes('ERROR'), '源应标注错误');
  db.close();
});
