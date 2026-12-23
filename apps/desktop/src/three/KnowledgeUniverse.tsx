/**
 * KnowledgeUniverse — Knowledge Universe 的 React 壳层。
 *
 * 职责边界：
 *   - 只做 DOM 宿主、React 生命周期、状态桥接。
 *   - Three.js 场景本身在 ./knowledge-universe.ts 中，不在此文件重写。
 *   - 不访问 Electron main / preload / Node / IPC / 网络 / 文件系统。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createKnowledgeUniverse,
  kuProcessStats,
  type KnowledgeUniverseHandle,
} from './knowledge-universe.ts';

export type KuStatus = 'IDLE' | 'WORKING' | 'DONE' | 'ERROR' | 'WAITING_APPROVAL' | 'THINKING' | 'LISTENING';

export interface KnowledgeUniverseProps {
  /** 初始低动效状态；组件内可自行切换 */
  initialLowMotion?: boolean;
  /** 场景光核状态，映射到 V7 的 setState() 色板 */
  status?: KuStatus;
  /** 聚焦节点回调（替代 V7 的 state.experience.emit('NODE_FOCUS')） */
  onNodeFocus?: (node: string) => void;
  /** 活动日志回调（替代 V7 的 addActivity()） */
  onActivity?: (text: string) => void;
}

const STATUS_TEXT: Record<KuStatus, string> = {
  IDLE: '待命',
  WORKING: '执行中',
  DONE: '完成',
  ERROR: '异常',
  WAITING_APPROVAL: '待审批',
  THINKING: '思考中',
  LISTENING: '聆听中',
};

export function KnowledgeUniverse({
  initialLowMotion = false,
  status = 'IDLE',
  onNodeFocus,
  onActivity,
}: KnowledgeUniverseProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const detailRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<KnowledgeUniverseHandle | null>(null);

  const [lowMotion, setLowMotion] = useState(initialLowMotion);
  const [failed, setFailed] = useState(false);
  const [focused, setFocused] = useState<string | null>(null);

  // 用 ref 传回调，避免回调身份变化导致场景重建
  const lowMotionRef = useRef(lowMotion);
  const onNodeFocusRef = useRef(onNodeFocus);
  const onActivityRef = useRef(onActivity);

  useEffect(() => { onNodeFocusRef.current = onNodeFocus; }, [onNodeFocus]);
  useEffect(() => { onActivityRef.current = onActivity; }, [onActivity]);
  useEffect(() => { lowMotionRef.current = lowMotion; }, [lowMotion]);

  // 场景只在挂载时创建一次；StrictMode 下会 mount→unmount→mount，dispose 必须幂等
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let handle: KnowledgeUniverseHandle | null = null;
    try {
      handle = createKnowledgeUniverse({
        host,
        detailEl: detailRef.current,
        getLowMotion: () => lowMotionRef.current,
        onNodeFocus: (node) => {
          setFocused(node);
          onNodeFocusRef.current?.(node);
        },
        onActivity: (text) => { onActivityRef.current?.(text); },
      });
    } catch {
      handle = null;
    }

    if (!handle) {
      setFailed(true);
      return;
    }
    handleRef.current = handle;

    // 供生命周期 / 性能验证读取运行指标（只读，不影响业务）
    (window as unknown as Record<string, unknown>).__lionKuStats = handle.stats;
    (window as unknown as Record<string, unknown>).__lionKuProcess = kuProcessStats;

    return () => {
      handle?.dispose();
      handleRef.current = null;
    };
  }, []);

  useEffect(() => {
    handleRef.current?.setState(status);
  }, [status]);

  const onReset = useCallback(() => {
    handleRef.current?.reset();
    setFocused(null);
    const el = detailRef.current;
    if (el) {
      el.textContent = '';
      const b = document.createElement('b');
      b.textContent = '选择一个节点';
      const span = document.createElement('span');
      span.textContent = '探索 Agents / Tasks / Skills / Memory / Works / Tools';
      el.append(b, span);
    }
  }, []);

  const onPulse = useCallback(() => { handleRef.current?.pulse(); }, []);

  return (
    <div className="ku-panel">
      <div className="ku-top">
        <div>
          <span className="ku-kicker">INTERACTIVE 3D NETWORK</span>
          <h2 className="ku-title">万象智核 <small>· 六维知识网络</small></h2>
        </div>
        <div className="ku-top-right">
          <span className="ku-tag">{failed ? 'FALLBACK' : 'WEBGL2'}</span>
          <button className="ku-btn" type="button" onClick={() => setLowMotion((v) => !v)}>
            低动效：{lowMotion ? '开' : '关'}
          </button>
          <button className="ku-btn" type="button" onClick={onPulse}>脉冲</button>
        </div>
      </div>

      <div className="ku-stage">
        <div className="ku-host" ref={hostRef} data-ku-host="" />
        {failed && (
          <div className="ku-fallback">
            <div className="ku-fallback-orb" />
            <b>WebGL2 不可用</b>
            <span>已降级为静态视图，其余功能不受影响。</span>
          </div>
        )}
        <div className="ku-overlay">
          <div className="ku-caption">
            <span className="ku-dot" /> AI CORE <span className="ku-state">{STATUS_TEXT[status]}</span>
          </div>
          <div className="ku-hint">拖拽旋转 · 滚轮缩放 · 点击节点聚焦</div>
        </div>
      </div>

      <div className="ku-footer">
        <div className="ku-detail" ref={detailRef} data-ku-detail="">
          <b>{focused ? `${focused} · 节点已聚焦` : '选择一个节点'}</b>
          <span>{focused ? `拖拽探索与 ${focused} 关联的知识网络` : '探索 Agents / Tasks / Skills / Memory / Works / Tools'}</span>
        </div>
        <button className="ku-btn" type="button" onClick={onReset}>⟲ 重置视角</button>
      </div>
    </div>
  );
}
