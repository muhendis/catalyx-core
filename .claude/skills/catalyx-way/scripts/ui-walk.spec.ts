// Driven by ui-walk.sh. When a sidebar gains a screen, add its [nav testid, screen testid] pair to APP (the
// app everyone with a role sees) or CONSOLE (the admin console, behind the Console button).
import { expect, test, type Page } from "@playwright/test";

declare const process: { env: Record<string, string | undefined> }; // Node's, without @types/node

const APP: [string, string][] = [
  ["nav-home", "home"],
  ["nav-chat", "chats"],
  ["nav-approvals", "approvals"],
  ["nav-workspace", "workspaces"],
  ["nav-apps", "apps"],
  ["nav-deploys", "deploys"],
  ["nav-tokens", "access-tokens"],
  ["nav-playground", "playground"],
  ["nav-system-status", "system-status"],
];
const CONSOLE: [string, string][] = [
  ["nav-admin", "admin-panel"],
  ["nav-console-workspaces", "console-workspaces"],
  ["nav-platform-agents", "platform-agents"],
  ["nav-software", "software-layer"],
  ["nav-hardware", "hardware-layer"],
  ["nav-systems", "connected-systems"],
];
const OUT = process.env.OUT ?? "out";

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByTestId("sign-in").click();
  await page.locator("#username").fill("both1");
  await page.locator("#password").fill(process.env.CATALYX_TEST_PASSWORD ?? "");
  await page.locator("#kc-login").click();
  await expect(page.getByTestId("username")).toHaveText("both1");
}

const RUNS = [
  { name: "desktop-light", viewport: { width: 1440, height: 900 }, colorScheme: "light" as const },
  { name: "desktop-dark", viewport: { width: 1440, height: 900 }, colorScheme: "dark" as const },
  { name: "phone-light", viewport: { width: 390, height: 844 }, colorScheme: "light" as const },
];

/** Every screen of one area from every other one: catches a screen that breaks the app when it is left. */
async function transitions(page: Page, nav: [string, string][]) {
  for (const [fromNav, fromView] of nav) {
    for (const [toNav, toView] of nav) {
      await page.getByTestId(fromNav).click();
      await expect(page.getByTestId(fromView), fromView).toBeVisible();
      await page.getByTestId(toNav).click();
      await expect(page.getByTestId(toView), `${fromView} -> ${toView}`).toBeVisible();
      await expect(page.getByTestId(toNav)).toHaveAttribute("aria-current", "page");
    }
  }
  return nav.length ** 2;
}

/** Every preview action answers with its note and leaves the screen in place. */
async function previewActions(page: Page, nav: [string, string][]) {
  let n = 0;
  for (const [navId, view] of nav) {
    await page.getByTestId(navId).click();
    const buttons = page.locator("[data-preview-action]");
    for (let i = 0; i < (await buttons.count()); i++) {
      await buttons.nth(i).click();
      await expect(page.getByTestId("preview-toast")).toBeVisible();
      await expect(page.getByTestId(view)).toBeVisible();
      n++;
    }
  }
  return n;
}

async function shoot(page: Page, name: string, height: number, fullPage = true) {
  await expect(page.getByTestId("preview-toast")).toHaveCount(0, { timeout: 5000 }); // no leftover note
  await page.mouse.move(2, height - 2); // no hover state in the picture
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage });
}

for (const run of RUNS) {
  test(`walk ${run.name}`, async ({ browser }) => {
    const ctx = await browser.newContext({ ...run, ignoreHTTPSErrors: true, baseURL: process.env.APP_URL });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(`page error: ${e.message}`));
    page.on("console", (m) => m.type() === "error" && errors.push(`console: ${m.text()}`));
    await signIn(page);
    const h = run.viewport.height;

    // The app.
    let moves = await transitions(page, APP);
    let actions = await previewActions(page, APP);
    for (const [navId, view] of APP) {
      await page.getByTestId(navId).click();
      await page.getByTestId(view).waitFor();
      await shoot(page, `${run.name}-${view}`, h, view !== "chats");
    }

    // The user menu.
    await page.getByTestId("user-menu-button").click();
    await expect(page.getByTestId("user-menu")).toBeVisible();
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${OUT}/${run.name}-user-menu.png` });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("user-menu")).toHaveCount(0);

    // The admin console, and back to the app.
    await page.getByTestId("console-toggle").click();
    await expect(page.getByTestId("console-badge")).toBeVisible();
    moves += await transitions(page, CONSOLE);
    actions += await previewActions(page, CONSOLE);
    for (const [navId, view] of CONSOLE) {
      await page.getByTestId(navId).click();
      await page.getByTestId(view).waitFor();
      await shoot(page, `${run.name}-console-${view}`, h);
    }
    await page.getByTestId("console-toggle").click();
    await expect(page.getByTestId("console-badge")).toHaveCount(0);

    console.log(`${run.name}: ${APP.length + CONSOLE.length} screens, ${moves} transitions, ${actions} preview actions, ${errors.length} errors`);
    expect(errors).toEqual([]);
    await ctx.close();
  });
}
