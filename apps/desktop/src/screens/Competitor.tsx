import { useCallback, useEffect, useState } from 'react';
import {
  call, fmtMs, fmtNum, type CompetitorRow, type ReferenceRow, type SearchResultRow, type SourceStatusRow,
} from '../api.ts';
import { Badge, Btn, Card, Empty, Field, useToast } from '../ui.tsx';
import { useApp } from '../ctx.tsx';

export function Competitor() {
  const app = useApp();
  const toast = useToast();
  const [sources, setSources] = useState<SourceStatusRow[]>([]);
  const [query, setQuery] = useState('eyewear ugc review');
  const [region, setRegion] = useState('NG');
  const [language, setLanguage] = useState('en');
  const [limit, setLimit] = useState(20);
  const [adStatus, setAdStatus] = useState<'ALL' | 'ORGANIC' | 'PAID'>('ALL');
  const [result, setResult] = useState<SearchResultRow | null>(null);
  const [refs, setRefs] = useState<ReferenceRow[]>([]);
  const [manualUrl, setManualUrl] = useState('');
  const [busy, setBusy] = useState(false);

  const loadRefs = useCallback(async () => {
    if (!app.projectId) return;
    try {
      setRefs(await call<ReferenceRow[]>('competitor:listRefs', { projectId: app.projectId }));
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    }
  }, [app.projectId, toast]);

  useEffect(() => { void call<SourceStatusRow[]>('source:status').then(setSources).catch(() => undefined); }, []);
  useEffect(() => { void loadRefs(); }, [loadRefs]);

  const search = async (): Promise<void> => {
    setBusy(true);
    try {
      const r = await call<SearchResultRow>('competitor:search', {
        query, region, language, limit, adStatus, publishedWithinDays: null,
      });
      setResult(r);
      toast(r.ok ? 'ok' : 'warn', r.detail);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const saveAsRef = async (row: CompetitorRow): Promise<void> => {
    if (!app.projectId) { toast('err', '先选择项目'); return; }
    try {
      const r = await call<{ ok: boolean; detail: string; ref: ReferenceRow | null }>('competitor:importUrl', {
        projectId: app.projectId, url: row.sourceUrl,
      });
      toast(r.ok ? 'ok' : 'warn', r.detail);
      await loadRefs();
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    }
  };

  const importManual = async (): Promise<void> => {
    if (!app.projectId) { toast('err', '先选择项目'); return; }
    if (!/^https?:\/\//i.test(manualUrl)) { toast('err', '请输入完整 http(s) 链接'); return; }
    try {
      const r = await call<{ ok: boolean; detail: string }>('competitor:importUrl', { projectId: app.projectId, url: manualUrl });
      toast(r.ok ? 'ok' : 'warn', r.detail);
      setManualUrl('');
      await loadRefs();
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    }
  };

  const yt = sources.find((s) => s.source === 'YOUTUBE');

  return (
    <div className="col" style={{ gap: 12 }}>
      <Card
        title="真实竞品检索"
        right={yt ? <Badge kind={yt.authState === 'AUTHORIZED' ? 'ok' : 'warn'}>{yt.source}: {yt.authState}</Badge> : null}
      >
        <div className="grid c4" style={{ gap: 10 }}>
          <Field label="关键词"><input type="text" value={query} onChange={(e) => setQuery(e.target.value)} /></Field>
          <Field label="地区码"><input type="text" value={region} onChange={(e) => setRegion(e.target.value)} /></Field>
          <Field label="语言"><input type="text" value={language} onChange={(e) => setLanguage(e.target.value)} /></Field>
          <Field label="条数"><input type="number" value={limit} min={1} max={40} onChange={(e) => setLimit(Number(e.target.value))} /></Field>
          <Field label="类型">
            <select value={adStatus} onChange={(e) => setAdStatus(e.target.value as 'ALL' | 'ORGANIC' | 'PAID')}>
              <option value="ALL">全部</option>
              <option value="ORGANIC">自然流量</option>
              <option value="PAID">付费广告</option>
            </select>
          </Field>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <Btn kind="primary" onClick={search} disabled={busy || query.trim().length < 2}>执行检索</Btn>
          {result && <span className="note">{result.detail} · 采集于 {new Date(result.collectedAt).toLocaleTimeString()} · 公式 {result.formulaVersion}</span>}
        </div>
        {yt && <div className="note" style={{ marginTop: 8 }}>{yt.limitation}</div>}
      </Card>

      {result && (
        <Card title={`检索结果（${result.results.length}）`}>
          {result.results.length === 0 ? (
            <Empty>{result.detail}</Empty>
          ) : (
            <table>
              <thead>
                <tr>
                  <th style={{ width: 42 }}>#</th>
                  <th>标题 / 频道</th>
                  <th className="num-col">时长</th>
                  <th className="num-col">播放</th>
                  <th className="num-col">赞</th>
                  <th className="num-col">评</th>
                  <th>类型</th>
                  <th>方法</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {result.results.map((r, i) => (
                  <tr key={r.videoId}>
                    <td className="mono">{i + 1}</td>
                    <td>
                      <div style={{ fontWeight: 550 }}>{r.title}</div>
                      <div className="note">{r.creator} · {r.publishedRelative ?? 'UNAVAILABLE'} · <span className="mono">{r.rankScore.toFixed(2)}</span></div>
                    </td>
                    <td className="num-col mono">{r.durationSec === null ? 'UNAVAILABLE' : fmtMs(r.durationSec * 1000)}</td>
                    <td className="num-col mono">{fmtNum(r.views.value)}</td>
                    <td className="num-col mono">{fmtNum(r.likes.value)}</td>
                    <td className="num-col mono">{fmtNum(r.comments.value)}</td>
                    <td><Badge kind={r.adStatus === 'PAID' ? 'warn' : 'plain'}>{r.adStatus}</Badge></td>
                    <td className="mono" style={{ fontSize: 10 }}>conf {r.confidence}</td>
                    <td><Btn sm onClick={() => saveAsRef(r)}>存为参考</Btn></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="note" style={{ marginTop: 8 }}>
            UNAVAILABLE = 该字段在数据源里真实缺失，未做任何估算。排序公式 {result.formulaVersion} 只使用真实字段。
          </div>
        </Card>
      )}

      <div className="grid c2">
        <Card title={`已保存参考（${refs.length}）`}>
          {refs.length === 0 ? <Empty>还没有参考视频。</Empty> : (
            <table>
              <thead><tr><th>平台</th><th>标题 / 链接</th><th>采集方式</th><th>本地文件</th></tr></thead>
              <tbody>
                {refs.map((r) => (
                  <tr key={r.refId}>
                    <td><Badge kind="plain">{r.platform}</Badge></td>
                    <td>
                      <div>{r.title ?? 'UNAVAILABLE'}</div>
                      <div className="mono note" style={{ wordBreak: 'break-all' }}>{r.sourceUrl}</div>
                    </td>
                    <td className="mono" style={{ fontSize: 10 }}>{r.collectionMethod}</td>
                    <td>{r.localAssetId ? <Badge kind="ok">已关联</Badge> : <Badge kind="warn">无文件</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        <Card title="手工导入链接">
          <div className="col">
            <Field label="公开链接" hint="TikTok / Instagram / YouTube / Meta Ad Library">
              <input type="url" value={manualUrl} onChange={(e) => setManualUrl(e.target.value)} placeholder="https://…" />
            </Field>
            <Btn onClick={importManual}>导入</Btn>
            <div className="note">
              TikTok 与 Instagram 没有可用的公开元数据端点，链接会保存但指标标记为 UNAVAILABLE；
              要分析画面请把视频文件本身导入 Works（需你合法持有该文件）。
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
