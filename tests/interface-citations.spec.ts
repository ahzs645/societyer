import { expect, test } from "@playwright/test";

test("a citation opens locally and keeps the publisher link, focus and dismissal controls accessible", async ({ page, hasTouch }) => {
  await page.goto("/demo/app/compliance-obligations");
  const obligation = page.locator('[role="listitem"], [role="row"], tr').filter({ hasText: "Calendar-year AGM deadline" });
  const badge = obligation.getByRole("button", { name: /Societies Act.*71/ });
  const dialog = page.getByRole("dialog", { name: /Citation: Societies Act.*71/ });
  const close = dialog.getByRole("button", { name: "Close citation" });
  const source = dialog.getByRole("link", { name: "Open source" });
  await expect(badge).toBeVisible();
  const card = obligation.locator(".record-phone-card");
  if (await card.count()) {
    expect(await card.locator(".record-phone-card__title, .record-phone-card__meta, .record-phone-card__badge > *")
      .evaluateAll(items => items.every(item => item.scrollWidth <= item.clientWidth + 1 && item.scrollHeight <= item.clientHeight + 1))).toBe(true);
  }
  if (hasTouch) await badge.tap();
  else await badge.click();
  await expect(dialog).toBeVisible();
  await expect(badge).toHaveAttribute("aria-expanded", "true");
  await expect(source).toHaveAttribute("href", /bclaws\.gov\.bc\.ca\/.*#section71$/);
  await expect(source).toHaveAttribute("target", "_blank");
  expect(page.context().pages()).toHaveLength(1);
  await expect.poll(() => dialog.evaluate((panel) => {
    const rect = panel.getBoundingClientRect();
    return rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth + 1 && rect.bottom <= innerHeight + 1
      && panel.scrollWidth <= panel.clientWidth + 1;
  })).toBe(true);
  if (hasTouch) await close.tap();
  else await close.click();
  await expect(dialog).toBeHidden();
  await expect(badge).toBeFocused();
  await badge.press("Enter");
  await expect(close).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(source).toBeFocused();
  await page.keyboard.press("Tab");
  const copy = dialog.getByRole("button", { name: "Copy highlight link to clipboard" });
  await expect(copy).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("button", { name: "Highlight link copied to clipboard" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(badge).toBeFocused();
  await expect(badge).toHaveAttribute("aria-expanded", "false");
  await badge.press("Space");
  await expect(dialog).toBeVisible();
  if (hasTouch) await page.touchscreen.tap(2, 2);
  else await page.mouse.click(2, 2);
  await expect(dialog).toBeHidden();
});
