import { expect, test, type Page } from "@playwright/test";

// The server under test: the config's own server, or FINANCE_AUTOMATION_URL to point at a running one.
const origin = new URL(process.env.FINANCE_AUTOMATION_URL ?? "http://127.0.0.1:4237").origin;
const invoiceName = "Synthetic screen customer";

/** A workflow form's date: open the shared date picker under its label and type the date. */
async function pickDate(page: Page, label: string, iso: string) {
  await page.locator("label", { hasText: label }).locator(".select-trigger").first().click();
  await page.locator(".calendar__typed-input").fill(iso);
  await page.locator(".calendar__typed-input").press("Enter");
}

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
  // The batch editor asks the runtime directly (default format, the bank-file notice).
  await page.route(/\/automation\/PaymentBatchForms\.tsx(?:\?|$)/, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace(/isLocalDataRuntime\(\)/g, "false") });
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

test("setup self-approval requires a reason and leaves the claim unpaid", async ({ page }) => {
  const { societyId } = await fixture(page);
  const id = await page.evaluate(async (workspaceId) => {
    const { localDataClient } = await import("/src/lib/localDataClient.ts");
    const client = localDataClient as any;
    const users = await client.query("users:list", { societyId: workspaceId });
    const owner = users.find((user: any) => user.role === "Owner");
    const now = new Date().toISOString();
    client.store.upsertRow("expenseReports", {
      _id: "fixture-setup-claim", societyId: workspaceId, claimantUserId: owner._id, claimantName: owner.displayName,
      title: "Fixture reimbursement", category: "Office", amountCents: 457244, currency: "CAD",
      incurredAtISO: "2026-11-30", submittedAtISO: now, status: "Submitted", approvals: [], createdAtISO: now, updatedAtISO: now,
    });
    await client.store.rowStore.flushLegacyWrites();
    return "fixture-setup-claim";
  }, societyId);
  await page.goto(`/app/approvals?claim=${id}`);
  await page.getByRole("link", { name: "Approval rules", exact: true }).click();
  const setting = page.getByText("Allow owners and admins to approve their own claims during setup", { exact: true });
  await setting.click();
  await page.getByRole("button", { name: "Allow for 24 hours" }).click();
  await expect(page.getByText(/Active until .*Each claim/)).toBeVisible();
  await page.goto(`/app/approvals?claim=${id}`);
  const approve = page.getByRole("button", { name: "Approve during setup", exact: true });
  await approve.click();
  const modal = page.getByRole("dialog").filter({ hasText: "Record a setup self-approval?" }).last();
  await modal.getByRole("textbox").fill("Confirmed against migration records");
  await modal.getByRole("button", { name: "Approve during setup" }).click();
  await expect(page.getByRole("button", { name: "Mark paid", exact: true })).toBeVisible();
  await expect(page.getByText(/Setup self-approval .*Confirmed against migration records/)).toBeVisible();
  await fit(page);
  await page.goto("/app/approvals?tab=rules");
  await setting.click();
  await expect(page.getByText(/Lasts 24 hours. Each claim/)).toBeVisible();
});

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

  await page.goto("/app/approvals?tab=people");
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
  await pickDate(page, "First date", "2025-01-31");
  await page.getByRole("combobox", { name: "End", exact: true }).selectOption("on_date");
  await pickDate(page, "Last date", "2025-02-28");
  await page.getByRole("button", { name: "Save schedule", exact: true }).click();
  // A saved schedule is listed; its record panel runs what is due.
  await page.locator("#main-content").getByText("Monthly fixture reimbursement", { exact: true }).first().click();
  await page.getByRole("button", { name: "Run due entries", exact: true }).click();
  await expect(page.getByText("2 entries made", { exact: true })).toBeVisible();
  await fit(page);
});

test("finance entry points and forms work at each viewport", async ({ page, context, isMobile }) => {
  const ids = await fixture(page);
  const activate = (locator: ReturnType<Page["getByRole"]>) => isMobile ? locator.tap() : locator.click();
  // Payment batches left the Bills header on purpose; it is reached from the finance menu, or directly.
  await page.goto("/app/financials/payment-batches");
  await expect(page.getByRole("heading", { name: "Payment batches", exact: true })).toBeVisible();
  // Bank file settings are under More, in a side drawer.
  await activate(page.locator(".page__actions").getByRole("button", { name: /More/ }).first());
  await activate(page.getByRole("menuitem", { name: "Bank file settings" }));
  await page.getByLabel("Originator ID").fill("9990001234");
  await page.getByLabel("Destination data centre").fill("86900");
  await page.getByLabel("Originator short name").fill("FIXTURE");
  await page.getByLabel("Originator full name").fill("Synthetic Screen Fixture");
  await activate(page.getByRole("button", { name: "Save bank file settings" }));
  await expect(page.getByText("Bank file settings saved.")).toBeVisible();
  await activate(page.getByRole("button", { name: "Close drawer" }).first());
  await activate(page.getByRole("button", { name: "New batch" }).first());
  await expect(page.getByRole("combobox", { name: "How it's paid" })).toHaveValue("cpa005");
  await activate(page.getByRole("checkbox", { name: /SYN-BILL-1/ }));
  await page.getByRole("combobox", { name: /Payee for .*SYN-BILL-1/ }).selectOption({ label: "Fixture supplier" });
  await fit(page);
  await activate(page.getByRole("button", { name: "Save draft batch" }));
  // The new batch opens in its panel (a sheet on phones); open it from the list when it has not.
  await page.waitForTimeout(800);
  if (!(await page.locator(".record-panel").getByText("PB-0001", { exact: true }).first().isVisible())) await activate(page.locator("#main-content").getByText("PB-0001", { exact: true }).first());
  await expect(page.locator(".record-panel").getByText("PB-0001", { exact: true }).first()).toBeVisible();
  await activate(page.getByRole("button", { name: "Submit for approval" }));
  await expect(page.getByText(/can't approve your own/)).toBeVisible();
  await page.evaluate(async (reviewerId) => {
    const { setStoredUserId } = await import("/src/hooks/useCurrentUser.ts");
    setStoredUserId(reviewerId);
  }, ids.reviewerId);
  await activate(page.locator(".record-panel").getByRole("button", { name: "Approve", exact: true }));
  await expect(page.getByRole("button", { name: "Download bank file" })).toBeEnabled();
  await fit(page);

  await page.goto("/app/financials/journal-entries");
  await activate(page.getByRole("button", { name: "Recurring schedules", exact: true }));
  await expect(page.getByRole("heading", { name: "Recurring schedules", exact: true })).toBeVisible();
  await activate(page.getByRole("button", { name: "New schedule", exact: true }).first());
  await page.getByLabel("Schedule name").fill("Screen prepaid insurance");
  await page.getByLabel("Schedule type").selectOption("prepaid");
  await page.getByLabel("When due").selectOption("post");
  await pickDate(page, "First date", "2025-01-31");
  await page.getByLabel("Number of periods").fill("3");
  await page.getByLabel("Total amount (CAD)", { exact: true }).fill("1.00");
  await page.getByRole("combobox", { name: "Prepaid asset account (credit)", exact: true }).selectOption({ label: "Fixture prepaid" });
  await page.getByRole("combobox", { name: "Expense account (debit)", exact: true }).selectOption({ label: "Fixture expense" });
  await expect(page.getByText(/0\.33 per period.*0\.34 final period/)).toBeVisible();
  await fit(page);
  await activate(page.getByRole("button", { name: "Save schedule", exact: true }));
  await activate(page.locator("#main-content").getByText("Screen prepaid insurance", { exact: true }).first());
  await expect(page.locator(".record-panel").getByText("Screen prepaid insurance", { exact: true })).toBeVisible();
  await activate(page.getByRole("button", { name: "Run due entries" }));
  await expect(page.getByText("3 entries made", { exact: true })).toBeVisible();

  await page.goto("/app/assets/fixture-asset");
  await expect(page.getByRole("heading", { name: "Fixture equipment", exact: true })).toBeVisible();
  await activate(page.getByRole("button", { name: "Depreciation", exact: true }));
  await activate(page.getByRole("button", { name: "Set up depreciation" }));
  await page.getByRole("combobox", { name: "Fixed asset account", exact: true }).selectOption({ label: "Fixture fixed assets" });
  await expect(page.getByText(/First posting 2026-01-31/)).toBeVisible();
  await fit(page);
  await activate(page.getByRole("button", { name: "Save depreciation schedule" }));
  await pickDate(page, "Post through", "2026-02-28");
  await activate(page.getByRole("button", { name: "Post depreciation", exact: true }));
  await expect(page.getByText("2 periods posted.")).toBeVisible();

  await page.goto("/app/invoices");
  await page.goto("/app/financials/online-payments");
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
  await expect(publicTab.getByRole("heading", { level: 1, name: /^Invoice / })).toBeVisible();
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
  const pay = publicTab.getByRole("button", { name: /^Pay .* by card$/ });
  if (isMobile) await pay.tap();
  else await pay.click();
  await expect(publicTab.getByRole("heading", { name: "Fixture checkout" })).toBeVisible();
  await publicTab.goto(`${url}?paid=1`);
  await expect(publicTab.getByText(/Waiting for payment confirmation/)).toBeVisible();
  await expect(publicTab.getByRole("button", { name: "Pay by card" })).toHaveCount(0);
  await publicTab.close();
});
