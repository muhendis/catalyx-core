// Console → Workspaces (D57): plans, teams, exceptions, images, settings, every notebook, the Awaiting
// deletion list and the audit log. Nothing is deleted on its own: data goes only when an admin approves
// here, by typing the workspace's name and a reason (and, with four eyes, a second admin too).
import { Fragment, useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { User } from "oidc-client-ts";
import {
  callApi,
  errorText,
  sendApi,
  type ApiResult,
  type WsAuditEntry,
  type WsDeletion,
  type WsException,
  type WsImage,
  type WsLimits,
  type WsLimitsPatch,
  type WsNotebook,
  type WsPlan,
  type WsSettings,
  type Workspace,
} from "./api";
import { AlertIcon, PlusIcon, RefreshIcon } from "./icons";
import { Card, PageHead, StatePill, Tag } from "./ui";
import { Members, NotebookStatus, QuotaUsage, ToolIcon, WorkspaceState, notebookSize, toolName, when } from "./workspaces";

type Tab = "workspaces" | "notebooks" | "deletions" | "plans" | "exceptions" | "images" | "settings" | "audit";
const TABS: [Tab, string][] = [
  ["workspaces", "Workspaces"],
  ["notebooks", "Notebooks"],
  ["deletions", "Awaiting deletion"],
  ["plans", "Plans"],
  ["exceptions", "Exceptions"],
  ["images", "Images"],
  ["settings", "Settings"],
  ["audit", "Audit"],
];

/** The open deletion requests, for the console's badge and banner; null when workspaces are off. */
export function useAwaitingDeletion(user: User, enabled: boolean, tick: unknown): number | null {
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    callApi("/api/v1/admin/deletions", user.access_token).then((r) => {
      if (live) setN(r.status === 200 ? (r.body as { deletions: WsDeletion[] }).deletions.length : null);
    });
    return () => {
      live = false;
    };
  }, [user, enabled, tick]);
  return n;
}

/** GET `path` on mount and on load(); `pick` takes the part of the body wanted (the path names what is loaded). */
function useLoad<T>(user: User, path: string, pick: (b: unknown) => T) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef(pick);
  picker.current = pick;
  const load = useCallback(async () => {
    const r = await callApi(path, user.access_token);
    if (r.status === 200) {
      setData(picker.current(r.body));
      setError(null);
    } else {
      setError(errorText(r));
    }
  }, [user, path]);
  useEffect(() => {
    load();
  }, [load]);
  return { data, error, load };
}

/** The outcome of an action: an error, or a short note. */
function useOutcome() {
  const [out, setOut] = useState<{ ok: boolean; text: string } | null>(null);
  const check = (r: ApiResult, ok: number[], text: string) => {
    const good = ok.includes(r.status);
    setOut({ ok: good, text: good ? text : errorText(r) });
    return good;
  };
  const view = out && (
    <p className={out.ok ? "muted small" : "error"} role={out.ok ? "status" : "alert"} data-testid={out.ok ? "wsa-note" : "wsa-error"}>
      {out.text}
    </p>
  );
  return { check, view, clear: () => setOut(null) };
}

export function ConsoleWorkspaces({ user, namespace }: { user: User; namespace: string }) {
  const [tab, setTab] = useState<Tab>("workspaces");
  // tick reloads the whole tab (Refresh); decided only recounts the open deletions, so a tab's own
  // outcome note stays on screen.
  const [tick, setTick] = useState(0);
  const [decided, setDecided] = useState(0);
  const awaiting = useAwaitingDeletion(user, true, `${tab}-${tick}-${decided}`);
  const [off, setOff] = useState<string | null>(null);

  useEffect(() => {
    callApi("/api/v1/admin/settings", user.access_token).then((r) => setOff(r.status === 404 || r.status === 503 ? errorText(r) : null));
  }, [user, tick]);

  return (
    <section className="stack" data-testid="console-workspaces">
      <PageHead
        title="Workspaces"
        text="Plans and exceptions set what people and teams may use; Kubernetes enforces them. Volumes are never deleted on their own: they wait here for an admin."
        actions={
          <button className="btn btn-ghost" onClick={() => setTick((t) => t + 1)} data-testid="wsa-refresh">
            <RefreshIcon width={14} height={14} />
            Refresh
          </button>
        }
      />
      {off ? (
        <div className="empty" data-testid="workspaces-off">
          <h2>Workspaces are not available</h2>
          <p className="muted">{off}</p>
        </div>
      ) : (
        <>
          {!!awaiting && tab !== "deletions" && (
            <button className="banner banner-busy" onClick={() => setTab("deletions")} data-testid="wsa-awaiting-banner">
              <AlertIcon />
              <span className="min0">
                <b>
                  {awaiting} {awaiting === 1 ? "deletion waits" : "deletions wait"} for your decision.
                </b>{" "}
                Their volumes are kept until an admin decides.
              </span>
              <span className="banner-link">Review</span>
            </button>
          )}
          <div className="filters">
            <div className="seg" role="group" aria-label="Section">
              {TABS.map(([t, label]) => (
                <button key={t} className={tab === t ? "on" : ""} aria-pressed={tab === t} data-testid={`wsa-tab-${t}`} onClick={() => setTab(t)}>
                  {label}
                  {t === "deletions" && !!awaiting && <span className="count">{awaiting}</span>}
                </button>
              ))}
            </div>
          </div>
          <Fragment key={tick}>
            {tab === "workspaces" && <AllWorkspaces user={user} namespace={namespace} />}
            {tab === "notebooks" && <AllNotebooks user={user} />}
            {tab === "deletions" && <Deletions user={user} onChanged={() => setDecided((d) => d + 1)} />}
            {tab === "plans" && <Plans user={user} />}
            {tab === "exceptions" && <Exceptions user={user} />}
            {tab === "images" && <Images user={user} />}
            {tab === "settings" && <SettingsForm user={user} />}
            {tab === "audit" && <Audit user={user} />}
          </Fragment>
        </>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ workspaces and teams

function AllWorkspaces({ user, namespace }: { user: User; namespace: string }) {
  const { data, error, load } = useLoad(user, "/api/v1/admin/workspaces", (b) => (b as { workspaces: Workspace[] }).workspaces);
  const plans = useLoad(user, "/api/v1/admin/plans", (b) => (b as { plans: WsPlan[] }).plans).data ?? [];
  const [open, setOpen] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", displayName: "", plan: "", lead: "" });
  const o = useOutcome();
  const teamPlans = plans.filter((p) => p.kind === "team");
  const plan = form.plan || String(teamPlans[0]?.id ?? "");

  const create = async (e: FormEvent) => {
    e.preventDefault();
    const r = await sendApi("POST", "/api/v1/admin/workspaces", user.access_token, {
      name: form.name.trim(),
      displayName: form.displayName.trim() || undefined,
      plan: Number(plan),
      lead: form.lead.trim(),
    });
    if (o.check(r, [201], `Team ${form.name} is being made; its namespace and volumes follow within a minute.`)) setForm({ name: "", displayName: "", plan: "", lead: "" });
    await load();
  };
  const setPlan = async (ws: Workspace, id: string) => {
    o.check(await sendApi("PUT", `/api/v1/admin/workspaces/${encodeURIComponent(ws.name)}`, user.access_token, { plan: Number(id) }), [200], `${ws.name} is on a new plan; Kubernetes follows within a minute.`);
    await load();
  };
  const archive = async (ws: Workspace) => {
    const why = window.prompt(`Archive ${ws.name}? Its notebooks stop and access is removed; its volumes are kept and it goes on the Awaiting deletion list. Why?`);
    if (!why?.trim()) return;
    o.check(await sendApi("POST", `/api/v1/admin/workspaces/${encodeURIComponent(ws.name)}/archive`, user.access_token, { reason: why.trim() }), [200], `${ws.name} is archived.`);
    await load();
  };
  const restore = async (ws: Workspace) => {
    o.check(await sendApi("POST", `/api/v1/admin/workspaces/${encodeURIComponent(ws.name)}/restore`, user.access_token), [200], `${ws.name} is back; access returns within a minute.`);
    await load();
  };

  return (
    <div className="stack" data-testid="wsa-workspaces">
      <Card title="New team" icon={<PlusIcon />}>
        <form className="form-grid" onSubmit={create} data-testid="team-form">
          <label className="field">
            Name
            <input data-testid="team-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value.toLowerCase() })} placeholder="fraud-ml" pattern="[a-z][a-z0-9\-]{1,29}" required autoComplete="off" />
            <small>Its namespace is {namespace}-ws-&lt;name&gt;.</small>
          </label>
          <label className="field">
            Display name
            <input data-testid="team-display" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} placeholder="Fraud ML" />
          </label>
          <label className="field">
            Plan
            <select data-testid="team-plan" value={plan} onChange={(e) => setForm({ ...form, plan: e.target.value })}>
              {teamPlans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Lead (Catalyx user name)
            <input data-testid="team-lead" value={form.lead} onChange={(e) => setForm({ ...form, lead: e.target.value })} required autoComplete="off" />
            <small>The lead adds the other members.</small>
          </label>
          <div className="form-actions span-2">
            <button className="btn btn-primary" type="submit" data-testid="team-submit" disabled={!plan}>
              Create team
            </button>
          </div>
        </form>
      </Card>
      {o.view}
      {error && <p className="error">{error}</p>}
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>Workspace</th>
              <th>Plan</th>
              <th>State</th>
              <th>People</th>
              <th className="cell-action">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data?.length === 0 && (
              <tr>
                <td colSpan={5} className="tbl-empty muted">
                  No workspaces yet. Each person's is made on their first visit to Workspaces.
                </td>
              </tr>
            )}
            {data?.map((ws) => (
              <Fragment key={ws.name}>
                <tr data-testid={`wsa-row-${ws.name}`}>
                  <td>
                    <div className="min0">
                      <b>{ws.displayName}</b>
                      <small className="block">
                        {ws.kind === "personal" ? `Personal · ${ws.owner ?? ""}` : "Team"} · <code>{ws.namespace}</code>
                      </small>
                    </div>
                  </td>
                  <td>
                    <select className="cell-select" aria-label={`Plan of ${ws.name}`} data-testid={`wsa-plan-${ws.name}`} value={plans.find((p) => p.name === ws.plan)?.id ?? ""} onChange={(e) => setPlan(ws, e.target.value)}>
                      {plans
                        .filter((p) => p.kind === ws.kind)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                    </select>
                  </td>
                  <td>
                    <WorkspaceState ws={ws} />
                    {ws.stateReason && <small className="block">{ws.stateReason}</small>}
                    {!!ws.awaitingDeletion && <small className="block warn-text">awaiting deletion</small>}
                  </td>
                  <td className="nowrap">{ws.members?.filter((m) => m.state === "active").length ?? 0}</td>
                  <td className="cell-action">
                    <div className="row-actions">
                      <button className="btn btn-ghost btn-sm" aria-expanded={open === ws.name} data-testid={`wsa-open-${ws.name}`} onClick={() => setOpen(open === ws.name ? null : ws.name)}>
                        {open === ws.name ? "Close" : "Details"}
                      </button>
                      {ws.state === "archived" ? (
                        <button className="btn btn-ghost btn-sm" data-testid={`wsa-restore-${ws.name}`} onClick={() => restore(ws)}>
                          Restore
                        </button>
                      ) : (
                        <button className="btn btn-ghost btn-sm danger" data-testid={`wsa-archive-${ws.name}`} onClick={() => archive(ws)}>
                          Archive
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
                {open === ws.name && (
                  <tr className="detail">
                    <td colSpan={5}>
                      <div className="grid-2">
                        <Card title="Use">
                          <QuotaUsage quota={ws.quota} />
                        </Card>
                        {ws.kind === "team" ? (
                          <Members user={user} ws={ws.name} canManage canAsk={false} />
                        ) : (
                          <Card title="Owner">
                            <p className="muted small">
                              {ws.owner}: home volume <code>{ws.members?.[0]?.homePvc}</code>
                            </p>
                          </Card>
                        )}
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ notebooks

function AllNotebooks({ user }: { user: User }) {
  const { data, error, load } = useLoad(user, "/api/v1/admin/notebooks", (b) => (b as { notebooks: WsNotebook[] }).notebooks);
  const o = useOutcome();
  const path = (nb: WsNotebook) => `/api/v1/admin/notebooks/${encodeURIComponent(nb.namespace)}/${encodeURIComponent(nb.name)}`;
  const stop = async (nb: WsNotebook) => {
    o.check(await sendApi("POST", `${path(nb)}/stop`, user.access_token), [200], `${nb.name} is stopping; its files stay.`);
    await load();
  };
  const remove = async (nb: WsNotebook) => {
    if (!window.confirm(`Delete the notebook ${nb.name} in ${nb.workspace}? Its owner's files stay in their volumes.`)) return;
    o.check(await sendApi("DELETE", path(nb), user.access_token), [204], `${nb.name} is deleted; its owner's files stay.`);
    await load();
  };
  return (
    <div className="stack" data-testid="wsa-notebooks">
      {o.view}
      {error && <p className="error">{error}</p>}
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>Notebook</th>
              <th>Workspace</th>
              <th>Owner</th>
              <th>Size</th>
              <th>Status</th>
              <th className="cell-action">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data?.length === 0 && (
              <tr>
                <td colSpan={6} className="tbl-empty muted">
                  No notebooks.
                </td>
              </tr>
            )}
            {data?.map((nb) => (
              <tr key={`${nb.namespace}/${nb.name}`} data-testid={`wsa-nb-${nb.name}`}>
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
                <td>{nb.workspace}</td>
                <td className="nowrap">{nb.owner ?? "—"}</td>
                <td className="nowrap">{notebookSize(nb)}</td>
                <td>
                  <NotebookStatus nb={nb} />
                </td>
                <td className="cell-action">
                  <div className="row-actions">
                    {nb.status !== "stopped" && nb.status !== "stopping" && (
                      <button className="btn btn-ghost btn-sm" onClick={() => stop(nb)} data-testid={`wsa-nb-stop-${nb.name}`}>
                        Stop
                      </button>
                    )}
                    <button className="btn btn-ghost btn-sm danger" onClick={() => remove(nb)} data-testid={`wsa-nb-delete-${nb.name}`}>
                      Delete
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ awaiting deletion

const WHY: Record<string, string> = {
  "user-disabled": "Its person is disabled in Keycloak",
  "user-deleted": "Its person is deleted in Keycloak",
  "left-team": "Its person left the team",
  "team-archived": "The team is archived",
  requested: "Asked for",
};
const DECIDED: Record<WsDeletion["state"], ReactNode> = {
  pending: <StatePill tone="busy">Waiting</StatePill>,
  approved: <StatePill tone="bad">Approved: being deleted</StatePill>,
  deleted: <StatePill tone="idle">Deleted</StatePill>,
  kept: <StatePill tone="ok">Kept</StatePill>,
  cancelled: <StatePill tone="ok">Cancelled: back in use</StatePill>,
};

function Deletions({ user, onChanged }: { user: User; onChanged: () => void }) {
  const [all, setAll] = useState(false);
  const { data, error, load } = useLoad(user, `/api/v1/admin/deletions${all ? "?all=true" : ""}`, (b) => b as { deletions: WsDeletion[]; fourEyes: boolean });
  const [deciding, setDeciding] = useState<{ id: number; approve: boolean } | null>(null);
  const [form, setForm] = useState({ confirm: "", reason: "" });
  const o = useOutcome();

  const decide = async (e: FormEvent, d: WsDeletion) => {
    e.preventDefault();
    const approve = deciding?.approve;
    const r = approve
      ? await sendApi("POST", `/api/v1/admin/deletions/${d.id}/delete`, user.access_token, { confirm: form.confirm.trim(), reason: form.reason.trim() })
      : await sendApi("POST", `/api/v1/admin/deletions/${d.id}/keep`, user.access_token, { reason: form.reason.trim() });
    const note = approve ? ((r.body as { note?: string } | null)?.note ?? "Approved.") : "Kept: nothing is deleted.";
    if (o.check(r, [200], note)) {
      setDeciding(null);
      setForm({ confirm: "", reason: "" });
    }
    await load();
    onChanged();
  };

  return (
    <div className="stack" data-testid="wsa-deletions">
      <div className="filters">
        <label className="choice">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} data-testid="wsa-deletions-all" />
          Show decided ones too
        </label>
        {data?.fourEyes && <Tag>Four eyes: two admins approve each deletion</Tag>}
      </div>
      {o.view}
      {error && <p className="error">{error}</p>}
      {data?.deletions.length === 0 && <p className="muted">Nothing waits for a decision.</p>}
      {data?.deletions.map((d) => {
        const open = d.state === "pending";
        const what = d.kind === "workspace" ? `Workspace ${d.workspace}` : `${d.personName}'s home volume in ${d.workspace}`;
        return (
          <article className="card" key={d.id} data-testid={`deletion-${d.id}`}>
            <div className="card-head">
              <div className="card-title">
                <h3>{what}</h3>
              </div>
              {DECIDED[d.state]}
            </div>
            <div className="card-body stack">
              <dl className="props">
                <dt>Why</dt>
                <dd>
                  {WHY[d.reason] ?? d.reason}
                  {d.note && <>: {d.note}</>}
                </dd>
                <dt>Asked</dt>
                <dd>
                  {when(d.requestedAt)} by {d.requestedBy}
                </dd>
                {d.volumes && (
                  <>
                    <dt>Volumes</dt>
                    <dd data-testid={`deletion-volumes-${d.id}`}>
                      {d.volumes.length === 0 ? "none left" : d.volumes.map((v) => `${v.name} (${v.size})`).join(", ")}
                      {d.kind === "workspace" && " and the namespace with everything in it"}
                    </dd>
                  </>
                )}
                {d.firstApprover && (
                  <>
                    <dt>Approved by</dt>
                    <dd>{d.firstApprover}; a second admin must approve too</dd>
                  </>
                )}
                {d.decidedBy && (
                  <>
                    <dt>Decided</dt>
                    <dd>
                      {when(d.decidedAt)} by {d.decidedBy}: {d.decisionReason}
                    </dd>
                  </>
                )}
              </dl>
              {open && deciding?.id !== d.id && (
                <div className="form-actions">
                  <button className="btn btn-ghost btn-sm" data-testid={`deletion-keep-${d.id}`} onClick={() => setDeciding({ id: d.id, approve: false })}>
                    Keep
                  </button>
                  <button className="btn btn-ghost btn-sm danger" data-testid={`deletion-delete-${d.id}`} onClick={() => setDeciding({ id: d.id, approve: true })}>
                    Delete permanently
                  </button>
                </div>
              )}
              {open && deciding?.id === d.id && (
                <form className="form-grid" onSubmit={(e) => decide(e, d)} data-testid={`deletion-form-${d.id}`}>
                  {deciding.approve && (
                    <label className="field">
                      Type {d.workspace} to confirm
                      <input value={form.confirm} onChange={(e) => setForm({ ...form, confirm: e.target.value })} required autoComplete="off" data-testid={`deletion-confirm-${d.id}`} />
                      <small>The data cannot be brought back from Catalyx; only the platform's backups have it.</small>
                    </label>
                  )}
                  <label className={`field ${deciding.approve ? "span-2" : "span-all"}`}>
                    Reason
                    <input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} required data-testid={`deletion-reason-${d.id}`} />
                  </label>
                  <div className="form-actions span-all">
                    <button className={`btn ${deciding.approve ? "btn-primary" : "btn-ghost"}`} type="submit" data-testid={`deletion-submit-${d.id}`}>
                      {deciding.approve ? "Delete permanently" : "Keep it"}
                    </button>
                    <button className="btn btn-ghost" type="button" onClick={() => setDeciding(null)}>
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </div>
          </article>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------ plans and exceptions

const FIELDS: { key: keyof WsLimits; label: string; kind: "count" | "cpu" | "size"; team?: boolean; hint?: string }[] = [
  { key: "notebooksPerPerson", label: "Notebooks a person", kind: "count" },
  { key: "runningPerPerson", label: "Running at once a person", kind: "count" },
  { key: "cpuPerNotebook", label: "CPU a notebook", kind: "cpu", hint: "2 or 500m" },
  { key: "memoryPerNotebook", label: "Memory a notebook", kind: "size", hint: "8Gi" },
  { key: "gpuPerNotebook", label: "GPUs a notebook", kind: "count" },
  { key: "homeSize", label: "Home volume a person", kind: "size", hint: "grows, never shrinks" },
  { key: "sharedSize", label: "Team volume", kind: "size", team: true, hint: "0 = none" },
  { key: "totalCpu", label: "CPU in all", kind: "cpu", team: true },
  { key: "totalMemory", label: "Memory in all", kind: "size", team: true },
  { key: "totalGpu", label: "GPUs in all", kind: "count", team: true },
  { key: "totalNotebooks", label: "Notebooks in all", kind: "count", team: true },
];

/** The limit fields; with `partial`, an empty field means "as the plan". */
function LimitFields(props: { value: WsLimitsPatch; onChange: (v: WsLimitsPatch) => void; images: WsImage[]; partial?: boolean; personOnly?: boolean; testId: string }) {
  const { value, onChange, partial } = props;
  const set = (k: keyof WsLimits, raw: string) => {
    const next = { ...value } as Record<string, unknown>;
    const f = FIELDS.find((x) => x.key === k);
    if (partial && raw.trim() === "") delete next[k];
    else next[k] = f?.kind === "count" ? Number(raw) : raw.trim();
    onChange(next as WsLimitsPatch);
  };
  const imgs = value.images;
  const toggle = (key: string) => {
    const cur = imgs ?? [];
    const next = cur.includes(key) ? cur.filter((i) => i !== key) : [...cur, key];
    onChange({ ...value, images: partial && next.length === 0 ? undefined : next });
  };
  return (
    <>
      {FIELDS.filter((f) => !(props.personOnly && f.team)).map((f) => (
        <label className="field" key={f.key}>
          {f.label}
          <input
            data-testid={`${props.testId}-${f.key}`}
            value={value[f.key] === undefined ? "" : String(value[f.key])}
            onChange={(e) => set(f.key, e.target.value)}
            inputMode={f.kind === "count" ? "numeric" : undefined}
            placeholder={partial ? "as the plan" : undefined}
            required={!partial}
          />
          {f.hint && <small>{f.hint}</small>}
        </label>
      ))}
      <fieldset className="field span-all choices">
        <legend>Images{partial ? " (none ticked: as the plan)" : ""}</legend>
        <div className="choice-list">
          {props.images.map((i) => (
            <label key={i.key} className="choice">
              <input type="checkbox" checked={imgs?.includes(i.key) ?? false} onChange={() => toggle(i.key)} data-testid={`${props.testId}-image-${i.key}`} />
              {i.name}
              {!i.enabled && <small className="muted">(off)</small>}
            </label>
          ))}
        </div>
      </fieldset>
    </>
  );
}

function limitsText(l: WsLimitsPatch): string {
  const parts: string[] = [];
  for (const f of FIELDS) if (l[f.key] !== undefined) parts.push(`${f.label}: ${l[f.key]}`);
  if (l.images) parts.push(`images: ${l.images.join(", ")}`);
  return parts.join(" · ");
}

function Plans({ user }: { user: User }) {
  const { data, error, load } = useLoad(user, "/api/v1/admin/plans", (b) => (b as { plans: WsPlan[] }).plans);
  const images = useLoad(user, "/api/v1/admin/images", (b) => (b as { images: WsImage[] }).images).data ?? [];
  const [edit, setEdit] = useState<{ id: number | null; name: string; kind: "personal" | "team"; limits: WsLimitsPatch } | null>(null);
  const o = useOutcome();

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!edit) return;
    const body = { name: edit.name, kind: edit.kind, limits: edit.limits };
    const r = edit.id === null ? await sendApi("POST", "/api/v1/admin/plans", user.access_token, body) : await sendApi("PUT", `/api/v1/admin/plans/${edit.id}`, user.access_token, { name: edit.name, limits: edit.limits });
    if (o.check(r, [200, 201], `Plan ${edit.name} saved; its workspaces follow within a minute. Volumes grow, never shrink.`)) setEdit(null);
    await load();
  };
  const remove = async (p: WsPlan) => {
    if (!window.confirm(`Delete the plan ${p.name}? Only a plan no workspace uses can be deleted.`)) return;
    o.check(await sendApi("DELETE", `/api/v1/admin/plans/${p.id}`, user.access_token), [204], `Plan ${p.name} deleted.`);
    await load();
  };

  return (
    <div className="stack" data-testid="wsa-plans">
      {o.view}
      {error && <p className="error">{error}</p>}
      {edit ? (
        <Card title={edit.id === null ? "New plan" : `Plan ${edit.name}`}>
          <form className="form-grid" onSubmit={save} data-testid="plan-form">
            <label className="field">
              Name
              <input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required data-testid="plan-name" />
            </label>
            <label className="field">
              For
              <select value={edit.kind} disabled={edit.id !== null} onChange={(e) => setEdit({ ...edit, kind: e.target.value as "personal" | "team" })} data-testid="plan-kind">
                <option value="team">Teams</option>
                <option value="personal">Personal workspaces</option>
              </select>
            </label>
            <span />
            <LimitFields value={edit.limits} onChange={(l) => setEdit({ ...edit, limits: l })} images={images} testId="plan" />
            <div className="form-actions span-all">
              <button className="btn btn-primary" type="submit" data-testid="plan-save">
                Save plan
              </button>
              <button className="btn btn-ghost" type="button" onClick={() => setEdit(null)}>
                Cancel
              </button>
            </div>
          </form>
        </Card>
      ) : (
        <div className="form-actions">
          <button
            className="btn btn-primary"
            data-testid="plan-new"
            onClick={() => data?.[0] && setEdit({ id: null, name: "", kind: "team", limits: { ...data.find((p) => p.kind === "team")?.limits } })}
          >
            <PlusIcon width={15} height={15} />
            New plan
          </button>
        </div>
      )}
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>Plan</th>
              <th>A notebook</th>
              <th>A person</th>
              <th>In all</th>
              <th>Volumes</th>
              <th className="cell-action">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data?.map((p) => (
              <tr key={p.id} data-testid={`plan-row-${p.id}`}>
                <td>
                  <div className="min0">
                    <b>{p.name}</b>
                    <small className="block">{p.kind === "team" ? "Teams" : "Personal"}</small>
                  </div>
                </td>
                <td className="nowrap">
                  {p.limits.cpuPerNotebook} CPU, {p.limits.memoryPerNotebook}
                  {p.limits.gpuPerNotebook > 0 ? `, ${p.limits.gpuPerNotebook} GPU` : ""}
                </td>
                <td className="nowrap">
                  {p.limits.notebooksPerPerson} notebooks, {p.limits.runningPerPerson} running
                </td>
                <td className="nowrap">
                  {p.limits.totalCpu} CPU, {p.limits.totalMemory}
                  {p.limits.totalGpu > 0 ? `, ${p.limits.totalGpu} GPU` : ""}, {p.limits.totalNotebooks} notebooks
                </td>
                <td className="nowrap">
                  home {p.limits.homeSize}
                  {p.kind === "team" ? `, team ${p.limits.sharedSize}` : ""}
                </td>
                <td className="cell-action">
                  <div className="row-actions">
                    <button className="btn btn-ghost btn-sm" data-testid={`plan-edit-${p.id}`} onClick={() => setEdit({ id: p.id, name: p.name, kind: p.kind, limits: { ...p.limits } })}>
                      Edit
                    </button>
                    <button className="btn btn-ghost btn-sm danger" data-testid={`plan-delete-${p.id}`} onClick={() => remove(p)}>
                      Delete
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Exceptions({ user }: { user: User }) {
  const { data, error, load } = useLoad(user, "/api/v1/admin/exceptions", (b) => (b as { exceptions: WsException[] }).exceptions);
  const spaces = useLoad(user, "/api/v1/admin/workspaces", (b) => (b as { workspaces: Workspace[] }).workspaces).data ?? [];
  const images = useLoad(user, "/api/v1/admin/images", (b) => (b as { images: WsImage[] }).images).data ?? [];
  const [form, setForm] = useState<{ workspace: string; person: string; limits: WsLimitsPatch; reason: string; until: string }>({ workspace: "", person: "", limits: {}, reason: "", until: "" });
  const o = useOutcome();
  const ws = spaces.find((w) => w.name === form.workspace);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const r = await sendApi("PUT", "/api/v1/admin/exceptions", user.access_token, {
      workspace: form.workspace,
      person: form.person || undefined,
      limits: form.limits,
      reason: form.reason.trim(),
      until: form.until ? new Date(`${form.until}T23:59:59`).toISOString() : undefined,
    });
    if (o.check(r, [200], `Exception saved for ${form.person || form.workspace}; Kubernetes follows within a minute.`)) setForm({ workspace: "", person: "", limits: {}, reason: "", until: "" });
    await load();
  };
  const remove = async (x: WsException) => {
    if (!window.confirm(`Remove this exception of ${x.personName ?? x.workspace}? The plan's limits apply again.`)) return;
    o.check(await sendApi("DELETE", `/api/v1/admin/exceptions/${x.id}`, user.access_token), [204], "Exception removed.");
    await load();
  };

  return (
    <div className="stack" data-testid="wsa-exceptions">
      <Card title="New exception" icon={<PlusIcon />}>
        <form className="form-grid" onSubmit={save} data-testid="exception-form">
          <label className="field">
            Workspace
            <select value={form.workspace} onChange={(e) => setForm({ ...form, workspace: e.target.value, person: "" })} required data-testid="exception-workspace">
              <option value="">Choose…</option>
              {spaces.map((w) => (
                <option key={w.name} value={w.name}>
                  {w.kind === "personal" ? `${w.owner} (personal)` : w.displayName}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Person
            <select value={form.person} onChange={(e) => setForm({ ...form, person: e.target.value })} disabled={ws?.kind !== "team"} data-testid="exception-person">
              <option value="">The whole workspace</option>
              {ws?.members
                ?.filter((m) => m.state === "active")
                .map((m) => (
                  <option key={m.personSub} value={m.username}>
                    {m.username}
                  </option>
                ))}
            </select>
            <small>A person's exception sets only their own limits.</small>
          </label>
          <label className="field">
            Until
            <input type="date" value={form.until} onChange={(e) => setForm({ ...form, until: e.target.value })} data-testid="exception-until" />
            <small>Empty: until removed.</small>
          </label>
          <LimitFields value={form.limits} onChange={(l) => setForm({ ...form, limits: l })} images={images} partial personOnly={!!form.person} testId="exception" />
          <label className="field span-all">
            Reason
            <input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="Fine-tuning for the churn project, until the end of the quarter" required data-testid="exception-reason" />
          </label>
          <div className="form-actions span-all">
            <button className="btn btn-primary" type="submit" data-testid="exception-save" disabled={Object.keys(form.limits).length === 0}>
              Save exception
            </button>
          </div>
        </form>
      </Card>
      {o.view}
      {error && <p className="error">{error}</p>}
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>For</th>
              <th>Limits</th>
              <th>Reason</th>
              <th>Until</th>
              <th className="cell-action">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data?.length === 0 && (
              <tr>
                <td colSpan={5} className="tbl-empty muted">
                  No exceptions: every workspace follows its plan.
                </td>
              </tr>
            )}
            {data?.map((x) => (
              <tr key={x.id} data-testid={`exception-row-${x.id}`}>
                <td>
                  <div className="min0">
                    <b>{x.personName ?? "Whole workspace"}</b>
                    <small className="block">{x.workspace}</small>
                  </div>
                </td>
                <td>{limitsText(x.limits)}</td>
                <td>
                  {x.reason}
                  <small className="block">by {x.setBy}</small>
                </td>
                <td className="nowrap">{x.until ? when(x.until) : "Until removed"}</td>
                <td className="cell-action">
                  <button className="btn btn-ghost btn-sm danger" onClick={() => remove(x)} data-testid={`exception-delete-${x.id}`}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ images, settings, audit

function Images({ user }: { user: User }) {
  const { data, error, load } = useLoad(user, "/api/v1/admin/images", (b) => (b as { images: WsImage[] }).images);
  const empty = { key: "", name: "", kind: "jupyter" as WsImage["kind"], image: "", enabled: true, sort: 100 };
  const [form, setForm] = useState<WsImage>(empty);
  const o = useOutcome();

  const put = async (i: WsImage, text: string) => {
    const ok = o.check(await sendApi("PUT", `/api/v1/admin/images/${encodeURIComponent(i.key)}`, user.access_token, { name: i.name, kind: i.kind, image: i.image, enabled: i.enabled, sort: i.sort }), [200], text);
    await load();
    return ok;
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (await put({ ...form, key: form.key.trim(), image: form.image.trim() }, `Image ${form.key} saved; plans offer it once you tick it there.`)) setForm(empty);
  };

  return (
    <div className="stack" data-testid="wsa-images">
      <Card title="Add or change an image" icon={<PlusIcon />}>
        <form className="form-grid" onSubmit={save} data-testid="image-form">
          <label className="field">
            Key
            <input value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value.toLowerCase() })} pattern="[a-z][a-z0-9\-]{1,39}" required placeholder="jupyter-tf" data-testid="image-key" />
          </label>
          <label className="field">
            Name
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required placeholder="JupyterLab TensorFlow" data-testid="image-name" />
          </label>
          <label className="field">
            Tool
            <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as WsImage["kind"] })} data-testid="image-kind">
              <option value="jupyter">JupyterLab</option>
              <option value="vscode">VS Code</option>
            </select>
          </label>
          <label className="field span-2">
            Image
            <input value={form.image} onChange={(e) => setForm({ ...form, image: e.target.value })} required placeholder="registry/name:tag or …@sha256:…" data-testid="image-ref" />
            <small>A digest (@sha256:…) never changes under you; a tag can.</small>
          </label>
          <label className="field">
            Order
            <input value={form.sort} inputMode="numeric" onChange={(e) => setForm({ ...form, sort: Number(e.target.value) || 0 })} data-testid="image-sort" />
          </label>
          <div className="form-actions span-all">
            <button className="btn btn-primary" type="submit" data-testid="image-save">
              Save image
            </button>
          </div>
        </form>
      </Card>
      {o.view}
      {error && <p className="error">{error}</p>}
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>Image</th>
              <th>Reference</th>
              <th>Offered</th>
              <th className="cell-action">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data?.map((i) => (
              <tr key={i.key} data-testid={`image-row-${i.key}`}>
                <td>
                  <div className="cell-main">
                    <span className="kind-icon">
                      <ToolIcon kind={i.kind} />
                    </span>
                    <div className="min0">
                      <b>{i.name}</b>
                      <small>
                        {i.key} · {toolName(i.kind)}
                      </small>
                    </div>
                  </div>
                </td>
                <td>
                  <code className="repo">{i.image}</code>
                </td>
                <td>{i.enabled ? <StatePill tone="ok">On</StatePill> : <StatePill tone="idle">Off</StatePill>}</td>
                <td className="cell-action">
                  <div className="row-actions">
                    <button className="btn btn-ghost btn-sm" onClick={() => setForm(i)} data-testid={`image-edit-${i.key}`}>
                      Edit
                    </button>
                    <button className="btn btn-ghost btn-sm" onClick={() => put({ ...i, enabled: !i.enabled }, `${i.name} is ${i.enabled ? "off: no new notebooks with it" : "on"}.`)} data-testid={`image-toggle-${i.key}`}>
                      {i.enabled ? "Turn off" : "Turn on"}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SettingsForm({ user }: { user: User }) {
  const { data, error } = useLoad(user, "/api/v1/admin/settings", (b) => b as WsSettings);
  const [form, setForm] = useState<WsSettings | null>(null);
  const o = useOutcome();
  useEffect(() => {
    if (data) setForm(data);
  }, [data]);
  if (!form) return <div data-testid="wsa-settings">{error ? <p className="error">{error}</p> : <div className="placeholder">Loading…</div>}</div>;
  const ov = (k: keyof WsSettings["quotaOverhead"], v: string) => setForm({ ...form, quotaOverhead: { ...form.quotaOverhead, [k]: k === "volumes" ? Number(v) || 0 : v } });

  const save = async (e: FormEvent) => {
    e.preventDefault();
    o.check(await sendApi("PUT", "/api/v1/admin/settings", user.access_token, form), [200], "Settings saved. Storage classes apply to volumes made from now on.");
  };
  return (
    <div className="stack" data-testid="wsa-settings">
    <Card title="Settings">
      <form className="form-grid" onSubmit={save} data-testid="settings-form">
        <label className="choice span-all">
          <input type="checkbox" checked={form.fourEyes} onChange={(e) => setForm({ ...form, fourEyes: e.target.checked })} data-testid="settings-four-eyes" />
          Four eyes: a deletion needs two different admins
        </label>
        <label className="field">
          Home volumes' StorageClass
          <input value={form.homeStorageClass} onChange={(e) => setForm({ ...form, homeStorageClass: e.target.value })} placeholder="the cluster's default" data-testid="settings-home-class" />
        </label>
        <label className="field">
          Team volumes' StorageClass
          <input value={form.sharedStorageClass} onChange={(e) => setForm({ ...form, sharedStorageClass: e.target.value })} placeholder="the cluster's default" data-testid="settings-shared-class" />
        </label>
        <label className="field">
          Team volumes' access
          <select value={form.sharedAccessMode} onChange={(e) => setForm({ ...form, sharedAccessMode: e.target.value as WsSettings["sharedAccessMode"] })} data-testid="settings-shared-mode">
            <option value="ReadWriteOnce">ReadWriteOnce: one node</option>
            <option value="ReadWriteMany">ReadWriteMany: any node (needs a storage that offers it)</option>
          </select>
          <small>With ReadWriteOnce, a team's notebooks share one node.</small>
        </label>
        <fieldset className="field span-all choices">
          <legend>Room in each quota beyond the plan (Kubeflow's own pods, small jobs)</legend>
          <div className="form-grid">
            <label className="field">
              CPU
              <input value={form.quotaOverhead.cpu} onChange={(e) => ov("cpu", e.target.value)} data-testid="settings-ov-cpu" />
            </label>
            <label className="field">
              Memory
              <input value={form.quotaOverhead.memory} onChange={(e) => ov("memory", e.target.value)} data-testid="settings-ov-memory" />
            </label>
            <label className="field">
              Storage
              <input value={form.quotaOverhead.storage} onChange={(e) => ov("storage", e.target.value)} data-testid="settings-ov-storage" />
            </label>
            <label className="field">
              Volumes
              <input value={form.quotaOverhead.volumes} inputMode="numeric" onChange={(e) => ov("volumes", e.target.value)} data-testid="settings-ov-volumes" />
            </label>
          </div>
        </fieldset>
        <div className="form-actions span-all">
          <button className="btn btn-primary" type="submit" data-testid="settings-save">
            Save settings
          </button>
          {o.view}
        </div>
      </form>
    </Card>
    </div>
  );
}

function Audit({ user }: { user: User }) {
  const [entries, setEntries] = useState<WsAuditEntry[]>([]);
  const [more, setMore] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const page = useCallback(
    async (before?: number) => {
      const r = await callApi(`/api/v1/admin/audit?limit=50${before ? `&before=${before}` : ""}`, user.access_token);
      if (r.status !== 200) return setError(errorText(r));
      const got = (r.body as { entries: WsAuditEntry[] }).entries;
      setEntries((e) => (before ? [...e, ...got] : got));
      setMore(got.length === 50);
    },
    [user],
  );
  useEffect(() => {
    page();
  }, [page]);
  return (
    <div className="stack" data-testid="wsa-audit">
      {error && <p className="error">{error}</p>}
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>When</th>
              <th>Who</th>
              <th>What</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {entries.length === 0 && (
              <tr>
                <td colSpan={4} className="tbl-empty muted">
                  Nothing yet.
                </td>
              </tr>
            )}
            {entries.map((a) => (
              <tr key={a.id}>
                <td className="nowrap">{when(a.at)}</td>
                <td className="nowrap">{a.actor}</td>
                <td>
                  <b>{a.action}</b>
                  <small className="block">{a.target}</small>
                </td>
                <td>
                  <code className="repo">{JSON.stringify(a.detail)}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {more && entries.length > 0 && (
        <div className="form-actions">
          <button className="btn btn-ghost" onClick={() => page(entries[entries.length - 1].id)} data-testid="audit-more">
            Older
          </button>
        </div>
      )}
    </div>
  );
}

