import { expect, test, type Page } from "@playwright/test";

async function expectContained(page: Page) {
  await expect.poll(() => page.evaluate(() => [
    document.documentElement,
    ...document.querySelectorAll<HTMLElement>(".page, .lkcr, .lkse, .lkcr-sidebar, .lkcr-detail"),
  ].filter((node) => node.clientWidth && node.scrollWidth > node.clientWidth + 2)
    .map((node) => node.className || "html"))).toEqual([]);
}

test("contract review keeps the agreement in reach and can compare a local sample", async ({ page }) => {
  await page.goto("/demo/app/agreements/static_agreement_lease");
  const documents = page.getByRole("region", { name: "Documents", exact: true });
  await documents.getByRole("link", { name: "Contract review" }).click();
  await expect(page.getByRole("heading", { name: "Contract review", level: 1 })).toBeVisible();
  const back = page.getByRole("link", { name: "Back to agreement", exact: true });
  await expect(back).toHaveAttribute("href", "/demo/app/agreements/static_agreement_lease");
  const review = page.getByRole("region", { name: "Contract review", exact: true });
  const jurisdiction = review.getByRole("button", { name: /Document jurisdiction/ });
  await jurisdiction.click();
  await page.getByRole("option", { name: "Canada (federal)", exact: true }).click();
  await expect(jurisdiction).toHaveText("Canada (federal)");
  await review.getByRole("button", { name: "Load sample contract" }).click();
  await expect(review.getByLabel("Reviewer note")).toBeVisible();
  await expect(jurisdiction).toHaveText("British Columbia");
  await expectContained(page);
  await review.getByRole("button", { name: "Compare", exact: true }).click();
  await expect(review.getByRole("list", { name: "Changed paragraphs" })).toBeVisible();
  await expectContained(page);
  await back.click();
  await expect(documents).toBeVisible();
});

test("the agreements register keeps the review label and count filters usable", async ({ page }) => {
  await page.goto("/demo/app/agreements");
  const review = page.getByRole("main").getByRole("link", { name: "Contract review", exact: true });
  await expect(review).toBeVisible();
  expect(await review.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThan(0);
  const active = page.getByRole("button", { name: "Active: 2", exact: true });
  await active.click();
  await expect(page).toHaveURL(/agreements\?filter=active$/);
  await expect(page.getByText("Filtered to active agreements")).toBeVisible();
  await expect(page.getByText("Print services agreement", { exact: true })).toHaveCount(0);
  await expectContained(page);
  await active.click();
  await expect(page.getByText("Print services agreement", { exact: true }).first()).toBeVisible();
});

test("board evidence and comparison share one title and preserve the review while folded", async ({ page }) => {
  await page.goto("/demo/app/motions/site-evidence");
  const compare = page.getByText("Review site evidence", { exact: true });
  const site = page.getByRole("region", { name: "Site evidence review" });
  await expect(compare).toBeVisible();
  await expect(site).toBeHidden();
  await compare.click();
  await expect(site).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Download board evidence" })).toBeDisabled();
  const input = site.getByLabel("Current GIS evidence", { exact: true });
  await input.setInputFiles({ name: "invalid.json", mimeType: "application/json", buffer: Buffer.from("{}") });
  await expect(site.getByRole("alert")).toBeVisible();
  await compare.click();
  await compare.click();
  await expect(site.getByRole("alert")).toBeVisible();
  await expectContained(page);
});

test("the dashboard honours the chosen top row after a reload", async ({ page }) => {
  await page.goto("/demo/app");
  await page.locator("[data-dashboard-customize]").click();
  const drawer = page.getByRole("dialog", { name: "Customize dashboard" });
  await drawer.getByRole("button", { name: "Move Key numbers up" }).click();
  await drawer.getByRole("button", { name: "Done" }).click();
  await expect(drawer).toBeHidden();
  const top = page.locator(".dashboard-grid > [data-dashboard-module]").first();
  await expect(top).toHaveAttribute("data-dashboard-module", "stats");
  await page.reload();
  await expect(top).toHaveAttribute("data-dashboard-module", "stats");
});

test("phone workflow steps move focus to the selected setup panel", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Only phones replace the canvas with a list");
  await page.goto("/demo/app/workflows/static_workflow_unbc");
  const step = page.getByRole("list", { name: "Workflow steps" }).getByRole("button").nth(1);
  const label = await step.locator("strong").innerText();
  await step.tap();
  const heading = page.locator("#workflow-step-setup h2");
  await expect(heading).toHaveText(label);
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
});

test("new reports and ledger entries require a choice when several grants exist", async ({ page }) => {
  await page.goto("/demo/app/grants");
  await expect(page.getByText("Youth resilience grant", { exact: true }).first()).toBeVisible();
  await expectContained(page);
  for (const [action, title] of [["New report", "New report"], ["Ledger entry", "New ledger entry"]]) {
    await page.locator(".page__actions").getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: action, exact: true }).click();
    const form = page.getByRole("dialog", { name: title });
    await expect(form.getByText("Choose a grant", { exact: true })).toBeVisible();
    await form.getByRole("button", { name: "Save", exact: true }).click();
    await expect(form.getByText("Choose a grant.", { exact: true })).toBeVisible();
    await form.getByRole("button", { name: "Cancel" }).click();
    await expect(form).toBeHidden();
  }
});
