/**
 * LOOP-IMPERFECTION-03 · 生产现场：真实图片交付 + 真实视频成片。
 * 只展示已经落盘、带校验的报告；不生成假缩略图，不把内测当客户验收。
 */
import { useCallback, useEffect, useState } from 'react';
import { call } from '../api.ts';
import { useApp } from '../ctx.tsx';
import { Badge, Btn, Card, Empty, useToast } from '../ui.tsx';

interface VideoInfo {
  generatedAt: string;
  output: string;
  bytes: number;
  sha256: string | null;
  durationMs: number;
  frames: number;
  width: number;
  height: number;
  audioNote: string;
  canDeliverToCustomer: boolean;
}
interface AmazonInfo {
  generatedAt: string;
  writtenCount: number;
  readyCount: number;
  canDeliverToCustomer: boolean;
  deliveryRoot: string;
  slots: readonly {
    slotId: string; title: string; group: string;
    evidenceRoles: readonly string[]; contentStatus: string;
    output: string; qa: { ok: boolean; bytes: number; sha256: string };
  }[];
  truthNote: string | null;
}
interface ProductionStatus {
  evidenceRoot: string;
  amazon: AmazonInfo | null;
  video: VideoInfo | null;
}

export function VideoProduction() {
  const app = useApp();
  const toast = useToast();
  const [status, setStatus] = useState<ProductionStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    void call<ProductionStatus>('production:status')
      .then(setStatus)
      .catch(() => setStatus(null));
  }, []);

  useEffect(load, [load]);

  const produce = async () => {
    if (!app.projectId) return;
    setBusy(true);
    try {
      await call<VideoInfo>('video:produce', { projectId: app.projectId });
      load();
      toast('ok', '视频已生成；无声版本需要人工补录配音后才能交付');
    } catch (e) {
      toast('err', `视频没有生成：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const open = async (target: string) => {
    try {
      await call('system:openPath', { target });
    } catch {
      toast('err', '当前环境打不开文件夹');
    }
  };

  if (!status?.amazon && !status?.video) {
    return <Empty>还没有生产记录。先在「Amazon 图片」完成真实素材生产，再回来生成视频。</Empty>;
  }

  const amazon = status.amazon;
  const video = status.video;

  return (
    <div className="page-stack">
      <Card title="图片交付"
        right={<Badge kind={amazon?.readyCount === 10 ? 'ok' : 'warn'}>
          {amazon ? `${amazon.readyCount}/10 张已生成` : '尚未生产'}
        </Badge>}>
        {amazon ? (
          <>
            <p className="muted">这是内部测试样本的真实产物，不是客户验收。10 张图都来自真实素材，未重绘商品本体。</p>
            <div className="slot-grid">
              {amazon.slots.map((s) => (
                <div key={s.slotId} className="slot-card">
                  <div className="slot-head">
                    <span className="slot-num">{s.slotId.replace('listing-', 'L').replace('aplus-', 'A')}</span>
                    <strong>{s.title}</strong>
                  </div>
                  <Badge kind={s.qa.ok ? 'ok' : 'fail'}>
                    {s.qa.ok ? '已生成' : '未通过检查'}
                  </Badge>
                  {s.contentStatus === 'CONTENT_INCOMPLETE_REAL_DATA' && (
                    <div className="warn-text">实物尺寸待补充</div>
                  )}
                </div>
              ))}
            </div>
            {amazon.truthNote && <p className="note">{amazon.truthNote}</p>}
            <Btn kind="ghost" onClick={() => void open(amazon.deliveryRoot)}>打开图片交付文件夹</Btn>
          </>
        ) : <Empty>还没有图片生产记录。</Empty>}
      </Card>

      <Card title="视频成片"
        right={<Badge kind={video ? 'ok' : 'warn'}>{video ? '已生成' : '未生成'}</Badge>}>
        {video ? (
          <>
            <p className="muted">画面由上方真实图片做成运动镜头，时长 {Math.round(video.durationMs / 1000)} 秒，尺寸 {video.width}×{video.height}。</p>
            <div className="detail-grid">
              <div><h4>文件</h4><p>{video.output}</p></div>
              <div><h4>大小</h4><p>{(video.bytes / 1024 / 1024).toFixed(2)} MB</p></div>
              <div><h4>校验值</h4><p className="muted">{video.sha256?.slice(0, 24)}…</p></div>
              <div><h4>声音</h4><p className="warn-text">{video.audioNote}</p></div>
            </div>
            <div className="row">
              <Btn disabled={busy} onClick={() => void produce()}>
                {busy ? '正在生成…' : '重新生成视频'}
              </Btn>
              <Btn kind="ghost" onClick={() => void open(video.output)}>打开视频</Btn>
            </div>
            <p className="warn-text">内部测试产物；需人工补录配音、确认素材授权后才能交付客户。</p>
          </>
        ) : (
          <>
            <p className="muted">还没有视频。会用已经生成的真实商品图，做成一段有运动的短视频。</p>
            <Btn disabled={busy || !app.projectId} onClick={() => void produce()}>
              {busy ? '正在生成…' : '生成视频'}
            </Btn>
          </>
        )}
      </Card>
    </div>
  );
}
