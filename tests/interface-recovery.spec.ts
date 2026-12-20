import { expect, test, type Page } from "@playwright/test";

async function scheduleTestMeeting(page: Page) {
  page.setDefaultTimeout(25000);
  await page.goto("/demo/app/meetings", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "New meeting", exact: true }).click({ timeout: 60000 });
  const create = page.getByRole("dialog", { name: "Schedule meeting", exact: true });
  await create.getByLabel("Title", { exact: true }).fill("Garden committee review");
  await create.getByRole("button", { name: "Schedule", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Garden committee review", exact: true })).toBeVisible({
    timeout: 60000,
  });
  await page.goBack();
}

for (const mode of ["simple", "advanced"]) {
  test(`${mode} meeting recovery, holds, confirmation and settings`, async ({ page }) => {
    await page.addInitScript((value) => localStorage.setItem("societyer:interface-mode", value), mode);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (/Local recovery sweep failed/.test(message.text())) errors.push(message.text());
    });
    await scheduleTestMeeting(page);
    const rows = page.locator(".record-table__row, .record-cards__item");
    const target = rows.filter({ hasText: /Garden committee review/i }).first();
    await expect(target).toBeVisible({ timeout: 60000 });
    async function menu() {
      await target.hover();
      await target
        .getByRole("button", { name: /^(Row actions for |Actions for )/i })
        .first()
        .click();
      await page.getByRole("menuitem", { name: "Move to Recycle Bin" }).click();
      await page.getByRole("button", { name: "Move to Recycle Bin", exact: true }).last().click();
    }
    const button = (name: string) => page.getByRole("button", { name, exact: true }).last();
    await menu();
    await button("Undo").click();
    await expect(target).toBeVisible();
    await menu();
    await button("View bin").click();
    const item = page.locator(".recovery-item").filter({ hasText: "Garden committee review" });
    await expect(item).toContainText(/related.*Expires/s);
    await expect(page.locator(".recovery").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await button("Hold").click();
    await page.getByLabel("Reason for the activity log").fill("Test hold");
    await button("Place on hold").click();
    await expect(item).toContainText("On hold");
    await expect(button("Empty bin")).toBeDisabled();
    await button("Release hold").click();
    await page.getByLabel("Reason for the activity log").fill("Reviewed");
    await button("Release hold").click();
    await button("Delete forever").click();
    await expect(button("Delete forever")).toBeDisabled();
    await button("Cancel").click();
    await button("Restore").click();
    await expect(page.getByText("No deleted records to recover.")).toBeVisible();
    await page.getByRole("link", { name: "Recovery settings" }).click();
    await page.getByLabel("Recovery period").selectOption("60");
    await button("Save recovery settings").click();
    await expect(page.getByText("Recovery settings saved")).toBeVisible();
    await expect(page.getByLabel("Recovery period")).toHaveValue("60");
    expect(errors).toEqual([]);
  });
}

test("archive, reopen and recover through meeting detail", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await scheduleTestMeeting(page);
  const target = page
    .locator(".record-table__row,.record-cards__item")
    .filter({ hasText: /Garden committee review/i })
    .first();
  await expect(target).toBeVisible({ timeout: 60000 });
  const menu = async (action: string) => {
    await target.hover();
    await target
      .getByRole("button", { name: /^(Row actions for |Actions for )/i })
      .first()
      .click();
    await page.getByRole("menuitem", { name: action, exact: true }).click();
  };
  await menu("Archive meeting");
  await expect(target).toHaveCount(0);
  await page.getByRole("button", { name: "Archived", exact: true }).first().click();
  await expect(target).toBeVisible();
  await menu("Unarchive meeting");
  await page.getByRole("button", { name: "Back to active" }).click();
  await menu("Open");
  await page.locator('button[title="Meeting actions"]').click();
  await page.getByRole("menuitem", { name: "Move to Recycle Bin" }).click();
  await page.getByRole("button", { name: "Move to Recycle Bin", exact: true }).last().click();
  await page.getByRole("button", { name: "View bin", exact: true }).last().click();
  const card = page.locator(".recovery-item");
  await expect(card).toContainText("Garden committee review");
  await page.locator(".recovery").getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByLabel("Expiry", { exact: true }).selectOption("held");
  await expect(card).toHaveCount(0);
  await page.getByLabel("Expiry", { exact: true }).selectOption("");
  await page.getByLabel("Record type", { exact: true }).selectOption("meetings");
  await expect(card).toBeVisible();
  await page.getByText("Select all on page").click();
  await page.getByRole("button", { name: "Restore 1", exact: true }).click();
  await expect(card).toHaveCount(0);
  expect(errors).toEqual([]);
});
