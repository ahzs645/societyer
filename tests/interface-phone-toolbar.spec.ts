import { expect, test } from "@playwright/test";
import { expectSharedRow } from "./helpers/sharedRow";

for (const mode of ["simple", "advanced"]) {
  test.describe(`${mode} phone table tools`, () => {
    test.beforeEach(async ({ page }) => {
      test.skip((page.viewportSize()?.width ?? Infinity) > 560, "Phone toolbar");
      await page.addInitScript(value => localStorage.setItem("societyer:interface-mode", value), mode);
    });

    test("member search uses the tool row and returns focus on clear", async ({ page }) => {
      await page.goto("/demo/app/members");
      const bar = page.locator(".record-table__toolbar");
      const open = bar.getByRole("button", { name: "Search members", exact: true });
      await open.click();
      const field = bar.getByRole("textbox", { name: "Search members" });
      await expect(field).toBeFocused();
      await field.fill("Avery Santos");
      await field.press("Enter");
      await expect(page.locator(".record-cards__item")).toHaveCount(1);
      await expectSharedRow(bar.locator(".record-table__view-button, .record-table__search, .record-table__toolbar-button:visible"), 4);
      const clear = bar.getByRole("button", { name: "Clear search" });
      await expect.poll(() => clear.evaluate(button => Math.min(button.offsetWidth, button.offsetHeight))).toBeGreaterThanOrEqual(40);
      await clear.click();
      await expect(open).toBeFocused();
      await expect(page.locator(".record-cards__item").nth(1)).toBeVisible();
    });

    test("transaction review count fits between the other choices", async ({ page }) => {
      await page.goto("/demo/app/financials/transactions");
      const choices = page.locator(".txn-quick-filters__review");
      const queue = choices.getByRole("button", { name: /^To review/ });
      await expect(queue.locator(".segmented__count")).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await expect(choices.getByRole("button")).toHaveCount(3);
      await expect.poll(() => queue.evaluate(button => {
        const box = button.getBoundingClientRect();
        const label = button.querySelector(".segmented__label")!.getBoundingClientRect();
        const count = button.querySelector(".segmented__count")!.getBoundingClientRect();
        return Math.min(label.left - box.left, box.right - count.right);
      })).toBeGreaterThanOrEqual(4);
      await choices.getByRole("button", { name: /^All,/ }).click();
      await expect(queue).toHaveAttribute("aria-pressed", "false");
      await queue.click();
      await expect(queue).toHaveAttribute("aria-pressed", "true");
    });

    test("bill status, summary filters and saved views stay accessible", async ({ page }) => {
      await page.goto("/demo/app/bills");
      const bar = page.locator(".record-table__toolbar");
      const status = bar.getByRole("button", { name: /^Bill status, / });
      await expect(status).toHaveAccessibleName(/^Bill status, All/);
      await expectSharedRow(bar.locator(".record-table__view-button, .money-status-filter__picker, .record-table__toolbar-button:visible"), 5);
      await status.click();
      await page.getByRole("option", { name: /^Drafts/ }).click();
      await expect(status).toHaveAccessibleName(/^Bill status, Drafts/);
      await page.getByRole("button", { name: "Show outstanding bills" }).click();
      await expect(status).toHaveAccessibleName(/^Bill status, All/);
      const clear = bar.getByRole("button", { name: "Clear filter: Outstanding" });
      await clear.click();
      await expect(clear).toBeHidden();
      const views = bar.getByRole("button", { name: /^Saved views, / });
      await views.click();
      await expect(views).toHaveAttribute("aria-expanded", "true");
      await page.keyboard.press("Escape");
      await expect(views).toHaveAttribute("aria-expanded", "false");
    });
  });
}
