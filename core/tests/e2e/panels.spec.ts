import { expect, test, type Page } from "@playwright/test";

const password = process.env.CATALYX_TEST_PASSWORD ?? "";

async function signIn(page: Page, username: string) {
  await page.goto("/");
  await page.getByTestId("sign-in").click();
  // Keycloak login form
  await page.locator("#username").fill(username);
  await page.locator("#password").fill(password);
  await page.locator("#kc-login").click();
  await expect(page.getByTestId("username")).toHaveText(username);
}

/** Opens each preview screen from the sidebar and checks that it says it shows sample data. */
async function expectPreviews(page: Page, screens: [string, string][]) {
  for (const [nav, screen] of screens) {
    await page.getByTestId(nav).click();
    const view = page.getByTestId(screen);
    await expect(view).toBeVisible();
    await expect(view.getByTestId("preview-note")).toBeVisible();
  }
}

/** The app's sidebar is the same for every user with a role. */
const APP: [string, string][] = [
  ["nav-chat", "chats"],
  ["nav-approvals", "approvals"],
  ["nav-deploys", "deploys"],
];

/** The user menu lists the user's Catalyx roles (from the token). */
async function expectRoles(page: Page, roles: string[]) {
  await page.getByTestId("user-menu-button").click();
  const menu = page.getByTestId("user-menu");
  for (const r of roles) await expect(menu.getByText(r, { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
}

test("developer lands on Home, works in the app, and has no admin console", async ({ page }) => {
  await signIn(page, "dev1");
  await expect(page.getByTestId("home")).toBeVisible();
  await expect(page.getByTestId("console-toggle")).toHaveCount(0);
  await expect(page.getByTestId("nav-admin")).toHaveCount(0);

  await expectRoles(page, ["catalyx-developer"]);
  await expectPreviews(page, APP);

  // A preview action responds, but only says that nothing changed.
  await page.getByTestId("nav-chat").click();
  await page.locator("[data-preview-action]").first().click();
  await expect(page.getByTestId("preview-toast")).toContainText("nothing changed");

  // Workspaces is live (D57): its screen opens, with workspaces on or off in this install.
  await page.getByTestId("nav-workspace").click();
  await expect(page.getByTestId("workspaces")).toBeVisible();
  await expect(page.getByTestId("workspaces").getByTestId("preview-note")).toHaveCount(0);

  // Apps is live (D75): its list, or why hosting is off in this install.
  await page.getByTestId("nav-apps").click();
  await expect(page.getByTestId("apps-table").or(page.getByTestId("apps-off"))).toBeVisible();
  await expect(page.getByTestId("apps").getByTestId("preview-note")).toHaveCount(0);
});

test("admin works like a developer and switches to the admin console and back", async ({ page }) => {
  await signIn(page, "admin1");
  await expect(page.getByTestId("home")).toBeVisible();
  // The same app as a developer: catalyx-admin includes catalyx-developer.
  await expectRoles(page, ["catalyx-admin", "catalyx-developer"]);
  await expectPreviews(page, APP);
  await expect(page.getByTestId("nav-admin")).toHaveCount(0);

  await page.getByTestId("nav-deploys").click();
  await page.getByTestId("console-toggle").click();
  await expect(page.getByTestId("console-badge")).toBeVisible();
  await expect(page.getByTestId("console-toggle")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("admin-panel")).toBeVisible();
  await expect(page.getByTestId("nav-home")).toHaveCount(0);
  await expect(page.getByTestId("admin-result-status")).toHaveText("HTTP 200");
  await expect(page.getByTestId("admin-environment")).toHaveText(process.env.ENVIRONMENT ?? /.+/);
  await expect(page.getByTestId("keycloak-admin-link")).toHaveAttribute("href", /\/admin\/catalyx\/console\//);
  await expect(page.getByTestId("nav-users")).toHaveAttribute("href", /\/admin\/catalyx\/console\//);

  await expectPreviews(page, [
    ["nav-platform-agents", "platform-agents"],
    ["nav-software", "software-layer"],
    ["nav-hardware", "hardware-layer"],
  ]);

  // Exit returns to where the admin was in the app; Console returns to the last console screen.
  await page.getByTestId("console-toggle").click();
  await expect(page.getByTestId("deploys")).toBeVisible();
  await expect(page.getByTestId("console-badge")).toHaveCount(0);
  await page.getByTestId("console-toggle").click();
  await expect(page.getByTestId("hardware-layer")).toBeVisible();
});

test("user with both roles has the app and the admin console", async ({ page }) => {
  await signIn(page, "both1");
  await expectRoles(page, ["catalyx-admin", "catalyx-developer"]);
  await expect(page.getByTestId("home")).toBeVisible();
  await page.getByTestId("console-toggle").click();
  await expect(page.getByTestId("admin-result-status")).toHaveText("HTTP 200");
});

test("user without roles sees No access and no menu", async ({ page }) => {
  await signIn(page, "norole1");
  await expect(page.getByTestId("no-access")).toBeVisible();
  await expect(page.getByTestId("console-toggle")).toHaveCount(0);
  await expect(page.getByTestId("nav-chat")).toHaveCount(0);
  await expect(page.getByTestId("new-task")).toHaveCount(0);
});

test("a task typed on Home opens a draft chat with the preview reply", async ({ page }) => {
  await signIn(page, "dev1");
  await page.getByTestId("nav-chat").click();
  await page.getByTestId("new-task").click();
  await expect(page.getByTestId("home-composer")).toBeFocused();
  await page.getByTestId("home-composer").fill("Open a GPU workspace for churn-model");
  await page.getByTestId("home-start").click();
  const conversation = page.getByTestId("conversation");
  await expect(conversation.getByTestId("message-user")).toHaveText(/Open a GPU workspace for churn-model/);
  await expect(conversation.getByTestId("message-bot")).toContainText("This is a preview, so nothing was started.");
});

test("the user menu holds account items only, closes on Escape, and signs out", async ({ page }) => {
  await signIn(page, "dev1");
  const button = page.getByTestId("user-menu-button");
  await button.click();
  const menu = page.getByTestId("user-menu");
  await expect(menu).toBeVisible();
  await expect(menu.getByTestId("menu-account")).toBeFocused();
  await expect(menu.getByTestId("menu-account")).toHaveAttribute("href", /\/realms\/catalyx\/account\/$/);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(button).toBeFocused();
  await button.click();
  await page.getByTestId("sign-out").click();
  await expect(page.getByTestId("sign-in")).toBeVisible();
});

test("Keycloak's account page opens for a test user", async ({ page }) => {
  // Imported users need the realm's default role (manage-account, view-profile) for this page.
  await page.goto(`${process.env.ID_URL}/realms/catalyx/account/`);
  await page.locator("#username").fill("dev1");
  await page.locator("#password").fill(password);
  await page.locator("#kc-login").click();
  await expect(page.getByText("Personal info").first()).toBeVisible();
  await expect(page.getByText("Something went wrong")).toHaveCount(0);
});

/** The nine systems of GET /api/systems (D71), in the order the page lists them. */
const SYSTEMS = ["api", "keycloak", "gateway", "database", "kubernetes", "kubeflow", "models", "litellm", "observability"];

test("developer sees the systems page: nine systems with their state, no details and no links", async ({ page }) => {
  await signIn(page, "dev1");
  await page.getByTestId("nav-system-status").click();
  const view = page.getByTestId("system-status");
  await expect(view).toBeVisible();
  await expect(view.getByTestId("preview-note")).toHaveCount(0);
  await expect(view.getByTestId("systems-headline")).toBeVisible();
  for (const id of SYSTEMS) {
    await expect(view.getByTestId(`system-${id}`)).toBeVisible();
    await expect(view.getByTestId(`system-${id}-state`)).toHaveAttribute("data-state", /^(ok|down|off)$/);
    await expect(view.getByTestId(`system-${id}-summary`)).not.toBeEmpty();
  }
  await expect(view.locator('li[data-testid^="system-"]')).toHaveCount(SYSTEMS.length);
  // The API that answered and the Keycloak that signed this user in work; models are not checked yet.
  await expect(view.getByTestId("system-api-state")).toHaveAttribute("data-state", "ok");
  await expect(view.getByTestId("system-keycloak-state")).toHaveAttribute("data-state", "ok");
  await expect(view.getByTestId("system-models-state")).toHaveAttribute("data-state", "off");
  // Details, links and the planned list are for admins: the API leaves them out, the page shows none.
  await expect(view.locator('[data-testid$="-toggle"]')).toHaveCount(0);
  await expect(view.locator('[data-testid$="-details"]')).toHaveCount(0);
  await expect(view.locator('[data-testid$="-link"]')).toHaveCount(0);
  await expect(view.getByTestId("planned-systems")).toHaveCount(0);
});

test("admin console shows the systems with their details, and what is planned", async ({ page }) => {
  await signIn(page, "admin1");
  await page.getByTestId("console-toggle").click();
  await page.getByTestId("nav-systems").click();
  const view = page.getByTestId("connected-systems");
  await expect(view).toBeVisible();
  await expect(view.locator('li[data-testid^="system-"]')).toHaveCount(SYSTEMS.length);
  await expect(view.getByTestId("system-api-state")).toHaveAttribute("data-state", "ok");
  await expect(view.getByTestId("system-keycloak-state")).toHaveAttribute("data-state", "ok");
  await expect(view.getByTestId("system-gateway-state")).toHaveAttribute("data-state", "ok");

  // A row opens its details: what the check asked, and the link to the system.
  const toggle = view.getByTestId("system-keycloak-toggle");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const details = view.getByTestId("system-keycloak-details");
  await expect(details).toContainText("Realm");
  await expect(details).toContainText("catalyx");
  await expect(view.getByTestId("system-keycloak-link")).toHaveAttribute("href", /\/admin\/catalyx\/console\/$/);
  await toggle.click();
  await expect(details).toHaveCount(0);

  // What deploying by chat needs is listed apart, without a state.
  for (const id of ["git", "rollout", "llm"]) {
    await expect(view.getByTestId("planned-systems").getByTestId(`planned-${id}`)).toContainText("Not connected");
  }

  // The same page in the app, with the admin's details.
  await page.getByTestId("console-toggle").click();
  await page.getByTestId("nav-system-status").click();
  await expect(page.getByTestId("system-status").getByTestId("system-api-toggle")).toBeVisible();
});

test("Playground calls the sample app hello with the developer's own token", async ({ page }) => {
  await signIn(page, "dev1");
  await page.getByTestId("nav-playground").click();
  await expect(page.getByTestId("playground")).toBeVisible();
  await expect(page.getByTestId("pg-service")).toHaveValue("hello");
  await page.getByTestId("pg-send").click();
  await expect(page.getByTestId("pg-status")).toHaveText("HTTP 200");
  await expect(page.getByTestId("pg-out")).toContainText('"message": "hello world"');
  await expect(page.getByTestId("pg-out")).toContainText('"user": "dev1"');

  // The CA download sits by the curl when the cluster serves a private CA (ingress.caSecret), not otherwise.
  const ca = await page.evaluate(async () => {
    const r = await fetch("/ca.crt", { cache: "no-store" });
    return { ok: r.ok, text: r.ok ? await r.text() : "" };
  });
  if (ca.ok) {
    expect(ca.text).toContain("-----BEGIN CERTIFICATE-----");
    expect(ca.text).not.toContain("PRIVATE KEY");
    await expect(page.getByTestId("pg-ca-download")).toBeVisible();
    await expect(page.getByTestId("pg-curl")).toContainText("--cacert catalyx-ca.crt");
  } else {
    await expect(page.getByTestId("pg-ca-download")).toHaveCount(0);
    await expect(page.getByTestId("pg-curl")).not.toContainText("--cacert");
  }

  await page.getByTestId("pg-method").selectOption("POST");
  await page.getByTestId("pg-path").fill("echo");
  await page.getByTestId("pg-send").click();
  await expect(page.getByTestId("pg-out")).toContainText('"youSent"');
});

test("developer makes an access token, tries it in the Playground, renews its secret and revokes it", async ({ page }) => {
  page.on("dialog", (d) => d.accept());
  const name = `e2e-${Date.now().toString(36)}`;
  await signIn(page, "dev1");
  await page.getByTestId("nav-tokens").click();
  await expect(page.getByTestId("access-tokens")).toBeVisible();
  await page.getByTestId("token-new").click();
  await page.getByTestId("token-name").fill(name);
  await page.getByTestId("token-service-hello").check();
  await expect(page.getByTestId("token-rpm")).toHaveValue("600");
  await page.getByTestId("token-rpm").fill("60"); // typed: any whole number, 0 = none of its own
  await page.getByTestId("token-submit").click();

  // Client ID, secret (shown once) and token URL: standard OAuth2 client credentials.
  await expect(page.getByTestId("access-token-client")).toHaveText(`cred-${name}`);
  await expect(page.getByTestId("access-token-url")).toHaveText(/\/realms\/catalyx\/protocol\/openid-connect\/token$/);
  const value = page.getByTestId("access-token-value");
  await expect(value).toHaveText(/^[A-Za-z0-9]{20,}$/);
  const secret = (await value.textContent()) ?? "";
  await expect(page.getByTestId(`token-status-${name}`)).toHaveText("Active");
  await expect(page.getByTestId(`token-limit-${name}`)).toHaveText("60/min");
  await expect(page.getByTestId(`token-client-${name}`)).toHaveText(`cred-${name}`);
  await expect(page.getByTestId(`token-row-${name}`)).not.toContainText(secret);

  // Tried in the Playground: the page gets a JWT from Keycloak, and hello sees the token's client, not dev1.
  await page.getByTestId("access-token-try").click();
  await expect(page.getByTestId("pg-client-id")).toHaveValue(`cred-${name}`);
  await page.getByTestId("pg-send").click();
  await expect(page.getByTestId("pg-status")).toHaveText("HTTP 200");
  await expect(page.getByTestId("pg-out")).toContainText(`"client": "cred-${name}"`);

  // The same with curl: first the JWT from the token URL, then the call; shown with the secret
  // shortened, copied whole.
  const curl = page.getByTestId("pg-curl");
  await expect(curl).toContainText("grant_type=client_credentials");
  await expect(curl).toContainText(`client_id='cred-${name}'`);
  await expect(curl).toContainText(`client_secret='${secret.slice(0, 12)}…'`);
  await expect(curl).not.toContainText(secret);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByTestId("pg-curl-copy").click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain(`client_secret='${secret}'`);
  expect(copied).toContain('-H "Authorization: Bearer $TOKEN"');

  // A new secret: shown once; the old one stops at once.
  await page.getByTestId("nav-tokens").click();
  await page.getByTestId(`token-secret-${name}`).click();
  await expect(value).toHaveText(/^[A-Za-z0-9]{20,}$/);
  const renewed = (await value.textContent()) ?? "";
  expect(renewed).not.toBe(secret);
  await page.getByTestId("access-token-done").click();
  await page.getByTestId("nav-playground").click();
  await page.getByTestId("pg-token-access").check();
  await page.getByTestId("pg-client-id").fill(`cred-${name}`);
  await page.getByTestId("pg-client-secret").fill(secret);
  await page.getByTestId("pg-send").click();
  await expect(page.getByTestId("pg-status")).toHaveText("HTTP 401");
  await expect(page.getByTestId("pg-by")).toHaveText("from Keycloak (token URL)");
  await page.getByTestId("pg-client-secret").fill(renewed);
  await page.getByTestId("pg-send").click();
  await expect(page.getByTestId("pg-status")).toHaveText("HTTP 200");

  // Revoked: Keycloak gives it no new JWT.
  await page.getByTestId("nav-tokens").click();
  await page.getByTestId(`token-revoke-${name}`).click();
  await expect(page.getByTestId(`token-status-${name}`)).toHaveText("Revoked");
  await page.getByTestId("nav-playground").click();
  await page.getByTestId("pg-token-access").check();
  await page.getByTestId("pg-client-id").fill(`cred-${name}`);
  await page.getByTestId("pg-client-secret").fill(renewed);
  await page.getByTestId("pg-send").click();
  await expect(page.getByTestId("pg-status")).toHaveText(/HTTP 4\d\d/);
  await expect(page.getByTestId("pg-by")).toHaveText("from Keycloak (token URL)");
});

test("day/night toggle switches the theme and remembers it", async ({ page }) => {
  // The toggle is in the signed-in app; the landing page always uses its own dark look.
  await signIn(page, "dev1");
  const html = page.locator("html");
  const before = await html.getAttribute("data-theme");
  expect(before === "light" || before === "dark").toBeTruthy();
  const after = before === "dark" ? "light" : "dark";
  await page.getByTestId("theme-toggle").click();
  await expect(html).toHaveAttribute("data-theme", after);
  await page.reload();
  await expect(html).toHaveAttribute("data-theme", after);
});

test("landing page opens and closes the AI for AI manifesto", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("manifesto-open").click();
  const manifesto = page.getByTestId("manifesto");
  await expect(manifesto).toBeVisible();
  await expect(manifesto.getByRole("listitem")).toHaveCount(6);
  await page.keyboard.press("Escape");
  await expect(manifesto).toHaveCount(0);
  await expect(page.getByTestId("sign-in")).toBeVisible();
});

test("Catalyx admin manages permissions in the catalyx realm's Keycloak console", async ({ page }) => {
  await page.goto(`${process.env.ID_URL}/admin/catalyx/console/#/catalyx/users`);
  await page.locator("#username").fill("admin1");
  await page.locator("#password").fill(password);
  await page.locator("#kc-login").click();
  await expect(page.getByRole("link", { name: "dev1", exact: true })).toBeVisible();
});
