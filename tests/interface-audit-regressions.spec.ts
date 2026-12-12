import { expect, test } from "@playwright/test";
import { pinnedRowActions } from "./helpers/rowActions";

test.describe("phone registers", () => {
  test.beforeEach(async ({}, info) => {
    test.skip(!["phone", "narrow-phone"].includes(info.project.name), "Phone layout");
  });

  for (const [route, actions] of [
    ["attestations", ["Sign"]],
    ["pipa-training", ["Delete training record"]],
    ["court-orders", ["Delete court order"]],
    ["proxies", ["Revoke", "Delete proxy"]],
    ["financials/wave/account/static_wave_account_operating", ["Open"]],
  ] as const) {
    test(`${route} keeps row actions and the final column reachable`, async ({ page }) => {
      test.setTimeout(75_000);
      await page.goto(`/demo/app/${route}`);
      const row = page.locator(".record-table__row").first();
      const menu = pinnedRowActions(row);
      await expect(menu).toBeVisible();
      const frame = page.locator('[data-row-actions="pinned"]').filter({ has: row }).first();
      const scroll = frame.locator(".record-table__scroll, .record-table__virtuoso").first();
      const identifier = row.locator("td").first();
      const name = await identifier.innerText();
      expect(name.trim()).toBeTruthy();
      expect(await scroll.evaluate(el => el.scrollLeft)).toBe(0);
      const bounds = (await scroll.boundingBox())!;
      const button = (await menu.boundingBox())!;
      expect(button.x + button.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
      expect(button.x).toBeGreaterThan(bounds.x);
      for (const action of actions) {
        await menu.tap();
        const item = page.getByRole("menuitem", { name: action, exact: true });
        await expect(item).toBeVisible();
        await item.tap();
        const title = action === "Sign" ? /Annual attestation/ : action === "Open" ? name.trim() : action === "Revoke" ? "Revoke proxy?" : `${action}?`;
        const dialog = page.getByRole("dialog", { name: title });
        await expect(dialog).toBeVisible();
        if (action === "Sign" || action === "Open") await page.keyboard.press("Escape");
        else await dialog.getByRole("button", { name: "Cancel", exact: true }).tap();
        await expect(dialog).toBeHidden();
        await expect.poll(() => identifier.innerText()).toBe(name);
      }

      const switchColumns = frame.getByRole("button", { name: "Switch between first and last columns" });
      if (await scroll.evaluate(el => el.scrollWidth > el.clientWidth + 1)) {
        await switchColumns.tap();
        await expect.poll(() => scroll.evaluate(el => el.scrollWidth - el.clientWidth - el.scrollLeft)).toBeLessThan(2);
      }
      await expect.poll(() => identifier.innerText()).toBe(name);
      expect(Math.abs((await identifier.boundingBox())!.x - bounds.x)).toBeLessThan(3);
      const last = frame.locator(".record-table__header-menu-trigger").last();
      const end = (await last.boundingBox())!;
      expect(end.x + end.width).toBeLessThanOrEqual(button.x + 1);
      await last.tap();
      await expect(last).toHaveAttribute("aria-expanded", "true");
      await expect(page.getByRole("group", { name: /^Sort by / })).toBeVisible();
      await page.keyboard.press("Escape");
      if (await switchColumns.isVisible()) {
        await switchColumns.tap();
        await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBe(0);
      }
    });
  }

  test("Members search opens with focus and clearing restores the list", async ({ page }) => {
    await page.goto("/demo/app/members");
    const toolbar = page.locator(".record-table__toolbar");
    await toolbar.getByRole("button", { name: "Search members", exact: true }).tap();
    const search = toolbar.getByRole("textbox", { name: "Search members" });
    await expect(search).toBeFocused();
    await search.fill("Avery Santos");
    await search.press("Enter");
    const cards = page.locator(".record-cards__item");
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText("Avery Santos");
    await toolbar.getByRole("button", { name: "Clear search" }).tap();
    await expect(search).toBeHidden();
    await expect(cards.nth(1)).toBeVisible();
  });

  for (const route of ["template-engine", "formation-maintenance"]) {
    test(`${route} opens one empty section at a time`, async ({ page }) => {
      await page.goto(`/demo/app/${route}`);
      const folds = page.locator(".mobile-fold");
      const expanded = page.locator(".mobile-fold[open]");
      await expect(expanded).toHaveCount(1);
      await expect(folds.first().locator(".record-table__toolbar")).toBeVisible();
      await folds.nth(1).locator("summary").tap();
      await expect(folds.nth(1).locator(".record-table__toolbar")).toBeVisible();
      await expect(expanded).toHaveCount(1);
      await expect(folds.first().locator(".record-table__toolbar")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "New", exact: true })).toBeVisible();
    });
  }

  test("continuity cells have space for a tap and open the selected evidence", async ({ page }) => {
    await page.goto("/demo/app/coverage");
    const cells = page.locator("button.continuity-cell");
    await expect(cells.last()).toBeVisible();
    expect(await cells.evaluateAll(els => els.every(el => el.offsetWidth >= 36 && el.offsetHeight >= 36))).toBe(true);
    await cells.last().tap();
    await expect(page.getByRole("dialog")).toBeVisible();
  });
});

test("phone header actions clear every title line with both motion preferences", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "Runs at three phone widths");
  test.setTimeout(125_000);
  for (const reducedMotion of ["reduce", "no-preference"] as const) {
    await page.emulateMedia({ reducedMotion });
    for (const route of ["meetings", "spend-budgets", "intake", "approvals"]) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/demo/app/${route}`);
      const header = page.locator(".page__header[data-actions-fit]").first();
      await expect(header.locator(".page__actions :is(button, a)").first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      for (const width of [390, 360, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await expect.poll(() => header.evaluate(el => {
          const range = document.createRange();
          range.selectNodeContents(el.querySelector(".page__title-text")!);
          const lines = Array.from(range.getClientRects());
          const actions = Array.from(el.querySelectorAll(".page__actions :is(button, a)"));
          return actions.filter(action => {
            const box = action.getBoundingClientRect();
            return box.width && (box.left < 0 || box.right > innerWidth || lines.some(line =>
              box.left < line.right && box.right > line.left && box.top < line.bottom && box.bottom > line.top));
          }).map(action => action.textContent);
        }), { message: `${route} at ${width}px with ${reducedMotion}` }).toEqual([]);
      }
    }
  }
});
