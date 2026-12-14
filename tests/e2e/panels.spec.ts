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

const SHARED: [string, string][] = [
  ["nav-chat", "chats"],
  ["nav-approvals", "approvals"],
];

test("developer lands on Home, has the Developer Panel and the developer previews", async ({ page }) => {
  await signIn(page, "dev1");
  await expect(page.getByTestId("home")).toBeVisible();
  await expect(page.getByTestId("nav-admin")).toHaveCount(0);
  await expect(page.getByTestId("nav-hardware")).toHaveCount(0);

  await page.getByTestId("nav-developer").click();
  await expect(page.getByTestId("developer-panel")).toBeVisible();
  await expect(page.getByTestId("roles")).toContainText("catalyx-developer");
  await page.getByTestId("run-core-check").click();
  await expect(page.getByTestId("core-result-status")).toHaveText("HTTP 200");

  await expectPreviews(page, [...SHARED, ["nav-workspace", "workspaces"], ["nav-deploys", "deploys"]]);

  // A preview action responds, but only says that nothing changed.
  await page.getByTestId("nav-workspace").click();
  await page.getByRole("button", { name: "New workspace" }).click();
  await expect(page.getByTestId("preview-toast")).toContainText("nothing changed");
});

test("admin has the Admin Panel and the platform previews", async ({ page }) => {
  await signIn(page, "admin1");
  await expect(page.getByTestId("home")).toBeVisible();
  await expect(page.getByTestId("nav-developer")).toHaveCount(0);
  await expect(page.getByTestId("nav-workspace")).toHaveCount(0);

  await page.getByTestId("nav-admin").click();
  await expect(page.getByTestId("admin-panel")).toBeVisible();
  await expect(page.getByTestId("admin-result-status")).toHaveText("HTTP 200");
  await expect(page.getByTestId("admin-environment")).toHaveText(process.env.ENVIRONMENT ?? /.+/);
  await expect(page.getByTestId("keycloak-admin-link")).toHaveAttribute("href", /\/admin\/catalyx\/console\//);

  await expectPreviews(page, [
    ...SHARED,
    ["nav-platform-agents", "platform-agents"],
    ["nav-software", "software-layer"],
    ["nav-hardware", "hardware-layer"],
  ]);
});

test("user with both roles sees both panels", async ({ page }) => {
  await signIn(page, "both1");
  await expect(page.getByTestId("nav-developer")).toBeVisible();
  await page.getByTestId("nav-admin").click();
  await expect(page.getByTestId("admin-result-status")).toHaveText("HTTP 200");
});

test("user without roles sees No access and no menu", async ({ page }) => {
  await signIn(page, "norole1");
  await expect(page.getByTestId("no-access")).toBeVisible();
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

test("the user menu shows account items, admin settings only to admins, and signs out", async ({ page }) => {
  await signIn(page, "dev1");
  const button = page.getByTestId("user-menu-button");
  await button.click();
  const menu = page.getByTestId("user-menu");
  await expect(menu).toBeVisible();
  await expect(menu.getByTestId("menu-my-access")).toBeFocused();
  await expect(menu.getByTestId("menu-account")).toHaveAttribute("href", /\/realms\/catalyx\/account\/$/);
  await expect(menu.getByTestId("menu-systems")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(button).toBeFocused();
  await button.click();
  await page.getByTestId("menu-my-access").click();
  await expect(page.getByTestId("developer-panel")).toBeVisible();
  await button.click();
  await page.getByTestId("sign-out").click();
  await expect(page.getByTestId("sign-in")).toBeVisible();
});

test("admin opens Connected systems from the user menu and sees live status", async ({ page }) => {
  await signIn(page, "admin1");
  await page.getByTestId("user-menu-button").click();
  await expect(page.getByTestId("menu-users")).toHaveAttribute("href", /\/admin\/catalyx\/console\//);
  await page.getByTestId("menu-systems").click();
  await expect(page.getByTestId("connected-systems")).toBeVisible();
  await expect(page.getByTestId("system-identity-status")).toHaveText("Connected");
  await expect(page.getByTestId("system-api-status")).toHaveText("Connected");
  for (const id of ["git", "rollout", "llm"]) {
    await expect(page.getByTestId(`system-${id}-status`)).toHaveText("Not connected yet");
  }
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
