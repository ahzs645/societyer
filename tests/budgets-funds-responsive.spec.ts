import { expect, test, type Locator, type Page } from "@playwright/test";

async function seedLedger(page: Page) {
  return page.evaluate(async () => {
    const { localDataClient: client } = await import("/src/lib/localDataClient.ts");
    const { setStoredSocietyId } = await import("/src/hooks/useSociety.ts");
    const { setStoredUserId } = await import("/src/hooks/useCurrentUser.ts");
    const { societyId } = await client.mutation("society:createWorkspace", {
      name: "Harbour Community Society", jurisdictionCode: "CA-BC", seedDocumentPackets: false,
      isCharity: false, isMemberFunded: false,
    });
    const users = await client.query("users:list", { societyId });
    setStoredSocietyId(societyId);
    setStoredUserId(users.find((user: { role: string }) => user.role === "Owner")._id);

    const connectionId = "financialConnections_synthetic_ledger";
    const expenseId = "financialAccounts_harbour_program_costs";
    const cashId = "financialAccounts_harbour_operating_cash";
    const makeRow = (table: string, id: string, row: Record<string, unknown>) => ({
      kind: "upsert" as const, table, row: { _id: id, _creationTime: Date.now(), societyId, ...row },
    });
    const store = (client as unknown as { store: { rowStore: { commitBatch(rows: ReturnType<typeof makeRow>[]): Promise<void> } } }).store;
    const account = { connectionId, currency: "CAD", balanceCents: 0, isRestricted: false };
    await store.rowStore.commitBatch([
      makeRow("financialConnections", connectionId, { provider: "societyer", status: "connected", accountLabel: "Ledger", syncMode: "internal", connectedAtISO: new Date().toISOString(), demo: false }),
      makeRow("financialAccounts", expenseId, { ...account, externalId: "societyer:6150", code: "6150", name: "Community outreach supplies", accountType: "Expense" }),
      makeRow("financialAccounts", cashId, { ...account, externalId: "societyer:1010", code: "1010", name: "Cash", accountType: "Bank" }),
    ]);
    const grantId = await client.mutation("grants:upsertGrant", {
      societyId, title: "Canada Summer Jobs outreach placement",
      funder: "Employment and Social Development Canada", status: "Active", amountAwardedCents: 500_000,
    });
    await client.mutation("accounting:upsertJournalEntry", {
      societyId, date: "2026-10-10", memo: "Community outreach for grant", source: "manual", status: "posted",
      lines: [
        { accountId: expenseId, side: "debit", amountCents: 15_000, grantId },
        { accountId: cashId, side: "credit", amountCents: 15_000 },
      ],
    });
    return grantId;
  });
}

async function expectContained(page: Page) {
  const dimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    root: document.documentElement.scrollWidth,
    surfaces: [...document.querySelectorAll<HTMLElement>(".page, .drawer__body, .drawer__footer, .grant-money")]
      .filter((element) => element.clientWidth > 0)
      .map((element) => ({
        name: element.className,
        overflow: element.scrollWidth - element.clientWidth,
      })),
  }));
  expect(dimensions.root).toBeLessThanOrEqual(dimensions.viewport + 1);
  for (const surface of dimensions.surfaces) expect(surface.overflow, surface.name).toBeLessThanOrEqual(1);
}

test("monthly budget, fund statement and grant reports stay usable", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date("2026-10-20T19:00:00Z"));
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const press = (locator: Locator) => testInfo.project.use.hasTouch ? locator.tap() : locator.click();

  await page.goto("/app/financials/budgets");
  await expect(page.getByRole("heading", { name: "Budgets", exact: true })).toBeVisible();
  const grantId = await seedLedger(page);
  await page.reload();
  await press(page.getByRole("button", { name: "New line", exact: true }));
  const drawer = page.getByRole("dialog", { name: "New budget line" });
  await drawer.getByLabel("Name", { exact: true }).fill("Community outreach supplies");
  await press(drawer.getByRole("button", { name: "Ledger account" }));
  await press(page.getByRole("option").filter({ hasText: "Community outreach supplies" }));
  await drawer.getByLabel("Annual amount", { exact: true }).fill("3600.00");
  await expect(drawer.getByLabel("Monthly budget")).toContainText("$300.00");
  await expectContained(page);
  await page.screenshot({ path: testInfo.outputPath("budget-drawer.png") });
  await press(drawer.getByRole("button", { name: "Add line" }));
  await expect(drawer).toBeHidden();
  await expect(page.getByLabel(/budget lines/)).toContainText("$3,600.00");

  await press(page.getByRole("link", { name: "Budget vs actual" }).first());
  await expect(page.getByRole("table")).toContainText("Community outreach supplies");
  await expect(page.getByRole("table")).toContainText("$150.00");
  await expectContained(page);
  await page.screenshot({ path: testInfo.outputPath("budget-vs-actual.png") });

  await page.goto("/app/financials/reports/funds");
  await expect(page.getByRole("table").first()).toContainText("Community outreach supplies");
  await expectContained(page);
  await page.screenshot({ path: testInfo.outputPath("by-fund.png") });

  await page.goto(`/app/grants/${grantId}`);
  const grant = page.getByRole("region", { name: "Grant budget and spending" });
  await expect(grant).toContainText("$150.00");
  await expectContained(page);
  await page.screenshot({ path: testInfo.outputPath("grant-budget.png") });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    press(grant.getByRole("button", { name: "Funder report" })),
  ]);
  expect(download.suggestedFilename()).toMatch(/funder report.*\.csv$/);
  expect(errors).toEqual([]);
});
