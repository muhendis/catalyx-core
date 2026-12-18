// Console → Workspaces → Plans and Exceptions: what people and teams may use. A plan is the set of
// limits of every workspace on it; an exception changes some of them for one workspace or one person.
// Both forms open on demand above their table.
import { useEffect, useState, type FormEvent } from "react";
import type { User } from "oidc-client-ts";
import { sendApi, type Workspace, type WsException, type WsImage, type WsLimitsPatch, type WsPlan } from "../api";
import { PlusIcon } from "../icons";
import { FormPanel, ListBar, ListFoot, NoMatches, Overflow, SortTh, Tag, by, daysAway, useList, type ListFilter } from "../ui";
import { when } from "../workspaces";
import { LimitFields, LoadError, limitsList, useLoad, useOutcome } from "./shared";

type PlanKind = "all" | "team" | "personal";
const PLAN_KINDS: ListFilter<WsPlan, PlanKind>[] = [
  { value: "all", label: "All", test: () => true },
  { value: "team", label: "Teams", test: (p) => p.kind === "team" },
  { value: "personal", label: "Personal", test: (p) => p.kind === "personal" },
];
const PLAN_ORDER = by.all<WsPlan>(by.text((p) => p.kind), by.text((p) => p.name));

export function Plans({ user }: { user: User }) {
  const { data, error, load } = useLoad(user, "/api/v1/admin/plans", (b) => (b as { plans: WsPlan[] }).plans);
  const images = useLoad(user, "/api/v1/admin/images", (b) => (b as { images: WsImage[] }).images).data ?? [];
  const [edit, setEdit] = useState<{ id: number | null; name: string; kind: "personal" | "team"; limits: WsLimitsPatch } | null>(null);
  const o = useOutcome();
  const rows = useList<WsPlan, PlanKind, "name">(data, {
    key: (p) => String(p.id),
    text: (p) => [p.name, p.kind === "team" ? "Teams" : "Personal"],
    filters: PLAN_KINDS,
    order: PLAN_ORDER,
    sorts: { name: by.text((p) => p.name) },
  });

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
  const adding = edit?.id === null;
  const startNew = () => {
    if (adding) return setEdit(null);
    if (data?.[0]) setEdit({ id: null, name: "", kind: "team", limits: { ...data.find((p) => p.kind === "team")?.limits } });
  };

  return (
    <div className="stack" data-testid="wsa-plans">
      <ListBar
        list={rows}
        search="Find a plan"
        filterLabel="For"
        end={
          <button className="btn btn-primary btn-sm" type="button" aria-expanded={adding} data-testid="plan-new" onClick={startNew}>
            <PlusIcon width={14} height={14} />
            New plan
          </button>
        }
      >
        {!rows.filterable && <span className="cw-lead">A plan sets the limits of every workspace on it; Kubernetes enforces them.</span>}
      </ListBar>
      {o.view}
      <LoadError error={error} />
      {edit && (
        <FormPanel title={edit.id === null ? "New plan" : `Plan ${edit.name}`} text="Its workspaces follow within a minute. Volumes grow, never shrink." onClose={() => setEdit(null)}>
          <form className="form-grid" onSubmit={save} data-testid="plan-form">
            <label className="field">
              Name
              <input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required autoFocus data-testid="plan-name" />
            </label>
            <label className="field">
              For
              <select value={edit.kind} disabled={edit.id !== null} onChange={(e) => setEdit({ ...edit, kind: e.target.value as "personal" | "team" })} data-testid="plan-kind">
                <option value="team">Teams</option>
                <option value="personal">Personal workspaces</option>
              </select>
            </label>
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
        </FormPanel>
      )}
      <div className="tbl-wrap">
        <table className="tbl cw-tbl">
          <thead>
            <tr>
              <SortTh list={rows} by="name">Plan</SortTh>
              <th>A notebook</th>
              <th>A person</th>
              <th>In all</th>
              <th>Volumes</th>
              <th className="cw-num">Images</th>
              <th className="cell-action">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            <NoMatches list={rows} noun="plans" colSpan={7} />
            {rows.rows.map((p) => (
              <tr key={p.id} data-testid={`plan-row-${p.id}`} className={edit?.id === p.id ? "cw-row-on" : undefined}>
                <td className="cw-plan">
                  <div className="row">
                    <b className="clip" title={p.name}>
                      {p.name}
                    </b>
                    <Tag>{p.kind === "team" ? "Teams" : "Personal"}</Tag>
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
                <td className="num cw-num">{p.limits.images.length}</td>
                <td className="cell-action">
                  <div className="row-actions">
                    <button className="btn btn-ghost btn-sm" data-testid={`plan-edit-${p.id}`} onClick={() => setEdit({ id: p.id, name: p.name, kind: p.kind, limits: { ...p.limits } })}>
                      Edit
                    </button>
                    <button className="btn btn-quiet btn-sm danger" data-testid={`plan-delete-${p.id}`} onClick={() => remove(p)}>
                      Delete
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ListFoot list={rows} noun="plans" />
    </div>
  );
}

type ExcFilter = "all" | "soon" | "open";
type ExcSort = "for" | "until";
const EXC_FILTERS: ListFilter<WsException, ExcFilter>[] = [
  { value: "all", label: "All", test: () => true },
  { value: "soon", label: "Ending soon", test: (x) => daysAway(x.until) !== null, warn: true, hideEmpty: true },
  { value: "open", label: "No end date", test: (x) => !x.until, hideEmpty: true },
];
const EXC_SORTS: Record<ExcSort, (a: WsException, b: WsException) => number> = {
  for: by.all(by.text((x) => x.workspace), by.text((x) => x.personName ?? "")),
  until: by.date((x) => x.until),
};

export function Exceptions({ user, onCount }: { user: User; onCount: (n: number) => void }) {
  const { data, error, load } = useLoad(user, "/api/v1/admin/exceptions", (b) => (b as { exceptions: WsException[] }).exceptions);
  const spaces = useLoad(user, "/api/v1/admin/workspaces", (b) => (b as { workspaces: Workspace[] }).workspaces).data ?? [];
  const images = useLoad(user, "/api/v1/admin/images", (b) => (b as { images: WsImage[] }).images).data ?? [];
  const empty = { workspace: "", person: "", limits: {} as WsLimitsPatch, reason: "", until: "" };
  const [form, setForm] = useState<{ workspace: string; person: string; limits: WsLimitsPatch; reason: string; until: string }>(empty);
  const [adding, setAdding] = useState(false);
  const o = useOutcome();
  // The ones that end soonest first: an admin renews or lets them go; those without an end date last.
  const rows = useList<WsException, ExcFilter, ExcSort>(data, {
    key: (x) => String(x.id),
    text: (x) => [x.workspace, x.personName, x.reason, x.setBy, ...limitsList(x.limits).map(([label]) => label)],
    filters: EXC_FILTERS,
    order: EXC_SORTS.until,
    sorts: EXC_SORTS,
  });
  const ws = spaces.find((w) => w.name === form.workspace);
  useEffect(() => {
    if (data) onCount(data.length);
  }, [data]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const r = await sendApi("PUT", "/api/v1/admin/exceptions", user.access_token, {
      workspace: form.workspace,
      person: form.person || undefined,
      limits: form.limits,
      reason: form.reason.trim(),
      until: form.until ? new Date(`${form.until}T23:59:59`).toISOString() : undefined,
    });
    if (o.check(r, [200], `Exception saved for ${form.person || form.workspace}; Kubernetes follows within a minute.`)) {
      setForm(empty);
      setAdding(false);
    }
    await load();
  };
  const remove = async (x: WsException) => {
    if (!window.confirm(`Remove this exception of ${x.personName ?? x.workspace}? The plan's limits apply again.`)) return;
    o.check(await sendApi("DELETE", `/api/v1/admin/exceptions/${x.id}`, user.access_token), [204], "Exception removed.");
    await load();
  };

  return (
    <div className="stack" data-testid="wsa-exceptions">
      <ListBar
        list={rows}
        search="Find a workspace, person or reason"
        filterLabel="Exceptions"
        end={
          <button className="btn btn-primary btn-sm" type="button" aria-expanded={adding} data-testid="exception-new" onClick={() => setAdding(!adding)}>
            <PlusIcon width={14} height={14} />
            New exception
          </button>
        }
      >
        {!rows.filterable && <span className="cw-lead">An exception changes some limits of one workspace or one person; the rest come from the plan.</span>}
      </ListBar>
      {o.view}
      <LoadError error={error} />
      {adding && (
        <FormPanel title="New exception" text="Fill in only the limits that differ from the plan." onClose={() => setAdding(false)}>
          <form className="form-grid" onSubmit={save} data-testid="exception-form">
            <label className="field">
              Workspace
              <select value={form.workspace} onChange={(e) => setForm({ ...form, workspace: e.target.value, person: "" })} required autoFocus data-testid="exception-workspace">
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
              <button className="btn btn-ghost" type="button" onClick={() => setAdding(false)}>
                Cancel
              </button>
            </div>
          </form>
        </FormPanel>
      )}
      <div className="tbl-wrap tbl-scroll">
        <table className="tbl cw-tbl">
          <thead>
            <tr>
              <SortTh list={rows} by="for">For</SortTh>
              <th>Limits</th>
              <th>Reason</th>
              <SortTh list={rows} by="until">Until</SortTh>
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
            <NoMatches list={rows} noun="exceptions" colSpan={5} />
            {rows.rows.map((x) => {
              const soon = daysAway(x.until);
              return (
              <tr key={x.id} data-testid={`exception-row-${x.id}`}>
                <td>
                  <div className="min0">
                    <b>{x.personName ?? "Whole workspace"}</b>
                    <small className="block">{x.workspace}</small>
                  </div>
                </td>
                <td>
                  <Overflow
                    max={2}
                    items={limitsList(x.limits).map(([label, value]) => ({
                      key: label,
                      text: `${label} ${value}`,
                      node: (
                        <span className="tag cw-limit-tag">
                          {label} <b>{value}</b>
                        </span>
                      ),
                    }))}
                  />
                </td>
                <td className="cw-reason">
                  <span className="clip" title={x.reason}>
                    {x.reason}
                  </span>
                  <small className="block">by {x.setBy}</small>
                </td>
                <td className="nowrap" title={x.until ? when(x.until) : undefined}>
                  {!x.until ? <span className="muted">Until removed</span> : soon ? <span className="soon">{soon.days < 0 ? `ended ${soon.text}` : `ends ${soon.text}`}</span> : when(x.until)}
                </td>
                <td className="cell-action">
                  <button className="btn btn-quiet btn-sm danger" onClick={() => remove(x)} data-testid={`exception-delete-${x.id}`}>
                    Remove
                  </button>
                </td>
              </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <ListFoot list={rows} noun="exceptions" />
    </div>
  );
}
