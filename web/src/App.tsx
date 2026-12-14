import { useEffect, useMemo, useState } from "react";
import type { User, UserManager } from "oidc-client-ts";
import {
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

  if (!ready) return <Centered>Loading…</Centered>;
  if (error || !cfg || !mgr) {
    return (
      <Centered>
        <p className="error" data-testid="app-error">{error ?? "Configuration missing"}</p>
        <button onClick={() => window.location.assign("/")}>Retry</button>
      </Centered>
    );
  }
  if (!user || user.expired) {
    return (
      <Centered>
        <h1 className="brand">Catalyx</h1>
        <p className="muted">Sign in with your Catalyx account.</p>
        <button data-testid="sign-in" onClick={() => mgr.signinRedirect()}>
          Sign in
        </button>
      </Centered>
    );
  }
  return <Shell cfg={cfg} mgr={mgr} user={user} />;
}

function Shell({ cfg, mgr, user }: { cfg: RuntimeConfig; mgr: UserManager; user: User }) {
  const roles = useMemo(() => rolesFromToken(user.access_token, cfg.roleClient), [user, cfg]);
  const isDev = roles.includes(ROLE_DEVELOPER);
  const isAdmin = roles.includes(ROLE_ADMIN);
  const [view, setView] = useState<View | null>(isDev ? "developer" : isAdmin ? "admin" : null);
  const username = user.profile.preferred_username ?? user.profile.sub;

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">Catalyx</div>
        <nav>
          {isDev && (
            <NavItem testId="nav-developer" active={view === "developer"} onClick={() => setView("developer")}>
              Developer
            </NavItem>
          )}
          {isAdmin && (
            <NavItem testId="nav-admin" active={view === "admin"} onClick={() => setView("admin")}>
              Admin
            </NavItem>
          )}
          <NavItem testId="nav-models" disabled>
            Models
          </NavItem>
          <NavItem testId="nav-workspace" disabled>
            Workspace
          </NavItem>
        </nav>
        <div className="sidebar-footer">
          <span className="env" data-testid="environment">{cfg.environment}</span>
          <div className="user" data-testid="username">{username}</div>
          <button className="link" data-testid="sign-out" onClick={() => mgr.signoutRedirect()}>
            Sign out
          </button>
        </div>
      </aside>
      <main className="content">
        {view === "developer" && <DeveloperPanel user={user} username={username} roles={roles} />}
        {view === "admin" && <AdminPanel user={user} cfg={cfg} />}
        {view === null && (
          <section data-testid="no-access">
            <h2>No access</h2>
            <p className="muted">
              Your account has no Catalyx role. Ask an administrator for <code>{ROLE_DEVELOPER}</code> or{" "}
              <code>{ROLE_ADMIN}</code>.
            </p>
          </section>
        )}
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
    <section data-testid="developer-panel">
      <h2>Developer Panel</h2>
      <div className="card">
        <h3>Signed-in account</h3>
        <dl>
          <dt>Username</dt>
          <dd>{username}</dd>
          <dt>Email</dt>
          <dd>{user.profile.email ?? "—"}</dd>
          <dt>Roles</dt>
          <dd data-testid="roles">{roles.join(", ") || "—"}</dd>
        </dl>
      </div>
      <div className="card">
        <h3>Core API check</h3>
        <p className="muted">
          <code>GET /api/core/status</code>
        </p>
        <button data-testid="run-core-check" onClick={run} disabled={busy}>
          {busy ? "Running…" : "Run check"}
        </button>
        {result && <ResultView testId="core-result" result={result} />}
      </div>
    </section>
  );
}

function AdminPanel({ user, cfg }: { user: User; cfg: RuntimeConfig }) {
  const [result, setResult] = useState<ApiResult | null>(null);

  const load = async () => setResult(await callApi("/api/admin/status", user.access_token));
  useEffect(() => {
    load();
  }, []);

  const body = result?.status === 200 ? (result.body as AdminStatus) : null;

  return (
    <section data-testid="admin-panel">
      <h2>Admin Panel</h2>
      <div className="card">
        <h3>Deployment</h3>
        {body ? (
          <dl>
            <dt>Environment</dt>
            <dd data-testid="admin-environment">{body.environment}</dd>
            <dt>Version</dt>
            <dd data-testid="admin-version">{body.version}</dd>
            <dt>Commit</dt>
            <dd data-testid="admin-commit">
              <code>{body.commit}</code>
            </dd>
            <dt>Core API</dt>
            <dd>
              <Status value={body.core.api} />
            </dd>
            <dt>Keycloak JWKS</dt>
            <dd>
              <Status value={body.core.keycloak_jwks} />
            </dd>
          </dl>
        ) : (
          <p className="muted">Loading…</p>
        )}
        <button onClick={load}>Refresh</button>
        {result && <ResultView testId="admin-result" result={result} />}
      </div>
      <div className="card">
        <h3>Permissions</h3>
        <p className="muted">
          Grant or revoke permissions such as <code>catalyx-model-host</code> in Keycloak: Users → the user →
          Role mapping → Assign role → filter by clients → <code>catalyx-api</code>. Sign in with your Catalyx
          account (members of the <code>catalyx-admins</code> group). Changes apply at the user's next token
          refresh, within 5 minutes.
        </p>
        <a className="button" href={keycloakAdminUrl(cfg)} target="_blank" rel="noreferrer" data-testid="keycloak-admin-link">
          Open Keycloak admin console
        </a>
      </div>
    </section>
  );
}

interface AdminStatus {
  environment: string;
  version: string;
  commit: string;
  core: { api: string; keycloak_jwks: string };
}

function Status({ value }: { value: string }) {
  return <span className={value === "ok" ? "pill ok" : "pill bad"}>{value}</span>;
}

function ResultView({ result, testId }: { result: ApiResult; testId: string }) {
  const ok = result.status >= 200 && result.status < 300;
  return (
    <div className="result" data-testid={testId}>
      <span className={ok ? "pill ok" : "pill bad"} data-testid={`${testId}-status`}>
        HTTP {result.status}
      </span>
      <pre>{typeof result.body === "string" ? result.body : JSON.stringify(result.body, null, 2)}</pre>
    </div>
  );
}

function NavItem(props: {
  children: React.ReactNode;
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
      onClick={props.onClick}
    >
      <span>{props.children}</span>
      {props.disabled && <span className="soon">Coming soon</span>}
    </button>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="centered">{children}</div>;
}
