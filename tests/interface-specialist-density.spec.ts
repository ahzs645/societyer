import { expect, test } from "@playwright/test";

test("connectors can be reviewed before setup without searching through planned providers", async ({ page }) => {
  await page.goto("/demo/app/integrations");
  const planned = page.locator(".integration-disclosure").filter({ hasText: "Google Calendar" });
  await expect(page.getByRole("button", { name: /Paperless-ngx/ })).toBeVisible();
  await expect(planned.getByText("Google Calendar", { exact: true })).toBeHidden();
  await planned.locator("summary").click();
  await planned.getByRole("button", { name: /Google Calendar/ }).click();
  const dialog = page.getByRole("dialog", { name: "Google Calendar" });
  await expect(dialog.getByText("GOOGLE_CLIENT_ID", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("checkbox")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Coming soon" })).toBeDisabled();
  await expect(dialog.getByText("calendar:incremental_sync", { exact: true })).toBeHidden();
  await dialog.getByText("Permissions and activity log", { exact: true }).click();
  await expect(dialog.getByText("calendar:incremental_sync", { exact: true })).toBeVisible();
  await expect(dialog.getByText("calendar.eventCreated", { exact: true })).toBeVisible();
  expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(2);
});

test("policies keep overdue review dates visible and avoid duplicate document descriptions", async ({ page, isMobile }) => {
  await page.goto("/demo/app/policies");
  if (isMobile) {
    const card = page.locator(".record-phone-card").filter({ hasText: "Privacy & PIPA" });
    const review = card.locator(".record-phone-card__meta").first();
    await expect(review).toContainText(/Review Jun 25, 2026.*Overdue/);
    expect(await review.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    await expect(card).toContainText("POL-001");
  } else {
    const row = page.locator("tr.record-table__row").filter({ hasText: "Privacy & PIPA" });
    await expect(row.getByText("PIPA privacy policy", { exact: true })).toHaveCount(1);
    await expect(row.getByText("DOCX · PDF", { exact: true })).toBeVisible();
    await expect(row).not.toContainText("0 versions");
  }
});

test("asset purchase links stay accessible and equipment omits irrelevant stock quantities", async ({ page, isMobile }) => {
  if (isMobile) {
    await page.goto("/demo/app/assets");
    const card = page.locator(".asset-mobile-card").filter({ hasText: "Epson community projector" });
    const receipt = card.getByText("Receipt - Epson community projector", { exact: true });
    await expect(card.getByText("EP-DEMO-4421")).toBeVisible();
    await expect(receipt).toBeHidden();
    await card.getByText("Purchase records", { exact: true }).click();
    await expect(receipt).toBeVisible();
  }
  await page.goto("/demo/app/assets/static_asset_projector");
  await expect(page.getByText("EP-DEMO-4421")).toBeVisible();
  await expect(page.getByText("Quantity on hand", { exact: true })).toHaveCount(0);
});

test("insurance shows policy identity, coverage and renewal without blank review cards", async ({ page, isMobile }) => {
  await page.goto("/demo/app/insurance/static_insurance_do");
  if (isMobile) {
    await expect(page.locator(".insurance-policy-reference")).toBeVisible();
    await expect(page.locator(".insurance-policy-reference")).toContainText("DO-4471-26");
  }
  const insights = page.locator(".insurance-insights");
  await expect(insights.getByText("$2,000,000", { exact: true })).toBeVisible();
  await expect(insights.getByText("Aug 31, 2026", { exact: true })).toBeVisible();
  await expect(insights).not.toContainText("No open checks");
  await expect(insights).not.toContainText("None captured");
});
