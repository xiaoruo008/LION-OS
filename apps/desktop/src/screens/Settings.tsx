import { useCallback, useEffect, useState } from 'react';
import { call, type ConnectorView, type CreditEntryView, type CreditStatusView, type ModelCallRow, type SourceStatusRow, type WorkerHealthRow } from '../api.ts';
import { Badge, Btn, Card, Field, useToast } from '../ui.tsx';
import { useApp } from '../ctx.tsx';
import { ProviderGuide } from '../components/ProviderGuide.tsx';
import type { ClientApiProviderView as ApiProviderView, ClientApiTestResult as ApiTestResult, ClientProviderId as ProviderId } from '../../../../packages/core/src/ipc/contract.ts';

interface SelfTest {
  ok: boolean;
  steps: { name: string; ok: boolean; detail: string }[];
  logs: string[];
}

function ConnectorPanel() {
  const [rows, setRows] = useState<readonly ConnectorView[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void call<ConnectorView[]>('connector:list')
      .then((r) => { if (alive) setRows(r); })
      .catch((e: unknown) => { if (alive) setError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, []);

  const permKind = (p: ConnectorView['commercialPermission']): 'ok' | 'warn' | 'fail' =>
    p === 'CLEAR' ? 'ok' : p === 'PROHIBITED' ? 'fail' : 'warn';
  const availLabel: Record<ConnectorView['availabilityStatus'], string> = {
    AVAILABLE: '可用', UNAVAILABLE: '不可用', NOT_TESTED: '未测试',
  };

  return (
    <Card title="能力连接器" right={<Badge kind="info">{rows.length} 项已登记</Badge>}>
      <div className="note" style={{ lineHeight: 1.7, marginBottom: 10 }}>
        统一登记外部能力与其接入方式、许可、数据边界和真实健康状态。未探测的能力一律显示「未测试」，绝不把代码存在当成能力可用；密钥不在此展示。
      </div>
      {error && <div className="note" style={{ color: '#c0392b' }}>{error}</div>}
      {rows.length === 0 ? <div className="note">正在读取连接器清单…</div> : (
        <table>
          <thead>
            <tr><th>能力</th><th>接入</th><th>数据</th><th>许可/商用</th><th>状态</th><th>适合度</th></tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.connectorId}>
                <td>
                  <strong>{c.name}</strong>
                  <div className="muted">{c.capabilityType} · {c.version}</div>
                </td>
                <td>{c.integrationType}<div className="muted">{c.localOrRemote}</div></td>
                <td>{c.dataBoundary === 'LEAVES_MACHINE' ? '数据出机' : c.dataBoundary === 'LOCAL_ONLY' ? '仅本机' : '未知'}</td>
                <td><Badge kind={permKind(c.commercialPermission)}>{c.commercialPermission}</Badge><div className="muted">{c.licenseCode}</div></td>
                <td><Badge kind={c.healthStatus === 'HEALTHY' ? 'ok' : c.availabilityStatus === 'UNAVAILABLE' ? 'fail' : 'warn'}>{availLabel[c.availabilityStatus]}</Badge></td>
                <td>{c.fitForLion}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

function CreditPanel() {
  const [status, setStatus] = useState<CreditStatusView | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await call<CreditStatusView>('credits:status'));
    } catch {
      setStatus(null);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => { void load(); }, 10000);
    return () => clearInterval(timer);
  }, [load]);

  const kindLabel = (kind: CreditEntryView['providerKind']): string =>
    kind === 'VIDEO' ? '生视频' : kind === 'IMAGE' ? '生图' : '大语言模型';

  return (
    <Card title="预算与消费">
      <div className="note" style={{ lineHeight: 1.7, marginBottom: 10 }}>
        此处显示 LION OS 已登记的外部服务消费。本地制作不产生外部扣费记录。实际账户余额以服务商记录为准。
      </div>
      <table>
        <tbody>
          <tr><th>已用积分</th><td>{status ? status.spentPoints.toLocaleString() : '—'}</td></tr>
        </tbody>
      </table>
      {status && status.entries.length > 0 ? (
        <table style={{ marginTop: 10 }}>
          <thead>
            <tr><th>能力</th><th>服务商</th><th>模型</th><th>扣分</th><th>时间</th></tr>
          </thead>
          <tbody>
            {status.entries.map((e) => (
              <tr key={e.entryId}>
                <td>{kindLabel(e.providerKind)}</td>
                <td>{e.providerId}</td>
                <td className="mono">{e.modelId || '—'}</td>
                <td>-{e.points}</td>
                <td>{e.createdAt}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="note" style={{ marginTop: 8 }}>
          暂无外部调用扣费记录。内部生成与本地剪辑不产生积分明细。
        </div>
      )}
    </Card>
  );
}

function ApiConfigCenter({ maintenance, focusVideo }: { maintenance: boolean; focusVideo:boolean }) {
  const toast = useToast();
  const app = useApp();
  const [video, setVideo] = useState<ProviderId>('longxiabot');
  const [providers, setProviders] = useState<ApiProviderView[]>([]);
  const [draft, setDraft] = useState<Record<string, Record<string, string>>>({});
  const [tests, setTests] = useState<Partial<Record<ProviderId, ApiTestResult>>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [local,setLocal] = useState<{vln:boolean;tts:boolean;stt:boolean;adapters:readonly string[]}|null>(null);
  const [loadError,setLoadError] = useState(false);

  const load = useCallback(async () => {
    try {
      const list = await call<ApiProviderView[]>('clientApi:list');
      setProviders(list);
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (focusVideo && providers.length) document.getElementById('video-service-authorization')?.scrollIntoView({block:'center'});
  }, [focusVideo,providers]);
  useEffect(() => { void call<NonNullable<typeof local>>('companion:capabilities').then(setLocal).catch(()=>undefined); },[]);

  const setField = (provider: ProviderId, key: string, value: string): void => {
    setDraft((prev) => ({ ...prev, [provider]: { ...(prev[provider] ?? {}), [key]: value } }));
  };

  const save = async (p: ApiProviderView): Promise<void> => {
    setBusy(p.id);
    try {
      const fields: Record<string, string> = {};
      for (const f of p.fields) {
        const v = draft[p.id]?.[f.key]?.trim();
        if (v) fields[f.key] = v;
      }
      if (Object.keys(fields).length === 0) {
        toast('warn', '请先填写要保存的配置');
        return;
      }
      if (p.id==='seedance' && fields.SEEDANCE_API_KEY && !maintenance && !p.fields.find(f=>f.key==='SEEDANCE_PROVIDER')?.configured) {
        fields.SEEDANCE_PROVIDER='MOYU';
        fields.SEEDANCE_BASE_URL='https://www.moyu.info';
      }
      const next = await call<ApiProviderView>('clientApi:save', { provider: p.id, fields });
      setProviders((prev) => prev.map((x) => (x.id === p.id ? next : x)));
      setDraft((prev) => ({ ...prev, [p.id]: {} }));
      setTests(({ [p.id]: unused, ...rest }) => rest);
      toast('ok', `${p.label} 已保存到本机加密保管库`);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const test = async (p: ApiProviderView): Promise<void> => {
    setBusy(p.id);
    try {
      const r = await call<ApiTestResult>('clientApi:test', { provider: p.id });
      setTests((prev) => ({ ...prev, [p.id]: r }));
      toast(r.status === 'PASS' ? 'ok' : 'warn', r.status === 'PASS' ? '已验证模型目录连接' : '请查看服务返回的连接状态');
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const toggle = async (p: ApiProviderView): Promise<void> => {
    setBusy(p.id);
    try {
      const next = await call<ApiProviderView>('clientApi:setEnabled', {
        provider: p.id,
        enabled: !p.enabled,
      });
      setProviders((prev) => prev.map((x) => (x.id === p.id ? next : x)));
      setTests(({ [p.id]: unused, ...rest }) => rest);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (p: ApiProviderView): Promise<void> => {
    if (!window.confirm(`确定删除 ${p.label} 在本机保存的全部配置吗？`)) return;
    setBusy(p.id);
    try {
      const next = await call<ApiProviderView>('clientApi:delete', { provider: p.id });
      setProviders((prev) => prev.map((x) => (x.id === p.id ? next : x)));
      setDraft((prev) => ({ ...prev, [p.id]: {} }));
      setTests(({ [p.id]: unused, ...rest }) => rest);
      toast('ok', '已删除本机配置');
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const statusKind = (s: string): 'ok' | 'warn' | 'fail' =>
    s === 'CONFIGURED' || s === 'PASS' ? 'ok' : s === 'WAITING_FOR_CONFIGURATION' ? 'warn' : 'fail';

  return (
    <Card title="AI 服务中心" right={<Badge kind="ok">密钥本机加密</Badge>}>
      <p className="note">LION 官方服务尚未开通。自带 Key 由对应服务商计费，本地能力可独立使用。</p>
      <div className="col" style={{ gap: 12 }}>
        {!maintenance && <dl className="loop05-facts">
          <dt>商品识别</dt><dd>{local ? local.vln ? '本地识别组件已就绪' : '当前不可用' : '正在检查'}</dd>
          <dt>任务理解</dt><dd>{local?.adapters.includes('llm') ? '已检测到本地理解组件' : '等待本地服务'}</dd>
          <dt>语音与字幕</dt><dd>{local?.stt && local.tts ? '已检测到语音识别与朗读' : '语音服务待检查'}</dd>
        </dl>}
        <div id="video-service-authorization" className="row" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
          <label>视频服务商{' '}<select value={video} onChange={event => {
            setDraft({});
            setVideo(event.target.value as ProviderId);
          }}>
            {providers.filter(provider => provider.capability === 'VIDEO').map(p => <option value={p.id} key={p.id}>{p.label}</option>)}
          </select></label>
          {app.navParams?.projectId && <Btn sm onClick={() => app.goto('workspace')}>返回原订单</Btn>}
        </div>
        {loadError && <p role="status">暂时无法读取服务配置。 <Btn sm onClick={() => void load()}>重试</Btn></p>}
        {providers.filter(p => p.capability !== 'VIDEO' || p.id === video).sort((a, b) => Number(b.capability === 'VIDEO') - Number(a.capability === 'VIDEO')).map((p) => {
          const t = tests[p.id] ?? p.lastTest;
          const label = p.id === 'image' ? '图片创作' : p.capability === 'VIDEO' ? '自带 Key · ' + p.label : '任务理解 · 云服务';
          const status = p.status === 'DISABLED' ? '已停用' : t?.status === 'PASS' ? '目录已连接' : t?.status === 'FAIL' ? '连接未通过' : p.status === 'CONFIGURED' ? '已配置，待测试' : '待授权';
          return (
          <details key={p.id}
            open={maintenance || p.capability === 'VIDEO' || undefined} className="col" style={{ gap: 8, border: '1px solid rgba(127,127,127,.25)', borderRadius: 8, padding: 10 }}>
            <summary>{label} · {status}</summary>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <strong>{p.label}</strong>
                <Badge kind="ok">{p.capabilityLabel}</Badge>
              </div>
              <Badge kind={statusKind(p.status)}>{maintenance ? p.status : status}</Badge>
            </div>
            {(p.id === 'longxiabot' || p.id === 'zerofa') && <p className="note">
              {p.id === 'longxiabot' ? '适用于控制台显示 longxiabot.com 的账户。' : '适用于控制台显示 api.fornai.im 的账户。'}
            </p>}
            {p.fields.filter(f => maintenance || f.kind === 'secret').map((f) => (
              <Field key={f.key} label={f.label}>
                <input
                  type={f.kind === 'secret' ? 'password' : 'text'}
                  aria-label={p.label + ' ' + f.label}
                  autoComplete={f.kind === 'secret' ? 'new-password' : 'off'}
                  placeholder={f.kind === 'secret' && f.configured ? '已保存，输入新值才会替换' : f.value}
                  value={draft[p.id]?.[f.key] ?? ''}
                  onChange={(e) => setField(p.id, f.key, e.target.value)}
                />
              </Field>
            ))}
            <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
              <Btn sm onClick={() => void save(p)} disabled={busy === p.id}>保存</Btn>
              <Btn sm onClick={() => void test(p)} disabled={busy === p.id}>测试连接</Btn>
              <Btn sm onClick={() => void toggle(p)} disabled={busy === p.id}>
                {p.enabled ? '停用' : '启用'}
              </Btn>
              <Btn sm onClick={() => void remove(p)} disabled={busy === p.id}>删除</Btn>
            </div>
            {t && (
              <div className="note" style={{ wordBreak: 'break-all' }}>
                {t.detail}
                {maintenance && t.httpStatus !== null && `（HTTP ${t.httpStatus}）`}
                {!!t.videoModels?.length && <ul aria-label="账户可见视频模型">{t.videoModels.map(model => <li key={model}>{model}</li>)}</ul>}
              </div>
            )}
          </details>
          );
        })}
        <ProviderGuide />
      </div>
    </Card>
  );
}

export function Settings({ maintenance = false }: { maintenance?: boolean }) {
  const app = useApp();
  const toast = useToast();
  const [health, setHealth] = useState<WorkerHealthRow | null>(null);
  const [caps, setCaps] = useState<Record<string, unknown> | null>(null);
  const [sources, setSources] = useState<SourceStatusRow[]>([]);
  const [logs, setLogs] = useState<string[]>([]);
  const [self, setSelf] = useState<SelfTest | null>(null);
  const [llmPrompt, setLlmPrompt] = useState('Reply with exactly: LION OS OK');
  const [llmResult, setLlmResult] = useState<ModelCallRow | null>(null);
  const [ttsResult, setTtsResult] = useState<ModelCallRow | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [h, s, l] = await Promise.all([
        call<WorkerHealthRow>('worker:health'),
        call<SourceStatusRow[]>('source:status'),
        call<string[]>('system:logs', { file: 'app.jsonl', lines: 60 }),
      ]);
      setHealth(h); setSources(s); setLogs(l);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => { if (maintenance) void load(); }, [load, maintenance]);

  const restart = async (): Promise<void> => {
    try {
      const h = await call<WorkerHealthRow>('worker:restart');
      setHealth(h);
      toast(h.alive ? 'ok' : 'err', h.alive ? `worker 已重启 pid=${h.pid}` : 'worker 仍不可用');
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    }
  };

  const runSelfTest = async (): Promise<void> => {
    setBusy(true);
    try {
      const r = await call<SelfTest>('selftest:run');
      setSelf(r);
      setLogs(r.logs ?? []);
      toast(r.ok ? 'ok' : 'warn', r.ok ? '自检全部通过' : '自检存在失败项');
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const callLlm = async (): Promise<void> => {
    setBusy(true);
    try {
      const r = await call<ModelCallRow>('model:call', { capability: 'llm', payload: { prompt: llmPrompt } });
      setLlmResult(r);
      toast(r.ok ? 'ok' : 'err', r.ok ? `LLM 返回（${r.durationMs}ms）` : (r.error ?? '失败'));
    } finally {
      setBusy(false);
    }
  };

  const callTts = async (): Promise<void> => {
    setBusy(true);
    try {
      const r = await call<ModelCallRow>('model:call', { capability: 'tts', payload: { text: 'LION OS local voice check.', lang: 'en' } });
      setTtsResult(r);
      toast(r.ok ? 'ok' : 'err', r.ok ? `TTS 完成（${r.durationMs}ms）` : (r.error ?? '失败'));
    } finally {
      setBusy(false);
    }
  };

  const capabilities = async (): Promise<void> => {
    try {
      const r = await call<ModelCallRow>('model:call', { capability: 'llm', payload: { prompt: 'ping' } });
      void r;
      const raw = await call<{ alive: boolean }>('worker:health');
      void raw;
      const c = await call<Record<string, unknown>>('app:info');
      setCaps(c as Record<string, unknown>);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className={maintenance ? 'grid c2' : 'col'}>
      {maintenance && <div className="col" style={{ gap: 12 }}>
        <Card
          title="Python Worker"
          right={<Badge kind={health?.alive ? 'ok' : 'fail'}>{health?.alive ? '在线' : '离线'}</Badge>}
        >
          <table>
            <tbody>
              <tr><th>PID</th><td className="mono">{health?.pid ?? '—'}</td></tr>
              <tr><th>协议版本</th><td className="mono">v{health?.protocolVersion ?? '?'}</td></tr>
              <tr><th>崩溃重启次数</th><td className="mono">{health?.restarts ?? 0}</td></tr>
              <tr><th>最后错误</th><td className="mono" style={{ wordBreak: 'break-all' }}>{health?.lastError ?? '无'}</td></tr>
            </tbody>
          </table>
          <div className="row" style={{ marginTop: 10 }}>
            <Btn onClick={restart}>重启 Worker</Btn>
            <Btn onClick={runSelfTest} disabled={busy}>运行自检</Btn>
            <Btn onClick={capabilities}>读取环境</Btn>
          </div>
          {self && (
            <table style={{ marginTop: 10 }}>
              <tbody>
                {self.steps.map((s) => (
                  <tr key={s.name}>
                    <td><Badge kind={s.ok ? 'ok' : 'fail'}>{s.ok ? 'OK' : 'FAIL'}</Badge></td>
                    <td className="mono">{s.name}</td>
                    <td className="note" style={{ wordBreak: 'break-all' }}>{s.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        <Card title="本地模型冒烟调用">
          <div className="col">
            <Field label="LLM 提示词">
              <div className="row">
                <input type="text" value={llmPrompt} onChange={(e) => setLlmPrompt(e.target.value)} />
                <Btn onClick={callLlm} disabled={busy}>调用 LLM</Btn>
              </div>
            </Field>
            {llmResult && (
              <pre className="log">{JSON.stringify(llmResult, null, 2).slice(0, 1200)}</pre>
            )}
            <div className="row">
              <Btn onClick={callTts} disabled={busy}>调用 TTS</Btn>
              {ttsResult && <span className="note mono">{ttsResult.ok ? `ok ${ttsResult.durationMs}ms` : ttsResult.error}</span>}
            </div>
            <div className="note">
              OCR / VLM / ASR 需要真实文件，请在「参考分析」里跑完整链路 —— 那里会用同一套 worker 真实调用。
            </div>
          </div>
        </Card>

        <Card title="日志（logs/app.jsonl 末尾）">
          <pre className="log">{logs.length ? logs.join('\n') : '(空)'}</pre>
        </Card>
      </div>}

      <div className="col" style={{ gap: 12 }}>
        <ApiConfigCenter maintenance={maintenance} focusVideo={app.navParams?.provider==='seedance'} />
        {maintenance && <CreditPanel />}
        <Card title="数据与备份">
          {!maintenance && <div className="note">使用启动目录中的备份和恢复入口管理工作资料。维护前请关闭 LION OS。</div>}
          {maintenance && <>
          <table>
            <tbody>
              <tr><th>Works DB</th><td className="mono" style={{ wordBreak: 'break-all' }}>%LOCALAPPDATA%\LIONOS\data\works.db</td></tr>
              <tr><th>资产</th><td className="mono" style={{ wordBreak: 'break-all' }}>%LOCALAPPDATA%\LIONOS\assets\&lt;projectId&gt;</td></tr>
              <tr><th>日志</th><td className="mono" style={{ wordBreak: 'break-all' }}>%LOCALAPPDATA%\LIONOS\logs</td></tr>
              <tr><th>备份</th><td className="mono" style={{ wordBreak: 'break-all' }}>%LOCALAPPDATA%\LIONOS\backups</td></tr>
            </tbody>
          </table>
          <div className="row" style={{ marginTop: 8 }}>
            <Btn sm onClick={async () => {
              const d = await call<string>('works:dir');
              await call('system:openPath', { target: d });
            }}>打开数据目录</Btn>
          </div></>}
        </Card>

        {maintenance && <><ConnectorPanel /><Card title="数据源授权状态">
          <table>
            <thead><tr><th>来源</th><th>状态</th><th>限制</th></tr></thead>
            <tbody>
              {sources.map((s) => (
                <tr key={s.source}>
                  <td>{s.source}</td>
                  <td><Badge kind={s.authState === 'AUTHORIZED' ? 'ok' : s.authState === 'DEGRADED' ? 'warn' : 'fail'}>{s.authState}</Badge></td>
                  <td className="note" style={{ maxWidth: 260 }}>{s.limitation}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <Card title="凭证与费用">
          <div className="note" style={{ lineHeight: 1.8 }}>
            API 密钥通过上方配置中心写入 Windows DPAPI 保管库，只由主进程读取，不写入日志、不注入前端、不进入 Git。
            需要 YouTube 官方指标时仍可设置 <span className="mono">LIONOS_YOUTUBE_API_KEY</span>。
            任何非零付费调用还需要 <span className="mono">LIONOS_BUDGET_APPROVED=1</span> 才会解锁。
          </div>
          {caps && <pre className="log">{JSON.stringify(caps, null, 2)}</pre>}
        </Card></>}
      </div>
    </div>
  );
}
