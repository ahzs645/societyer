import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";
import { chromiumLaunchOptions } from "./playwright.chromium";

// Receipt capture (reading receipts and bills, the Email and reading drawer) on
// the local IndexedDB runtime's demo workspace at desktop, touch-phone and
// narrow-phone sizes. Set RECEIPT_RESPONSIVE_URL to reuse a running local-runtime
// dev server, RECEIPT_RESPONSIVE_OUTPUT for the screenshots and traces, and
// RECEIPT_RESPONSIVE_VITE_CONFIG to start Vite with another config (for
// example one with its own cacheDir when other dev servers share node_modules).
const existing = process.env.RECEIPT_RESPONSIVE_URL;
const port = Number(process.env.RECEIPT_RESPONSIVE_PORT ?? 4673);
const viteConfig = process.env.RECEIPT_RESPONSIVE_VITE_CONFIG;

export default defineConfig({
  testDir: "tests",
  testMatch: "receipt-capture-responsive.spec.ts",
  outputDir: process.env.RECEIPT_RESPONSIVE_OUTPUT ?? join(tmpdir(), "societyer-receipt-capture-responsive"),
  timeout: 180_000,
  expect: { timeout: 30_000 },
  workers: 1,
  retries: 0,
  use: {
    baseURL: existing ?? `http://127.0.0.1:${port}`,
    headless: true,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    timezoneId: "America/Vancouver",
    launchOptions: chromiumLaunchOptions(),
  },
  projects: [
    { name: "desktop", use: { viewport: { width: 1440, height: 1000 } } },
    { name: "touch-phone", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
    { name: "narrow-phone", use: { viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true } },
  ],
  webServer: existing
    ? undefined
    : {
        command: `SOCIETYER_FROZEN_QUALIFICATION=1 VITE_RUNTIME_MODE=local-indexeddb VITE_DISABLE_NATIVE_FILE_STORAGE=0 VITE_LOCAL_WORKSPACE_ID=receipt-capture-playwright ./node_modules/.bin/vite --host 127.0.0.1 --port ${port} --strictPort${viteConfig ? ` --config ${viteConfig}` : ""}`,
        port,
        reuseExistingServer: false,
        timeout: 120_000,
      },
});
