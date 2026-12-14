// Driven by ui-walk.sh. Add a [nav testid, screen testid] pair to NAV when the sidebar gains a screen.
import { expect, test, type Page } from "@playwright/test";

const NAV: [string, string][] = [
  ["nav-home", "home"],
  ["nav-chat", "chats"],
  ["nav-approvals", "approvals"],
  ["nav-workspace", "workspaces"],
  ["nav-deploys", "deploys"],
  ["nav-developer", "developer-panel"],
  ["nav-admin", "admin-panel"],
  ["nav-platform-agents", "platform-agents"],
  ["nav-software", "software-layer"],
  ["nav-hardware", "hardware-layer"],
];
/** Items of the user menu that open a screen in the app: [menu item testid, screen testid]. */
const MENU: [string, string][] = [
  ["menu-systems", "connected-systems"],
  ["menu-overview", "admin-panel"],
  ["menu-my-access", "developer-panel"],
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

for (const run of RUNS) {
  test(`walk ${run.name}`, async ({ browser }) => {
    const ctx = await browser.newContext({ ...run, ignoreHTTPSErrors: true, baseURL: process.env.APP_URL });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(`page error: ${e.message}`));
    page.on("console", (m) => m.type() === "error" && errors.push(`console: ${m.text()}`));
    await signIn(page);
    const nav = [];
    for (const pair of NAV) if (await page.getByTestId(pair[0]).count()) nav.push(pair);

    // Every screen from every other screen: catches a screen that breaks the app when it is left.
    for (const [fromNav, fromView] of nav) {
      for (const [toNav, toView] of nav) {
        await page.getByTestId(fromNav).click();
        await expect(page.getByTestId(fromView), fromView).toBeVisible();
        await page.getByTestId(toNav).click();
        await expect(page.getByTestId(toView), `${fromView} -> ${toView}`).toBeVisible();
        await expect(page.getByTestId(toNav)).toHaveAttribute("aria-current", "page");
      }
    }

    // Every preview action answers with its note and leaves the screen in place.
    let actions = 0;
    for (const [navId, view] of nav) {
      await page.getByTestId(navId).click();
      const buttons = page.locator("[data-preview-action]");
      for (let i = 0; i < (await buttons.count()); i++) {
        await buttons.nth(i).click();
        await expect(page.getByTestId("preview-toast")).toBeVisible();
        await expect(page.getByTestId(view)).toBeVisible();
        actions++;
      }
    }

    // Screenshots for a human look; the pointer is parked so no hover state is captured.
    for (const [navId, view] of nav) {
      await page.getByTestId(navId).click();
      await page.getByTestId(view).waitFor();
      await page.mouse.move(2, run.viewport.height - 2);
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${OUT}/${run.name}-${view}.png`, fullPage: view !== "chats" });
    }

    // The user menu: open, screenshot, then each in-app admin setting it leads to.
    await page.getByTestId("user-menu-button").click();
    await expect(page.getByTestId("user-menu")).toBeVisible();
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${OUT}/${run.name}-user-menu.png` });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("user-menu")).toHaveCount(0);
    for (const [item, view] of MENU) {
      await page.getByTestId("user-menu-button").click();
      await page.getByTestId(item).click();
      await expect(page.getByTestId(view), `menu ${item}`).toBeVisible();
      await page.mouse.move(2, run.viewport.height - 2);
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${OUT}/${run.name}-${view}.png`, fullPage: true });
    }

    console.log(`${run.name}: ${nav.length} screens, ${nav.length ** 2} transitions, ${actions} preview actions, ${errors.length} errors`);
    expect(errors).toEqual([]);
    await ctx.close();
  });
}
