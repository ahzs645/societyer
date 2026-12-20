import { expect, test, type Locator } from "@playwright/test";
import { expectSharedRow } from "./helpers/sharedRow";

test.setTimeout(150_000);

async function assertReachable(drawer: Locator) {
  await expect.poll(() => drawer.evaluate(root => {
    const body = root.querySelector(".drawer__body")!;
    const controls = root.querySelectorAll(".drawer__footer button");
    return body.scrollWidth <= body.clientWidth + 1 && Array.from(controls).every(action => {
      const box = action.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1;
    });
  })).toBe(true);
}

for (const mode of ["simple", "advanced"] as const) {
  test.describe(mode + " record forms", () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(value => localStorage.setItem("societyer:interface-mode", value), mode);
    });

    test("a goal can be kept, discarded, saved or followed by a blank draft", async ({ page }) => {
      await page.goto("/demo/app/goals");
      const create = page.getByRole("button", { name: "New goal", exact: true });
      await create.click();
      const drawer = page.getByRole("dialog", { name: "New goal", exact: true });
      const title = drawer.getByLabel("Title", { exact: true });
      const cancel = drawer.getByRole("button", { name: "Cancel", exact: true });
      const again = drawer.getByRole("button", { name: "Save and add another" });
      await expect(again).toHaveCount(mode === "advanced" ? 1 : 0);
      await expectSharedRow(drawer.locator(".drawer__footer button.btn"), mode === "advanced" ? 3 : 2);
      await assertReachable(drawer);
      await title.fill("Increase library access");
      await cancel.click();
      const prompt = page.getByRole("dialog", { name: "Discard unsaved changes?" });
      const keep = prompt.getByRole("button", { name: "Keep editing" });
      await expect(keep).toBeFocused();
      await keep.press("Enter");
      await expect(title).toHaveValue("Increase library access");
      await cancel.click();
      await prompt.getByRole("button", { name: "Discard", exact: true }).click();
      await expect(drawer).toBeHidden();
      await expect(create).toBeFocused();
      await create.click();
      await expect(title).toHaveValue("");
      if (mode === "advanced") {
        await title.fill("Welcome volunteers");
        await title.press("Control+Shift+Enter");
        await expect(title).toHaveValue("", { timeout: 60_000 });
        await expect(again).toBeDisabled();
        await cancel.click();
        await expect(drawer).toBeHidden();
        await expect(page.getByText("Welcome volunteers", { exact: true }).first()).toBeVisible();
        await create.click();
      }
      await title.fill("Expand local outreach");
      await title.press("Control+Enter");
      await expect(drawer).toBeHidden({ timeout: 45_000 });
      await expect(page.getByText("Expand local outreach", { exact: true }).first()).toBeVisible();
      await expect(page.getByText("Increase library access", { exact: true })).toHaveCount(0);
    });

    test("invalid agreements keep their values and saved edits reopen", async ({ page }) => {
      await page.goto("/demo/app/agreements");
      await page.getByRole("button", { name: "New agreement", exact: true }).click();
      const drawer = page.getByRole("dialog", { name: "New agreement", exact: true });
      const title = drawer.getByLabel("Title", { exact: true });
      await assertReachable(drawer);
      await drawer.getByRole("button", { name: "Save agreement" }).click();
      await expect(title).toBeFocused();
      await title.fill("Community room hire");
      await drawer.getByLabel("Party 2 name").fill("Larch Hall");
      await drawer.getByLabel("Value", { exact: true }).fill("2400");
      const reporting = drawer.locator("details").filter({ hasText: "Deliverables and reporting" });
      await expect.poll(() => reporting.evaluate(node => node.hasAttribute("open"))).toBe(mode === "advanced");
      if (mode === "simple") await reporting.locator("summary").click();
      await drawer.getByRole("button", { name: "Add reporting obligation" }).click();
      await drawer.getByLabel("Report 1", { exact: true }).fill("Usage report");
      await drawer.getByRole("button", { name: "Save agreement" }).click();
      const name = "Community room hire (amended)";
      await expect(page).toHaveURL(/\/app\/agreements\/[^/]+$/, { timeout: 60_000 });
      await expect(page.getByRole("heading", { name: "Community room hire", level: 1 })).toBeVisible();
      const edit = page.getByRole("button", { name: "Edit", exact: true }).first();
      await edit.click();
      const editor = page.getByRole("dialog", { name: "Edit agreement" });
      await editor.getByLabel("Title", { exact: true }).fill(name);
      await editor.getByRole("button", { name: "Save agreement" }).click();
      await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
      await edit.click();
      await expect(editor.getByLabel("Title", { exact: true })).toHaveValue(name);
      await expect(editor.getByLabel("Report 1", { exact: true })).toHaveValue("Usage report");
    });
  });
}

test("desktop keyboard users can resize and reset a drawer without losing their draft", async ({ page }) => {
  test.skip(page.viewportSize()!.width <= 980, "A phone or tablet opens a sheet.");
  await page.goto("/demo/app/service-providers");
  await page.getByRole("button", { name: "New provider" }).click();
  const drawer = page.getByRole("dialog", { name: "New service provider" });
  const firm = drawer.getByLabel("Firm name");
  await firm.fill("Lakeside Library");
  const handle = page.getByRole("separator", { name: "Resize inspector panel" });
  await drawer.getByRole("button", { name: "Close drawer" }).press("Shift+Tab");
  await expect(handle).toBeFocused();
  await handle.press("ArrowLeft");
  await expect(handle).toHaveAttribute("aria-valuenow", "504");
  await handle.press("End");
  await expect.poll(() => page.locator(".workbench__content").evaluate(el => el.clientWidth)).toBeGreaterThanOrEqual(359);
  await handle.press("Home");
  await expect(handle).toHaveAttribute("aria-valuenow", "320");
  await assertReachable(drawer);
  await handle.press("Enter");
  await expect(handle).toHaveAttribute("aria-valuenow", "480");
  await expect(firm).toHaveValue("Lakeside Library");
});
