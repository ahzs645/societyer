import { expect, test, type Page } from "@playwright/test";
import { chooseViewType, searchRecords } from "./helpers/recordTableToolbar";
import { openRowMenu, recordRows, runRowAction } from "./helpers/rowActions";

async function openNavigation(page: Page) {
  const mobileMore = page.locator(".bottom-nav").getByRole("button", { name: "More", exact: true });
  if (await mobileMore.isVisible() && !await page.locator("aside.sidebar[role='dialog']").isVisible()) {
    await mobileMore.click();
  }
}

type DemoOrganization = "society" | "company";
const companyOnlyDialogRoutes = new Set(["certificate-register", "significant-individuals"]);
const confirmDiscardRoutes = new Set([
  "filings", "deadlines", "policies", "auditors", "court-orders", "inspections",
  "pipa-training", "service-providers", "documents", "minute-book", "governance-registers",
]);

// Exercise the same demo persona switch as the entity-copy sweep. The desktop
// selector and compact phone menu both change the actual /demo workspace.
async function selectDemoOrganization(page: Page, organization: DemoOrganization) {
  await expect(page.locator(".demo-banner")).toBeVisible();
  const desktopTrigger = page.getByRole("button", { name: /Try another organization type/ });
  if (await desktopTrigger.isVisible()) await desktopTrigger.click();
  else await page.getByRole("button", { name: /^Demo controls\. Viewing as/ }).click();
  await page.getByRole("menuitem", { name: organization === "company" ? /^Federal CBCA corporation/ : /^BC society/ }).click();
  // The first visit seeds the full company workspace in the browser.
  await expect(page.locator(".demo-banner")).toContainText(
    organization === "company" ? "Maple Demo Federal Inc." : "Riverside Community Society",
    { timeout: 30_000 },
  );
  await page.waitForURL(/\/demo\/app\/?$/);
}

// [route, header action, first field, menu item when the action opens the "+" menu]
const dialogCases: ReadonlyArray<readonly [string, string, string, string?]> = [
  ["certificate-register", "Issue certificate", "Certificate number"],
  ["filings", "New filing", "Period / label"],
  ["deadlines", "New deadline", "Title"],
  ["corporate-history", "Add", "Name", "Name change"],
  ["significant-individuals", "Record step", "Individual name"],
  ["policies", "New policy", "Policy name"],
  // An auditor can be an individual public accountant or a firm.
  ["auditors", "New appointment", "Auditor or firm name"],
  ["court-orders", "Record order", "Title"],
  ["inspections", "Log inspection", "Inspector name"],
  ["pipa-training", "Log training", "Participant"],
  ["service-providers", "New provider", "Firm name"],
  ["documents", "New document", "Title"],
  ["minute-book", "New record", "Title"],
  ["governance-registers", "Add record", "Person name"],
  ["rights-ledger", "New", "Class name", "Class"],
  ["rights-ledger", "New", "Quantity", "Transfer"],
  ["template-engine", "New", "Name", "Field"],
  ["template-engine", "New", "Name", "Template"],
  ["template-engine", "New", "Package name", "Precedent"],
  ["template-engine", "New", "Run name", "Package run"],
  ["template-engine", "New", "Title", "Draft document"],
  ["template-engine", "New", "Full name", "Signer"],
  ["formation-maintenance", "New", "Name", "Name request"],
  ["formation-maintenance", "New", "New entity name", "Amendment"],
  ["formation-maintenance", "New", "Filing year", "Annual maintenance"],
  ["formation-maintenance", "New", "Label", "Jurisdiction"],
  ["formation-maintenance", "New", "Page", "Log entry"],
  ["formation-maintenance", "New", "NUANS number", "Formation package"],
];

for (const width of [320, 390, 768, 1440]) {
  test(`legal record forms remain usable at ${width}px`, async ({ page }) => {
    // 28 dialogs plus three page checks per width; shared CI runners need headroom.
    test.setTimeout(300_000);
    await page.setViewportSize({ width, height: 900 });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(`${page.url()}: ${error.message}`));
    await page.goto("/demo/app");
    let currentRoute = "";
    let currentOrganization: DemoOrganization = "society";
    for (const [route, action, field, menuItem] of dialogCases) {
      const requiredOrganization = companyOnlyDialogRoutes.has(route) ? "company" : "society";
      if (currentOrganization !== requiredOrganization) {
        await selectDemoOrganization(page, requiredOrganization);
        currentOrganization = requiredOrganization;
        currentRoute = "";
      }
      if (route !== currentRoute) await page.goto(`/demo/app/${route}`);
      currentRoute = route;
      await page.getByRole("button", { name: action, exact: true }).first().click();
      if (menuItem) await page.getByRole("menuitem", { name: menuItem, exact: true }).click();
      const dialog = page.getByRole("dialog").last();
      await expect(dialog).toBeVisible();
      await dialog.getByLabel(field, { exact: true }).fill(`Interface audit ${width}`);
      await expect(dialog.getByLabel(field, { exact: true })).toHaveValue(`Interface audit ${width}`);
      await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      if (confirmDiscardRoutes.has(route)) {
        const prompt = page.getByRole("dialog", { name: "Discard unsaved changes?", exact: true });
        await prompt.getByRole("button", { name: "Discard", exact: true }).click();
      }
      await expect(dialog).toHaveCount(0);
      const bodyWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(bodyWidth, `${route} extends beyond its ${width}px viewport`).toBeLessThanOrEqual(width + 2);
    }
    await page.goto("/demo/app/deadlines");
    await chooseViewType(page, "Calendar view");
    await expect(page.locator(".calendar-view")).toBeVisible();
    await chooseViewType(page, "Table view");
    await page.goto("/demo/app/bylaws-history");
    await page.getByRole("button", { name: "Current bylaws", exact: true }).click();
    await expect(page.getByRole("button", { name: "Timeline", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Timeline", exact: true }).click();
    await page.goto("/demo/app/compliance-obligations");
    await expect(page.getByRole("heading", { name: "Compliance obligations", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 2);
    const complianceWidth = await page.locator(".page").evaluate((element) => ({ width: element.clientWidth, scroll: element.scrollWidth }));
    expect(complianceWidth.scroll).toBeLessThanOrEqual(complianceWidth.width + 2);
    expect(errors).toEqual([]);
  });
}

test("rejected certificate and formation evidence stays visible without unhandled errors", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/demo/app");
  await selectDemoOrganization(page, "company");
  await page.goto("/demo/app/certificate-register");
  await page.getByRole("button", { name: "Issue certificate", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Could not record certificate", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("Certificate number", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await selectDemoOrganization(page, "society");
  await page.goto("/demo/app/society?tab=legal");
  await page.getByLabel("Status", { exact: true }).click();
  await page.getByRole("option", { name: "Incorporated — certificate evidence verified", exact: true }).click();
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByText("Could not save organization", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Status", { exact: true })).toContainText("certificate evidence verified");
  expect(errors).toEqual([]);
});

test("company certificate writes remain disabled for its Viewer", async ({ page }) => {
  test.setTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/demo/app");
  await selectDemoOrganization(page, "company");
  await page.goto("/demo/app/certificate-register");
  await expect(page.getByRole("heading", { name: "Certificate register", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Issue certificate", exact: true })).toBeEnabled();
  const roleTrigger = page.getByRole("button", { name: "Viewing as Owner. Switch role", exact: true });
  const compactRoleTrigger = page.getByRole("button", { name: "Demo controls. Viewing as Owner", exact: true });
  await expect.poll(async () => await roleTrigger.isVisible() || await compactRoleTrigger.isVisible()).toBe(true);
  if (await roleTrigger.isVisible()) await roleTrigger.click();
  else await compactRoleTrigger.click();
  // Arjun Mehta is the populated Federal CBCA demo's existing Viewer.
  await page.getByRole("menuitem", { name: /^Arjun Mehta/ }).click();
  await expect(page.locator(".demo-banner")).toContainText("as Viewer");
  await expect(page.getByRole("button", { name: "Issue certificate", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: /^Delete certificate /, disabled: false })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("document metadata opens its review workbench and validates page comments", async ({ page }) => {
  test.setTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/demo/app/documents");
  await page.getByRole("button", { name: "New document", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const title = "Interface audit metadata document";
  await dialog.getByLabel("Title", { exact: true }).fill(title);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Document saved", { exact: true })).toBeVisible();
  // Row actions live in the per-document menu (Preview stays inline); a
  // phone card keeps them behind its "Row actions for …" button. Phones
  // window the long card list, so find the new document by search.
  if (page.viewportSize()!.width <= 560) await searchRecords(page, title);
  await openRowMenu(recordRows(page).filter({ hasText: title }), "Actions for this document");
  await page.getByRole("menuitem", { name: "Open review page", exact: true }).click();
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  // A metadata-only record cannot be opened; the page says why instead.
  await expect(page.getByRole("button", { name: "Open file", exact: true })).toBeDisabled();
  await expect(page.getByRole("note").filter({ hasText: "No file is attached to this document — it is a metadata record." })).toBeVisible();
  await page.getByRole("button", { name: "Add comment", exact: true }).click();
  await expect(page.getByText("Add a comment first.", { exact: true })).toBeVisible();
  await page.locator("[contenteditable=true]").first().pressSequentially("Synthetic page review note for interface verification.");
  await page.getByLabel("Page", { exact: true }).fill("-1");
  await page.getByRole("button", { name: "Add comment", exact: true }).click();
  await expect(page.getByText("Page must be a positive whole number.", { exact: true })).toBeVisible();
  await page.getByLabel("Page", { exact: true }).fill("1");
  await page.getByRole("button", { name: "Add comment", exact: true }).click();
  await expect(page.getByText("Comment added", { exact: true })).toBeVisible();
  await expect(page.locator(".panel").filter({ hasText: "Synthetic page review note for interface verification." })).toBeVisible();
  await expect(page.locator("[contenteditable=true]").first()).toHaveText("");
  // Phones pick the status from a menu; wider layouts keep the button row.
  if (page.viewportSize()!.width <= 760) {
    await page.getByLabel("Review status", { exact: true }).click();
    await page.getByRole("option", { name: "In review", exact: true }).click();
  } else {
    await page.getByRole("button", { name: "In review", exact: true }).click();
  }
  await expect(page.getByText("Review status updated", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Resolve", exact: true }).click();
  await expect(page.locator(".panel").filter({ hasText: "Synthetic page review note for interface verification." }).getByText("Resolved", { exact: true })).toBeVisible();
  await page.goto("/demo/app/users");
  await page.getByRole("button", { name: "Add user", exact: true }).click();
  const userDialog = page.getByRole("dialog");
  await userDialog.getByLabel("Display name", { exact: true }).fill("Interface Records Viewer");
  await userDialog.getByLabel("Email", { exact: true }).fill("records-viewer@interface.example");
  await userDialog.getByLabel("Role", { exact: true }).click();
  await page.getByRole("option", { name: /^Viewer(?: ·|$)/ }).click();
  await userDialog.getByLabel("Status", { exact: true }).click();
  await page.getByRole("option", { name: "Active", exact: true }).click();
  await userDialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(userDialog).toHaveCount(0);
  await runRowAction(recordRows(page).filter({ hasText: "Interface Records Viewer" }), "Act as");
  await expect(page.getByText("Now acting as Interface Records Viewer", { exact: true })).toBeVisible();
  // Demo actors are intentionally in-memory; use router navigation to preserve the selected role.
  await openNavigation(page);
  await page.getByRole("link", { name: "Documents", exact: true }).first().click();
  await expect(page.getByRole("button", { name: "New document", exact: true })).toBeDisabled();
  // Phones window long card lists: search, so an absent card means hidden.
  const phoneList = page.viewportSize()!.width <= 560;
  if (phoneList) await searchRecords(page, title);
  await expect(recordRows(page).filter({ hasText: title })).toHaveCount(0);
  if (phoneList) await page.locator(".record-table__search-input").first().fill("");
  const publicBylaws = recordRows(page).filter({ hasText: "Current bylaws" });
  // Row actions live in the per-document menu; a Viewer sees the writes disabled.
  await openRowMenu(publicBylaws, "Actions for this document");
  await expect(page.getByRole("menuitem", { name: "Flag for purge", exact: true })).toBeDisabled();
  await expect(page.getByRole("menuitem", { name: "Move to Recycle Bin", exact: true })).toBeDisabled();
  await page.getByRole("menuitem", { name: "File history", exact: true }).click();
  const versions = page.getByRole("dialog");
  await expect(versions.getByText("Document editing permission is required to upload or restore versions.", { exact: true })).toBeVisible();
  await versions.getByRole("button", { name: "Close", exact: true }).click();
  await openRowMenu(publicBylaws, "Actions for this document");
  await page.getByRole("menuitem", { name: "Open review page", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Current bylaws", exact: true })).toBeVisible();
  await expect(page.getByText("Your role can read this document. Document editing permission is required to change review status or comments.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add comment", exact: true })).toBeDisabled();
  await expect(page.viewportSize()!.width <= 760
    ? page.getByLabel("Review status", { exact: true })
    : page.getByRole("button", { name: "In review", exact: true })).toBeDisabled();
  await openNavigation(page);
  const recordsGroup = page.getByRole("button", { name: "Compliance", exact: true }).first();
  if (await recordsGroup.getAttribute("aria-expanded") !== "true") await recordsGroup.click();
  await page.getByRole("link", { name: "Annual filings", exact: true }).click();
  await expect(page.getByRole("button", { name: "Add filing", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: /^Delete .* filing$/, disabled: false })).toHaveCount(0);
  const annualRow = page.locator("tbody tr").first();
  if (await annualRow.count()) {
    await annualRow.click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  // Keep the society's Viewer and its retained bylaws fixture. Company-only
  // deep links now show the entity boundary; company Viewer writes are tested
  // separately with the populated company persona.
  const navigatePreview = async (route: string) => page.evaluate((path) => {
    window.history.pushState({}, "", `/demo/app/${path}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, route);
  await navigatePreview("certificate-register");
  await expect(page.getByTestId("entity-kind-unavailable")).toContainText("Certificate register is not used for this kind of organization");
  await expect(page.getByRole("button", { name: "Issue certificate", exact: true })).toHaveCount(0);
  await navigatePreview("compliance-settings");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await page.getByText("Clone this entity", { exact: true }).click();
  await page.getByLabel("New entity name", { exact: true }).fill("Synthetic readonly attempt");
  await expect(page.getByRole("button", { name: "Clone", exact: true })).toBeDisabled();
  await openNavigation(page);
  const workspaceGroup = page.getByRole("button", { name: /^Organization$/ }).first();
  if (await workspaceGroup.getAttribute("aria-expanded") !== "true") await workspaceGroup.click();
  await page.getByRole("link", { name: "Society", exact: true }).click();
  await expect(page.getByRole("button", { name: "Save changes", exact: true })).toBeDisabled();
  await navigatePreview("governance-registers");
  await expect(page.getByRole("button", { name: "Add record", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Promote", exact: true, disabled: false })).toHaveCount(0);
  await openNavigation(page);
  await page.getByRole("link", { name: "Obligations", exact: true }).first().click();
  // None enabled (checked as a whole: the shared table may re-render its row actions meanwhile).
  await expect(page.getByRole("button", { name: /^(Track|Review|Dismiss|Reopen|Packet)$/, disabled: false })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("annual filing ledger validates required facts and saves a pending record", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/demo/app/annual-filings");
  await page.getByRole("button", { name: "Add filing", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Enter a jurisdiction and a four-digit filing year.", { exact: true })).toBeVisible();
  await dialog.getByLabel("Jurisdiction", { exact: true }).fill("CA-FED-CBCA");
  await dialog.getByLabel("Year", { exact: true }).fill("2027");
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Add the filed-on date before marking this filing as filed.", { exact: true })).toBeVisible();
  await dialog.getByRole("checkbox").uncheck();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Annual filing saved", { exact: true })).toBeVisible();
  await expect(recordRows(page).filter({ hasText: "2027" })).toContainText("✗");
  expect(errors).toEqual([]);
});

test("an existing entity initializes its catalog and prepares an editable draft", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/demo/app/document-catalog");
  await page.getByRole("button", { name: "Initialize document catalog", exact: true }).click();
  await expect(page.getByText("Document catalog initialized", { exact: true })).toBeVisible();
  const template = page.getByText("BC society constitution — preparation draft", { exact: true }).locator("..");
  await template.getByRole("button", { name: "Prepare draft", exact: true }).click();
  await expect(template.getByRole("link", { name: "Open Template Engine", exact: true })).toBeVisible();
  await template.getByRole("link", { name: "Open Template Engine", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Template engine", exact: true })).toBeVisible();
  // A grid row on wider screens, a card on phones.
  await expect(recordRows(page).filter({ hasText: "BC society constitution — preparation draft" }).first()).toBeVisible();
  expect(errors).toEqual([]);
});
