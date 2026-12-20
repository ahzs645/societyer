import { expect, test, type Page } from "@playwright/test";
import { recordRows, runRowAction } from "./helpers/rowActions";

test.setTimeout(90_000);

async function visit(page: Page, route: string) {
  await page.goto(`/demo/app/${route}`, { waitUntil: "networkidle" });
}

function input(page: Page, label: string) {
  return page.locator(".field").filter({ has: page.locator(".field__label").filter({ hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) }) }).first().locator("input,textarea").first();
}

async function fits(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  const dialog = page.getByRole("dialog");
  if (await dialog.count()) {
    await expect.poll(() => dialog.last().evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left >= -1 && rect.right <= window.innerWidth + 1 && element.scrollWidth <= rect.width + 1;
    })).toBe(true);
  }
}

for (const width of [320, 390, 768, 1440]) {
  test(`finance actions, insurance form and report alternatives remain usable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    // Quick entry and the funding registers moved from the Treasurer's report to Financials.
    await visit(page, "financials");
    await page.getByRole("button", { name: /Create/ }).click();
    await page.getByRole("menuitem", { name: /Quick entry/ }).click();
    await expect(page.getByRole("dialog")).toContainText("posts a balanced entry");
    await fits(page);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await visit(page, "financials/board-report");
    const funding = page.locator("#board-funding .board-section__toggle");
    if ((await funding.getAttribute("aria-expanded")) !== "true") await funding.click();
    await page.locator("#board-funding").getByRole("button", { name: "Funding source", exact: true }).click();
    await fits(page);
    await page.keyboard.press("Escape");

    await visit(page, "insurance");
    await page.getByRole("button", { name: "New policy", exact: true }).click();
    await expect(input(page, "Policy number")).toBeVisible();
    await input(page, "Insurer").fill("Operations audit insurer with a deliberately long descriptive name");
    await fits(page);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Discard", exact: true }).click();

    await visit(page, "financials/year-end");
    await page.getByRole("button", { name: "Restricted funds", exact: true }).click();
    await expect(page.getByRole("button", { name: "Export Word", exact: true })).toBeVisible();
    await fits(page);
    await page.getByRole("button", { name: "Organization revenue & expenses", exact: true }).click();
    await fits(page);
    await visit(page, "financials/fy/2025-2026");
    await page.getByRole("button", { name: /^Docs/ }).click();
    await expect(page.getByText("FY2025 financial statements", { exact: true }).first()).toBeVisible();
    await fits(page);
    expect(errors).toEqual([]);
  });
}

test("invalid dividend input stays editable, reports the problem, and a corrected declaration persists", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await visit(page, "dividends");
  await page.getByRole("button", { name: "New declaration", exact: true }).click();
  // A new declaration is a draft until the directors' solvency confirmation is
  // recorded, so the primary action reads "Save draft".
  const save = page.getByRole("button", { name: "Save draft", exact: true });
  await save.click();
  await expect(page.getByText("Choose the share class the dividend is declared on.")).toBeVisible();
  await expect(page.getByRole("dialog")).toBeVisible();
  await input(page, "Share class").fill("Operations audit common");
  await save.click();
  await expect(page.getByText("Enter the per-share amount as a decimal number, such as 0.25.")).toBeVisible();
  // The per-share amount is entered in currency units, exactly as declared.
  await input(page, "Per-share amount").fill("0.25");
  await input(page, "Shares outstanding (only when the ledger has no holdings)").fill("40");
  await input(page, "Currency").fill("Canadian dollars");
  await save.click();
  await expect(page.getByText("Enter a three-letter currency code, such as CAD or USD.")).toBeVisible();
  await input(page, "Currency").fill("cad");
  await save.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Phones show the declaration as a card, wider screens as a table row.
  await expect(page.locator("tr, .record-phone-card", { hasText: "Operations audit common" })).toContainText("$10.00");
  await page.reload();
  await expect(page.locator("tr, .record-phone-card", { hasText: "Operations audit common" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("stock intake updates the asset and the camera fallback resolves an existing tag", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await visit(page, "assets");
  await page.locator(".asset-mobile-card").filter({ hasText: /flat/ }).first().getByRole("button", { name: /^Actions for / }).click();
  await page.getByRole("menuitem", { name: "Add stock", exact: true }).click();
  await input(page, "Amount being added").fill("2");
  await expect(input(page, "Resulting total")).toHaveValue("3");
  await page.getByRole("button", { name: "Update stock", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("3 flats", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Scan", exact: true }).click();
  await fits(page);
  const manualCode = page.getByRole("textbox", { name: "Asset tag or code", exact: true });
  await expect(manualCode).toHaveAttribute("aria-describedby", /.+/);
  await manualCode.fill("AST-0001");
  await manualCode.press("Enter");
  await expect(page).toHaveURL(/assets\/static_asset_projector/);
  await expect(page.getByRole("heading", { name: "Epson community projector", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^Maintenance/ }).click();
  await fits(page);
  await visit(page, "assets");
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Start verification", exact: true }).click();
  await input(page, "Run title").fill("Operations audit verification");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page).toHaveURL(/assets\/verification\//);
  await expect(page.locator("tr", { hasText: "pending" })).toHaveCount(3);
  for (let index = 0; index < 3; index++) {
    await runRowAction(page.locator("tr", { hasText: "pending" }).first(), "Verified");
    await expect(page.locator("tr", { hasText: "pending" })).toHaveCount(2 - index);
  }
  await page.getByRole("button", { name: "Complete run", exact: true }).click();
  await expect(page).toHaveURL(/\/assets$/);
  await visit(page, "assets/verification/missing-run");
  await expect(page.getByRole("heading", { name: "Physical inventory run not found" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Complete run", exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("insurance policy save opens the corresponding detail without losing entered coverage", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await visit(page, "insurance");
  await page.getByRole("button", { name: "New policy", exact: true }).click();
  await input(page, "Insurer").fill("Operations Audit Mutual");
  await input(page, "Policy number").fill("OPS-AUDIT-001");
  await page.getByRole("button", { name: "Costs", exact: true }).click();
  await input(page, "Coverage").fill("100000");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByText("Operations Audit Mutual", { exact: true }).first().click();
  await page.locator(".record-side-panel").getByRole("button", { name: /^Open/ }).click();
  await expect(page).toHaveURL(/insurance\//);
  await expect(page.getByText("OPS-AUDIT-001", { exact: false }).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText("$100,000", { exact: true }).first()).toBeVisible();
  await fits(page);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Operations Audit Mutual", exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("direct grant editing opens its fields, persists corrections and source alternatives stay usable", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await visit(page, "grants/static_grant/edit");
  // The editor opens in the Overview tab; there is no separate Edit tab.
  await expect(page.getByRole("tab", { name: "Overview", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tab", { name: "Edit", exact: true })).toHaveCount(0);
  await input(page, "Title").fill("Operations audit youth grant");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Operations audit youth grant", exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Overview", exact: true })).toHaveAttribute("aria-selected", "true");
  for (const name of [/^Timeline/, /^Financials/, /^Source/]) {
    await page.getByRole("tab", { name }).click();
    await fits(page);
  }
  await visit(page, "grants/sources");
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await fits(page);
  await page.getByRole("button", { name: "Cards", exact: true }).click();
  await visit(page, "grants/sources/bc-arts-council");
  await expect(page.getByRole("link", { name: "Official source", exact: true })).toHaveAttribute("href", /^https:\/\//);
  // Scraper internals sit in a collapsed "Technical details" disclosure, in plain words.
  await page.getByText("Technical details", { exact: true }).click();
  await expect(page.getByText("Manual mapping", { exact: true })).toBeVisible();
  await fits(page);
  await visit(page, "org-history?section=budgets");
  await page.getByRole("button", { name: /^Budgets/ }).click();
  await fits(page);
  await visit(page, "org-history/budgets/static_document_orghistory_budget_2025");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("FY2024-2025 approved budget");
  await fits(page);
  expect(errors).toEqual([]);
});

test("inventory creation and staged import parsing work without applying records", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await visit(page, "inventory");
  await page.getByRole("button", { name: "New", exact: true }).click();
  await page.getByRole("menuitem", { name: "Item", exact: true }).click();
  await input(page, "Name").fill("Operations audit supplies");
  await input(page, "SKU").fill("AUDIT-OPS-001");
  await fits(page);
  await page.getByRole("button", { name: "Create item", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("Operations audit supplies", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: /Locations & bins/ }).click();
  await fits(page);
  await page.getByRole("button", { name: /Lots & serials/ }).click();
  await fits(page);
  await visit(page, "imports");
  await page.getByRole("button", { name: "New", exact: true }).click();
  await page.getByRole("menuitem", { name: "New session", exact: true }).click();
  await input(page, "Session name").fill("Operations audit staged import");
  await input(page, "Import JSON").fill("{ invalid JSON");
  // Invalid JSON is caught by the live preview: the parse error shows, and
  // "Create session" explains why it cannot stage instead of creating anything.
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(page.locator(".badge--danger").last()).toBeVisible();
  await page.getByRole("button", { name: "Create session", exact: true }).click();
  await expect(dialog).toBeVisible();
  await input(page, "Import JSON").fill('{"sources":[{"title":"Operations audit staged source","sourceExternalId":"operations-audit-source","category":"Finance"}]}');
  // The bundle declares no source organization, so ownership must be confirmed first.
  await page.getByRole("button", { name: "Create session", exact: true }).click();
  await expect(dialog.getByText("Confirm that you reviewed the source ownership before staging these records.", { exact: true })).toBeVisible();
  await expect(dialog).toBeVisible();
  await page.getByRole("checkbox", { name: /I reviewed the source ownership and evidence gaps/ }).check();
  await page.getByRole("button", { name: "Create session", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("Operations audit staged import", { exact: true }).first()).toBeVisible();
  await fits(page);
  expect(errors).toEqual([]);
});

test("disconnecting Wave preserves the cache while disabling refresh and showing connection guidance", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await visit(page, "financials");
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Sync", exact: true }).click();
  await expect(page.getByText("Demo bookkeeping data is already loaded. Live sync requires configured Wave credentials.")).toBeVisible();
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Disconnect", exact: true }).click();
  await expect(page.getByRole("button", { name: "Connect Wave", exact: true })).toBeVisible();
  await visit(page, "financials/wave/account");
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: /^Refresh from Wave/ })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("status", { name: "" }).filter({ hasText: "Wave is disconnected" })).toBeVisible();
  await expect(page.getByText("Operating chequing", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: /^Categories/ }).click();
  await fits(page);
  await page.getByRole("button", { name: /^Money accounts/ }).click();
  await runRowAction(page.locator("tr").filter({ has: page.getByRole("link", { name: "Details", exact: true, includeHidden: true }) }).last(), "Details");
  await expect(page.getByText("Money account details", { exact: true })).toBeVisible();
  await fits(page);
  await visit(page, "financials");
  await page.getByRole("button", { name: "Connect Wave", exact: true }).click();
  await expect(page.getByTitle("Connected to Wave", { exact: true })).toBeVisible();
  await visit(page, "financials/wave/account");
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: /^Refresh from Wave/ })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(page.getByText("Operating chequing", { exact: true }).first()).toBeVisible();
});

/** Records a donation acknowledgement (the receipts page's first step since official receipts need registration evidence). */
async function recordDonation(page: Page, donor: string) {
  await page.getByRole("button", { name: "New donation record", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "Record donation acknowledgement", exact: true });
  await drawer.getByLabel("Donor full name", { exact: true }).fill(donor);
  await drawer.getByLabel("Donor address", { exact: true }).fill("200 Test Street, Prince George, BC V2L 1A1, Canada");
  await drawer.getByLabel("Gift amount (CAD)", { exact: true }).fill("100.00");
  await drawer.getByLabel("Place of issue", { exact: true }).fill("Prince George, BC");
  await drawer.getByRole("button", { name: "Record acknowledgement", exact: true }).click();
  await expect(drawer).toBeHidden();
}

test("a synthetic donation record can be recorded and voided while keeping its original audit record", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await visit(page, "receipts");
  await recordDonation(page, "Synthetic operations receipt audit");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const row = recordRows(page).filter({ hasText: "Synthetic operations receipt audit" });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("000001");
  await runRowAction(row, "Void");
  await page.getByPlaceholder("Reason").fill("Synthetic browser audit — no real donation");
  await fits(page);
  await page.getByRole("button", { name: "Void record", exact: true }).click();
  await expect(row).toContainText("Voided");
  await page.reload();
  await expect(row).toContainText("000001");
  await expect(row).toContainText("Voided");
  expect(errors).toEqual([]);
});

test("a manual bank transaction can be reconciled with its note and a quick entry reaches the ledger", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await visit(page, "reconciliation");
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add transaction", exact: true }).click();
  await input(page, "Description").fill("Synthetic operations bank fee");
  await input(page, "Amount").fill("10");
  await fits(page);
  await page.getByRole("button", { name: "Add transaction", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Selecting a row opens its match panel directly (no generic side panel).
  await runRowAction(page.locator("tr", { hasText: "Synthetic operations bank fee" }).first(), "Match Synthetic operations bank fee", "Match");
  await page.getByRole("button", { name: "Mark manually reconciled…", exact: true }).click();
  await page.getByPlaceholder("Reason", { exact: true }).fill("Synthetic account fee for browser audit");
  await page.getByRole("button", { name: "OK", exact: true }).click();
  await expect(page.getByRole("button", { name: "Unmatch", exact: true })).toBeVisible();
  await expect(page.getByText("Synthetic account fee for browser audit", { exact: false })).toBeVisible();
  await fits(page);

  await visit(page, "financials?intent=quick-entry");
  await expect(page.getByRole("dialog")).toContainText("posts a balanced entry");
  await input(page, "Amount").fill("10");
  await input(page, "Description").fill("Synthetic operations ledger posting");
  await page.getByRole("button", { name: "Record", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await visit(page, "financials/accounting");
  const entry = page.locator("details").filter({ hasText: "Synthetic operations ledger posting" });
  await expect(entry).toHaveCount(1);
  await entry.locator("summary").click();
  await expect(entry.locator("tbody tr")).toHaveCount(2);
  await expect(entry).toContainText("debit");
  await expect(entry).toContainText("credit");
  await page.getByRole("button", { name: "New", exact: true }).click();
  await page.getByRole("menuitem", { name: "Journal entry", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Post journal entry");
  await fits(page);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(errors).toEqual([]);
});

for (const role of ["Viewer", "Director", "Member"] as const) {
  test(role === "Member" ? "Member can read grants without accessing finance, roster or secret queries" : `${role} can review finance registers while writes wait for authority`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await visit(page, "receipts");
    await recordDonation(page, "Synthetic restricted-role receipt");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await visit(page, "users");
    const name = `Operations Interface ${role}`;
    await page.getByRole("button", { name: "Add user", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Display name", { exact: true }).fill(name);
    await dialog.getByLabel("Email", { exact: true }).fill(`${role.toLowerCase()}@operations-interface.example`);
    await dialog.getByLabel("Role", { exact: true }).click();
    await page.getByRole("option", { name: role, exact: true }).click();
    await dialog.getByLabel("Status", { exact: true }).click();
    await page.getByRole("option", { name: "Active", exact: true }).click();
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await runRowAction(recordRows(page).filter({ hasText: name }), "Act as");
    await expect(page.getByText(`Now acting as ${name}`, { exact: true })).toBeVisible();
    // BrowserRouter navigation retains the intentionally in-memory demo actor.
    async function navigate(route: string) {
      await page.evaluate(route => {
        window.history.pushState(null, "", `/demo/app/${route}`);
        window.dispatchEvent(new PopStateEvent("popstate"));
      }, route);
    }
    if (role === "Member") {
      await navigate("grants");
      await expect(page.getByRole("button", { name: "New grant", exact: true })).toBeDisabled();
      await navigate("grants/static_grant/edit");
      await expect(page.getByRole("button", { name: "Edit workspace", exact: true })).toBeDisabled();
      await expect(page.getByRole("button", { name: "Save changes", exact: true })).toHaveCount(0);
      await expect(page.getByRole("tab", { name: "Edit", exact: true })).toHaveCount(0);
      await navigate("grants/sources/bc-arts-council");
      await expect(page.getByRole("button", { name: "Add to pipeline", exact: true })).toBeDisabled();
      expect(errors).toEqual([]);
      return;
    }
    await navigate("receipts");
    await expect(page.getByRole("button", { name: "New donation record", exact: true })).toBeDisabled();
    const issuedReceipt = recordRows(page).filter({ hasText: "Synthetic restricted-role receipt" });
    await expect(issuedReceipt).toHaveCount(1);
    await expect(issuedReceipt).toContainText("Acknowledgement");
    await expect(issuedReceipt.getByRole("button", { name: "Void", exact: true, includeHidden: true })).toBeDisabled();
    await navigate("reconciliation");
    await expect(page.getByRole("button", { name: "Auto-match high confidence", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "More actions", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Add transaction", exact: true })).toBeDisabled();
    await page.keyboard.press("Escape");
    await navigate("insurance");
    await expect(page.getByRole("button", { name: "New policy", exact: true })).toBeDisabled();
    await expect(page.getByRole("main").getByRole("button", { name: "Edit", exact: true, includeHidden: true }).first()).toBeDisabled();
    await navigate("inventory");
    await expect(page.getByRole("button", { name: "New", exact: true })).toBeDisabled();
    await expect(page.getByRole("main").getByRole("button", { name: "Place / move", exact: true, includeHidden: true }).first()).toBeDisabled();
    await navigate("assets");
    await expect(page.getByRole("button", { name: "New asset", exact: true })).toBeDisabled();
    // Row edits sit in each asset's menu; none of them may be enabled.
    await expect(page.getByRole("main").locator("button:enabled", { hasText: /^Edit$/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Scan", exact: true })).toBeEnabled();
    // Dividends belong to corporations; a society sees why instead of a register.
    await navigate("dividends");
    await expect(page.getByRole("heading", { name: "Dividends is not used for this kind of organization", exact: true })).toBeVisible();
    // The finance home's Create menu (quick entry, claims) and the board report's funding actions need finance edit access.
    await navigate("financials/board-report");
    await expect(page.locator("#board-operations")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Create/ })).toHaveCount(0);
    await expect(page.locator("#board-funding").getByRole("button", { name: "Funding source", exact: true })).toHaveCount(0);
    await navigate("financials/accounting");
    await expect(page.getByRole("button", { name: "New", exact: true })).toBeDisabled();
    const accountingExports = page.getByRole("button", { name: /^(Chart of accounts|Trial balance|Journal entries|General ledger|Board and auditor ZIP)$/ });
    await expect(accountingExports).toHaveCount(5);
    for (const button of await accountingExports.all()) {
      if (role === "Viewer") await expect(button).toBeDisabled();
      else await expect(button).toBeEnabled();
    }
    await navigate("financials/year-end");
    await page.getByRole("button", { name: "Restricted funds", exact: true }).click();
    if (role !== "Director") await expect(page.getByRole("button", { name: "Export Word", exact: true })).toBeDisabled();
    else await expect(page.getByRole("button", { name: "Export Word", exact: true })).toBeEnabled();
    await navigate("grants");
    await expect(page.getByRole("button", { name: "New grant", exact: true })).toBeDisabled();
    await navigate("grants/static_grant/edit");
    await expect(page.getByRole("button", { name: "Edit workspace", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Save changes", exact: true })).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "Edit", exact: true })).toHaveCount(0);
    await fits(page);
    expect(errors).toEqual([]);
  });
}

for (const width of [390, 1440]) {
  test(`transaction rule editor names, overlaps, lists and guards rules at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await visit(page, "transaction-rules");
    await expect(page.getByText("Coastal Hydro to facilities", { exact: true })).toBeVisible({ timeout: 45_000 });

    // A rule that rule 1 already covers: no name needed, the sentence and the overlap warning update live.
    await page.getByRole("button", { name: "New rule", exact: true }).click();
    const editor = page.getByRole("dialog").filter({ hasText: "New rule" });
    await editor.getByLabel("Condition 1 text").fill("coastal hydro");
    await editor.locator("#rule-category").fill("Utilities");
    await expect(editor.getByText('If payee contains "coastal hydro" → category Utilities', { exact: true })).toBeVisible();
    await expect(editor.getByPlaceholder("Coastal Hydro → Utilities")).toBeVisible();
    await expect(editor.getByText(/All 10 matches already go to a higher rule: Coastal Hydro to facilities/)).toBeVisible();
    await expect(editor.getByRole("button", { name: /Save and apply to 0/ })).toBeDisabled();
    await fits(page);
    await editor.getByRole("button", { name: "Save rule", exact: true }).click();
    const added = page.locator(".rule-row", { hasText: "Coastal Hydro → Utilities" });
    await expect(added.getByText("Never applies: rule 1 catches all 10 matches")).toBeVisible();
    await expect(added.getByRole("button", { name: "Move above rule 1" })).toBeVisible();
    await fits(page);

    // "Is any of" chips with payee suggestions; a duplicate is flagged; leaving with edits asks first.
    await page.getByRole("button", { name: "New rule", exact: true }).click();
    await editor.getByRole("button", { name: "Condition 1 comparison" }).click();
    await page.getByRole("option", { name: /is any of/ }).click();
    const chips = editor.getByRole("combobox", { name: "Condition 1 payees" });
    await chips.fill("cloudnest");
    await expect(page.getByRole("option", { name: "Cloudnest Workspace", exact: true })).toBeVisible();
    await chips.press("Enter");
    await expect(editor.getByRole("button", { name: "Remove Cloudnest Workspace", exact: true })).toBeVisible();
    await editor.locator("#rule-category").fill("Software");
    // "Is any of [X]" is the same condition as "is exactly X".
    await expect(editor.getByText(/A rule with the same conditions already exists \(rule 6: Cloudnest Workspace subscription\)/)).toBeVisible();
    await fits(page);
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Keep editing", exact: true }).click();
    await expect(editor).toBeVisible();
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Discard changes", exact: true }).click();
    await expect(editor).toHaveCount(0);

    // An untouched rule closes without asking.
    await page.locator(".rule-row__body").first().click();
    await page.getByRole("dialog").filter({ hasText: "Edit rule" }).getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    if (width >= 768) {
      // Command palette: "New transaction rule" opens a blank editor from anywhere.
      await visit(page, "dashboard");
      await page.keyboard.press("Control+k");
      await page.keyboard.type("New transaction rule");
      await page.getByRole("option", { name: /New transaction rule/ }).first().click();
      await expect(page.getByRole("dialog").filter({ hasText: "New rule" })).toBeVisible();
    }
    expect(errors).toEqual([]);
  });
}

test("financial overview contains every year-end column and opens the selected fiscal year", async ({ page }) => {
  await visit(page, "financials");
  const filters = page.locator(".insights__filters");
  const comparison = filters.getByLabel("Compare to", { exact: true });
  await comparison.click();
  await page.getByRole("option", { name: /Previous period/ }).click();
  await expect(comparison).toHaveText("Previous period");
  const pdf = filters.getByRole("group", { name: "Branded report PDF" });
  await expect(pdf).toBeVisible();
  if ((page.viewportSize()?.width ?? 0) >= 1280) {
    const range = await filters.getByRole("group", { name: "Date range" }).boundingBox();
    const exportBox = await pdf.boundingBox();
    expect(Math.abs(range!.y - exportBox!.y)).toBeLessThan(range!.height);
  }
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Refresh financial data" }).click();
  await expect(comparison).toHaveText("Previous period");
  await expect(page.getByText(/Complete transaction snapshot:/)).toHaveCount(0);
  if ((page.viewportSize()?.width ?? 0) <= 760) {
    await page.locator(".mobile-fold__summary").filter({ hasText: "Year-over-year" }).click();
  }
  const statements = page.getByRole("region", { name: "Year-over-year financial statements", exact: true });
  await expect(statements).toBeVisible();
  await expect.poll(() => page.locator(".page").evaluate(element => element.scrollWidth <= element.clientWidth + 2)).toBe(true);
  const lastRowLabel = statements.getByRole("rowheader", { name: "Board approval", exact: true });
  await lastRowLabel.scrollIntoViewIfNeeded();
  await statements.evaluate(element => { element.scrollLeft = element.scrollWidth; });
  // Years are columns now; the sticky line-label column keeps "Board approval" in view while scrolled.
  await expect(lastRowLabel).toBeInViewport();
  await statements.evaluate(element => { element.scrollLeft = 0; });
  await statements.getByRole("button", { name: "Open FY 2025-2026 financial detail", exact: true }).click();
  await expect(page.getByRole("heading", { name: "FY 2025-2026 financials", exact: true })).toBeVisible();
});
