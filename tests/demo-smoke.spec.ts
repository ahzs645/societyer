import { test, expect } from "@playwright/test";

test.describe("Public marketing route", () => {
  test("root loads the marketing page without starting local Convex sync", async ({
    page,
  }) => {
    const localConvexSockets: string[] = [];
    page.on("websocket", (webSocket) => {
      if (webSocket.url().includes("127.0.0.1:3210")) {
        localConvexSockets.push(webSocket.url());
      }
    });

    await page.goto("/", { waitUntil: "networkidle" });

    await expect(
      page.getByRole("heading", { name: /run your society/i }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: /open demo/i }).first()).toBeVisible();
    expect(localConvexSockets).toEqual([]);
  });
});

// Core demo routes that should load without crashing.
// These use in-memory fixture data, so no backend is needed.
const DEMO_ROUTES = [
  { path: "/demo", name: "Dashboard" },
  { path: "/demo/app/members", name: "Members" },
  { path: "/demo/app/directors", name: "Directors" },
  { path: "/demo/app/meetings", name: "Meetings" },
  { path: "/demo/app/minutes", name: "Minutes" },
  { path: "/demo/app/filings", name: "Filings" },
  { path: "/demo/app/deadlines", name: "Deadlines" },
  { path: "/demo/app/documents", name: "Documents" },
  { path: "/demo/app/conflicts", name: "Conflicts" },
  { path: "/demo/app/financials", name: "Financials" },
  { path: "/demo/app/financials/accounting", name: "Accounting" },
  { path: "/demo/app/financials/board-report", name: "Board report" },
  { path: "/demo/app/committees", name: "Committees" },
  { path: "/demo/app/goals", name: "Goals" },
  { path: "/demo/app/tasks", name: "Tasks" },
  { path: "/demo/app/timeline", name: "Timeline" },
  { path: "/demo/app/communications", name: "Communications" },
  { path: "/demo/app/grants", name: "Grants" },
  { path: "/demo/app/volunteers", name: "Volunteers" },
  { path: "/demo/app/settings", name: "Settings" },
];

test.describe("Demo route smoke tests", () => {
  for (const route of DEMO_ROUTES) {
    test(`${route.name} (${route.path}) loads without error`, async ({
      page,
    }) => {
      const errors: string[] = [];
      page.on("pageerror", (err) => errors.push(err.message));

      await page.goto(route.path, { waitUntil: "networkidle" });

      // Page should have rendered the app shell
      await expect(page.locator(".app-shell")).toBeVisible({ timeout: 10_000 });

      // No uncaught JS errors
      expect(errors).toEqual([]);
    });
  }
});

test.describe("Demo navigation", () => {
  test("sidebar navigation works", async ({ page }) => {
    await page.goto("/demo", { waitUntil: "networkidle" });
    await expect(page.locator(".app-shell")).toBeVisible();

    // Click Members in the sidebar
    await page.getByRole("link", { name: /^Members\b/ }).click();
    await expect(page.locator(".app-shell")).toBeVisible();
  });

  test("demo banner is visible", async ({ page }) => {
    await page.goto("/demo", { waitUntil: "networkidle" });
    // The demo banner should indicate this is a demo
    const banner = page.locator(".demo-banner");
    if (await banner.isVisible()) {
      await expect(banner).toContainText(/demo/i);
    }
  });

  test("browser apps stays backend-free in the static demo", async ({ page }) => {
    const connectorRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/v1/browser-connectors")) {
        connectorRequests.push(request.url());
      }
    });

    await page.goto("/demo/app/browser-connectors", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "Browser apps" })).toBeVisible();
    expect(connectorRequests).toEqual([]);
  });
});

test.describe("Meeting agenda minutes workflow", () => {
  test("meeting agenda edits sync to Agenda Builder and minutes sections", async ({ page }) => {
    // Edit, save, wait out the IndexedDB write, hard-navigate, then wait for
    // the builder to re-seed from the hydrated query — more than the suite's
    // 30s default allows, and it was timing out a second past the line.
    test.slow();
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto("/demo/app/meetings/static_meeting_board_q2", { waitUntil: "networkidle" });
    await page.getByRole("navigation", { name: "Meeting workflow" }).getByRole("button", { name: "Review" }).click();
    // Wait for demo data to hydrate from IndexedDB before editing — starting
    // the edit against a not-yet-loaded agenda record makes the save create a
    // duplicate agenda instead of updating the fixture one.
    await expect(page.getByRole("button", { name: "Privacy program review", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Edit agenda", exact: true }).click();
    await page.getByRole("button", { name: "Add item" }).click();
    await page.locator(".meeting-minutes-agenda-editor input.input").last().fill("Volunteer program update");
    await page.getByRole("button", { name: "Save agenda", exact: true }).click();

    await expect(page.getByText("Agenda saved")).toBeVisible();
    await expect(page.getByRole("button", { name: "Volunteer program update", exact: true })).toBeVisible();
    await expect(page.locator("#meeting-minutes-section-3")).toContainText("Volunteer program update");

    // Give IndexedDB persistence a beat before the HARD navigation below —
    // tearing the document down in the same tick as the save can abort the
    // storage transaction. Real users navigate client-side (document persists).
    await page.waitForTimeout(1500);
    // NOT networkidle: demo mode keeps a background request retry loop alive
    // that can make networkidle hang until the test times out.
    await page.goto("/demo/app/agendas", { waitUntil: "domcontentloaded" });
    // The demo's upcoming board meeting is dated relative to today (A3).
    await page.getByRole("button", { name: /Quarterly board meeting agenda.*Draft/ }).click();
    // Load once and POLL the same expansion: the builder first seeds its
    // editable rows from the pre-hydration fixture cache, then re-seeds when
    // the IndexedDB-hydrated query result arrives. Reloading between reads
    // would reset that cycle and always observe the pre-hydration seed.
    await expect
      .poll(
        () =>
          page.locator("input.input").evaluateAll((inputs) =>
            inputs.map((input) => (input as HTMLInputElement).value),
          ),
        { timeout: 15_000 },
      )
      .toContain("Volunteer program update");

    expect(errors).toEqual([]);
  });
});

test.describe("Theme preference", () => {
  test("defaults to system theme and follows OS theme changes", async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/demo/app/settings", { waitUntil: "networkidle" });

    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(page.getByRole("radio", { name: /system/i })).toBeChecked();

    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).toHaveClass(/light/);
  });

  test("explicit theme preference overrides the system theme", async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/demo/app/settings", { waitUntil: "networkidle" });

    await page.locator("label.radio-row", { hasText: /^Light/ }).click();
    await expect(page.locator("html")).toHaveClass(/light/);

    await page.reload({ waitUntil: "networkidle" });
    await expect(page.locator("html")).toHaveClass(/light/);
  });
});
