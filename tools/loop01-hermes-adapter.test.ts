import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WorksDb } from '../apps/desktop/electron/works-db.ts';
import { WorksRepo } from '../apps/desktop/electron/works-repo.ts';
import { VideoPlanConstraint } from '../apps/desktop/electron/native-video-plan.ts';
import {
  createHermesReceiptStore, requestFingerprint, parseStreamResult, submitTask, recoverTask, queryTask,
  type HermesTaskRecord, type HermesAdapterDeps, type HermesTaskRequest,
} from '../apps/desktop/electron/hermes-adapter-service.ts';

import { parseAstraUsage, astraReviewRoute } from '../apps/desktop/electron/model-router-service.ts';

test('Astra review requires a matching model and complete bounded usage', () => {
  const r={model:astraReviewRoute.model,id:'resp_test',status:'completed',usage:{input_tokens:100,output_tokens:25,total_tokens:125}};
  assert.equal(parseAstraUsage(r).estimatedUsd,0.0018);
  assert.throws(()=>parseAstraUsage({...r,model:'other'}));
  assert.throws(()=>parseAstraUsage({...r,status:'incomplete'}));
  assert.throws(()=>parseAstraUsage({...r,usage:{...r.usage,total_tokens:0}}));
  assert.throws(()=>parseAstraUsage({...r,usage:{...r.usage,input_tokens_details:{cached_tokens:101}}}));
});

test('Astra uses the scoped gateway once and never falls back to CLI', async () => {
  const {deps,execCalls}=makeDeps();
  const route={mode:'ASTRA_REVIEW' as const,modelId:astraReviewRoute.model};
  const task=req({transport:'HTTP_GATEWAY'});
  let count=0;
  const scoped={...deps,modelRoute:route,reviewGateway:async()=>{count++;throw Error('unavailable');}};
  assert.equal((await submitTask(task,{...scoped,modelRoute:undefined})).state,'BLOCKED');
  assert.equal((await submitTask(req(),scoped)).state,'BLOCKED');
  assert.equal((await submitTask(task,scoped)).state,'BLOCKED');
  assert.equal((await submitTask(task,scoped)).state,'DUPLICATE');
  assert.equal(count,1);
  assert.equal(execCalls.length,0);
});

function makeDeps(opts: {
  stdout?: string;
  execThrows?: string;
} = {}): { deps: HermesAdapterDeps; store: Map<string, HermesTaskRecord>; execCalls: string[][] } {
  const store = new Map<string, HermesTaskRecord>();
  const execCalls: string[][] = [];
  const stdout = opts.stdout ?? [
    '{"type":"progress","text":"thinking"}',
    '{"type":"result","session_id":"sess_real_001","text":"blueprint output","tokens":{"input":10,"output":20},"exit_code":0}',
  ].join('\n');
  const deps: HermesAdapterDeps = {
    now: () => '2026-12-05T18:00:00.000Z',
    cliPath: 'C:/tools/hermes.exe',
    exec: (cmd, args) => {
      execCalls.push([cmd, ...args]);
      if (opts.execThrows) throw new Error(opts.execThrows);
      return stdout;
    },
    store: {
      get: (_projectId, taskId) => taskId ? store.get(taskId) ?? null : null,
      claim: (record) => {
        if (store.has(record.taskId)) return false;
        store.set(record.taskId, record);
        return true;
      },
      put: (record) => { store.set(record.taskId, record); },
    },
  };
  return { deps, store, execCalls };
}

function req(overrides: Partial<HermesTaskRequest> = {}): HermesTaskRequest {
  return {
    taskId: 'task_001', projectId: 'proj_001',
    requestBody: 'make a video',
    ...overrides,
  };
}

test('LOOP01-A1 指纹幂等：同请求不同时间戳仍同指纹', () => {
  const a = requestFingerprint(req());
  const b = requestFingerprint(req({ taskId: 'task_001' }));
  const c = requestFingerprint(req({ requestBody: 'different' }));
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('LOOP01-A2 stream-json 真实解析 session/tokens/exit_code，不伪造', () => {
  const r = parseStreamResult([
    'not json',
    '{"type":"result","session_id":"s1","text":"ok","tokens":{"input":3},"exit_code":0}',
  ].join('\n'));
  assert.equal(r.sessionId, 's1');
  assert.equal(r.resultText, 'ok');
  assert.equal((r.tokens as { input: number }).input, 3);
  assert.equal(r.exitCode, 0);
  const empty = parseStreamResult('no result line');
  assert.equal(empty.sessionId, null);
  assert.equal(empty.exitCode, null);
});

test('oneshot 仅使用 stdin 和受限规划工具', async () => {
  const { deps, execCalls } = makeDeps();
  const r = await submitTask(req(), deps);
  assert.equal(r.state, 'SUCCEEDED');
  assert.equal(r.sessionId, 'sess_real_001');
  assert.equal(r.humanReviewRequired, true);
  assert.deepEqual(execCalls[0], [
    'C:/tools/hermes.exe', 'chat', '--query-file', '-',
    '--oneshot', '--format', 'stream-json', '--ignore-rules', '--toolsets', 'todo',
  ]);
});

test('structured plan checks timeline validity before interpreting natural-language refusals', async () => {
  const draft = JSON.stringify({ audioPlan: 'Do not add new audio.', clips: [] });
  const stdout = JSON.stringify({ type: 'result', session_id: 'session', text: draft, exit_code: 0 });
  const { deps } = makeDeps({ stdout });
  const seen: string[] = [];
  const validateResult = (plan: string) => { seen.push(plan); throw new Error('Missing usable clips'); };
  const failed = await submitTask(req(), { ...deps, validateResult });
  assert.deepEqual(seen, [draft]);
  assert.equal(failed.state, 'FAILED');
  assert.equal(failed.error, 'Missing usable clips');
  assert.equal(failed.sessionId, 'session');
  const successful = await submitTask(req({ taskId: 'valid' }), { ...deps, validateResult: () => {} });
  assert.equal(successful.state, 'SUCCEEDED');
  const ordinary = makeDeps({ stdout: JSON.stringify({ type: 'result', session_id: 'other', text: 'No confirmed plan', exit_code: 0 }) });
  assert.equal((await submitTask(req(), { ...ordinary.deps, validateResult })).state, 'FAILED');
});

test('one semantic repair uses structured facts and retains both sessions under one task', async () => {
  const { deps, store } = makeDeps();
  const bodies:string[]=[];
  const result = await submitTask(req(), { ...deps, repairPlanOnce:true,
    exec:(_cmd,_args,body)=>{
      bodies.push(body);
      return JSON.stringify({type:'result',session_id:`session-${bodies.length}`,text:JSON.stringify({duration:bodies.length===1?2000:6000}),exit_code:0});
    },
    validateResult:text=>{
      const {duration}=JSON.parse(text);
      if(duration<5180)throw new VideoPlanConstraint('TIMELINE_SHORTER_THAN_NARRATION','too short',{timelineMs:duration,narrationMs:5180});
    },
  });
  assert.equal(result.state,'SUCCEEDED');
  assert.equal(result.attempts,2);
  assert.match(bodies[1]!,/"code":"TIMELINE_SHORTER_THAN_NARRATION","timelineMs":2000,"narrationMs":5180/);
  assert.deepEqual(store.get(result.taskId)?.planAttempts,[{sessionId:'session-1',constraint:'TIMELINE_SHORTER_THAN_NARRATION'},
    {sessionId:'session-2',constraint:null}]);
  assert.equal((await submitTask(req(),deps)).state,'DUPLICATE');
});

test('transport failure cannot consume a planning retry; a second constraint failure stops',async()=>{
  const missing=makeDeps({execThrows:'uncertain transport'});
  const failed=await submitTask(req(),{...missing.deps,repairPlanOnce:true,validateResult:()=>{}});
  assert.equal(failed.state,'BLOCKED');
  assert.equal(missing.execCalls.length,1);
  const invalid=makeDeps();
  const rejected=await submitTask(req(),{...invalid.deps,repairPlanOnce:true,validateResult:()=>{
    throw new VideoPlanConstraint('CLIP_OUT_OF_BOUNDS','source too short',{availableMs:1000,durationMs:2000});
  }});
  assert.equal(rejected.state,'FAILED');
  assert.equal(invalid.execCalls.length,2);
});

test('并发重复提交只启动一次 CLI', async () => {
  const { deps, execCalls } = makeDeps();
  const [first, second] = await Promise.all([submitTask(req(), deps), submitTask(req(), deps)]);
  assert.equal(first.state, 'SUCCEEDED');
  assert.equal(second.state, 'DUPLICATE');
  assert.equal(execCalls.length, 1, 'CLI 只能执行一次');
});

test('恢复成功任务时读取原会话', async () => {
  const { deps, execCalls } = makeDeps();
  await submitTask(req(), deps);
  const recovered = recoverTask(req(), deps);
  assert.equal(recovered.state, 'SUCCEEDED');
  assert.equal(recovered.sessionId, 'sess_real_001');
  assert.equal(execCalls.length, 1);
});

test('进程异常且提交结果未知时保留记录，不重试', async () => {
  const { deps, execCalls } = makeDeps({ execThrows: 'Gateway inaccessible' });
  const first = await submitTask(req(), deps);
  assert.equal(first.state, 'BLOCKED');
  assert.ok(!first.error?.includes('Gateway inaccessible'));
  const recovered = recoverTask(req(), deps);
  assert.equal(recovered.state, 'BLOCKED');
  assert.equal(recovered.attempts, 1);
  assert.equal(execCalls.length, 1);
});

test('显式请求未接入的 HTTP Gateway 不触发其他通道', async () => {
  const { deps, execCalls } = makeDeps();
  const r = await submitTask(req({ transport: 'HTTP_GATEWAY' }), deps);
  assert.equal(r.state, 'BLOCKED');
  assert.equal(r.transport, 'HTTP_GATEWAY');
  assert.match(r.error ?? '', /HTTP Gateway/);
  assert.equal(execCalls.length, 0);
});

test('无真实会话和结果时标记失败', async () => {
  const { deps } = makeDeps({ stdout: '{"type":"result","exit_code":0}' });
  const r = await submitTask(req(), deps);
  assert.equal(r.state, 'FAILED');
});

test('LOOP01-A9 queryTask 只读不触发提交', () => {
  const { deps, execCalls } = makeDeps();
  assert.equal(queryTask('proj_001', 'nope', deps), null);
  assert.equal(execCalls.length, 0);
});

test('Hermes receipt survives reopening Works and isolates task IDs by project', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lion-hermes-test-'));
  const options = { dbPath: path.join(dir, 'works.db') };
  let db = new WorksDb(options);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let repo = new WorksRepo(db);
  const workspace = repo.ensureDefaultWorkspace();
  const project = repo.createProject(workspace.workspaceId, 'Hermes receipt test');
  const { deps, execCalls } = makeDeps();
  const request = req({ projectId: project.projectId });
  await submitTask(request, { ...deps, store: createHermesReceiptStore(repo) });
  db.close();
  db = new WorksDb(options);
  repo = new WorksRepo(db);
  const restarted = { ...deps, store: createHermesReceiptStore(repo) };
  assert.equal(queryTask(project.projectId, request.taskId, restarted)?.sessionId, 'sess_real_001');
  assert.equal(queryTask('another_project', request.taskId, restarted), null);
  assert.equal((await submitTask(request, restarted)).state, 'DUPLICATE');
  await assert.rejects(submitTask({ ...request, requestBody: 'other request' }, restarted), /绑定另一份请求/);
  assert.equal(execCalls.length, 1);
});
