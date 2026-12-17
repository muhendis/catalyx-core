import { defineConfig } from "@playwright/test";

// APP_URL comes from the installed release (core/tests/lib.sh); core/tests/e2e/run.sh sets it.
export default defineConfig({
  testDir: ".",
  timeout: 60_000,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: process.env.APP_URL,
    // A test cluster's certificate may come from a private CA.
    ignoreHTTPSErrors: true,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
