// The user menu (opened from the user card in the sidebar) and the admin settings reached from it.
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { User } from "oidc-client-ts";
import { keycloakAdminUrl, type RuntimeConfig } from "./auth";
import { callApi, type AdminStatus, type ApiResult } from "./api";
import {
  ActivityIcon,
  BotIcon,
  ChevronIcon,
  DatabaseIcon,
  ExternalIcon,
  GitBranchIcon,
  KeyIcon,
  LayersIcon,
  LogOutIcon,
  RefreshIcon,
  ShieldIcon,
} from "./icons";
import { Avatar, PageHead, StatePill, type Tone } from "./ui";

/** One entry of the user menu: opens a screen in the app (onClick) or a page in a new tab (href). */
export interface MenuEntry {
  testId: string;
  icon: ReactNode;
  text: string;
  onClick?: () => void;
  href?: string;
  /** The screen it opens is the one on view. */
  active?: boolean;
}

export function UserMenu(props: {
  username: string;
  email?: string;
  roles: string[];
  roleLabel: string;
  environment: string;
  sections: { label: string; entries: MenuEntry[] }[];
  onSignOut: () => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const current = props.sections.some((s) => s.entries.some((e) => e.active));

  // While open: focus the first item, move with the arrow keys, close on Escape (focus back on the card),
  // on Tab, and on a click outside.
  useEffect(() => {
    if (!open) return;
    const items = () => Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    items()[0]?.focus();
    const onPointer = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      const list = items();
      const i = list.indexOf(document.activeElement as HTMLElement);
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        trigger.current?.focus();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        list[(i + 1) % list.length]?.focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        list[(i - 1 + list.length) % list.length]?.focus();
      } else if (e.key === "Home") {
        e.preventDefault();
        list[0]?.focus();
      } else if (e.key === "End") {
        e.preventDefault();
        list[list.length - 1]?.focus();
      } else if (e.key === "Tab") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="user-menu" ref={root}>
      {open && (
        <div className="menu" id="user-menu" role="menu" aria-label="Account" ref={menu} data-testid="user-menu">
          <div className="menu-profile">
            <Avatar name={props.username} large />
            <div className="min0">
              <div className="menu-name">{props.username}</div>
              <div className="muted small truncate">{props.email ?? "No email"}</div>
              {props.roles.length > 0 && (
                <div className="chips">
                  {props.roles.map((r) => (
                    <span key={r} className="chip">
                      {r}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {props.sections
            .filter((s) => s.entries.length > 0)
            .map((s) => (
              <Fragment key={s.label}>
                <div className="menu-sep" role="separator" />
                <div className="menu-label">{s.label}</div>
                {s.entries.map((e) =>
                  e.href ? (
                    <a
                      key={e.testId}
                      role="menuitem"
                      className="menu-item"
                      href={e.href}
                      target="_blank"
                      rel="noreferrer"
                      data-testid={e.testId}
                      onClick={() => setOpen(false)}
                    >
                      {e.icon}
                      <span>{e.text}</span>
                      <ExternalIcon className="menu-ext" />
                    </a>
                  ) : (
                    <button
                      key={e.testId}
                      type="button"
                      role="menuitem"
                      className={`menu-item${e.active ? " active" : ""}`}
                      aria-current={e.active ? "page" : undefined}
                      data-testid={e.testId}
                      onClick={() => {
                        setOpen(false);
                        e.onClick?.();
                      }}
                    >
                      {e.icon}
                      <span>{e.text}</span>
                    </button>
                  ),
                )}
              </Fragment>
            ))}

          <div className="menu-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="menu-item menu-danger"
            data-testid="sign-out"
            onClick={() => {
              setOpen(false);
              props.onSignOut();
            }}
          >
            <LogOutIcon />
            <span>Sign out</span>
          </button>
          <div className="menu-foot">
            <span className="dot" />
            {props.environment}
          </div>
        </div>
      )}

      <button
        ref={trigger}
        className={`user-card${current ? " current" : ""}`}
        data-testid="user-menu-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? "user-menu" : undefined}
        aria-label={`Account menu for ${props.username}`}
        onClick={() => setOpen((o) => !o)}
      >
        <Avatar name={props.username} />
        <span className="user-meta">
          <span className="user-name" data-testid="username">
            {props.username}
          </span>
          <span className="user-sub">{props.roleLabel}</span>
        </span>
        <ChevronIcon className="user-chevron" />
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ connected systems

interface System {
  id: string;
  icon: ReactNode;
  name: string;
  role: string;
  tone: Tone;
  state: string;
  rows: [string, ReactNode][];
  link?: { href: string; text: string };
}

type GatewayState = "checking" | "ok" | "absent" | "bad";

/**
 * Is the API gateway answering at /gateway/? It answers an unknown path with its own JSON 404
 * ("source":"catalyx-gateway"); without the gateway the web app answers the path instead.
 */
async function checkGateway(): Promise<GatewayState> {
  try {
    const r = await fetch("/gateway/", { cache: "no-store" });
    const body = (await r.json().catch(() => null)) as { source?: string } | null;
    if (body?.source === "catalyx-gateway") return "ok";
    return r.ok ? "absent" : "bad";
  } catch {
    return "bad";
  }
}

/**
 * What Catalyx depends on, and whether it reaches it. Live: Keycloak and the API come from GET
 * /api/admin/status, the gateway from the browser. Systems for deploying by chat are listed as not
 * connected until their backend exists.
 */
export function ConnectedSystems({ user, cfg }: { user: User; cfg: RuntimeConfig }) {
  const [result, setResult] = useState<ApiResult | null>(null);
  const [gateway, setGateway] = useState<GatewayState>("checking");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true);
    try {
      const [status, gw] = await Promise.all([callApi("/api/admin/status", user.access_token), checkGateway()]);
      setResult(status);
      setGateway(gw);
    } finally {
      setBusy(false);
    }
  }, [user]);
  useEffect(() => {
    load();
  }, [load]);

  const body = result?.status === 200 ? (result.body as AdminStatus) : null;
  const unreachable = result !== null && result.status !== 200;
  const checking: [Tone, string] = ["idle", "Checking…"];
  const keys = body?.core.keycloak_jwks_keys ?? 0;

  const connected: System[] = [
    {
      id: "identity",
      icon: <KeyIcon />,
      name: "Keycloak",
      role: "Sign-in, users and roles",
      ...toneState(
        body ? (body.core.keycloak_jwks === "ok" ? ["ok", "Connected"] : ["bad", "Not reachable"]) : unreachable ? ["idle", "Unknown"] : checking,
      ),
      rows: [
        ["Realm", <code key="r">catalyx</code>],
        ["Issuer", <code key="i" className="truncate">{cfg.authority}</code>],
        [
          "Signing keys",
          body
            ? body.core.keycloak_jwks === "ok"
              ? `${keys} ${keys === 1 ? "key" : "keys"} loaded by the API`
              : (body.core.keycloak_jwks_error ?? "The API could not load them")
            : "—",
        ],
        ["Used by", "Web sign-in; the API's token checks"],
      ],
      link: { href: keycloakAdminUrl(cfg), text: "Users and roles" },
    },
    {
      id: "api",
      icon: <ActivityIcon />,
      name: "Catalyx API",
      role: "Checks every token and role",
      ...toneState(body ? (body.core.api === "ok" ? ["ok", "Connected"] : ["bad", body.core.api]) : unreachable ? ["bad", `HTTP ${result?.status}`] : checking),
      rows: [
        ["Version", body?.version ?? "—"],
        ["Commit", body ? <code key="c">{body.commit.slice(0, 12)}</code> : "—"],
        ["Environment", body?.environment ?? cfg.environment],
      ],
    },
    {
      id: "gateway",
      icon: <ShieldIcon />,
      name: "API gateway (Envoy)",
      role: "Checks tokens and limits in front of published services",
      ...toneState(
        gateway === "ok"
          ? ["ok", "Reachable"]
          : gateway === "absent"
            ? ["idle", "Not installed"]
            : gateway === "bad"
              ? ["bad", "Not reachable"]
              : checking,
      ),
      rows: [
        ["Address", <code key="a" className="truncate">{`${window.location.origin}/gateway/<service>/`}</code>],
        ["Checks", "The token, the service's audience (a Keycloak role) and its rate limit"],
        ["Services", <span key="s"><code>gateway.services</code> in values.yaml</span>],
      ],
    },
    {
      id: "database",
      icon: <DatabaseIcon />,
      name: "PostgreSQL",
      role: "Keycloak's users, roles and sessions",
      tone: "idle",
      state: "Not checked here",
      rows: [
        ["Used by", "Keycloak. Catalyx's own tables come with the chat backend"],
        ["Set in", <span key="s"><code>postgres</code> or <code>externalDatabase</code> in values.yaml</span>],
      ],
    },
  ];

  const planned: System[] = [
    {
      id: "git",
      icon: <GitBranchIcon />,
      name: "Git server",
      role: "Repositories and pull requests",
      tone: "idle",
      state: "Not connected yet",
      rows: [
        ["Needed for", "Every change from chat becomes a pull request"],
        ["Open decision", "Which Git server the company uses"],
      ],
    },
    {
      id: "rollout",
      icon: <LayersIcon />,
      name: "Rollout",
      role: "Applies merged changes to the cluster",
      tone: "idle",
      state: "Not connected yet",
      rows: [
        ["Needed for", "Approved and merged changes go live"],
        ["Open decision", "GitOps (Argo CD, OpenShift GitOps) or applied by Catalyx"],
      ],
    },
    {
      id: "llm",
      icon: <BotIcon />,
      name: "LLM endpoint",
      role: "The model behind chat and the agents",
      tone: "idle",
      state: "Not connected yet",
      rows: [
        ["Needed for", "Chat and the platform agents"],
        ["Open decision", "Which model, behind an OpenAI-compatible endpoint"],
      ],
    },
  ];

  return (
    <section className="stack" data-testid="connected-systems">
      <PageHead
        title="Connected systems"
        text="What Catalyx depends on and whether it reaches it, checked live. The systems that deploying by chat needs are listed until they are connected."
        actions={
          <button className="btn btn-ghost" onClick={load} disabled={busy}>
            <RefreshIcon width={14} height={14} className={busy ? "spin" : undefined} />
            Refresh
          </button>
        }
      />
      <h2 className="section-title">In use</h2>
      <div className="sys-grid">
        {connected.map((s) => (
          <SystemCard key={s.id} s={s} />
        ))}
      </div>
      <h2 className="section-title">For deploying by chat</h2>
      <div className="sys-grid">
        {planned.map((s) => (
          <SystemCard key={s.id} s={s} />
        ))}
      </div>
    </section>
  );
}

function toneState([tone, state]: [Tone, string]): { tone: Tone; state: string } {
  return { tone, state };
}

function SystemCard({ s }: { s: System }) {
  return (
    <article className="sys-card" data-testid={`system-${s.id}`}>
      <div className="sys-head">
        <span className="kind-icon">{s.icon}</span>
        <div className="min0">
          <b>{s.name}</b>
          <small className="muted">{s.role}</small>
        </div>
        <span data-testid={`system-${s.id}-status`}>
          <StatePill tone={s.tone}>{s.state}</StatePill>
        </span>
      </div>
      <dl className="props sys-props">
        {s.rows.map(([k, v]) => (
          <Fragment key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </Fragment>
        ))}
      </dl>
      {s.link && (
        <a className="link-btn sys-link" href={s.link.href} target="_blank" rel="noreferrer">
          {s.link.text} <ExternalIcon width={14} height={14} />
        </a>
      )}
    </article>
  );
}
