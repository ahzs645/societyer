import { chromium, expect, test, type Page } from "@playwright/test";
import { chromiumLaunchOptions } from "../playwright.chromium";

async function installWebMcpMock(page: Page) {
  await page.addInitScript(() => {
    const tools = new Map<string, any>();
    let readiness: Promise<unknown> | undefined;
    const modelContext = {
      waitForToolsUntil(value: Promise<unknown>) { readiness = value; },
      hasReadiness() { return Boolean(readiness); },
      registerTool(tool: any, options: { signal?: AbortSignal } = {}) {
        if (tools.has(tool.name)) return Promise.reject(new DOMException("Duplicate tool", "InvalidStateError"));
        tools.set(tool.name, tool);
        options.signal?.addEventListener("abort", () => tools.delete(tool.name), { once: true });
        return Promise.resolve();
      },
      getTools() {
        return Array.from(tools.values());
      },
      execute(name: string, input: unknown, signal = new AbortController().signal) {
        const tool = tools.get(name);
        if (!tool) throw new Error(`Unknown WebMCP tool: ${name}`);
        return tool.execute(input, { signal });
      },
    };
    Object.defineProperty(document, "modelContext", { configurable: true, value: modelContext });
    Object.defineProperty(window, "__societyerWebMcpTest", { configurable: true, value: modelContext });
  });
}

test("registers and executes the Societyer WebMCP contract", async ({ page }) => {
  await installWebMcpMock(page);
  await page.goto("/demo/app", { waitUntil: "networkidle" });
  await expect.poll(() => page.locator("html").getAttribute("data-webmcp-tools")).toContain("get_governance_snapshot");

  const cancelled = await page.evaluate(async () => {
    const context = (window as any).__societyerWebMcpTest;
    const controller = new AbortController();
    controller.abort();
    try {
      await context.execute("get_governance_snapshot", {}, controller.signal);
      return "executed";
    } catch (error) {
      return [context.hasReadiness(), String(error)];
    }
  });
  expect(cancelled).toEqual([true, expect.stringContaining("cancelled")]);

  const catalog = await page.evaluate(() => {
    const context = (window as any).__societyerWebMcpTest;
    return context.getTools().map((tool: any) => ({
      name: tool.name,
      annotations: tool.annotations,
      schema: tool.inputSchema,
    }));
  });
  // The demo Owner gets every shared agent tool (shared/agentTools).
  expect(catalog.map((tool: any) => tool.name)).toEqual([
    "get_governance_snapshot",
    "list_meetings",
    "get_meeting",
    "get_transcript",
    "get_meeting_notes_context",
    "add_meeting_action_items",
    "name_transcript_speakers",
    "search_documents",
    "get_document",
    "list_tasks",
    "list_deadlines",
    "list_commitments",
    "create_governance_tasks",
    "open_governance_view",
  ]);
  expect(catalog[0].annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, untrustedContentHint: true });
  expect(catalog.find((tool: any) => tool.name === "create_governance_tasks").schema.properties.tasks.maxItems).toBe(8);

  const snapshot = await page.evaluate(async () =>
    (window as any).__societyerWebMcpTest.execute("get_governance_snapshot", {
      horizonDays: 60,
      maxItems: 5,
    }),
  );
  expect(snapshot.workspace.name.untrusted).toBe("Riverside Community Society");
  expect(snapshot.attention.overdueDeadlines.length).toBeGreaterThan(0);
  expect(snapshot.collaboration.reviewViews).toContain("tasks");

  const taskCountBefore = snapshot.summaryCounts.openTasks;
  const invalidError = await page.evaluate(async () => {
    try {
      await (window as any).__societyerWebMcpTest.execute("create_governance_tasks", { tasks: [] });
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  });
  expect(invalidError).toContain("between 1 and 8");

  const created = await page.evaluate(async () =>
    (window as any).__societyerWebMcpTest.execute("create_governance_tasks", {
      tasks: [
        {
          title: "Review annual report evidence",
          description: "Confirm the filing receipt and board-minute evidence before closing the overdue obligation.",
          dueDate: "2026-09-08",
          priority: "High",
          assignee: "Secretary",
          tags: ["annual-report", "evidence"],
        },
      ],
    }),
  );
  expect(created.count).toBe(1);
  await expect(page).toHaveURL(/\/demo\/app\/tasks$/);
  await expect(page.getByText("Review annual report evidence", { exact: true })).toBeVisible();

  const updatedSnapshot = await page.evaluate(async () =>
    (window as any).__societyerWebMcpTest.execute("get_governance_snapshot", {
      horizonDays: 60,
      maxItems: 20,
    }),
  );
  expect(updatedSnapshot.summaryCounts.openTasks).toBe(taskCountBefore + 1);
  expect(updatedSnapshot.attention.openTasks.some((task: any) => task.title?.untrusted === "Review annual report evidence")).toBe(true);

  const navigation = await page.evaluate(async () =>
    (window as any).__societyerWebMcpTest.execute("open_governance_view", { view: "deadlines" }),
  );
  expect(navigation.openedView).toBe("deadlines");
  await expect(page).toHaveURL(/\/demo\/app\/deadlines$/);
});


test("legacy draft links open the shared inbox without the AI Agents module", async ({ page }) => {
  await page.goto("/demo/app/ai-agents?section=chat&draft=old-draft");
  await expect(page).toHaveURL(/\/demo\/app\/agent-tools\?draft=old-draft$/);
  await expect(page.getByRole("heading", { name: "Approval inbox" })).toBeVisible();
  await expect(page.getByText("This draft is unavailable in the selected workspace.", { exact: false })).toBeVisible();
});


test("executes a native Chrome WebMCP tool and passes cancellation to Chrome", async ({ baseURL }) => {
  const browser = await chromium.launch({
    ...chromiumLaunchOptions(),
    channel: "chrome",
    args: ["--enable-blink-features=WebMCP,WebMCPTesting"],
  });
  try {
    const page = await browser.newPage();
    await page.goto(new URL("/demo/app", baseURL).href);
    const nativeAvailable = await page.evaluate(() => typeof (document.modelContext as any)?.executeTool === "function");
    test.skip(!nativeAvailable, `Chrome ${browser.version()} does not expose the experimental execution API`);
    await expect(page.locator("html")).toHaveAttribute("data-webmcp-tools", /get_governance_snapshot/);
    const result = await page.evaluate(async () => {
      const context = (document as any).modelContext;
      const tools = await context.getTools();
      const tool = tools.find((item: { name: string }) => item.name === "get_governance_snapshot");
      const raw = await context.executeTool(tool, {});
      const snapshot = typeof raw === "string" ? JSON.parse(raw) : raw;
      const abort = new AbortController();
      abort.abort();
      const cancelled = await context.executeTool(tool, {}, { signal: abort.signal }).then(() => false, () => true);
      return { workspace: snapshot.workspace.name.untrusted, cancelled };
    });
    expect(result).toEqual({ workspace: "Riverside Community Society", cancelled: true });
  } finally {
    await browser.close();
  }
});
