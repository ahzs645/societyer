import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectSharedRow } from "./helpers/sharedRow";
import { recordRows, runRowAction } from "./helpers/rowActions";

test.setTimeout(180_000);

const button = (root: Page | Locator, name: string) => root.getByRole("button", { name, exact: true });
const field = (root: Locator, name: string) => root.locator(".field").filter({
  has: root.page().locator(".field__label").filter({ hasText: new RegExp(`^${name}$`) }),
}).first().locator("input, textarea").first();

async function fits(drawer: Locator) {
  await expect(drawer).toBeVisible();
  await expect.poll(() => drawer.evaluate(dialog => {
    const controls = dialog.querySelectorAll(".drawer__footer button, .segmented__btn");
    return [...controls].every(el => {
      const b = el.getBoundingClientRect();
      return b.left >= -1 && b.right <= innerWidth + 1 && b.bottom <= innerHeight + 1;
    }) && dialog.scrollWidth <= dialog.clientWidth + 1;
  })).toBe(true);
}

for (const mode of ["simple", "advanced"] as const) {
  test.describe(mode, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(value => localStorage.setItem("societyer:interface-mode", value), mode);
    });

    for (const [route, action, name, save, draftField, value] of [
      ["planning", "New period", "New period", "Save period", "Period name", "Community projects"],
      ["cheques", "New cheque", "New cheque", "Record cheque", "Cheque number", "97821"],
      ["pre-authorized-debits", "New agreement", "New pre-authorized debit agreement", "Record agreement", "Notes (optional)", "Confirm the cap"],
      ["recurring-schedules", "New schedule", "New recurring schedule", "Save schedule", "Schedule name", "Monthly rent"],
    ] as const) {
      test(`${action} keeps the footer visible and protects its draft`, async ({ page }) => {
        await page.goto(`/demo/app/financials/${route}`);
        await button(page, action).click();
        const editor = page.getByRole("dialog", { name, exact: true });
        await fits(editor);
        if (route === "planning") {
          // A grid gap plus each field's own margin used to double the space
          // between Start date, End date, Currency and Allocation on phones.
          const grid = editor.locator(".cost-planner__form-grid").filter({ hasText: "Start date" });
          await expectSharedRow(grid.getByLabel(/^(Currency|Allocation)$/), 2);
          await expect.poll(() => grid.evaluate(parent => {
            const fields = [...parent.querySelectorAll<HTMLElement>(":scope > .field")];
            const gap = parseFloat(getComputedStyle(parent).getPropertyValue("--s-3"));
            const boxes = fields.map(field => field.getBoundingClientRect());
            return fields.length >= 4 && parseFloat(getComputedStyle(parent).rowGap) === gap &&
              fields.every(field => parseFloat(getComputedStyle(field).marginBottom) === 0) &&
              boxes.slice(1).every((box, i) => Math.abs(box.top - boxes[i].top) < 1 ||
                Math.abs(box.top - boxes[i].bottom - gap) < 1);
          })).toBe(true);
        }
        const submit = button(editor.locator(".drawer__footer"), save);
        await expect(submit).toBeInViewport({ ratio: 1 });
        await expect.poll(() => submit.evaluate(el => (el as HTMLButtonElement).form === el.closest('[role="dialog"]')?.querySelector("form"))).toBe(true);
        const input = editor.getByLabel(draftField, { exact: true });
        await input.fill(value);
        await button(editor, "Cancel").click();
        const confirm = page.getByRole("dialog", { name: "Discard unsaved changes?" });
        await button(confirm, "Keep editing").click();
        await expect(input).toHaveValue(value);
        await button(editor, "Close drawer").click();
        await button(confirm, "Discard").click();
        await expect(editor).toBeHidden();
      });
    }

    test("insurance keeps committed values on discard, and saves corrected edits", async ({ page }) => {
      const name = "Juniper Grove Mutual";
      await page.goto("/demo/app/insurance");
      await button(page, "New policy").click();
      const create = page.getByRole("dialog", { name: "New policy" });
      await fits(create);
      await expect(create.locator("details.form-details")).toHaveJSProperty("open", mode === "advanced");
      await button(create, "Costs").click();
      await field(create, "Coverage").fill("100000");
      await button(create, "Save").click();
      await expect(button(create, "Policy")).toHaveAttribute("aria-pressed", "true");
      await field(create, "Insurer").fill(name);
      await field(create, "Policy number").fill("JG-002");
      await button(create, "Save").click();
      await expect(create).toHaveCount(0);
      const row = recordRows(page).filter({ hasText: name }).first();
      await runRowAction(row, "Edit");
      const edit = page.getByRole("dialog", { name: "Edit policy" });
      await field(edit, "Insurer").fill("Uncommitted name");
      await button(edit, "Cancel").click();
      await button(page, "Keep editing").click();
      await expect(field(edit, "Insurer")).toHaveValue("Uncommitted name");
      await button(edit, "Cancel").click();
      await button(page, "Discard").click();
      await expect(edit).toHaveCount(0);
      await runRowAction(row, "Edit");
      await expect(field(edit, "Insurer")).toHaveValue(name);
      await field(edit, "Insurer").fill("Juniper Bay Mutual");
      await button(edit, "Save").click();
      await expect(edit).toHaveCount(0);
      await runRowAction(recordRows(page).filter({ hasText: "Juniper Bay Mutual" }).first(), "Edit");
      await button(edit, "Costs").click();
      await expect(field(edit, "Coverage")).toHaveValue(/^100000(?:\.00)?$/);
      await button(edit, "Cancel").click();
      await expect(edit).toHaveCount(0);
    });

    test("grant creation clears validation on cancel and opens the same editor on edit", async ({ page }) => {
      const name = "East Ridge equipment grant";
      await page.goto("/demo/app/grants");
      const create = page.getByRole("dialog", { name: "New grant" });
      await button(page, "New grant").click();
      await fits(create);
      await button(create, "Save").click();
      await expect(create.getByText("Enter the funder.")).toBeVisible();
      await button(create, "Cancel").click();
      await expect(create).toHaveCount(0);
      await button(page, "New grant").click();
      await expect(field(create, "Title")).toBeVisible();
      await expect(create.locator(".field__error")).toHaveCount(0);
      await field(create, "Title").fill(name);
      await field(create, "Funder").fill("East Ridge Foundation");
      await button(create, "Save").click();
      await expect(create).toHaveCount(0);
      await runRowAction(recordRows(page).filter({ hasText: name }).first(), "Edit");
      const editor = page.locator(".grant-edit-layout");
      await expect(field(editor, "Title")).toHaveValue(name);
      await field(editor, "Title").fill("East Ridge tools grant");
      await button(page, "Save changes").click();
      await expect(page.getByRole("heading", { name: "East Ridge tools grant", exact: true })).toBeVisible();
    });

    test("save and add keeps the claimant and protects the next unsaved claim", async ({ page }) => {
      await page.goto("/demo/app/approvals");
      await button(page, "New claim").click();
      const editor = page.getByRole("dialog", { name: "New expense report" });
      await fits(editor);
      await field(editor, "Claim title").fill("Volunteer refreshments");
      await field(editor, "Claimant").fill("Jordan Chen");
      await field(editor, "Amount").fill("18.75");
      await button(editor, "Save and add another").click();
      await expect(field(editor, "Claim title")).toHaveValue("");
      await expect(field(editor, "Claimant")).toHaveValue("Jordan Chen");
      await field(editor, "Claim title").fill("Unsubmitted claim");
      await button(editor, "Cancel").click();
      await button(page, "Discard").click();
      await expect(editor).toHaveCount(0);
    });

    test("new bill protects draft input and cancels without submitting for approval", async ({ page }) => {
      await page.goto("/demo/app/bills");
      await button(page, "Create bill").first().click();
      const editor = page.getByRole("dialog", { name: "New bill" });
      await fits(editor);
      await field(editor, "Bill #").fill("DEMO-198");
      await button(editor, "Close drawer").click();
      await button(page, "Keep editing").click();
      await expect(field(editor, "Bill #")).toHaveValue("DEMO-198");
      await button(editor, "Cancel").click();
      await button(page, "Discard").click();
      await expect(editor).toHaveCount(0);
    });

    test("invoice saves a one-time customer and line without finalizing", async ({ page }) => {
      await page.goto("/demo/app/invoices");
      await button(page, "New invoice").first().click();
      const actions = page.locator(".invoice-builder__actions");
      await expectSharedRow(actions.locator("button.btn"), 3);
      await expect(button(actions, "Finalize & download")).toBeVisible();
      await button(actions, "More invoice actions").click();
      await expect(page.getByRole("menuitem", { name: "Download draft PDF" })).toBeVisible();
      await page.keyboard.press("Escape");
      const form = page.locator(".invoice-builder__form");
      const customer = "Crystal Ridge Volunteers";
      await form.getByRole("combobox", { name: "Bill to", exact: true }).fill(customer);
      await page.getByRole("option", { name: `Bill “${customer}” once` }).click();
      const item = form.getByPlaceholder("What you're billing for", { exact: true }).first();
      await item.fill("Room rental");
      await form.locator(".line-editor__field--price input").first().fill("80.00");
      await button(page, "Save draft").click();
      // The first demo save loads the local mutation bundle.
      await expect(page).toHaveURL(/builder=(?!new)[^&]+/, { timeout: 45_000 });
      await expect(form.locator(".billto__name")).toHaveText(customer);
      await expect(item).toHaveValue("Room rental");
      await expect(button(page, "Save draft")).toBeEnabled();
    });
  });
}
