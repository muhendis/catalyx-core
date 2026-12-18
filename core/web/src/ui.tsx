// Small building blocks shared by the real panels and the preview screens.
import { Fragment, useEffect, useState, type ReactNode } from "react";
import type { ApiResult } from "./api";

/** The top of a screen: a small title, one muted line, and the screen's actions on the right. */
export function PageHead({ title, text, actions }: { title: string; text?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div className="min0">
        <h1>{title}</h1>
        {text && <p>{text}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}

/** A titled part of a screen without a frame: heading, an optional muted line and actions, then the content. */
export function Section(props: { title: string; text?: ReactNode; actions?: ReactNode; testId?: string; children: ReactNode }) {
  return (
    <section className="section" data-testid={props.testId}>
      <div className="section-head">
        <div className="min0">
          <h2 className="section-title">{props.title}</h2>
          {props.text && <p>{props.text}</p>}
        </div>
        {props.actions && <div className="page-actions">{props.actions}</div>}
      </div>
      {props.children}
    </section>
  );
}

/** One row of filters and actions above a table or a list; `end` is pushed to the right. */
export function Toolbar({ children, end }: { children?: ReactNode; end?: ReactNode }) {
  return (
    <div className="toolbar">
      {children}
      {end && <div className="toolbar-end">{end}</div>}
    </div>
  );
}

/** A framed block with a small header. `flush` drops the body's padding (for a table), `footer` adds a quiet last row. */
export function Card(props: {
  title: string;
  icon?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  flush?: boolean;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <div className={`card${props.flush ? " card-flush" : ""}`} data-testid={props.testId}>
      <div className="card-head">
        <div className="card-title">
          {props.icon && <span className="card-icon">{props.icon}</span>}
          <h3>{props.title}</h3>
        </div>
        {props.actions && <div className="card-actions">{props.actions}</div>}
      </div>
      <div className="card-body">{props.children}</div>
      {props.footer && <div className="card-foot">{props.footer}</div>}
    </div>
  );
}

/** The stat strip: one bordered row of `Stat` cells that wraps on narrow screens. */
export function Stats({ children }: { children: ReactNode }) {
  return <div className="stats">{children}</div>;
}

/** One figure in a stat strip: a small label over a modest value (wrap plain text in `.stat-big`). */
export function Stat(props: { icon?: ReactNode; label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="stat">
      <div className="stat-head">
        {props.icon && <span className="stat-icon">{props.icon}</span>}
        {props.label}
      </div>
      <div className="stat-value">{props.value}</div>
      {props.hint && <div className="muted small">{props.hint}</div>}
    </div>
  );
}

/** Facts as label and value rows with hairlines between them; a row's `testId` goes on its value. */
export function KeyValue({ items }: { items: { label: string; value: ReactNode; testId?: string }[] }) {
  return (
    <dl className="kv">
      {items.map((i) => (
        <Fragment key={i.label}>
          <dt>{i.label}</dt>
          <dd data-testid={i.testId}>{i.value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** A segmented control: a few views or filters of one list, one of them on; `count` shows beside a label. */
export function Segmented<T extends string>(props: {
  label: string;
  value: T;
  options: { value: T; label: ReactNode; count?: number; testId?: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="seg" role="group" aria-label={props.label}>
      {props.options.map((o) => (
        <button
          key={o.value}
          type="button"
          className={o.value === props.value ? "on" : undefined}
          aria-pressed={o.value === props.value}
          data-testid={o.testId}
          onClick={() => props.onChange(o.value)}
        >
          {o.label}
          {o.count !== undefined && <span className="count">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** A one-line message across a screen, coloured by tone; `action` sits at its right end. */
export function Banner(props: { tone?: Tone; icon?: ReactNode; action?: ReactNode; testId?: string; children: ReactNode }) {
  return (
    <div className={`banner banner-${props.tone ?? "idle"}`} data-testid={props.testId}>
      {props.icon}
      <span className="min0">{props.children}</span>
      {props.action}
    </div>
  );
}

/** What a screen or a list shows when there is nothing: an icon, a short title, one line, and what to do next. */
export function EmptyState(props: {
  title: string;
  icon?: ReactNode;
  actions?: ReactNode;
  inline?: boolean;
  testId?: string;
  children?: ReactNode;
}) {
  return (
    <section className={`empty${props.inline ? " empty-inline" : ""}`} data-testid={props.testId}>
      {props.icon && <div className="empty-icon">{props.icon}</div>}
      <h2>{props.title}</h2>
      {props.children && <p className="muted">{props.children}</p>}
      {props.actions && <div className="page-actions">{props.actions}</div>}
    </section>
  );
}

export function Avatar({ name, large }: { name: string; large?: boolean }) {
  const initials = name.replace(/[^a-zA-Z0-9]/g, "").slice(0, 2).toUpperCase() || "?";
  return <span className={`avatar${large ? " avatar-lg" : ""}`}>{initials}</span>;
}

/** A shimmering bar where a value is still loading. */
export function Skeleton({ width }: { width?: number }) {
  return <span className="skeleton" style={width ? { width } : undefined} />;
}

/** Health as a pill: "ok" reads Healthy, anything else is shown as it is. */
export function Status({ value }: { value: string }) {
  const ok = value === "ok";
  return (
    <span className={ok ? "pill ok" : "pill bad"}>
      <span className="dot" />
      {ok ? "Healthy" : value}
    </span>
  );
}

/** An API answer: its HTTP status, the time it took and the body (`collapsed`: behind "Raw response"). */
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

/** Health or progress of something: the tone of a StateDot, StatePill or Banner. */
export type Tone = "ok" | "busy" | "idle" | "bad";

/** A coloured dot with a label, for a state in a table row or a list. */
export function StateDot({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className={`state state-${tone}`}>
      <i />
      {children}
    </span>
  );
}

/** A state as a small coloured pill, where it has to stand out more than a dot. */
export function StatePill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`state-pill state-${tone}`}>{children}</span>;
}

/** A small neutral label (a kind, a version, a role). */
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
 * Says, in one slim line, that a screen is a preview with sample data. Every preview screen shows it, so
 * nobody mistakes the sample rows for real deployments.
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
