import { expect, test, type Locator, type Page } from "@playwright/test";
import { openRowMenu } from "./helpers/rowActions";

async function checkForm(dialog: Locator) {
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.evaluate(node => {
    const body = node.querySelector(".modal__body, .drawer__body");
    const foot = node.querySelector(".modal__foot, .drawer__footer");
    if (!body || !foot) return false;
    const controls = Array.from(foot.querySelectorAll("button"));
    return body.scrollWidth <= body.clientWidth + 2 && controls.length > 0 &&
      controls.every(button => {
        const box = button.getBoundingClientRect();
        return box.left >= -1 && box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1;
      });
  })).toBe(true);
}

async function confirmDiscard(page: Page, dialog: Locator, keep: boolean) {
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  await confirm.getByRole("button", { name: keep ? "Keep editing" : "Discard", exact: true }).click();
  await expect(confirm).toBeHidden();
  if (keep) await expect(dialog).toBeVisible();
  else await expect(dialog).toBeHidden();
}

async function editAsset(page: Page, title: string) {
  if (page.viewportSize()!.width <= 760) {
    await page.getByRole("button", { name: "Actions for " + title, exact: true }).click();
  } else {
    await openRowMenu(page.locator(".record-table__row", { hasText: title }), "Actions for this asset");
  }
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  return page.getByRole("dialog", { name: "Edit asset", exact: true });
}

for (const mode of ["simple", "advanced"]) {
  test.describe(mode + " workspace forms", () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(view => localStorage.setItem("societyer:interface-mode", view), mode);
    });

    test("tasks save checklist and title together, and confirm a discarded edit", async ({ page }) => {
      await page.goto("/demo/app/tasks");
      await page.getByRole("button", { name: "New task", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "New task", exact: true });
      await checkForm(dialog);
      const title = "Review the policy changes";
      await dialog.getByRole("textbox", { name: "Title", exact: true }).fill(title);
      const links = dialog.getByText("Linked records", { exact: true });
      if (mode === "simple") await links.click();
      await expect(dialog.getByLabel("Event ID (optional)")).toBeVisible();
      await dialog.getByLabel("Add a checklist step").fill("Send a draft");
      await dialog.getByRole("button", { name: "Create", exact: true }).click();
      await expect(dialog).toBeHidden();
      const row = page.locator(".task-row__title-text", { hasText: title });
      await row.click();
      const edit = page.getByRole("dialog", { name: "Edit task", exact: true });
      await checkForm(edit);
      await expect(edit.getByLabel("Checklist step", { exact: true })).toHaveValue("Send a draft");
      const input = edit.getByRole("textbox", { name: "Title", exact: true });
      await input.fill(title + " tomorrow");
      await edit.getByRole("button", { name: "Save", exact: true }).click();
      await expect(row).toHaveText(title + " tomorrow");
      await row.click();
      await input.fill("Unsaved change");
      await confirmDiscard(page, edit, false);
      await expect(row).toHaveText(title + " tomorrow");
    });

    test("assets keep typed changes when cancel is declined and reopen with saved details", async ({ page }) => {
      await page.goto("/demo/app/assets");
      await page.getByRole("button", { name: "New asset", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "New asset", exact: true });
      await checkForm(dialog);
      const name = "Conference camera";
      await dialog.getByLabel("Name", { exact: true }).fill(name);
      await dialog.getByLabel("Asset tag", { exact: true }).fill("CONF-CAMERA-01");
      const location = dialog.getByLabel("Location", { exact: true });
      if (mode === "simple") await dialog.getByText("Location & custody", { exact: true }).click();
      await location.fill("Meeting room");
      await confirmDiscard(page, dialog, true);
      await expect(location).toHaveValue("Meeting room");
      await dialog.getByRole("button", { name: "Create", exact: true }).click();
      await expect(dialog).toBeHidden();
      const edit = await editAsset(page, name);
      await checkForm(edit);
      const label = edit.getByLabel("Name", { exact: true });
      await expect(edit.getByLabel("Location", { exact: true })).toHaveValue("Meeting room");
      await label.fill(name + " kit");
      await edit.getByRole("button", { name: "Save asset", exact: true }).click();
      await expect(edit).toBeHidden();
      await editAsset(page, name + " kit");
      await expect(label).toHaveValue(name + " kit");
      await label.fill("Throw away");
      await confirmDiscard(page, edit, false);
    });

    test("document metadata retains typed commas, validates retention and opens for review", async ({ page }) => {
      await page.goto("/demo/app/documents");
      await page.getByRole("button", { name: "New document", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Add document", exact: true });
      await checkForm(dialog);
      const title = "Annual work plan";
      await dialog.getByLabel("Title", { exact: true }).fill(title);
      const tags = dialog.getByLabel("Tags (comma-separated)");
      await tags.pressSequentially("board, planning");
      await expect(tags).toHaveValue("board, planning");
      const retention = dialog.getByLabel("Retention (years)");
      await retention.clear();
      const save = dialog.getByRole("button", { name: "Save", exact: true });
      await save.click();
      await expect(dialog.getByText("Enter a retention period in years.")).toBeVisible();
      await retention.fill("7");
      await confirmDiscard(page, dialog, true);
      await expect(tags).toHaveValue("board, planning");
      await save.click();
      await expect(dialog).toBeHidden();
      await page.getByText(title, { exact: true }).first().click();
      const preview = page.getByRole("dialog", { name: /Annual work plan/ });
      await expect(preview.getByText("board", { exact: true })).toBeVisible();
      await expect(preview.getByText("planning", { exact: true })).toBeVisible();
      await preview.getByRole("button", { name: "Open document", exact: true }).click();
      await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
      const status = page.getByRole("group", { name: "Review status" });
      if (await status.isVisible()) await status.getByRole("button", { name: "In review", exact: true }).click();
      else {
        await page.getByRole("button", { name: "Review status" }).click();
        await page.getByRole("option", { name: "In review", exact: true }).click();
      }
      await expect(page.getByText("Review status updated", { exact: true })).toBeVisible();
    });
  });
}
