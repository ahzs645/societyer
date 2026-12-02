import { defineConfig } from "@playwright/test";
import { chromiumLaunchOptions } from "./playwright.chromium";

export default defineConfig({
  testDir: "tests",
  testMatch: "finance-imports.spec.ts",
  outputDir: "/tmp/societyer-finance-imports-browser",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:4272",
    launchOptions: chromiumLaunchOptions(),
    headless: true,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    timezoneId: "America/Vancouver",
  },
  projects: [
    { name: "desktop", use: { viewport: { width: 1440, height: 1000 } } },
    { name: "touch-390", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
    { name: "touch-360", use: { viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true } },
  ],
  webServer: {
    command: "SOCIETYER_FROZEN_QUALIFICATION=1 VITE_RUNTIME_MODE=local-indexeddb VITE_LOCAL_WORKSPACE_ID=finance-imports-playwright npx vite --host 127.0.0.1 --port 4272 --strictPort",
    port: 4272,
    reuseExistingServer: false,
    timeout: 90_000,
  },
});
