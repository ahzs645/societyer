import { expect, test } from "@playwright/test";

for (const mode of ["simple", "advanced"]) {
  test(`${mode} phone invoices keep help available and show the full amount and status`, async ({ page }) => {
    test.skip((page.viewportSize()?.width ?? Infinity) > 560, "Phone invoice cards");
    await page.addInitScript(value => localStorage.setItem("societyer:interface-mode", value), mode);
    await page.goto("/demo/app/invoices");
    const header = page.locator(".page__header");
    const help = header.getByRole("button", { name: "About Invoices" });
    await expect(help).toBeVisible();
    await expect(header.locator(".page__subtitle--description")).toHaveCount(0);
    await help.click();
    const about = page.getByRole("dialog", { name: "About Invoices" });
    await expect(about).toContainText("track what's owed");
    await page.keyboard.press("Escape");
    await expect(about).toBeHidden();

    // WebKit can apply a title's line clamp to the entire nested flex row.
    // A clipped amount or badge still counts as visible to Playwright.
    const rows = page.locator(".record-phone-card__title > .bill-card__head");
    await expect(rows.first().locator(".money")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await expect.poll(() => rows.evaluateAll(heads => heads.length > 0 && heads.every(head => {
      const title = head.parentElement!.getBoundingClientRect();
      const fields = [...head.querySelectorAll<HTMLElement>(":scope > :not(.bill-card__vendor)")];
      return fields.length >= 2 && fields.every(field => {
        const rect = field.getBoundingClientRect();
        return rect.width > 0 && rect.right <= title.right + 1 && rect.left >= title.left - 1
          && rect.bottom <= title.bottom + 1 && field.scrollWidth <= field.clientWidth + 1;
      });
    }))).toBe(true);
  });
}
