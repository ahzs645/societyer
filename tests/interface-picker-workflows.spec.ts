import { expect, test } from "@playwright/test";

for (const mode of ["simple", "advanced"]) {
  test.describe(`${mode} pickers`, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(view => localStorage.setItem("societyer:interface-mode", view), mode);
    });

    test("search and keyboard selection inside Add member return to the form", async ({ page }) => {
      await page.goto("/demo/app/members");
      await page.getByRole("button", { name: "New member", exact: true }).click();
      const drawer = page.getByRole("dialog", { name: "Add member", exact: true });
      const province = drawer.getByLabel("Province / state", { exact: true });
      await province.click();
      const list = page.getByRole("listbox", { name: "Province / state" });
      const search = page.getByRole("textbox", { name: "Search Province / state" });
      await expect(list).toBeVisible();
      if (page.viewportSize()!.width <= 560) await expect(list).toBeFocused();
      else await expect(search).toBeFocused();
      await search.fill("scot");
      const result = list.getByRole("option", { name: "Nova Scotia", exact: true });
      await expect(result).toBeVisible();
      await expect(search).toHaveAttribute("aria-activedescendant", (await result.getAttribute("id"))!);
      await search.press("Enter");
      await expect(province).toContainText("Nova Scotia");
      await expect(province).toBeFocused();

      const status = drawer.getByLabel("Status", { exact: true });
      await status.press("ArrowDown");
      const choices = page.getByRole("listbox", { name: "Status", exact: true });
      await expect(choices).toBeFocused();
      await choices.press("ArrowDown");
      await choices.press("Escape");
      await expect(status).toBeFocused();
      await expect(status).toContainText("Active");

      // A short landscape viewport used to leave the footer below the window.
      if (page.viewportSize()!.width > 760) await page.setViewportSize({ width: 1024, height: 315 });
      const joined = drawer.getByLabel("Joined", { exact: true });
      await expect.poll(() => joined.evaluate(button => {
        const field = button.closest(".field")!;
        return Math.abs(field.clientWidth - button.clientWidth) <= 2;
      })).toBe(true);
      await joined.click();
      const calendar = page.locator(".calendar");
      await expect(calendar).toBeVisible();
      await expect.poll(() => calendar.evaluate(node => {
        const box = node.getBoundingClientRect();
        return box.top >= 0 && box.bottom <= innerHeight + 1 && box.right <= innerWidth + 1 && box.left >= 0;
      })).toBe(true);
      const typed = calendar.getByLabel("Type a date");
      await typed.fill("2026-02-30");
      await typed.press("Enter");
      await expect(calendar.getByRole("alert")).toBeVisible();
      await typed.fill("2026-02-16");
      await typed.press("Enter");
      await expect(joined).toContainText("2026");
      await expect(joined).toBeFocused();
      await expect(drawer).toBeVisible();
    });

    test("policy picks survive search, multiple choices and reopening", async ({ page, hasTouch }) => {
      await page.goto("/demo/app/policies");
      await page.getByRole("button", { name: "New policy", exact: true }).click();
      const drawer = page.getByRole("dialog", { name: "New policy", exact: true });
      const field = drawer.getByLabel("Jurisdictions", { exact: true });
      await field.click();
      const list = page.getByRole("listbox", { name: "Jurisdictions", exact: true });
      await expect(list).toHaveAttribute("aria-multiselectable", "true");
      const option = (name: string) => list.getByRole("option", { name, exact: true });
      await expect(option("British Columbia")).toHaveAttribute("aria-selected", "true");
      const search = page.getByRole("textbox", { name: "Search Jurisdictions" });
      await search.fill("ontario");
      const ontario = option("Ontario");
      if (hasTouch) await ontario.tap();
      else await ontario.click();
      await expect(ontario).toHaveAttribute("aria-selected", "true");
      await search.fill("alberta");
      await search.press("Enter");
      await expect(option("Alberta")).toHaveAttribute("aria-selected", "true");
      await search.fill("");
      const done = page.getByRole("button", { name: "Done (3)", exact: true });
      // The list scrolls, and the footer keeps the same height as other actions.
      await expect.poll(() => done.evaluate(button => button.offsetHeight >=
        parseFloat(getComputedStyle(button).getPropertyValue("--control-h-action")))).toBe(true);
      await done.click();
      await expect(field).toBeFocused();
      await expect(field).toContainText("3 selected");
      await field.click();
      for (const name of ["Alberta", "Ontario", "British Columbia"]) {
        await expect(option(name)).toHaveAttribute("aria-selected", "true");
      }
      await option("Ontario").click();
      await page.keyboard.press("Escape");
      await expect(field).toContainText("2 selected");
      await expect(drawer).toBeVisible();
    });

    test("meeting row actions support the keyboard and escape without losing the list", async ({ page }) => {
      await page.goto("/demo/app/meetings");
      const phone = page.viewportSize()!.width <= 560;
      const trigger = page.locator(".record-phone-card__actions-button:visible, .record-table__row-actions-more:visible").first();
      if (phone) {
        await trigger.press("ArrowUp");
      } else {
        await page.locator(".record-table__cell").first().click({ button: "right" });
      }
      const menu = page.getByRole("menu");
      await expect(menu).toBeVisible();
      const actions = menu.getByRole("menuitem");
      await expect(phone ? actions.last() : actions.first()).toBeFocused();
      await page.keyboard.press("End");
      await expect(actions.last()).toBeFocused();
      await page.keyboard.press("Home");
      await expect(actions.first()).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      if (phone) await expect(trigger).toBeFocused();
      await expect(page.getByRole("heading", { name: "Meetings", exact: true })).toBeVisible();
    });
  });
}
