import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import JSZip from "jszip";

async function seedBooks(page: Page) {
  await page.evaluate(async () => {
    const { localDataClient: client } = await import("/src/lib/localDataClient.ts");
    const { setStoredSocietyId } = await import("/src/hooks/useSociety.ts");
    const { setStoredUserId } = await import("/src/hooks/useCurrentUser.ts");
    const { societyId } = await client.mutation("society:createWorkspace", {
      name: "Harbour Society", jurisdictionCode: "CA-BC", seedDocumentPackets: false,
      isCharity: false, isMemberFunded: false,
    });
    const users = await client.query("users:list", { societyId });
    setStoredSocietyId(societyId);
    setStoredUserId(users.find((user: { role: string }) => user.role === "Owner")._id);
    const connectionId = "financialConnections_close_ledger";
    const cashId = "financialAccounts_close_cash";
    const incomeId = "financialAccounts_close_income";
    const makeRow = (table: string, id: string, row: Record<string, unknown>) => ({
      kind: "upsert" as const, table, row: { _id: id, _creationTime: Date.now(), societyId, ...row },
    });
    const store = (client as unknown as { store: { rowStore: { commitBatch(rows: ReturnType<typeof makeRow>[]): Promise<void> } } }).store;
    const account = { connectionId, currency: "CAD", balanceCents: 0, isRestricted: false, isActive: true };
    await store.rowStore.commitBatch([
      makeRow("financialConnections", connectionId, { provider: "societyer", status: "connected", accountLabel: "Ledger", syncMode: "internal", connectedAtISO: new Date().toISOString(), demo: false }),
      makeRow("financialAccounts", cashId, { ...account, externalId: "societyer:1001", code: "1001", name: "Cash for community outreach", accountType: "Bank" }),
      makeRow("financialAccounts", incomeId, { ...account, externalId: "societyer:4100", code: "4100", name: "Advertising sales", accountType: "Income" }),
      makeRow("financialAccounts", "financialAccounts_close_equity", { ...account, externalId: "societyer:3000", code: "3000", name: "Unrestricted net assets", accountType: "Equity" }),
    ]);
    await client.mutation("accounting:upsertJournalEntry", {
      societyId, date: "2025-01-30", memo: "Publication advertising sale", source: "manual", status: "posted",
      lines: [{ accountId: cashId, side: "debit", amountCents: 15_000 }, { accountId: incomeId, side: "credit", amountCents: 15_000 }],
    });
  });
}

async function contained(page: Page) {
  const overflow = await page.evaluate(() => ({
    root: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    panels: [...document.querySelectorAll<HTMLElement>(".year-end-close, .drawer__body, .drawer__footer")]
      .filter((element) => element.clientWidth > 0)
      .map((element) => element.scrollWidth - element.clientWidth),
  }));
  expect(overflow.root).toBeLessThanOrEqual(1);
  for (const width of overflow.panels) expect(width).toBeLessThanOrEqual(1);
}

test("year-end close, adjusting entries and hand-off work on the selected viewport", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date("2026-10-20T19:00:00Z"));
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const press = (target: Locator) => testInfo.project.use.hasTouch ? target.tap() : target.click();

  await page.goto("/app/financials/year-end-close?year=2025");
  await expect(page.getByRole("heading", { name: "Year-end close", exact: true })).toBeVisible();
  await seedBooks(page);
  await page.reload();
  const entry = page.getByRole("region", { name: "Closing entry" });
  await expect(entry).toContainText("$150.00");
  await contained(page);
  await page.screenshot({ path: testInfo.outputPath("closing-preview.png") });

  await press(page.getByRole("button", { name: /^Adjustments/ }));
  await press(page.getByRole("button", { name: "Propose adjustment", exact: true }));
  const drawer = page.getByRole("dialog", { name: "Propose an adjustment" });
  await drawer.getByLabel("Description", { exact: true }).fill("Review advertising revenue allocation");
  await drawer.getByLabel("Why it's needed", { exact: true }).fill("Verified against the final invoice register");
  await press(drawer.getByRole("button", { name: "Account, line 1" }));
  await press(page.getByRole("option").filter({ hasText: "Cash for community outreach" }));
  await press(drawer.getByRole("button", { name: "Account, line 2" }));
  await press(page.getByRole("option").filter({ hasText: "Advertising sales" }));
  await drawer.getByLabel("Amount, line 1", { exact: true }).fill("20.00");
  await drawer.getByLabel("Amount, line 2", { exact: true }).fill("20.00");
  await contained(page);
  await page.screenshot({ path: testInfo.outputPath("propose-adjustment.png") });
  await press(drawer.getByRole("button", { name: "Propose", exact: true }));
  await expect(drawer).toBeHidden();
  await expect(page.getByText("Review advertising revenue allocation", { exact: true })).toBeVisible();
  await expect(page.getByText("Someone else has to approve your own adjustment.")).toBeVisible();

  await press(page.getByRole("button", { name: "Book changes", exact: true }));
  const history = page.getByRole("region", { name: "Recent book changes" });
  await expect(history).toContainText("Publication advertising sale");
  await expect(history).toContainText("Review advertising revenue allocation");
  await contained(page);

  await press(page.getByRole("button", { name: "Tax worksheets", exact: true }));
  await expect(page.getByRole("heading", { name: "Schedule 125: income statement" })).toBeVisible();
  await contained(page);
  await page.screenshot({ path: testInfo.outputPath("gifi-worksheets.png") });

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    press(page.getByRole("button", { name: "Hand-off pack" })),
  ]);
  const zip = await JSZip.loadAsync(await readFile((await download.path())!));
  expect(Object.keys(zip.files)).toContain("trial-balance.csv");
  expect(errors).toEqual([]);
});
