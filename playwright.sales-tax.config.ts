import { defineConfig } from "@playwright/test";
import { chromiumLaunchOptions } from "./playwright.chromium";

export default defineConfig({
  testDir: "tests",
  testMatch: "sales-tax.spec.ts",
  outputDir: "test-results/sales-tax",
  timeout: 120_000,
  expect: { timeout: 25_000 },
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:4257",
    launchOptions: {
      ...chromiumLaunchOptions(),
      args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost"],
    },
    serviceWorkers: "block",
    actionTimeout: 20_000,
    timezoneId: "America/Vancouver",
    screenshot: "only-on-failure",
    trace: "off",
  },
  projects: [
    { name: "desktop", use: { viewport: { width: 1440, height: 1000 } } },
    { name: "touch-390", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
    { name: "touch-360", use: { viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true } },
  ],
  webServer: process.env.SOCIETYER_SALES_TAX_REUSE_SERVER ? undefined : {
    command: "SOCIETYER_FROZEN_QUALIFICATION=1 VITE_RUNTIME_MODE=local-indexeddb VITE_LOCAL_WORKSPACE_ID=sales-tax-playwright npx vite --host 127.0.0.1 --port 4257 --strictPort",
    port: 4257,
    timeout: 90_000,
  },
});
