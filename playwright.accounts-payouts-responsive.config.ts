import { defineConfig } from "@playwright/test";
import { chromiumLaunchOptions } from "./playwright.chromium";

// Accounts (/app/financials/accounts) and Payouts (/app/payouts) on a desktop,
// a touch phone and a narrow touch phone, against an isolated local IndexedDB
// workspace. ACCOUNTS_PAYOUTS_PORT picks another port when 4683 is taken;
// ACCOUNTS_PAYOUTS_URL reuses a server that is already running.
const port = Number(process.env.ACCOUNTS_PAYOUTS_PORT ?? 4683);
const outputDir =
  process.env.ACCOUNTS_PAYOUTS_OUTPUT ??
  "test-results/accounts-payouts-responsive";

export default defineConfig({
  testDir: "tests",
  testMatch: "accounts-payouts-responsive.spec.ts",
  outputDir,
  timeout: 240_000,
  expect: { timeout: 30_000 },
  workers: 1,
  retries: 0,
  use: {
    baseURL: process.env.ACCOUNTS_PAYOUTS_URL ?? `http://127.0.0.1:${port}`,
    headless: true,
    actionTimeout: 30_000,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    timezoneId: "America/Vancouver",
    launchOptions: chromiumLaunchOptions(),
  },
  projects: [
    { name: "desktop", use: { viewport: { width: 1440, height: 1000 } } },
    { name: "touch-phone", use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } },
    { name: "narrow-phone", use: { viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } },
  ],
  webServer: process.env.ACCOUNTS_PAYOUTS_URL
    ? undefined
    : {
        command: `SOCIETYER_FROZEN_QUALIFICATION=1 VITE_RUNTIME_MODE=local-indexeddb VITE_LOCAL_WORKSPACE_ID=accounts-payouts-playwright ./node_modules/.bin/vite --host 127.0.0.1 --port ${port} --strictPort`,
        port,
        reuseExistingServer: false,
        timeout: 90_000,
      },
});
