import { defineConfig, devices } from "@playwright/test";
import { chromiumLaunchOptions } from "./playwright.chromium";

// Overridable so parallel checkouts on one machine do not collide.
const PORT = Number(process.env.INTERFACE_AUDIT_PORT ?? 4177);

// INTERFACE_AUDIT_WEBKIT=1 keeps the same project names so existing width
// checks run unchanged. The phone projects also get the iPhone user agent.
const useWebKit = process.env.INTERFACE_AUDIT_WEBKIT === "1";
const phone = useWebKit ? devices["iPhone 13"] : { isMobile: true, hasTouch: true };

export default defineConfig({
  testDir: "tests",
  testMatch: "interface-*.spec.ts",
  timeout: useWebKit ? 75_000 : 35_000,
  expect: { timeout: useWebKit ? 30_000 : 12_000 },
  fullyParallel: true,
  outputDir: process.env.INTERFACE_AUDIT_OUTPUT ?? "tmp/interface-suite-results",
  workers: 2,
  retries: 0,
  reporter: [["list"], ["json", { outputFile: process.env.INTERFACE_AUDIT_REPORT ?? "tmp/interface-results.json" }]],
  use: {
    baseURL: process.env.INTERFACE_AUDIT_URL ?? `http://127.0.0.1:${PORT}`,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    browserName: useWebKit ? "webkit" : "chromium",
    launchOptions: useWebKit ? { executablePath: process.env.SOCIETYER_WEBKIT_PATH } : chromiumLaunchOptions(),
  },
  webServer: process.env.INTERFACE_AUDIT_URL ? undefined : {
    command: `VITE_E2E_TEST_HARNESS=1 npx vite --host 127.0.0.1 --port ${PORT} --strictPort`,
    port: PORT,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
  projects: [
    { name: "narrow-phone", use: { ...phone, viewport: { width: 320, height: 740 } } },
    { name: "phone", use: { ...phone, viewport: { width: 390, height: 844 } } },
    { name: "tablet", use: { viewport: { width: 768, height: 1024 }, hasTouch: true } },
    { name: "desktop", use: { viewport: { width: 1440, height: 900 } } },
  ],
});
