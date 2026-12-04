import { expect, test, type Page } from "@playwright/test";

const origin = "http://127.0.0.1:4237";
const invoiceName = "Synthetic screen customer";

async function fit(page: Page) {
  await expect.poll(() => page.evaluate(() =>
    Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth,
  )).toBeLessThanOrEqual(2);
}

async function fixture(page: Page) {
  // Simulate only the hosted availability guards. The shared queries and all
  // portable writes still run through the normal local runtime, using the
  // same handlers as hosted. Network requests are confined to loopback.
  await page.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.route(/\/automation\/(InvoicePayLink|OnlinePaymentsPage|PaymentBatchesPage)\.tsx(?:\?|$)/, async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    await route.fulfill({
      response,
      body: source.replace(/(\b(?:local|hosted) = )(!?)isLocalDataRuntime\(\)/g, (_, left, negated) => left + (negated ? "true" : "false")),
    });
  });
  await page.route("**/fixture-checkout", (route) => route.fulfill({ contentType: "text/html", body: "<h1>Fixture checkout</h1>" }));
  await page.goto("/app/bills");
  await expect(page.getByRole("heading", { name: "Bills", exact: true })).toBeVisible();
  return page.evaluate(async () => {
    const { localDataClient } = await import("/src/lib/localDataClient.ts");
    const { setStoredSocietyId } = await import("/src/hooks/useSociety.ts");
    const { setStoredUserId } = await import("/src/hooks/useCurrentUser.ts");
    const client = localDataClient as any;
    const { societyId } = await client.mutation("society:createWorkspace", { name: "Synthetic screen workspace", jurisdictionCode: "CA-BC", seedDocumentPackets: false, isCharity: false, isMemberFunded: false });
    const users = await client.query("users:list", { societyId });
    setStoredSocietyId(societyId);
    setStoredUserId(users.find((user: any) => user.role === "Owner")._id);
    const now = "2026-01-01T12:00:00.000Z";
    for (const [id, name, type] of [["fixture-prepaid", "Fixture prepaid", "Asset"], ["fixture-fixed", "Fixture fixed assets", "Asset"], ["fixture-expense", "Fixture expense", "Expense"]]) {
      client.store.upsertRow("financialAccounts", { _id: id, societyId, connectionId: "fixture", externalId: id, name, accountType: type, currency: "CAD", balanceCents: 0, isRestricted: false });
    }
    client.store.upsertRow("assets", { _id: "fixture-asset", societyId, assetTag: "SYN-1", name: "Fixture equipment", category: "Equipment", condition: "Good", status: "Active", capitalized: true, currency: "CAD", purchaseValueCents: 10_000, purchaseDate: "2026-01-01", usefulLifeMonths: 3, sourceDocumentIds: [], disposalDocumentIds: [], createdAtISO: now, updatedAtISO: now });
    client.store.upsertRow("stripeConnections", { _id: "fixture-stripe", societyId, label: "Fixture Stripe", status: "connected", mode: "live", secretKeyVaultItemId: "placeholder", webhookSecretVaultItemId: "placeholder-webhook", connectedAtISO: now, updatedAtISO: now });
    const bankingMasked = { institution: "999", transitMasked: "•••34", accountMasked: "••••7890" };
    for (const id of ["fixture-payee-vault", "fixture-return-vault"]) {
      client.store.upsertRow("secretVaultItems", { _id: id, societyId, status: "Active", secretEncrypted: `v1.synthetic.${id}` });
    }
    // A bill is paid only to a payee linked to its vendor.
    client.store.upsertRow("accountingCounterparties", { _id: "fixture-vendor", societyId, name: "Fixture supplier", kind: "vendor", provider: "societyer", createdAtISO: now, updatedAtISO: now });
    client.store.upsertRow("paymentPayees", { _id: "fixture-payee", societyId, name: "Fixture supplier", kind: "vendor", counterpartyId: "fixture-vendor", status: "active", bankingVaultItemId: "fixture-payee-vault", bankingMasked, createdAtISO: now, updatedAtISO: now });
    client.store.upsertRow("paymentBatchSettings", { _id: "fixture-batch-settings", societyId, returnBankingVaultItemId: "fixture-return-vault", returnBankingMasked: bankingMasked, nextFileCreationNumber: 1, updatedAtISO: now });
    const reviewerId = "fixture-reviewer";
    client.store.upsertRow("users", { _id: reviewerId, societyId, displayName: "Fixture reviewer", email: "fixture-reviewer@example.test", role: "Admin", status: "Active", createdAtISO: now });
    await client.store.rowStore.flushLegacyWrites();
    const bill = await client.mutation("bills:upsert", {
      societyId, vendorId: "fixture-vendor", billNumber: "SYN-BILL-1", billDate: "2026-01-01", currency: "CAD",
      lines: [{ key: "line", accountId: "fixture-expense", amountCents: 2500 }],
    });
    client.store.upsertRow("bills", { ...client.store.getRow("bills", bill.id), status: "approved" });
    await client.store.rowStore.flushLegacyWrites();
    const invoiceId = await client.mutation("invoices:upsert", {
      societyId, partyKind: "custom", billToName: "Synthetic screen customer", billToEmail: "fixture@example.test", issueDate: "2026-01-01", terms: "net_30", currency: "CAD",
      lines: [{ item: "Fixture service", quantity: 1, unitPriceCents: 4_900 }],
    });
    await client.mutation("invoices:issue", { societyId, ids: [invoiceId] });
    return { societyId, invoiceId, reviewerId };
  });
}

test("reimbursement claims import and restore history, itemize expenses, and schedule drafts", async ({ page }) => {
  const { societyId } = await fixture(page);
  await page.evaluate(async (workspaceId) => {
    const { localDataClient } = await import("/src/lib/localDataClient.ts");
    const client = localDataClient as any;
    const accountId = "fixture-personal-card";
    client.store.upsertRow("financialAccounts", { _id: accountId, societyId: workspaceId, connectionId: "fixture", externalId: accountId, name: "Fixture personal card", accountType: "Bank", currency: "CAD", balanceCents: -4_998, isRestricted: false, sourceSystem: "wave" });
    for (const [key, date, description] of [["older", "2025-01-31", "January subscription"], ["recent", "2025-04-30", "April subscription"]]) {
      client.store.upsertRow("financialTransactions", { _id: `fixture-${key}`, societyId: workspaceId, connectionId: "fixture", accountId, externalId: key, date, description, amountCents: -2_499, category: "Software" });
    }
    await client.store.rowStore.flushLegacyWrites();
  }, societyId);

  await page.goto("/app/treasurer");
  await page.getByRole("button", { name: "Historical activity", exact: true }).click();
  await page.getByRole("button", { name: "Import historical activity", exact: true }).click();
  await page.getByText("Choose an account", { exact: true }).click();
  await page.getByRole("option", { name: "Fixture personal card (2)" }).click();
  await page.getByLabel("Who paid").fill("Fixture claimant");
  await page.getByText("Pick a date", { exact: true }).click();
  await page.locator(".calendar__typed-input").fill("2025-04-01");
  await page.locator(".calendar__typed-input").press("Enter");
  await page.getByRole("button", { name: "Import transactions", exact: true }).click();
  await expect(page.getByText("April subscription", { exact: true })).toBeVisible();
  await expect(page.getByText("January subscription", { exact: true })).toHaveCount(0);
  await page.getByText("Dismissed", { exact: true }).click();
  await expect(page.getByText("January subscription", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Restore", exact: true }).click();
  await page.getByText("Needs review", { exact: true }).click();
  await expect(page.getByText("January subscription", { exact: true })).toBeVisible();
  await page.getByRole("listitem").filter({ hasText: "April subscription" }).getByRole("button", { name: "Start claim", exact: true }).click();

  const editor = page.getByRole("dialog", { name: "New expense report" });
  await expect(editor.getByLabel("Claim title")).toHaveValue("April subscription");
  await editor.getByRole("button", { name: "Add line item", exact: true }).click();
  const item = editor.getByRole("group", { name: "Item 2", exact: true });
  await item.getByLabel("Description").fill("Fixture materials");
  await item.getByLabel("Amount").fill("5.01");
  await expect(editor.getByText(/Expense total.*30\.00/)).toBeVisible();
  await fit(page);
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Expense report saved", { exact: true })).toBeVisible();

  await page.getByRole("link", { name: "Recurring reimbursement", exact: true }).click();
  await expect(page.getByLabel("Schedule type")).toHaveValue("reimbursement");
  await page.getByLabel("Schedule name").fill("Monthly fixture reimbursement");
  await page.getByLabel("Who paid").fill("Fixture claimant");
  await page.getByLabel("Amount per charge").fill("24.99");
  await page.getByLabel("First date").fill("2025-01-31");
  await page.getByRole("combobox", { name: "End", exact: true }).selectOption("on_date");
  await page.getByLabel("Last date").fill("2025-02-28");
  await page.getByRole("button", { name: "Save schedule", exact: true }).click();
  await page.getByRole("button", { name: "Run due entries", exact: true }).click();
  await expect(page.getByText("2 entries made.")).toBeVisible();
  await fit(page);
});

test("finance entry points and forms work at each viewport", async ({ page, context, isMobile }) => {
  const ids = await fixture(page);
  const activate = (locator: ReturnType<Page["getByRole"]>) => isMobile ? locator.tap() : locator.click();
  await activate(page.locator("#main-content").getByRole("link", { name: "Payment batches", exact: true }));
  await expect(page.getByRole("heading", { name: "Payment batches", exact: true })).toBeVisible();
  await page.getByLabel("Originator ID").fill("9990001234");
  await page.getByLabel("Destination data centre").fill("86900");
  await page.getByLabel("Originator short name").fill("FIXTURE");
  await page.getByLabel("Originator full name").fill("Synthetic Screen Fixture");
  await activate(page.getByRole("button", { name: "Save bank file settings" }));
  await expect(page.getByText("Bank file settings saved.")).toBeVisible();
  await activate(page.getByRole("button", { name: "New batch" }));
  await expect(page.getByRole("combobox", { name: "Batch format" })).toHaveValue("cpa005");
  await activate(page.getByRole("checkbox", { name: /SYN-BILL-1/ }));
  await page.getByRole("combobox", { name: /Payee for .*SYN-BILL-1/ }).selectOption({ label: "Fixture supplier" });
  await fit(page);
  await activate(page.getByRole("button", { name: "Save draft batch" }));
  await expect(page.getByRole("heading", { name: "PB-0001" })).toBeVisible();
  await activate(page.getByRole("button", { name: "Submit for approval" }));
  await expect(page.getByText(/can't approve your own/)).toBeVisible();
  await page.evaluate(async (reviewerId) => {
    const { setStoredUserId } = await import("/src/hooks/useCurrentUser.ts");
    setStoredUserId(reviewerId);
  }, ids.reviewerId);
  await activate(page.getByRole("button", { name: "Approve batch" }));
  await expect(page.getByRole("button", { name: /Download CPA-005/ })).toBeEnabled();
  await fit(page);

  await page.goto("/app/financials/journal-entries");
  await activate(page.getByRole("button", { name: "Recurring schedules", exact: true }));
  await expect(page.getByRole("heading", { name: "Recurring schedules", exact: true })).toBeVisible();
  await activate(page.getByRole("button", { name: "New schedule", exact: true }));
  await page.getByLabel("Schedule name").fill("Screen prepaid insurance");
  await page.getByLabel("Schedule type").selectOption("prepaid");
  await page.getByLabel("When due").selectOption("post");
  await page.getByLabel("First date").fill("2025-01-31");
  await page.getByLabel("Number of periods").fill("3");
  await page.getByLabel("Total amount (CAD)", { exact: true }).fill("1.00");
  await page.getByRole("combobox", { name: "Prepaid asset account (credit)", exact: true }).selectOption({ label: "Fixture prepaid" });
  await page.getByRole("combobox", { name: "Expense account (debit)", exact: true }).selectOption({ label: "Fixture expense" });
  await expect(page.getByText(/0\.33 per period.*0\.34 final period/)).toBeVisible();
  await fit(page);
  await activate(page.getByRole("button", { name: "Save schedule", exact: true }));
  await expect(page.getByRole("heading", { name: "Screen prepaid insurance" })).toBeVisible();
  await activate(page.getByRole("button", { name: "Run due entries" }));
  await expect(page.getByText("3 entries made.")).toBeVisible();

  await page.goto("/app/assets/fixture-asset");
  await expect(page.getByRole("heading", { name: "Fixture equipment", exact: true })).toBeVisible();
  await activate(page.getByRole("button", { name: "Depreciation", exact: true }));
  await activate(page.getByRole("button", { name: "Set up depreciation" }));
  await page.getByRole("combobox", { name: "Fixed asset account", exact: true }).selectOption({ label: "Fixture fixed assets" });
  await expect(page.getByText(/First posting 2026-01-31/)).toBeVisible();
  await fit(page);
  await activate(page.getByRole("button", { name: "Save depreciation schedule" }));
  await page.getByLabel("Post through", { exact: true }).fill("2026-02-28");
  await activate(page.getByRole("button", { name: "Post depreciation", exact: true }));
  await expect(page.getByText("2 periods posted.")).toBeVisible();

  await page.goto("/app/invoices");
  await activate(page.locator("#main-content").getByRole("link", { name: "Online payments", exact: true }));
  await expect(page.getByRole("heading", { name: "Stripe connection" })).toBeVisible();
  await expect(page.getByLabel("Stripe secret key", { exact: true })).toHaveAttribute("type", "password");
  await expect(page.getByLabel("Webhook signing secret", { exact: true })).toHaveValue("");
  await page.getByRole("combobox", { name: "Processing fee expense account" }).selectOption({ label: "Fixture expense" });
  await activate(page.getByRole("button", { name: "Save ledger accounts" }));
  await expect(page.getByText("Stripe ledger accounts saved.")).toBeVisible();
  await fit(page);

  await page.goto(`/app/invoices?invoice=${ids.invoiceId}`);
  await expect(page.getByText(invoiceName, { exact: true }).first()).toBeVisible();
  await activate(page.getByRole("button", { name: "Create payment link", exact: true }));
  const url = await page.getByLabel("Public payment link", { exact: true }).inputValue();
  expect(url).toMatch(/\/pay\/[a-f0-9]{48}$/);
  const publicTab = await context.newPage();
  await publicTab.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await publicTab.route("**/fixture-checkout", (route) => route.fulfill({ contentType: "text/html", body: "<h1>Fixture checkout</h1>" }));
  await publicTab.goto(url);
  await expect(publicTab.getByRole("heading", { name: /^Invoice / })).toBeVisible();
  await expect(publicTab.getByText(invoiceName, { exact: true })).toBeVisible();
  await fit(publicTab);
  await publicTab.evaluate(async () => {
    const { localDataClient } = await import("/src/lib/localDataClient.ts");
    const client = localDataClient as any;
    const original = client.action.bind(client);
    client.action = (ref: any, args: any) => ref?.[Symbol.for("functionName")] === "onlinePayments:startCheckout"
      ? Promise.resolve({ url: "/fixture-checkout" })
      : original(ref, args);
  });
  const pay = publicTab.getByRole("button", { name: "Pay by card", exact: true });
  if (isMobile) await pay.tap();
  else await pay.click();
  await expect(publicTab.getByRole("heading", { name: "Fixture checkout" })).toBeVisible();
  await publicTab.goto(`${url}?paid=1`);
  await expect(publicTab.getByText(/Waiting for payment confirmation/)).toBeVisible();
  await expect(publicTab.getByRole("button", { name: "Pay by card" })).toHaveCount(0);
  await publicTab.close();
});
