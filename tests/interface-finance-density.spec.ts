import { expect, test } from "@playwright/test";

test("the balance sheet keeps the latest total and the chart table within reach", async ({ page, isMobile }) => {
  await page.goto("/demo/app/financials/reports");
  const charts = page.locator(".books-report-charts");
  if (isMobile) {
    await expect(charts.locator("summary")).toContainText("$");
    await expect(charts.locator(".chart-card")).toHaveCount(0);
    await charts.locator("summary").click();
  } else {
    await expect(charts.locator(".books-report-charts__stat")).toContainText("$");
  }
  await charts.getByRole("button", { name: "View as table" }).click();
  await expect(charts.getByRole("table", { name: "Working capital" })).toBeVisible();
});

test("grant funds can be checked by grant without leaving the register", async ({ page }) => {
  await page.goto("/demo/app/grants");
  const funds = page.locator(".grant-funding-summary");
  await expect(funds.locator("summary")).toContainText("remaining");
  await funds.locator("summary").click();
  await funds.getByRole("button", { name: "View as table" }).click();
  await expect(funds.getByRole("table", { name: "Grant funds by grant" })).toBeVisible();
});

test("payroll settings fit narrow windows even with a mouse", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Exercises a fine pointer in a narrow window");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/demo/app/payroll/calculator");
  const link = page.getByRole("link", { name: "Payroll account and provider settings" });
  await expect(link).toBeVisible();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => link.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
});
