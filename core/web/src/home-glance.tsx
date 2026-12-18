// Home's live parts: "Your notebooks" (the person's own notebooks in every workspace they belong to, running
// first, with Open) and "Your platform" (three tiles: workspaces, access tokens, systems). They ask the API
// once when Home opens and say only what the answers say; a part whose question failed says so and keeps
// its way to the full screen. The rest of Home (the task box, recent chats) is a preview (D38).
import { useEffect, useState, type ReactNode } from "react";
import { callApi, type Credential, type SystemsStatus, type Workspace, type WsNotebook } from "./api";
import type { User } from "oidc-client-ts";
import { ArrowRightIcon, ExternalIcon, KeyIcon, NetworkIcon, NotebookIcon, PlusIcon } from "./icons";
import type { Tone } from "./ui";
import { NotebookStatus, ToolIcon, notebookRank, toolName } from "./workspaces";

export type GlanceTarget = "workspaces" | "tokens" | "status";

interface Tile {
  /** The figure or word that leads the tile; null while loading or when the API gave none. */
  value: string | null;
  text: string;
  tone: Tone;
}

const LOADING: Tile = { value: null, text: "", tone: "idle" };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The workspaces the person belongs to (an admin's list also holds everyone else's, with the role admin). */
const own = (list: Workspace[]) => list.filter((w) => w.role !== "admin");

function workspacesTile(status: number, body: unknown): Tile {
  if (status === 404 || status === 503) return { value: "Off", text: "Not turned on in this install", tone: "idle" };
  const all = status === 200 ? (body as { workspaces?: Workspace[] }).workspaces : undefined;
  if (!Array.isArray(all)) return { value: null, text: "Could not be read just now", tone: "idle" };
  const list = own(all);
  const failed = list.filter((w) => w.state === "failed").length;
  const teams = list.filter((w) => w.kind === "team").length;
  if (failed) return { value: String(list.length), text: `${plural(failed, "workspace")} failed to set up`, tone: "bad" };
  if (!list.length) return { value: "0", text: "Yours is made when you open it", tone: "idle" };
  return { value: String(list.length), text: teams ? `Yours and ${plural(teams, "team")}` : "Your own workspace", tone: "ok" };
}

function tokensTile(status: number, body: unknown, username: string, now: number): Tile {
  const all = status === 200 ? (body as { credentials?: Credential[] }).credentials : undefined;
  if (!Array.isArray(all)) return { value: null, text: "Could not be read just now", tone: "idle" };
  // Admins get everyone's tokens; Home counts the caller's own when the owner is known.
  const mine = all.some((c) => c.owner === username) ? all.filter((c) => c.owner === username) : all;
  const active = mine.filter((c) => c.status === "active");
  const week = now + 7 * 24 * 3600 * 1000;
  const soon = active.filter((c) => c.expiresAt && Date.parse(c.expiresAt) < week).length;
  if (soon) return { value: String(active.length), text: `${plural(soon, "token")} ${soon === 1 ? "expires" : "expire"} within a week`, tone: "busy" };
  if (!active.length) return { value: "0", text: "Make one for a program that calls your apps", tone: "idle" };
  return { value: String(active.length), text: `Active ${active.length === 1 ? "token" : "tokens"} for your programs`, tone: "ok" };
}

function systemsTile(status: number, body: unknown): Tile {
  const systems = status === 200 ? (body as Partial<SystemsStatus>).systems : undefined;
  if (!Array.isArray(systems)) return { value: null, text: "Could not be read just now", tone: "idle" };
  const down = systems.filter((s) => s.state === "down");
  const ok = systems.filter((s) => s.state === "ok").length;
  if (down.length === 1) return { value: "1 down", text: `${down[0].name} does not answer`, tone: "bad" };
  if (down.length) return { value: `${down.length} down`, text: down.map((s) => s.name).join(", "), tone: "bad" };
  return { value: "All working", text: `${plural(ok, "system")} checked`, tone: "ok" };
}

/** A notebook on Home: the person's own, with the workspace it is in. */
type HomeNotebook = WsNotebook & { workspaceName: string };
/** null: loading; "off": workspaces are not turned on; "error": could not be read. */
type NotebookList = HomeNotebook[] | null | "off" | "error";

/** How many workspaces Home asks for notebooks, and how many notebooks it shows (the rest: Workspaces). */
const WORKSPACES_ASKED = 8;
const NOTEBOOKS_SHOWN = 5;

export interface HomeLiveParts {
  glance: ReactNode;
  notebooks: ReactNode;
}

/** Asks once for Home's live parts and hands them to `children` to place. */
export function HomeLive({ user, onOpen, children }: { user: User; onOpen: (target: GlanceTarget) => void; children: (parts: HomeLiveParts) => ReactNode }) {
  const [tiles, setTiles] = useState<Record<GlanceTarget, Tile>>({ workspaces: LOADING, tokens: LOADING, status: LOADING });
  const [notebooks, setNotebooks] = useState<NotebookList>(null);
  const token = user.access_token;
  const username = user.profile.preferred_username ?? "";

  useEffect(() => {
    let alive = true;
    const failed: Tile = { value: null, text: "Could not be read just now", tone: "idle" };
    const ask = async (target: GlanceTarget, path: string, read: (status: number, body: unknown) => Tile) => {
      let tile: Tile;
      try {
        const r = await callApi(path, token);
        tile = read(r.status, r.body ?? {});
      } catch {
        tile = failed;
      }
      if (alive) setTiles((t) => ({ ...t, [target]: tile }));
    };
    // Workspaces: the tile, then the person's own notebooks in each ready workspace they belong to.
    (async () => {
      try {
        const r = await callApi("/api/v1/workspaces", token);
        if (!alive) return;
        setTiles((t) => ({ ...t, workspaces: workspacesTile(r.status, r.body ?? {}) }));
        if (r.status === 404 || r.status === 503) return setNotebooks("off");
        const list = r.status === 200 ? (r.body as { workspaces?: Workspace[] }).workspaces : undefined;
        if (!Array.isArray(list)) return setNotebooks("error");
        const ready = own(list).filter((w) => w.state === "ready").slice(0, WORKSPACES_ASKED);
        const answers = await Promise.all(
          ready.map(async (w) => {
            const n = await callApi(`/api/v1/workspaces/${encodeURIComponent(w.name)}/notebooks`, token);
            const nbs = n.status === 200 ? (n.body as { notebooks?: WsNotebook[] }).notebooks : undefined;
            return Array.isArray(nbs) ? nbs.filter((nb) => nb.mine).map((nb) => ({ ...nb, workspaceName: w.displayName })) : null;
          }),
        );
        if (!alive) return;
        if (ready.length && answers.every((a) => a === null)) return setNotebooks("error");
        setNotebooks(answers.flatMap((a) => a ?? []));
      } catch {
        if (!alive) return;
        setTiles((t) => ({ ...t, workspaces: failed }));
        setNotebooks("error");
      }
    })();
    void ask("tokens", "/api/credentials", (s, b) => tokensTile(s, b, username, Date.now()));
    void ask("status", "/api/systems", systemsTile);
    return () => {
      alive = false;
    };
  }, [token, username]);

  const tile = (target: GlanceTarget, label: string, icon: ReactNode) => {
    const t = tiles[target];
    return (
      <button type="button" className={`glance glance-${t.tone}`} onClick={() => onOpen(target)} data-testid={`home-glance-${target}`}>
        <span className="glance-top">
          <span className="glance-icon">{icon}</span>
          <span className="glance-label">{label}</span>
          <ArrowRightIcon className="glance-go" width={14} height={14} />
        </span>
        <span className="glance-value">{t === LOADING ? <span className="skeleton" style={{ width: 56 }} /> : (t.value ?? "–")}</span>
        <span className="glance-text">{t === LOADING ? "\u00a0" : t.text}</span>
      </button>
    );
  };

  const glance = (
    <div className="glance-row" data-testid="home-glance" aria-label="Your platform">
      {tile("workspaces", "Workspaces", <NotebookIcon />)}
      {tile("tokens", "Access tokens", <KeyIcon />)}
      {tile("status", "Systems", <NetworkIcon />)}
    </div>
  );
  return <>{children({ glance, notebooks: <HomeNotebooks list={notebooks} onOpen={() => onOpen("workspaces")} /> })}</>;
}

/** Your notebooks: the person's own, the ones that need a look or run first; Open for a running one. */
function HomeNotebooks({ list, onOpen }: { list: NotebookList; onOpen: () => void }) {
  if (list === "off") return null;
  const sorted = Array.isArray(list)
    ? [...list].sort((a, b) => notebookRank(a) - notebookRank(b) || Date.parse(b.createdAt ?? "") - Date.parse(a.createdAt ?? ""))
    : [];
  const shown = sorted.slice(0, NOTEBOOKS_SHOWN);
  const running = sorted.filter((nb) => nb.status === "running").length;
  return (
    <div className="home-block home-notebooks" data-testid="home-notebooks">
      <div className="home-block-head">
        <h2 className="home-block-title">
          Your notebooks
          {Array.isArray(list) && list.length > 0 && <span className="count">{running ? `${running} running` : "none running"}</span>}
        </h2>
        <button type="button" className="link-btn" onClick={onOpen} data-testid="home-notebooks-all">
          Workspaces <ArrowRightIcon width={13} height={13} />
        </button>
      </div>
      {list === null && (
        <ul className="recent" aria-busy="true">
          {[0, 1].map((i) => (
            <li key={i} className="home-nb">
              <span className="skeleton" style={{ width: "40%" }} />
            </li>
          ))}
        </ul>
      )}
      {list === "error" && <p className="home-empty">Your notebooks could not be read just now. Workspaces shows them.</p>}
      {Array.isArray(list) && list.length === 0 && (
        <div className="home-empty">
          <span>No notebooks yet. A JupyterLab or VS Code notebook is a minute away.</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onOpen} data-testid="home-notebooks-new">
            <PlusIcon width={14} height={14} /> New notebook
          </button>
        </div>
      )}
      {shown.length > 0 && (
        <ul className="recent">
          {shown.map((nb) => (
            <li key={`${nb.namespace}/${nb.name}`} className="home-nb" data-testid={`home-nb-${nb.name}`}>
              <span className={`kind-icon${nb.status === "running" ? " kind-on" : ""}`}>
                <ToolIcon kind={nb.kind} />
              </span>
              <span className="min0 home-nb-name">
                <b className="clip" title={nb.name}>
                  {nb.name}
                </b>
                <small className="clip">
                  {toolName(nb.kind)} in {nb.workspaceName}
                </small>
              </span>
              <NotebookStatus nb={nb} />
              <span className="home-nb-act">
                {nb.status === "running" ? (
                  <a className="btn btn-ghost btn-sm btn-open" href={nb.url} target="_blank" rel="noreferrer" data-testid={`home-nb-open-${nb.name}`}>
                    Open <ExternalIcon width={13} height={13} />
                  </a>
                ) : (
                  <button type="button" className="btn btn-quiet btn-sm" onClick={onOpen}>
                    Manage
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {sorted.length > shown.length && (
        <button type="button" className="link-btn home-more" onClick={onOpen}>
          {sorted.length - shown.length} more in Workspaces
        </button>
      )}
    </div>
  );
}
