// Workspaces (D57): a person's own workspace and their teams', with Jupyter and VS Code notebooks on
// Kubeflow. Files live in volumes per person and per team that stay when a notebook is deleted; limits
// come from the plans and exceptions an admin sets in Console → Workspaces.
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import type { User } from "oidc-client-ts";
import {
  bytesText,
  callApi,
  cpuText,
  errorText,
  quantity,
  sendApi,
  type WsImage,
  type WsLimits,
  type WsMember,
  type WsNotebook,
  type WsQuota,
  type Workspace,
} from "./api";
import { AlertIcon, ExternalIcon, NotebookIcon, PlusIcon, RefreshIcon, UsersIcon } from "./icons";
import { ToolLogo } from "./logos";
import { Card, EmptyState, FormPanel, ListBar, ListFoot, Meter, NoMatches, PageHead, Picker, Skeleton, SortTh, StateDot, StatePill, Tag, by, useList, type ListFilter, type Tone } from "./ui";

export const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }) : "—";

const NB_STATUS: Record<WsNotebook["status"], [Tone, string]> = {
  running: ["ok", "Running"],
  starting: ["busy", "Starting"],
  stopping: ["busy", "Stopping"],
  stopped: ["idle", "Stopped"],
  error: ["bad", "Error"],
};

/** A notebook's state; what Kubernetes says about it is one cut line under it, in full on hover. */
export function NotebookStatus({ nb }: { nb: WsNotebook }) {
  const [tone, label] = NB_STATUS[nb.status] ?? ["idle", nb.status];
  return (
    <div className="nb-status">
      <StateDot tone={tone}>{label}</StateDot>
      {nb.message && nb.status !== "running" && (
        <small className="clip" title={nb.message}>
          {nb.message}
        </small>
      )}
    </div>
  );
}

/** Notebooks in the order of who needs a look: failed, on their way, running, stopped. */
const NB_RANK: Record<WsNotebook["status"], number> = { error: 0, starting: 1, stopping: 1, running: 2, stopped: 3 };
export const notebookRank = (nb: WsNotebook) => NB_RANK[nb.status] ?? 4;

/** The filters of a list of notebooks, by state (the widest first). */
export const NOTEBOOK_FILTERS: ListFilter<WsNotebook, "all" | "running" | "stopped" | "error">[] = [
  { value: "all", label: "All", test: () => true },
  { value: "running", label: "Running", test: (nb) => nb.status === "running" || nb.status === "starting" },
  { value: "stopped", label: "Stopped", test: (nb) => nb.status === "stopped" || nb.status === "stopping" },
  { value: "error", label: "Error", test: (nb) => nb.status === "error", warn: true, hideEmpty: true },
];

/** A person as a list shows them: the name before the @ of an e-mail address (the address is the title). */
export const personName = (owner: string | null | undefined) => (owner ? owner.replace(/@.*$/, "") : "—");

/** A notebook's size as one number, to sort by: GPUs first, then CPU, then memory. */
export const notebookWeight = (nb: WsNotebook) => nb.gpu * 1e6 + quantity(nb.cpu) * 1e3 + quantity(nb.memory) / 2 ** 30;

export function notebookSize(nb: WsNotebook): string {
  const parts = [cpuText(quantity(nb.cpu)), bytesText(quantity(nb.memory))];
  if (nb.gpu > 0) parts.push(`${nb.gpu} GPU`);
  return parts.join(", ");
}

export const toolName = (kind: string) => (kind === "vscode" ? "VS Code" : "JupyterLab");
export const ToolIcon = ({ kind }: { kind: string }) => <ToolLogo kind={kind} />;

const ROLE_TEXT: Record<string, string> = { owner: "Owner", lead: "Lead", member: "Member", viewer: "Viewer", admin: "Admin" };
const STATE_TEXT: Record<Workspace["state"], [Tone, string]> = {
  creating: ["busy", "Being made"],
  ready: ["ok", "Ready"],
  failed: ["bad", "Needs attention"],
  archived: ["idle", "Archived"],
  deleting: ["bad", "Being deleted"],
  deleted: ["idle", "Deleted"],
};

export function WorkspaceState({ ws }: { ws: Workspace }) {
  const [tone, label] = STATE_TEXT[ws.state] ?? ["idle", ws.state];
  return <StatePill tone={tone}>{label}</StatePill>;
}

interface QuotaRow {
  key: string;
  label: string;
  used: string;
  hard: string;
  pct: number;
}

/** The rows of a workspace's Kubernetes quota that are set: what is in use of what it may use. */
function quotaRows(quota: WsQuota | null | undefined): QuotaRow[] {
  if (!quota?.hard) return [];
  const rows: [string, string, (n: number) => string][] = [
    ["CPU", "requests.cpu", cpuText],
    ["Memory", "requests.memory", bytesText],
    ["GPU", "requests.nvidia.com/gpu", (n) => `${n}`],
    ["Storage", "requests.storage", bytesText],
    ["Notebooks", "count/notebooks.kubeflow.org", (n) => `${n}`],
  ];
  return rows
    .filter(([, key]) => quota.hard?.[key] !== undefined && !(key.includes("gpu") && quantity(quota.hard?.[key]) === 0))
    .map(([label, key, fmt]) => {
      const hard = quantity(quota.hard?.[key]);
      const used = quantity(quota.used?.[key] ?? "0");
      return { key, label, used: fmt(used), hard: fmt(hard), pct: hard > 0 ? Math.round((used / hard) * 100) : 0 };
    });
}

/** The workspace's Kubernetes quota: what is in use of what it may use. */
export function QuotaUsage({ quota }: { quota: WsQuota | null | undefined }) {
  if (!quota?.hard) return <p className="muted small">The quota is not set yet.</p>;
  return (
    <ul className="usage">
      {quotaRows(quota).map((r) => (
        <li key={r.key}>
          <span className="min0">
            {r.label} <small className="muted">{r.used} of {r.hard}</small>
          </span>
          <Meter value={r.pct} warn={r.pct >= 90} />
          <span className="num">{r.pct}%</span>
        </li>
      ))}
    </ul>
  );
}

/** The same quota as one row of small gauges, for the summary at the top of a workspace. */
function UsageStrip({ quota, label }: { quota: WsQuota | null | undefined; label: string }) {
  const rows = quotaRows(quota);
  if (rows.length === 0) return <p className="ws-use-none muted small">The quota is not set yet.</p>;
  return (
    <ul className="ws-use" aria-label={label}>
      {rows.map((r) => (
        <li key={r.key} className={r.pct >= 90 ? "near" : undefined}>
          <span className="ws-use-head">
            <span>{r.label}</span>
            <span className="num">{r.pct}%</span>
          </span>
          <Meter value={r.pct} warn={r.pct >= 90} />
          <small>
            {r.used} of {r.hard}
          </small>
        </li>
      ))}
    </ul>
  );
}

/** CPU and memory choices up to the ceiling of the person's plan. */
function choices(limits: WsLimits) {
  const maxCpu = quantity(limits.cpuPerNotebook);
  const maxMem = quantity(limits.memoryPerNotebook);
  const cpu = [0.5, 1, 2, 4, 8, 16, 32, 64].filter((c) => c <= maxCpu).map((c) => (c < 1 ? `${c * 1000}m` : `${c}`));
  const mem = [1, 2, 4, 8, 16, 32, 64, 128, 256].filter((g) => g * 2 ** 30 <= maxMem).map((g) => `${g}Gi`);
  const gpu = Array.from({ length: limits.gpuPerNotebook + 1 }, (_, i) => i);
  return { cpu: cpu.length ? cpu : [limits.cpuPerNotebook], mem: mem.length ? mem : [limits.memoryPerNotebook], gpu };
}

type NbFilter = "all" | "mine" | "running" | "stopped" | "error";
type NbSort = "name" | "size" | "status" | "owner" | "made";
const MINE: ListFilter<WsNotebook, NbFilter> = { value: "mine", label: "Mine", test: (nb) => !!nb.mine };
const NB_ORDER = by.all<WsNotebook>(by.num((nb) => (nb.mine ? 0 : 1)), by.num(notebookRank), by.desc(by.date((nb) => nb.createdAt ?? "")));
const NB_SORTS: Record<NbSort, (a: WsNotebook, b: WsNotebook) => number> = {
  name: by.text((nb) => nb.name),
  size: by.num(notebookWeight),
  status: by.num(notebookRank),
  owner: by.text((nb) => nb.owner),
  made: by.date((nb) => nb.createdAt),
};

interface MyLimits {
  limits: WsLimits;
  mine: { notebooks: number; running: number };
  quota: WsQuota | null;
}

/** Up to this many workspaces are a row of buttons; more are a menu with a search box. */
const PICKER_FROM = 5;

/** Live: GET /api/v1/workspaces makes the caller's personal workspace on the first visit. */
export function Workspaces({ user }: { user: User }) {
  const [list, setList] = useState<Workspace[] | null>(null);
  const [off, setOff] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [kubeflowUrl, setKubeflowUrl] = useState<string>("");

  const loadList = useCallback(async () => {
    const r = await callApi("/api/v1/workspaces", user.access_token);
    if (r.status === 200) {
      const b = r.body as { workspaces: Workspace[]; kubeflowUrl: string };
      setList(b.workspaces);
      setKubeflowUrl(b.kubeflowUrl);
      setError(null);
      setOff(null);
      setPicked((p) => (p && b.workspaces.some((w) => w.name === p) ? p : (b.workspaces.find((w) => w.kind === "personal") ?? b.workspaces[0])?.name ?? null));
    } else if (r.status === 404 || r.status === 503) {
      setOff(errorText(r));
    } else {
      setError(errorText(r));
    }
  }, [user]);
  useEffect(() => {
    loadList();
  }, [loadList]);

  const ws = list?.find((w) => w.name === picked) ?? null;

  return (
    <section className="stack" data-testid="workspaces">
      <PageHead
        title="Workspaces"
        text="JupyterLab and VS Code notebooks on Kubeflow, on your own and with your teams. Files stay in your home volume and a team's shared volume when a notebook is stopped or deleted."
        actions={
          kubeflowUrl ? (
            <a className="btn btn-ghost btn-sm" href={kubeflowUrl} target="_blank" rel="noreferrer" data-testid="ws-kubeflow">
              Kubeflow
              <ExternalIcon width={13} height={13} />
            </a>
          ) : undefined
        }
      />
      {off && (
        <EmptyState
          testId="workspaces-off"
          title="Workspaces are not available"
          icon={<NotebookIcon />}
          actions={
            <button className="btn btn-ghost btn-sm" onClick={loadList}>
              <RefreshIcon width={14} height={14} />
              Try again
            </button>
          }
        >
          {off}
        </EmptyState>
      )}
      {error && (
        <p className="error" role="alert" data-testid="ws-error">
          {error}
        </p>
      )}
      {list && list.length > 1 && list.length <= PICKER_FROM && (
        <div className="seg ws-picker" role="group" aria-label="Workspace">
          {list.map((w) => (
            <button
              key={w.name}
              className={picked === w.name ? "on" : ""}
              aria-pressed={picked === w.name}
              data-testid={`ws-pick-${w.name}`}
              onClick={() => setPicked(w.name)}
            >
              {w.kind === "personal" ? "Personal" : w.displayName}
              <span className="count">{ROLE_TEXT[w.role] ?? w.role}</span>
            </button>
          ))}
        </div>
      )}
      {list && list.length > PICKER_FROM && ws && (
        <Picker
          label="Workspace"
          icon={<UsersIcon />}
          value={ws.name}
          onChange={setPicked}
          testId="ws-picker"
          options={list.map((w) => ({
            value: w.name,
            label: w.kind === "personal" ? "Personal" : w.displayName,
            hint: ROLE_TEXT[w.role] ?? w.role,
            group: w.kind === "personal" ? "Yours" : "Teams",
            mark: w.state === "ready" ? undefined : <i className={`ws-pick-state ws-pick-state-${STATE_TEXT[w.state]?.[0] ?? "idle"}`} title={STATE_TEXT[w.state]?.[1] ?? w.state} />,
            testId: `ws-pick-${w.name}`,
          }))}
        />
      )}
      {ws && <WorkspaceView key={ws.name} user={user} ws={ws} onChanged={loadList} />}
    </section>
  );
}

function WorkspaceView({ user, ws, onChanged }: { user: User; ws: Workspace; onChanged: () => void }) {
  const [notebooks, setNotebooks] = useState<WsNotebook[] | null>(null);
  const [mine, setMine] = useState<MyLimits | null>(null);
  const [images, setImages] = useState<WsImage[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [making, setMaking] = useState(false);
  const base = `/api/v1/workspaces/${encodeURIComponent(ws.name)}`;
  const canMake = ["owner", "lead", "member"].includes(ws.role);
  const canManage = ws.kind === "team" && (ws.role === "lead" || ws.role === "admin");
  const mayMakeNow = canMake && ws.state === "ready" && !!mine;

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const [n, l, i] = await Promise.all([
        callApi(`${base}/notebooks`, user.access_token),
        callApi(`${base}/limits`, user.access_token),
        callApi(`/api/v1/images?workspace=${encodeURIComponent(ws.name)}`, user.access_token),
      ]);
      if (n.status === 200) setNotebooks((n.body as { notebooks: WsNotebook[] }).notebooks);
      else setActionError(errorText(n));
      if (l.status === 200) setMine(l.body as MyLimits);
      if (i.status === 200) setImages((i.body as { images: WsImage[] }).images);
    } finally {
      setBusy(false);
    }
  }, [base, user, ws.name]);
  useEffect(() => {
    load();
  }, [load]);

  // While a notebook starts or stops, look again every few seconds.
  const moving = notebooks?.some((n) => n.status === "starting" || n.status === "stopping") || ws.state === "creating";
  useEffect(() => {
    if (!moving) return;
    const t = window.setTimeout(() => {
      load();
      if (ws.state === "creating") onChanged();
    }, 5000);
    return () => window.clearTimeout(t);
  }, [moving, notebooks, load, onChanged, ws.state]);

  const act = async (method: "POST" | "DELETE", path: string, ok: number) => {
    setActionError(null);
    const r = await sendApi(method, `${base}/notebooks/${path}`, user.access_token);
    if (r.status !== ok) setActionError(errorText(r));
    // The notebook stays on screen while its state changes, whatever the filter says.
    rows.keep(decodeURIComponent(path.split("/")[0]));
    await load();
  };

  const columns = ws.kind === "team" ? 6 : 5;
  const running = notebooks?.filter((n) => n.status === "running").length ?? 0;
  // The caller's own first, then what needs a look, then the newest.
  const rows = useList<WsNotebook, NbFilter, NbSort>(notebooks, {
    key: (nb) => nb.name,
    text: (nb) => [nb.name, toolName(nb.kind), nb.owner, nb.status, nb.message],
    filters: ws.kind === "team" ? [NOTEBOOK_FILTERS[0], MINE, ...NOTEBOOK_FILTERS.slice(1)] : NOTEBOOK_FILTERS,
    order: NB_ORDER,
    sorts: NB_SORTS,
  });

  return (
    <div className="stack" data-testid={`ws-${ws.name}`}>
      {ws.state !== "ready" && (
        <div className={`banner ${ws.state === "failed" ? "banner-bad" : "banner-busy"}`} data-testid="ws-state">
          <AlertIcon />
          <span className="min0">
            {ws.state === "creating" && (
              <>
                <b>{ws.displayName} is being made.</b> Kubeflow makes its namespace, volumes and access; this takes about a minute.
              </>
            )}
            {ws.state === "archived" && (
              <>
                <b>{ws.displayName} is archived.</b> Its notebooks are stopped and its files are kept until an admin decides.
              </>
            )}
            {ws.state === "failed" && (
              <>
                <b>{ws.displayName} needs attention.</b> {ws.stateReason ?? ""} Catalyx keeps trying; an admin sees it too.
              </>
            )}
            {!["creating", "archived", "failed"].includes(ws.state) && <b>{ws.displayName} is {ws.state}.</b>}
          </span>
        </div>
      )}

      {/* Plan, the person's own limits and the workspace's use: one quiet block above the list. */}
      {mine ? (
        <div className="ws-summary" data-testid="ws-limits">
          <dl className="ws-facts">
            <div>
              <dt>Plan</dt>
              <dd>{ws.plan}</dd>
            </div>
            <div>
              <dt>Your notebooks</dt>
              <dd data-testid="ws-mine">
                {mine.mine.notebooks} of {mine.limits.notebooksPerPerson}, {mine.mine.running} of {mine.limits.runningPerPerson} running
              </dd>
            </div>
            <div>
              <dt>Each notebook</dt>
              <dd>
                up to {cpuText(quantity(mine.limits.cpuPerNotebook))}, {bytesText(quantity(mine.limits.memoryPerNotebook))}
                {mine.limits.gpuPerNotebook > 0 ? `, ${mine.limits.gpuPerNotebook} GPU` : ", no GPU"}
              </dd>
            </div>
            <div>
              <dt>Files</dt>
              <dd>
                home {mine.limits.homeSize} at <code>/home/jovyan</code>
                {ws.kind === "team" && quantity(mine.limits.sharedSize) > 0 && (
                  <>
                    , team {mine.limits.sharedSize} at <code>~/shared</code>
                  </>
                )}
              </dd>
            </div>
          </dl>
          <div className="ws-use-row">
            <h4>{ws.kind === "personal" ? "Workspace use" : "Team use"}</h4>
            <UsageStrip quota={mine.quota} label={ws.kind === "personal" ? "Workspace use" : "Team use"} />
          </div>
        </div>
      ) : (
        <div className="ws-summary ws-summary-loading" aria-busy="true">
          <Skeleton width={120} />
          <Skeleton width={180} />
          <Skeleton width={150} />
        </div>
      )}

      <section className="section">
        <ListBar
          list={rows}
          search={ws.kind === "team" ? "Find a notebook or owner" : "Find a notebook"}
          searchTestId="nb-search"
          filterLabel="Notebooks"
          end={
            <>
              <button className="btn btn-ghost btn-sm" onClick={load} disabled={busy} data-testid="ws-refresh">
                <RefreshIcon width={14} height={14} className={busy ? "spin" : undefined} />
                Refresh
              </button>
              {canMake && ws.state === "ready" && (
                <button
                  className="btn btn-primary btn-sm"
                  data-testid="nb-new"
                  aria-expanded={making && mayMakeNow}
                  aria-controls="nb-new-panel"
                  disabled={!mayMakeNow}
                  onClick={() => setMaking(!making)}
                >
                  <PlusIcon width={14} height={14} />
                  New notebook
                </button>
              )}
            </>
          }
        >
          <div className="list-title">
            <h2 className="section-title">Notebooks</h2>
            {notebooks && (
              <span className="count" data-testid="nb-count">
                {notebooks.length === 0 ? "none" : `${notebooks.length}, ${running} running`}
              </span>
            )}
          </div>
        </ListBar>
        {!canMake && (
          <p className="muted small" data-testid="nb-readonly">
            {ws.role === "viewer"
              ? "You may look at this team's notebooks; a lead can make you a member to start your own."
              : "You see this workspace as an admin. Notebooks are made by its members."}
          </p>
        )}

        {making && mayMakeNow && mine && (
          <NewNotebook
            user={user}
            ws={ws}
            limits={mine.limits}
            full={mine.mine.notebooks >= mine.limits.notebooksPerPerson}
            images={images}
            onMade={(name) => {
              setMaking(false);
              // The first view, where the new notebook (the caller's, starting) is on top.
              rows.reset();
              rows.keep(name);
              load();
            }}
            onClose={() => setMaking(false)}
          />
        )}

        {actionError && (
          <p className="error" role="alert" data-testid="nb-error">
            {actionError}
          </p>
        )}
        <div className="tbl-wrap tbl-scroll">
          <table className="tbl tbl-cards tbl-nb" data-testid="nb-table">
            <thead>
              <tr>
                <SortTh list={rows} by="name">Notebook</SortTh>
                <SortTh list={rows} by="size">Size</SortTh>
                <SortTh list={rows} by="status">Status</SortTh>
                {ws.kind === "team" && <SortTh list={rows} by="owner">Owner</SortTh>}
                <SortTh list={rows} by="made">Made</SortTh>
                <th className="cell-action">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {!notebooks && !actionError && (
                <tr>
                  <td colSpan={columns} className="tbl-empty muted">
                    Loading…
                  </td>
                </tr>
              )}
              {notebooks && notebooks.length === 0 && (
                <tr>
                  <td colSpan={columns} className="tbl-empty">
                    <EmptyState
                      inline
                      title="No notebooks yet."
                      icon={<NotebookIcon />}
                      actions={
                        mayMakeNow && !making ? (
                          <button className="btn btn-ghost btn-sm" data-testid="nb-empty-action" onClick={() => setMaking(true)}>
                            <PlusIcon width={14} height={14} />
                            Make the first one
                          </button>
                        ) : undefined
                      }
                    >
                      {canMake
                        ? ws.state === "ready"
                          ? "A notebook is JupyterLab or VS Code in your browser, with your home volume mounted. It starts in a minute or two."
                          : "New notebooks can be made once the workspace is ready."
                        : "Nobody in this workspace has a notebook right now."}
                    </EmptyState>
                  </td>
                </tr>
              )}
              <NoMatches list={rows} noun="notebooks" colSpan={columns} />
              {rows.rows.map((nb) => {
                const mayChange = nb.mine || ws.role === "lead" || ws.role === "owner";
                const name = encodeURIComponent(nb.name);
                return (
                  <tr key={nb.name} data-testid={`nb-row-${nb.name}`}>
                    <td className="c-name">
                      <div className="cell-main">
                        <span className={`kind-icon${nb.status === "running" ? " kind-on" : ""}`}>
                          <ToolIcon kind={nb.kind} />
                        </span>
                        <div className="min0">
                          <b className="clip" title={nb.name}>
                            {nb.name}
                          </b>
                          <small>
                            {toolName(nb.kind)}
                            {nb.mine && ws.kind === "team" && " · yours"}
                          </small>
                        </div>
                      </div>
                    </td>
                    <td className="c-meta nowrap" data-label="Size">{notebookSize(nb)}</td>
                    <td className="c-status" data-testid={`nb-status-${nb.name}`}>
                      <NotebookStatus nb={nb} />
                    </td>
                    {ws.kind === "team" && (
                      <td className="c-meta nowrap" data-label="Owner" title={nb.owner ?? undefined}>
                        {personName(nb.owner)}
                      </td>
                    )}
                    <td className="c-meta nowrap" data-label="Made">{when(nb.createdAt)}</td>
                    <td className="c-actions cell-action">
                      <div className="row-actions">
                        {nb.status === "running" && (
                          <a className="btn btn-ghost btn-sm btn-open" href={nb.url} target="_blank" rel="noreferrer" data-testid={`nb-open-${nb.name}`}>
                            Open
                            <ExternalIcon width={13} height={13} />
                          </a>
                        )}
                        {mayChange && nb.status !== "stopped" && nb.status !== "stopping" && (
                          <button className="btn btn-quiet btn-sm" data-testid={`nb-stop-${nb.name}`} onClick={() => act("POST", `${name}/stop`, 200)}>
                            Stop
                          </button>
                        )}
                        {mayChange && nb.status === "stopped" && (
                          <button className="btn btn-ghost btn-sm" data-testid={`nb-start-${nb.name}`} onClick={() => act("POST", `${name}/start`, 200)}>
                            Start
                          </button>
                        )}
                        {mayChange && (
                          <button
                            className="btn btn-quiet btn-sm danger"
                            data-testid={`nb-delete-${nb.name}`}
                            onClick={() => {
                              if (window.confirm(`Delete the notebook ${nb.name}? The files in ${ws.kind === "team" ? "your home and the team's volume" : "your home volume"} stay.`)) {
                                act("DELETE", name, 204);
                              }
                            }}
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <ListFoot list={rows} noun="notebooks" />
      </section>

      {ws.kind === "team" && <Members user={user} ws={ws.name} canManage={canManage} />}
    </div>
  );
}

function NewNotebook(props: {
  user: User;
  ws: Workspace;
  limits: WsLimits;
  full: boolean;
  images: WsImage[];
  onMade: (name: string) => void;
  onClose: () => void;
}) {
  const { limits, images } = props;
  const c = useMemo(() => choices(limits), [limits]);
  const [form, setForm] = useState({ name: "", image: "", cpu: "", memory: "", gpu: "0" });
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const image = form.image || images[0]?.key || "";
  const cpu = c.cpu.includes(form.cpu) ? form.cpu : c.cpu[0];
  const memory = c.mem.includes(form.memory) ? form.memory : c.mem[Math.min(1, c.mem.length - 1)];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSending(true);
    setError(null);
    try {
      const r = await sendApi("POST", `/api/v1/workspaces/${encodeURIComponent(props.ws.name)}/notebooks`, props.user.access_token, {
        name: form.name.trim(),
        image,
        cpu,
        memory,
        gpu: Number(form.gpu),
      });
      if (r.status === 201) {
        setForm({ ...form, name: "" });
        props.onMade(form.name.trim());
      } else {
        setError(errorText(r));
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <FormPanel
      title={`New notebook in ${props.ws.kind === "personal" ? "your workspace" : props.ws.displayName}`}
      id="nb-new-panel"
      closeLabel="Close the new notebook form"
      onClose={props.onClose}
    >
      <form className="nb-form" onSubmit={submit} data-testid="nb-form">
        <label className="field">
          Name
          <input
            data-testid="nb-name"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value.toLowerCase() })}
            placeholder="analysis"
            pattern="[a-z][a-z0-9\-]{1,39}"
            title="2 to 40 lowercase letters, digits and dashes, starting with a letter"
            required
            autoComplete="off"
            autoFocus
          />
        </label>
        <label className="field">
          Tool
          <select data-testid="nb-image" value={image} onChange={(e) => setForm({ ...form, image: e.target.value })}>
            {images.map((i) => (
              <option key={i.key} value={i.key}>
                {i.name.includes(toolName(i.kind)) ? i.name : `${i.name} (${toolName(i.kind)})`}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          CPU
          <select data-testid="nb-cpu" value={cpu} onChange={(e) => setForm({ ...form, cpu: e.target.value })}>
            {c.cpu.map((v) => (
              <option key={v} value={v}>
                {cpuText(quantity(v))}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Memory
          <select data-testid="nb-memory" value={memory} onChange={(e) => setForm({ ...form, memory: e.target.value })}>
            {c.mem.map((v) => (
              <option key={v} value={v}>
                {bytesText(quantity(v))}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          GPU
          <select
            data-testid="nb-gpu"
            value={form.gpu}
            onChange={(e) => setForm({ ...form, gpu: e.target.value })}
            disabled={limits.gpuPerNotebook === 0}
            title={limits.gpuPerNotebook === 0 ? "Your plan has no GPU; an admin can grant one." : undefined}
          >
            {c.gpu.map((g) => (
              <option key={g} value={g}>
                {g === 0 ? "None" : `${g} GPU`}
              </option>
            ))}
          </select>
        </label>
        <div className="form-actions nb-form-actions">
          <button className="btn btn-primary" type="submit" disabled={sending || !image || props.full} data-testid="nb-submit">
            Create notebook
          </button>
          <button className="btn btn-quiet" type="button" onClick={props.onClose}>
            Cancel
          </button>
          <small className={props.full ? "warn-text" : "muted"} data-testid="nb-hint">
            {props.full
              ? `You have ${limits.notebooksPerPerson} notebook${limits.notebooksPerPerson === 1 ? "" : "s"} here, the most your plan allows. Delete one to make another; your files stay.`
              : `Starts in a minute or two. Stop it when you are done: a stopped notebook uses no CPU or memory.${limits.gpuPerNotebook === 0 ? " Your plan has no GPU; an admin can grant one." : ""}`}
          </small>
          {error && (
            <span className="error" role="alert" data-testid="nb-form-error">
              {error}
            </span>
          )}
        </div>
      </form>
    </FormPanel>
  );
}

type MemberFilter = "all" | "active" | "former";
type MemberSort = "name" | "role" | "state";
const ROLE_RANK: Record<string, number> = { owner: 0, lead: 1, member: 2, viewer: 3 };
const MEMBER_FILTERS: ListFilter<WsMember, MemberFilter>[] = [
  { value: "all", label: "All", test: () => true },
  { value: "active", label: "Active", test: (m) => m.state === "active" },
  { value: "former", label: "Former", test: (m) => m.state !== "active", hideEmpty: true },
];
const MEMBER_SORTS: Record<MemberSort, (a: WsMember, b: WsMember) => number> = {
  name: by.text((m) => m.username),
  role: by.num((m) => ROLE_RANK[m.role] ?? 9),
  state: by.num((m) => (m.state === "active" ? 0 : m.state === "left" ? 1 : 2)),
};
/** The people who are in the team first, its leads on top; those who left last. */
const MEMBER_ORDER = by.all<WsMember>(MEMBER_SORTS.state, MEMBER_SORTS.role, MEMBER_SORTS.name);

const MEMBER_STATE: Record<WsMember["state"], ReactNode> = {
  active: <StateDot tone="ok">Active</StateDot>,
  left: <StateDot tone="idle">Left</StateDot>,
  offboarded: <StatePill tone="bad">Offboarded</StatePill>,
};

/** A team's people. Leads and admins add, change and remove them (Keycloak groups /teams/<team>/<role>). */
/** `canAsk`: a lead's "ask to delete the team" (an admin archives instead, in the console). */
export function Members({ user, ws, canManage, canAsk = true }: { user: User; ws: string; canManage: boolean; canAsk?: boolean }) {
  const [list, setList] = useState<WsMember[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [form, setForm] = useState({ username: "", role: "member" });
  const [adding, setAdding] = useState(false);
  const [asking, setAsking] = useState(false);
  const [askTeam, setAskTeam] = useState("");
  const base = `/api/v1/workspaces/${encodeURIComponent(ws)}`;

  const load = useCallback(async () => {
    const r = await callApi(`${base}/members`, user.access_token);
    if (r.status === 200) setList((r.body as { members: WsMember[] }).members);
    else setError(errorText(r));
  }, [base, user]);
  useEffect(() => {
    load();
  }, [load]);

  const done = async (r: { status: number; body: unknown; ms: number }, ok: number, text: string) => {
    const fine = r.status === ok;
    if (fine) {
      setError(null);
      setNote(text);
    } else {
      setNote(null);
      setError(errorText(r));
    }
    await load();
    return fine;
  };
  const keep = (username: string) => {
    const m = list?.find((x) => x.username === username);
    if (m) rows.keep(m.personSub);
  };
  const setRole = async (username: string, role: string) =>
    done(await sendApi("PUT", `${base}/members/${encodeURIComponent(username)}`, user.access_token, { role }), 200, `${username} is now ${role}. Kubeflow follows within a minute.`);
  const remove = async (username: string) => {
    if (!window.confirm(`Remove ${username} from ${ws}? Their notebooks here are stopped; their home volume is kept until an admin decides.`)) return;
    keep(username);
    await done(await sendApi("DELETE", `${base}/members/${encodeURIComponent(username)}`, user.access_token), 204, `${username} is removed. Their home volume waits for an admin.`);
  };
  const askHome = async (username: string) => {
    const why = window.prompt(`Why should ${username}'s home volume in ${ws} be deleted? An admin decides.`);
    if (!why?.trim()) return;
    await done(await sendApi("POST", `${base}/deletion-requests`, user.access_token, { kind: "home", person: username, note: why.trim() }), 201, "Sent to the admins.");
  };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    const fine = await setRole(form.username.trim(), form.role);
    setForm({ ...form, username: "" });
    if (fine) setAdding(false);
  };
  const askDelete = async (e: FormEvent) => {
    e.preventDefault();
    const fine = await done(await sendApi("POST", `${base}/deletion-requests`, user.access_token, { kind: "workspace", note: askTeam.trim() }), 201, "Sent to the admins. Nothing is deleted until one of them approves.");
    setAskTeam("");
    if (fine) setAsking(false);
  };

  const active = list?.filter((m) => m.state === "active").length;
  const rows = useList<WsMember, MemberFilter, MemberSort>(list, {
    key: (m) => m.personSub,
    text: (m) => [m.username, m.email, ROLE_TEXT[m.role], m.homePvc, m.state],
    filters: MEMBER_FILTERS,
    order: MEMBER_ORDER,
    sorts: MEMBER_SORTS,
  });

  return (
    <Card
      flush
      title={active === undefined ? "Members" : `Members (${active})`}
      icon={<UsersIcon />}
      actions={
        canManage ? (
          <button className="btn btn-ghost btn-sm" data-testid="member-new" aria-expanded={adding} onClick={() => setAdding(!adding)}>
            <PlusIcon width={14} height={14} />
            Add member
          </button>
        ) : undefined
      }
      footer={
        canManage && canAsk ? (
          asking ? (
            <form className="members-ask" onSubmit={askDelete} data-testid="ws-ask-delete">
              <label className="field">
                Ask an admin to delete this team and its volumes
                <input value={askTeam} onChange={(e) => setAskTeam(e.target.value)} placeholder="Why: the project ended in May" required autoFocus data-testid="ws-ask-note" />
              </label>
              <button className="btn btn-ghost btn-sm danger" type="submit" data-testid="ws-ask-submit">
                Ask to delete
              </button>
              <button className="btn btn-quiet btn-sm" type="button" onClick={() => setAsking(false)}>
                Cancel
              </button>
            </form>
          ) : (
            <>
              <span className="min0">The project is over? Nothing is deleted until an admin approves.</span>
              <button className="link-btn members-ask-open" type="button" data-testid="ws-ask-open" aria-expanded={false} onClick={() => setAsking(true)}>
                Ask to delete this team
              </button>
            </>
          )
        ) : undefined
      }
    >
      <div className="members" data-testid="ws-members">
        {error && (
          <p className="members-msg error" role="alert" data-testid="member-error">
            {error}
          </p>
        )}
        {note && (
          <p className="members-msg muted small" role="status" data-testid="member-note">
            {note}
          </p>
        )}
        {canManage && adding && (
          <form className="members-form" onSubmit={add} data-testid="member-form">
            <label className="field">
              Catalyx user name
              <input data-testid="member-username" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} required autoComplete="off" autoFocus />
            </label>
            <label className="field">
              Role
              <select data-testid="member-new-role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                <option value="lead">Lead</option>
                <option value="member">Member</option>
                <option value="viewer">Viewer</option>
              </select>
            </label>
            <div className="form-actions">
              <button className="btn btn-primary" type="submit" data-testid="member-add">
                Add member
              </button>
              <button className="btn btn-quiet" type="button" onClick={() => setAdding(false)}>
                Cancel
              </button>
            </div>
            <small className="muted">Lead: manages members. Member: makes notebooks. Viewer: looks only.</small>
          </form>
        )}
        <ListBar list={rows} search="Find a person" searchTestId="member-search" filterLabel="Members" />
        <div className="tbl-wrap tbl-scroll">
          <table className="tbl tbl-cards tbl-members">
            <thead>
              <tr>
                <SortTh list={rows} by="name">Person</SortTh>
                <SortTh list={rows} by="role">Role</SortTh>
                <th>Home volume</th>
                <SortTh list={rows} by="state">State</SortTh>
                {canManage && (
                  <th className="cell-action">
                    <span className="sr-only">Actions</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              <NoMatches list={rows} noun="people" colSpan={canManage ? 5 : 4} />
              {rows.rows.map((m) => (
                <tr key={m.personSub} data-testid={`member-row-${m.username}`}>
                  <td className="c-name">
                    <div className="min0 member-name">
                      <b className="clip" title={m.username}>
                        {m.username}
                      </b>
                      {m.email && (
                        <small className="clip" title={m.email}>
                          {m.email}
                        </small>
                      )}
                    </div>
                  </td>
                  <td className="c-meta" data-label="Role">
                    {canManage && m.state === "active" ? (
                      <select
                        className="cell-select"
                        aria-label={`Role of ${m.username}`}
                        data-testid={`member-role-${m.username}`}
                        value={m.role}
                        onChange={(e) => setRole(m.username, e.target.value)}
                      >
                        <option value="lead">Lead</option>
                        <option value="member">Member</option>
                        <option value="viewer">Viewer</option>
                      </select>
                    ) : (
                      <Tag>{ROLE_TEXT[m.role] ?? m.role}</Tag>
                    )}
                  </td>
                  <td className="c-meta" data-label="Home">
                    <code>{m.homePvc}</code>
                  </td>
                  <td className="c-status">{MEMBER_STATE[m.state]}</td>
                  {canManage && (
                    <td className="c-actions cell-action">
                      <div className="row-actions">
                        {m.state === "active" ? (
                          <button className="btn btn-quiet btn-sm danger" data-testid={`member-remove-${m.username}`} onClick={() => remove(m.username)}>
                            Remove
                          </button>
                        ) : (
                          <button className="btn btn-ghost btn-sm" data-testid={`member-ask-${m.username}`} onClick={() => askHome(m.username)}>
                            Ask to delete home
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ListFoot list={rows} noun="people" />
      </div>
    </Card>
  );
}
