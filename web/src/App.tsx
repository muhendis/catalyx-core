import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { User, UserManager } from "oidc-client-ts";
import {
  ROLES,
  ROLE_ADMIN,
  ROLE_DEVELOPER,
  completeSignIn,
  createUserManager,
  keycloakAccountUrl,
  keycloakAdminUrl,
  loadConfig,
  rolesFromToken,
  type RuntimeConfig,
} from "./auth";
import { callApi, type AdminStatus, type ApiResult } from "./api";
import { useTheme } from "./theme";
import { ConnectedSystems, UserMenu } from "./account";
import {
  ActivityIcon,
  ArrowRightIcon,
  BotIcon,
  BoxIcon,
  ChatIcon,
  CheckIcon,
  CloseIcon,
  CodeIcon,
  CommitIcon,
  ExternalIcon,
  HexIcon,
  HistoryIcon,
  HomeIcon,
  KeyIcon,
  LayersIcon,
  LockIcon,
  Logo,
  MergeIcon,
  MinusIcon,
  MoonIcon,
  NotebookIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
  SendIcon,
  ServerIcon,
  ShieldIcon,
  SunIcon,
  TagIcon,
  UsersIcon,
} from "./icons";
import { Avatar, Card, Centered, Endpoint, PageHead, PreviewToast, ResultView, Skeleton, Stat, Status } from "./ui";
import { Chats, Home, draftChat } from "./preview/chat";
import { CHATS, type Chat } from "./preview/data";
import { HardwareLayer, PlatformAgents, SoftwareLayer } from "./preview/platform";
import { Approvals, Deploys, Workspaces } from "./preview/work";

export function App() {
  const [cfg, setCfg] = useState<RuntimeConfig | null>(null);
  const [mgr, setMgr] = useState<UserManager | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    (async () => {
      const c = await loadConfig();
      const m = createUserManager(c);
      m.events.addUserLoaded(setUser);
      m.events.addUserUnloaded(() => setUser(null));
      m.events.addSilentRenewError(() => setUser(null));
      setCfg(c);
      setMgr(m);
      setUser(await completeSignIn(m));
    })()
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setReady(true));
  }, []);

  if (!ready) {
    return (
      <Centered>
        <div className="spinner" aria-label="Loading" />
      </Centered>
    );
  }
  if (error || !cfg || !mgr) {
    return (
      <Centered>
        <div className="panel-card">
          <Logo size={44} />
          <h1>Something went wrong</h1>
          <p className="error" data-testid="app-error">{error ?? "Configuration missing"}</p>
          <button className="btn btn-primary" onClick={() => window.location.assign("/")}>
            Try again
          </button>
        </div>
      </Centered>
    );
  }
  if (!user || user.expired) {
    return <Landing onSignIn={() => mgr.signinRedirect()} />;
  }
  return <Shell cfg={cfg} mgr={mgr} user={user} />;
}

// ------------------------------------------------------------------ landing

/** How a deployment happens on Catalyx: asked for in chat, approved by an admin, then merged and rolled out. */
const FLOW = [
  { icon: <ChatIcon />, title: "Ask in chat", text: "Describe what you need" },
  { icon: <ShieldIcon />, title: "Admin approves", text: "Every change is reviewed" },
  { icon: <MergeIcon />, title: "Merged and live", text: "Rolled out on the cluster" },
];

/** What every change gets from the platform. */
const FOUNDATIONS = [
  { icon: <KeyIcon />, text: "One company sign-in" },
  { icon: <UsersIcon />, text: "Roles per person" },
  { icon: <HistoryIcon />, text: "Every change on record" },
  { icon: <HexIcon />, text: "Kubernetes and OpenShift" },
];

/** The sample change in the landing preview: not live data. */
const SAMPLE_CHANGE = [
  ["model", "assistant-8b"],
  ["team", "support"],
  ["replicas", "2"],
  ["gpu", "1 per replica"],
];

/** The AI for AI manifesto: the principles behind how Catalyx builds. */
const THESES = [
  {
    title: "Say what, not how.",
    text: "You describe the outcome. The assistant writes the steps, the manifests and the checks. No one fills in a form a machine can fill in.",
  },
  {
    title: "The machine proposes. People decide.",
    text: "Every change starts as a proposal and runs only after a Catalyx admin approves it. Automation makes the work fast; it never makes the call.",
  },
  {
    title: "Every change is a diff.",
    text: "What runs is what was written, reviewed and merged. Nothing is changed by hand, and nothing changes in the dark.",
  },
  {
    title: "Nothing is forgotten.",
    text: "Who asked, who approved, what changed and when stays on record, ready for any audit.",
  },
  {
    title: "One way, everywhere.",
    text: "The same chart, the same checks and the same result, from a laptop to production.",
  },
  {
    title: "Least power by default.",
    text: "Each person holds only the permissions their work needs, and every call proves them again.",
  },
];
const NUMERALS = ["I", "II", "III", "IV", "V", "VI"];

function Landing({ onSignIn }: { onSignIn: () => void }) {
  const [manifesto, setManifesto] = useState(false);
  return (
    <div className="landing">
      <header className="lp-nav">
        <div className="lp-brand">
          <Logo size={32} />
          <span>Catalyx</span>
        </div>
        <button className="lp-nav-link" onClick={() => setManifesto(true)}>
          Manifesto
        </button>
      </header>

      <main className="lp-hero">
        <div className="lp-copy">
          <div className="lp-movement">
            <p className="lp-mark" aria-label="AI for AI">
              <span aria-hidden="true">AI</span>
              <em aria-hidden="true">for</em>
              <span aria-hidden="true">AI</span>
            </p>
            <p className="lp-thesis">
              A way of building where the machine does the work and people make the calls.{" "}
              <button className="lp-manifesto-link" data-testid="manifesto-open" onClick={() => setManifesto(true)}>
                Read the manifesto
                <ArrowRightIcon width={15} height={15} />
              </button>
            </p>
          </div>
          <h1>Deploy AI by chatting.</h1>
          <p className="lp-lead">
            Ask for a model, an agent, an MCP server, a REST API or a workspace. Catalyx prepares the change, an admin
            approves it, and it is merged and rolled out on Kubernetes or OpenShift.
          </p>
          <ol className="lp-flow">
            {FLOW.map((f) => (
              <li key={f.title}>
                <span className="lp-flow-icon">{f.icon}</span>
                <span>
                  <b>{f.title}</b>
                  <small>{f.text}</small>
                </span>
              </li>
            ))}
          </ol>
          <div className="lp-cta">
            <button className="btn btn-light btn-lg" data-testid="sign-in" onClick={onSignIn}>
              Sign in
              <ArrowRightIcon width={18} height={18} />
            </button>
            <span className="lp-cta-note">
              <LockIcon width={14} height={14} /> Company account, via Keycloak
            </span>
          </div>
        </div>

        <figure className="chat" aria-label="Preview: a model deployment asked for in chat">
          <div className="chat-bar">
            <span className="pv-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span className="chat-title">Catalyx chat</span>
            <span className="pv-tag">Preview</span>
          </div>
          <div className="chat-body">
            <div className="msg msg-user">Deploy assistant-8b for the support team: 2 replicas, 1 GPU each.</div>
            <div className="msg msg-bot">
              <span className="msg-avatar">
                <Logo size={26} />
              </span>
              <div className="msg-content">
                <p>Here is the change. It runs once a Catalyx admin approves it.</p>
                <div className="change">
                  <div className="change-head">
                    <MergeIcon width={16} height={16} />
                    <b>Change #142</b>
                    <span className="change-name">Deploy model assistant-8b</span>
                  </div>
                  <div className="change-diff">
                    {SAMPLE_CHANGE.map(([k, v]) => (
                      <code key={k}>
                        <i>+</i> {k}: {v}
                      </code>
                    ))}
                  </div>
                  <ol className="change-steps">
                    <li className="done">
                      <CheckIcon width={12} height={12} /> Requested
                    </li>
                    <li className="done">
                      <CheckIcon width={12} height={12} /> Approved by an admin
                    </li>
                    <li className="done">
                      <CheckIcon width={12} height={12} /> Merged
                    </li>
                    <li className="busy">
                      <i /> Rolling out
                    </li>
                  </ol>
                </div>
              </div>
            </div>
          </div>
          <div className="chat-input" aria-hidden="true">
            <span>Ask Catalyx to deploy a model, an agent or a workspace…</span>
            <span className="chat-send">
              <SendIcon width={15} height={15} />
            </span>
          </div>
          <figcaption>Sample conversation. Deploying by chat, with admin approval, is coming next.</figcaption>
        </figure>
      </main>

      <footer className="lp-footer">
        <ul className="lp-facts">
          {FOUNDATIONS.map((f) => (
            <li key={f.text}>
              {f.icon}
              {f.text}
            </li>
          ))}
        </ul>
        <span className="lp-footer-note">Catalyx · AI for AI</span>
      </footer>

      {manifesto && <Manifesto onClose={() => setManifesto(false)} />}
    </div>
  );
}

function Manifesto({ onClose }: { onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const opener = document.activeElement as HTMLElement | null;
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    close.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
      opener?.focus();
    };
  }, [onClose]);

  return (
    <div className="manifesto" role="dialog" aria-modal="true" aria-labelledby="manifesto-title" data-testid="manifesto">
      <div className="mf-inner">
        <div className="mf-top">
          <div className="lp-brand">
            <Logo size={28} />
            <span>Catalyx</span>
          </div>
          <button ref={close} className="mf-close" aria-label="Close the manifesto" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        <p className="mf-kicker">The manifesto</p>
        <h2 id="manifesto-title" className="mf-title">
          AI <em>for</em> AI
        </h2>
        <p className="mf-lead">
          We build AI with AI. On Catalyx the work of shipping models, agents and tools is done by a model, and every
          decision stays with people. These are the rules we hold ourselves to.
        </p>

        <ol className="mf-theses">
          {THESES.map((t, i) => (
            <li key={t.title}>
              <span className="mf-num">{NUMERALS[i]}</span>
              <h3>{t.title}</h3>
              <p>{t.text}</p>
            </li>
          ))}
        </ol>

        <p className="mf-closing">
          The process gets smarter with every change.
          <br />
          The people stay in charge.
        </p>
        <p className="mf-sign">Catalyx · AI for AI · 2026</p>
      </div>
    </div>
  );
}

function ThemeToggle() {
  const [theme, toggle] = useTheme();
  const next = theme === "dark" ? "light" : "dark";
  return (
    <button
      className="icon-btn theme-toggle"
      data-testid="theme-toggle"
      title={`Switch to ${next} mode`}
      aria-label={`Switch to ${next} mode`}
      onClick={toggle}
    >
      {theme === "dark" ? <SunIcon /> : <MoonIcon />}
    </button>
  );
}

// ------------------------------------------------------------------ signed in

function greeting(): string {
  const h = new Date().getHours();
  return h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

/** The screens of the signed-in app. Developer and Admin overview are live; the rest are previews (D38). */
type View =
  | "home"
  | "chats"
  | "approvals"
  | "workspaces"
  | "deploys"
  | "developer"
  | "admin"
  | "agents"
  | "software"
  | "hardware"
  | "systems";

const TITLES: Record<View, string> = {
  home: "Home",
  chats: "Chats",
  approvals: "Approvals",
  workspaces: "Workspaces",
  deploys: "Deploys",
  developer: "My access",
  admin: "Overview",
  agents: "Platform agents",
  software: "Software layer",
  hardware: "Hardware layer",
  systems: "Connected systems",
};

/** Views wired to the API today; every other view shows sample data. */
const LIVE: View[] = ["developer", "admin", "systems"];

function Shell({ cfg, mgr, user }: { cfg: RuntimeConfig; mgr: UserManager; user: User }) {
  const roles = useMemo(() => rolesFromToken(user.access_token, cfg.roleClient), [user, cfg]);
  const isDev = roles.includes(ROLE_DEVELOPER);
  const isAdmin = roles.includes(ROLE_ADMIN);
  const hasAccess = isDev || isAdmin;
  const username = user.profile.preferred_username ?? user.profile.sub;

  const [view, setView] = useState<View>("home");
  const [drafts, setDrafts] = useState<Chat[]>([]);
  const [chatId, setChatId] = useState(CHATS[0].id);
  const [focusKey, setFocusKey] = useState(0);

  const go = (v: View) => {
    setView(v);
    window.scrollTo(0, 0);
  };
  const newTask = () => {
    go("home");
    setFocusKey((k) => k + 1);
  };
  const startChat = (text: string) => {
    const chat = draftChat(text, drafts.length + 1);
    setDrafts((d) => [chat, ...d]);
    setChatId(chat.id);
    go("chats");
  };
  const openChat = (id: string) => {
    setChatId(id);
    go("chats");
  };
  const nav = (v: View, testId: string, icon: ReactNode) => (
    <NavItem testId={testId} icon={icon} active={view === v} onClick={() => go(v)}>
      {TITLES[v]}
    </NavItem>
  );

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <Logo size={30} />
          <span className="brand-text">
            <span className="brand">Catalyx</span>
            <small>AI for AI</small>
          </span>
        </div>

        {hasAccess && (
          <button className="btn btn-primary new-task" data-testid="new-task" onClick={newTask}>
            <PlusIcon width={16} height={16} />
            New task
          </button>
        )}

        <nav aria-label="Main">
          {hasAccess && (
            <>
              <div className="nav-label">Chat</div>
              {nav("home", "nav-home", <HomeIcon />)}
              {nav("chats", "nav-chat", <ChatIcon />)}
              {nav("approvals", "nav-approvals", <MergeIcon />)}
            </>
          )}
          {isDev && (
            <>
              <div className="nav-label">My work</div>
              {nav("workspaces", "nav-workspace", <NotebookIcon />)}
              {nav("deploys", "nav-deploys", <BoxIcon />)}
              {nav("developer", "nav-developer", <KeyIcon />)}
            </>
          )}
          {isAdmin && (
            <>
              <div className="nav-label">Platform</div>
              {nav("admin", "nav-admin", <ShieldIcon />)}
              {nav("agents", "nav-platform-agents", <BotIcon />)}
              {nav("software", "nav-software", <LayersIcon />)}
              {nav("hardware", "nav-hardware", <ServerIcon />)}
            </>
          )}
        </nav>

        <div className="sidebar-footer">
          <UserMenu
            username={username}
            email={user.profile.email}
            roles={roles}
            roleLabel={isDev && isAdmin ? "Developer · Admin" : isAdmin ? "Admin" : isDev ? "Developer" : "No role yet"}
            isDev={isDev}
            isAdmin={isAdmin}
            environment={cfg.environment}
            accountUrl={keycloakAccountUrl(cfg)}
            adminUrl={keycloakAdminUrl(cfg)}
            onMyAccess={() => go("developer")}
            onSystems={() => go("systems")}
            onOverview={() => go("admin")}
            onSignOut={() => mgr.signoutRedirect()}
          />
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div className="crumbs">
            <span>Catalyx</span>
            <span aria-hidden="true">/</span>
            <b>{TITLES[view]}</b>
            {hasAccess && !LIVE.includes(view) && <span className="pv-tag crumb-tag">Preview</span>}
          </div>
          <div className="topbar-actions">
            <span className="env-badge" data-testid="environment" title="Environment">
              <span className="dot" />
              {cfg.environment}
            </span>
            <ThemeToggle />
          </div>
        </header>

        <div className={`content${view === "chats" && hasAccess ? " content-chat" : ""}`}>
          {!hasAccess && (
            <section className="empty" data-testid="no-access">
              <div className="empty-icon">
                <LockIcon width={26} height={26} />
              </div>
              <h2>No access</h2>
              <p className="muted">
                Your account has no Catalyx role yet. Ask a Catalyx admin for <code>{ROLE_DEVELOPER}</code> or{" "}
                <code>{ROLE_ADMIN}</code>.
              </p>
            </section>
          )}
          {hasAccess && view === "home" && (
            <Home
              greeting={`${greeting()}, ${username}`}
              canApprove={isAdmin}
              focusKey={focusKey}
              onStart={startChat}
              onApprovals={() => go("approvals")}
            />
          )}
          {hasAccess && view === "chats" && (
            <Chats drafts={drafts} selected={chatId} onSelect={setChatId} onNew={newTask} onApprovals={() => go("approvals")} />
          )}
          {hasAccess && view === "approvals" && <Approvals canApprove={isAdmin} onChat={() => openChat("churn")} />}
          {isDev && view === "workspaces" && <Workspaces />}
          {isDev && view === "deploys" && <Deploys onApprovals={() => go("approvals")} />}
          {isDev && view === "developer" && <DeveloperPanel user={user} username={username} roles={roles} />}
          {isAdmin && view === "admin" && <AdminPanel user={user} cfg={cfg} />}
          {isAdmin && view === "agents" && <PlatformAgents />}
          {isAdmin && view === "software" && <SoftwareLayer />}
          {isAdmin && view === "hardware" && <HardwareLayer />}
          {isAdmin && view === "systems" && <ConnectedSystems user={user} cfg={cfg} />}
        </div>
        <PreviewToast />
      </main>
    </div>
  );
}

function DeveloperPanel({ user, username, roles }: { user: User; username: string; roles: string[] }) {
  const [result, setResult] = useState<ApiResult | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    try {
      setResult(await callApi("/api/core/status", user.access_token));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="stack" data-testid="developer-panel">
      <PageHead title={`${greeting()}, ${username}`} text="Your access on Catalyx, and a live check of the API with your token." />

      <AccessGrid roles={roles} />

      <div className="grid-2">
        <Card title="Account" icon={<KeyIcon />}>
          <div className="account-head">
            <Avatar name={username} large />
            <div className="min0">
              <div className="account-name">{username}</div>
              <div className="muted small">{user.profile.email ?? "No email"}</div>
            </div>
          </div>
          <dl className="props">
            <dt>Subject</dt>
            <dd>
              <code className="truncate">{user.profile.sub}</code>
            </dd>
            <dt>Roles</dt>
            <dd className="chips" data-testid="roles">
              {roles.length ? roles.map((r) => <span key={r} className="chip">{r}</span>) : "—"}
            </dd>
          </dl>
        </Card>

        <Card
          title="API check"
          icon={<ActivityIcon />}
          actions={
            <button className="btn btn-primary" data-testid="run-core-check" onClick={run} disabled={busy}>
              {busy ? <span className="spinner spinner-sm" /> : <PlayIcon width={14} height={14} />}
              {busy ? "Running…" : "Run check"}
            </button>
          }
        >
          <Endpoint method="GET" path="/api/core/status" />
          <p className="muted small">The API checks the token's signature, issuer, audience and expiry, then your role.</p>
          {result ? (
            <ResultView testId="core-result" result={result} />
          ) : (
            <div className="placeholder">Run the check to see the API's answer.</div>
          )}
        </Card>
      </div>
    </section>
  );
}

function AdminPanel({ user, cfg }: { user: User; cfg: RuntimeConfig }) {
  const [result, setResult] = useState<ApiResult | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      setResult(await callApi("/api/admin/status", user.access_token));
    } finally {
      setBusy(false);
    }
  }, [user]);
  useEffect(() => {
    load();
  }, [load]);

  const body = result?.status === 200 ? (result.body as AdminStatus) : null;
  const healthy = body ? body.core.api === "ok" && body.core.keycloak_jwks === "ok" : null;

  return (
    <section className="stack" data-testid="admin-panel">
      <PageHead
        title="Admin"
        text={
          healthy === null
            ? "Deployment health and access management."
            : healthy
              ? "All systems healthy. Manage who may do what below."
              : "Something needs attention: see the health cards."
        }
      />

      <div className="stats">
        <Stat icon={<ActivityIcon />} label="Core API" value={body ? <Status value={body.core.api} /> : <Skeleton />} />
        <Stat
          icon={<KeyIcon />}
          label="Keycloak keys"
          value={body ? <Status value={body.core.keycloak_jwks} /> : <Skeleton />}
          hint={body ? `${body.core.keycloak_jwks_keys ?? 0} signing ${body.core.keycloak_jwks_keys === 1 ? "key" : "keys"} loaded` : undefined}
        />
        <Stat icon={<TagIcon />} label="Version" value={body ? <span className="stat-big">{body.version}</span> : <Skeleton />} />
        <Stat
          icon={<CommitIcon />}
          label="Commit"
          value={body ? <code className="stat-big mono">{body.commit.slice(0, 12)}</code> : <Skeleton />}
        />
      </div>

      <div className="grid-2">
        <Card
          title="Deployment"
          icon={<LayersIcon />}
          actions={
            <button className="btn btn-ghost" onClick={load} disabled={busy}>
              <RefreshIcon width={14} height={14} className={busy ? "spin" : undefined} />
              Refresh
            </button>
          }
        >
          {body ? (
            <dl className="props">
              <dt>Environment</dt>
              <dd data-testid="admin-environment">{body.environment}</dd>
              <dt>Version</dt>
              <dd data-testid="admin-version">{body.version}</dd>
              <dt>Commit</dt>
              <dd data-testid="admin-commit">
                <code>{body.commit}</code>
              </dd>
            </dl>
          ) : (
            <div className="placeholder">Loading…</div>
          )}
          {result && <ResultView testId="admin-result" result={result} collapsed />}
        </Card>

        <Card title="Access management" icon={<ShieldIcon />}>
          <p className="muted small">
            Permissions are client roles of <code>catalyx-api</code> in Keycloak. Members of <code>catalyx-admins</code>{" "}
            grant them in the realm's admin console with their own Catalyx account.
          </p>
          <ol className="steps">
            <li>
              <b>Users</b>, the user, <b>Role mapping</b>
            </li>
            <li>
              <b>Assign role</b>, filter by clients, <code>catalyx-api</code>
            </li>
            <li>Pick the role. It applies at the user's next token refresh, within 5 minutes</li>
          </ol>
          <ul className="role-list">
            {ROLES.map((r) => (
              <li key={r.id}>
                <code>{r.id}</code>
                <span className="muted small">{r.description}</span>
              </li>
            ))}
          </ul>
          <a
            className="btn btn-primary"
            href={keycloakAdminUrl(cfg)}
            target="_blank"
            rel="noreferrer"
            data-testid="keycloak-admin-link"
          >
            Open Keycloak admin console
            <ExternalIcon width={14} height={14} />
          </a>
        </Card>
      </div>
    </section>
  );
}

const ROLE_ICONS: Record<string, ReactNode> = {
  "catalyx-developer": <CodeIcon />,
  "catalyx-admin": <ShieldIcon />,
  "catalyx-model-host": <BoxIcon />,
};

/** The user's access at a glance: every Catalyx role, granted or not. Display only. */
function AccessGrid({ roles }: { roles: string[] }) {
  return (
    <div className="access-grid">
      {ROLES.map((r) => {
        const granted = roles.includes(r.id);
        return (
          <div key={r.id} className={`access-tile${granted ? " granted" : ""}`}>
            <div className="access-top">
              <span className="access-icon">{ROLE_ICONS[r.id]}</span>
              <span className={`access-state${granted ? " on" : ""}`}>
                {granted ? <CheckIcon width={13} height={13} /> : <MinusIcon width={13} height={13} />}
                {granted ? "Granted" : "Not granted"}
              </span>
            </div>
            <div className="access-label">{r.label}</div>
            <div className="muted small">{r.description}</div>
            <code className="access-role">{r.id}</code>
          </div>
        );
      })}
    </div>
  );
}

function NavItem(props: { children: ReactNode; icon: ReactNode; testId: string; active?: boolean; onClick: () => void }) {
  return (
    <button
      className={`nav-item${props.active ? " active" : ""}`}
      data-testid={props.testId}
      aria-current={props.active ? "page" : undefined}
      onClick={props.onClick}
    >
      <span className="nav-icon">{props.icon}</span>
      <span className="nav-text">{props.children}</span>
    </button>
  );
}
