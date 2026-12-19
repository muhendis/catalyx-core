// Apps (D75 to D78, docs/hosting.md): a team's REST APIs, MCP servers and A2A agents, run from the team's
// own image in its apps namespace and reached only through the gateway once an admin approves them. Each
// change is a new version; an older version can be rolled out again. The list is #/apps, one app is
// #/apps/<name>, so back, refresh and a shared link open the same place.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { User } from "oidc-client-ts";
import {
  bytesText,
  callApi,
  cpuText,
  errorText,
  quantity,
  sendApi,
  type AppDetail,
  type AppProtocol,
  type AppSpec,
  type AppStateName,
  type AppTeam,
  type HostedApp,
} from "./api";
import { AppLogs, Traffic } from "./app-insight";
import { CopyButton } from "./credentials";
import { AlertIcon, ArrowRightIcon, BotIcon, BoxIcon, ChartIcon, CodeIcon, PlugIcon, PlusIcon, RefreshIcon, RoutesIcon, SparklesIcon, WindowIcon } from "./icons";
import { Banner, EmptyState, FormPanel, ListBar, ListFoot, NoMatches, PageHead, PreviewNote, Section, Segmented, SortTh, StateDot, StatePill, Tag, by, rowToggle, useList, type ListFilter, type Tone } from "./ui";
import { when } from "./workspaces";

// ------------------------------------------------------------------ words and marks

export const PROTOCOLS: Record<AppProtocol, { label: string; noun: string; icon: ReactNode; hint: string }> = {
  http: { label: "REST / HTTP", noun: "HTTP API", icon: <CodeIcon />, hint: "Any HTTP/1.1 API: REST, JSON, a web hook" },
  mcp: { label: "MCP server", noun: "MCP server", icon: <PlugIcon />, hint: "Tools for AI assistants, over Streamable HTTP" },
  a2a: { label: "A2A agent", noun: "A2A agent", icon: <BotIcon />, hint: "An agent other agents call (Agent2Agent)" },
  grpc: { label: "gRPC", noun: "gRPC service", icon: <RoutesIcon />, hint: "Not offered yet: its gateway route comes next" },
};

/** The platform services every app reaches (D84), with their address inside the cluster. Everything else
 *  is closed: no internet, no other namespace; DNS apart. */
export const PLATFORM: { label: string; address: (catalyxNs: string) => string }[] = [
  { label: "LiteLLM", address: (ns) => `http://catalyx-litellm.${ns}-litellm.svc:4000` },
  { label: "Keycloak", address: (ns) => `http://catalyx-keycloak.${ns}.svc:8080` },
];

/** The Catalyx namespace, from an apps namespace (<ns>-apps-<team>, D69). */
export function catalyxNamespace(appsNamespace: string): string {
  const i = appsNamespace.lastIndexOf("-apps-");
  return i > 0 ? appsNamespace.slice(0, i) : appsNamespace;
}

const STATE: Record<AppStateName, [Tone, string]> = {
  running: ["ok", "Running"],
  deploying: ["busy", "Deploying"],
  degraded: ["busy", "Partly running"],
  failed: ["bad", "Failed"],
  missing: ["bad", "Missing"],
  stopped: ["idle", "Stopped"],
  unknown: ["idle", "Unknown"],
};
/** Apps in the order of who needs a look: failed, on their way, running, stopped. */
const RANK: Record<AppStateName, number> = { failed: 0, missing: 0, degraded: 1, deploying: 1, unknown: 2, running: 3, stopped: 4 };

function AppStatus({ app }: { app: HostedApp }) {
  const [tone, label] = STATE[app.status.state] ?? ["idle", app.status.state];
  const counts = app.status.wanted > 0 && app.status.state !== "running" ? ` ${app.status.ready}/${app.status.wanted}` : "";
  return (
    <div className="nb-status">
      <StateDot tone={tone}>
        {label}
        {counts && <span className="muted">{counts}</span>}
      </StateDot>
      {app.status.reason && (
        <small className="clip" title={app.status.reason}>
          {app.status.reason}
        </small>
      )}
    </div>
  );
}

const GATEWAY: Record<HostedApp["gateway"]["status"], [Tone, string]> = {
  approved: ["ok", "Live"],
  pending: ["busy", "Waiting for approval"],
  missing: ["bad", "Not published"],
};

/** The tag of an image (after its last `:`), or its digest's start. */
export function imageTag(image: string | null | undefined): string {
  if (!image) return "—";
  const at = image.indexOf("@");
  if (at >= 0) return image.slice(at + 1, at + 20);
  const slash = image.lastIndexOf("/");
  const colon = image.lastIndexOf(":");
  return colon > slash ? image.slice(colon + 1) : "latest";
}
/** The image's name without its registry: `churn-api:v3`. */
const imageShort = (image: string | null | undefined) => (image ? image.slice(image.lastIndexOf("/") + 1) : "—");

function sizeText(s: AppSpec): string {
  const parts = [cpuText(quantity(s.cpu)), bytesText(quantity(s.memory))];
  if (s.gpu > 0) parts.push(`${s.gpu} GPU`);
  return parts.join(", ");
}
/** What an app scales on, in words: "CPU 70%, memory 80%, 50 requests/s". */
function targetsText(s: Pick<AppSpec, "targetCpu" | "targetMemory" | "targetRequests">): string {
  const t = [
    s.targetCpu != null ? `CPU ${s.targetCpu}%` : "",
    s.targetMemory != null ? `memory ${s.targetMemory}%` : "",
    s.targetRequests != null ? `${s.targetRequests} requests/s` : "",
  ].filter(Boolean);
  return t.join(", ") || "nothing";
}
function replicasText(s: AppSpec): string {
  if (s.minReplicas === 0) return "Stopped (0)";
  if (s.maxReplicas > s.minReplicas) return `${s.minReplicas} to ${s.maxReplicas}, on ${targetsText(s)}`;
  return `${s.minReplicas}`;
}

const mayChange = (role: string | undefined) => role === "lead" || role === "member" || role === "admin";
const mayDelete = (role: string | undefined) => role === "lead" || role === "admin";

// ------------------------------------------------------------------ the screen

/** The app named in the address (#/apps/<name>), or null for the list. */
function fromHash(): string | null {
  const m = window.location.hash.match(/^#\/apps\/([^/?#]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

type AppFilter = "all" | "running" | "look" | "stopped";
type AppSort = "name" | "state" | "team" | "updated";
const FILTERS: ListFilter<HostedApp, AppFilter>[] = [
  { value: "all", label: "All", test: () => true },
  { value: "running", label: "Running", test: (a) => a.status.state === "running" || a.status.state === "deploying" },
  { value: "look", label: "Needs a look", test: (a) => RANK[a.status.state] <= 1 && a.status.state !== "deploying", warn: true, hideEmpty: true },
  { value: "stopped", label: "Stopped", test: (a) => a.status.state === "stopped", hideEmpty: true },
];
const ORDER = by.all<HostedApp>(by.num((a) => RANK[a.status.state] ?? 5), by.text((a) => a.name));
const SORTS: Record<AppSort, (a: HostedApp, b: HostedApp) => number> = {
  name: by.text((a) => a.name),
  state: by.num((a) => RANK[a.status.state] ?? 5),
  team: by.text((a) => a.team),
  updated: by.date((a) => a.updatedAt),
};

/** Live: GET /api/v1/apps, the apps of the caller's teams (an admin: all), and those teams. */
export function Apps({ user }: { user: User }) {
  const [apps, setApps] = useState<HostedApp[] | null>(null);
  const [teams, setTeams] = useState<AppTeam[]>([]);
  // KEDA is on the cluster: requests (and an LLM's queue) can be scaling targets (D89).
  const [keda, setKeda] = useState(false);
  const [off, setOff] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [making, setMaking] = useState(false);
  const [open, setOpen] = useState<string | null>(fromHash);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const r = await callApi("/api/v1/apps", user.access_token);
      if (r.status === 200) {
        const b = r.body as { apps: HostedApp[]; teams: AppTeam[]; scaleOnRequests?: boolean };
        setApps(b.apps);
        setTeams(b.teams);
        setKeda(b.scaleOnRequests === true);
        setOff(null);
        setError(null);
      } else if (r.status === 404 || r.status === 503) {
        setOff(errorText(r));
      } else {
        setError(errorText(r));
      }
    } finally {
      setBusy(false);
    }
  }, [user]);
  useEffect(() => {
    load();
  }, [load]);
  // Back and forward between the list and an app.
  useEffect(() => {
    const onMove = () => setOpen(fromHash());
    window.addEventListener("popstate", onMove);
    return () => window.removeEventListener("popstate", onMove);
  }, []);
  const show = (name: string | null) => {
    const hash = name ? `#/apps/${encodeURIComponent(name)}` : "#/apps";
    if (window.location.hash !== hash) window.history.pushState(null, "", hash);
    setOpen(name);
    window.scrollTo(0, 0);
  };

  // While an app deploys, look again every few seconds.
  const moving = apps?.some((a) => a.status.state === "deploying");
  useEffect(() => {
    if (!moving || open) return;
    const t = window.setTimeout(load, 5000);
    return () => window.clearTimeout(t);
  }, [moving, apps, load, open]);

  const makers = teams.filter((t) => mayChange(t.role) && t.state === "ready");
  const rows = useList<HostedApp, AppFilter, AppSort>(apps, {
    key: (a) => a.name,
    text: (a) => [a.name, a.team, a.description, a.image, PROTOCOLS[a.protocol]?.noun, STATE[a.status.state]?.[1]],
    filters: FILTERS,
    order: ORDER,
    sorts: SORTS,
  });

  if (open) {
    return (
      <section className="stack" data-testid="apps">
        <AppView key={open} user={user} name={open} teams={teams} keda={keda} onBack={() => show(null)} onGone={() => { show(null); load(); }} />
      </section>
    );
  }

  const live = apps?.filter((a) => a.status.state === "running").length ?? 0;
  return (
    <section className="stack" data-testid="apps">
      <PageHead
        title="Deployments"
        text="Your teams' apps, models and LLMs: deploy, scale, roll back. Callers reach each through the gateway or LiteLLM once an admin approves it."
        actions={
          apps && makers.length > 0 ? (
            <button className="btn btn-primary btn-sm" data-testid="app-new" aria-expanded={making} aria-controls="app-new-panel" onClick={() => setMaking(!making)}>
              <PlusIcon width={14} height={14} />
              New deployment
            </button>
          ) : undefined
        }
      />
      {off && (
        <EmptyState
          testId="apps-off"
          title="Deployments are not available"
          icon={<WindowIcon />}
          actions={
            <button className="btn btn-ghost btn-sm" onClick={load}>
              <RefreshIcon width={14} height={14} />
              Try again
            </button>
          }
        >
          {off}
        </EmptyState>
      )}
      {error && (
        <p className="error" role="alert" data-testid="apps-error">
          {error}
        </p>
      )}

      {making && makers.length > 0 && (
        <FormPanel title="New deployment" id="app-new-panel" closeLabel="Close the new deployment form" onClose={() => setMaking(false)} testId="app-new-panel">
          <AppForm
            user={user}
            teams={makers}
            keda={keda}
            onDone={(name) => {
              setMaking(false);
              load();
              show(name);
            }}
            onCancel={() => setMaking(false)}
          />
        </FormPanel>
      )}

      {apps && (
        <section className="section">
          <ListBar
            list={rows}
            search="Find an app, team or image"
            searchTestId="app-search"
            filterLabel="Apps"
            end={
              <button className="btn btn-ghost btn-sm" onClick={load} disabled={busy} data-testid="apps-refresh">
                <RefreshIcon width={14} height={14} className={busy ? "spin" : undefined} />
                Refresh
              </button>
            }
          >
            <div className="list-title">
              <h2 className="section-title">Deployments</h2>
              <span className="count" data-testid="apps-count">
                {apps.length === 0 ? "none" : `${apps.length}, ${live} running`}
              </span>
            </div>
          </ListBar>
          {teams.length > 0 && makers.length === 0 && (
            <p className="muted small" data-testid="apps-readonly">
              You may look at your teams' apps; a team lead can make you a member to deploy your own.
            </p>
          )}
          <div className="tbl-wrap tbl-scroll">
            <table className="tbl tbl-cards tbl-apps" data-testid="apps-table">
              <thead>
                <tr>
                  <SortTh list={rows} by="name">Deployment</SortTh>
                  <SortTh list={rows} by="state">Status</SortTh>
                  <th>Version</th>
                  <th>Gateway</th>
                  <SortTh list={rows} by="updated">Changed</SortTh>
                  <th className="cell-action">
                    <span className="sr-only">Open</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {apps.length === 0 && (
                  <tr>
                    <td colSpan={6} className="tbl-empty">
                      <EmptyState
                        inline
                        title="No apps yet."
                        icon={<WindowIcon />}
                        actions={
                          makers.length > 0 && !making ? (
                            <button className="btn btn-ghost btn-sm" data-testid="app-empty-action" onClick={() => setMaking(true)}>
                              <PlusIcon width={14} height={14} />
                              Deploy the first one
                            </button>
                          ) : undefined
                        }
                      >
                        {teams.length === 0
                          ? "Apps belong to a team. Once you are in a team workspace, you can deploy its apps here."
                          : "An app runs your container image: an HTTP API, an MCP server or an agent. You get its address on the gateway."}
                      </EmptyState>
                    </td>
                  </tr>
                )}
                <NoMatches list={rows} noun="apps" colSpan={6} />
                {rows.rows.map((a) => {
                  const p = PROTOCOLS[a.protocol];
                  const [gwTone, gwText] = GATEWAY[a.gateway.status];
                  return (
                    <tr key={a.name} className="row-click" onClick={rowToggle} data-testid={`app-row-${a.name}`}>
                      <td className="c-name">
                        <div className="cell-main">
                          <span className={`kind-icon${a.status.state === "running" ? " kind-on" : ""}`}>{p?.icon}</span>
                          <div className="min0">
                            <b className="clip" title={a.name}>
                              {a.name}
                            </b>
                            <small className="clip" title={a.description ?? undefined}>
                              {p?.noun} · {a.team}
                            </small>
                          </div>
                        </div>
                      </td>
                      <td className="c-status" data-testid={`app-status-${a.name}`}>
                        <AppStatus app={a} />
                      </td>
                      <td className="c-meta nowrap" data-label="Version" title={a.image ?? undefined}>
                        v{a.revision}
                        {imageTag(a.image) !== `v${a.revision}` && <span className="muted"> · {imageTag(a.image)}</span>}
                      </td>
                      <td className="c-meta nowrap" data-label="Gateway">
                        <StateDot tone={gwTone}>{gwText}</StateDot>
                      </td>
                      <td className="c-meta nowrap" data-label="Changed">
                        {when(a.updatedAt)}
                      </td>
                      <td className="c-actions cell-action">
                        <button className="btn btn-ghost btn-sm" data-row-toggle data-testid={`app-open-${a.name}`} onClick={() => show(a.name)} aria-label={`Open ${a.name}`}>
                          Open
                          <ArrowRightIcon width={14} height={14} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <ListFoot list={rows} noun="apps" />
        </section>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ one app

function AppView(props: { user: User; name: string; teams: AppTeam[]; keda: boolean; onBack: () => void; onGone: () => void }) {
  const { user, name } = props;
  const [app, setApp] = useState<AppDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [changing, setChanging] = useState(false);
  const base = `/api/v1/apps/${encodeURIComponent(name)}`;

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const r = await callApi(base, user.access_token);
      if (r.status === 200) {
        setApp(r.body as AppDetail);
        setError(null);
      } else setError(errorText(r));
    } finally {
      setBusy(false);
    }
  }, [base, user]);
  useEffect(() => {
    load();
  }, [load]);
  const moving = app?.status.state === "deploying";
  useEffect(() => {
    if (!moving) return;
    const t = window.setTimeout(load, 5000);
    return () => window.clearTimeout(t);
  }, [moving, app, load]);

  const team = props.teams.find((t) => t.name === app?.team);
  const canChange = mayChange(app?.role);

  const roll = async (spec: AppSpec, what: string, done: string) => {
    setError(null);
    setNote(null);
    const r = await sendApi("PUT", base, user.access_token, { spec, note: what });
    if (r.status === 200) setNote(done);
    else setError(errorText(r));
    await load();
  };

  if (!app) {
    return (
      <>
        <button className="link-btn app-back" onClick={props.onBack} data-testid="app-back">
          ← All apps
        </button>
        {error ? (
          <EmptyState testId="app-missing" title={`${name} cannot be shown`} icon={<WindowIcon />}>
            {error}
          </EmptyState>
        ) : (
          <p className="muted">Loading…</p>
        )}
      </>
    );
  }

  const spec = app.spec;
  const p = PROTOCOLS[app.protocol];
  const [tone, label] = STATE[app.status.state] ?? ["idle", app.status.state];
  const address = `${window.location.origin}${app.gateway.path}`;
  // Start again with the last minimum above 0, so a stop and a start bring back what ran.
  const lastMin = app.revisions.find((r) => r.spec.minReplicas > 0)?.spec.minReplicas ?? 1;
  const stopped = spec?.minReplicas === 0;

  return (
    <div className="stack" data-testid={`app-${app.name}`}>
      <button className="link-btn app-back" onClick={props.onBack} data-testid="app-back">
        ← All apps
      </button>
      <PageHead
        title={app.name}
        text={
          <>
            {p?.noun} of team <b>{team?.displayName ?? app.team}</b>
            {app.description ? ` · ${app.description}` : ""}
          </>
        }
        actions={
          <>
            <StatePill tone={tone}>{label}</StatePill>
            <button className="btn btn-ghost btn-sm" onClick={load} disabled={busy} data-testid="app-refresh">
              <RefreshIcon width={14} height={14} className={busy ? "spin" : undefined} />
              Refresh
            </button>
            {canChange && spec && (
              <button
                className="btn btn-ghost btn-sm"
                data-testid={stopped ? "app-start" : "app-stop"}
                onClick={() =>
                  stopped
                    ? roll({ ...spec, minReplicas: lastMin, maxReplicas: Math.max(spec.maxReplicas, lastMin) }, "started", "Starting. It is running again in a minute.")
                    : roll({ ...spec, minReplicas: 0 }, "stopped", "Stopped. Its settings stay; Start brings it back.")
                }
              >
                {stopped ? "Start" : "Stop"}
              </button>
            )}
            {canChange && spec && (
              <button className="btn btn-primary btn-sm" data-testid="app-change" aria-expanded={changing} aria-controls="app-change-panel" onClick={() => setChanging(!changing)}>
                Change
              </button>
            )}
          </>
        }
      />

      {app.status.state !== "running" && app.status.state !== "stopped" && app.status.reason && (
        <Banner tone={tone} icon={<AlertIcon />} testId="app-reason">
          <b>{label}:</b> {app.status.reason}
        </Banner>
      )}
      {app.gateway.status === "pending" && (
        <Banner tone="busy" testId="app-gateway-pending">
          <b>Waiting for an admin's approval.</b> Until then the gateway has no route to it; inside the cluster it already runs.
        </Banner>
      )}
      {app.gateway.status === "missing" && (
        <Banner tone="bad" testId="app-gateway-missing">
          <b>Not published.</b> Its gateway service was removed; delete the app and make it again to publish it.
        </Banner>
      )}
      {note && (
        <Banner tone="ok" testId="app-note">
          {note}
        </Banner>
      )}
      {error && (
        <p className="error" role="alert" data-testid="app-error">
          {error}
        </p>
      )}

      {changing && spec && team && (
        <FormPanel title={`Change ${app.name}`} text={`Saved as version ${app.revision + 1} and rolled out; version ${app.revision} stays to roll back to.`} id="app-change-panel" closeLabel="Close the change form" onClose={() => setChanging(false)} testId="app-change-panel">
          <AppForm
            user={user}
            teams={[team]}
            keda={props.keda}
            app={app}
            onDone={() => {
              setChanging(false);
              setNote("Saved. The new version rolls out now.");
              load();
            }}
            onCancel={() => setChanging(false)}
          />
        </FormPanel>
      )}

      {spec && (
        <div className="ws-summary" data-testid="app-facts">
          <dl className="ws-facts app-facts">
            <div>
              <dt>Address</dt>
              <dd className="app-address">
                <code className="clip" title={address}>
                  {app.gateway.path}
                </code>
                {app.gateway.status === "approved" && <CopyButton text={address} testId="app-copy-address" />}
              </dd>
            </div>
            <div>
              <dt>Image</dt>
              <dd>
                <code className="clip" title={spec.image}>
                  {imageShort(spec.image)}
                </code>
              </dd>
            </div>
            <div>
              <dt>Each replica</dt>
              <dd>{sizeText(spec)}</dd>
            </div>
            <div>
              <dt>Replicas</dt>
              <dd data-testid="app-replicas">
                {replicasText(spec)}
                {!stopped && (
                  <small className="muted">
                    {" "}
                    · {app.status.ready} of {app.status.wanted} ready
                  </small>
                )}
              </dd>
            </div>
          </dl>
          {app.gateway.status === "approved" && (
            <div className="ws-use-row app-call">
              <h4>Call it</h4>
              <p className="muted small min0">
                With an access token that includes <b>{app.name}</b> (Access tokens): <code>Authorization: Bearer &lt;token&gt;</code> on{" "}
                <code>{address}</code>
              </p>
            </div>
          )}
          <div className="ws-use-row app-call" data-testid="app-connections">
            <h4>Connects to</h4>
            <p className="muted small min0">
              {PLATFORM.map((p, i) => (
                <span key={p.label}>
                  {i > 0 && " · "}
                  <b>{p.label}</b> <code>{p.address(catalyxNamespace(app.namespace))}</code>
                </span>
              ))}
              {" · nothing else"}
            </p>
          </div>
        </div>
      )}

      <Traffic user={user} app={app.name} />
      <Pods app={app} />
      <Versions app={app} canChange={canChange} onRollback={async (n) => {
        setError(null);
        setNote(null);
        const r = await sendApi("POST", `${base}/rollback`, user.access_token, { revision: n });
        if (r.status === 200) setNote(`Version ${n} rolls out again, as version ${app.revision + 1}.`);
        else setError(errorText(r));
        await load();
      }} />
      {spec && <Secrets user={user} app={app} spec={spec} canChange={canChange} />}
      <Events app={app} />
      <AppLogs user={user} app={app.name} allowed={canChange} />

      {mayDelete(app.role) && (
        <Section title="Delete this app" text="Its pods, Service and gateway route go at once; its versions stay in the audit trail. This cannot be undone." testId="app-danger">
          <div>
            <button
              className="btn btn-ghost btn-sm danger"
              data-testid="app-delete"
              onClick={async () => {
                if (!window.confirm(`Delete the app ${app.name}? Callers get no answer from ${app.gateway.path} any more. This cannot be undone.`)) return;
                const r = await sendApi("DELETE", base, user.access_token);
                if (r.status === 204) props.onGone();
                else setError(errorText(r));
              }}
            >
              Delete {app.name}
            </button>
          </div>
        </Section>
      )}
      {!canChange && (
        <p className="muted small" data-testid="app-readonly">
          You may look at this app; its team's leads and members change it.
        </p>
      )}
    </div>
  );
}

function Pods({ app }: { app: AppDetail }) {
  return (
    <Section title="Replicas" text={app.pods.length === 0 ? undefined : "The pods that run it now; restarts and the reason when one does not run."} testId="app-pods">
      {app.pods.length === 0 ? (
        <p className="muted small">{app.status.state === "stopped" ? "None: the app is stopped." : "None yet."}</p>
      ) : (
        <div className="tbl-wrap">
          <table className="tbl tbl-cards">
            <thead>
              <tr>
                <th>Pod</th>
                <th>State</th>
                <th>Version</th>
                <th>Restarts</th>
                <th>Started</th>
              </tr>
            </thead>
            <tbody>
              {app.pods.map((p) => (
                <tr key={p.name} data-testid={`app-pod-${p.name}`}>
                  <td className="c-name">
                    <code className="clip" title={p.name}>
                      {p.name}
                    </code>
                  </td>
                  <td className="c-status">
                    <StateDot tone={p.ready ? "ok" : p.reason ? "bad" : "busy"}>{p.ready ? "Ready" : (p.reason ?? p.phase)}</StateDot>
                  </td>
                  <td className="c-meta nowrap" data-label="Version">
                    {p.revision ? `v${p.revision}` : "—"}
                  </td>
                  <td className={`c-meta nowrap${p.restarts > 3 ? " warn-text" : ""}`} data-label="Restarts">
                    {p.restarts}
                  </td>
                  <td className="c-meta nowrap" data-label="Started">
                    {when(p.startedAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

function Versions({ app, canChange, onRollback }: { app: AppDetail; canChange: boolean; onRollback: (n: number) => void }) {
  return (
    <Section title="Versions" text="Every change is a version. Rolling back rolls an earlier one out again, as a new version." testId="app-versions">
      <div className="tbl-wrap">
        <table className="tbl tbl-cards tbl-versions">
          <thead>
            <tr>
              <th>Version</th>
              <th>Image</th>
              <th>What changed</th>
              <th>By</th>
              <th className="cell-action">
                <span className="sr-only">Roll back</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {app.revisions.map((r) => (
              <tr key={r.revision} data-testid={`app-version-${r.revision}`}>
                <td className="c-name">
                  <b>v{r.revision}</b> {r.revision === app.revision && <Tag>current</Tag>}
                </td>
                <td className="c-meta nowrap" data-label="Image" title={r.spec.image}>
                  {imageShort(r.spec.image)}
                </td>
                <td className="c-meta" data-label="What changed">
                  {r.note ?? <span className="muted">—</span>}
                </td>
                <td className="c-meta nowrap" data-label="By">
                  {r.createdBy} <span className="muted">· {when(r.createdAt)}</span>
                </td>
                <td className="c-actions cell-action">
                  {canChange && r.revision !== app.revision && (
                    <button
                      className="btn btn-quiet btn-sm"
                      data-testid={`app-rollback-${r.revision}`}
                      onClick={() => {
                        if (window.confirm(`Roll ${app.name} back to version ${r.revision} (${imageShort(r.spec.image)})? It becomes version ${app.revision + 1}.`)) onRollback(r.revision);
                      }}
                    >
                      Roll back
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

function Secrets({ user, app, spec, canChange }: { user: User; app: AppDetail; spec: AppSpec; canChange: boolean }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const valueRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) valueRef.current?.focus();
  }, [editing]);
  const path = (k: string) => `/api/v1/apps/${encodeURIComponent(app.name)}/secrets/${encodeURIComponent(k)}`;
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const r = await sendApi("PUT", path(editing), user.access_token, { value });
    setMsg(r.status === 204 ? { ok: true, text: `${editing} is set. The app restarts to read it.` } : { ok: false, text: errorText(r) });
    if (r.status === 204) {
      setEditing(null);
      setValue("");
    }
  };
  return (
    <Section
      title="Secret values"
      text="Passwords and keys the app reads as environment variables. Catalyx writes them into the app's Kubernetes Secret and never shows them again; set one anew to change it."
      testId="app-secrets"
    >
      {spec.secretEnv.length === 0 ? (
        <p className="muted small">None. Name them under Change → Environment, then set their values here.</p>
      ) : (
        <ul className="secret-list">
          {spec.secretEnv.map((k) => (
            <li key={k} data-testid={`app-secret-${k}`}>
              <code>{k}</code>
              {editing === k ? (
                <form className="secret-form" onSubmit={save}>
                  <label className="sr-only" htmlFor="app-secret-value">
                    Value of {k}
                  </label>
                  <input
                    id="app-secret-value"
                    ref={valueRef}
                    className="input"
                    type="password"
                    autoComplete="off"
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setEditing(null);
                    }}
                    data-testid="app-secret-value"
                  />
                  <button className="btn btn-primary btn-sm" type="submit" data-testid="app-secret-save">
                    Save
                  </button>
                  <button className="btn btn-quiet btn-sm" type="button" onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                </form>
              ) : (
                canChange && (
                  <span className="row-actions">
                    <button className="btn btn-ghost btn-sm" data-testid={`app-secret-set-${k}`} onClick={() => { setEditing(k); setValue(""); setMsg(null); }}>
                      Set value
                    </button>
                    <button
                      className="btn btn-quiet btn-sm danger"
                      data-testid={`app-secret-remove-${k}`}
                      onClick={async () => {
                        if (!window.confirm(`Remove the value of ${k}? The app restarts without it and may not start until it is set again.`)) return;
                        const r = await sendApi("DELETE", path(k), user.access_token);
                        setMsg(r.status === 204 ? { ok: true, text: `${k} is removed.` } : { ok: false, text: errorText(r) });
                      }}
                    >
                      Remove
                    </button>
                  </span>
                )
              )}
            </li>
          ))}
        </ul>
      )}
      {msg && (
        <p className={msg.ok ? "muted small" : "error"} role={msg.ok ? "status" : "alert"} data-testid="app-secret-msg">
          {msg.text}
        </p>
      )}
    </Section>
  );
}

function Events({ app }: { app: AppDetail }) {
  if (app.events.length === 0) return null;
  return (
    <Section title="Recent events" text="What Kubernetes reported about the app's rollout and pods, newest first." testId="app-events">
      <ul className="event-list">
        {app.events.map((e, i) => (
          <li key={i} className={e.type === "Warning" ? "warn" : undefined}>
            <span className="nowrap muted small">{when(e.at)}</span>
            <span className="min0">
              <b>{e.reason}</b> {e.message}
              {e.count && e.count > 1 ? <span className="muted"> ×{e.count}</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

// ------------------------------------------------------------------ the form: a new app, or a change

const CPU = ["100m", "250m", "500m", "1", "2", "4", "8", "16"];
const MEMORY = ["128Mi", "256Mi", "512Mi", "1Gi", "2Gi", "4Gi", "8Gi", "16Gi", "32Gi", "64Gi"];
const MAX_REPLICAS = 20;
type Field = "team" | "name" | "image" | "model" | "vllm" | "port" | "rpm" | "health" | "metrics" | "cpu" | "replicas" | "env" | "secrets" | "description";
type Mode = "fixed" | "auto" | "stopped";
/** What a deployment runs (D86, D87): the team's image, a traditional ML model on a KServe runtime, or a Gen AI model on vLLM. */
type Kind = "app" | "model" | "llm";
const KINDS: Record<Kind, { label: string; hint: string; live: boolean; deploy: string; icon: typeof BoxIcon }> = {
  app: { label: "App", hint: "Your own image: a REST API, an MCP server or an A2A agent", live: true, deploy: "Deploy app", icon: BoxIcon },
  model: { label: "ML", hint: "A trained model on a ready runtime: scikit-learn, XGBoost, ONNX, …", live: false, deploy: "Deploy model", icon: ChartIcon },
  llm: { label: "Gen AI", hint: "An LLM on vLLM with GPUs, offered to callers in LiteLLM", live: false, deploy: "Deploy LLM", icon: SparklesIcon },
};
/**
 * ML (D86, D88): the model formats KServe 0.15 (Kubeflow 1.10.2) serves with a ready runtime. KServe
 * picks the runtime from the format and the protocol; `protocols` are the ones a runtime of 0.15 offers for it.
 */
type Framework = "sklearn" | "xgboost" | "lightgbm" | "onnx" | "pytorch" | "tensorflow" | "mlflow";
type MlProtocol = "v1" | "v2";
const FRAMEWORKS: Record<Framework, { label: string; files: string; gpu: boolean; protocols: MlProtocol[] }> = {
  sklearn: { label: "scikit-learn", files: "model.joblib or .pkl", gpu: false, protocols: ["v2", "v1"] },
  xgboost: { label: "XGBoost", files: "model.bst or .json", gpu: false, protocols: ["v2", "v1"] },
  lightgbm: { label: "LightGBM", files: "model.bst", gpu: false, protocols: ["v2", "v1"] },
  onnx: { label: "ONNX", files: "model.onnx", gpu: true, protocols: ["v2"] },
  pytorch: { label: "PyTorch", files: "a TorchServe .mar", gpu: true, protocols: ["v2", "v1"] },
  tensorflow: { label: "TensorFlow", files: "a SavedModel", gpu: true, protocols: ["v1", "v2"] },
  mlflow: { label: "MLflow", files: "an MLflow model folder", gpu: false, protocols: ["v2"] },
};
const ML_PROTOCOLS: Record<MlProtocol, { label: string; hint: string }> = {
  v2: { label: "Open Inference Protocol (v2)", hint: "Typed tensors; the same API on every runtime" },
  v1: { label: "KServe v1", hint: "Plain JSON instances in, predictions out" },
};
/** KServe's batcher: requests that arrive together are sent to the model as one batch. */
export type MlSettings = { protocol: MlProtocol; batching: boolean; batchSize: number; batchWait: number };
const ML_BASE: MlSettings = { protocol: "v2", batching: false, batchSize: 32, batchWait: 100 };
const BATCH_SIZES = [4, 8, 16, 32, 64, 128];
const BATCH_WAITS = [10, 50, 100, 250, 500, 1000];
/** The path a caller posts to, after /gateway/<name>. */
const mlPath = (p: MlProtocol, name: string) => (p === "v2" ? `/v2/models/${name}/infer` : `/v1/models/${name}:predict`);
/** What KServe gets: the predictor of the InferenceService (D86). */
export function kservePredictor(f: Framework, ml: MlSettings, uri: string): string[] {
  const lines = ["predictor:", "  model:", `    modelFormat: { name: ${f} }`, `    protocolVersion: ${ml.protocol}`, `    storageUri: ${uri || "<model files>"}`];
  if (ml.batching) lines.push(`  batcher: { maxBatchSize: ${ml.batchSize}, maxLatency: ${ml.batchWait} }`);
  return lines;
}

/** What serves a Gen AI model (D81, D87): vLLM on KServe here; llm-d once the cluster has Kubernetes 1.32+. */
type Engine = "vllm" | "llmd";
const ENGINES: Record<Engine, { label: string; hint: string; live: boolean }> = {
  vllm: { label: "vLLM", hint: "One model on the GPUs of one node, with an OpenAI-compatible API", live: true },
  llmd: { label: "llm-d", hint: "vLLM across nodes, routed by cache. Needs Kubernetes 1.32+ and a newer KServe", live: false },
};
/**
 * The vLLM settings the form offers (D87). Only these: no free-text arguments, so nothing such as
 * --trust-remote-code (it runs code from the model's repository) reaches the runtime.
 */
export type VllmSettings = {
  maxModelLen: number;
  gpuMemory: number;
  maxSeqs: number;
  batchTokens: number;
  dtype: "auto" | "bfloat16" | "float16";
  quantization: "none" | "awq" | "gptq" | "fp8";
  kvCache: "auto" | "fp8";
  prefixCaching: boolean;
  tools: boolean;
  toolParser: "hermes" | "llama3_json" | "mistral";
};
const VLLM_BASE: VllmSettings = {
  maxModelLen: 8192,
  gpuMemory: 90,
  maxSeqs: 256,
  batchTokens: 8192,
  dtype: "auto",
  quantization: "none",
  kvCache: "auto",
  prefixCaching: true,
  tools: false,
  toolParser: "hermes",
};
type Preset = "chat" | "agents" | "long" | "throughput";
/** Ready profiles from vLLM's tuning guide: each is a starting point that Advanced can change. */
const PRESETS: Record<Preset, { label: string; hint: string; settings: VllmSettings }> = {
  chat: { label: "Chat", hint: "Assistants and questions and answers; balanced", settings: VLLM_BASE },
  agents: { label: "Agents and tools", hint: "Tool calls, long shared system prompts", settings: { ...VLLM_BASE, maxModelLen: 16384, maxSeqs: 128, tools: true } },
  long: { label: "Long context", hint: "RAG and long documents", settings: { ...VLLM_BASE, maxModelLen: 32768, maxSeqs: 64, batchTokens: 16384 } },
  throughput: { label: "High throughput", hint: "Batch jobs and short prompts", settings: { ...VLLM_BASE, maxModelLen: 4096, maxSeqs: 512, batchTokens: 16384 } },
};
const MODEL_LENS = [2048, 4096, 8192, 16384, 32768, 65536, 131072];
const BATCH_TOKENS = [2048, 4096, 8192, 16384, 32768];
/** Tensor parallelism splits a model's attention heads across GPUs, so it is a power of two (D81). */
const TP_GPUS = [1, 2, 4, 8];
const TOOL_PARSERS: Record<VllmSettings["toolParser"], string> = {
  hermes: "Hermes format (Qwen, Hermes)",
  llama3_json: "Llama 3.1 and later",
  mistral: "Mistral",
};
const tokensText = (n: number) => `${n / 1024}k`;
/** A profile's figures, shown as chips on its card. */
const presetFacts = (v: VllmSettings) => [`${tokensText(v.maxModelLen)} context`, `${v.maxSeqs} at once`, ...(v.tools ? ["tools"] : [])];
const sameMl = (a: MlSettings, b: MlSettings) => (Object.keys(a) as (keyof MlSettings)[]).every((k) => a[k] === b[k]);
const sameSettings = (a: VllmSettings, b: VllmSettings) => (Object.keys(a) as (keyof VllmSettings)[]).every((k) => a[k] === b[k]);

/** The arguments vLLM gets: its defaults are left out, so the list shows what differs (vLLM V1 engine). */
export function vllmArgs(v: VllmSettings, gpus: number): string[] {
  const a = [`--max-model-len=${v.maxModelLen}`, `--gpu-memory-utilization=${(v.gpuMemory / 100).toFixed(2)}`, `--max-num-seqs=${v.maxSeqs}`, `--max-num-batched-tokens=${v.batchTokens}`];
  if (gpus > 1) a.push(`--tensor-parallel-size=${gpus}`);
  if (v.dtype !== "auto") a.push(`--dtype=${v.dtype}`);
  if (v.quantization !== "none") a.push(`--quantization=${v.quantization}`);
  if (v.kvCache !== "auto") a.push(`--kv-cache-dtype=${v.kvCache}`);
  if (!v.prefixCaching) a.push("--no-enable-prefix-caching");
  if (v.tools) a.push("--enable-auto-tool-choice", `--tool-call-parser=${v.toolParser}`);
  return a;
}
const MODEL_URI = /^(s3|pvc|gs|https?):\/\/\S+$/;
const HF_ID = /^[A-Za-z0-9][\w.-]*\/[\w.-]+$/;
/** How long the autoscaler waits before it removes replicas (D85). */
const WAITS = [60, 120, 300, 600, 900, 1800];
const waitText = (sec: number) => (sec < 60 ? `${sec} s` : `${sec / 60} min`);
const URL_PATH = /^\/[A-Za-z0-9/._~-]{0,199}$/;
const whole = (v: string) => (/^\d+$/.test(v) ? Number(v) : NaN);

/** What is wrong with an app's name, in the API's rules (hosting/mod.rs check_app_name), or null. */
export function appNameProblem(n: string): string | null {
  if (!n) return "Give it a name.";
  if (!/^[a-z0-9-]+$/.test(n)) return "Use lowercase letters, digits and - only.";
  if (!/^[a-z]/.test(n)) return "Start with a letter.";
  if (n.length < 2 || n.length > 30) return "2 to 30 characters.";
  if (n.endsWith("-") || n.includes("--")) return "No - at the end, and no two in a row.";
  if (n.startsWith("catalyx")) return "Names starting with catalyx are kept for the platform.";
  return null;
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

/** What is wrong with an image's version, in the API's rules (hosting/mod.rs image_version_problem), or null. */
export function imageVersionProblem(image: string): string | null {
  const last = image.slice(image.lastIndexOf("/") + 1);
  const at = last.indexOf("@");
  if (at >= 0) return /^sha256:[0-9a-f]{64}$/.test(last.slice(at + 1)) ? null : "A digest is @sha256: and 64 hex digits.";
  const colon = last.indexOf(":");
  if (colon < 0 || colon === last.length - 1) return "Give a version tag, such as :v3 (without one, Kubernetes runs :latest).";
  if (last.slice(colon + 1) === "latest") return ":latest changes under the app; give a version tag, such as :v3.";
  return null;
}

/** A plain variable whose name says it holds a password or key (hosting/mod.rs names_a_secret). */
export function namesASecret(name: string): boolean {
  const words = name.toUpperCase().split("_").filter(Boolean);
  return words.some((w) => ["PASSWORD", "PASSWD", "SECRET", "CREDENTIALS"].includes(w)) || ["TOKEN", "KEY", "APIKEY"].includes(words[words.length - 1] ?? "");
}

/** KEY=value lines; blank lines and # comments are skipped. */
export function parseEnv(text: string): { env: Record<string, string>; problem: string | null } {
  const env: Record<string, string> = {};
  for (const [i, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    const k = eq < 0 ? line : line.slice(0, eq).trim();
    if (eq < 0) return { env, problem: `Line ${i + 1}: write NAME=value.` };
    if (!ENV_NAME.test(k)) return { env, problem: `Line ${i + 1}: ${k || "the name"} is not a variable name (letters, digits, _).` };
    if (k in env) return { env, problem: `Line ${i + 1}: ${k} is set twice.` };
    if (namesASecret(k)) return { env, problem: `Line ${i + 1}: ${k} looks like a password or key; add it under secret values instead.` };
    env[k] = line.slice(eq + 1).trim();
  }
  return { env, problem: null };
}

/** The field an API message is about: its messages start with the field ("image: …"). */
function fieldOf(message: string): Field | null {
  const head = message.split(":")[0].trim();
  const map: Record<string, Field> = {
    name: "name",
    image: "image",
    port: "port",
    cpu: "cpu",
    cpuLimit: "cpu",
    memory: "cpu",
    gpu: "cpu",
    replicas: "replicas",
    minReplicas: "replicas",
    maxReplicas: "replicas",
    targetCpu: "replicas",
    targetMemory: "replicas",
    scaleDownSeconds: "replicas",
    requestsPerMinute: "rpm",
    healthPath: "health",
    metricsPath: "metrics",
    metricsPort: "metrics",
    env: "env",
    "env, secretEnv": "env",
    secretEnv: "secrets",
    description: "description",
    protocol: "name",
  };
  if (message.startsWith("one replica is larger")) return "cpu";
  return map[head] ?? null;
}

/** A section of the app form: a heading, an optional line under it, its fields. */
function FormSection(props: { id: string; title: string; text?: ReactNode; children: ReactNode }) {
  return (
    <section className="app-sec" aria-labelledby={`app-sec-${props.id}`} data-testid={`app-sec-${props.id}`}>
      <div className="app-sec-head">
        <h4 id={`app-sec-${props.id}`}>{props.title}</h4>
        {props.text && <p className="muted small">{props.text}</p>}
      </div>
      <div className="form-grid">{props.children}</div>
    </section>
  );
}

function AppForm(props: { user: User; teams: AppTeam[]; keda: boolean; app?: AppDetail; onDone: (name: string) => void; onCancel: () => void }) {
  const edit = props.app;
  const keda = props.keda;
  const s = edit?.spec;
  const initialMode: Mode = !s ? "fixed" : s.minReplicas === 0 ? "stopped" : s.maxReplicas > s.minReplicas ? "auto" : "fixed";
  const [form, setForm] = useState(() => ({
    team: edit?.team ?? props.teams[0]?.name ?? "",
    name: edit?.name ?? "",
    protocol: (edit?.protocol ?? "http") as AppProtocol,
    description: edit?.description ?? "",
    image: s?.image ?? "",
    port: String(s?.port ?? 8080),
    rpm: String(s?.requestsPerMinute ?? 600),
    health: s?.healthPath ?? "",
    metricsPath: s?.metricsPath ?? "",
    metricsPort: s?.metricsPort ? String(s.metricsPort) : "",
    cpu: s?.cpu ?? "250m",
    memory: s?.memory ?? "256Mi",
    gpu: String(s?.gpu ?? 0),
    mode: initialMode,
    count: String(s && s.minReplicas > 0 && initialMode === "fixed" ? s.minReplicas : 1),
    min: String(initialMode === "auto" ? s!.minReplicas : 1),
    max: String(initialMode === "auto" ? s!.maxReplicas : 3),
    onCpu: s ? s.targetCpu != null : true,
    cpuTarget: String(s?.targetCpu ?? 70),
    onMemory: s?.targetMemory != null,
    memoryTarget: String(s?.targetMemory ?? 80),
    onRequests: s?.targetRequests != null,
    requestsTarget: String(s?.targetRequests ?? 50),
    queueTarget: "5",
    wait: String(s?.scaleDownSeconds ?? 300),
    modelUri: "",
    llm: "",
    env: s ? Object.entries(s.env).map(([k, v]) => `${k}=${v}`).join("\n") : "",
    secrets: s?.secretEnv.join(" ") ?? "",
    note: "",
  }));
  type F = typeof form;
  const [kind, setKind] = useState<Kind>("app");
  const [previewSent, setPreviewSent] = useState(false);
  const [preset, setPreset] = useState<Preset>("chat");
  const [vllm, setVllm] = useState<VllmSettings>(PRESETS.chat.settings);
  const isApp = kind === "app";
  const setV = <K extends keyof VllmSettings>(k: K, v: VllmSettings[K]) => {
    setVllm((x) => ({ ...x, [k]: v }));
    setPreviewSent(false);
  };
  const choosePreset = (p: Preset) => {
    setPreset(p);
    setVllm(PRESETS[p].settings);
    setPreviewSent(false);
  };
  const custom = !sameSettings(vllm, PRESETS[preset].settings);
  const [framework, setFramework] = useState<Framework>("sklearn");
  const [ml, setMl] = useState<MlSettings>(ML_BASE);
  const [mlOpen, setMlOpen] = useState(false);
  const [advOpen, setAdvOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const setM = <K extends keyof MlSettings>(k: K, v: MlSettings[K]) => {
    setMl((x) => ({ ...x, [k]: v }));
    setPreviewSent(false);
  };
  const chooseFramework = (f: Framework) => {
    setFramework(f);
    // Keep the protocol if the new format has it, else take the format's first.
    setMl((x) => ({ ...x, protocol: FRAMEWORKS[f].protocols.includes(x.protocol) ? x.protocol : FRAMEWORKS[f].protocols[0] }));
    setPreviewSent(false);
  };
  const [vllmOpen, setVllmOpen] = useState(false);
  const [tried, setTried] = useState(false);
  const [server, setServer] = useState<{ field: Field | null; text: string } | null>(null);
  const [sending, setSending] = useState(false);
  const refs = useRef<Partial<Record<Field, HTMLElement | null>>>({});
  const reg = (f: Field) => (el: HTMLElement | null) => {
    refs.current[f] = el;
  };
  const team = props.teams.find((t) => t.name === form.team) ?? props.teams[0];
  const set = <K extends keyof F>(k: K, v: F[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    setServer(null);
    setPreviewSent(false);
  };

  const cpus = useMemo(() => {
    const max = quantity(team?.plan.cpu);
    const list = CPU.filter((c) => quantity(c) <= max);
    return list.includes(form.cpu) ? list : [...list, form.cpu];
  }, [team, form.cpu]);
  const mems = useMemo(() => {
    const max = quantity(team?.plan.memory);
    const list = MEMORY.filter((m) => quantity(m) <= max);
    return list.includes(form.memory) ? list : [...list, form.memory];
  }, [team, form.memory]);

  // ---- checks, in the API's words (hosting/mod.rs Spec::validate)
  const parsed = parseEnv(form.env);
  const secretNames = form.secrets.split(/[\s,]+/).filter(Boolean);
  const problems: Partial<Record<Field, string>> = {};
  if (!edit) {
    if (!team) problems.team = "Pick a team.";
    const np = appNameProblem(form.name.trim());
    if (np) problems.name = np;
  }
  const img = form.image.trim();
  if (!isApp) {
    // Checked here, so the preview shows what the form will ask once models can be deployed.
  } else if (!img) problems.image = "Give the image to run.";
  else if (/\s/.test(img)) problems.image = "An image name has no spaces.";
  else if (team && !team.registries.some((r) => img.startsWith(r) && img.length > r.length)) problems.image = `It must come from ${team.registries.join(" or ")}`;
  else if (imageVersionProblem(img)) problems.image = imageVersionProblem(img) ?? undefined;
  const port = whole(form.port);
  if (!(port >= 1 && port <= 65535)) problems.port = "A port from 1 to 65535.";
  const rpm = whole(form.rpm);
  if (!(rpm >= 1 && rpm <= 100000)) problems.rpm = "1 to 100000 a minute.";
  if (kind === "model" && !MODEL_URI.test(form.modelUri.trim())) problems.model = "Where the model's files are: s3://…, pvc://… or https://…";
  if (kind === "model" && !FRAMEWORKS[framework].gpu && Number(form.gpu) > 0) problems.cpu = `${FRAMEWORKS[framework].label} runs on CPU only; choose No GPU.`;
  if (kind === "llm" && !(HF_ID.test(form.llm.trim()) || MODEL_URI.test(form.llm.trim()))) problems.model = "A Hugging Face ID (org/name) or where the model is stored (s3://…).";
  if (kind === "llm" && (team?.plan.gpu ?? 0) === 0) problems.cpu = "An LLM needs GPUs, and the team's plan has none; an admin can give it a plan with GPUs.";
  else if (kind === "llm" && Number(form.gpu) === 0) problems.cpu = "Choose the GPUs for each replica.";
  else if (kind === "llm" && !TP_GPUS.includes(Number(form.gpu))) problems.cpu = "1, 2, 4 or 8 GPUs: vLLM splits the model's attention heads across them evenly.";
  if (kind === "llm") {
    if (!(vllm.gpuMemory >= 50 && vllm.gpuMemory <= 95)) problems.vllm = "GPU memory: 50 to 95%.";
    else if (!(vllm.maxSeqs >= 1 && vllm.maxSeqs <= 1024)) problems.vllm = "Requests at once: 1 to 1024.";
  }
  const health = isApp ? form.health.trim() : "";
  if (health && !URL_PATH.test(health)) problems.health = "A path such as /healthz: starts with /, no spaces or ?.";
  const metricsPath = isApp ? form.metricsPath.trim() : "";
  const metricsPort = isApp && form.metricsPort ? whole(form.metricsPort) : NaN;
  if (metricsPath && !URL_PATH.test(metricsPath)) problems.metrics = "A path such as /metrics: starts with /, no spaces or ?.";
  else if (metricsPath && !(metricsPort >= 1 && metricsPort <= 65535)) problems.metrics = "Give the port the metrics are on.";
  else if (isApp && !metricsPath && form.metricsPort) problems.metrics = "Give the path the metrics are on.";
  else if (metricsPath && metricsPort === port) problems.metrics = "A port of its own, not the app's port, so the metrics are never public.";
  const count = whole(form.count);
  const min = whole(form.min);
  const max = whole(form.max);
  const cpuTarget = whole(form.cpuTarget);
  const memoryTarget = whole(form.memoryTarget);
  const requestsTarget = whole(form.requestsTarget);
  const queueTarget = whole(form.queueTarget);
  // Requests count only where KEDA is (D89); an LLM scales on its queue alone.
  const onRequests = keda && form.onRequests;
  if (form.mode === "fixed" && !(count >= 1 && count <= MAX_REPLICAS)) problems.replicas = `Replicas: 1 to ${MAX_REPLICAS}.`;
  if (form.mode === "auto") {
    if (!(min >= 1 && min <= MAX_REPLICAS)) problems.replicas = `Minimum: 1 to ${MAX_REPLICAS}.`;
    else if (!(max >= 1 && max <= MAX_REPLICAS)) problems.replicas = `Maximum: up to ${MAX_REPLICAS}.`;
    else if (max <= min) problems.replicas = "The maximum must be above the minimum, or choose Fixed.";
    else if (kind === "llm") {
      if (!(queueTarget >= 1 && queueTarget <= 100)) problems.replicas = "Waiting requests target: 1 to 100 per replica.";
    } else if (!form.onCpu && !form.onMemory && !onRequests) problems.replicas = keda ? "Scale on CPU, memory, requests or a mix." : "Scale on CPU, memory or both.";
    else if (form.onCpu && !(cpuTarget >= 10 && cpuTarget <= 95)) problems.replicas = "CPU target: 10 to 95%.";
    else if (form.onMemory && !(memoryTarget >= 10 && memoryTarget <= 95)) problems.replicas = "Memory target: 10 to 95%.";
    else if (onRequests && !(requestsTarget >= 1 && requestsTarget <= 10000)) problems.replicas = "Requests target: 1 to 10000 a second per replica.";
  }
  if (isApp && parsed.problem) problems.env = parsed.problem;
  const badSecret = secretNames.find((k) => !ENV_NAME.test(k));
  if (badSecret) problems.secrets = `${badSecret} is not a variable name (letters, digits, _).`;
  else if (secretNames.some((k) => k in parsed.env)) problems.secrets = `${secretNames.find((k) => k in parsed.env)} is also a plain variable; keep it in one place.`;
  else if (new Set(secretNames).size !== secretNames.length) problems.secrets = "A name is listed twice.";
  if (form.description.length > 200) problems.description = "At most 200 characters.";

  // A problem shows once the form was sent, or once the field has something in it.
  const shown = (f: Field): string | undefined => {
    if (server?.field === f) return server.text;
    const p = problems[f];
    if (!p) return undefined;
    const typed = f === "name" ? form.name : f === "image" ? form.image : "x";
    return tried || (typed !== "" && f !== "team") ? p : undefined;
  };
  const order: Field[] = ["team", "name", "description", "image", "model", "vllm", "port", "rpm", "health", "metrics", "cpu", "replicas", "env", "secrets"];
  const advProblem = !!(shown("rpm") || shown("health") || shown("metrics") || shown("env") || shown("secrets"));
  const ruleProblem = !!problems.replicas && tried && /Scale on|target/.test(problems.replicas);
  const envCount = Object.keys(parsed.env).length + secretNames.length;
  const advText = [
    `${form.rpm || "–"} requests a minute`,
    form.health.trim() ? `health ${form.health.trim()}` : "no health path",
    ...(form.metricsPath.trim() ? ["metrics"] : []),
    envCount ? `${envCount} variable${envCount === 1 ? "" : "s"}` : "no variables",
  ].join(", ");

  // ---- what the form would roll out
  const [minR, maxR] =
    form.mode === "fixed" ? [count, count] : form.mode === "auto" ? [min, max] : [0, Math.max(1, s?.maxReplicas ?? 1)];
  const spec = (): AppSpec => ({
    image: img,
    port,
    cpu: form.cpu,
    memory: form.memory,
    gpu: Number(form.gpu),
    minReplicas: minR,
    maxReplicas: maxR,
    targetCpu: form.onCpu ? cpuTarget : null,
    ...(form.onMemory ? { targetMemory: memoryTarget } : {}),
    ...(onRequests ? { targetRequests: requestsTarget } : {}),
    scaleDownSeconds: Number(form.wait),
    requestsPerMinute: rpm,
    ...(health ? { healthPath: health } : {}),
    ...(metricsPath ? { metricsPath, metricsPort } : {}),
    env: parsed.env,
    secretEnv: secretNames,
    ...(s?.cpuLimit ? { cpuLimit: s.cpuLimit } : {}),
  });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    setServer(null);
    const first = order.find((f) => problems[f]);
    if (first) {
      refs.current[first]?.focus();
      return;
    }
    if (!isApp) {
      setPreviewSent(true);
      return;
    }
    setSending(true);
    try {
      const r = edit
        ? await sendApi("PUT", `/api/v1/apps/${encodeURIComponent(edit.name)}`, props.user.access_token, { spec: spec(), note: form.note.trim() || undefined })
        : await sendApi("POST", "/api/v1/apps", props.user.access_token, {
            team: team!.name,
            name: form.name.trim(),
            protocol: form.protocol,
            description: form.description.trim() || undefined,
            spec: spec(),
          });
      if (r.status === 200 || r.status === 201) {
        props.onDone(edit?.name ?? form.name.trim());
        return;
      }
      const text = errorText(r);
      const field = r.status === 409 && /exists/.test(text) ? "name" : fieldOf(text);
      setServer({ field, text });
      if (field) refs.current[field]?.focus();
    } finally {
      setSending(false);
    }
  };

  const help = (f: Field, normal: ReactNode) => {
    const p = shown(f);
    return p ? (
      <small id={`app-${f}-help`} className="error" data-testid={`app-${f}-error`}>
        {p}
      </small>
    ) : (
      <small id={`app-${f}-help`}>{normal}</small>
    );
  };
  const inv = (f: Field) => (shown(f) ? true : undefined);
  const name = form.name.trim() || edit?.name || "";

  // What it scales on, in words: an LLM on its queue, everything else on its targets.
  const rulesText =
    kind === "llm"
      ? `its queue (${Number.isFinite(queueTarget) ? queueTarget : "–"} waiting per replica)`
      : targetsText({ targetCpu: form.onCpu ? cpuTarget : null, targetMemory: form.onMemory ? memoryTarget : undefined, targetRequests: onRequests ? requestsTarget : undefined });

  // ---- the summary: what it will use and who has to act
  const most = form.mode === "stopped" ? 0 : Number.isFinite(maxR) ? maxR : 0;
  const useCpu = most * quantity(form.cpu);
  const useMemory = most * quantity(form.memory);
  const useGpu = most * Number(form.gpu);
  const overPlan = !!team && (useCpu > quantity(team.plan.cpu) || useMemory > quantity(team.plan.memory) || useGpu > team.plan.gpu);
  const replicasLine =
    form.mode === "stopped"
      ? "Stopped: none run"
      : form.mode === "fixed"
        ? Number.isFinite(count)
          ? `${count}, always`
          : "–"
        : Number.isFinite(min) && Number.isFinite(max)
          ? `${min} to ${max}, on ${rulesText}`
          : "–";

  return (
    <form className="app-form" onSubmit={submit} noValidate data-testid="app-form">
      <div className="app-form-main">
        {!edit && (
          <FormSection id="kind" title="What to deploy">
            <fieldset className="field span-all choices" data-testid="app-kind">
              <legend className="sr-only">What to deploy</legend>
              <div className="choice-list app-choices app-kinds">
                {(Object.keys(KINDS) as Kind[]).map((k) => (
                  <label key={k} className="choice app-choice app-kind">
                    <input type="radio" name="app-kind" value={k} checked={kind === k} onChange={() => {
                        setKind(k);
                        setPreviewSent(false);
                        // Each kind starts from a size that fits it: an LLM needs a GPU and room for its weights,
                        // a traditional model a little more than an app, and neither of those a GPU.
                        if (k === "llm") setForm((f) => ({ ...f, mode: f.mode === "auto" && !keda ? "fixed" : f.mode, cpu: "4", memory: "16Gi", gpu: (team?.plan.gpu ?? 0) > 0 ? "1" : "0" }));
                        else if (k === "model") setForm((f) => ({ ...f, cpu: "1", memory: "2Gi", gpu: "0" }));
                        else setForm((f) => ({ ...f, cpu: "250m", memory: "256Mi", gpu: "0" }));
                      }} data-testid={`app-kind-${k}`} />
                    <span className="app-kind-icon" aria-hidden="true">
                      {(() => {
                        const Icon = KINDS[k].icon;
                        return <Icon />;
                      })()}
                    </span>
                    <span className="min0">
                      <b>
                        {KINDS[k].label}
                        {!KINDS[k].live && <span className="app-soon">Preview</span>}
                      </b>
                      <small>{KINDS[k].hint}</small>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            {!isApp && (
              <div className="span-all">
                <PreviewNote>ML and Gen AI are not deployable yet (they come next, on KServe): the form shows what they will ask, and Deploy changes nothing.</PreviewNote>
              </div>
            )}
          </FormSection>
        )}
        {!edit && (
          <FormSection id="app" title="Name and team" text="The name becomes its address.">
            <label className="field">
              Team
              <select ref={reg("team")} data-testid="app-team" value={form.team} onChange={(e) => set("team", e.target.value)} aria-describedby="app-team-help">
                {props.teams.map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.displayName}
                  </option>
                ))}
              </select>
              {help("team", team ? `Runs in ${team.namespace}.` : "")}
            </label>
            <label className="field">
              Name
              <input
                ref={reg("name")}
                data-testid="app-name"
                value={form.name}
                onChange={(e) => set("name", e.target.value)}
                placeholder="churn-api"
                maxLength={30}
                autoComplete="off"
                spellCheck={false}
                autoFocus
                aria-invalid={inv("name")}
                aria-describedby="app-name-help"
              />
              {help("name", form.name.trim() && !problems.name ? <>Its address: <code>/gateway/{form.name.trim()}/</code></> : "Lowercase letters, digits and -.")}
            </label>
            <label className="field">
              What it is for (optional)
              <input
                ref={reg("description")}
                data-testid="app-description"
                value={form.description}
                maxLength={200}
                onChange={(e) => set("description", e.target.value)}
                placeholder="Churn score of a subscriber"
                aria-invalid={inv("description")}
              />
            </label>
            {isApp && <fieldset className="field span-all choices" data-testid="app-protocol">
              <legend>What it is</legend>
              <div className="choice-list app-choices">
                {(["http", "mcp", "a2a", "grpc"] as AppProtocol[]).map((k) => (
                  <label key={k} className={`choice app-choice${k === "grpc" ? " is-off" : ""}`}>
                    <input type="radio" name="app-protocol" value={k} checked={form.protocol === k} disabled={k === "grpc"} onChange={() => set("protocol", k)} data-testid={`app-protocol-${k}`} />
                    <span className="min0">
                      <b>{PROTOCOLS[k].label}</b>
                      <small>{PROTOCOLS[k].hint}</small>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>}
          </FormSection>
        )}

        {kind === "model" && (
          <FormSection id="model" title="Model" text="KServe serves the trained model with a ready runtime; nothing to build.">
            <fieldset className="field span-all choices" data-testid="app-runtime">
              <legend>Framework</legend>
              <div className="choice-list app-choices">
                {(Object.keys(FRAMEWORKS) as Framework[]).map((k) => (
                  <label key={k} className="choice app-choice">
                    <input type="radio" name="app-framework" value={k} checked={framework === k} onChange={() => chooseFramework(k)} data-testid={`app-framework-${k}`} />
                    <span className="min0">
                      <b>{FRAMEWORKS[k].label}</b>
                      <small>{FRAMEWORKS[k].files}</small>
                      <span className="app-chips">
                        <span>{FRAMEWORKS[k].gpu ? "CPU or GPU" : "CPU"}</span>
                        <span>{FRAMEWORKS[k].protocols.join(", ")}</span>
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="field span-2">
              Model files
              <input ref={reg("model")} data-testid="app-model-uri" value={form.modelUri} onChange={(e) => set("modelUri", e.target.value)} placeholder="s3://models/churn/v3/" spellCheck={false} autoComplete="off" aria-invalid={inv("model")} aria-describedby="app-model-help" />
              {help("model", <>The folder with {FRAMEWORKS[framework].files}, in the team's storage (s3:// or pvc://).</>)}
            </label>
            <details className="app-more app-vllm span-all" open={mlOpen || !!shown("rpm")} onToggle={(e) => setMlOpen(e.currentTarget.open)} data-testid="app-serving">
              <summary>
                Advanced: serving settings
                <span className="muted small" data-testid="app-serving-state">
                  {` · ${ML_PROTOCOLS[ml.protocol].label}${ml.batching ? `, batches of ${ml.batchSize}` : ""}, ${form.rpm || "–"} requests a minute`}
                </span>
              </summary>
              <div className="app-vllm-body">
                {!sameMl(ml, { ...ML_BASE, protocol: FRAMEWORKS[framework].protocols[0] }) && (
                  <div className="app-vllm-bar">
                    <button type="button" className="btn btn-quiet btn-sm" onClick={() => setMl({ ...ML_BASE, protocol: FRAMEWORKS[framework].protocols[0] })} data-testid="app-serving-reset">
                      Back to the recommended values
                    </button>
                  </div>
                )}
                <section className="app-vllm-group" aria-labelledby="app-ml-protocol">
                  <h5 id="app-ml-protocol">
                    API
                    <span className="muted small">How callers send data; {FRAMEWORKS[framework].label} offers {FRAMEWORKS[framework].protocols.length > 1 ? "both" : "only v2"}.</span>
                  </h5>
                  <div className="choice-list app-choices app-engines" role="radiogroup" aria-labelledby="app-ml-protocol">
                    {(["v2", "v1"] as MlProtocol[]).map((p) => {
                      const ok = FRAMEWORKS[framework].protocols.includes(p);
                      return (
                        <label key={p} className={`choice app-choice${ok ? "" : " is-off"}`}>
                          <input type="radio" name="app-ml-protocol" value={p} checked={ml.protocol === p} disabled={!ok} onChange={() => setM("protocol", p)} data-testid={`app-ml-protocol-${p}`} />
                          <span className="min0">
                            <b>
                              {ML_PROTOCOLS[p].label}
                              {p === FRAMEWORKS[framework].protocols[0] && ok && <span className="app-soon">Recommended</span>}
                            </b>
                            <small>{ok ? ML_PROTOCOLS[p].hint : `Not offered for ${FRAMEWORKS[framework].label}`}</small>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </section>
                <section className="app-vllm-group" aria-labelledby="app-ml-batching">
                  <h5 id="app-ml-batching">
                    Batching
                    <span className="muted small">Requests that arrive together go to the model as one batch: more per second, a little later each.</span>
                  </h5>
                  <div className="app-targets">
                    <label className="app-target">
                      <input type="checkbox" checked={ml.batching} onChange={(e) => setM("batching", e.target.checked)} data-testid="app-batching" />
                      <span>Batch up to</span>
                      <select className="select" aria-label="Largest batch" data-testid="app-batch-size" value={ml.batchSize} disabled={!ml.batching} onChange={(e) => setM("batchSize", Number(e.target.value))}>
                        {BATCH_SIZES.map((b) => (
                          <option key={b} value={b}>
                            {b} requests
                          </option>
                        ))}
                      </select>
                      <span>waiting at most</span>
                      <select className="select" aria-label="Longest wait" data-testid="app-batch-wait" value={ml.batchWait} disabled={!ml.batching} onChange={(e) => setM("batchWait", Number(e.target.value))}>
                        {BATCH_WAITS.map((b) => (
                          <option key={b} value={b}>
                            {b} ms
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                </section>
                <section className="app-vllm-group" aria-labelledby="app-ml-access">
                  <h5 id="app-ml-access">
                    Access
                    <span className="muted small">Callers come through the gateway with an access token.</span>
                  </h5>
                  <div className="form-grid">
                    <label className="field">
                      Requests a minute
                      <input ref={reg("rpm")} data-testid="app-rpm" inputMode="numeric" value={form.rpm} onChange={(e) => set("rpm", e.target.value.replace(/\D/g, ""))} aria-invalid={inv("rpm")} aria-describedby="app-rpm-help" />
                      {help("rpm", "All callers together; above it the gateway answers 429.")}
                    </label>
                  </div>
                </section>
                <section className="app-vllm-group" aria-labelledby="app-ml-yaml">
                  <h5 id="app-ml-yaml">
                    What KServe gets
                    <span className="muted small">It picks the runtime from the format and the API; the version comes with the platform.</span>
                  </h5>
                  <pre className="app-args app-yaml" data-testid="app-serving-yaml">
                    {kservePredictor(framework, ml, form.modelUri.trim()).join("\n")}
                  </pre>
                </section>
              </div>
            </details>
          </FormSection>
        )}

        {kind === "llm" && (
          <FormSection id="model" title="Model" text="Served with an OpenAI-compatible API and offered to callers through LiteLLM.">
            <fieldset className="field span-all choices" data-testid="app-engine">
              <legend>Engine</legend>
              <div className="choice-list app-choices app-engines">
                {(Object.keys(ENGINES) as Engine[]).map((k) => (
                  <label key={k} className={`choice app-choice${ENGINES[k].live ? "" : " is-off"}`}>
                    <input type="radio" name="app-engine" value={k} checked={k === "vllm"} disabled={!ENGINES[k].live} onChange={() => undefined} data-testid={`app-engine-${k}`} />
                    <span className="min0">
                      <b>
                        {ENGINES[k].label}
                        {!ENGINES[k].live && <span className="app-soon">Next cluster</span>}
                      </b>
                      <small>{ENGINES[k].hint}</small>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="field span-2">
              Model
              <input ref={reg("model")} data-testid="app-llm" value={form.llm} onChange={(e) => set("llm", e.target.value)} placeholder="meta-llama/Llama-3.1-8B-Instruct" spellCheck={false} autoComplete="off" aria-invalid={inv("model")} aria-describedby="app-model-help" />
              {help("model", "A Hugging Face ID, or where the model is stored (s3://…). Models that need their own code are not run.")}
            </label>
            <fieldset className="field span-all choices" data-testid="app-preset">
              <legend>Profile</legend>
              <div className="choice-list app-choices app-presets">
                {(Object.keys(PRESETS) as Preset[]).map((p) => (
                  <label key={p} className="choice app-choice">
                    <input type="radio" name="app-preset" value={p} checked={preset === p} onChange={() => choosePreset(p)} data-testid={`app-preset-${p}`} />
                    <span className="min0">
                      <b>{PRESETS[p].label}</b>
                      <small>{PRESETS[p].hint}</small>
                      <span className="app-chips">
                        {presetFacts(PRESETS[p].settings).map((f) => (
                          <span key={f}>{f}</span>
                        ))}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <details className="app-more app-vllm span-all" open={vllmOpen || !!shown("vllm")} onToggle={(e) => setVllmOpen(e.currentTarget.open)} data-testid="app-vllm">
              <summary>
                Advanced: vLLM settings
                <span className="muted small" data-testid="app-vllm-state">
                  {custom ? ` · changed from ${PRESETS[preset].label}` : ` · as in ${PRESETS[preset].label}`}
                </span>
              </summary>
              <div className="app-vllm-body">
                {custom && (
                  <div className="app-vllm-bar">
                    <button type="button" className="btn btn-quiet btn-sm" onClick={() => choosePreset(preset)} data-testid="app-vllm-reset">
                      Back to the {PRESETS[preset].label} values
                    </button>
                  </div>
                )}
                <section className="app-vllm-group" aria-labelledby="app-vllm-capacity">
                  <h5 id="app-vllm-capacity">
                    Capacity
                    <span className="muted small">{Number(form.gpu) > 1 ? `Across the ${form.gpu} GPUs of a replica (tensor parallel)` : "On the GPU of a replica"}; GPUs are set under Size and scaling.</span>
                  </h5>
                  <div className="form-grid app-grid-4">
                    <label className="field">
                      Context length
                      <select data-testid="app-context" value={vllm.maxModelLen} onChange={(e) => setV("maxModelLen", Number(e.target.value))}>
                        {MODEL_LENS.map((c) => (
                          <option key={c} value={c}>
                            {tokensText(c)} tokens
                          </option>
                        ))}
                      </select>
                      <small>Prompt and answer together.</small>
                    </label>
                    <label className="field">
                      Requests at once
                      <input ref={reg("vllm")} data-testid="app-max-seqs" inputMode="numeric" value={Number.isFinite(vllm.maxSeqs) ? String(vllm.maxSeqs) : ""} onChange={(e) => setV("maxSeqs", whole(e.target.value.replace(/\D/g, "")))} aria-invalid={inv("vllm")} aria-describedby="app-vllm-help" />
                      {help("vllm", "More callers, or faster answers.")}
                    </label>
                    <label className="field">
                      GPU memory
                      <span className="app-unit">
                        <input aria-label="GPU memory, percent" data-testid="app-gpu-memory" inputMode="numeric" value={Number.isFinite(vllm.gpuMemory) ? String(vllm.gpuMemory) : ""} onChange={(e) => setV("gpuMemory", whole(e.target.value.replace(/\D/g, "")))} aria-invalid={inv("vllm")} />
                        <span aria-hidden="true">%</span>
                      </span>
                      <small>Weights and cache; 90 is safe.</small>
                    </label>
                    <label className="field">
                      Tokens a step
                      <select data-testid="app-batch-tokens" value={vllm.batchTokens} onChange={(e) => setV("batchTokens", Number(e.target.value))}>
                        {BATCH_TOKENS.map((c) => (
                          <option key={c} value={c}>
                            {tokensText(c)}
                          </option>
                        ))}
                      </select>
                      <small>Higher reads long prompts sooner.</small>
                    </label>
                  </div>
                </section>
                <section className="app-vllm-group" aria-labelledby="app-vllm-precision">
                  <h5 id="app-vllm-precision">Precision</h5>
                  <div className="form-grid">
                    <label className="field">
                      Weights
                      <select data-testid="app-dtype" value={vllm.dtype} onChange={(e) => setV("dtype", e.target.value as VllmSettings["dtype"])}>
                        <option value="auto">As the model is</option>
                        <option value="bfloat16">bfloat16</option>
                        <option value="float16">float16</option>
                      </select>
                      <small>float16 for GPUs before Ampere.</small>
                    </label>
                    <label className="field">
                      Quantization
                      <select data-testid="app-quantization" value={vllm.quantization} onChange={(e) => setV("quantization", e.target.value as VllmSettings["quantization"])}>
                        <option value="none">None</option>
                        <option value="awq">AWQ</option>
                        <option value="gptq">GPTQ</option>
                        <option value="fp8">FP8</option>
                      </select>
                      <small>{vllm.quantization === "awq" || vllm.quantization === "gptq" ? `Needs a model quantized with ${vllm.quantization.toUpperCase()}.` : vllm.quantization === "fp8" ? "Half the memory; Ada or Hopper GPUs." : "Smaller weights fit more."}</small>
                    </label>
                    <label className="field">
                      Cache
                      <select data-testid="app-kv-cache" value={vllm.kvCache} onChange={(e) => setV("kvCache", e.target.value as VllmSettings["kvCache"])}>
                        <option value="auto">As the model</option>
                        <option value="fp8">FP8</option>
                      </select>
                      <small>FP8 holds twice the context.</small>
                    </label>
                  </div>
                </section>
                <section className="app-vllm-group" aria-labelledby="app-vllm-features">
                  <h5 id="app-vllm-features">Features</h5>
                  <div className="app-targets">
                    <label className="app-target">
                      <input type="checkbox" checked={vllm.prefixCaching} onChange={(e) => setV("prefixCaching", e.target.checked)} data-testid="app-prefix-caching" />
                      <span className="app-target-text">Prefix caching: reuse shared prompt beginnings</span>
                    </label>
                    <label className="app-target">
                      <input type="checkbox" checked={vllm.tools} onChange={(e) => setV("tools", e.target.checked)} data-testid="app-tools" />
                      <span>Tool calling, in</span>
                      <select className="select" aria-label="Tool call format" data-testid="app-tool-parser" value={vllm.toolParser} disabled={!vllm.tools} onChange={(e) => setV("toolParser", e.target.value as VllmSettings["toolParser"])}>
                        {(Object.keys(TOOL_PARSERS) as VllmSettings["toolParser"][]).map((t) => (
                          <option key={t} value={t}>
                            {TOOL_PARSERS[t]}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                </section>
                <section className="app-vllm-group" aria-labelledby="app-vllm-args-title">
                  <h5 id="app-vllm-args-title">
                    What vLLM gets
                    <span className="muted small">Only these settings: no free-form arguments, so nothing runs code from the model's repository.</span>
                  </h5>
                  <code className="app-args" data-testid="app-vllm-args">
                    {vllmArgs(vllm, Number(form.gpu)).map((a, i) => (
                      <span key={a}>
                        {i > 0 && " "}
                        {a}
                      </span>
                    ))}
                  </code>
                </section>
              </div>
            </details>
          </FormSection>
        )}

        {isApp && <FormSection id="image" title="Container" text="The image your CI built and pushed to the team's registry project, and the port it listens on.">
          <label className="field span-2">
            Image
            <input
              ref={reg("image")}
              data-testid="app-image"
              value={form.image}
              onChange={(e) => set("image", e.target.value)}
              placeholder={team ? `${team.registries[0]}${name || "my-app"}:v1` : ""}
              autoComplete="off"
              spellCheck={false}
              autoFocus={!!edit}
              aria-invalid={inv("image")}
              aria-describedby="app-image-help"
            />
            {help(
              "image",
              team ? (
                <>
                  From <code>{team.registries.join(" or ")}</code>, with a version tag (v3) or a digest; not latest. It runs as any non-root user with a read-only file system; <code>/tmp</code> is writable.
                </>
              ) : (
                ""
              ),
            )}
          </label>
          <label className="field">
            Port
            <input ref={reg("port")} data-testid="app-port" inputMode="numeric" value={form.port} onChange={(e) => set("port", e.target.value.replace(/\D/g, ""))} aria-invalid={inv("port")} aria-describedby="app-port-help" />
            {help("port", "The port the container listens on.")}
          </label>
        </FormSection>}


        <FormSection id="size" title="Size and scaling" text={team ? `Each replica fits the team's plan: ${cpuText(quantity(team.plan.cpu))}, ${bytesText(quantity(team.plan.memory))}${team.plan.gpu ? `, ${team.plan.gpu} GPU` : ""} in all.` : undefined}>
          <div className="field span-all app-size">
            <span id="app-size-label">Each replica</span>
            <div className="app-size-row" role="group" aria-labelledby="app-size-label">
              <select ref={reg("cpu")} aria-label="CPU" data-testid="app-cpu" value={form.cpu} onChange={(e) => set("cpu", e.target.value)} aria-invalid={inv("cpu")}>
                {cpus.map((c) => (
                  <option key={c} value={c}>
                    {cpuText(quantity(c))}
                  </option>
                ))}
              </select>
              <select aria-label="Memory" data-testid="app-memory" value={form.memory} onChange={(e) => set("memory", e.target.value)}>
                {mems.map((m) => (
                  <option key={m} value={m}>
                    {bytesText(quantity(m))}
                  </option>
                ))}
              </select>
              <select aria-label="GPU" data-testid="app-gpu" value={form.gpu} onChange={(e) => set("gpu", e.target.value)} disabled={(team?.plan.gpu ?? 0) === 0}>
                {(kind === "llm" ? [0, ...TP_GPUS.filter((g) => g <= (team?.plan.gpu ?? 0))] : Array.from({ length: (team?.plan.gpu ?? 0) + 1 }, (_, i) => i)).map((i) => (
                  <option key={i} value={i}>
                    {i === 0 ? "No GPU" : `${i} GPU`}
                  </option>
                ))}
              </select>
            </div>
            {help("cpu", (team?.plan.gpu ?? 0) === 0 ? "CPU and memory; the team's plan has no GPU." : "CPU, memory and GPUs.")}
          </div>
          <div className="field span-all">
            <span id="app-mode-label">Replicas</span>
            <Segmented<Mode>
              label="How many replicas run"
              value={form.mode}
              onChange={(m) => set("mode", m)}
              options={[
                { value: "fixed", label: "Fixed", testId: "app-mode-fixed" },
                ...(kind === "llm" && !keda ? [] : [{ value: "auto" as Mode, label: "Automatic", testId: "app-mode-auto" }]),
                { value: "stopped", label: "Stopped", testId: "app-mode-stopped" },
              ]}
            />
            {kind === "llm" && !keda && <small data-testid="app-llm-scaling-note">An LLM scales on its queue of waiting requests; that needs KEDA, which an admin installs.</small>}
          </div>
          {form.mode === "fixed" && (
            <label className="field">
              How many
              <input ref={reg("replicas")} data-testid="app-count" inputMode="numeric" value={form.count} onChange={(e) => set("count", e.target.value.replace(/\D/g, ""))} aria-invalid={inv("replicas")} aria-describedby="app-replicas-help" />
              {help("replicas", "Always this many; two or more keep it up while one restarts.")}
            </label>
          )}
          {form.mode === "auto" && (
            <>
              <div className="field">
                <span id="app-range-label">From – to</span>
                <div className="app-size-row" role="group" aria-labelledby="app-range-label">
                  <input ref={reg("replicas")} aria-label="Minimum" data-testid="app-min" inputMode="numeric" value={form.min} onChange={(e) => set("min", e.target.value.replace(/\D/g, ""))} aria-invalid={inv("replicas")} />
                  <span className="muted small">to</span>
                  <input aria-label="Maximum" data-testid="app-max" inputMode="numeric" value={form.max} onChange={(e) => set("max", e.target.value.replace(/\D/g, ""))} aria-invalid={inv("replicas")} />
                </div>
                {help("replicas", kind === "llm" ? "Replicas are added when requests wait in vLLM's queue." : "Replicas are added when use passes a target.")}
              </div>
              <details className="app-more app-rules span-all" open={rulesOpen || ruleProblem} onToggle={(e) => setRulesOpen(e.currentTarget.open)} data-testid="app-scale-rules">
                <summary>
                  Scaling rules
                  <span className="muted small">{` · on ${rulesText}, down after ${waitText(Number(form.wait))}`}</span>
                </summary>
                <div className="form-grid">
              {kind === "llm" ? (
              <fieldset className="field span-2 app-targets" data-testid="app-targets">
                <legend>Scale on</legend>
                <label className="app-target">
                  <span>More than</span>
                  <input aria-label="Waiting requests per replica" data-testid="app-target-queue" inputMode="numeric" value={form.queueTarget} onChange={(e) => set("queueTarget", e.target.value.replace(/\D/g, ""))} />
                  <span>requests waiting per replica</span>
                </label>
                <small>vLLM's queue (num_requests_waiting): GPU use says little, since vLLM holds its GPU memory from the start.</small>
              </fieldset>
              ) : (
              <fieldset className="field span-2 app-targets" data-testid="app-targets">
                <legend>Scale on</legend>
                <label className="app-target">
                  <input type="checkbox" checked={form.onCpu} onChange={(e) => set("onCpu", e.target.checked)} data-testid="app-scale-cpu" />
                  <span>CPU above</span>
                  <input aria-label="CPU target, percent" data-testid="app-target-cpu" inputMode="numeric" value={form.cpuTarget} disabled={!form.onCpu} onChange={(e) => set("cpuTarget", e.target.value.replace(/\D/g, ""))} />
                  <span>% of its request</span>
                </label>
                <label className="app-target">
                  <input type="checkbox" checked={form.onMemory} onChange={(e) => set("onMemory", e.target.checked)} data-testid="app-scale-memory" />
                  <span>Memory above</span>
                  <input aria-label="Memory target, percent" data-testid="app-target-memory" inputMode="numeric" value={form.memoryTarget} disabled={!form.onMemory} onChange={(e) => set("memoryTarget", e.target.value.replace(/\D/g, ""))} />
                  <span>%</span>
                </label>
                <label className="app-target">
                  <input type="checkbox" checked={onRequests} disabled={!keda} onChange={(e) => set("onRequests", e.target.checked)} data-testid="app-scale-requests" />
                  <span>Requests above</span>
                  <input aria-label="Requests a second per replica" data-testid="app-target-requests" inputMode="numeric" value={form.requestsTarget} disabled={!onRequests} onChange={(e) => set("requestsTarget", e.target.value.replace(/\D/g, ""))} />
                  <span>a second per replica</span>
                </label>
                {keda ? (
                  onRequests && <small>Counted by the gateway; checked every 15 s.</small>
                ) : (
                  <small className="muted" data-testid="app-requests-note">Requests need KEDA on the cluster; an admin installs it.</small>
                )}
                {form.onMemory && !form.onCpu && !onRequests && <small className="warn-text">Most apps do not give memory back, so on memory alone it may never scale down.</small>}
                {onRequests && !form.onCpu && !form.onMemory && (
                  <small className="warn-text" data-testid="app-requests-alone">
                    On requests alone it stops scaling when the platform's metrics are down; keep CPU on beside it.
                  </small>
                )}
              </fieldset>
              )}
              <label className="field">
                Scale down after
                <select data-testid="app-wait" value={form.wait} onChange={(e) => set("wait", e.target.value)}>
                  {(WAITS.includes(Number(form.wait)) ? WAITS : [...WAITS, Number(form.wait)]).map((w) => (
                    <option key={w} value={w}>
                      {waitText(w)}
                    </option>
                  ))}
                </select>
                <small>Low use for this long before a replica goes; up is at once.</small>
              </label>
                </div>
              </details>
            </>
          )}
          {form.mode === "stopped" && (
            <p className="span-all muted small" data-testid="app-stopped-note">
              No replica runs and nothing answers; the settings stay. Choose Fixed or Automatic, or Start on the app's page, to run it again.
            </p>
          )}
        </FormSection>

        {isApp && (
          <details className="app-more app-vllm" open={advOpen || advProblem} onToggle={(e) => setAdvOpen(e.currentTarget.open)} data-testid="app-advanced">
            <summary>
              Advanced: access, health and environment
              <span className="muted small" data-testid="app-advanced-state">
                {` · ${advText}`}
              </span>
            </summary>
            <div className="app-vllm-body">
              <section className="app-vllm-group" aria-labelledby="app-adv-access">
                <h5 id="app-adv-access">
                  Access
                  <span className="muted small">Callers come through the gateway with an access token.</span>
                </h5>
                <div className="form-grid">
                    <label className="field">
                      Requests a minute
                      <input ref={reg("rpm")} data-testid="app-rpm" inputMode="numeric" value={form.rpm} onChange={(e) => set("rpm", e.target.value.replace(/\D/g, ""))} aria-invalid={inv("rpm")} aria-describedby="app-rpm-help" />
                      {help("rpm", "All callers together; above it the gateway answers 429.")}
                    </label>
                </div>
              </section>
              <section className="app-vllm-group" aria-labelledby="app-adv-health">
                <h5 id="app-adv-health">
                  Health and metrics
                  <span className="muted small">How Kubernetes knows it is ready, and where Prometheus reads it.</span>
                </h5>
                <div className="form-grid">
                    <label className="field">
                      Health path (optional)
                      <input
                        ref={reg("health")}
                        data-testid="app-health"
                        value={form.health}
                        onChange={(e) => set("health", e.target.value)}
                        placeholder="/healthz"
                        spellCheck={false}
                        autoComplete="off"
                        aria-invalid={inv("health")}
                        aria-describedby="app-health-help"
                      />
                      {help("health", "Answers 200 when ready. Without it, ready means the port accepts connections.")}
                    </label>
                    <div className="field span-2">
                      <span id="app-metrics-label">Metrics (optional)</span>
                      <div className="app-size-row" role="group" aria-labelledby="app-metrics-label">
                        <input
                          ref={reg("metrics")}
                          aria-label="Metrics path"
                          data-testid="app-metrics-path"
                          value={form.metricsPath}
                          onChange={(e) => set("metricsPath", e.target.value)}
                          placeholder="/metrics"
                          spellCheck={false}
                          autoComplete="off"
                          aria-invalid={inv("metrics")}
                        />
                        <span className="muted small">on port</span>
                        <input
                          aria-label="Metrics port"
                          data-testid="app-metrics-port"
                          inputMode="numeric"
                          value={form.metricsPort}
                          onChange={(e) => set("metricsPort", e.target.value.replace(/\D/g, ""))}
                          placeholder="9090"
                          aria-invalid={inv("metrics")}
                        />
                      </div>
                      {help("metrics", "Prometheus reads them. On a port of their own, so they are never public.")}
                    </div>
                </div>
              </section>
              <section className="app-vllm-group" aria-labelledby="app-adv-env">
                <h5 id="app-adv-env">
                  Environment
                  <span className="muted small">Settings the app reads at start; passwords and keys only as secret values.</span>
                </h5>
                <div className="form-grid">
                  <label className="field span-2">
                    Variables
                    <textarea
                      ref={reg("env")}
                      data-testid="app-env"
                      rows={4}
                      value={form.env}
                      onChange={(e) => set("env", e.target.value)}
                      placeholder={"LOG_LEVEL=info\nMODEL_URL=http://..."}
                      spellCheck={false}
                      aria-invalid={inv("env")}
                      aria-describedby="app-env-help"
                    />
                    {help("env", "One NAME=value per line. Not for passwords: those are secret values.")}
                  </label>
                  <label className="field">
                    Secret values
                    <input
                      ref={reg("secrets")}
                      data-testid="app-secrets"
                      value={form.secrets}
                      onChange={(e) => set("secrets", e.target.value)}
                      placeholder="DB_PASSWORD API_KEY"
                      spellCheck={false}
                      autoComplete="off"
                      aria-invalid={inv("secrets")}
                      aria-describedby="app-secrets-help"
                    />
                    {help("secrets", edit ? "Their names; set the values under Secret values." : "Their names; you set the values once the app is made.")}
                  </label>
                </div>
              </section>
            </div>
          </details>
        )}

        {edit && (
          <label className="field">
            What changed (optional)
            <input data-testid="app-note" value={form.note} maxLength={200} onChange={(e) => set("note", e.target.value)} placeholder="New model, more memory" />
          </label>
        )}
        <div className="form-actions">
          <button className="btn btn-primary" type="submit" disabled={sending} data-testid="app-submit">
            {sending ? (edit ? "Saving…" : "Deploying…") : edit ? "Save and roll out" : KINDS[kind].deploy}
          </button>
          <button className="btn btn-quiet" type="button" onClick={props.onCancel}>
            Cancel
          </button>
          {previewSent && (
            <span className="muted small" role="status" data-testid="app-preview-sent">
              Preview: nothing was deployed. ML and Gen AI come next.
            </span>
          )}
          {server && !server.field && (
            <span className="error" role="alert" data-testid="app-form-error">
              {server.text}
            </span>
          )}
        </div>
      </div>

      <aside className="app-form-sum" aria-label="Summary" data-testid="app-summary">
        <div className="app-sum-head">
          <span className="app-kind-icon" aria-hidden="true">
            {(() => {
              const Icon = edit ? BoxIcon : KINDS[kind].icon;
              return <Icon />;
            })()}
          </span>
          <span className="min0">
            <h4>{name && !problems.name ? name : edit ? edit.name : `New ${isApp ? "app" : kind === "model" ? "model" : "LLM"}`}</h4>
            <small className="muted">{edit ? "Summary of the change" : kind === "llm" ? `Gen AI · vLLM · ${PRESETS[preset].label}${custom ? ", changed" : ""}` : kind === "model" ? `ML · ${FRAMEWORKS[framework].label}` : KINDS[kind].label}</small>
          </span>
        </div>
        <dl>
          <div>
            <dt>Address</dt>
            <dd>
              {!(name && !problems.name) ? (
                <span className="muted">Once it has a name</span>
              ) : kind === "llm" ? (
                <>
                  Model <code>{name}</code> in LiteLLM
                </>
              ) : kind === "model" ? (
                <>
                  <code>/gateway/{name}/</code>
                  <small className="muted" data-testid="app-summary-call">
                    POST <code>{mlPath(ml.protocol, name)}</code>
                  </small>
                </>
              ) : (
                <code>/gateway/{name}/</code>
              )}
            </dd>
          </div>
          <div>
            <dt>Replicas</dt>
            <dd>{replicasLine}</dd>
          </div>
          {kind === "model" && (
            <div>
              <dt>Serves</dt>
              <dd data-testid="app-summary-serves">
                {FRAMEWORKS[framework].label} with the {ml.protocol} API
                {ml.batching ? `, in batches of up to ${ml.batchSize} (${ml.batchWait} ms)` : ""}
              </dd>
            </div>
          )}
          {kind === "llm" && (
            <div>
              <dt>Serves</dt>
              <dd data-testid="app-summary-serves">
                {Number.isFinite(vllm.maxModelLen) ? `${tokensText(vllm.maxModelLen)} tokens` : "–"}, {Number.isFinite(vllm.maxSeqs) ? `up to ${vllm.maxSeqs} at once` : "–"}
                {vllm.tools && ", tool calling"}
              </dd>
            </div>
          )}
          <div>
            <dt>At most</dt>
            <dd>
              {most > 0 ? (
                <>
                  {cpuText(useCpu)}, {bytesText(useMemory)}
                  {useGpu > 0 && `, ${useGpu} GPU`}
                </>
              ) : (
                "Nothing"
              )}
              {team && (
                <small className={overPlan ? "warn-text" : "muted"} data-testid="app-summary-plan">
                  {overPlan ? `More than the plan's ${cpuText(quantity(team.plan.cpu))}, ${bytesText(quantity(team.plan.memory))}: replicas beyond it do not start.` : `Of the plan's ${cpuText(quantity(team.plan.cpu))}, ${bytesText(quantity(team.plan.memory))}, shared with the team's other apps.`}
                </small>
              )}
            </dd>
          </div>
          <div>
            <dt>Callers</dt>
            <dd>{kind === "llm" ? "With a LiteLLM key; its budget and limits are set there" : `${Number.isFinite(rpm) ? `${rpm} requests a minute` : "–"}, with an access token`}</dd>
          </div>
          {isApp && (
            <div>
              <dt>Connects to</dt>
              <dd>LiteLLM and Keycloak; nothing else</dd>
            </div>
          )}
          <div>
            <dt>Needs an admin</dt>
            <dd data-testid="app-summary-admin">{edit ? (edit.gateway.status === "approved" ? "Nothing: the change rolls out at once." : "Its first publication still waits for an admin.") : kind === "llm" ? "Offering it in LiteLLM: an admin approves." : "Its first publication: callers reach it once an admin approves."}</dd>
          </div>
        </dl>
        <p className="muted small">{edit ? "A rollout replaces the replicas one by one; it waits until each new one is ready." : "It runs at once in the team's namespace; every change is a version you can roll back to."}</p>
      </aside>
    </form>
  );
}
