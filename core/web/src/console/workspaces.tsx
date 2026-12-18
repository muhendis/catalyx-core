// Console → Workspaces → Workspaces: every personal and team workspace in one dense table; a row opens
// into the workspace's detail (use, notebooks, people, recent changes). A new team is a form on demand.
import { Fragment, useEffect, useState, type FormEvent } from "react";
import type { User } from "oidc-client-ts";
import { quantity, sendApi, type Workspace, type WsAuditEntry, type WsNotebook, type WsPlan, type WsQuota } from "../api";
import { AlertIcon, ArrowRightIcon, ChevronIcon, HistoryIcon, NotebookIcon, PlusIcon, UserIcon, UsersIcon, ActivityIcon } from "../icons";
import { rowToggle, Banner, Card, FormPanel, KeyValue, ListBar, ListFoot, Meter, NoMatches, SortTh, by, useList, type ListFilter } from "../ui";
import { Members, NotebookStatus, QuotaUsage, ToolIcon, WorkspaceState, notebookRank, notebookSize, personName, toolName, when } from "../workspaces";
import { LoadError, useLoad, useOutcome } from "./shared";

type Kind = "all" | "team" | "personal";
type Sort = "name" | "plan" | "state" | "people" | "fullest";
const KINDS: ListFilter<Workspace, Kind>[] = [
  { value: "all", label: "All", test: () => true },
  { value: "team", label: "Teams", test: (w) => w.kind === "team" },
  { value: "personal", label: "Personal", test: (w) => w.kind === "personal" },
];

/** The fullest part of a workspace's quota: [percent, what], or null when there is no quota yet. */
function peak(quota: WsQuota | null | undefined): [number, string] | null {
  const rows: [string, string][] = [
    ["CPU", "requests.cpu"],
    ["memory", "requests.memory"],
    ["GPU", "requests.nvidia.com/gpu"],
    ["storage", "requests.storage"],
    ["notebooks", "count/notebooks.kubeflow.org"],
  ];
  let top: [number, string] | null = null;
  for (const [label, key] of rows) {
    const hard = quantity(quota?.hard?.[key]);
    if (!(hard > 0)) continue;
    const pct = Math.round((quantity(quota?.used?.[key] ?? "0") / hard) * 100);
    if (!top || pct > top[0]) top = [pct, label];
  }
  return top;
}

const people = (ws: Workspace) => ws.members?.filter((m) => m.state === "active").length ?? 0;

/** What an admin has to look at first: failed, then a deletion that waits, then on its way; archived last. */
const STATE_RANK: Record<Workspace["state"], number> = { failed: 0, deleting: 2, creating: 2, ready: 3, archived: 4, deleted: 5 };
const rank = (ws: Workspace) => (ws.state !== "failed" && ws.awaitingDeletion ? 1 : (STATE_RANK[ws.state] ?? 3));
const SORTS: Record<Sort, (a: Workspace, b: Workspace) => number> = {
  name: by.text((w) => w.displayName),
  plan: by.text((w) => w.plan),
  state: by.num(rank),
  people: by.desc(by.num(people)),
  fullest: by.desc(by.num((w) => peak(w.quota)?.[0] ?? -1)),
};
/** Within the same state: teams before personal workspaces, then the fullest. */
const ORDER = by.all<Workspace>(SORTS.state, by.num((w) => (w.kind === "team" ? 0 : 1)), SORTS.fullest, SORTS.name);

export function AllWorkspaces(props: { user: User; namespace: string; onCount: (n: number) => void; onOpenDeletions: () => void }) {
  const { user, namespace } = props;
  const { data, error, load } = useLoad(user, "/api/v1/admin/workspaces", (b) => (b as { workspaces: Workspace[] }).workspaces);
  const plans = useLoad(user, "/api/v1/admin/plans", (b) => (b as { plans: WsPlan[] }).plans).data ?? [];
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const rows = useList<Workspace, Kind, Sort>(data, {
    key: (w) => w.name,
    text: (w) => [w.name, w.displayName, w.owner, w.namespace, w.plan, w.state, w.stateReason],
    filters: KINDS,
    order: ORDER,
    sorts: SORTS,
  });
  const [form, setForm] = useState({ name: "", displayName: "", plan: "", lead: "" });
  const o = useOutcome();
  const teamPlans = plans.filter((p) => p.kind === "team");
  const plan = form.plan || String(teamPlans[0]?.id ?? "");
  const { onCount } = props;
  useEffect(() => {
    if (data) onCount(data.length);
  }, [data]);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    const r = await sendApi("POST", "/api/v1/admin/workspaces", user.access_token, {
      name: form.name.trim(),
      displayName: form.displayName.trim() || undefined,
      plan: Number(plan),
      lead: form.lead.trim(),
    });
    if (o.check(r, [201], `Team ${form.name} is being made; its namespace and volumes follow within a minute.`)) {
      rows.reset();
      rows.keep(form.name.trim());
      setForm({ name: "", displayName: "", plan: "", lead: "" });
      setAdding(false);
    }
    await load();
  };
  const setPlan = async (ws: Workspace, id: string) => {
    o.check(await sendApi("PUT", `/api/v1/admin/workspaces/${encodeURIComponent(ws.name)}`, user.access_token, { plan: Number(id) }), [200], `${ws.name} is on a new plan; Kubernetes follows within a minute.`);
    rows.keep(ws.name);
    await load();
  };
  const archive = async (ws: Workspace) => {
    const why = window.prompt(`Archive ${ws.name}? Its notebooks stop and access is removed; its volumes are kept and it goes on the Awaiting deletion list. Why?`);
    if (!why?.trim()) return;
    o.check(await sendApi("POST", `/api/v1/admin/workspaces/${encodeURIComponent(ws.name)}/archive`, user.access_token, { reason: why.trim() }), [200], `${ws.name} is archived.`);
    rows.keep(ws.name);
    await load();
  };
  const restore = async (ws: Workspace) => {
    o.check(await sendApi("POST", `/api/v1/admin/workspaces/${encodeURIComponent(ws.name)}/restore`, user.access_token), [200], `${ws.name} is back; access returns within a minute.`);
    rows.keep(ws.name);
    await load();
  };

  return (
    <div className="stack" data-testid="wsa-workspaces">
      <ListBar
        list={rows}
        search="Find a workspace, person or plan"
        searchTestId="wsa-search"
        filterLabel="Kind"
        end={
          <button className="btn btn-primary btn-sm" type="button" aria-expanded={adding} data-testid="team-new" onClick={() => setAdding(!adding)}>
            <PlusIcon width={14} height={14} />
            New team
          </button>
        }
      />

      {adding && (
        <FormPanel title="New team" text="A team gets its own namespace, a shared volume when its plan has one, and a lead who adds the others." onClose={() => setAdding(false)}>
          <form className="form-grid cw-form-4" onSubmit={create} data-testid="team-form">
            <label className="field">
              Name
              <input data-testid="team-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value.toLowerCase() })} placeholder="fraud-ml" pattern="[a-z][a-z0-9\-]{1,29}" required autoComplete="off" autoFocus />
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
            <div className="form-actions span-all">
              <button className="btn btn-primary" type="submit" data-testid="team-submit" disabled={!plan}>
                Create team
              </button>
              <button className="btn btn-ghost" type="button" onClick={() => setAdding(false)}>
                Cancel
              </button>
            </div>
          </form>
        </FormPanel>
      )}
      {o.view}
      <LoadError error={error} />

      <div className="tbl-wrap">
        <table className="tbl cw-tbl">
          <thead>
            <tr>
              <SortTh list={rows} by="name">Workspace</SortTh>
              <SortTh list={rows} by="plan">Plan</SortTh>
              <SortTh list={rows} by="state">State</SortTh>
              <SortTh list={rows} by="people" className="cw-num">People</SortTh>
              <SortTh list={rows} by="fullest">Fullest</SortTh>
              <th className="cell-action">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data?.length === 0 && (
              <tr>
                <td colSpan={6} className="tbl-empty muted">
                  No workspaces yet. Each person's is made on their first visit to Workspaces.
                </td>
              </tr>
            )}
            <NoMatches list={rows} noun="workspaces" colSpan={6} />
            {rows.rows.map((ws) => {
              const top = peak(ws.quota);
              const isOpen = open === ws.name;
              return (
                <Fragment key={ws.name}>
                  <tr data-testid={`wsa-row-${ws.name}`} className={`row-click${isOpen ? " expanded" : ""}`} onClick={rowToggle}>
                    <td className="cw-ws">
                      <div className="cell-main">
                        <span className="kind-icon">{ws.kind === "team" ? <UsersIcon /> : <UserIcon />}</span>
                        <div className="min0">
                          <b className="clip" title={ws.displayName}>
                            {ws.displayName}
                          </b>
                          <small className="clip">
                            {ws.kind === "team" ? "Team" : ws.owner && ws.owner !== ws.displayName ? `Personal · ${ws.owner}` : "Personal"} · <code>{ws.namespace}</code>
                          </small>
                        </div>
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
                    <td className="cw-state">
                      <div className="cw-state-line">
                        <WorkspaceState ws={ws} />
                        {!!ws.awaitingDeletion && <small className="warn-text nowrap">awaiting deletion</small>}
                      </div>
                      {ws.stateReason && (
                        <small className="clip" title={ws.stateReason}>
                          {ws.stateReason}
                        </small>
                      )}
                    </td>
                    <td className="num cw-num">{people(ws)}</td>
                    <td>
                      {top ? (
                        <div className="res">
                          <Meter value={top[0]} warn={top[0] >= 90} />
                          <span className="num small">
                            {top[0]}% <span className="muted">{top[1]}</span>
                          </span>
                        </div>
                      ) : (
                        <span className="subtle">—</span>
                      )}
                    </td>
                    <td className="cell-action">
                      <button className="btn btn-ghost btn-sm cw-toggle" data-row-toggle aria-expanded={isOpen} data-testid={`wsa-open-${ws.name}`} onClick={() => setOpen(isOpen ? null : ws.name)}>
                        {isOpen ? "Close" : "Details"}
                        <ChevronIcon width={13} height={13} />
                      </button>
                    </td>
                  </tr>
                  {isOpen && (
                    <tr className="detail">
                      <td colSpan={6}>
                        <WorkspaceDetail user={user} ws={ws} onArchive={() => archive(ws)} onRestore={() => restore(ws)} onOpenDeletions={props.onOpenDeletions} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <ListFoot list={rows} noun="workspaces" />
    </div>
  );
}

/** One workspace, opened: its facts and the one heavy action, then use and notebooks beside people and recent changes. */
function WorkspaceDetail(props: { user: User; ws: Workspace; onArchive: () => void; onRestore: () => void; onOpenDeletions: () => void }) {
  const { user, ws } = props;
  const notebooks = useLoad(user, "/api/v1/admin/notebooks", (b) => (b as { notebooks: WsNotebook[] }).notebooks.filter((n) => n.namespace === ws.namespace).sort(by.all(by.num(notebookRank), by.text((n) => n.name))));
  const history = useLoad(user, "/api/v1/admin/audit?limit=100", (b) => (b as { entries: WsAuditEntry[] }).entries.filter((a) => a.target === ws.name).slice(0, 6));
  const owner = ws.members?.[0];
  const waits = ws.awaitingDeletion ?? 0;

  return (
    <div className="cw-detail" data-testid={`wsa-detail-${ws.name}`}>
      <div className="cw-detail-bar">
        <dl className="cw-facts">
          <div>
            <dt>Namespace</dt>
            <dd>
              <code>{ws.namespace}</code>
            </dd>
          </div>
          <div>
            <dt>Made</dt>
            <dd>{when(ws.createdAt)}</dd>
          </div>
          <div>
            <dt>Plan</dt>
            <dd>{ws.plan}</dd>
          </div>
          <div>
            <dt>{ws.kind === "team" ? "People" : "Owner"}</dt>
            <dd>{ws.kind === "team" ? people(ws) : (ws.owner ?? "—")}</dd>
          </div>
        </dl>
        {ws.state === "archived" ? (
          <button className="btn btn-ghost btn-sm" data-testid={`wsa-restore-${ws.name}`} onClick={props.onRestore}>
            Restore
          </button>
        ) : (
          <button className="btn btn-danger btn-sm" data-testid={`wsa-archive-${ws.name}`} onClick={props.onArchive}>
            Archive
          </button>
        )}
      </div>
      {waits > 0 && (
        <Banner
          tone="busy"
          icon={<AlertIcon />}
          action={
            <button type="button" className="link-btn" onClick={props.onOpenDeletions}>
              Review
              <ArrowRightIcon width={13} height={13} />
            </button>
          }
        >
          {waits === 1 ? "A deletion of this workspace's data waits" : `${waits} deletions of this workspace's data wait`} for an admin's decision.
        </Banner>
      )}
      <div className="cw-detail-grid">
        <div className="stack">
          <Card title="Use" icon={<ActivityIcon />}>
            <QuotaUsage quota={ws.quota} />
          </Card>
          <Card title="Recent changes" icon={<HistoryIcon />}>
            {history.error ? (
              <p className="error small">{history.error}</p>
            ) : history.data?.length === 0 ? (
              <p className="muted small">Nothing among the latest 100 entries of the audit log.</p>
            ) : (
              <ul className="cw-history">
                {history.data?.map((a) => (
                  <li key={a.id}>
                    <code>{a.action}</code>
                    <span className="min0 truncate">{a.actor}</span>
                    <span className="muted small nowrap">{when(a.at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
        <div className="stack">
          {ws.kind === "team" ? (
            <Members user={user} ws={ws.name} canManage canAsk={false} />
          ) : (
            <Card title="Owner" icon={<UserIcon />}>
              <KeyValue
                items={[
                  { label: "Person", value: ws.owner ?? "—" },
                  { label: "Home volume", value: owner?.homePvc ? <code>{owner.homePvc}</code> : "—" },
                ]}
              />
            </Card>
          )}
          <Card title={notebooks.data ? `Notebooks (${notebooks.data.length})` : "Notebooks"} icon={<NotebookIcon />} flush>
            {notebooks.error ? (
              <p className="cw-card-note error">{notebooks.error}</p>
            ) : notebooks.data?.length === 0 ? (
              <p className="cw-card-note muted">No notebooks here.</p>
            ) : (
              <div className="tbl-wrap cw-detail-nbs">
                <table className="tbl">
                  <tbody>
                    {notebooks.data?.map((nb) => (
                      <tr key={nb.name}>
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
                        <td className="nowrap" title={nb.owner ?? undefined}>
                          {personName(nb.owner)}
                        </td>
                        <td className="nowrap muted">{notebookSize(nb)}</td>
                        <td>
                          <NotebookStatus nb={nb} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
