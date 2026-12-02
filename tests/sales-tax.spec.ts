import { expect, test, type Page } from "@playwright/test";

async function fitsViewport(page: Page) {
  const size = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
    page: document.querySelector(".sales-tax-page")?.scrollWidth,
    pageWidth: document.querySelector(".sales-tax-page")?.clientWidth,
  }));
  expect(size.document).toBeLessThanOrEqual(size.viewport + 2);
  expect(size.page).toBeLessThanOrEqual((size.pageWidth ?? 0) + 2);
}

test("sales tax settings, returns and filing history work in a local workspace", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date("2026-12-01T20:00:00Z"));
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/app/financials/accounting", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Sales tax", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Sales tax", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("group", { name: "Registered for GST/HST", exact: true }).getByText("Yes", { exact: true }).click();
  await page.getByRole("group", { name: "Registered to collect B.C. PST", exact: true }).getByText("Yes", { exact: true }).click();
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Sales tax settings saved")).toBeVisible();

  await page.getByRole("button", { name: "GST/HST return", exact: true }).click();
  await expect(page.getByRole("table").getByRole("row", { name: /^106 / })).toBeVisible();
  await fitsViewport(page);
  await page.getByText("Enter adjustments", { exact: true }).click();
  await page.getByRole("textbox", { name: "Adjustment amount for 104", exact: true }).fill("25.00");
  await expect(page.getByRole("table").getByRole("row", { name: /^104 / })).toContainText("$25.00");
  await page.getByRole("textbox", { name: "Supporting note for 104", exact: true }).fill("Test adjustment");
  await page.getByRole("button", { name: "Mark as filed" }).click();
  let drawer = page.getByRole("dialog", { name: "Mark as filed" });
  await drawer.getByRole("textbox", { name: "Reference" }).fill("LOCAL-GST-01");
  await drawer.getByRole("button", { name: "Mark as filed" }).click();
  await expect(page.getByText("Filing recorded")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Filing history" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("table").getByRole("row", { name: /^104 / })).toContainText("$25.00");
  await expect(page.getByText("The current books differ from the filed figures shown below.")).toHaveCount(0);
  await page.getByRole("button", { name: "Reopen worksheet" }).click();
  drawer = page.getByRole("dialog", { name: "Reopen worksheet" });
  await drawer.getByRole("textbox", { name: "Reason for reopening" }).fill("Local test correction");
  await drawer.getByRole("button", { name: "Reopen worksheet" }).click();
  await expect(page.getByText("Worksheet reopened")).toBeVisible();

  await page.getByRole("button", { name: "B.C. PST return", exact: true }).click();
  await expect(page.getByRole("table").getByRole("row", { name: /^H / })).toBeVisible();
  await expect(page.getByRole("table").getByRole("row", { name: /^I / })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Include commission", exact: false })).not.toBeChecked();
  await fitsViewport(page);

  await page.getByRole("button", { name: "GST66 rebate", exact: true }).click();
  await expect(page.getByRole("heading", { name: "GST66 worksheet" })).toBeVisible();
  await expect(page.getByText("This worksheet covers the federal rebate", { exact: false })).toBeVisible();
  await fitsViewport(page);
  await page.screenshot({ path: testInfo.outputPath("gst66.png") });
  expect(errors).toEqual([]);
});
