// Console → Workspaces → Awaiting deletion: the one place where data is deleted. Each request says what
// would be deleted for good and what stays; an admin keeps it (with a reason) or approves the deletion by
// typing the workspace's name and a reason. With four eyes on, a second admin has to approve too.
import { useState, type FormEvent, type ReactNode } from "react";
import type { User } from "oidc-client-ts";
import { sendApi, type WsDeletion } from "../api";
import { AlertIcon, CheckIcon, ChevronIcon, DatabaseIcon, ShieldIcon, UsersIcon } from "../icons";
import { rowToggle, EmptyState, ListBar, ListFoot, NoMatches, StatePill, by, useList, type ListFilter } from "../ui";
import { when } from "../workspaces";
import { LoadError, useLoad, useOutcome } from "./shared";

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

/** Up to this many requests are shown open; more are one line each, opened to review. */
const OPEN_ALL = 3;

type Filter = "all" | "waiting" | "second" | "decided";
const FILTERS: ListFilter<WsDeletion, Filter>[] = [
  { value: "all", label: "All", test: () => true },
  { value: "waiting", label: "Waiting", test: (d) => d.state === "pending" && !d.firstApprover },
  { value: "second", label: "Needs a second admin", test: (d) => d.state === "pending" && !!d.firstApprover, hideEmpty: true },
  { value: "decided", label: "Decided", test: (d) => d.state !== "pending", hideEmpty: true },
];
/** The open ones first, the one that has waited longest on top; then the decided, the latest first. */
const ORDER = by.all<WsDeletion>(
  by.num((d) => (d.state === "pending" ? 0 : d.state === "approved" ? 1 : 2)),
  (a, b) => (a.state === "pending" && b.state === "pending" ? by.date<WsDeletion>((d) => d.requestedAt)(a, b) : by.date<WsDeletion>((d) => d.decidedAt ?? d.requestedAt)(b, a)),
);

/** How long a request has waited, in words. */
function waited(iso: string): string {
  const hours = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 3_600_000));
  if (hours < 1) return "less than an hour";
  if (hours < 48) return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  return `${Math.floor(hours / 24)} days`;
}

export function Deletions({ user, onChanged }: { user: User; onChanged: () => void }) {
  const [all, setAll] = useState(false);
  const { data, error, load } = useLoad(user, `/api/v1/admin/deletions${all ? "?all=true" : ""}`, (b) => b as { deletions: WsDeletion[]; fourEyes: boolean });
  const [deciding, setDeciding] = useState<{ id: number; approve: boolean } | null>(null);
  const [form, setForm] = useState({ confirm: "", reason: "" });
  const o = useOutcome();
  const rows = useList<WsDeletion, Filter, never>(data?.deletions, {
    key: (d) => String(d.id),
    text: (d) => [d.workspace, d.personName, d.namespace, d.requestedBy, WHY[d.reason] ?? d.reason, d.note, d.decidedBy],
    filters: FILTERS,
    order: ORDER,
  });
  // A few requests are shown in full; in a long list each is one line until it is opened.
  const [opened, setOpened] = useState<Record<number, boolean>>({});
  const few = (data?.deletions.length ?? 0) <= OPEN_ALL;
  const isOpen = (id: number) => opened[id] ?? few;

  const start = (id: number, approve: boolean) => {
    setOpened((x) => ({ ...x, [id]: true }));
    rows.keep(String(id));
    setDeciding({ id, approve });
    setForm({ confirm: "", reason: "" });
  };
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

  const waiting = data?.deletions.filter((d) => d.state === "pending").length ?? 0;

  return (
    <div className="stack" data-testid="wsa-deletions">
      <ListBar
        list={rows}
        search="Find a workspace or person"
        searchTestId="wsa-deletions-search"
        filterLabel="Requests"
        end={
          <label className="choice">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} data-testid="wsa-deletions-all" />
            Show decided ones too
          </label>
        }
      >
        <span className="cw-lead">
          {data ? (
            <>
              <b>{waiting}</b> {waiting === 1 ? "waits" : "wait"} for a decision
            </>
          ) : (
            "Loading…"
          )}
        </span>
        {data?.fourEyes && (
          <span className="tag">
            <ShieldIcon width={12} height={12} />
            Four eyes: two admins approve each deletion
          </span>
        )}
      </ListBar>
      {o.view}
      <LoadError error={error} />
      {data?.deletions.length === 0 && (
        <EmptyState title="Nothing waits for a decision." icon={<CheckIcon />} inline>
          A workspace or a home volume comes here when its person leaves or its team is archived. Its data is kept until an admin decides.
        </EmptyState>
      )}
      <NoMatches list={rows} noun="requests" />
      {rows.rows.map((d) => {
        const open = d.state === "pending";
        const shown = isOpen(d.id);
        const mine = deciding?.id === d.id ? deciding : null;
        const what = d.kind === "workspace" ? `Workspace ${d.workspace}` : `${d.personName}'s home volume in ${d.workspace}`;
        const typed = form.confirm.trim() === d.workspace;
        const ready = form.reason.trim() !== "" && (!mine?.approve || typed);
        return (
          <article className={`cw-del${open ? " cw-del-open" : ""}${shown ? "" : " cw-del-folded"}`} key={d.id} data-testid={`deletion-${d.id}`}>
            <header className="cw-del-head row-click" onClick={rowToggle}>
              <span className="kind-icon">{d.kind === "workspace" ? <UsersIcon /> : <DatabaseIcon />}</span>
              <div className="min0">
                <h3>{what}</h3>
                <p className="muted small">
                  {open ? `Has waited ${waited(d.requestedAt)}` : `Asked ${when(d.requestedAt)}`}
                  {shown ? (
                    <>
                      {" "}
                      · <code>{d.namespace}</code>
                    </>
                  ) : (
                    <>
                      {" "}
                      · {WHY[d.reason] ?? d.reason}
                      {d.firstApprover && ` · approved by ${d.firstApprover}`}
                    </>
                  )}
                </p>
              </div>
              {open && d.firstApprover ? <StatePill tone="busy">Needs a second admin</StatePill> : DECIDED[d.state]}
              <button
                type="button"
                className="btn btn-ghost btn-sm cw-toggle"
                data-row-toggle
                aria-expanded={shown}
                aria-controls={`deletion-body-${d.id}`}
                data-testid={`deletion-open-${d.id}`}
                onClick={() => setOpened((x) => ({ ...x, [d.id]: !shown }))}
              >
                {shown ? "Close" : open ? "Review" : "Details"}
                <ChevronIcon width={13} height={13} />
              </button>
            </header>
            {shown && (
            <div className="cw-del-body" id={`deletion-body-${d.id}`}>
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
              {d.volumes && (
                <div className="cw-effects">
                  <div className="cw-effect cw-effect-gone">
                    <h4>Deleted for good</h4>
                    <ul data-testid={`deletion-volumes-${d.id}`}>
                      {d.volumes.length === 0 && <li>No volumes: none left</li>}
                      {d.volumes.map((v) => (
                        <li key={v.name}>
                          <code>{v.name}</code> <span className="muted">({v.size})</span>
                        </li>
                      ))}
                      {d.kind === "workspace" && <li>and the namespace with everything in it</li>}
                    </ul>
                  </div>
                  <div className="cw-effect">
                    <h4>Stays</h4>
                    <ul>
                      {d.kind === "home" ? <li>The workspace {d.workspace}, its team volume and the other members' volumes</li> : <li>Every other workspace, and people's accounts</li>}
                      <li>This request and its audit entries: who, when, why</li>
                    </ul>
                  </div>
                </div>
              )}
              {open && !mine && (
                <div className="cw-del-actions">
                  <span className="muted small">Until a decision, access stays removed and the data is kept.</span>
                  <button className="btn btn-ghost btn-sm" data-testid={`deletion-keep-${d.id}`} onClick={() => start(d.id, false)}>
                    Keep
                  </button>
                  <button className="btn btn-danger btn-sm" data-testid={`deletion-delete-${d.id}`} onClick={() => start(d.id, true)}>
                    Delete permanently
                  </button>
                </div>
              )}
              {open && mine && (
                <form className={`cw-decide${mine.approve ? " cw-decide-delete" : ""}`} onSubmit={(e) => decide(e, d)} data-testid={`deletion-form-${d.id}`}>
                  <p className="cw-decide-title">
                    {mine.approve ? <AlertIcon width={15} height={15} /> : <CheckIcon width={15} height={15} />}
                    <b>{mine.approve ? "Delete permanently" : "Keep it"}</b>
                    <span className="muted">
                      {mine.approve
                        ? data?.fourEyes && !d.firstApprover
                          ? "Yours is the first of two approvals; nothing is deleted until a second admin approves."
                          : "The reconciler deletes it within one run. This cannot be undone here."
                        : "Nothing is deleted; the request leaves this list with your reason."}
                    </span>
                  </p>
                  <div className="form-grid">
                    {mine.approve && (
                      <label className="field">
                        Type {d.workspace} to confirm
                        <input value={form.confirm} onChange={(e) => setForm({ ...form, confirm: e.target.value })} required autoComplete="off" autoFocus spellCheck={false} data-testid={`deletion-confirm-${d.id}`} />
                        <small>The data cannot be brought back from Catalyx; only the platform's backups have it.</small>
                      </label>
                    )}
                    <label className={`field ${mine.approve ? "span-2" : "span-all"}`}>
                      Reason
                      <input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} required autoFocus={!mine.approve} data-testid={`deletion-reason-${d.id}`} />
                      <small>Recorded in the audit log with your name.</small>
                    </label>
                    <div className="form-actions span-all">
                      <button className={`btn ${mine.approve ? "btn-primary" : "btn-ghost"}`} type="submit" disabled={!ready} data-testid={`deletion-submit-${d.id}`}>
                        {mine.approve ? "Delete permanently" : "Keep it"}
                      </button>
                      <button className="btn btn-quiet" type="button" onClick={() => setDeciding(null)}>
                        Cancel
                      </button>
                      {mine.approve && !typed && form.confirm !== "" && <span className="muted small">The name does not match yet.</span>}
                    </div>
                  </div>
                </form>
              )}
            </div>
            )}
          </article>
        );
      })}
      <ListFoot list={rows} noun="requests" />
    </div>
  );
}
