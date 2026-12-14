// Small building blocks shared by the real panels and the preview screens.
import { useEffect, useState, type ReactNode } from "react";
import type { ApiResult } from "./api";

export function PageHead({ title, text, actions }: { title: string; text: string; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div className="min0">
        <h1>{title}</h1>
        <p>{text}</p>
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}

export function Card(props: { title: string; icon?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="card">
      <div className="card-head">
        <div className="card-title">
          {props.icon && <span className="card-icon">{props.icon}</span>}
          <h3>{props.title}</h3>
        </div>
        {props.actions}
      </div>
      <div className="card-body">{props.children}</div>
    </div>
  );
}

export function Stat(props: { icon: ReactNode; label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="stat">
      <div className="stat-head">
        <span className="stat-icon">{props.icon}</span>
        {props.label}
      </div>
      <div className="stat-value">{props.value}</div>
      {props.hint && <div className="muted small">{props.hint}</div>}
    </div>
  );
}

export function Endpoint({ method, path }: { method: string; path: string }) {
  return (
    <div className="endpoint">
      <span className="method">{method}</span>
      <code>{path}</code>
    </div>
  );
}

export function Avatar({ name, large }: { name: string; large?: boolean }) {
  const initials = name.replace(/[^a-zA-Z0-9]/g, "").slice(0, 2).toUpperCase() || "?";
  return <span className={`avatar${large ? " avatar-lg" : ""}`}>{initials}</span>;
}

export function Skeleton() {
  return <span className="skeleton" />;
}

export function Status({ value }: { value: string }) {
  const ok = value === "ok";
  return (
    <span className={ok ? "pill ok" : "pill bad"}>
      <span className="dot" />
      {ok ? "Healthy" : value}
    </span>
  );
}

export function ResultView({ result, testId, collapsed }: { result: ApiResult; testId: string; collapsed?: boolean }) {
  const ok = result.status >= 200 && result.status < 300;
  const json = typeof result.body === "string" ? result.body : JSON.stringify(result.body, null, 2);
  return (
    <div className="result" data-testid={testId}>
      <div className="result-head">
        <span className={ok ? "pill ok" : "pill bad"} data-testid={`${testId}-status`}>
          HTTP {result.status}
        </span>
        <span className="muted small">{result.ms} ms</span>
      </div>
      {collapsed ? (
        <details>
          <summary>Raw response</summary>
          <pre>{json}</pre>
        </details>
      ) : (
        <pre>{json}</pre>
      )}
    </div>
  );
}

export function Centered({ children }: { children: ReactNode }) {
  return <div className="centered">{children}</div>;
}

// ------------------------------------------------------------------ preview helpers

/** Health or progress of something, as a coloured dot and a label. */
export type Tone = "ok" | "busy" | "idle" | "bad";

export function StateDot({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className={`state state-${tone}`}>
      <i />
      {children}
    </span>
  );
}

export function StatePill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`state-pill state-${tone}`}>{children}</span>;
}

export function Tag({ children }: { children: ReactNode }) {
  return <span className="tag">{children}</span>;
}

/** A thin bar for a percentage; `warn` marks it as near a limit. */
export function Meter({ value, warn }: { value: number; warn?: boolean }) {
  return (
    <span className={`meter${warn ? " warn" : ""}`} role="img" aria-label={`${value}%`}>
      <i style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </span>
  );
}

/**
 * Says that a screen is a preview with sample data. Every preview screen shows it, so nobody mistakes the
 * sample rows for real deployments.
 */
export function PreviewNote({ children }: { children?: ReactNode }) {
  return (
    <div className="preview-note" data-testid="preview-note">
      <span className="pv-tag">Preview</span>
      <span>{children ?? "Sample data. This screen is not connected yet, so its actions change nothing."}</span>
    </div>
  );
}

const PREVIEW_EVENT = "catalyx-preview-action";

/**
 * A button on a preview screen. It looks and responds like a real button, so the flow can be tried, but it
 * changes nothing: a click only shows a note (PreviewToast) that the screen is not connected yet.
 */
export function PreviewButton({ children, primary }: { children: ReactNode; primary?: boolean }) {
  return (
    <button
      type="button"
      className={`btn ${primary ? "btn-primary" : "btn-ghost"} btn-sm`}
      aria-disabled="true"
      data-preview-action=""
      title="Preview: available once this screen is connected"
      onClick={(e) => window.dispatchEvent(new CustomEvent(PREVIEW_EVENT, { detail: e.currentTarget.textContent?.trim() ?? "" }))}
    >
      {children}
    </button>
  );
}

/** Shows, for a few seconds, that a preview action was not carried out. Mounted once by the app shell. */
export function PreviewToast() {
  const [label, setLabel] = useState<string | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    const show = (e: Event) => {
      setLabel((e as CustomEvent<string>).detail || "This action");
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setLabel(null), 2800);
    };
    window.addEventListener(PREVIEW_EVENT, show);
    return () => {
      window.removeEventListener(PREVIEW_EVENT, show);
      window.clearTimeout(timer);
    };
  }, []);
  return (
    <div className="toast-region" role="status" aria-live="polite">
      {label && (
        <div className="toast" data-testid="preview-toast">
          <span className="pv-tag">Preview</span>
          <span>
            <b>{label}</b> is not connected yet, so nothing changed.
          </span>
        </div>
      )}
    </div>
  );
}
