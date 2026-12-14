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

async function expectComingSoon(page: Page) {
  for (const id of ["nav-chat", "nav-models", "nav-agents", "nav-mcp", "nav-apis", "nav-workspace"]) {
    const item = page.getByTestId(id);
    await expect(item).toBeDisabled();
    await expect(item).toContainText("Coming soon");
  }
}

test("developer sees Developer Panel and the Core API returns 200", async ({ page }) => {
  await signIn(page, "dev1");
  await expect(page.getByTestId("developer-panel")).toBeVisible();
  await expect(page.getByTestId("nav-admin")).toHaveCount(0);
  await expect(page.getByTestId("nav-approvals")).toHaveCount(0);
  await expect(page.getByTestId("roles")).toContainText("catalyx-developer");
  await page.getByTestId("run-core-check").click();
  await expect(page.getByTestId("core-result-status")).toHaveText("HTTP 200");
  await expectComingSoon(page);
});

test("admin sees Admin Panel and the Admin API returns 200", async ({ page }) => {
  await signIn(page, "admin1");
  await expect(page.getByTestId("admin-panel")).toBeVisible();
  await expect(page.getByTestId("nav-developer")).toHaveCount(0);
  await expect(page.getByTestId("admin-result-status")).toHaveText("HTTP 200");
  await expect(page.getByTestId("admin-environment")).toHaveText(process.env.ENVIRONMENT ?? /.+/);
  await expect(page.getByTestId("keycloak-admin-link")).toHaveAttribute("href", /\/admin\/catalyx\/console\//);
  await expect(page.getByTestId("nav-approvals")).toBeDisabled();
  await expectComingSoon(page);
});

test("user with both roles sees both panels", async ({ page }) => {
  await signIn(page, "both1");
  await expect(page.getByTestId("nav-developer")).toBeVisible();
  await page.getByTestId("nav-admin").click();
  await expect(page.getByTestId("admin-result-status")).toHaveText("HTTP 200");
});

test("user without roles sees No access", async ({ page }) => {
  await signIn(page, "norole1");
  await expect(page.getByTestId("no-access")).toBeVisible();
  await expectComingSoon(page);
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
