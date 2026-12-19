// Walks the built web app with no cluster behind it (run by ui-local.sh): sign-in (Keycloak's OIDC endpoints),
// /config.json, the API, the gateway and /ca.crt are all faked here with page.route, with the sample data
// of ui-local-mocks.ts. Signs in as a developer, an admin and a person without a role, opens every sidebar
// item it finds in the page (and the tabs, pickers and expandable parts inside each screen), and saves
// full-page screenshots: desktop light, desktop dark, phone light (as a touch screen). With UI_SCENARIO=many the fakes answer
// with a real install's size (ui-local-mocks.ts) and the files are named many-…; the sidebar is then also
// shot in a short window, to see it scroll with the user card in place.
//
// Fails on: a console or page error, an /api/ path without a mock, a request to anything but the local
// server and the faked sign-in host, a missing file, and a horizontal scrollbar at phone width.
//
// It finds its way by data-testid, aria-pressed/aria-expanded and roles only, never by CSS classes, so a
// restyle does not break it and a new screen is picked up on its own.
import { expect, test, type BrowserContext, type CDPSession, type Page, type Route } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { AUTHORITY, CA_CRT, ENVIRONMENT, NAMESPACE, NOW, ORIGIN_ID, PEOPLE, SCENARIO, apiMock, gatewayMock, type RoleName } from "./ui-local-mocks";

const OUT = process.env.OUT ?? "/tmp/catalyx-ui-local";
const ROLES = (process.env.UI_ROLES ?? "developer,admin,norole").split(",").map((r) => r.trim()).filter(Boolean) as RoleName[];
/** What a screenshot's name starts with: nothing for the default scenario, `many-` for the large one. */
const PREFIX = SCENARIO === "few" ? "" : `${SCENARIO}-`;
mkdirSync(OUT, { recursive: true });

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const VARIANTS = [
  { theme: "light", size: "desktop", viewport: DESKTOP },
  { theme: "light", size: "phone", viewport: PHONE },
  { theme: "dark", size: "desktop", viewport: DESKTOP },
] as const;

/** What /config.json holds on a cluster (core/chart/templates/web.yaml). */
const CONFIG = { environment: ENVIRONMENT, authority: AUTHORITY, clientId: "catalyx-web", roleClient: "catalyx-api", namespace: NAMESPACE };

/** One walk's findings. `problems` fail the run; `notes` are printed (a step that was not there to click). */
interface Walk {
  who: string;
  screen: string;
  problems: string[];
  notes: string[];
  inflight: Set<unknown>;
  shots: number;
}

const newWalk = (who: string): Walk => ({ who, screen: "start", problems: [], notes: [], inflight: new Set(), shots: 0 });
const problem = (w: Walk, text: string) => {
  const line = `${w.who} / ${w.screen}: ${text}`;
  if (!w.problems.includes(line)) w.problems.push(line);
};

// ------------------------------------------------------------------ the fakes

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
/** A well-formed JWT with a signature nobody checks here (the web app only reads tokens; the API verifies them). */
const jwt = (claims: Record<string, unknown>) => `${b64({ alg: "RS256", typ: "JWT", kid: "ui-local" })}.${b64(claims)}.${Buffer.from("not-a-signature").toString("base64url")}`;

function tokens(role: RoleName, nonce: string | null) {
  const p = PEOPLE[role];
  const iat = Math.floor(NOW.getTime() / 1000);
  const common = { iss: AUTHORITY, sub: p.sub, iat, exp: iat + 3600, preferred_username: p.username, email: p.email, name: p.name, email_verified: true };
  return {
    access_token: jwt({ ...common, aud: ["catalyx-api"], azp: CONFIG.clientId, typ: "Bearer", scope: "openid profile email", resource_access: { [CONFIG.roleClient]: { roles: p.roles } } }),
    id_token: jwt({ ...common, aud: CONFIG.clientId, azp: CONFIG.clientId, typ: "ID", ...(nonce ? { nonce } : {}) }),
    refresh_token: jwt({ iss: AUTHORITY, sub: p.sub, typ: "Refresh", iat, exp: iat + 1800 }),
    token_type: "Bearer",
    expires_in: 3600,
    refresh_expires_in: 1800,
    scope: "openid profile email",
    session_state: "ui-local-session",
  };
}

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET, POST, OPTIONS" };
const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
  route.fulfill({ status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers }, body: body === undefined ? "" : JSON.stringify(body) });

/** Keycloak's part of sign-in: discovery, the authorization redirect, tokens, user info, keys, sign-out. */
const done = (sent: Promise<void>) => sent.then(() => true);

async function identity(route: Route, url: URL, role: RoleName, session: { nonce: string | null }) {
  const req = route.request();
  const oidc = `${AUTHORITY}/protocol/openid-connect`;
  const path = url.pathname;
  if (req.method() === "OPTIONS") return done(route.fulfill({ status: 204, headers: CORS }));
  if (path.endsWith("/.well-known/openid-configuration")) {
    return done(json(route, 200, {
      issuer: AUTHORITY,
      authorization_endpoint: `${oidc}/auth`,
      token_endpoint: `${oidc}/token`,
      userinfo_endpoint: `${oidc}/userinfo`,
      end_session_endpoint: `${oidc}/logout`,
      jwks_uri: `${oidc}/certs`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token", "client_credentials"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"],
      code_challenge_methods_supported: ["S256"],
      scopes_supported: ["openid", "profile", "email"],
    }, CORS));
  }
  if (path.endsWith("/protocol/openid-connect/auth")) {
    // Keycloak's login page would be here: answer as it does after a good password.
    session.nonce = url.searchParams.get("nonce");
    const back = new URL(url.searchParams.get("redirect_uri") ?? "/");
    back.searchParams.set("state", url.searchParams.get("state") ?? "");
    back.searchParams.set("session_state", "ui-local-session");
    back.searchParams.set("iss", AUTHORITY);
    back.searchParams.set("code", "ui-local-code");
    return done(route.fulfill({ status: 302, headers: { location: back.toString() } }));
  }
  if (path.endsWith("/protocol/openid-connect/token")) {
    const form = new URLSearchParams(req.postData() ?? "");
    if (form.get("grant_type") === "client_credentials") {
      // A program's JWT (the Playground gets one with an access token's client id and secret).
      const iat = Math.floor(NOW.getTime() / 1000);
      const client = form.get("client_id") ?? "cred-sample";
      const access = jwt({ iss: AUTHORITY, sub: `service-account-${client}`, azp: client, aud: ["svc-hello"], iat, exp: iat + 300, resource_access: { "svc-hello": { roles: ["invoke"] } } });
      return done(json(route, 200, { access_token: access, token_type: "Bearer", expires_in: 300 }, CORS));
    }
    return done(json(route, 200, tokens(role, session.nonce), CORS));
  }
  if (path.endsWith("/protocol/openid-connect/userinfo")) {
    const p = PEOPLE[role];
    return done(json(route, 200, { sub: p.sub, preferred_username: p.username, email: p.email, name: p.name }, CORS));
  }
  if (path.endsWith("/protocol/openid-connect/certs")) return done(json(route, 200, { keys: [] }, CORS));
  if (path.endsWith("/protocol/openid-connect/logout")) {
    const back = new URL(url.searchParams.get("post_logout_redirect_uri") ?? "/");
    const state = url.searchParams.get("state");
    if (state) back.searchParams.set("state", state);
    return done(route.fulfill({ status: 302, headers: { location: back.toString() } }));
  }
  return false;
}

/** Answers every request of the page: the local server for the app's files, the fakes for the rest. */
async function fake(context: BrowserContext, w: Walk, role: RoleName, app: string) {
  const session = { nonce: null as string | null };
  await context.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.protocol === "data:" || url.protocol === "blob:") return route.continue();
    const path = url.pathname;
    if (url.origin === app) {
      if (path === "/config.json") return json(route, 200, CONFIG);
      if (path === "/ca.crt") return route.fulfill({ status: 200, headers: { "content-type": "application/x-x509-ca-cert" }, body: req.method() === "HEAD" ? "" : CA_CRT });
      if (path === "/gateway" || path.startsWith("/gateway/")) {
        const g = gatewayMock(path);
        return json(route, g.status, g.body, { "x-request-id": "ui-local-gateway" });
      }
      if (path === "/api" || path.startsWith("/api/")) {
        let sent: unknown;
        try {
          sent = req.postDataJSON();
        } catch {
          /* no JSON body */
        }
        const m = apiMock(req.method(), path, url.searchParams, role, sent);
        if (!m) {
          problem(w, `no mock for ${req.method()} ${path}${url.search} (add it to ui-local-mocks.ts)`);
          return json(route, 501, { error: "not mocked", message: `ui-local has no mock for ${req.method()} ${path}`, source: "ui-local" });
        }
        const id = { "x-request-id": "0195f3c2-ui-local" };
        return m.status === 204 ? route.fulfill({ status: 204, headers: id }) : json(route, m.status, m.body, id);
      }
      return route.continue(); // the built app, from ui-local-server.mjs
    }
    if (url.origin === ORIGIN_ID) {
      if (await identity(route, url, role, session)) return;
      problem(w, `sign-in host asked for something not faked: ${req.method()} ${url.pathname}`);
      return route.fulfill({ status: 404, headers: CORS, body: "" });
    }
    // The app must load nothing from anywhere else (D37).
    problem(w, `request to another host: ${req.method()} ${url.origin}${url.pathname}`);
    return route.abort("blockedbyclient");
  });
}

/** Collects what the browser complains about, under the screen that was open. */
function listen(page: Page, w: Walk, app: string) {
  page.on("console", (m) => {
    if (m.type() === "error") problem(w, `console error: ${m.text()}${m.location().url ? ` (${m.location().url})` : ""}`);
  });
  page.on("pageerror", (e) => problem(w, `page error: ${e.message}`));
  page.on("request", (r) => w.inflight.add(r));
  page.on("requestfinished", (r) => w.inflight.delete(r));
  page.on("requestfailed", (r) => {
    w.inflight.delete(r);
    const failure = r.failure()?.errorText ?? "";
    // A navigation that replaces the page (sign-in, sign-out) aborts what was loading: not a fault.
    if (r.url().startsWith(app) && !/ERR_ABORTED|blockedbyclient/i.test(failure)) problem(w, `request failed: ${r.method()} ${r.url()} ${failure}`);
  });
  page.on("response", (r) => {
    const u = new URL(r.url());
    if (u.origin === app && r.status() >= 400 && !u.pathname.startsWith("/api/")) problem(w, `HTTP ${r.status()} for ${u.pathname}`);
  });
  page.on("dialog", (d) => d.dismiss().catch(() => undefined));
}

// ------------------------------------------------------------------ looking at a screen

/** Waits until nothing is loading: no request in flight and nothing on the page that says it is busy. */
async function settle(page: Page, w: Walk) {
  const busy = () =>
    page.evaluate(() => {
      const seen = (el: Element) => (el as HTMLElement).getClientRects().length > 0;
      const marks = Array.from(document.querySelectorAll('[aria-busy="true"], [aria-label="Loading"], [role="progressbar"], [class*="skeleton" i], [class*="spinner" i]'));
      return marks.some(seen);
    });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const deadline = Date.now() + 6000;
  let quiet = 0;
  while (Date.now() < deadline) {
    quiet = w.inflight.size > 0 || (await busy()) ? 0 : quiet + 1;
    if (quiet >= 3) return;
    await page.waitForTimeout(70);
  }
  const note = `${w.who} / ${w.screen}: still loading after 6 s (a skeleton or spinner stays, or a request never ends)`;
  if (!w.notes.includes(note)) w.notes.push(note);
}

/** The theme as the app sets it: <html data-theme>, kept in localStorage (core/web/src/theme.ts). */
async function setTheme(page: Page, theme: "light" | "dark", viaToggle: boolean) {
  await page.emulateMedia({ colorScheme: theme });
  const now = await page.evaluate(() => document.documentElement.dataset.theme);
  if (now === theme) return;
  const toggle = page.getByTestId("theme-toggle");
  if (viaToggle && (await toggle.isVisible().catch(() => false))) {
    await toggle.click();
    if ((await page.evaluate(() => document.documentElement.dataset.theme)) === theme) return;
  }
  await page.evaluate((t) => {
    localStorage.setItem("catalyx-theme", t);
    document.documentElement.dataset.theme = t;
  }, theme);
}

/**
 * Full-page screenshots of what is on screen, in every variant. A layout that scrolls inside a fixed-height
 * shell would be cut at the viewport, so the viewport grows by what the largest scrolling area hides.
 * `overlay`: something is open that a click elsewhere would close (a menu, a dialog), so the theme is set
 * without the app's own button.
 */
async function shoot(page: Page, w: Walk, name: string, overlay = false) {
  for (const v of VARIANTS) {
    await page.setViewportSize(v.viewport);
    await touch(page, v.size === "phone");
    await setTheme(page, v.theme, !overlay && v.size === "desktop");
    await page.waitForTimeout(60);
    if (v.size === "phone") {
      const wide = await page.evaluate(() => {
        // The innermost element whose right edge passes the window's, outside any area that scrolls on its own.
        const own = (el: Element) => {
          for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
            if (/(auto|scroll)/.test(getComputedStyle(p).overflowX) && p.scrollWidth > p.clientWidth + 1) return true;
          }
          return false;
        };
        const out = Array.from(document.querySelectorAll("body *")).filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1 && !own(el));
        const el = out.find((e) => !out.some((o) => o !== e && e.contains(o)));
        const name = el ? `${el.tagName.toLowerCase()}${el.getAttribute("data-testid") ? `[${el.getAttribute("data-testid")}]` : ""}${el.className && typeof el.className === "string" ? `.${el.className.trim().split(/\s+/).join(".")}` : ""}` : "";
        return { scroll: document.scrollingElement?.scrollWidth ?? 0, inner: window.innerWidth, name };
      });
      if (wide.scroll > wide.inner + 1) problem(w, `horizontal scrollbar at ${PHONE.width}px (content is ${wide.scroll}px wide${wide.name ? `; it sticks out: ${wide.name}` : ""})`);
    }
    const hidden = await page.evaluate(() => {
      let extra = 0;
      for (const el of Array.from(document.querySelectorAll<HTMLElement>("body *"))) {
        if (el.clientHeight < window.innerHeight / 2 || el.scrollHeight <= el.clientHeight + 1) continue;
        if (/(auto|scroll)/.test(getComputedStyle(el).overflowY)) extra = Math.max(extra, el.scrollHeight - el.clientHeight);
      }
      return Math.min(extra, 9000);
    });
    if (hidden > 0) await page.setViewportSize({ width: v.viewport.width, height: v.viewport.height + hidden });
    await page.screenshot({ path: `${OUT}/${PREFIX}${w.who}-${v.theme}-${v.size}-${name}.png`, fullPage: true, animations: "disabled" });
    w.shots++;
  }
  await page.setViewportSize(DESKTOP);
  await touch(page, false);
  await setTheme(page, "light", !overlay);
}

/** A phone is a touch screen: `(pointer: coarse)` matches there, so the phone shots show the touch sizes. */
const sessions = new WeakMap<Page, CDPSession>();
async function touch(page: Page, on: boolean) {
  // One session per page, kept open: Chromium drops a session's emulation when it detaches.
  let cdp = sessions.get(page);
  if (!cdp) sessions.set(page, (cdp = await page.context().newCDPSession(page)));
  await cdp.send("Emulation.setTouchEmulationEnabled", on ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
}

/** A step that must work: when it fails, the walk records a problem (and the run fails) and goes on. */
async function must(w: Walk, what: string, step: () => Promise<void>) {
  try {
    await step();
  } catch (e) {
    problem(w, `${what}: ${String(e instanceof Error ? e.message : e).split("\n").slice(0, 3).join(" | ")}`);
  }
}

/** A step that depends on today's markup: when its parts are not there, the walk notes it and goes on. */
async function attempt(w: Walk, what: string, step: () => Promise<void>) {
  try {
    await step();
  } catch (e) {
    const note = `${w.who} / ${w.screen}: skipped "${what}": ${String(e instanceof Error ? e.message : e).split("\n").slice(0, 3).join(" | ")}`;
    w.notes.push(note);
    console.log(`  note     ${note}`);
  }
}

const ids = (page: Page, selector: string) =>
  page.$$eval(selector, (els) => Array.from(new Set(els.filter((e) => (e as HTMLElement).getClientRects().length > 0).map((e) => (e as HTMLElement).dataset.testid ?? ""))).filter(Boolean));

/** What opens with a click on this screen: expandable parts (aria-expanded) and "new …" buttons outside forms. */
async function openers(page: Page, w: Walk, name: string) {
  const expand = (await ids(page, 'button[data-testid][aria-expanded="false"]')).filter((id) => id !== "user-menu-button").slice(0, 2);
  const fresh = (
    await page.$$eval("button[data-testid]", (els) =>
      els.filter((e) => !e.closest("form") && (e as HTMLElement).getClientRects().length > 0 && !e.hasAttribute("aria-expanded")).map((e) => (e as HTMLElement).dataset.testid ?? ""),
    )
  )
    .filter((id) => /(^|-)(new|create|add)(-|$)/.test(id) && id !== "new-task")
    .slice(0, 2);
  for (const id of [...expand, ...fresh]) {
    await attempt(w, `open ${id}`, async () => {
      const button = page.getByTestId(id).first();
      await button.click({ timeout: 4000 });
      await settle(page, w);
      await shoot(page, w, `${name}--${id}`, true);
      // Close it again: the same button when it toggles, Escape for a dialog.
      if ((await button.getAttribute("aria-expanded").catch(() => null)) === "true") await button.click({ timeout: 2000 });
      else await page.keyboard.press("Escape");
    });
  }
}

/** The screen as it opens, then each of its tabs and pickers (aria-pressed or role=tab), then what opens. */
async function screen(page: Page, w: Walk, name: string, extras?: () => Promise<void>) {
  w.screen = name;
  await settle(page, w);
  await shoot(page, w, name);
  const tabs = await page.$$eval('button[data-testid][aria-pressed], [role="tab"][data-testid]', (els) =>
    els
      .filter((e) => (e as HTMLElement).getClientRects().length > 0)
      .map((e) => ({ id: (e as HTMLElement).dataset.testid ?? "", on: e.getAttribute("aria-pressed") === "true" || e.getAttribute("aria-selected") === "true" })),
  );
  const inner = tabs.filter((t) => !/^(console-toggle|theme-toggle|nav-)/.test(t.id)).slice(0, 14);
  await openers(page, w, name);
  for (const t of inner.filter((t) => !t.on)) {
    w.screen = `${name}--${t.id}`;
    await attempt(w, `open ${t.id}`, async () => {
      await page.getByTestId(t.id).first().click({ timeout: 4000 });
      await settle(page, w);
      await shoot(page, w, `${name}--${t.id}`);
      await openers(page, w, `${name}--${t.id}`);
    });
  }
  w.screen = name;
  if (extras) await extras();
}

/** Clicks through one sidebar: every nav-* button in the page now (links to other sites are `a`, left alone). */
async function sidebar(page: Page, w: Walk, extras: Record<string, () => Promise<void>>) {
  const items = await ids(page, 'button[data-testid^="nav-"]');
  for (const id of items) {
    w.screen = id;
    await attempt(w, `open ${id}`, async () => {
      await page.getByTestId(id).first().click({ timeout: 5000 });
      await screen(page, w, id, extras[id]);
    });
  }
  return items;
}

function finish(w: Walk) {
  const lines = [`${w.who}: ${w.shots} screenshots`];
  for (const n of w.notes) lines.push(`  note     ${n}`);
  for (const p of w.problems) lines.push(`  PROBLEM  ${p}`);
  console.log(lines.join("\n"));
  expect(w.problems, `${w.who}: ${w.problems.length} problem(s)\n${w.problems.join("\n")}`).toEqual([]);
}

async function open(context: BrowserContext, w: Walk, role: RoleName, baseURL: string | undefined) {
  const app = new URL(baseURL ?? "http://127.0.0.1:4173").origin;
  await fake(context, w, role, app);
  const page = await context.newPage();
  listen(page, w, app);
  // A fixed clock (timers still run): the same dates and greeting in every run.
  await page.clock.setFixedTime(NOW);
  await page.addInitScript(() => {
    if (!localStorage.getItem("catalyx-theme")) localStorage.setItem("catalyx-theme", "light");
  });
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize(DESKTOP);
  await page.goto("/");
  return page;
}

// ------------------------------------------------------------------ the walks

test("signed out: the landing page", async ({ context, baseURL }) => {
  const w = newWalk("signed-out");
  const page = await open(context, w, "developer", baseURL);
  await expect(page.getByTestId("sign-in")).toBeVisible();
  await screen(page, w, "landing", async () => {
    await attempt(w, "the manifesto", async () => {
      await page.getByTestId("manifesto-open").click({ timeout: 4000 });
      await expect(page.getByTestId("manifesto")).toBeVisible();
      w.screen = "landing--manifesto";
      await shoot(page, w, "landing--manifesto", true);
      await page.keyboard.press("Escape");
    });
  });
  finish(w);
});

for (const role of ROLES) {
  test(`${role}: every screen`, async ({ context, baseURL }) => {
    const w = newWalk(role);
    const person = PEOPLE[role];
    const page = await open(context, w, role, baseURL);

    // Sign in: the landing page's button goes to Keycloak, which is faked and sends the browser straight back.
    w.screen = "sign-in";
    await page.getByTestId("sign-in").click();
    await expect(page.getByTestId("username")).toHaveText(person.username);
    expect(new URL(page.url()).search, "the sign-in answer is cleaned from the address").toBe("");

    const appExtras: Record<string, () => Promise<void>> = {
      // An access token made: its secret is shown once, then it is tried in the Playground.
      "nav-tokens": async () => {
        // Create on an empty form says at each field what is missing, before anything is sent.
        await must(w, "the new token form says what is missing", async () => {
          await page.getByTestId("token-new").click({ timeout: 4000 });
          await page.getByTestId("token-submit").click({ timeout: 4000 });
          await expect(page.getByTestId("token-name-error")).toBeVisible();
          await expect(page.getByTestId("token-services-error")).toBeVisible();
          await expect(page.getByTestId("token-name")).toBeFocused();
          await page.getByTestId("token-name").fill("Reports App");
          await expect(page.getByTestId("token-name-error")).toHaveText("Use lowercase letters, digits and - only.");
          w.screen = "nav-tokens--form-errors";
          await settle(page, w);
          await shoot(page, w, "nav-tokens--form-errors");
          await page.getByTestId("token-new").click({ timeout: 4000 });
          w.screen = "nav-tokens";
        });
        await attempt(w, "make an access token", async () => {
          await page.getByTestId("token-new").click({ timeout: 4000 });
          await page.getByTestId("token-name").fill("reports-app-2", { timeout: 4000 });
          await page.locator('[data-testid^="token-service-"]').first().check({ timeout: 4000 });
          await page.getByTestId("token-submit").click({ timeout: 4000 });
          await expect(page.getByTestId("access-token-created")).toBeVisible();
          w.screen = "nav-tokens--created";
          await settle(page, w);
          await shoot(page, w, "nav-tokens--created");
          await page.getByTestId("access-token-try").click({ timeout: 4000 });
          await expect(page.getByTestId("playground")).toBeVisible();
          w.screen = "nav-playground--with-access-token";
          await page.getByTestId("pg-send").click({ timeout: 4000 });
          await expect(page.getByTestId("pg-answer")).toBeVisible();
          await settle(page, w);
          await shoot(page, w, "nav-playground--with-access-token");
        });
      },
      // Many workspaces: the picker is a menu, so the team with the most in it is opened from there.
      "nav-workspace": async () => {
        const picker = page.getByTestId("ws-picker");
        if (!(await picker.isVisible().catch(() => false))) return;
        await attempt(w, "pick a team from the workspace menu", async () => {
          await picker.click({ timeout: 4000 });
          w.screen = "nav-workspace--ws-picker-open";
          await shoot(page, w, "nav-workspace--ws-picker-open", true);
          if (!(await page.getByTestId("ws-pick-fraud-ml").isVisible().catch(() => false))) await picker.click({ timeout: 4000 });
          await page.getByTestId("ws-pick-fraud-ml").click({ timeout: 4000 });
          await expect(page.getByTestId("ws-fraud-ml")).toBeVisible();
          await screen(page, w, "nav-workspace--ws-pick-fraud-ml");
          // What a search that finds nothing says, and the way back.
          const search = page.getByTestId("nb-search");
          if (await search.isVisible().catch(() => false)) {
            await search.fill("no such notebook");
            w.screen = "nav-workspace--no-matches";
            await shoot(page, w, "nav-workspace--no-matches", true);
            await search.fill("");
          }
        });
      },
      // Apps: the form says at each field what is wrong before anything is sent; an app opens from its row on
      // its own address (#/apps/<name>), and back goes to the list.
      "nav-apps": async () => {
        if (!(await page.getByTestId("app-new").isVisible().catch(() => false))) return;
        await must(w, "the new app form says what is wrong at the field", async () => {
          await page.getByTestId("app-new").click({ timeout: 4000 });
          await page.getByTestId("app-submit").click({ timeout: 4000 });
          await expect(page.getByTestId("app-name-error")).toBeVisible();
          await expect(page.getByTestId("app-image-error")).toBeVisible();
          await expect(page.getByTestId("app-name")).toBeFocused();
          await page.getByTestId("app-name").fill("Churn API");
          await expect(page.getByTestId("app-name-error")).toHaveText("Use lowercase letters, digits and - only.");
          await page.getByTestId("app-image").fill("docker.io/library/nginx:1.27");
          await expect(page.getByTestId("app-image-error")).toContainText("It must come from");
          await page.getByTestId("app-mode-auto").click({ timeout: 4000 });
          // Details wait behind Advanced and Scaling rules; the summary line says what they are.
          await expect(page.getByTestId("app-advanced-state")).toContainText("600 requests a minute, no health path, no variables");
          await page.getByTestId("app-scale-rules").locator("summary").click({ timeout: 4000 });
          await page.getByTestId("app-scale-cpu").uncheck({ timeout: 4000 });
          if (SCENARIO === "few") {
            // KEDA is on the cluster here: requests are a third target (D89).
            await expect(page.getByTestId("app-replicas-error")).toHaveText("Scale on CPU, memory, requests or a mix.");
            await page.getByTestId("app-scale-requests").check({ timeout: 4000 });
            await page.getByTestId("app-target-requests").fill("0");
            await expect(page.getByTestId("app-replicas-error")).toHaveText("Requests target: 1 to 10000 a second per replica.");
            await page.getByTestId("app-target-requests").fill("40");
            await expect(page.getByTestId("app-replicas-error")).toHaveCount(0);
            await expect(page.getByTestId("app-summary")).toContainText("1 to 3, on 40 requests/s");
            await page.getByTestId("app-scale-memory").check({ timeout: 4000 });
            await expect(page.getByTestId("app-summary")).toContainText("1 to 3, on memory 80%, 40 requests/s");
          } else {
            // No KEDA: requests are shown, off, with the reason.
            await expect(page.getByTestId("app-replicas-error")).toHaveText("Scale on CPU, memory or both.");
            await expect(page.getByTestId("app-scale-requests")).toBeDisabled();
            await expect(page.getByTestId("app-requests-note")).toBeVisible();
            await page.getByTestId("app-scale-memory").check({ timeout: 4000 });
            await expect(page.getByTestId("app-replicas-error")).toHaveCount(0);
            await expect(page.getByTestId("app-summary")).toContainText("1 to 3, on memory 80%");
          }
          await page.getByTestId("app-advanced").locator("summary").click({ timeout: 4000 });
          await page.getByTestId("app-metrics-path").fill("/metrics");
          await page.getByTestId("app-metrics-port").fill("8080");
          await expect(page.getByTestId("app-metrics-error")).toContainText("never public");
          w.screen = "nav-apps--form-errors";
          await settle(page, w);
          await shoot(page, w, "nav-apps--form-errors");
          // Models and LLMs: the same form, their own sections, a preview that deploys nothing.
          await page.getByTestId("app-kind-llm").check({ timeout: 4000 });
          await expect(page.getByTestId("app-image")).toHaveCount(0);
          if (SCENARIO === "few") {
            // With KEDA an LLM scales automatically, on vLLM's queue only.
            await expect(page.getByTestId("app-mode-auto")).toHaveAttribute("aria-pressed", "true");
            await expect(page.getByTestId("app-target-queue")).toHaveValue("5");
            await expect(page.getByTestId("app-scale-cpu")).toHaveCount(0);
            await expect(page.getByTestId("app-summary")).toContainText("on its queue (5 waiting per replica)");
          } else {
            await expect(page.getByTestId("app-mode-auto")).toHaveCount(0);
            await expect(page.getByTestId("app-llm-scaling-note")).toBeVisible();
          }
          await page.getByTestId("app-llm").fill("meta-llama/Llama-3.1-8B-Instruct");
          await page.getByTestId("app-gpu").selectOption("1").catch(() => {});
          await expect(page.getByTestId("app-summary")).toContainText("in LiteLLM");
          // Gen AI: vLLM chosen, llm-d waits for a newer cluster; a profile fills the vLLM settings.
          await expect(page.getByTestId("app-engine-vllm")).toBeChecked();
          await expect(page.getByTestId("app-engine-llmd")).toBeDisabled();
          await page.getByTestId("app-preset-agents").check({ timeout: 4000 });
          await expect(page.getByTestId("app-summary-serves")).toContainText("16k tokens, up to 128 at once, tool calling");
          await page.getByTestId("app-vllm").locator("summary").click({ timeout: 4000 });
          await expect(page.getByTestId("app-vllm-args")).toContainText("--enable-auto-tool-choice --tool-call-parser=hermes");
          await page.getByTestId("app-max-seqs").fill("2000");
          await expect(page.getByTestId("app-vllm-error")).toContainText("1 to 1024");
          await page.getByTestId("app-max-seqs").fill("96");
          await expect(page.getByTestId("app-vllm-state")).toContainText("changed from Agents and tools");
          await expect(page.getByTestId("app-vllm-args")).toContainText("--max-num-seqs=96");
          w.screen = "nav-apps--new-llm";
          await settle(page, w);
          await shoot(page, w, "nav-apps--new-llm");
          await page.getByTestId("app-kind-model").check({ timeout: 4000 });
          await page.getByTestId("app-name").fill("churn-xgb");
          await page.getByTestId("app-model-uri").fill("s3://models/churn/v3/");
          // ML: its own size (no GPU), a framework, the API it offers, batching, what KServe gets.
          await expect(page.getByTestId("app-gpu")).toHaveValue("0");
          // ML scales like an app: CPU, memory and, with KEDA, requests (D89). Without KEDA the LLM step
          // set Fixed, so choose Automatic again.
          await page.getByTestId("app-mode-auto").click({ timeout: 4000 });
          await expect(page.getByTestId("app-scale-cpu")).toBeVisible();
          await expect(page.getByTestId("app-target-queue")).toHaveCount(0);
          if (SCENARIO === "few") {
            await expect(page.getByTestId("app-scale-requests")).toBeEnabled();
            await expect(page.getByTestId("app-summary")).toContainText("40 requests/s");
          } else {
            await expect(page.getByTestId("app-scale-requests")).toBeDisabled();
          }
          await page.getByTestId("app-framework-onnx").check({ timeout: 4000 });
          await page.getByTestId("app-serving").locator("summary").click({ timeout: 4000 });
          await expect(page.getByTestId("app-ml-protocol-v1")).toBeDisabled();
          await page.getByTestId("app-framework-xgboost").check({ timeout: 4000 });
          await expect(page.getByTestId("app-ml-protocol-v1")).toBeEnabled();
          await page.getByTestId("app-batching").check({ timeout: 4000 });
          await expect(page.getByTestId("app-serving-yaml")).toContainText("modelFormat: { name: xgboost }");
          await expect(page.getByTestId("app-serving-yaml")).toContainText("batcher: { maxBatchSize: 32, maxLatency: 100 }");
          await expect(page.getByTestId("app-summary-call")).toContainText("POST /v2/models/churn-xgb/infer");
          await page.getByTestId("app-submit").click({ timeout: 4000 });
          await expect(page.getByTestId("app-preview-sent")).toBeVisible();
          w.screen = "nav-apps--new-model";
          await settle(page, w);
          await shoot(page, w, "nav-apps--new-model");
          await page.getByTestId("app-new").click({ timeout: 4000 });
          w.screen = "nav-apps";
        });
        await must(w, "an app opens from its row, and back goes to the list", async () => {
          for (const name of ["invoice-ocr", "churn-scoring"]) {
            await page.getByTestId(`app-row-${name}`).locator("td").first().click({ timeout: 4000 });
            await expect(page.getByTestId(`app-${name}`)).toBeVisible();
            expect(new URL(page.url()).hash).toBe(`#/apps/${name}`);
            // Traffic and logs (D93): drawn when the observability add-on answers (few), said when not (many);
            // logs only for the team's leads, members and admins, a reason for viewers.
            if (SCENARIO === "few") {
              await expect(page.getByTestId("app-traffic").locator("figure.spark")).toHaveCount(6);
              await expect(page.getByTestId("app-traffic-requests")).toContainText("/s");
              await expect(page.getByTestId("app-log-lines").or(page.getByTestId("app-logs-not-allowed"))).toBeVisible();
            } else {
              await expect(page.getByTestId("app-traffic-off")).toContainText("observability add-on");
              await expect(page.getByTestId("app-logs-off").or(page.getByTestId("app-logs-not-allowed"))).toBeVisible();
            }
            await screen(page, w, `nav-apps--${name}`);
            if (name === "invoice-ocr") await page.goBack();
            else await page.getByTestId("app-back").click({ timeout: 4000 });
            await expect(page.getByTestId("apps-table")).toBeVisible();
            expect(new URL(page.url()).hash).toBe("#/apps");
          }
          w.screen = "nav-apps";
        });
      },
      // A chat opened from the list: on a phone the conversation takes the screen, "Chats" goes back.
      "nav-chat": async () => {
        await must(w, "a chat opens from the list", async () => {
          await page.getByTestId("chat-item-gpu").click({ timeout: 4000 });
          await expect(page.getByTestId("conversation").locator("h1")).toHaveText("GPU usage, November");
          w.screen = "nav-chat--open";
          await settle(page, w);
          await shoot(page, w, "nav-chat--open");
          await page.setViewportSize(PHONE);
          await page.getByTestId("conv-back").click({ timeout: 4000 });
          await expect(page.getByTestId("chat-item-gpu")).toBeVisible();
          await expect(page.getByTestId("conversation")).toBeHidden();
          await page.setViewportSize(DESKTOP);
          w.screen = "nav-chat";
        });
      },
      // An admin's decision takes two steps: what it does is said first, and a rejection needs a reason.
      "nav-approvals": async () => {
        if (!(await page.getByTestId("approval-approve").isVisible().catch(() => false))) return;
        await must(w, "approve and reject ask before they act", async () => {
          await page.getByTestId("approval-approve").click({ timeout: 4000 });
          await expect(page.getByTestId("approval-step-approve")).toBeVisible();
          w.screen = "nav-approvals--approve";
          await settle(page, w);
          await shoot(page, w, "nav-approvals--approve");
          // shoot() clicks the theme button; Esc works from inside the step.
          await page.getByTestId("approval-reason").focus();
          await page.keyboard.press("Escape");
          await expect(page.getByTestId("approval-approve")).toBeFocused();
          await page.getByTestId("approval-reject").click({ timeout: 4000 });
          await page.getByTestId("approval-confirm").click({ timeout: 4000 });
          await expect(page.getByTestId("approval-reason-error")).toBeVisible();
          w.screen = "nav-approvals--reject";
          await settle(page, w);
          await shoot(page, w, "nav-approvals--reject");
          await page.getByTestId("approval-reason").fill("The eval set is older than the data change");
          await expect(page.getByTestId("approval-reason-error")).toBeHidden();
          await page.getByTestId("approval-cancel").click({ timeout: 4000 });
          await expect(page.getByTestId("approval-decide")).toBeVisible();
          w.screen = "nav-approvals";
        });
      },
      // A click anywhere on a row opens its details, like its chevron does.
      "nav-playground": async () => {
        await attempt(w, "send a request", async () => {
          await page.getByTestId("pg-send").click({ timeout: 4000 });
          await expect(page.getByTestId("pg-answer")).toBeVisible();
          w.screen = "nav-playground--answer";
          await settle(page, w);
          await shoot(page, w, "nav-playground--answer");
        });
      },
    };
    const consoleExtras: Record<string, () => Promise<void>> = {
      // Awaiting deletion: the decided ones too, and the form an admin fills in to approve.
      "nav-console-workspaces": async () => {
        // A click on a row (here its People cell) opens its details, like its Details button.
        await must(w, "a click on a workspace's row opens it", async () => {
          // The walk has been through every tab by now: back to the list of workspaces.
          await page.getByTestId("wsa-tab-workspaces").click({ timeout: 4000 });
          const row = page.locator('[data-testid^="wsa-row-"]').first();
          await row.locator("td").nth(3).click();
          await expect(row.locator("[data-row-toggle]")).toHaveAttribute("aria-expanded", "true");
          await row.locator("td").nth(3).click();
          await expect(row.locator("[data-row-toggle]")).toHaveAttribute("aria-expanded", "false");
        });
        await attempt(w, "decide a deletion", async () => {
          await page.getByTestId("wsa-tab-deletions").click({ timeout: 4000 });
          await settle(page, w);
          // In a long list a request is one line until it is opened.
          const approve = page.locator('[data-testid^="deletion-delete-"]').first();
          if (!(await approve.isVisible().catch(() => false))) await page.locator('[data-testid^="deletion-open-"]').first().click({ timeout: 4000 });
          await approve.click({ timeout: 4000 });
          w.screen = "nav-console-workspaces--deletion-form";
          await shoot(page, w, "nav-console-workspaces--deletion-form", true);
          await page.getByTestId("wsa-deletions-all").check({ timeout: 4000 });
          w.screen = "nav-console-workspaces--deletions-all";
          await settle(page, w);
          await shoot(page, w, "nav-console-workspaces--deletions-all", true);
        });
      },
    };

    const appItems = await sidebar(page, w, appExtras);
    // The sidebar in a window too short for it: the navigation scrolls, brand and user card stay.
    if (SCENARIO === "many" && appItems.length > 0) {
      await attempt(w, "the sidebar in a short window", async () => {
        await page.setViewportSize({ width: DESKTOP.width, height: 380 });
        await page.locator("aside nav").first().evaluate((nav) => nav.scrollTo(0, nav.scrollHeight));
        await page.screenshot({ path: `${OUT}/${PREFIX}${w.who}-light-desktop-sidebar-short.png`, animations: "disabled" });
        w.shots++;
        await expect(page.getByTestId("user-menu-button")).toBeInViewport();
        await page.setViewportSize(DESKTOP);
      });
    }
    if (person.roles.length === 0) {
      await expect(page.getByTestId("no-access")).toBeVisible();
      await screen(page, w, "no-access");
    } else {
      expect(appItems.length, "the app's sidebar has items").toBeGreaterThan(0);
    }

    // The admin console: its own sidebar, behind the Console button.
    const toggle = page.getByTestId("console-toggle");
    if (person.roles.includes("catalyx-admin")) {
      w.screen = "console";
      await toggle.click();
      await settle(page, w);
      expect(new URL(page.url()).hash, "a console screen's address is under #/console").toMatch(/^#\/console(\/|$)/);
      const consoleItems = (await sidebar(page, w, consoleExtras)).filter((id) => !appItems.includes(id));
      expect(consoleItems.length, "the admin console's sidebar has items of its own").toBeGreaterThan(0);
      w.screen = "console";
      await toggle.click();
    } else {
      await expect(toggle).toHaveCount(0);
    }

    // Every screen has an address: back returns to the screen before, and a reload (tokens are kept in memory,
    // so it signs in again) comes back to the same screen with the same tab title.
    if (appItems.length > 1) {
      w.screen = "addresses";
      await page.getByTestId(appItems[1]).first().click();
      await settle(page, w);
      const first = new URL(page.url()).hash;
      const title = await page.title();
      await page.getByTestId(appItems[0]).first().click();
      await settle(page, w);
      expect(new URL(page.url()).hash, "another screen has another address").not.toBe(first);
      await page.goBack();
      await expect.poll(() => new URL(page.url()).hash, { message: "back returns to the screen before" }).toBe(first);
      await expect(page).toHaveTitle(title);
      await page.reload();
      await page.getByTestId("sign-in").click();
      await expect(page.getByTestId("username")).toHaveText(person.username);
      expect(new URL(page.url()).hash, "a reload signs in again and returns to the same screen").toBe(first);
      await expect(page).toHaveTitle(title);
      await settle(page, w);
    }

    // The command palette: Ctrl K opens it, typing finds a screen, Enter goes there; the top bar's button
    // opens it too and Escape closes it.
    if (person.roles.length > 0) {
      w.screen = "palette";
      const palette = page.getByTestId("palette");
      await page.keyboard.press("Control+k");
      await expect(palette).toBeVisible();
      await shoot(page, w, "palette", true);
      await page.getByTestId("palette-input").fill("access tok");
      await page.keyboard.press("Enter");
      await expect(palette).toHaveCount(0);
      await expect.poll(() => new URL(page.url()).hash, { message: "the palette went to Access tokens" }).toBe("#/access-tokens");
      await page.getByTestId("palette-open").click();
      await expect(palette).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(palette).toHaveCount(0);
      await settle(page, w);
    }

    // The user menu, open, over the first screen.
    w.screen = "user-menu";
    await attempt(w, "the user menu", async () => {
      if (appItems[0]) await page.getByTestId(appItems[0]).first().click({ timeout: 4000 });
      await settle(page, w);
      await page.getByTestId("user-menu-button").click({ timeout: 4000 });
      const menu = page.getByTestId("user-menu");
      await expect(menu).toBeVisible();
      for (const r of person.roles) await expect(menu.getByText(r, { exact: true }).first()).toBeVisible();
      await shoot(page, w, "user-menu", true);
      // Sign out: Keycloak's end-session is faked and sends the browser back to the landing page.
      w.screen = "sign-out";
      if (!(await menu.isVisible())) await page.getByTestId("user-menu-button").click({ timeout: 4000 });
      await page.getByTestId("sign-out").click({ timeout: 4000 });
      await expect(page.getByTestId("sign-in")).toBeVisible();
    });
    finish(w);
  });
}
