/**
 * LOOP-IMPERFECTION-01 · P6/P7
 * 录屏学习入口 + Shopify 连接向导。
 *
 * 纪律：不把「上传了视频」说成「已经学会流程」；没有真实 OAuth 配置时明确 NOT_CONFIGURED。
 */
import { useEffect, useState } from 'react';
import { call, type AssetRow } from '../api.ts';
import { useApp } from '../ctx.tsx';
import { Badge, Btn, Card, Empty, useToast } from '../ui.tsx';

type StepState = 'IDLE' | 'UPLOADED' | 'CONFIRMING' | 'DRYRUN' | 'SAVED';

export function WorkflowLearning() {
  const app = useApp();
  const toast = useToast();
  const [assets, setAssets] = useState<readonly AssetRow[]>([]);
  const [state, setState] = useState<StepState>('IDLE');
  const [steps, setSteps] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [dryRunNote, setDryRunNote] = useState('');

  useEffect(() => {
    const projectId = app.projectId;
    if (!projectId) { setAssets([]); return; }
    void call<readonly AssetRow[]>('works:listAssets', { projectId })
      .then((as) => setAssets(as.filter((a) => a.kind === 'video')))
      .catch(() => undefined);
  }, [app.projectId]);

  const recordings = assets;
  const shopify = { configured: false, reason: '未配置 Shopify OAuth 应用凭据' };

  if (!app.projectId) return <Empty>请先在「我的项目」选择或创建一个项目。</Empty>;

  return (
    <div className="page-stack">
      <Card title="教狮子学习我的工作流程"
        right={<Badge kind={recordings.length ? 'ok' : 'plain'}>{recordings.length} 段录屏</Badge>}>
        <p className="muted">
          上传操作录屏，描述你希望 AI 学会的工作。AI 会先把理解到的步骤列给你确认，确认后才会保存。
        </p>
        <ol className="flow-steps">
          <li className={state === 'IDLE' ? 'active' : ''}>① 上传录屏或操作截图</li>
          <li className={state === 'CONFIRMING' || state === 'UPLOADED' ? 'active' : ''}>② AI 列出理解到的步骤</li>
          <li className={state === 'DRYRUN' ? 'active' : ''}>③ 你确认步骤正确</li>
          <li className={state === 'SAVED' ? 'active' : ''}>④ 试运行并保存为专属流程</li>
        </ol>
        <div className="row">
          <Btn onClick={() => { app.goto('products'); toast('ok', '请在商品资料页上传录屏文件'); }}>上传录屏</Btn>
          <Btn kind="ghost" onClick={() => setState(recordings.length ? 'UPLOADED' : 'IDLE')}>
            {recordings.length ? '开始理解' : '等待上传'}
          </Btn>
        </div>
        {recordings.length > 0 && (
          <>
            <ul className="task-list">
              {recordings.slice(0, 5).map((a) => (
                <li key={a.assetId}>录屏资料 · {Math.round(a.bytes / 1024 / 1024 * 10) / 10} MB</li>
              ))}
            </ul>
            {recordings.length > 5 && (
              <p className="muted">还有 {recordings.length - 5} 段，可到「素材库」查看全部。</p>
            )}
          </>
        )}
      </Card>

      {state !== 'IDLE' && (
        <Card title="AI 理解到的步骤" right={<Badge kind="info">需要你确认</Badge>}>
          <p className="muted">请按「打开… → 点击… → 输入…」的顺序写。AI 不会自己编造没看到的步骤。</p>
          <textarea className="ds-textarea" rows={5} value={steps}
            onChange={(e) => setSteps(e.target.value)}
            placeholder="例如：打开商品页面 → 下载商品图片 → 检查资料 → 打开剪辑工具 → 导入素材" />
          <div className="row">
            <label className="checkline">
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
              我确认这个流程描述正确
            </label>
            <Btn disabled={!confirmed || !steps.trim()}
              onClick={() => { setState('DRYRUN'); setDryRunNote('已记录流程草案；真实试运行需要 Computer Use 执行器，当前未接通。'); }}>
              提交确认
            </Btn>
          </div>
        </Card>
      )}

      {state === 'DRYRUN' && (
        <Card title="试运行状态" right={<Badge kind="warn">执行器未接通</Badge>}>
          <p className="warn-text">{dryRunNote}</p>
          <p className="muted">
            流程草案已保存在本地会话中。Computer Use（浏览器 Playwright / 桌面 Windows-MCP）尚未接入，
            因此不会声称「已自动执行」或「已学会」。
          </p>
          <Btn kind="ghost" onClick={() => { setState('SAVED'); toast('ok', '流程草案已记录，执行能力待接通'); }}>
            记录草案
          </Btn>
        </Card>
      )}

      <Card title="连接店铺" right={<Badge kind="fail">NOT_CONFIGURED</Badge>}>
        <p className="muted">Shopify 官方授权向导。当前没有真实 OAuth 应用配置，不会显示假的「已连接」。</p>
        <ol className="flow-steps">
          <li>连接店铺</li><li>官方授权</li><li>显示需要的权限</li>
          <li>你确认</li><li>返回工作站</li><li>验证连接</li>
        </ol>
        <p className="warn-text">{shopify.reason}。需要 CEO 提供 OAuth 应用配置后才能启用。</p>
        <p className="muted">在配置完成前，请使用手动上传商品资料的方式继续工作。</p>
        <Btn kind="ghost" onClick={() => app.goto('products')}>手动上传资料</Btn>
      </Card>
    </div>
  );
}
