import { defineConfig } from "@playwright/test";

// APP_URL comes from the installed release (core/tests/lib.sh); core/tests/e2e/run.sh sets it.
export default defineConfig({
  testDir: ".",
  timeout: 60_000,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: process.env.APP_URL,
    // K3s uses a self-signed CA; OpenShift uses the router certificate.
    ignoreHTTPSErrors: true,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
