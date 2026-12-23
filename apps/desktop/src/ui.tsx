import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';

/* --------------------------------- Toast --------------------------------- */

type ToastKind = 'info' | 'ok' | 'warn' | 'err';
interface Toast { id: number; kind: ToastKind; text: string }

const ToastCtx = createContext<(kind: ToastKind, text: string) => void>(() => undefined);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((kind: ToastKind, text: string) => {
    const id = Date.now() + Math.random();
    setItems((prev) => [...prev, { id, kind, text }]);
    setTimeout(() => setItems((prev) => prev.filter((t) => t.id !== id)), kind === 'err' ? 9000 : 5000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toast-wrap">
        {items.map((t) => (
          <div key={t.id} className={`toast ${t.kind === 'info' ? '' : t.kind}`}>{t.text}</div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast(): (kind: ToastKind, text: string) => void {
  return useContext(ToastCtx);
}

/* --------------------------------- atoms --------------------------------- */

export function Card({ title, right, children, style }: {
  title?: string; right?: React.ReactNode; children: React.ReactNode; style?: React.CSSProperties;
}) {
  return (
    <div className="card" style={style}>
      {(title || right) && (
        <div className="card-h">
          {title && <h2>{title}</h2>}
          <div className="spacer" />
          {right}
        </div>
      )}
      {children}
    </div>
  );
}

export function Badge({ kind = 'info', children }: { kind?: 'ok' | 'warn' | 'fail' | 'info' | 'plain'; children: React.ReactNode }) {
  return <span className={`badge ${kind === 'plain' ? '' : kind}`}>{children}</span>;
}

export function Kpi({ label, value, sub }: { label: string; value: React.ReactNode; sub?: string }) {
  return (
    <div className="kpi">
      <div className="k">{label}</div>
      <div className="v">{value}</div>
      {sub && <div className="s">{sub}</div>}
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <span className="note">{hint}</span>}
    </label>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function ErrLine({ error }: { error: string | null }) {
  if (!error) return null;
  return <div className="err">✕ {error}</div>;
}

export function Btn({ children, onClick, disabled, kind, sm, title, testId }: {
  children: React.ReactNode;
  onClick?: () => void | Promise<void>;
  disabled?: boolean;
  kind?: 'primary' | 'ghost' | 'danger';
  sm?: boolean;
  title?: string;
  testId?: string;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      className={`btn ${kind ?? ''} ${sm ? 'sm' : ''}`}
      disabled={disabled || busy}
      title={title}
      data-testid={testId}
      onClick={async () => {
        if (!onClick) return;
        setBusy(true);
        try {
          await onClick();
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy && <span className="spin" />}
      {children}
    </button>
  );
}

export function StatusDot({ state }: { state: 'ok' | 'warn' | 'fail' | 'idle' }) {
  const color = state === 'ok' ? 'var(--ok)' : state === 'warn' ? 'var(--warn)' : state === 'fail' ? 'var(--fail)' : 'var(--text-faint)';
  return <span style={{ width: 7, height: 7, borderRadius: '50%', background: color, display: 'inline-block' }} />;
}

/** 未实现功能必须显式标注，不允许留假按钮。 */
export function NotImplemented({ what, why }: { what: string; why: string }) {
  return (
    <div className="card" style={{ borderColor: '#4a3a12' }}>
      <div className="row" style={{ marginBottom: 6 }}>
        <Badge kind="warn">NOT_IMPLEMENTED</Badge>
        <strong style={{ fontSize: 12 }}>{what}</strong>
      </div>
      <div className="note">{why}</div>
    </div>
  );
}

export function useAsync<T>(fn: () => Promise<T>, deps: React.DependencyList): {
  data: T | null; error: string | null; loading: boolean; reload: () => void;
} {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);

  React.useEffect(() => {
    let alive = true;
    setLoading(true);
    fn()
      .then((v) => { if (alive) { setData(v); setError(null); } })
      .catch((e: unknown) => { if (alive) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);

  return useMemo(() => ({ data, error, loading, reload: () => setTick((t) => t + 1) }), [data, error, loading]);
}
