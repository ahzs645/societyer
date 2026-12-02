import { defineConfig } from "@playwright/test";
import base from "./playwright.finance-responsive.config";
import { chromiumLaunchOptions } from "./playwright.chromium";

const port = 4284;

export default defineConfig({
  ...base,
  testMatch: "budgets-funds-responsive.spec.ts",
  outputDir: "test-results/budgets-funds-responsive",
  use: { ...base.use, baseURL: `http://127.0.0.1:${port}`, launchOptions: chromiumLaunchOptions() },
  webServer: {
    command: `SOCIETYER_FROZEN_QUALIFICATION=1 VITE_RUNTIME_MODE=local-indexeddb VITE_LOCAL_WORKSPACE_ID=budgets-funds-playwright ./node_modules/.bin/vite --host 127.0.0.1 --port ${port} --strictPort`,
    port,
    reuseExistingServer: false,
    timeout: 90_000,
  },
});
