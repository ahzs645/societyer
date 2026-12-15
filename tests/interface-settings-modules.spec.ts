import { expect, test } from "@playwright/test";

test("module search finds included pages, clears empty results and preserves choices", async ({ page }) => {
  await page.goto("/demo/app/settings?tab=modules");
  const search = page.getByRole("searchbox", { name: "Search modules" });
  const catalog = page.locator("#settings-modules");
  const switches = catalog.getByRole("switch");
  const external = catalog.getByRole("switch", { name: /^External documents/ });
  await expect(external).toBeEnabled();
  await expect(external).not.toBeChecked();
  const total = await switches.count();
  await search.fill("FINANCE QR labels");
  await expect(switches).toHaveCount(1);
  await expect(switches).toHaveAccessibleName(/^Asset register/);
  await expect(page.getByText(`1 of ${total} modules`, { exact: true })).toBeVisible();

  await search.fill("module-with-no-results");
  await expect(switches).toHaveCount(0);
  await expect(page.getByText(/No matching modules/)).toBeVisible();
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(search).toBeFocused();
  await expect(switches).toHaveCount(total);
  await expect(external).not.toBeChecked();
  expect(await page.locator(".page").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});

test("a disabled page links to the exact switch without enabling it", async ({ page }) => {
  await page.goto("/demo/app/settings?tab=modules");
  const ai = page.locator("#module-aiAgents");
  await expect(ai.getByRole("switch")).toBeEnabled();
  if (await ai.getByRole("switch").isChecked()) {
    await ai.locator("label").click();
    await expect(ai.getByRole("switch")).not.toBeChecked();
    await expect(ai.getByRole("switch")).toBeEnabled();
  }
  await page.goto("/demo/app/ai-agents");
  await page.getByRole("link", { name: "Open module settings" }).click();
  await expect(page).toHaveURL(/settings\?tab=modules#module-aiAgents$/);
  const row = page.locator("#module-aiAgents");
  await expect(row).toBeFocused();
  await expect(row).toBeInViewport({ ratio: 0.8 });
  const toggle = row.getByRole("switch");
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  await page.keyboard.press("Tab");
  await expect(toggle).toBeFocused();

  await page.goBack();
  await expect(page.getByRole("link", { name: "Open module settings" })).toBeVisible();
  await page.evaluate(async () => {
    const actorModule = "/src/hooks/useCurrentUser.ts";
    const { setStoredUserId } = await import(actorModule);
    setStoredUserId("static_user_viewer");
  });
  await expect(page.getByText(/Ask a workspace administrator to enable this module/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Open module settings" })).toHaveCount(0);
});

test.describe("French settings", () => {
  test.use({ locale: "fr-CA" });
  test("module search accepts unaccented French labels and categories", async ({ page }) => {
    await page.goto("/demo/app/settings?tab=modules");
    await page.getByRole("searchbox", { name: "Rechercher un module" }).fill("benevoles mobilisation");
    const results = page.locator("#settings-modules").getByRole("switch");
    await expect(results).toHaveCount(1);
    await expect(results).toHaveAccessibleName(/^Gestion des bénévoles/);
  });
});
