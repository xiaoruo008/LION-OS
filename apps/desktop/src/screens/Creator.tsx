import { useCallback, useEffect, useState } from 'react';
import { call, fmtMs, type AssetRow, type CreatorProfileRow, type StrategyRow } from '../api.ts';
import { Badge, Btn, Card, Empty, Field, useToast } from '../ui.tsx';
import { useApp } from '../ctx.tsx';

const PRESET_RULES = [
  '手持手机拍摄感，允许轻微自然抖动，不做稳定器式顺滑',
  '自然光或普通室内光，不打影棚柔光',
  '真实居家或街边背景，可见生活物件',
  '说话像普通人，不像广告播音',
  '不使用全屏大字，不做喊话式字幕',
  '只用直切，不做花哨商业转场',
  '商品自然持握，靠近面部或放在桌面',
  '不改变商品形状、颜色与比例',
];

const SUBTITLE_PRESET = {
  id: 'MINIMAL_UGC_V1',
  maxLines: 2,
  fontSize: 46,
  marginV: 220,
  note: '1080×1920 下字号 42–56px，最多两行，避开脸部与商品，带轻微阴影。',
};

export function Creator() {
  const app = useApp();
  const toast = useToast();
  const [strategy, setStrategy] = useState<StrategyRow | null>(null);
  const [assets, setAssets] = useState<AssetRow[]>([]);
  const [text, setText] = useState('');
  const [lang, setLang] = useState('en');
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState('');
  const [creators, setCreators] = useState<CreatorProfileRow[]>([]);
  const [name, setName] = useState('');
  const [mode, setMode] = useState<'AI_CREATOR' | 'REAL_CREATOR'>('AI_CREATOR');
  const [consent, setConsent] = useState('');

  const load = useCallback(async () => {
    if (!app.projectId) return;
    try {
      const [s, a, c] = await Promise.all([
        call<StrategyRow | null>('strategy:latest', { projectId: app.projectId }),
        call<AssetRow[]>('works:listAssets', { projectId: app.projectId }),
        call<CreatorProfileRow[]>('works:listCreators', { projectId: app.projectId }),
      ]);
      setStrategy(s);
      setAssets(a.filter((x) => x.kind === 'audio'));
      setCreators(c);
      if (s?.script && !text) setText(s.script.replace(/^\d+-\d+s:\s*/gm, '').replace(/\n+/g, ' ').slice(0, 600));
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    }
  }, [app.projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { void load(); }, [load]);

  const saveCreator = async (): Promise<void> => {
    if (!app.projectId) { toast('err', '先选择项目'); return; }
    setBusy(true);
    try {
      await call<CreatorProfileRow>('works:saveCreator', {
        projectId: app.projectId,
        mode,
        displayName: name.trim(),
        consentNote: consent.trim() || null,
        disclosureRequired: true,
      });
      setName('');
      setConsent('');
      toast('ok', '档案已保存');
      await load();
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const speak = async (): Promise<void> => {
    if (!app.projectId) { toast('err', '先选择项目'); return; }
    if (!text.trim()) { toast('err', '没有要合成的文本'); return; }
    setBusy(true);
    setDetail('Piper TTS 合成中…');
    try {
      const r = await call<{ ok: boolean; detail: string; asset: AssetRow | null }>('voice:generate', {
        projectId: app.projectId, text: text.trim(), lang,
      });
      setDetail(r.detail);
      toast(r.ok ? 'ok' : 'err', r.detail);
      await load();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setDetail(msg);
      toast('err', msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="split">
      <div className="col" style={{ gap: 12 }}>
        <Card title="UGC 风格预设" right={<Badge kind="info">NATURAL_SMARTPHONE_UGC_V1</Badge>}>
          <ul className="note" style={{ margin: 0, paddingLeft: 16, lineHeight: 1.9 }}>
            {PRESET_RULES.map((r) => <li key={r}>{r}</li>)}
          </ul>
          <div className="note" style={{ marginTop: 8 }}>
            这不是"商业广告 + AI 人物"。达不到以上任一条，就不能称为 UGC。
          </div>
        </Card>

        <Card title="配音生成（真实 TTS）">
          <div className="col">
            <Field label="配音文本" hint="默认取最近一次创意方案的脚本，可手工修改">
              <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} />
            </Field>
            <div className="row">
              <Field label="语言">
                <select value={lang} onChange={(e) => setLang(e.target.value)}>
                  <option value="en">en</option>
                  <option value="zh">zh</option>
                </select>
              </Field>
              <div style={{ alignSelf: 'flex-end' }}>
                <Btn kind="primary" onClick={speak} disabled={busy}>生成配音</Btn>
              </div>
            </div>
            {detail && <div className="note">{busy && <span className="spin" style={{ marginRight: 6 }} />}{detail}</div>}
          </div>
        </Card>

        <Card title={`音频素材（${assets.length}）`}>
          {assets.length === 0 ? <Empty>还没有音频。生成配音后会出现在这里。</Empty> : (
            <table>
              <thead><tr><th>素材</th><th className="num-col">时长</th><th className="num-col">大小</th><th></th></tr></thead>
              <tbody>
                {assets.map((a) => (
                  <tr key={a.assetId}>
                    <td className="mono">{a.relPath}<div className="note">{a.role ?? '—'}</div></td>
                    <td className="num-col mono">{fmtMs(a.durationMs)}</td>
                    <td className="num-col mono">{Math.round(a.bytes / 1024)} KB</td>
                    <td><Btn sm onClick={async () => {
                      const r = await call<{ absPath: string }>('asset:abs', { assetId: a.assetId });
                      await call('system:openPath', { target: r.absPath });
                    }}>打开</Btn></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>

      <div className="col" style={{ gap: 12 }}>
        <Card title="字幕预设">
          <table>
            <tbody>
              <tr><th>预设</th><td className="mono">{SUBTITLE_PRESET.id}</td></tr>
              <tr><th>最多行数</th><td>{SUBTITLE_PRESET.maxLines}</td></tr>
              <tr><th>字号</th><td>{SUBTITLE_PRESET.fontSize}px</td></tr>
              <tr><th>底部边距</th><td>{SUBTITLE_PRESET.marginV}px</td></tr>
            </tbody>
          </table>
          <div className="note" style={{ marginTop: 8 }}>{SUBTITLE_PRESET.note}</div>
        </Card>

        <Card title="创作者档案">
          <div className="note" style={{ lineHeight: 1.8 }}>
            当前方案使用的创作者类型：<strong>{strategy ? (/AI/i.test(strategy.persona ?? '') ? 'AI_CREATOR' : '按方案声明') : '未生成方案'}</strong>
          </div>
          <div className="note" style={{ marginTop: 6 }}>
            REAL_CREATOR 必须填写真人授权说明；AI_CREATOR 必须保留 AI 生成披露，不得伪装真实买家或编造购买经历。这两条在主进程写库前强制校验。
          </div>
        </Card>

        <Card title={`创作者档案（${creators.length}）`}>
          {creators.length === 0 ? (
            <Empty>还没有档案。填写下方表单建立第一个。</Empty>
          ) : (
            <table>
              <thead><tr><th>名称</th><th>模式</th><th>披露</th><th>授权说明</th></tr></thead>
              <tbody>
                {creators.map((c) => (
                  <tr key={c.creatorId}>
                    <td>{c.displayName}<div className="note mono">{c.creatorId}</div></td>
                    <td><Badge kind={c.mode === 'AI_CREATOR' ? 'warn' : 'info'}>{c.mode}</Badge></td>
                    <td>{c.disclosureRequired ? '必须披露' : '—'}</td>
                    <td className="note">{c.consentNote ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <div className="col" style={{ marginTop: 12 }}>
            <Field label="显示名称">
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：AI 女声口播 A" />
            </Field>
            <div className="row">
              <Field label="模式" hint="AI_CREATOR 强制披露；REAL_CREATOR 必须有授权说明">
                <select value={mode} onChange={(e) => setMode(e.target.value as 'AI_CREATOR' | 'REAL_CREATOR')}>
                  <option value="AI_CREATOR">AI_CREATOR</option>
                  <option value="REAL_CREATOR">REAL_CREATOR</option>
                </select>
              </Field>
              <div style={{ alignSelf: 'flex-end' }}>
                <Btn kind="primary" onClick={saveCreator} disabled={busy || !name.trim()}>保存档案</Btn>
              </div>
            </div>
            <Field label="授权说明" hint={mode === 'REAL_CREATOR' ? '必填：真人授权来源与范围' : '可选：备注口播风格或素材来源'}>
              <textarea rows={2} value={consent} onChange={(e) => setConsent(e.target.value)} />
            </Field>
          </div>
        </Card>
      </div>
    </div>
  );
}
