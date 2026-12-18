// Console → Workspaces (D57): every workspace and notebook, the Awaiting deletion list, plans, exceptions,
// images, settings and the audit log. Nothing is deleted on its own: data goes only when an admin approves
// here, by typing the workspace's name and a reason (and, with four eyes, a second admin too).
// This file is the screen's frame (head, what waits, the tabs); each tab lives in console/.
import { Fragment, useEffect, useState } from "react";
import type { User } from "oidc-client-ts";
import { callApi, errorText, type WsDeletion } from "./api";
import { AlertIcon, ArrowRightIcon, RefreshIcon } from "./icons";
import { EmptyState, PageHead } from "./ui";
import { Deletions } from "./console/deletions";
import { AllNotebooks } from "./console/notebooks";
import { Exceptions, Plans } from "./console/plans";
import { Audit, Images, SettingsForm } from "./console/setup";
import { AllWorkspaces } from "./console/workspaces";

export type ConsoleTab = "workspaces" | "notebooks" | "deletions" | "plans" | "exceptions" | "images" | "settings" | "audit";
/** The tabs in three groups: what runs and what waits, what people may use, and the record. */
const TABS: [ConsoleTab, string][][] = [
  [
    ["workspaces", "Workspaces"],
    ["notebooks", "Notebooks"],
    ["deletions", "Awaiting deletion"],
  ],
  [
    ["plans", "Plans"],
    ["exceptions", "Exceptions"],
    ["images", "Images"],
    ["settings", "Settings"],
  ],
  [["audit", "Audit"]],
];
/** The tabs whose lists are counted beside their names. */
const COUNTED: Partial<Record<ConsoleTab, [string, string]>> = {
  workspaces: ["/api/v1/admin/workspaces", "workspaces"],
  notebooks: ["/api/v1/admin/notebooks", "notebooks"],
  exceptions: ["/api/v1/admin/exceptions", "exceptions"],
};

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

/** `initialTab`: the tab to open on (the overview's "Review" opens Awaiting deletion). */
export function ConsoleWorkspaces({ user, namespace, initialTab }: { user: User; namespace: string; initialTab?: ConsoleTab }) {
  const [tab, setTab] = useState<ConsoleTab>(initialTab ?? "workspaces");
  // tick reloads the whole tab (Refresh); decided only recounts the open deletions, so a tab's own
  // outcome note stays on screen.
  const [tick, setTick] = useState(0);
  const [decided, setDecided] = useState(0);
  const awaiting = useAwaitingDeletion(user, true, `${tab}-${tick}-${decided}`);
  const [off, setOff] = useState<string | null>(null);
  const [counts, setCounts] = useState<Partial<Record<ConsoleTab, number>>>({});
  const count = (t: ConsoleTab) => (n: number) => setCounts((c) => (c[t] === n ? c : { ...c, [t]: n }));

  useEffect(() => {
    let live = true;
    callApi("/api/v1/admin/settings", user.access_token).then((r) => {
      if (live) setOff(r.status === 404 || r.status === 503 ? errorText(r) : null);
    });
    // How long each list is, for the tabs; the open tab keeps its own figure current after that.
    for (const [t, [path, key]] of Object.entries(COUNTED) as [ConsoleTab, [string, string]][]) {
      callApi(path, user.access_token).then((r) => {
        const list = r.status === 200 ? (r.body as Record<string, unknown[]>)[key] : null;
        if (live && Array.isArray(list)) setCounts((c) => ({ ...c, [t]: list.length }));
      });
    }
    return () => {
      live = false;
    };
  }, [user, tick]);

  const figure = (t: ConsoleTab) => (t === "deletions" ? (awaiting ?? undefined) : counts[t]);

  return (
    <section className="stack" data-testid="console-workspaces">
      <PageHead
        title="Workspaces"
        text="What people and teams may use, and what waits for an admin. Nothing is deleted on its own."
        actions={
          <button className="btn btn-ghost btn-sm" onClick={() => setTick((t) => t + 1)} data-testid="wsa-refresh">
            <RefreshIcon width={14} height={14} />
            Refresh
          </button>
        }
      />
      {off ? (
        <EmptyState title="Workspaces are not available" testId="workspaces-off">
          {off}
        </EmptyState>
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
              <span className="banner-link">
                Review
                <ArrowRightIcon width={13} height={13} />
              </span>
            </button>
          )}
          <div className="cw-tabs" role="group" aria-label="Section">
            {TABS.map((group, g) => (
              <Fragment key={g}>
                {g > 0 && <span className="cw-tabs-sep" aria-hidden="true" />}
                {group.map(([t, label]) => {
                  const n = figure(t);
                  return (
                    <button key={t} type="button" className={tab === t ? "on" : undefined} aria-pressed={tab === t} data-testid={`wsa-tab-${t}`} onClick={() => setTab(t)}>
                      {label}
                      {n !== undefined && (t !== "deletions" || n > 0) && <span className={t === "deletions" ? "cw-tab-count cw-tab-count-waits" : "cw-tab-count"}>{n}</span>}
                    </button>
                  );
                })}
              </Fragment>
            ))}
          </div>
          <Fragment key={tick}>
            {tab === "workspaces" && <AllWorkspaces user={user} namespace={namespace} onCount={count("workspaces")} onOpenDeletions={() => setTab("deletions")} />}
            {tab === "notebooks" && <AllNotebooks user={user} onCount={count("notebooks")} />}
            {tab === "deletions" && <Deletions user={user} onChanged={() => setDecided((d) => d + 1)} />}
            {tab === "plans" && <Plans user={user} />}
            {tab === "exceptions" && <Exceptions user={user} onCount={count("exceptions")} />}
            {tab === "images" && <Images user={user} />}
            {tab === "settings" && <SettingsForm user={user} />}
            {tab === "audit" && <Audit user={user} />}
          </Fragment>
        </>
      )}
    </section>
  );
}
