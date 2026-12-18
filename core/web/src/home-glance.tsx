// Home → "Your platform": three live tiles under the task box (workspaces, access tokens, systems).
// Each asks the API once when Home opens and says only what the answer says; a tile whose question
// failed keeps its link and shows no figure.
import { useEffect, useState, type ReactNode } from "react";
import { callApi, type Credential, type SystemsStatus, type Workspace } from "./api";
import type { User } from "oidc-client-ts";
import { ArrowRightIcon, KeyIcon, NetworkIcon, NotebookIcon } from "./icons";
import type { Tone } from "./ui";

export type GlanceTarget = "workspaces" | "tokens" | "status";

interface Tile {
  /** The figure or word that leads the tile; null while loading or when the API gave none. */
  value: string | null;
  text: string;
  tone: Tone;
}

const LOADING: Tile = { value: null, text: "", tone: "idle" };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function workspacesTile(status: number, body: unknown): Tile {
  if (status === 404 || status === 503) return { value: "Off", text: "Not turned on in this install", tone: "idle" };
  const list = status === 200 ? (body as { workspaces?: Workspace[] }).workspaces : undefined;
  if (!Array.isArray(list)) return { value: null, text: "Could not be read just now", tone: "idle" };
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

export function HomeGlance({ user, onOpen }: { user: User; onOpen: (target: GlanceTarget) => void }) {
  const [tiles, setTiles] = useState<Record<GlanceTarget, Tile>>({ workspaces: LOADING, tokens: LOADING, "status": LOADING });
  const token = user.access_token;
  const username = user.profile.preferred_username ?? "";

  useEffect(() => {
    let alive = true;
    const ask = async (target: GlanceTarget, path: string, read: (status: number, body: unknown) => Tile) => {
      let tile: Tile;
      try {
        const r = await callApi(path, token);
        tile = read(r.status, r.body ?? {});
      } catch {
        tile = { value: null, text: "Could not be read just now", tone: "idle" };
      }
      if (alive) setTiles((t) => ({ ...t, [target]: tile }));
    };
    void ask("workspaces", "/api/v1/workspaces", workspacesTile);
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

  return (
    <div className="glance-row" data-testid="home-glance" aria-label="Your platform">
      {tile("workspaces", "Workspaces", <NotebookIcon />)}
      {tile("tokens", "Access tokens", <KeyIcon />)}
      {tile("status", "Systems", <NetworkIcon />)}
    </div>
  );
}
