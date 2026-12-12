import { expect, test } from "@playwright/test";
import { MembersPage } from "./pom/membersPage";
import { RecordTablePage } from "./pom/recordTablePage";
import { pinnedRowActions, rowActionsArePinned } from "./helpers/rowActions";

test.describe("record table controls", () => {
  test("members table exposes Twenty-style search, sort, filter, and column controls", async ({ page }) => {
    const members = new MembersPage(page);
    await members.gotoDemo();

    const table = new RecordTablePage(page);
    await table.search("member");
    await table.openColumnsMenu();
    await page.keyboard.press("Escape");
    await table.openSortPopover();
    await expect(page.getByText("Sort records")).toBeVisible();
    await table.openFilterPopover();
    await expect(page.locator(".record-table__filter-popover")).toBeVisible();
  });

  test("toolbar filter popover stays open while its portaled field menu is used", async ({ page }) => {
    const members = new MembersPage(page);
    await members.gotoDemo();

    const table = new RecordTablePage(page);
    await table.openFilterPopover();
    const popover = page.locator(".record-table__filter-popover");
    await popover.getByRole("button", { name: /Choose field/ }).click();
    await page.locator("[data-floating-layer]").getByRole("option", { name: "Status", exact: true }).click();
    // Picking a field in the <body>-portaled menu is not an outside click.
    await expect(popover).toBeVisible();
    await expect(popover.getByRole("button", { name: /Choose field/ })).toHaveCount(0);
  });

  test("members table supports keyboard focus movement and edit cancellation", async ({ page }) => {
    const members = new MembersPage(page);
    await members.gotoDemo();

    const table = new RecordTablePage(page);
    await table.focusCell(0, 1);
    await page.keyboard.press("ArrowRight");
    await table.expectFocusedCell(0, 2);
    await page.keyboard.press("ArrowDown");
    await table.expectFocusedCell(1, 2);
    await table.focusCell(0, 1);
    await table.enterEditMode();
    await page.keyboard.press("Escape");
    await table.expectNoFocusedCell();
  });

  test("members table exposes a hover action that previews a record and opens the edit drawer", async ({ page }) => {
    const members = new MembersPage(page);
    await members.gotoDemo();

    const firstRow = page.locator(".record-table__row[data-row-index='0']").first();
    await firstRow.hover();
    // The row action previews the record in the side panel; the panel's Open
    // button is what escalates to the editable drawer.
    // A register wider than its frame folds the row actions behind its
    // pinned "Row actions" button.
    if (await rowActionsArePinned(firstRow)) {
      await pinnedRowActions(firstRow).click();
      await page.getByRole("menuitem", { name: "Preview in sidebar", exact: true }).click();
    } else {
      await firstRow.getByRole("button", { name: /preview member in sidebar/i }).click();
    }
    const panel = page.locator(".record-side-panel");
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Fields" })).toBeVisible();

    // Matched by class, not name: the button label carries its ⌘↵ shortcut.
    await page.locator(".record-side-panel__open").click();
    await expect(page.getByRole("heading", { name: "Edit member" })).toBeVisible();
  });

  test("members table shows cell hover actions and floating edit popovers", async ({ page }) => {
    const members = new MembersPage(page);
    await members.gotoDemo();

    const editableCell = page.locator(
      ".record-table__row[data-row-index='0'] .record-table__cell[data-column-index='1']",
    );
    await editableCell.hover();
    await editableCell.getByRole("button", { name: /edit/i }).click();

    await expect(page.locator(".record-table__cell-editor-popover")).toBeVisible();
    await expect(page.locator(".record-table__cell-editor-popover input").first()).toBeVisible();
  });

  test("members table supports type-to-edit from a focused cell", async ({ page }) => {
    const members = new MembersPage(page);
    await members.gotoDemo();

    const table = new RecordTablePage(page);
    await table.focusCell(0, 1);
    await page.keyboard.press("Z");

    const input = page.locator(".record-table__cell-editor-popover input").first();
    await expect(input).toBeVisible();
    await expect(input).toHaveValue("Z");
    await page.keyboard.press("Escape");
  });

  test("members table supports x and Shift+x row selection shortcuts", async ({ page }) => {
    const members = new MembersPage(page);
    await members.gotoDemo();

    const table = new RecordTablePage(page);
    await table.focusCell(0, 1);
    await page.keyboard.press("x");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Shift+x");

    await expect(page.locator(".record-table__tbody input[type='checkbox']:checked")).toHaveCount(3);
  });

  test("members table exposes per-column header menu actions", async ({ page }) => {
    const members = new MembersPage(page);
    await members.gotoDemo();

    // First name is the members identifier: it stays pinned and visible.
    const triggers = page.locator(".record-table__header-menu-trigger");
    await triggers.first().click();
    const menu = page.locator(".record-table__header-menu");
    // Sort is a switch worded by type (text: A → Z / Z → A); filtering applies as you go.
    await expect(menu.getByRole("button", { name: /A → Z/ })).toBeVisible();
    await expect(menu.getByRole("button", { name: /Z → A/ })).toBeVisible();
    await expect(menu.getByLabel(/filter value/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Move right" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Identifier field" })).toBeDisabled();
    await page.keyboard.press("Escape");

    // Any other column moves and hides.
    await triggers.nth(1).click();
    await expect(menu.getByRole("group", { name: /^Sort by / })).toBeVisible();
    await expect(menu.getByRole("group", { name: /^Filter / })).toBeVisible();
    await expect(page.getByRole("button", { name: "Move right" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Hide field" })).toBeEnabled();
  });

  test("'Save personal view' stays hidden on a pristine view and appears only once the view is dirty", async ({ page }) => {
    const members = new MembersPage(page);
    await members.gotoDemo();

    const saveAs = page.getByRole("button", { name: /^Save personal view$/ });
    // Nothing has changed yet — there is no divergence to fork into a new view.
    await expect(saveAs).toBeHidden();

    // Make the view dirty by sorting a column from its header menu.
    await page.locator(".record-table__header-menu-trigger").first().click();
    await page.locator(".record-table__header-menu").getByRole("button", { name: /A → Z/ }).click();
    await page.keyboard.press("Escape");

    // Both save affordances surface together once the view diverges.
    await expect(saveAs).toBeVisible();
    await expect(page.getByRole("button", { name: /Save changes/ })).toBeVisible();
    await expect(saveAs).toHaveAttribute("title", /Only you/);
    const message = await saveAs.getAttribute("title");
    await saveAs.click();
    const prompt = page.getByRole("dialog", { name: "Save personal view" });
    await expect(prompt).toContainText(message!);
    await prompt.getByRole("textbox").fill("My sorted members");
    await prompt.getByRole("button", { name: "Save personal view" }).click();
    const view = page.locator(".record-table__view-button");
    await expect(view).toContainText("My sorted members", { timeout: 15_000 });
    await page.reload();
    await expect(view).toContainText("My sorted members", { timeout: 15_000 });
    await expect(saveAs).toBeHidden();
  });
});
