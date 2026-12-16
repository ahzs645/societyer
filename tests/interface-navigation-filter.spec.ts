import { expect, test, type Page } from "@playwright/test";

async function openNavigation(page: Page) {
  if (page.viewportSize()!.width <= 980) {
    await page.locator(".bottom-nav").getByRole("button", { name: "More", exact: true }).click();
    await expect(page.locator('aside.sidebar[role="dialog"]')).toBeVisible();
  }
  const nav = page.locator(".sidebar__nav");
  const filter = nav.getByRole("textbox", { name: /Filter navigation/ });
  await expect(filter).toBeInViewport();
  return { nav, filter, links: nav.locator(".sidebar__tree").getByRole("link") };
}

test("finds pinned pages and cross-area matches without changing the saved browse tree", async ({ page }) => {
  await page.goto("/demo/app");
  await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
  const { nav, filter, links } = await openNavigation(page);
  const areas = page.getByRole("radiogroup", { name: "Workspace area" });
  await areas.getByRole("radio", { name: "Governance" }).click();

  await filter.fill("Dashboard");
  await expect(links).toHaveCount(1);
  await expect(links).toHaveAttribute("href", "/demo/app");
  await expect(nav.getByRole("status")).toHaveText("1 result · All areas");
  await filter.press("Escape");
  await expect(filter).toBeFocused();
  await expect(filter).toHaveValue("");
  await expect(areas.getByRole("radio", { name: "Governance" })).toHaveAttribute("aria-checked", "true");
  await expect(links.filter({ hasText: "Reconciliation" })).toHaveCount(0);

  await filter.fill("banking   recon");
  await expect(links).toHaveCount(1);
  await expect(links).toHaveText("Reconciliation");
  await filter.press("ArrowDown");
  await expect(links).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(filter).toBeFocused();
  await filter.press("Enter");
  await expect(page).toHaveURL(/\/demo\/app\/reconciliation$/);
  if (page.viewportSize()!.width <= 980) {
    await expect(page.locator('aside.sidebar[role="dialog"]')).toHaveCount(0);
    await openNavigation(page);
  }
  await expect(filter).toHaveValue("");
  await expect(areas.getByRole("radio", { name: "Finance" })).toHaveAttribute("aria-checked", "true");
});

test("search keeps the filter reachable, offers only destinations and recovers from no results", async ({ page, hasTouch }) => {
  await page.goto("/demo/app");
  await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
  const { nav, filter, links } = await openNavigation(page);
  await nav.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect(filter).toBeInViewport();

  await filter.fill("meetings");
  await expect(nav.locator(".sidebar__group-toggle")).toHaveCount(0);
  await expect(links.nth(1)).toBeVisible();
  await filter.press("Enter");
  await expect(links.first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(links.nth(1)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(filter).toBeFocused();
  await expect(nav.getByRole("button", { name: "Meetings", exact: true })).toHaveAttribute("aria-expanded", "false");

  await filter.fill("no-menu-result-715");
  await expect(nav.getByRole("status")).toHaveText("No matching pages");
  await filter.press("ArrowDown");
  await expect(filter).toBeFocused();
  const clear = nav.getByRole("button", { name: "Clear", exact: true });
  if (hasTouch) await clear.tap();
  else await clear.click();
  await expect(filter).toBeFocused();
  await expect(filter).toHaveValue("");
  if (page.viewportSize()!.width <= 980) {
    await filter.press("Escape");
    await expect(page.locator('aside.sidebar[role="dialog"]')).toHaveCount(0);
  }
});
