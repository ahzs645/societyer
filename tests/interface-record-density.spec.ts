import { expect, test } from "@playwright/test";

test("requests show personal details only after the reviewer opens the request", async ({ page, isMobile }) => {
  await page.goto("/demo/app/employees");
  const queue = page.getByRole("region", { name: "Requests from employees" });
  await expect(queue.getByText("Home address", { exact: true })).toBeVisible();
  await expect(queue).not.toContainText("Fern Street");
  if (isMobile) await queue.getByRole("button", { name: /Avery Santos/ }).tap();
  else await queue.getByText("Avery Santos", { exact: true }).click();
  const request = page.getByRole("list", { name: "Waiting for approval" }).getByRole("listitem").filter({ hasText: "Home address" });
  await expect(request).toContainText("Fern Street");
  await expect(request).toBeFocused();
  await expect(request.locator(".employee-request__detail")).toBeInViewport();
});

test("empty registers give space to signing authorities and keep setup links", async ({ page }) => {
  await page.goto("/demo/app/governance-registers");
  const fold = page.locator("details.register-empty").filter({ hasText: "People and director timeline" });
  await expect(fold.locator("summary")).toContainText("No records");
  await expect(page.getByText("Jordan Lee", { exact: true }).first()).toBeInViewport();
  const directors = fold.getByRole("link", { name: "Directors", exact: true });
  await expect(directors).toBeHidden();
  await fold.locator("summary").click();
  await expect(directors).toHaveAttribute("href", "/demo/app/directors");
});

test("a record preview names its destination and opens the full agreement", async ({ page, hasTouch }) => {
  await page.goto("/demo/app/agreements?record=static_agreement_lease");
  const panel = page.locator(".record-side-panel");
  const open = panel.getByRole("button", { name: "Open agreement", exact: true });
  await expect(open).toBeVisible();
  await expect(panel.getByText("$21,600.00", { exact: true })).toBeVisible();
  if (hasTouch) await expect(open.locator("kbd")).toBeHidden();
  await expect(panel.getByText("General", { exact: true })).toHaveCount(0);
  await expect(panel.locator(".record-side-panel__empty-fields")).toHaveCount(0);
  await open.click();
  await expect(page.getByRole("heading", { name: "Community hall lease", level: 1 })).toBeVisible();
});

test("a document preview can reveal optional empty fields", async ({ page }) => {
  await page.goto("/demo/app/documents?record=static_document_needs_presentation");
  const panel = page.locator(".record-side-panel");
  await expect(panel.getByText("Approved", { exact: true })).toBeVisible();
  const fold = panel.locator(".record-side-panel__empty-fields");
  await expect(fold.locator("summary")).toHaveText(/\d+ empty field/);
  const field = fold.locator(".record-side-panel__field").first();
  await expect(field).toBeHidden();
  await fold.locator("summary").click();
  await expect(field).toBeVisible();
  await fold.locator("summary").click();
  await expect(field).toBeHidden();
});

test("phone evidence keeps the decision and opens the labelled supporting facts", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Desktop retains the complete register columns");
  await page.goto("/demo/app/business-records");
  const card = page.locator(".business-record-summary").filter({ hasText: "Priya Sharma" }).first();
  await expect(card.locator(".record-phone-card")).toContainText("Given");
  await expect(card.locator(".record-phone-card")).toContainText("Awaiting review");
  await expect(card.locator("dl")).toBeHidden();
  await card.locator("summary").tap();
  await expect(card.locator("dl")).toContainText("Written consent");
  await expect(card.locator("dl")).toBeVisible();
  expect(await page.locator(".page").first().evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(2);
});
