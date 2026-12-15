import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

test("compact register columns expand without editing the built-in view", async ({ page, hasTouch, isMobile }) => {
  await page.goto("/demo/app/agreements");
  const toggle = page.locator(".record-table__column-fit");
  if (isMobile) {
    await expect(page.getByText("Community hall lease", { exact: true }).first()).toBeVisible();
    await expect(toggle).toHaveCount(0);
    return;
  }

  const header = (label: string) => page.getByRole("columnheader").filter({ hasText: label });
  await expect(toggle).toHaveAccessibleName(/more column/);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toHaveAttribute("title", /Kind/);
  await expect(header("Kind")).toHaveCount(0);
  await expect(header("Renewal due")).toBeInViewport();
  await expect(header("Value")).toBeInViewport();
  await expect(page.locator('td[data-field-name="valueCents"]').first()).toHaveText("$21,600");
  await expect(header("Review")).toBeVisible();
  if (!hasTouch) {
    // A resize must never strand the keyboard in a collapsed cell.
    await page.setViewportSize({ width: 1920, height: 900 });
    await expect(toggle).toHaveCount(0);
    const kind = page.locator('td[data-field-name="kind"]').first();
    await kind.click();
    await expect(kind).toBeFocused();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(kind).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator('td[data-field-name="term"]').first()).toBeFocused();
    await toggle.press("Enter");
  }
  if (hasTouch) await toggle.tap();
  else await toggle.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(header("Kind")).toBeVisible();
  await expect(page.getByRole("button", { name: /All agreements 3/ })).toBeVisible();
  await toggle.click();
  await expect(header("Kind")).toHaveCount(0);

  await page.getByRole("button", { name: "Options", exact: true }).click();
  await expect(page.getByText(/Includes columns folded.*Kind/)).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Kind", exact: true })).toBeChecked();
  await page.getByRole("button", { name: "Export…" }).click();
  const dialog = page.getByRole("dialog", { name: "Export agreements" });
  await expect(dialog.getByText(/9 visible columns/)).toBeVisible();
  await expect(dialog.getByText(/Includes columns folded.*Kind/)).toBeVisible();
  const downloaded = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  const csv = await readFile(await (await downloaded).path(), "utf-8");
  expect(csv.split("\n")[0]).toMatch(/Counterparty.*Kind.*Term/);
  expect(csv).toContain("Community hall lease");
  expect(csv.split("\n").find(line => line.includes("Community hall lease"))).toContain("21600.00");
  const search = page.getByRole("textbox", { name: "Search agreements" });
  await search.fill("lease");
  await expect(header("Kind")).toBeVisible();
  await search.fill("");
  await expect(toggle).toBeVisible();
  await toggle.click();
  await header("Kind").getByRole("button", { name: "Kind", exact: true }).click();
  await toggle.click();
  await expect(header("Kind")).toHaveAttribute("aria-sort", "ascending");

  await page.getByRole("button", { name: "Options", exact: true }).click();
  await page.getByRole("checkbox", { name: "Term", exact: true }).uncheck();
  await expect(toggle).toHaveCount(0);
  await expect(header("Term")).toHaveCount(0);
  await expect(header("Counterparty")).toBeVisible();
});

test("grant rows give the next action room before secondary columns", async ({ page, isMobile, hasTouch }) => {
  await page.goto("/demo/app/grants");
  if (isMobile) {
    await expect(page.locator(".record-phone-card").filter({ hasText: "Youth resilience grant" })).toContainText("Submit Q1 outcomes report");
    return;
  }
  const toggle = page.locator(".record-table__column-fit");
  await expect(toggle).toHaveAttribute("title", /Sources/);
  const action = page.locator('td[data-field-name="nextAction"]').first();
  await expect(action).toContainText("Submit Q1 outcomes report");
  if (!hasTouch) await expect.poll(() => action.evaluate(cell => cell.clientWidth)).toBeGreaterThan(120);
  await expect(page.getByRole("columnheader").filter({ hasText: "Sources" })).toHaveCount(0);
  await toggle.click();
  await expect(page.getByRole("columnheader").filter({ hasText: "Sources" })).toBeVisible();
});
