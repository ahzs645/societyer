import { expect, test } from "@playwright/test";

for (const mode of ["simple", "advanced"]) {
  test(`record preview edits, cancels and moves between meetings in ${mode} view`, async ({ page, hasTouch }) => {
    await page.addInitScript(value => localStorage.setItem("societyer:interface-mode", value), mode);
    await page.goto("/demo/app/meetings?record=static_meeting_board_q2");
    const panel = page.locator(".record-side-panel");
    const title = panel.locator(".record-side-panel__identity-copy strong");
    await expect(title).toHaveText("Quarterly board meeting");
    const optional = panel.locator(".record-side-panel__empty-fields");
    await expect(optional).toHaveJSProperty("open", mode === "advanced");

    const tabs = panel.getByRole("tablist", { name: "Record sidebar tabs" });
    await tabs.getByRole("tab", { name: "Home" }).press("ArrowRight");
    await expect(tabs.getByRole("tab", { name: "Timeline" })).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Home");
    const edit = panel.getByRole("button", { name: "Edit Location" });
    if (hasTouch) await edit.tap();
    else await edit.press("Enter");
    const input = page.locator("[data-record-cell-editor-anchor] .record-cell__input");
    await expect(input).toBeFocused();
    if (page.viewportSize()!.width < 400) {
      await expect.poll(async () => input.evaluate(el => el.clientWidth)).toBeGreaterThan(220);
    }
    const original = await input.inputValue();
    await input.fill("Discard this edit");
    await input.press("Escape");
    await expect(edit).toBeFocused();
    await expect(panel).toContainText(original);
    await edit.press("Enter");
    await input.fill("Cedar Room");
    await input.press("Control+Enter");
    await expect(panel).toContainText("Cedar Room");
    await expect(edit).toBeFocused();

    const next = panel.getByRole("button", { name: "Next meeting" });
    const previous = panel.getByRole("button", { name: "Previous meeting" });
    await expect(previous).toBeDisabled();
    const controls = panel.locator(".record-side-panel__footer button");
    const height = hasTouch || page.viewportSize()!.width <= 760 ? 40 : 32;
    await expect.poll(() => controls.evaluateAll((buttons, height) =>
      buttons.every(button => {
        const box = button.getBoundingClientRect();
        return box.height === height && box.left >= 0 && box.right <= innerWidth;
      }), height)).toBe(true);

    const options = panel.getByRole("button", { name: "Options" });
    await options.press("ArrowDown");
    const copyId = page.getByRole("menuitem", { name: "Copy record ID" });
    await expect(copyId).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(copyId).toBeHidden();
    await expect(options).toBeFocused();
    await expect(panel).toBeVisible();

    await next.click();
    await expect(page).toHaveURL(/record=static_meeting_agm_2025/);
    await expect(title).toHaveText("2025 annual general meeting");
    await expect(next).toBeDisabled();
    await previous.click();
    await expect(page).toHaveURL(/record=static_meeting_board_q2/);
    await expect(panel).toContainText("Cedar Room");
    await panel.press("Control+Enter");
    await expect(page).toHaveURL(/meetings\/static_meeting_board_q2/);
    await expect(panel).toHaveCount(0);
  });
}
