import { expect, test, type Page } from "@playwright/test";

async function chooseView(page: Page, name: "Simple" | "Advanced") {
  const more = page.locator(".bottom-nav").getByText("More", { exact: true });
  const drawer = await more.isVisible();
  if (drawer) await more.click();
  await page.getByRole("group", { name: "Interface view" }).getByRole("button", { name }).click();
  if (drawer) await page.keyboard.press("Escape");
}

test("task scope survives switching views", async ({ page }) => {
  // Phones always use the task sheet, even in Advanced view.
  const phone = page.viewportSize()!.width <= 760;
  await page.goto("/demo/app/tasks");
  const summary = page.getByRole("button", { name: /^Task view:/ });
  await summary.click();
  const noOwner = page.getByRole("group", { name: "Show tasks" }).getByRole("button", { name: /^No owner/ });
  await noOwner.click();
  await page.keyboard.press("Escape");
  await expect(summary).toHaveAccessibleName(/No owner/);
  await chooseView(page, "Advanced");
  if (phone) await summary.click();
  await expect(noOwner).toHaveAttribute("aria-pressed", "true");
  if (phone) await page.keyboard.press("Escape");
  await chooseView(page, "Simple");
  await expect(summary).toHaveAccessibleName(/No owner/);
});

test("billing keeps secondary destinations accessible in both views", async ({ page }) => {
  await page.goto("/demo/app/invoices");
  const mobile = page.viewportSize()!.width <= 760;
  const section = page.getByRole("button", { name: mobile ? /^Invoice sections,/ : "More views" });
  await section.click();
  await page.getByRole("option", { name: /^Items & services/ }).click();
  await expect(page.getByRole("heading", { name: "Items & services" })).toBeVisible();
  const catalogUrl = page.url();
  await chooseView(page, "Advanced");
  await expect(page.getByRole("tablist", { name: "Invoice sections" })).toHaveCount(1);
  await expect(page.getByRole("tab", { name: /^Items & services/ })).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(catalogUrl);
});

test("meeting actions align with the layout switch and phone tools stay square", async ({ page, hasTouch }) => {
  await page.goto("/demo/app/meetings");
  const header = page.locator(".meetings-page .page__actions");
  await expect(header.getByRole("button", { name: "New meeting" })).toBeVisible();
  await expect(header.getByRole("button", { name: "Meeting notes" })).toBeVisible();
  await expect(header.getByRole("group", { name: "Meetings layout" })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(() => header.getByRole("group", { name: "Meetings layout" })
    .evaluate(row => row.scrollWidth - row.clientWidth)).toBeLessThanOrEqual(1);
  const height = hasTouch || page.viewportSize()!.width <= 760 ? 40 : 32;
  await expect.poll(() => header.locator(".btn-action, .segmented__btn").evaluateAll((buttons, height) => {
    const boxes = buttons.map(button => button.getBoundingClientRect());
    return boxes.every(box => box.height === height && Math.abs(box.top - boxes[0].top) < 1 &&
      box.left >= 0 && box.right <= window.innerWidth);
  }, height)).toBe(true);
  if (page.viewportSize()!.width > 560) return;
  const tools = page.locator(".record-table__toolbar-right .record-table__toolbar-button:visible");
  await expect(tools.first()).toBeVisible();
  await expect.poll(() => tools.evaluateAll(buttons => buttons.every(button => {
    const box = button.getBoundingClientRect();
    const icon = button.querySelector("svg")?.getBoundingClientRect();
    const hit = getComputedStyle(button, "::after");
    return box.width === 40 && box.height === 40 && icon &&
      Math.abs(icon.left + icon.width / 2 - box.left - box.width / 2) < 1 &&
      parseFloat(hit.height) >= 44 && parseFloat(hit.width) >= 44;
  }))).toBe(true);
});

test("meeting display toggle works by keyboard and survives an interface change", async ({ page }) => {
  await page.goto("/demo/app/meetings");
  const group = page.getByRole("group", { name: "Meetings layout" });
  const table = group.getByRole("button", { name: "Table", exact: true });
  const timeline = group.getByRole("button", { name: "Timeline", exact: true });
  await expect(table).toHaveAttribute("aria-pressed", "true");
  await table.press("ArrowRight");
  await expect(timeline).toBeFocused();
  await expect(table).toHaveAttribute("aria-pressed", "true");
  await timeline.press("Enter");
  await expect(timeline).toHaveAttribute("aria-pressed", "true");
  await expect(table).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".meetings-timeline, .meetings-timeline__empty")).toBeVisible();
  await chooseView(page, "Advanced");
  await expect(timeline).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => group.evaluate(row => row.scrollWidth - row.clientWidth)).toBeLessThanOrEqual(1);
  await timeline.press("Home");
  await expect(table).toBeFocused();
  await table.press("Space");
  await expect(page.locator(".record-table__toolbar").first()).toBeVisible();
  await chooseView(page, "Simple");
  await expect(table).toHaveAttribute("aria-pressed", "true");
});

test("the org chart uses the same display toggle in both views", async ({ page }) => {
  await page.goto("/demo/app/org-chart");
  const group = page.getByRole("group", { name: "Org chart view" });
  const chart = group.getByRole("button", { name: "Chart", exact: true });
  const outline = group.getByRole("button", { name: "Outline", exact: true });
  await outline.click();
  await expect(outline).toHaveAttribute("aria-pressed", "true");
  await expect(chart).toHaveAttribute("aria-pressed", "false");
  await chooseView(page, "Advanced");
  await expect(outline).toHaveAttribute("aria-pressed", "true");
  await chart.click();
  await expect(chart).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => group.evaluate(row => row.scrollWidth - row.clientWidth)).toBeLessThanOrEqual(1);
});

test("catalog import stays inside its card and opens the file picker", async ({ page, hasTouch }) => {
  await page.goto("/demo/app/financials/reports/catalog");
  const label = page.locator(".commerce-report-import");
  await expect(label).toBeVisible();
  await label.scrollIntoViewIfNeeded();
  await expect.poll(() => label.evaluate(el => {
    const box = el.getBoundingClientRect();
    const head = el.closest(".card__head")!.getBoundingClientRect();
    return box.left >= Math.max(0, head.left) && box.right <= Math.min(innerWidth, head.right) + 1;
  })).toBe(true);
  const picker = page.waitForEvent("filechooser");
  if (hasTouch) await label.tap();
  else {
    const input = label.locator('input[type="file"]');
    await input.focus();
    await input.press("Enter");
  }
  expect(await (await picker).element().getAttribute("accept")).toContain(".json");
});

test("phone task dates leave space for the linked record", async ({ page }) => {
  test.skip(page.viewportSize()!.width > 760, "The phone grid sits below the task title.");
  await page.goto("/demo/app/tasks");
  const rows = page.locator(".task-row__meta:has(.task-link-chip)");
  await expect(rows.first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(() => rows.evaluateAll(items => items.every(row => {
    const date = row.querySelector(".task-due")?.getBoundingClientRect();
    const record = row.querySelector(".task-link-chip")!.getBoundingClientRect();
    return !date || date.right + 4 <= record.left;
  }))).toBe(true);
});
