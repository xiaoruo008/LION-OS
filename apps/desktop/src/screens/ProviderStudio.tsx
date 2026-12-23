import { useEffect, useState } from 'react';
import { call, type DryRunRow, type ProviderRow } from '../api.ts';
import { Badge, Btn, Card, Empty, Field, NotImplemented, useToast } from '../ui.tsx';
import { useApp } from '../ctx.tsx';

function Studio({ mode }: { mode: 'IMAGE' | 'VIDEO' }) {
  const app = useApp();
  const toast = useToast();
  const [providers, setProviders] = useState<ProviderRow[]>([]);
  const [units, setUnits] = useState(1);
  const [dry, setDry] = useState<Record<string, DryRunRow>>({});
  const [picked, setPicked] = useState<string | null>(null);

  useEffect(() => {
    void call<ProviderRow[]>('provider:matrix').then((list) => {
      const filtered = list.filter((p) =>
        mode === 'IMAGE' ? p.capability === 'IMAGE' || p.capability === 'UGC' : p.capability !== 'IMAGE',
      );
      setProviders(filtered);
      if (filtered[0]) setPicked(filtered[0].providerId);
    }).catch(() => undefined);
  }, [mode]);

  const runDry = async (id: string): Promise<void> => {
    try {
      const r = await call<DryRunRow>('provider:dryRun', { providerId: id, units });
      setDry((d) => ({ ...d, [id]: r }));
      toast('info', `${id}: ${r.summary}`);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    }
  };

  const sel = providers.find((p) => p.providerId === picked) ?? null;

  return (
    <div className="split">
      <div className="col" style={{ gap: 12 }}>
        <Card title={mode === 'IMAGE' ? '图片生成 Provider' : '视频生成 Provider'}>
          {providers.length === 0 ? <Empty>注册表中没有该能力类别的 Provider。</Empty> : (
            <table>
              <thead>
                <tr><th>Provider</th><th>模型</th><th>能力</th><th>凭证</th><th>分辨率</th><th></th></tr>
              </thead>
              <tbody>
                {providers.map((p) => (
                  <tr key={p.providerId} style={p.providerId === picked ? { background: 'rgba(76,154,255,0.08)' } : undefined}>
                    <td><strong>{p.label}</strong></td>
                    <td className="mono" style={{ fontSize: 10 }}>{p.modelId}</td>
                    <td><Badge kind="plain">{p.capability}</Badge></td>
                    <td><Badge kind={p.credentialStatus === 'CONFIGURED' ? 'ok' : 'fail'}>{p.credentialStatus}</Badge></td>
                    <td className="mono" style={{ fontSize: 10 }}>{p.resolutions.join(' / ') || '—'}</td>
                    <td>
                      <div className="row" style={{ gap: 5 }}>
                        <Btn sm onClick={() => setPicked(p.providerId)}>选中</Btn>
                        <Btn sm onClick={() => runDry(p.providerId)}>Dry Run</Btn>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        {sel && (
          <Card title={`${sel.label} 详情`} right={<Badge kind={dry[sel.providerId]?.canExecute ? 'ok' : 'warn'}>{dry[sel.providerId]?.canExecute ? '可执行' : '受阻'}</Badge>}>
            <div className="grid c2" style={{ gap: 10 }}>
              <table>
                <tbody>
                  <tr><th>模型</th><td className="mono">{sel.modelId}</td></tr>
                  <tr><th>参考图支持</th><td>{sel.referenceImageSupport ? '是' : '否'}</td></tr>
                  <tr><th>商品一致性</th><td>{sel.productConsistency}</td></tr>
                  <tr><th>时长</th><td className="mono">{sel.durations.join(' / ') || '—'}</td></tr>
                  <tr><th>凭证变量</th><td className="mono">{sel.credentialEnv}</td></tr>
                  <tr><th>AI 披露</th><td>{sel.aiDisclosureRequired ? '必需' : '不需要'}</td></tr>
                </tbody>
              </table>
              <div className="col">
                <div><div className="note">水印政策</div><div style={{ fontSize: 12 }}>{sel.watermarkPolicy}</div></div>
                <div><div className="note">商业条款</div><div style={{ fontSize: 12 }}>{sel.commercialTerms}</div></div>
                <div><div className="note">备注</div><div style={{ fontSize: 12 }}>{sel.notes}</div></div>
              </div>
            </div>
            {dry[sel.providerId] && (
              <div style={{ marginTop: 10 }}>
                <div className="note">Dry Run 结果</div>
                <pre className="log">{JSON.stringify(dry[sel.providerId], null, 2)}</pre>
              </div>
            )}
          </Card>
        )}
      </div>

      <div className="col" style={{ gap: 12 }}>
        <Card title="成本估算">
          <div className="col">
            <Field label="请求单元数">
              <input type="number" min={1} max={50} value={units} onChange={(e) => setUnits(Number(e.target.value))} />
            </Field>
            <Btn onClick={() => { if (picked) void runDry(picked); }} disabled={!picked}>按当前 Provider 估算</Btn>
            <div className="note">
              未核实的单价不会给出数字。paid_spend 保持 0：任何非零花费都需要你明确预算批准。
            </div>
          </div>
        </Card>

        <Card title="当前状态">
          <div className="note" style={{ lineHeight: 1.8 }}>
            {app.projectId ? '项目已选择。' : '未选择项目 —— 生成结果无法归档到 Works。'}
            <br />
            已配置凭证的 Provider：{providers.filter((p) => p.credentialStatus === 'CONFIGURED').length} / {providers.length}
          </div>
        </Card>

        <NotImplemented
          what={mode === 'IMAGE' ? '真实图片生成调用' : '真实视频生成调用'}
          why="注册表里没有任何 Provider 具备已核实的凭证与单价。按规则不得触发非零付费，也不能用 FFmpeg 图片轮播冒充视频生成。接口、成本估算与 Dry Run 已完成，凭证到位后即可接入。"
        />
      </div>
    </div>
  );
}

export function ImageStudio() { return <Studio mode="IMAGE" />; }
export function VideoStudio() { return <Studio mode="VIDEO" />; }
