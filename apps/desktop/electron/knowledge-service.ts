/**
 * LOOP35 —— 软件知识库服务。
 *
 * 唯一数据源：apps/desktop/knowledge/software-knowledge.json，由
 *   python tools/loop35_generate_knowledge.py
 * 扫描真实源码 / 文档 / 模型目录生成。本服务只读该文件并幂等 upsert 到
 * works.db 的 software_knowledge 表（v9 迁移），对外提供关键词检索与统计。
 *
 * 纪律：不编造条目、不硬编码「已加载=true」。所有布尔与计数由真实落库推导。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { WorksDb } from './works-db.ts';
import type {
  KnowledgeHit,
  KnowledgeStats,
} from '../../../packages/core/src/ipc/contract.ts';

interface KnowledgeEntry {
  readonly id: string;
  readonly scope: string;
  readonly page: string;
  readonly intent: string;
  readonly keywords: readonly string[];
  readonly question: string;
  readonly answer: string;
  readonly steps: readonly string[];
  readonly boundaries: readonly string[];
  readonly tone: string;
  readonly source: string;
}

interface KnowledgeFile {
  readonly schemaVersion: number;
  readonly generatedAt: string;
  readonly generator: string;
  readonly entries: readonly KnowledgeEntry[];
}

// Rebuild a small, in-memory semantic index from the current verified Works slice.
// No cross-project vector cache and no query or embeddings in the log.
import {spawn} from 'node:child_process';
let indexing=false;
export async function rankProductNotes(stack:string,query:string,notes:{id:string;text:string}[]){
  const bin=path.join(stack,'runtimes','llama-vision-cuda','llama-server.exe');
  const model=path.join(stack,'models','embedding','bge-m3-f16.gguf');
  if(!notes.length||!query.trim()||indexing||!fs.existsSync(bin)||!fs.existsSync(model))return null;
  indexing=true;
  const proc=spawn(bin,['-m',model,'--host','127.0.0.1','--port','0','-ngl','0','--embedding','--pooling','cls','-np','1','-c','4096','-ub','1024','-b','1024','-t','4','--no-warmup'],
    {windowsHide:true,stdio:['ignore','pipe','pipe'],env:{SystemRoot:process.env.SystemRoot,PATH:path.dirname(bin),TEMP:process.env.TEMP}});
  const ac=new AbortController();
  const timeout=setTimeout(()=>ac.abort(),30000);
  try{
    const port=await new Promise<number>((resolve,reject)=>{
      let buf='';
      const listen=(chunk:Buffer)=>{
        buf=(buf+chunk.toString()).slice(-4096);
        const match=buf.match(/listening on (?:http:\/\/)?127\.0\.0\.1:(\d+)/i);
        if(match&&Number(match[1]))resolve(Number(match[1]));
      };
      proc.stdout.on('data',listen);proc.stderr.on('data',listen);
      ac.signal.addEventListener('abort',()=>reject(Error('timeout')),{once:true});
      proc.on('exit',()=>{ac.abort();reject(Error('closed'))});proc.on('error',reject);
    });
    const rows=notes.slice(0,48);
    const docs=[query.slice(0,160),...rows.map(r=>r.text.slice(0,220))];
    const vec:number[][]=[];
    for(let i=0;i<docs.length;i+=3){
      const input=docs.slice(i,i+3);
      const res=await fetch('http://127.0.0.1:'+port+'/v1/embeddings',{method:'POST',redirect:'error',signal:ac.signal,
        headers:{'Content-Type':'application/json'},body:JSON.stringify({input,model:'bge-m3'})});
      if(!res.ok)return null;
      const result=await res.json() as {data:{index:number;embedding:number[]}[]};
      if(result.data.length!==input.length)return null;
      for(const [idx,row] of result.data.sort((a,b)=>a.index-b.index).entries()){
        const v=row.embedding;
        if(row.index!==idx||v.length!==1024||!v.every(Number.isFinite))return null;
        const norm=Math.hypot(...v);
        if(!norm)return null;
        vec.push(v.map(x=>x/norm));
      }
    }
    const order=rows.map((row,i)=>({id:row.id,score:vec[0]!.reduce((total,n,k)=>total+n*vec[i+1]![k]!,0)})).sort((a,b)=>b.score-a.score);
    return {model:'bge-m3-f16',dimensions:1024,order,documents:rows.length,scope:'confirmed-only'};
  }catch{return null}
  finally{clearTimeout(timeout);if(proc.exitCode===null)proc.kill();indexing=false}
}

function parseArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((x): x is string => typeof x === 'string');
  return [];
}

/**
 * 从 JSON 文件幂等装载知识库到 DB。返回本次落库统计。
 * 文件缺失或损坏时返回 0 条目 + 真实 source，不伪造成功。
 */
export function loadKnowledge(db: WorksDb, jsonPath: string): KnowledgeStats {
  let file: KnowledgeFile;
  try {
    const text = fs.readFileSync(jsonPath, 'utf-8');
    file = JSON.parse(text) as KnowledgeFile;
    if (!file || !Array.isArray(file.entries)) throw new Error('entries 缺失');
  } catch (err) {
    return {
      total: 0,
      byScope: {},
      source: `ERROR: ${err instanceof Error ? err.message : String(err)}`,
      loadedAt: new Date().toISOString(),
    };
  }

  const now = db.now();
  const stmt = db.raw.prepare(
    `INSERT INTO software_knowledge
       (knowledge_id, scope, page, intent, keywords_json, question, answer,
        steps_json, boundaries_json, tone, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(knowledge_id) DO UPDATE SET
       scope=excluded.scope, page=excluded.page, intent=excluded.intent,
       keywords_json=excluded.keywords_json, question=excluded.question,
       answer=excluded.answer, steps_json=excluded.steps_json,
       boundaries_json=excluded.boundaries_json, tone=excluded.tone,
       source=excluded.source, created_at=excluded.created_at`,
  );

  for (const e of file.entries) {
    if (!e || typeof e.id !== 'string' || !e.id) continue;
    stmt.run(
      e.id,
      String(e.scope ?? 'UNKNOWN'),
      String(e.page ?? 'N/A'),
      String(e.intent ?? ''),
      JSON.stringify(parseArray(e.keywords)),
      String(e.question ?? ''),
      String(e.answer ?? ''),
      JSON.stringify(parseArray(e.steps)),
      JSON.stringify(parseArray(e.boundaries)),
      String(e.tone ?? 'neutral'),
      String(e.source ?? 'UNKNOWN'),
      now,
    );
  }
  return knowledgeStats(db, jsonPath);
}

/** 统计真实落库条目；byScope 从行推导。 */
export function knowledgeStats(db: WorksDb, jsonPath: string): KnowledgeStats {
  const rows = db.raw
    .prepare('SELECT scope, COUNT(*) AS n FROM software_knowledge GROUP BY scope')
    .all() as unknown as readonly { scope: string; n: number }[];
  const byScope: Record<string, number> = {};
  let total = 0;
  for (const r of rows) {
    byScope[r.scope] = Number(r.n);
    total += Number(r.n);
  }
  let source = path.basename(jsonPath);
  try {
    const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf-8')) as { generator?: string };
    if (parsed.generator) source = parsed.generator;
  } catch {
    source = `READ_ERROR: ${source}`;
  }
  return { total, byScope, source, loadedAt: new Date().toISOString() };
}

/**
 * 关键词检索：对 question / intent / answer / keywords / page 做大小写不敏感
 * 子串匹配，按命中字段加权打分。纯本地、零模型、零费用、结果可溯源。
 */
export function queryKnowledgeDb(
  db: WorksDb,
  query: string,
  scope?: string,
  limit = 6,
): readonly KnowledgeHit[] {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return [];
  let sql = 'SELECT * FROM software_knowledge';
  const params: unknown[] = [];
  if (scope && scope !== 'all') {
    sql += ' WHERE scope = ?';
    params.push(scope);
  }
  const rows = db.raw.prepare(sql).all(...(params as never[])) as unknown as readonly Record<string, unknown>[];

  // 中文没有空格分词：把查询拆成 ASCII 词 + CJK 连续片段的 2-gram，
  // 这样「工作台怎么用」也能命中关键词「工作台」。
  const terms: string[] = [];
  for (const part of q.split(/\s+/).filter(Boolean)) {
    if (/^[\x00-\x7f]+$/.test(part)) {
      terms.push(part);
      continue;
    }
    const cjkRuns = part.match(/[\u4e00-\u9fa5]+/g) ?? [];
    for (const run of cjkRuns) {
      if (run.length <= 4) terms.push(run);
      for (let i = 0; i + 2 <= run.length; i += 1) terms.push(run.slice(i, i + 2));
    }
    const asciiInPart = part.match(/[a-z0-9]+/g) ?? [];
    terms.push(...asciiInPart);
  }
  const uniqueTerms = [...new Set(terms)].filter((t) => t.length > 0);

  const scored = rows.map((r) => {
    const question = String(r.question ?? '').toLowerCase();
    const intent = String(r.intent ?? '').toLowerCase();
    const answer = String(r.answer ?? '').toLowerCase();
    const page = String(r.page ?? '').toLowerCase();
    const keywords = parseArray(r.keywords_json).map((k) => k.toLowerCase());
    let score = 0;
    for (const term of uniqueTerms) {
      if (question.includes(term)) score += 5;
      if (intent.includes(term)) score += 3;
      if (keywords.some((k) => k.includes(term) || term.includes(k))) score += 4;
      if (answer.includes(term)) score += 1;
      if (page.includes(term)) score += 1;
    }
    return { row: r, score };
  });

  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => ({
      id: String(s.row.knowledge_id),
      scope: String(s.row.scope),
      page: String(s.row.page),
      intent: String(s.row.intent),
      question: String(s.row.question),
      answer: String(s.row.answer),
      steps: parseArray(s.row.steps_json),
      boundaries: parseArray(s.row.boundaries_json),
      tone: String(s.row.tone),
      score: s.score,
    }));
}
