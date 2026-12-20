import { expect, test } from "@playwright/test";
import { closePhoneViewOptions, openPhoneViewOptions } from "./helpers/recordTableToolbar";

for (const mode of ["simple", "advanced"]) {
  test(`${mode} phone lists respect density and keep paging on one row`, async ({ page }) => {
    test.skip((page.viewportSize()?.width ?? Infinity) > 560, "Phone view options");
    await page.addInitScript(value => localStorage.setItem("societyer:interface-mode", value), mode);
    await page.goto("/demo/app/members");
    const list = page.locator(".record-cards").first();
    const first = list.locator(".record-phone-card").first();
    await expect(first).toBeVisible();
    const sheet = await openPhoneViewOptions(page);
    if (!sheet) throw new Error("Missing phone view options");
    await sheet.getByRole("radio", { name: "Comfortable", exact: true }).click();
    await expect(list).toHaveAttribute("data-density", "comfortable");
    const roomy = await first.evaluate(el => el.getBoundingClientRect().height);
    await sheet.getByRole("radio", { name: "Compact", exact: true }).click();
    await expect(list).toHaveAttribute("data-density", "compact");
    const compact = await first.evaluate(el => el.getBoundingClientRect().height);
    expect(compact).toBeGreaterThanOrEqual(44);
    expect(compact).toBeLessThan(roomy);

    await sheet.getByRole("radio", { name: "Pages", exact: true }).click();
    await closePhoneViewOptions(page);
    const pager = page.locator(".record-table__pager");
    const next = pager.getByRole("button", { name: "Next page", exact: true });
    const previous = pager.getByRole("button", { name: "Previous page", exact: true });
    await expect(previous).toBeDisabled();
    await expect(next).toBeEnabled();
    await expect.poll(() => pager.evaluate(el => {
      const range = el.querySelector(".record-table__pager-range")!.getBoundingClientRect();
      return el.scrollWidth <= el.clientWidth + 1 && [...el.querySelectorAll("button")].every(button => {
        const box = button.getBoundingClientRect();
        return box.width >= 44 && box.height >= 40 && range.top >= box.top && range.bottom <= box.bottom;
      });
    })).toBe(true);
    await next.click();
    await expect(pager.locator(".record-table__pager-page")).toContainText("Page 2");
    await expect(previous).toBeEnabled();
    await expect(first).toBeInViewport();
    await expect(list).toHaveAttribute("data-density", "compact");
    await previous.click();
    await expect(pager.locator(".record-table__pager-page")).toContainText("Page 1");
    await expect(first).toBeInViewport();
  });
}
