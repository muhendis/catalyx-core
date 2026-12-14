import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { User, UserManager } from "oidc-client-ts";
import {
  ROLES,
  ROLE_ADMIN,
  ROLE_DEVELOPER,
  completeSignIn,
  createUserManager,
  keycloakAdminUrl,
  loadConfig,
  rolesFromToken,
  type RuntimeConfig,
} from "./auth";
import { callApi, type ApiResult } from "./api";
import { useTheme } from "./theme";
import {
  ActivityIcon,
  BotIcon,
  BoxIcon,
  CheckIcon,
  CodeIcon,
  CommitIcon,
  ExternalIcon,
  KeyIcon,
  LayersIcon,
  LockIcon,
  Logo,
  LogOutIcon,
  MinusIcon,
  MoonIcon,
  PlayIcon,
  PlugIcon,
  RefreshIcon,
  ServerIcon,
  ShieldIcon,
  SunIcon,
  TagIcon,
} from "./icons";

type View = "developer" | "admin";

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
        <div className="auth-card">
          <Logo size={44} />
          <h1>Something went wrong</h1>
          <p className="error" data-testid="app-error">{error ?? "Configuration missing"}</p>
          <button className="btn btn-primary btn-block" onClick={() => window.location.assign("/")}>
            Retry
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

/** What developers do on Catalyx. Shown on the sign-in page. */
const CAPABILITIES = [
  { icon: <BoxIcon />, title: "Models", text: "Host and serve models behind a secure, versioned endpoint." },
  { icon: <BotIcon />, title: "Agents", text: "Deploy AI agents that use your models, tools and data." },
  { icon: <PlugIcon />, title: "MCP servers", text: "Publish tools and data to agents over the Model Context Protocol." },
  { icon: <ServerIcon />, title: "REST APIs", text: "Ship services with sign-in and role checks built in." },
];

function Landing({ onSignIn }: { onSignIn: () => void }) {
  return (
    <div className="landing">
      <section className="landing-hero">
        <div className="landing-brand">
          <Logo size={36} />
          <span>Catalyx</span>
        </div>

        <div className="landing-copy">
          <p className="eyebrow">AI platform</p>
          <h1>Build, deploy and run AI services in one place.</h1>
          <p className="lead">
            Catalyx is where developers take models, agents, MCP servers and REST APIs from code to a running
            deployment, on Kubernetes and OpenShift, with sign-in and permissions built in.
          </p>
        </div>

        <ul className="capabilities">
          {CAPABILITIES.map((c) => (
            <li key={c.title}>
              <span className="cap-icon">{c.icon}</span>
              <div>
                <h3>{c.title}</h3>
                <p>{c.text}</p>
              </div>
            </li>
          ))}
        </ul>

        <ul className="trust">
          <li>Single sign-on</li>
          <li>Role-based access</li>
          <li>Audit trail</li>
          <li>Kubernetes &amp; OpenShift</li>
        </ul>
      </section>

      <section className="landing-auth">
        <div className="landing-tools">
          <ThemeToggle />
        </div>
        <div className="auth-card">
          <Logo size={48} />
          <h2>Sign in to Catalyx</h2>
          <p className="muted">Use your company account. What you can open depends on the roles your admin gives you.</p>
          <button className="btn btn-primary btn-block btn-lg" data-testid="sign-in" onClick={onSignIn}>
            Sign in
          </button>
          <p className="auth-foot">
            <LockIcon width={14} height={14} /> Secured by Keycloak · OpenID Connect
          </p>
        </div>
        <p className="landing-note">Model, agent, MCP and API deployments roll out in stages.</p>
      </section>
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

function Shell({ cfg, mgr, user }: { cfg: RuntimeConfig; mgr: UserManager; user: User }) {
  const roles = useMemo(() => rolesFromToken(user.access_token, cfg.roleClient), [user, cfg]);
  const isDev = roles.includes(ROLE_DEVELOPER);
  const isAdmin = roles.includes(ROLE_ADMIN);
  const [view, setView] = useState<View | null>(isDev ? "developer" : isAdmin ? "admin" : null);
  const username = user.profile.preferred_username ?? user.profile.sub;

  const titles: Record<View, [string, string]> = {
    developer: ["Developer", `Welcome back, ${username}`],
    admin: ["Admin", "Deployment health and access management"],
  };
  const [title, subtitle] = view ? titles[view] : ["Catalyx", "Your workspace"];

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <Logo size={30} />
          <span className="brand">Catalyx</span>
          <span className="brand-tag">Core</span>
        </div>

        <nav aria-label="Main">
          {(isDev || isAdmin) && <div className="nav-label">Panels</div>}
          {isDev && (
            <NavItem testId="nav-developer" icon={<CodeIcon />} active={view === "developer"} onClick={() => setView("developer")}>
              Developer
            </NavItem>
          )}
          {isAdmin && (
            <NavItem testId="nav-admin" icon={<ShieldIcon />} active={view === "admin"} onClick={() => setView("admin")}>
              Admin
            </NavItem>
          )}
          <div className="nav-label">Platform</div>
          <NavItem testId="nav-models" icon={<BoxIcon />} disabled>
            Models
          </NavItem>
          <NavItem testId="nav-agents" icon={<BotIcon />} disabled>
            Agents
          </NavItem>
          <NavItem testId="nav-mcp" icon={<PlugIcon />} disabled>
            MCP servers
          </NavItem>
          <NavItem testId="nav-apis" icon={<ServerIcon />} disabled>
            REST APIs
          </NavItem>
          <NavItem testId="nav-workspace" icon={<LayersIcon />} disabled>
            Workspace
          </NavItem>
        </nav>

        <div className="sidebar-footer">
          <div className="user-card">
            <Avatar name={username} />
            <div className="user-meta">
              <div className="user-name" data-testid="username">{username}</div>
              <div className="user-sub">
                {roles.length} {roles.length === 1 ? "role" : "roles"}
              </div>
            </div>
            <button
              className="icon-btn"
              data-testid="sign-out"
              title="Sign out"
              aria-label="Sign out"
              onClick={() => mgr.signoutRedirect()}
            >
              <LogOutIcon />
            </button>
          </div>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div>
            <h1 className="page-title">{title}</h1>
            <p className="page-subtitle">{subtitle}</p>
          </div>
          <div className="topbar-actions">
            <span className="env-badge" data-testid="environment" title="Environment">
              <span className="dot" />
              {cfg.environment}
            </span>
            <ThemeToggle />
          </div>
        </header>

        <div className="content">
          {view === "developer" && <DeveloperPanel user={user} username={username} roles={roles} />}
          {view === "admin" && <AdminPanel user={user} cfg={cfg} />}
          {view === null && (
            <section className="empty" data-testid="no-access">
              <div className="empty-icon">
                <LockIcon width={28} height={28} />
              </div>
              <h2>No access</h2>
              <p className="muted">
                Your account has no Catalyx role yet. Ask a Catalyx admin for <code>{ROLE_DEVELOPER}</code> or{" "}
                <code>{ROLE_ADMIN}</code>.
              </p>
            </section>
          )}
        </div>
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
      <AccessGrid roles={roles} />

      <div className="grid-2">
        <Card title="Account" icon={<KeyIcon />}>
          <div className="account-head">
            <Avatar name={username} large />
            <div>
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
          title="Core API check"
          icon={<ActivityIcon />}
          actions={
            <button className="btn btn-primary" data-testid="run-core-check" onClick={run} disabled={busy}>
              {busy ? <span className="spinner spinner-sm" /> : <PlayIcon width={14} height={14} />}
              {busy ? "Running…" : "Run check"}
            </button>
          }
        >
          <Endpoint method="GET" path="/api/core/status" />
          <p className="muted small">
            Calls the API with your token. The API checks the signature, issuer, audience, expiry and your role.
          </p>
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

  return (
    <section className="stack" data-testid="admin-panel">
      <div className="stats">
        <Stat icon={<ActivityIcon />} label="Core API" value={body ? <Status value={body.core.api} /> : <Skeleton />} />
        <Stat
          icon={<KeyIcon />}
          label="Keycloak keys"
          value={body ? <Status value={body.core.keycloak_jwks} /> : <Skeleton />}
          hint={body ? `${body.core.keycloak_jwks_keys ?? 0} signing keys loaded` : undefined}
        />
        <Stat icon={<TagIcon />} label="Version" value={body ? <span className="stat-text">{body.version}</span> : <Skeleton />} />
        <Stat
          icon={<CommitIcon />}
          label="Commit"
          value={body ? <code className="stat-text">{body.commit.slice(0, 12)}</code> : <Skeleton />}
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
            Permissions are client roles of <code>catalyx-api</code> in Keycloak. As a member of{" "}
            <code>catalyx-admins</code>, grant or revoke them in the realm's admin console with your Catalyx account.
          </p>
          <ol className="steps">
            <li>
              <b>Users</b> → the user → <b>Role mapping</b>
            </li>
            <li>
              <b>Assign role</b> → filter by clients → <code>catalyx-api</code>
            </li>
            <li>Choose the role. It applies at the user's next token refresh, within 5 minutes</li>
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

interface AdminStatus {
  environment: string;
  version: string;
  commit: string;
  core: { api: string; keycloak_jwks: string; keycloak_jwks_keys?: number };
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
            <div className="access-icon">{ROLE_ICONS[r.id]}</div>
            <div className="access-body">
              <div className="access-label">{r.label}</div>
              <div className="muted small">{r.description}</div>
            </div>
            <span className={`access-state${granted ? " on" : ""}`}>
              {granted ? <CheckIcon width={14} height={14} /> : <MinusIcon width={14} height={14} />}
              {granted ? "Granted" : "Not granted"}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Card(props: { title: string; icon?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="card">
      <div className="card-head">
        <div className="card-title">
          {props.icon && <span className="card-icon">{props.icon}</span>}
          <h3>{props.title}</h3>
        </div>
        {props.actions}
      </div>
      <div className="card-body">{props.children}</div>
    </div>
  );
}

function Stat(props: { icon: ReactNode; label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="stat">
      <div className="stat-head">
        <span className="stat-icon">{props.icon}</span>
        {props.label}
      </div>
      <div className="stat-value">{props.value}</div>
      {props.hint && <div className="muted small">{props.hint}</div>}
    </div>
  );
}

function Endpoint({ method, path }: { method: string; path: string }) {
  return (
    <div className="endpoint">
      <span className="method">{method}</span>
      <code>{path}</code>
    </div>
  );
}

function Avatar({ name, large }: { name: string; large?: boolean }) {
  const initials = name.replace(/[^a-zA-Z0-9]/g, "").slice(0, 2).toUpperCase() || "?";
  return <span className={`avatar${large ? " avatar-lg" : ""}`}>{initials}</span>;
}

function Skeleton() {
  return <span className="skeleton" />;
}

function Status({ value }: { value: string }) {
  const ok = value === "ok";
  return (
    <span className={ok ? "pill ok" : "pill bad"}>
      <span className="dot" />
      {ok ? "Healthy" : value}
    </span>
  );
}

function ResultView({ result, testId, collapsed }: { result: ApiResult; testId: string; collapsed?: boolean }) {
  const ok = result.status >= 200 && result.status < 300;
  const json = typeof result.body === "string" ? result.body : JSON.stringify(result.body, null, 2);
  return (
    <div className="result" data-testid={testId}>
      <div className="result-head">
        <span className={ok ? "pill ok" : "pill bad"} data-testid={`${testId}-status`}>
          HTTP {result.status}
        </span>
        <span className="muted small">{result.ms} ms</span>
      </div>
      {collapsed ? (
        <details>
          <summary>Raw response</summary>
          <pre>{json}</pre>
        </details>
      ) : (
        <pre>{json}</pre>
      )}
    </div>
  );
}

function NavItem(props: {
  children: ReactNode;
  icon: ReactNode;
  testId: string;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      className={`nav-item${props.active ? " active" : ""}`}
      data-testid={props.testId}
      disabled={props.disabled}
      aria-disabled={props.disabled}
      aria-current={props.active ? "page" : undefined}
      onClick={props.onClick}
    >
      <span className="nav-icon">{props.icon}</span>
      <span className="nav-text">{props.children}</span>
      {props.disabled && <span className="soon">Coming soon</span>}
    </button>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="centered">
      <div className="backdrop" aria-hidden="true" />
      {children}
    </div>
  );
}
