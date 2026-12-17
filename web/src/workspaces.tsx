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
import { AlertIcon, ExternalIcon, NotebookIcon, PlusIcon, RefreshIcon, UsersIcon, WindowIcon } from "./icons";
import { Card, Meter, PageHead, StateDot, StatePill, Tag, type Tone } from "./ui";

export const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }) : "—";

const NB_STATUS: Record<WsNotebook["status"], [Tone, string]> = {
  running: ["ok", "Running"],
  starting: ["busy", "Starting"],
  stopping: ["busy", "Stopping"],
  stopped: ["idle", "Stopped"],
  error: ["bad", "Error"],
};

export function NotebookStatus({ nb }: { nb: WsNotebook }) {
  const [tone, label] = NB_STATUS[nb.status] ?? ["idle", nb.status];
  return (
    <div className="min0">
      <StateDot tone={tone}>{label}</StateDot>
      {nb.message && nb.status !== "running" && <small className="block">{nb.message}</small>}
    </div>
  );
}

export function notebookSize(nb: WsNotebook): string {
  const parts = [cpuText(quantity(nb.cpu)), bytesText(quantity(nb.memory))];
  if (nb.gpu > 0) parts.push(`${nb.gpu} GPU`);
  return parts.join(", ");
}

export const toolName = (kind: string) => (kind === "vscode" ? "VS Code" : "JupyterLab");
export const ToolIcon = ({ kind }: { kind: string }) => (kind === "vscode" ? <WindowIcon /> : <NotebookIcon />);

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

/** The workspace's Kubernetes quota: what is in use of what it may use. */
export function QuotaUsage({ quota }: { quota: WsQuota | null | undefined }) {
  if (!quota?.hard) return <p className="muted small">The quota is not set yet.</p>;
  const rows: [string, string, (n: number) => string][] = [
    ["CPU", "requests.cpu", cpuText],
    ["Memory", "requests.memory", bytesText],
    ["GPU", "requests.nvidia.com/gpu", (n) => `${n}`],
    ["Storage", "requests.storage", bytesText],
    ["Notebooks", "count/notebooks.kubeflow.org", (n) => `${n}`],
  ];
  return (
    <ul className="usage">
      {rows
        .filter(([, key]) => quota.hard?.[key] !== undefined && !(key.includes("gpu") && quantity(quota.hard?.[key]) === 0))
        .map(([label, key, fmt]) => {
          const hard = quantity(quota.hard?.[key]);
          const used = quantity(quota.used?.[key] ?? "0");
          const pct = hard > 0 ? Math.round((used / hard) * 100) : 0;
          return (
            <li key={key}>
              <span className="min0">
                {label} <small className="muted">{fmt(used)} of {fmt(hard)}</small>
              </span>
              <Meter value={pct} warn={pct >= 90} />
              <span className="num">{pct}%</span>
            </li>
          );
        })}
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

interface MyLimits {
  limits: WsLimits;
  mine: { notebooks: number; running: number };
  quota: WsQuota | null;
}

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
        text="JupyterLab and VS Code notebooks on Kubeflow, on your own and with your teams. Your files are kept in your home volume, and a team's in its shared volume: they stay when a notebook is stopped or deleted."
        actions={
          kubeflowUrl ? (
            <a className="btn btn-ghost" href={kubeflowUrl} target="_blank" rel="noreferrer" data-testid="ws-kubeflow">
              Kubeflow
              <ExternalIcon width={14} height={14} />
            </a>
          ) : undefined
        }
      />
      {off && (
        <div className="empty" data-testid="workspaces-off">
          <div className="empty-icon">
            <NotebookIcon width={26} height={26} />
          </div>
          <h2>Workspaces are not available</h2>
          <p className="muted">{off}</p>
          <button className="btn btn-ghost" onClick={loadList}>
            <RefreshIcon width={14} height={14} />
            Try again
          </button>
        </div>
      )}
      {error && (
        <p className="error" role="alert" data-testid="ws-error">
          {error}
        </p>
      )}
      {list && list.length > 1 && (
        <div className="filters">
          <div className="seg" role="group" aria-label="Workspace">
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
        </div>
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
  const base = `/api/v1/workspaces/${encodeURIComponent(ws.name)}`;
  const canMake = ["owner", "lead", "member"].includes(ws.role);
  const canManage = ws.kind === "team" && (ws.role === "lead" || ws.role === "admin");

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
    await load();
  };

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

      <div className="grid-2">
        {canMake && ws.state === "ready" && mine ? (
          <NewNotebook user={user} ws={ws} limits={mine.limits} full={mine.mine.notebooks >= mine.limits.notebooksPerPerson} images={images} onMade={load} />
        ) : (
          <Card title="Notebooks here" icon={<NotebookIcon />}>
            <p className="muted small">
              {ws.role === "viewer"
                ? "You may look at this team's notebooks; a lead can make you a member to start your own."
                : ws.role === "admin"
                  ? "You see this workspace as an admin. Notebooks are made by its members."
                  : "New notebooks can be made once the workspace is ready."}
            </p>
          </Card>
        )}
        <Card
          title={ws.kind === "personal" ? "Your limits" : "Limits"}
          icon={<UsersIcon />}
          actions={
            <button className="btn btn-ghost btn-sm" onClick={load} disabled={busy} data-testid="ws-refresh">
              <RefreshIcon width={14} height={14} className={busy ? "spin" : undefined} />
              Refresh
            </button>
          }
        >
          {mine ? (
            <div className="stack" data-testid="ws-limits">
              <dl className="props">
                <dt>Plan</dt>
                <dd>{ws.plan}</dd>
                <dt>Your notebooks</dt>
                <dd data-testid="ws-mine">
                  {mine.mine.notebooks} of {mine.limits.notebooksPerPerson}, {mine.mine.running} of {mine.limits.runningPerPerson} running
                </dd>
                <dt>Each notebook</dt>
                <dd>
                  up to {cpuText(quantity(mine.limits.cpuPerNotebook))}, {bytesText(quantity(mine.limits.memoryPerNotebook))}
                  {mine.limits.gpuPerNotebook > 0 ? `, ${mine.limits.gpuPerNotebook} GPU` : ", no GPU"}
                </dd>
                <dt>Files</dt>
                <dd>
                  home {mine.limits.homeSize} at <code>/home/jovyan</code>
                  {ws.kind === "team" && quantity(mine.limits.sharedSize) > 0 && (
                    <>
                      , team {mine.limits.sharedSize} at <code>~/shared</code>
                    </>
                  )}
                </dd>
              </dl>
              <h4>{ws.kind === "personal" ? "Workspace use" : "Team use"}</h4>
              <QuotaUsage quota={mine.quota} />
            </div>
          ) : (
            <div className="placeholder">Loading…</div>
          )}
        </Card>
      </div>

      {actionError && (
        <p className="error" role="alert" data-testid="nb-error">
          {actionError}
        </p>
      )}
      <div className="tbl-wrap">
        <table className="tbl" data-testid="nb-table">
          <thead>
            <tr>
              <th>Notebook</th>
              <th>Size</th>
              <th>Status</th>
              {ws.kind === "team" && <th>Owner</th>}
              <th>Made</th>
              <th className="cell-action">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {notebooks && notebooks.length === 0 && (
              <tr>
                <td colSpan={ws.kind === "team" ? 6 : 5} className="tbl-empty muted">
                  No notebooks yet.
                </td>
              </tr>
            )}
            {notebooks?.map((nb) => {
              const mayChange = nb.mine || ws.role === "lead" || ws.role === "owner";
              const name = encodeURIComponent(nb.name);
              return (
                <tr key={nb.name} data-testid={`nb-row-${nb.name}`}>
                  <td>
                    <div className="cell-main">
                      <span className="kind-icon">
                        <ToolIcon kind={nb.kind} />
                      </span>
                      <div className="min0">
                        <b>{nb.name}</b>
                        <small>{toolName(nb.kind)}</small>
                      </div>
                    </div>
                  </td>
                  <td className="nowrap">{notebookSize(nb)}</td>
                  <td data-testid={`nb-status-${nb.name}`}>
                    <NotebookStatus nb={nb} />
                  </td>
                  {ws.kind === "team" && <td className="nowrap">{nb.owner ?? "—"}</td>}
                  <td className="nowrap">{when(nb.createdAt)}</td>
                  <td className="cell-action">
                    <div className="row-actions">
                      {nb.status === "running" && (
                        <a className="btn btn-primary btn-sm" href={nb.url} target="_blank" rel="noreferrer" data-testid={`nb-open-${nb.name}`}>
                          Open
                          <ExternalIcon width={13} height={13} />
                        </a>
                      )}
                      {mayChange && nb.status !== "stopped" && nb.status !== "stopping" && (
                        <button className="btn btn-ghost btn-sm" data-testid={`nb-stop-${nb.name}`} onClick={() => act("POST", `${name}/stop`, 200)}>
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
                          className="btn btn-ghost btn-sm danger"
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

      {ws.kind === "team" && <Members user={user} ws={ws.name} canManage={canManage} />}
    </div>
  );
}

function NewNotebook(props: { user: User; ws: Workspace; limits: WsLimits; full: boolean; images: WsImage[]; onMade: () => void }) {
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
        props.onMade();
      } else {
        setError(errorText(r));
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <Card title="New notebook" icon={<PlusIcon />}>
      <form className="form-grid" onSubmit={submit} data-testid="nb-form">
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
          />
        </label>
        <label className="field span-2">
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
          <select data-testid="nb-gpu" value={form.gpu} onChange={(e) => setForm({ ...form, gpu: e.target.value })} disabled={limits.gpuPerNotebook === 0}>
            {c.gpu.map((g) => (
              <option key={g} value={g}>
                {g === 0 ? "None" : `${g} GPU`}
              </option>
            ))}
          </select>
          {limits.gpuPerNotebook === 0 && <small>Your plan has no GPU; an admin can grant one.</small>}
        </label>
        <div className="form-actions span-all">
          <button className="btn btn-primary" type="submit" disabled={sending || !image || props.full} data-testid="nb-submit">
            Create notebook
          </button>
          <small className="muted" data-testid="nb-hint">
            {props.full
              ? `You have ${limits.notebooksPerPerson} notebook${limits.notebooksPerPerson === 1 ? "" : "s"} here, the most your plan allows. Delete one to make another; your files stay.`
              : "Starts in a minute or two. Stop it when you are done: a stopped notebook uses no CPU or memory."}
          </small>
          {error && (
            <span className="error" role="alert" data-testid="nb-form-error">
              {error}
            </span>
          )}
        </div>
      </form>
    </Card>
  );
}

const MEMBER_STATE: Record<WsMember["state"], ReactNode> = {
  active: <StatePill tone="ok">Active</StatePill>,
  left: <StatePill tone="idle">Left</StatePill>,
  offboarded: <StatePill tone="bad">Offboarded</StatePill>,
};

/** A team's people. Leads and admins add, change and remove them (Keycloak groups /teams/<team>/<role>). */
/** `canAsk`: a lead's "ask to delete the team" (an admin archives instead, in the console). */
export function Members({ user, ws, canManage, canAsk = true }: { user: User; ws: string; canManage: boolean; canAsk?: boolean }) {
  const [list, setList] = useState<WsMember[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [form, setForm] = useState({ username: "", role: "member" });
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
    if (r.status === ok) {
      setError(null);
      setNote(text);
    } else {
      setNote(null);
      setError(errorText(r));
    }
    await load();
  };
  const setRole = async (username: string, role: string) =>
    done(await sendApi("PUT", `${base}/members/${encodeURIComponent(username)}`, user.access_token, { role }), 200, `${username} is now ${role}. Kubeflow follows within a minute.`);
  const remove = async (username: string) => {
    if (!window.confirm(`Remove ${username} from ${ws}? Their notebooks here are stopped; their home volume is kept until an admin decides.`)) return;
    await done(await sendApi("DELETE", `${base}/members/${encodeURIComponent(username)}`, user.access_token), 204, `${username} is removed. Their home volume waits for an admin.`);
  };
  const askHome = async (username: string) => {
    const why = window.prompt(`Why should ${username}'s home volume in ${ws} be deleted? An admin decides.`);
    if (!why?.trim()) return;
    await done(await sendApi("POST", `${base}/deletion-requests`, user.access_token, { kind: "home", person: username, note: why.trim() }), 201, "Sent to the admins.");
  };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    await setRole(form.username.trim(), form.role);
    setForm({ ...form, username: "" });
  };
  const askDelete = async (e: FormEvent) => {
    e.preventDefault();
    await done(await sendApi("POST", `${base}/deletion-requests`, user.access_token, { kind: "workspace", note: askTeam.trim() }), 201, "Sent to the admins. Nothing is deleted until one of them approves.");
    setAskTeam("");
  };

  return (
    <Card title="Members" icon={<UsersIcon />}>
      <div className="stack" data-testid="ws-members">
        {error && (
          <p className="error" role="alert" data-testid="member-error">
            {error}
          </p>
        )}
        {note && (
          <p className="muted small" role="status" data-testid="member-note">
            {note}
          </p>
        )}
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Person</th>
                <th>Role</th>
                <th>Home volume</th>
                <th>State</th>
                {canManage && (
                  <th className="cell-action">
                    <span className="sr-only">Actions</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {list?.map((m) => (
                <tr key={m.personSub} data-testid={`member-row-${m.username}`}>
                  <td>
                    <div className="min0">
                      <b>{m.username}</b>
                      {m.email && <small className="block">{m.email}</small>}
                    </div>
                  </td>
                  <td>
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
                  <td>
                    <code>{m.homePvc}</code>
                  </td>
                  <td>{MEMBER_STATE[m.state]}</td>
                  {canManage && (
                    <td className="cell-action">
                      <div className="row-actions">
                        {m.state === "active" ? (
                          <button className="btn btn-ghost btn-sm danger" data-testid={`member-remove-${m.username}`} onClick={() => remove(m.username)}>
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
        {canManage && (
          <>
            <form className="form-grid" onSubmit={add} data-testid="member-form">
              <label className="field">
                Catalyx user name
                <input data-testid="member-username" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} required autoComplete="off" />
              </label>
              <label className="field">
                Role
                <select data-testid="member-new-role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                  <option value="lead">Lead</option>
                  <option value="member">Member</option>
                  <option value="viewer">Viewer</option>
                </select>
                <small>Lead: manages members. Member: makes notebooks. Viewer: looks only.</small>
              </label>
              <div className="form-actions">
                <button className="btn btn-primary" type="submit" data-testid="member-add">
                  Add member
                </button>
              </div>
            </form>
            {canAsk && (
            <form className="form-grid" onSubmit={askDelete} data-testid="ws-ask-delete">
              <label className="field span-2">
                Ask an admin to delete this team and its volumes
                <input value={askTeam} onChange={(e) => setAskTeam(e.target.value)} placeholder="Why: the project ended in May" required data-testid="ws-ask-note" />
              </label>
              <div className="form-actions">
                <button className="btn btn-ghost danger" type="submit" data-testid="ws-ask-submit">
                  Ask to delete
                </button>
              </div>
            </form>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
