import { defineConfig } from "@playwright/test";
import { chromiumLaunchOptions } from "./playwright.chromium";

const baseURL = "http://127.0.0.1:4237";

export default defineConfig({
  testDir: "tests",
  testMatch: "finance-automation.spec.ts",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  workers: 1,
  use: { baseURL, headless: true, actionTimeout: 10_000, launchOptions: chromiumLaunchOptions() },
  projects: [
    { name: "desktop-1440", use: { viewport: { width: 1440, height: 1000 } } },
    { name: "touch-390", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
    { name: "touch-360", use: { viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true } },
  ],
  webServer: {
    command: "SOCIETYER_FROZEN_QUALIFICATION=1 VITE_RUNTIME_MODE=local-indexeddb VITE_LOCAL_WORKSPACE_ID=finance-automation-browser npx vite --host 127.0.0.1 --port 4237 --strictPort",
    url: baseURL,
    reuseExistingServer: false,
    timeout: 90_000,
  },
});
