// An app's traffic and logs on its page (D93): the last hour from the observability add-on's Prometheus
// and Loki, read by the API for this app only. Six small charts, one measure each with its own scale
// (never two scales on one chart), and the newest log lines.
import { useCallback, useEffect, useState, type MouseEvent } from "react";
import type { User } from "oidc-client-ts";
import { callApi, errorText } from "./api";
import { RefreshIcon } from "./icons";
import { Section } from "./ui";

type Point = [number, number];
type Insight =
  | { state: "ok"; start: number; end: number; step: number; series: Partial<Record<SeriesKey, Point[]>> }
  | { state: "off"; reason: string };
type SeriesKey = "requests" | "errors" | "latencyP95" | "cpu" | "memory" | "replicas";

const num = (v: number, digits = 1) => (v >= 100 ? Math.round(v).toLocaleString("en") : v.toFixed(v === 0 ? 0 : digits));
const bytes = (v: number) => (v >= 1 << 30 ? `${(v / (1 << 30)).toFixed(1)} GiB` : `${Math.round(v / (1 << 20))} MiB`);
const clock = (t: number) => new Date(t * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

const CHARTS: { key: SeriesKey; label: string; fmt: (v: number) => string }[] = [
  { key: "requests", label: "Requests", fmt: (v) => `${num(v)}/s` },
  { key: "errors", label: "Server errors (5xx)", fmt: (v) => `${num(v, 2)}/s` },
  { key: "latencyP95", label: "Latency, 95% under", fmt: (v) => `${num(v, 0)} ms` },
  { key: "cpu", label: "CPU, all replicas", fmt: (v) => `${num(v, 2)} CPU` },
  { key: "memory", label: "Memory, all replicas", fmt: bytes },
  { key: "replicas", label: "Ready replicas", fmt: (v) => num(v, 0) },
];

const W = 240;
const H = 56;

/** One measure over the hour: the value now, its peak, the line, and a crosshair with the value on hover. */
function Spark(props: { label: string; points: Point[]; start: number; end: number; fmt: (v: number) => string; testId: string }) {
  const { points, start, end } = props;
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(...points.map((p) => p[1]), 0);
  const top = max > 0 ? max * 1.15 : 1;
  const x = (t: number) => ((t - start) / Math.max(1, end - start)) * W;
  const y = (v: number) => H - 2 - (v / top) * (H - 6);
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join("");
  const area = points.length > 1 ? `${line}L${x(points[points.length - 1][0]).toFixed(1)},${H}L${x(points[0][0]).toFixed(1)},${H}Z` : "";
  const last = points[points.length - 1];
  const onMove = (e: MouseEvent<SVGSVGElement>) => {
    if (!points.length) return;
    const r = e.currentTarget.getBoundingClientRect();
    const t = start + ((e.clientX - r.left) / r.width) * (end - start);
    let best = 0;
    points.forEach((p, i) => {
      if (Math.abs(p[0] - t) < Math.abs(points[best][0] - t)) best = i;
    });
    setHover(best);
  };
  const shown = hover !== null ? points[hover] : null;
  return (
    <figure className="spark" data-testid={props.testId}>
      <figcaption>
        <span className="spark-label">{props.label}</span>
        <span className="spark-now">{shown ? props.fmt(shown[1]) : last ? props.fmt(last[1]) : "–"}</span>
        <span className="spark-meta">{shown ? clock(shown[0]) : !points.length ? "no data this hour" : max === 0 ? "none this hour" : `peak ${props.fmt(max)}`}</span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${props.label}, last hour${last ? `: now ${props.fmt(last[1])}, peak ${props.fmt(max)}` : ": no data"}`} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        <line x1="0" x2={W} y1={H - 1} y2={H - 1} className="spark-base" vectorEffect="non-scaling-stroke" />
        {area && <path d={area} className="spark-area" />}
        {points.length > 0 && <path d={line} className="spark-line" vectorEffect="non-scaling-stroke" />}
        {shown && <line x1={x(shown[0])} x2={x(shown[0])} y1="0" y2={H} className="spark-cross" vectorEffect="non-scaling-stroke" />}
      </svg>
      {/* The same numbers for screen readers: every ten minutes. */}
      <table className="sr-only">
        <caption>{props.label}</caption>
        <tbody>
          {points.filter((_, i) => i % 10 === 0 || i === points.length - 1).map((p) => (
            <tr key={p[0]}>
              <th scope="row">{clock(p[0])}</th>
              <td>{props.fmt(p[1])}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

/** The last hour of an app's traffic, from the API (GET /api/v1/apps/<name>/metrics). */
export function Traffic({ user, app }: { user: User; app: string }) {
  const [data, setData] = useState<Insight | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true);
    try {
      const r = await callApi(`/api/v1/apps/${encodeURIComponent(app)}/metrics`, user.access_token);
      if (r.status === 200) {
        setData(r.body as Insight);
        setError(null);
      } else setError(errorText(r));
    } finally {
      setBusy(false);
    }
  }, [app, user]);
  useEffect(() => {
    load();
  }, [load]);
  return (
    <Section
      title="Traffic"
      text="The last hour: calls through the gateway, and what its replicas use."
      testId="app-traffic"
      actions={
        <button className="btn btn-ghost btn-sm" onClick={load} disabled={busy} data-testid="app-traffic-refresh">
          <RefreshIcon /> Refresh
        </button>
      }
    >
      {error && <p className="error" role="alert">{error}</p>}
      {data?.state === "off" && (
        <p className="muted small" data-testid="app-traffic-off">
          Not available: {data.reason}. It needs the observability add-on (docs/observability.md).
        </p>
      )}
      {data?.state === "ok" && (
        <div className="spark-grid">
          {CHARTS.map((c) => (
            <Spark key={c.key} label={c.label} points={data.series[c.key] ?? []} start={data.start} end={data.end} fmt={c.fmt} testId={`app-traffic-${c.key}`} />
          ))}
        </div>
      )}
      {!data && !error && <p className="muted small">Loading…</p>}
    </Section>
  );
}

type Logs = { state: "ok"; minutes: number; lines: { at: string; pod: string; line: string }[] } | { state: "off"; reason: string };
const MINUTES = [15, 60, 360, 1440];
const minutesText = (m: number) => (m < 60 ? `${m} minutes` : m === 60 ? "hour" : `${m / 60} hours`);
const logTime = (ns: string) => new Date(Number(ns.slice(0, -6))).toLocaleString("en-GB", { month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** An app's newest log lines (GET /api/v1/apps/<name>/logs), for its team's leads and members. */
export function AppLogs({ user, app, allowed }: { user: User; app: string; allowed: boolean }) {
  const [minutes, setMinutes] = useState(60);
  const [data, setData] = useState<Logs | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    if (!allowed) return;
    setBusy(true);
    try {
      const r = await callApi(`/api/v1/apps/${encodeURIComponent(app)}/logs?minutes=${minutes}&limit=200`, user.access_token);
      if (r.status === 200) {
        setData(r.body as Logs);
        setError(null);
      } else setError(errorText(r));
    } finally {
      setBusy(false);
    }
  }, [app, user, minutes, allowed]);
  useEffect(() => {
    load();
  }, [load]);
  return (
    <Section
      title="Logs"
      text={allowed ? `The newest 200 lines of the last ${minutesText(minutes)}, from every replica; newest first.` : undefined}
      testId="app-logs"
      actions={
        allowed && (
          <div className="row">
            <select className="select" aria-label="How far back" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} data-testid="app-logs-minutes">
              {MINUTES.map((m) => (
                <option key={m} value={m}>
                  Last {minutesText(m)}
                </option>
              ))}
            </select>
            <button className="btn btn-ghost btn-sm" onClick={load} disabled={busy} data-testid="app-logs-refresh">
              <RefreshIcon /> Refresh
            </button>
          </div>
        )
      }
    >
      {!allowed && (
        <p className="muted small" data-testid="app-logs-not-allowed">
          An app's logs can hold what its callers sent, so only its team's leads and members read them.
        </p>
      )}
      {allowed && error && <p className="error" role="alert">{error}</p>}
      {allowed && data?.state === "off" && (
        <p className="muted small" data-testid="app-logs-off">
          Not available: {data.reason}. It needs the observability add-on (docs/observability.md).
        </p>
      )}
      {allowed && data?.state === "ok" && data.lines.length === 0 && (
        <p className="muted small" data-testid="app-logs-empty">
          Nothing in the last {minutesText(minutes)}.
        </p>
      )}
      {allowed && data?.state === "ok" && data.lines.length > 0 && (
        <ol className="app-log" data-testid="app-log-lines">
          {data.lines.map((l, i) => (
            <li key={`${l.at}-${i}`}>
              <time>{logTime(l.at)}</time>
              <span className="app-log-pod" title={l.pod}>
                {l.pod.split("-").slice(-1)[0]}
              </span>
              <code>{l.line}</code>
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}
