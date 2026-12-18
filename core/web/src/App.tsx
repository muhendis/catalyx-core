import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { User, UserManager } from "oidc-client-ts";
import {
  ROLE_ADMIN,
  ROLE_DEVELOPER,
  completeSignIn,
  createUserManager,
  signIn,
  keycloakAccountUrl,
  keycloakAdminUrl,
  loadConfig,
  rolesFromToken,
  type RuntimeConfig,
} from "./auth";
import type { TryClient } from "./api";
import { useTheme } from "./theme";
import { UserMenu } from "./account";
import { Systems } from "./systems";
import { AccessTokens } from "./credentials";
import { Playground } from "./playground";
import { AdminPanel, type OverviewTarget } from "./admin";
import {
  ActivityIcon,
  ArrowRightIcon,
  BotIcon,
  BoxIcon,
  ChatIcon,
  CheckIcon,
  CloseIcon,
  ExternalIcon,
  HexIcon,
  HistoryIcon,
  HomeIcon,
  KeyIcon,
  LayersIcon,
  LockIcon,
  Logo,
  MergeIcon,
  MoonIcon,
  NetworkIcon,
  NotebookIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  ServerIcon,
  ShieldIcon,
  SunIcon,
  UserIcon,
  UsersIcon,
  WindowIcon,
} from "./icons";
import { Centered, EmptyState, PreviewToast } from "./ui";
import { Chats, Home, draftChat } from "./preview/chat";
import { HomeLive } from "./home-glance";
import { CommandPalette, PALETTE_KEY, isPaletteKey, type PaletteItem } from "./palette";
import { CHATS, type Chat } from "./preview/data";
import { HardwareLayer, PlatformAgents, SoftwareLayer } from "./preview/platform";
import { Approvals, Deploys } from "./preview/work";
import { Workspaces } from "./workspaces";
import { Apps } from "./apps";
import { ConsoleWorkspaces, useAwaitingDeletion, type ConsoleTab } from "./console-workspaces";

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
          <Logo size={36} />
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
    return <Landing environment={cfg.environment} onSignIn={() => signIn(mgr)} />;
  }
  return <Shell cfg={cfg} mgr={mgr} user={user} />;
}

// ------------------------------------------------------------------ landing

/** How a deployment happens on Catalyx: asked for in chat, approved by an admin, then merged and rolled out. */
/** What a person can do in Catalyx today (the live screens), said before sign-in. */
const TODAY = [
  { icon: <NotebookIcon />, title: "Workspaces", text: "JupyterLab and VS Code notebooks, on your own or with your team" },
  { icon: <KeyIcon />, title: "Access tokens", text: "Let a program call the published apps through the API gateway" },
  { icon: <PlayIcon />, title: "Playground", text: "Try an app with a token and copy the request as curl" },
  { icon: <NetworkIcon />, title: "Systems", text: "See which parts of the platform work right now" },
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

function Landing({ environment, onSignIn }: { environment: string; onSignIn: () => void }) {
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
          <p className="lp-mark" aria-label="AI for AI">
            <span aria-hidden="true">AI</span>
            <em aria-hidden="true">for</em>
            <span aria-hidden="true">AI</span>
          </p>
          <p className="lp-thesis">
            The machine does the work, people make the calls.{" "}
            <button className="lp-manifesto-link" data-testid="manifesto-open" onClick={() => setManifesto(true)}>
              Read the manifesto
              <ArrowRightIcon width={15} height={15} />
            </button>
          </p>
          <h1>The company&apos;s platform for building and running AI.</h1>
          <p className="lp-lead">
            Notebooks, access to the published models and apps, and the state of every system, behind one sign-in.
          </p>
          <div className="lp-cta">
            <button className="btn btn-primary btn-lg" data-testid="sign-in" onClick={onSignIn}>
              Sign in
              <ArrowRightIcon width={18} height={18} />
            </button>
            <span className="lp-cta-note">
              <LockIcon width={14} height={14} /> With your company account
            </span>
          </div>
          <p className="lp-help">No access after signing in? A Catalyx admin gives you a role.</p>
        </div>

        <div className="lp-side">
          <section className="lp-today" aria-labelledby="lp-today-title">
            <h2 id="lp-today-title">What you can do today</h2>
            <ul>
              {TODAY.map((t) => (
                <li key={t.title}>
                  <span className="lp-today-icon">{t.icon}</span>
                  <span>
                    <b>{t.title}</b>
                    <small>{t.text}</small>
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <figure className="chat" aria-label="Coming next: a model deployment asked for in chat (sample)">
            <div className="chat-bar">
              <span className="chat-title">Coming next: deploy by chat</span>
              <span className="pv-tag">Preview</span>
            </div>
            <div className="chat-body">
              <div className="msg msg-user">Deploy assistant-8b for the support team: 2 replicas, 1 GPU each.</div>
              <div className="msg msg-bot">
                <span className="msg-avatar">
                  <Logo size={26} />
                </span>
                <div className="msg-content">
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
                        <CheckIcon width={12} height={12} /> Asked in chat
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
            <figcaption>Sample conversation: nothing here runs yet.</figcaption>
          </figure>
        </div>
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
        <span className="lp-footer-note" data-testid="landing-environment">
          <i aria-hidden="true" /> {environment}
        </span>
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

function ThemeToggle({ theme, toggle }: { theme: "light" | "dark"; toggle: () => void }) {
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

/** The screens of the signed-in app. Those in LIVE are wired to the API; the rest are previews (D38). */
type View =
  | "home"
  | "chats"
  | "approvals"
  | "workspaces"
  | "apps"
  | "deploys"
  | "tokens"
  | "playground"
  | "admin"
  | "agents"
  | "software"
  | "hardware"
  | "status"
  | "systems"
  | "wsadmin";

const TITLES: Record<View, string> = {
  home: "Home",
  chats: "Chats",
  approvals: "Approvals",
  workspaces: "Workspaces",
  apps: "Apps",
  deploys: "Deploys",
  tokens: "Access tokens",
  playground: "Playground",
  status: "Systems",
  admin: "Platform overview",
  agents: "Platform agents",
  software: "Software layer",
  hardware: "Hardware layer",
  systems: "Systems",
  wsadmin: "Workspaces",
};

/** Each screen's icon, the same in the sidebar and the command palette. */
const ICONS: Record<View, ReactNode> = {
  home: <HomeIcon />,
  chats: <ChatIcon />,
  approvals: <MergeIcon />,
  workspaces: <NotebookIcon />,
  apps: <WindowIcon />,
  deploys: <BoxIcon />,
  tokens: <KeyIcon />,
  playground: <PlayIcon />,
  status: <NetworkIcon />,
  admin: <ActivityIcon />,
  wsadmin: <NotebookIcon />,
  agents: <BotIcon />,
  software: <LayersIcon />,
  hardware: <ServerIcon />,
  systems: <NetworkIcon />,
};
/** The app's screens in sidebar order (the console's are CONSOLE). */
const APP: View[] = ["home", "chats", "approvals", "workspaces", "apps", "deploys", "tokens", "playground", "status"];
/** More words the command palette finds a screen by. */
const KEYWORDS: Partial<Record<View, string>> = {
  tokens: "credentials client secret oauth",
  playground: "curl try call api gateway",
  status: "health state down",
  workspaces: "notebooks jupyter vscode kubeflow",
  apps: "deploy host api rest mcp a2a agent service image container",
  wsadmin: "notebooks plans exceptions deletions images audit",
  admin: "overview",
};

/** The admin console's screens: reached with the Console button, admins only (D40). */
const CONSOLE: View[] = ["admin", "wsadmin", "agents", "software", "hardware", "systems"];

/** Each screen's address (#/…), so back, refresh and a shared link open the same screen. */
const PATHS: Record<View, string> = {
  home: "home",
  chats: "chats",
  approvals: "approvals",
  workspaces: "workspaces",
  apps: "apps",
  deploys: "deploys",
  tokens: "access-tokens",
  playground: "playground",
  status: "systems",
  admin: "console",
  wsadmin: "console/workspaces",
  agents: "console/agents",
  software: "console/software",
  hardware: "console/hardware",
  systems: "console/systems",
};
/** The screen of an address; the console's only for admins, anything else is Home. One app (#/apps/<name>)
 * is on the Apps screen, which reads the name itself. */
function viewOf(hash: string, isAdmin: boolean): View {
  const path = hash.replace(/^#\/?/, "");
  if (/^apps\/[^/]+$/.test(path)) return "apps";
  const v = (Object.keys(PATHS) as View[]).find((k) => PATHS[k] === path);
  return v && (isAdmin || !CONSOLE.includes(v)) ? v : "home";
}

/** Views wired to the API today; every other view shows sample data. */
const LIVE: View[] = ["workspaces", "apps", "tokens", "playground", "status", "admin", "wsadmin", "systems"];

function Shell({ cfg, mgr, user }: { cfg: RuntimeConfig; mgr: UserManager; user: User }) {
  const roles = useMemo(() => rolesFromToken(user.access_token, cfg.roleClient), [user, cfg]);
  const isDev = roles.includes(ROLE_DEVELOPER);
  const isAdmin = roles.includes(ROLE_ADMIN);
  const hasAccess = isDev || isAdmin;
  const username = user.profile.preferred_username ?? user.profile.sub;

  const [view, setView] = useState<View>(() => viewOf(window.location.hash, isAdmin));
  // The last screen of each area, so the Console button returns to where the user was.
  const [lastApp, setLastApp] = useState<View>(() => (CONSOLE.includes(view) ? "home" : view));
  const [lastConsole, setLastConsole] = useState<View>(() => (CONSOLE.includes(view) ? view : "admin"));
  const inConsole = isAdmin && CONSOLE.includes(view);
  const [drafts, setDrafts] = useState<Chat[]>([]);
  const [chatId, setChatId] = useState(CHATS[0].id);
  // On a narrow screen Chats shows the list or one conversation: a chat opened from Home, a new task or the
  // list shows its conversation; the sidebar and the palette show the list.
  const [chatOpen, setChatOpen] = useState(false);
  const [focusKey, setFocusKey] = useState(0);
  const [theme, toggleTheme] = useTheme();
  const [palette, setPalette] = useState(false);

  const showView = (v: View) => {
    if (CONSOLE.includes(v)) setLastConsole(v);
    else setLastApp(v);
    setView(v);
    setWsTab(undefined);
    window.scrollTo(0, 0);
  };
  // Counts the times a screen was chosen, so choosing the screen one is on starts it afresh (Apps: back to its list).
  const [chosen, setChosen] = useState(0);
  const go = (v: View) => {
    if (window.location.hash !== `#/${PATHS[v]}`) window.history.pushState(null, "", `#/${PATHS[v]}`);
    setChosen((n) => n + 1);
    showView(v);
  };
  // Back and forward, and an address typed or pasted while signed in.
  useEffect(() => {
    const onMove = () => showView(viewOf(window.location.hash, isAdmin));
    window.addEventListener("popstate", onMove);
    return () => window.removeEventListener("popstate", onMove);
  }, [isAdmin]);
  // The address names the screen from the start; the tab title too.
  useEffect(() => {
    const here = window.location.hash;
    if (here !== `#/${PATHS[view]}` && !(view === "apps" && here.startsWith("#/apps/"))) window.history.replaceState(null, "", `#/${PATHS[view]}`);
    document.title = view === "home" ? "Catalyx" : `${TITLES[view]} – Catalyx${CONSOLE.includes(view) ? " console" : ""}`;
  }, [view]);
  // A row of the Platform overview leads to the Systems page or to Workspaces → Awaiting deletion.
  const [wsTab, setWsTab] = useState<ConsoleTab | undefined>(undefined);
  const openFromOverview = (target: OverviewTarget) => {
    go(target === "systems" ? "systems" : "wsadmin");
    if (target === "deletions") setWsTab("deletions");
  };
  const newTask = () => {
    go("home");
    setFocusKey((k) => k + 1);
  };
  const startChat = (text: string) => {
    const chat = draftChat(text, drafts.length + 1);
    setDrafts((d) => [chat, ...d]);
    setChatId(chat.id);
    setChatOpen(true);
    go("chats");
  };
  const openChat = (id: string) => {
    setChatId(id);
    setChatOpen(true);
    go("chats");
  };
  const toggleConsole = () => go(inConsole ? lastApp : lastConsole);
  /** A screen opened from the sidebar or the palette: Chats starts at its list. */
  const visit = (v: View) => {
    if (v === "chats") setChatOpen(false);
    go(v);
  };
  // ⌘K / Ctrl K opens the command palette (and closes it again).
  useEffect(() => {
    if (!hasAccess) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isPaletteKey(e)) return;
      e.preventDefault();
      setPalette((p) => !p);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hasAccess]);
  const screen = (v: View, group: string): PaletteItem => ({
    id: PATHS[v].replace(/\//g, "-"),
    label: TITLES[v],
    group,
    icon: ICONS[v],
    hint: LIVE.includes(v) ? undefined : "Preview",
    keywords: KEYWORDS[v],
    run: () => visit(v),
  });
  const paletteItems: PaletteItem[] = [
    ...APP.map((v) => screen(v, "Go to")),
    ...(isAdmin ? CONSOLE.map((v) => screen(v, "Admin console")) : []),
    { id: "new-task", label: "New task", group: "Actions", icon: <PlusIcon />, keywords: "chat start ask", run: () => newTask() },
    {
      id: "theme",
      label: theme === "dark" ? "Switch to light mode" : "Switch to dark mode",
      group: "Actions",
      icon: theme === "dark" ? <SunIcon /> : <MoonIcon />,
      keywords: "theme dark light night day",
      run: toggleTheme,
    },
  ];
  // On a phone the navigation is one row that scrolls sideways: keep the current item in sight.
  const sidebar = useRef<HTMLElement>(null);
  useEffect(() => {
    const show = () => {
      const nav = sidebar.current?.querySelector("nav");
      const item = nav?.querySelector<HTMLElement>('[aria-current="page"]');
      if (!nav || !item || nav.scrollWidth <= nav.clientWidth) return;
      const left = item.getBoundingClientRect().left - nav.getBoundingClientRect().left + nav.scrollLeft;
      nav.scrollTo({ left: left - (nav.clientWidth - item.offsetWidth) / 2 });
    };
    show();
    window.addEventListener("resize", show);
    return () => window.removeEventListener("resize", show);
  }, [view]);
  // An access token just made in Access tokens, handed to the Playground (kept in memory only).
  const [tryWith, setTryWith] = useState<TryClient | null>(null);
  const [tryKey, setTryKey] = useState(0);
  const tryToken = (client: TryClient) => {
    setTryWith(client);
    setTryKey((k) => k + 1);
    go("playground");
  };
  // Workspace deletions waiting for an admin (D57): a count on the console's Workspaces item.
  const awaiting = useAwaitingDeletion(user, inConsole, view);
  const nav = (v: View, testId: string, icon: ReactNode, badge?: number | null) => (
    <NavItem testId={testId} icon={icon} active={view === v} onClick={() => visit(v)} badge={badge}>
      {TITLES[v]}
    </NavItem>
  );

  return (
    <div className={`shell${inConsole ? " in-console" : ""}`}>
      <aside className="sidebar" ref={sidebar}>
        <div className="sidebar-brand">
          <Logo size={22} />
          <span className="brand-text">
            <span className="brand">Catalyx</span>
            <small>AI for AI</small>
          </span>
        </div>

        {inConsole ? (
          <>
            <div className="console-badge" data-testid="console-badge">
              <ShieldIcon />
              Admin console
            </div>
            <nav aria-label="Admin console">
              <div className="nav-label">Platform</div>
              {nav("admin", "nav-admin", ICONS.admin)}
              {nav("wsadmin", "nav-console-workspaces", ICONS.wsadmin, awaiting)}
              {nav("agents", "nav-platform-agents", ICONS.agents)}
              {nav("software", "nav-software", ICONS.software)}
              {nav("hardware", "nav-hardware", ICONS.hardware)}
              <div className="nav-label">Settings</div>
              {nav("systems", "nav-systems", ICONS.systems)}
              <a className="nav-item" href={keycloakAdminUrl(cfg)} target="_blank" rel="noreferrer" data-testid="nav-users">
                <span className="nav-icon">
                  <UsersIcon />
                </span>
                <span className="nav-text">Users and roles</span>
                <ExternalIcon className="nav-ext" />
              </a>
            </nav>
          </>
        ) : (
          <>
            {hasAccess && (
              <button className="btn btn-primary new-task" data-testid="new-task" onClick={newTask}>
                <PlusIcon width={15} height={15} />
                New task
              </button>
            )}
            <nav aria-label="Main">
              {hasAccess && (
                <>
                  <div className="nav-label">Chat</div>
                  {nav("home", "nav-home", ICONS.home)}
                  {nav("chats", "nav-chat", ICONS.chats)}
                  {nav("approvals", "nav-approvals", ICONS.approvals)}
                  <div className="nav-label">My work</div>
                  {nav("workspaces", "nav-workspace", ICONS.workspaces)}
                  {nav("apps", "nav-apps", ICONS.apps)}
                  {nav("deploys", "nav-deploys", ICONS.deploys)}
                  <div className="nav-label">APIs</div>
                  {nav("tokens", "nav-tokens", ICONS.tokens)}
                  {nav("playground", "nav-playground", ICONS.playground)}
                  <div className="nav-label">Platform</div>
                  {nav("status", "nav-system-status", ICONS.status)}
                </>
              )}
            </nav>
          </>
        )}

        <div className="sidebar-footer">
          <UserMenu
            username={username}
            email={user.profile.email}
            roles={roles}
            roleLabel={isDev && isAdmin ? "Developer · Admin" : isAdmin ? "Admin" : isDev ? "Developer" : "No role yet"}
            environment={cfg.environment}
            sections={[
              {
                label: "Account",
                entries: [
                  { testId: "menu-account", icon: <UserIcon />, text: "Password and sessions", href: keycloakAccountUrl(cfg) },
                ],
              },
            ]}
            onSignOut={() => mgr.signoutRedirect()}
          />
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div className="crumbs">
            <span className="crumb-root">{inConsole ? "Admin console" : "Catalyx"}</span>
            <span className="crumb-root" aria-hidden="true">/</span>
            <b>{TITLES[view]}</b>
            {hasAccess && !LIVE.includes(view) && <span className="pv-tag crumb-tag">Preview</span>}
          </div>
          <div className="topbar-actions">
            {hasAccess && (
              <button
                className="btn btn-sm palette-btn"
                data-testid="palette-open"
                aria-keyshortcuts="Meta+K Control+K"
                title={`Go to a screen or run an action (${PALETTE_KEY} K)`}
                onClick={() => setPalette(true)}
              >
                <SearchIcon width={14} height={14} />
                <span className="palette-btn-text">Go to…</span>
                <kbd>{PALETTE_KEY} K</kbd>
              </button>
            )}
            <span className="env-badge" data-testid="environment" title="Environment">
              <span className="dot" />
              {cfg.environment}
            </span>
            {isAdmin && (
              <button
                className={`btn btn-sm console-toggle${inConsole ? " on" : ""}`}
                data-testid="console-toggle"
                aria-pressed={inConsole}
                title={inConsole ? "Back to Catalyx" : "Open the admin console"}
                aria-label={inConsole ? "Exit the admin console" : "Open the admin console"}
                onClick={toggleConsole}
              >
                {inConsole ? <CloseIcon width={14} height={14} /> : <ShieldIcon width={14} height={14} />}
                <span className="console-label">{inConsole ? "Exit console" : "Console"}</span>
              </button>
            )}
            <ThemeToggle theme={theme} toggle={toggleTheme} />
          </div>
        </header>

        <div className={`content${view === "chats" && hasAccess ? " content-chat" : ""}`}>
          {!hasAccess && (
            <EmptyState testId="no-access" icon={<LockIcon />} title="No access">
              Your account has no Catalyx role yet. Ask a Catalyx admin for <code>{ROLE_DEVELOPER}</code> or{" "}
              <code>{ROLE_ADMIN}</code>.
            </EmptyState>
          )}
          {hasAccess && view === "home" && (
            <HomeLive user={user} onOpen={go}>
              {(live) => (
                <Home
                  greeting={`${greeting()}, ${username}`}
                  canApprove={isAdmin}
                  focusKey={focusKey}
                  onStart={startChat}
                  onApprovals={() => go("approvals")}
                  chats={[...drafts, ...CHATS]}
                  onOpenChat={openChat}
                  notebooks={live.notebooks}
                >
                  {live.glance}
                </Home>
              )}
            </HomeLive>
          )}
          {hasAccess && view === "chats" && (
            <Chats
              drafts={drafts}
              selected={chatId}
              open={chatOpen}
              onBack={() => setChatOpen(false)}
              onSelect={(id) => {
                setChatId(id);
                setChatOpen(true);
              }}
              onNew={newTask}
              onApprovals={() => go("approvals")}
            />
          )}
          {hasAccess && view === "approvals" && <Approvals canApprove={isAdmin} onChat={() => openChat("churn")} />}
          {hasAccess && view === "workspaces" && <Workspaces user={user} />}
          {hasAccess && view === "apps" && <Apps key={chosen} user={user} />}
          {hasAccess && view === "deploys" && <Deploys onApprovals={() => go("approvals")} />}
          {hasAccess && view === "tokens" && <AccessTokens user={user} isAdmin={isAdmin} onTry={tryToken} />}
          {hasAccess && view === "playground" && (
            <Playground key={tryKey} user={user} initialClient={tryWith ?? undefined} />
          )}
          {isAdmin && view === "admin" && <AdminPanel user={user} cfg={cfg} onOpen={openFromOverview} />}
          {isAdmin && view === "wsadmin" && <ConsoleWorkspaces user={user} namespace={cfg.namespace} initialTab={wsTab} />}
          {isAdmin && view === "agents" && <PlatformAgents />}
          {isAdmin && view === "software" && <SoftwareLayer />}
          {isAdmin && view === "hardware" && <HardwareLayer />}
          {hasAccess && view === "status" && <Systems user={user} isAdmin={isAdmin} cfg={cfg} />}
          {isAdmin && view === "systems" && <Systems user={user} isAdmin cfg={cfg} testId="connected-systems" />}
        </div>
        <PreviewToast />
      </main>
      {palette && <CommandPalette items={paletteItems} onClose={() => setPalette(false)} />}
    </div>
  );
}

function NavItem(props: { children: ReactNode; icon: ReactNode; testId: string; active?: boolean; onClick: () => void; badge?: number | null }) {
  return (
    <button
      className={`nav-item${props.active ? " active" : ""}`}
      data-testid={props.testId}
      aria-current={props.active ? "page" : undefined}
      onClick={props.onClick}
    >
      <span className="nav-icon">{props.icon}</span>
      <span className="nav-text">{props.children}</span>
      {!!props.badge && (
        <span className="nav-badge" data-testid={`${props.testId}-badge`} aria-label={`${props.badge} waiting`}>
          {props.badge}
        </span>
      )}
    </button>
  );
}
