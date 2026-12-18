// Systems: what the platform runs on and whether each part works, from GET /api/systems (D71). One page
// for developers (state and one plain sentence) and admins (also latency, details and the link to open
// it: the API leaves those out for everyone else), and a one-row summary for the Platform overview.
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { User } from "oidc-client-ts";
import type { RuntimeConfig } from "./auth";
import { callApi, type SystemInfo, type SystemState, type SystemsStatus } from "./api";
import { AlertIcon, ArrowRightIcon, BotIcon, ChevronIcon, ExternalIcon, LayersIcon, RefreshIcon } from "./icons";
import { GitLogo, SystemLogo } from "./logos";
import { Banner, LIST, ListBar, NoMatches, PageHead, Skeleton, by, useList, type ListFilter, type Tone } from "./ui";

/** The page asks again this often while its tab is visible; the API keeps an answer for 15 s. */
const REFRESH_MS = 30_000;


const GROUPS: { id: SystemInfo["group"]; title: string; text: string }[] = [
  { id: "core", title: "Core", text: "Catalyx itself: every request passes through these." },
  { id: "addon", title: "Cluster and add-ons", text: "What workspaces, models and monitoring run on, each in its own namespace." },
];

/** How many rows each group shows while the first answer is on its way. */
const SKELETON_ROWS: Record<SystemInfo["group"], number> = { core: 4, addon: 5 };

const TONES: Record<SystemState, Tone> = { ok: "ok", down: "bad", off: "idle" };

// How the page holds up as add-ons arrive. Under these sizes it is the plain page of nine systems.
/** From this many systems the page gets its search box, its state filter and groups that fold. */
const LONG = LIST.search;
/** A group this long keeps what is not installed or not checked behind one line. */
const FOLD_OFF_FROM = LIST.search;
/** Up to this many add-ons are named beside the request's way; beyond it, the ones down and a count. */
const BESIDE_MAX = 6;
/** Up to this many systems are named in the summary strip; beyond it, the ones down and a count. */
const STRIP_MAX = 10;

type StateFilter = "all" | "down" | "ok" | "off";
const STATE_FILTERS: ListFilter<SystemInfo, StateFilter>[] = [
  { value: "all", label: "All", test: () => true, testId: "systems-filter-all" },
  { value: "down", label: "Down", test: (s) => s.state === "down", warn: true, hideEmpty: true, testId: "systems-filter-down" },
  { value: "ok", label: "Working", test: (s) => s.state === "ok", testId: "systems-filter-ok" },
  { value: "off", label: "Not checked", test: (s) => s.state === "off", hideEmpty: true, testId: "systems-filter-off" },
];
/** In every group: what is down first, then what works, then what is not installed or not checked. */
const STATE_RANK: Record<SystemState, number> = { down: 0, ok: 1, off: 2 };
const PROBLEMS_FIRST = by.num<SystemInfo>((s) => STATE_RANK[s.state] ?? 1);

/** The state in words. `off` covers two cases; the API's summary says which. */
function stateLabel(s: Pick<SystemInfo, "state" | "summary">): string {
  if (s.state === "ok") return "Working";
  if (s.state === "down") return "Down";
  if (/^not (part of|installed)/i.test(s.summary)) return "Not installed";
  if (/^not checked/i.test(s.summary)) return "Not checked";
  return "Off";
}

/** Up to four names in a sentence, then "and N more". */
function names(list: SystemInfo[]): string {
  const first = list.slice(0, 4).map((s) => s.name);
  return list.length > 4 ? `${first.join(", ")} and ${list.length - 4} more` : first.join(", ");
}

function plural(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? "" : "s"}`;
}

function clock(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/** Why the last request gave no list of systems, in plain words. */
function failureText(f: Failure): { title: string; text: string } {
  if (f === "network") return { title: "The API cannot be reached", text: "This browser got no answer from the Catalyx API, so nothing is known about the systems behind it." };
  if (f === 401) return { title: "Your session has ended", text: "The API no longer accepts your sign-in. Reload the page to sign in again." };
  if (f === 403) return { title: "Not for your account", text: "The systems are shown to people with the developer or admin role." };
  return { title: `The API did not answer the question (HTTP ${f})`, text: "It, or the router in front of it, answered with an error instead of the list of systems." };
}

type Failure = number | "network";

interface Loaded {
  data: SystemsStatus | null;
  /** Why the last request failed; `data` then still holds the last good answer, if there was one. */
  failure: Failure | null;
  busy: boolean;
  reload: () => void;
}

/** GET /api/systems now, on `reload`, and every 30 s while the tab is visible. */
function useSystems(user: User): Loaded {
  const [data, setData] = useState<SystemsStatus | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);
  const token = user.access_token;
  const alive = useRef(true);
  const asked = useRef(0);

  const load = useCallback(async () => {
    asked.current = Date.now();
    setBusy(true);
    let next: SystemsStatus | null = null;
    let failed: Failure | null = null;
    try {
      const r = await callApi("/api/systems", token);
      const body = r.body as Partial<SystemsStatus> | null;
      if (r.status === 200 && body && typeof body === "object" && Array.isArray(body.systems)) next = body as SystemsStatus;
      else failed = r.status;
    } catch {
      failed = "network";
    }
    if (!alive.current) return;
    if (next) setData(next);
    setFailure(failed);
    setBusy(false);
  }, [token]);

  useEffect(() => {
    alive.current = true;
    void load();
    const tick = () => {
      if (document.visibilityState === "visible" && Date.now() - asked.current >= REFRESH_MS - 1000) void load();
    };
    const timer = window.setInterval(tick, REFRESH_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      alive.current = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [load]);

  return { data, failure, busy, reload: () => void load() };
}

function count(systems: SystemInfo[]) {
  const n = { ok: 0, down: 0, off: 0 };
  for (const s of systems) n[s.state]++;
  return n;
}

/** The one line that sums the page up, never surer than the checks: `off` systems are named as not checked. */
function headline(systems: SystemInfo[]): { tone: Tone; title: string } {
  const n = count(systems);
  if (n.down > 0) {
    const down = systems.filter((s) => s.state === "down");
    return { tone: "bad", title: down.length === 1 ? `${down[0].name} is down` : `${down.length} systems are down` };
  }
  if (n.ok === 0) return { tone: "idle", title: "No system was checked" };
  return { tone: "ok", title: n.off === 0 ? "All systems work" : "Every checked system works" };
}

// ------------------------------------------------------------------ the page

export function Systems({ user, isAdmin, cfg, testId }: { user: User; isAdmin: boolean; cfg: RuntimeConfig; testId?: string }) {
  const { data, failure, busy, reload } = useSystems(user);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const opened = useRef(false);

  // An admin's first answer opens what is down: that is what they came to read.
  useEffect(() => {
    if (!isAdmin || !data || opened.current) return;
    opened.current = true;
    setOpen(new Set(data.systems.filter((s) => s.state === "down").map((s) => s.id)));
  }, [data, isAdmin]);

  const toggle = (id: string) =>
    setOpen((o) => {
      const next = new Set(o);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const systems = data?.systems ?? [];
  const failed = failure !== null ? failureText(failure) : null;
  const list = useList<SystemInfo, StateFilter, never>(data?.systems, {
    key: (s) => s.id,
    text: (s) => [s.name, s.id, s.purpose, s.summary, stateLabel(s)],
    filters: STATE_FILTERS,
    order: PROBLEMS_FIRST,
    page: 0,
  });
  const long = systems.length >= LONG;
  // Groups the reader folded away, and groups whose not-installed rows they asked to see.
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [offShown, setOffShown] = useState<Set<string>>(new Set());
  const flip = (set: (f: (s: Set<string>) => Set<string>) => void, id: string) =>
    set((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <section className="stack sys-page" data-testid={testId ?? "system-status"} aria-busy={busy}>
      <PageHead
        title="Systems"
        text={
          isAdmin
            ? "What the platform runs on, and whether each part works, as far as the API can check."
            : "What the platform runs on, and whether each part works."
        }
        actions={
          <>
            {data && (
              <span className="sys-checked" data-testid="systems-checked">
                Checked {clock(data.checked_at)}
              </span>
            )}
            <button className="btn btn-ghost btn-sm" data-testid="systems-refresh" onClick={reload} disabled={busy}>
              <RefreshIcon width={14} height={14} className={busy ? "spin" : undefined} />
              Refresh
            </button>
          </>
        }
      />

      {failed && data && (
        <Banner tone="busy" icon={<AlertIcon />} testId="systems-stale">
          <b>{failed.title}.</b> Below is the last answer, from {clock(data.checked_at)}.
        </Banner>
      )}

      {failed && !data ? (
        <div className="sys-failure" role="alert" data-testid="systems-error">
          <span className="sys-failure-icon">
            <AlertIcon />
          </span>
          <div className="min0">
            <b>{failed.title}</b>
            <p>{failed.text}</p>
          </div>
          {failure !== 403 && (
            <button className="btn btn-ghost btn-sm" data-testid="systems-retry" onClick={failure === 401 ? () => window.location.reload() : reload} disabled={busy}>
              {failure === 401 ? "Reload" : "Try again"}
            </button>
          )}
        </div>
      ) : (
        <>
          <Overall systems={data ? systems : null} environment={cfg.environment} />
          <Flow systems={systems} />
          {long && <ListBar list={list} search="Find a system" searchTestId="systems-search" filterLabel="State" />}
          <NoMatches list={list} noun="systems" />
          {GROUPS.map((g) => {
            const all = systems.filter((s) => s.group === g.id);
            const rows = list.rows.filter((s) => s.group === g.id);
            if (data && rows.length === 0) return null;
            const n = count(all);
            const isFolded = long && folded.has(g.id) && !list.narrowed;
            // In a long group the rows nobody can act on wait behind one line, unless they were asked for.
            const off = all.length >= FOLD_OFF_FROM && !list.narrowed && !offShown.has(g.id) ? rows.filter((s) => s.state === "off") : [];
            const shown = off.length > 1 ? rows.filter((s) => s.state !== "off") : rows;
            return (
              <section className="section" key={g.id} data-testid={`systems-${g.id}`}>
                <div className="section-head">
                  <div className="min0 sys-group-head">
                    <h2 className="section-title">{g.title}</h2>
                    <p>{g.text}</p>
                  </div>
                  {data && (
                    <div className="sys-group-sum" data-testid={`systems-${g.id}-counts`}>
                      {n.down > 0 && (
                        <span className="sys-sum-down">
                          <i className="sys-pip sys-pip-down" />
                          {n.down} down
                        </span>
                      )}
                      {n.ok > 0 && (
                        <span>
                          <i className="sys-pip sys-pip-ok" />
                          {n.down + n.off === 0 ? `all ${n.ok}` : n.ok} working
                        </span>
                      )}
                      {n.off > 0 && (
                        <span>
                          <i className="sys-pip sys-pip-off" />
                          {n.off} not checked
                        </span>
                      )}
                      {long && !list.narrowed && (
                        <button
                          type="button"
                          className="icon-btn icon-btn-sm sys-fold"
                          aria-expanded={!isFolded}
                          aria-controls={`systems-${g.id}-list`}
                          aria-label={`${g.title}: ${isFolded ? "show" : "hide"} the list`}
                          data-testid={`systems-${g.id}-fold`}
                          onClick={() => flip(setFolded, g.id)}
                        >
                          <ChevronIcon />
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {!isFolded && (
                  <ul className="sys-list" id={`systems-${g.id}-list`}>
                    {data
                      ? shown.map((s) => <Row key={s.id} s={s} admin={isAdmin} open={open.has(s.id)} onToggle={() => toggle(s.id)} />)
                      : Array.from({ length: SKELETON_ROWS[g.id] }, (_, i) => <SkeletonRow key={i} />)}
                    {shown.length < rows.length && (
                      <li className="sys-row sys-row-more">
                        <button type="button" className="sys-more" data-testid={`systems-${g.id}-off`} onClick={() => flip(setOffShown, g.id)}>
                          <i className="sys-pip sys-pip-off" />
                          <span className="min0">
                            <b>{off.length} not installed or not checked</b>
                            <span className="sys-more-names">{off.map((s) => s.name).join(", ")}</span>
                          </span>
                          <span className="sys-more-show">Show</span>
                        </button>
                      </li>
                    )}
                  </ul>
                )}
              </section>
            );
          })}
          {isAdmin && <Planned />}
          <p className="sys-note" data-testid="systems-note">
            {isAdmin ? (
              <>
                The API runs the checks itself, each within 2 seconds, and keeps the answer for 15 seconds; this page asks again every 30. A
                state says only what was asked: open a row to see the question. Parts the API cannot reach from its namespace{" "}
                <code>{cfg.namespace}</code> are shown as not checked, never as working.
              </>
            ) : (
              <>
                Checked by the Catalyx API; this page asks again every 30 seconds. A state says only what the API could check from where it
                runs. Something looks wrong? A Catalyx admin sees the details of each check on this page.
              </>
            )}
          </p>
        </>
      )}
    </section>
  );
}

/** The top line: the verdict, the counts behind it, and one pip per system. */
function Overall({ systems, environment }: { systems: SystemInfo[] | null; environment: string }) {
  if (!systems) {
    return (
      <div className="sys-overall" data-testid="systems-overall">
        <span className="sys-beacon" />
        <div className="min0 sys-overall-text">
          <Skeleton width={180} />
        </div>
      </div>
    );
  }
  const n = count(systems);
  const { tone, title } = headline(systems);
  return (
    <div className={`sys-overall sys-overall-${tone}`} data-testid="systems-overall" data-state={n.down > 0 ? "down" : n.ok > 0 ? "ok" : "off"}>
      <span className="sys-beacon" />
      <div className="min0 sys-overall-text">
        <b data-testid="systems-headline">{title}</b>
        <span className="sys-counts" data-testid="systems-counts">
          {n.down > 1 && <b className="sys-down-names">{names(systems.filter((s) => s.state === "down"))} · </b>}
          {n.ok} working
          {n.down > 0 && <> · {n.down} down</>}
          {n.off > 0 && <> · {n.off} not installed or not checked</>}
          <span className="sys-env"> · {environment}</span>
        </span>
      </div>
      <span className="sys-pips" aria-hidden="true">
        {systems.map((s) => (
          <i key={s.id} className={`sys-pip sys-pip-${s.state}`} title={`${s.name}: ${stateLabel(s)}`} />
        ))}
      </span>
    </div>
  );
}

function Row({ s, admin, open, onToggle }: { s: SystemInfo; admin: boolean; open: boolean; onToggle: () => void }) {
  const more = admin && (s.details.length > 0 || s.url !== null);
  const main = (
    <>
      <span className="kind-icon"><SystemLogo id={s.id} /></span>
      <span className="sys-name">
        <b>{s.name}</b>
        <small>{s.purpose}</small>
      </span>
      <span className="sys-summary" data-testid={`system-${s.id}-summary`}>
        {s.summary}
      </span>
      {admin && (
        <span className="sys-ms" data-testid={`system-${s.id}-latency`}>
          {s.latency_ms !== null ? `${s.latency_ms} ms` : ""}
        </span>
      )}
      <span className={`state state-${TONES[s.state]} sys-state`} data-testid={`system-${s.id}-state`} data-state={s.state}>
        <i />
        {stateLabel(s)}
      </span>
      {admin && <ChevronIcon className="sys-chevron" style={more ? undefined : { visibility: "hidden" }} />}
    </>
  );
  return (
    <li className={`sys-row sys-row-${s.state}${open && more ? " open" : ""}${admin ? " sys-row-admin" : ""}`} data-testid={`system-${s.id}`}>
      {more ? (
        <button
          type="button"
          className="sys-main"
          aria-expanded={open}
          aria-controls={`system-${s.id}-details`}
          data-testid={`system-${s.id}-toggle`}
          onClick={onToggle}
        >
          {main}
        </button>
      ) : (
        <div className="sys-main">{main}</div>
      )}
      {more && open && (
        <div className="sys-detail" id={`system-${s.id}-details`} data-testid={`system-${s.id}-details`}>
          <dl className="sys-facts">
            {s.details.map(([label, value], i) => (
              <div key={`${label}-${i}`} className={label === "Error" ? "sys-fact-error" : undefined}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          {s.url && (
            <a className="btn btn-ghost btn-sm sys-open" href={s.url} target="_blank" rel="noreferrer" data-testid={`system-${s.id}-link`}>
              Open {s.name}
              <ExternalIcon width={13} height={13} />
            </a>
          )}
        </div>
      )}
    </li>
  );
}

function SkeletonRow() {
  return (
    <li className="sys-row" data-testid="system-loading">
      <div className="sys-main">
        <span className="kind-icon" />
        <span className="sys-name">
          <Skeleton width={96} />
        </span>
        <span className="sys-summary">
          <Skeleton width={160} />
        </span>
        <span className="sys-state">
          <Skeleton width={56} />
        </span>
      </div>
    </li>
  );
}

// ------------------------------------------------------------------ how a request travels

/** One stop on the way: a system of the answer (its dot repeats the check) or a part nobody checks. */
type Stop = { label: string; hint?: string; id?: SystemInfo["id"] };

const STAGES: { title: string; stops: Stop[] }[] = [
  { title: "You", stops: [{ label: "Browser" }] },
  { title: "Entry", stops: [{ label: "Cluster router", hint: "TLS" }] },
  {
    title: "Catalyx",
    stops: [
      { label: "Web app", hint: "/" },
      { label: "API", hint: "/api", id: "api" },
      { label: "API gateway", hint: "/gateway", id: "gateway" },
      { label: "Keycloak", hint: "sign-in", id: "keycloak" },
    ],
  },
  { title: "Data", stops: [{ label: "PostgreSQL", id: "database" }] },
];

/**
 * The way of a request, as a strip: browser, the cluster's router, Catalyx's own parts, the database; the
 * cluster and add-ons beside it. A dot repeats the state from the list below; a part without a check has none.
 */
function Flow({ systems }: { systems: SystemInfo[] }) {
  const by = new Map(systems.map((s) => [s.id, s]));
  const beside = systems.filter((s) => s.group === "addon");
  // Many add-ons: name the ones that are down, count the rest (the list below has them all).
  const many = beside.length > BESIDE_MAX;
  const named = many ? beside.filter((s) => s.state === "down") : beside;
  const rest = count(many ? beside : []);
  const stop = (st: Stop) => {
    const s = st.id ? by.get(st.id) : undefined;
    return (
      <span key={st.label} className={`sys-stop${st.id ? "" : " sys-stop-plain"}`} title={s ? `${s.name}: ${stateLabel(s)}` : undefined}>
        {st.id && <i className={`sys-pip sys-pip-${s?.state ?? "none"}`} />}
        {st.id && <SystemLogo id={st.id} size={13} />}
        {st.label}
        {st.hint && <code>{st.hint}</code>}
      </span>
    );
  };
  return (
    <div className="sys-flow" data-testid="systems-flow" role="group" aria-label="How a request travels">
      <div className="sys-path">
        {STAGES.map((stage, i) => (
          <Fragment key={stage.title}>
            {i > 0 && <ArrowRightIcon className="sys-arrow" />}
            <div className="sys-stage">
              <h4>{stage.title}</h4>
              <div className="sys-stops">{stage.stops.map(stop)}</div>
            </div>
          </Fragment>
        ))}
      </div>
      <div className="sys-stage sys-stage-beside">
        <h4>Beside</h4>
        <div className="sys-stops">
          {many && (
            <>
              {named.map((s) => stop({ label: s.name, id: s.id }))}
              {rest.ok > 0 && (
                <span className="sys-stop sys-stop-sum">
                  <i className="sys-pip sys-pip-ok" />
                  {rest.ok} working
                </span>
              )}
              {rest.off > 0 && (
                <span className="sys-stop sys-stop-sum">
                  <i className="sys-pip sys-pip-off" />
                  {rest.off} not installed or not checked
                </span>
              )}
            </>
          )}
          {many
            ? null
            : beside.length > 0
            ? beside.map((s) => stop({ label: s.name, id: s.id }))
            : ["Kubernetes", "Kubeflow", "Model serving", "LiteLLM", "Observability"].map((label) => (
                <span key={label} className="sys-stop">
                  <i className="sys-pip sys-pip-none" />
                  {label}
                </span>
              ))}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ planned

/** What deploying by chat will need. Nothing here is checked: these are not connected, and decisions are open. */
const PLANNED: { id: string; icon: ReactNode; name: string; purpose: string; open: string }[] = [
  {
    id: "git",
    icon: <GitLogo />,
    name: "Git server",
    purpose: "Every change from chat becomes a pull request",
    open: "Which Git server the company uses",
  },
  {
    id: "rollout",
    icon: <LayersIcon />,
    name: "Rollout",
    purpose: "Approved and merged changes go live on the cluster",
    open: "GitOps (Argo CD, OpenShift GitOps) or applied by Catalyx",
  },
  {
    id: "llm",
    icon: <BotIcon />,
    name: "Chat model",
    purpose: "The model behind chat and the platform agents",
    open: "Which model answers; chat has no backend yet",
  },
];

function Planned() {
  return (
    <section className="section" data-testid="planned-systems">
      <div className="section-head">
        <div className="min0 sys-group-head">
          <h2 className="section-title">Planned</h2>
          <p>Needed for deploying by chat. Not connected yet, so nothing here is checked.</p>
        </div>
      </div>
      <ul className="sys-list sys-planned">
        {PLANNED.map((p) => (
          <li className="sys-row" key={p.id} data-testid={`planned-${p.id}`}>
            <div className="sys-main">
              <span className="kind-icon">{p.icon}</span>
              <span className="sys-name">
                <b>{p.name}</b>
                <small>{p.purpose}</small>
              </span>
              <span className="sys-summary">Open decision: {p.open}</span>
              <span className="sys-planned-tag">Not connected</span>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ------------------------------------------------------------------ the summary strip

/** The nine states in one row, for the Platform overview; a click opens the Systems page. */
export function SystemsSummary({ user, onOpen }: { user: User; onOpen?: () => void }) {
  const { data, failure } = useSystems(user);
  const systems = data?.systems ?? [];
  const n = count(systems);
  // Many systems: the ones down by name, the rest as counts.
  const many = systems.length > STRIP_MAX;
  const named = many ? systems.filter((s) => s.state === "down") : systems;
  const body = (
    <>
      <span className="sys-strip-head">
        {data ? (
          <>
            <i className={`sys-pip sys-pip-${n.down > 0 ? "down" : n.ok > 0 ? "ok" : "off"}`} />
            <b>{plural(systems.length, "system")}</b>
            <span>
              {n.down > 0 ? `${n.down} down` : n.off > 0 ? `${n.ok} working, ${n.off} not checked` : "all working"}
            </span>
          </>
        ) : failure !== null ? (
          <>
            <i className="sys-pip sys-pip-none" />
            <b>Systems</b>
            <span>{failure === "network" ? "the API cannot be reached" : `the API answered HTTP ${failure}`}</span>
          </>
        ) : (
          <Skeleton width={140} />
        )}
      </span>
      <span className="sys-strip-items">
        {named.map((s) => (
          <span key={s.id} className={`sys-strip-item sys-strip-${s.state}`} title={`${stateLabel(s)}: ${s.summary}`} data-testid={`summary-${s.id}`} data-state={s.state}>
            <i className={`sys-pip sys-pip-${s.state}`} />
            {s.name}
          </span>
        ))}
        {many && n.ok > 0 && (
          <span className="sys-strip-item" data-testid="summary-working">
            <i className="sys-pip sys-pip-ok" />
            {n.ok} working
          </span>
        )}
        {many && n.off > 0 && (
          <span className="sys-strip-item sys-strip-off" data-testid="summary-off">
            <i className="sys-pip sys-pip-off" />
            {n.off} not installed or not checked
          </span>
        )}
      </span>
      {onOpen && (
        <span className="sys-strip-more">
          Details
          <ChevronIcon width={13} height={13} />
        </span>
      )}
    </>
  );
  return onOpen ? (
    <button type="button" className="sys-strip" data-testid="systems-summary" onClick={onOpen}>
      {body}
    </button>
  ) : (
    <div className="sys-strip" data-testid="systems-summary">
      {body}
    </div>
  );
}
