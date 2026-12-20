import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectSharedRow } from "./helpers/sharedRow";
import { recordRows, runRowAction } from "./helpers/rowActions";
import { searchRecords } from "./helpers/recordTableToolbar";

test.setTimeout(180_000);

async function checkDrawer(drawer: Locator) {
  await expect(drawer).toBeVisible();
  await expect.poll(() => drawer.evaluate(el => {
    const body = el.querySelector(".drawer__body")!;
    const actions = Array.from(el.querySelectorAll(".drawer__footer button.btn"));
    const height = matchMedia("(pointer: coarse), (max-width: 760px)").matches ? 40 : 32;
    return body.scrollWidth <= body.clientWidth + 1 && actions.length >= 2 && actions.every(action => {
      const box = action.getBoundingClientRect();
      return box.height === height && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
    });
  })).toBe(true);
}

async function keepDraft(page: Page, drawer: Locator) {
  await drawer.getByRole("button", { name: "Cancel", exact: true }).click();
  const prompt = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  await prompt.getByRole("button", { name: "Keep editing" }).click();
  await expect(prompt).toBeHidden();
  await expect(drawer).toBeVisible();
}

for (const mode of ["simple", "advanced"]) {
  test.describe(mode, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(value => localStorage.setItem("societyer:interface-mode", value), mode);
    });

    test("agenda actions share a row with the input or choice they affect", async ({ page }) => {
      await page.goto("/demo/app/agendas");
      await page.getByRole("button", { name: "New agenda", exact: true }).click();
      const create = page.locator(".agenda-create");
      const template = page.locator(".agenda-template");
      await expectSharedRow(create.locator("input, button.btn"), 2);
      await expectSharedRow(template.locator(".check-row, button.btn"), 2);
      const apply = template.getByRole("button", { name: "Apply to meeting" });
      const replace = template.getByRole("checkbox", { name: "Replace existing items" });
      await expect(apply).toBeDisabled();
      await template.getByText("Replace existing items").click();
      await expect(replace).toBeChecked();
      await template.getByText("Replace existing items").click();
      await expect(replace).not.toBeChecked();
      await expect(apply).toBeDisabled();
    });

    for (const kind of ["member", "director"]) {
      test(`${kind} keeps a draft, saves and reopens a register entry`, async ({ page, hasTouch }) => {
        await page.goto(`/demo/app/${kind}s`);
        await page.getByRole("button", { name: `New ${kind}`, exact: true }).click();
        const create = page.getByRole("dialog", { name: `Add ${kind}`, exact: true });
        await checkDrawer(create);
        await expectSharedRow(create.getByLabel(/^(First|Last) name$/), 2);
        const firstName = kind === "member" ? "Rowan" : "Sage";
        await create.getByLabel("First name", { exact: true }).fill(firstName);
        await create.getByLabel("Last name", { exact: true }).fill("Cedarview");
        const details = create.locator("details.form-details").filter({ hasText: "Aliases and notes" });
        await expect(details).toHaveJSProperty("open", mode === "advanced");
        if (mode === "simple") await details.locator("summary").click();
        const aliases = create.getByLabel("Aliases", { exact: true });
        await aliases.fill(firstName + " Vale");
        await aliases.pressSequentially(", " + firstName + " Brooks");
        await keepDraft(page, create);
        await expect(create.getByLabel("Last name", { exact: true })).toHaveValue("Cedarview");
        await create.getByRole("button", { name: "Save", exact: true }).click();
        // A cold demo workspace loads the local mutation bundle on the first save.
        await expect(create).toBeHidden({ timeout: 45_000 });
        await searchRecords(page, firstName);
        const row = recordRows(page).filter({ hasText: firstName }).first();
        const edit = page.getByRole("dialog", { name: `Edit ${kind}`, exact: true });
        async function openDetails() {
          await expect(row).toBeVisible();
          const card = row.locator(".record-phone-card");
          if (await card.isVisible()) {
            await card.click();
            await page.locator(".record-side-panel").getByRole("button", { name: `Open ${kind}`, exact: true }).click();
          } else {
            await row.getByRole("button", { name: firstName, exact: true }).click();
          }
          await checkDrawer(edit);
        }
        await openDetails();
        await expect(edit.getByLabel("Aliases", { exact: true })).toHaveValue(firstName + " Vale, " + firstName + " Brooks");
        const email = edit.getByLabel("Email", { exact: true });
        await email.fill("cedarview@example.test");
        if (hasTouch) await edit.getByRole("button", { name: "Save", exact: true }).tap();
        else await email.press("Control+Enter");
        await expect(edit).toBeHidden();
        await openDetails();
        await expect(email).toHaveValue("cedarview@example.test");
        await edit.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(edit).toBeHidden();
      });
    }

    test("the people directory protects an edit and persists a renamed profile", async ({ page }) => {
      await page.goto("/demo/app/people-directory");
      await page.getByRole("button", { name: "New person", exact: true }).click();
      const create = page.getByRole("dialog", { name: "New person", exact: true });
      await checkDrawer(create);
      await expect(create.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
      await create.getByLabel("Full name", { exact: true }).fill("Taylor Hillcrest");
      const disclosure = create.locator("details.form-details");
      await expect(disclosure).toHaveJSProperty("open", mode === "advanced");
      await create.getByRole("button", { name: "Save", exact: true }).click();
      await expect(create).toBeHidden();
      await searchRecords(page, "Hillcrest");
      const record = recordRows(page).filter({ hasText: "Taylor Hillcrest" });
      await runRowAction(record, "Edit");
      const edit = page.getByRole("dialog", { name: "Edit person", exact: true });
      await checkDrawer(edit);
      await edit.getByLabel("Full name", { exact: true }).fill("Taylor Hillcrest-Smythe");
      await keepDraft(page, edit);
      await edit.getByRole("button", { name: "Save", exact: true }).click();
      await expect(record).toContainText("Taylor Hillcrest-Smythe");
    });

    test("a meeting can be scheduled, edited and reopened without losing its title", async ({ page }) => {
      await page.goto("/demo/app/meetings");
      await page.getByRole("button", { name: "New meeting", exact: true }).click();
      const create = page.getByRole("dialog", { name: "Schedule meeting", exact: true });
      await checkDrawer(create);
      await create.getByLabel("Title", { exact: true }).fill("Community garden planning");
      await create.getByRole("button", { name: "Schedule", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Community garden planning", exact: true })).toBeVisible();
      await page.getByTestId("edit-meeting").click();
      const edit = page.getByRole("dialog", { name: "Edit meeting", exact: true });
      await checkDrawer(edit);
      await edit.getByRole("textbox", { name: "Meeting title" }).fill("Community garden review");
      await keepDraft(page, edit);
      await edit.getByRole("button", { name: "Save meeting" }).click();
      await expect(page.getByRole("heading", { name: "Community garden review", exact: true })).toBeVisible();
      await page.getByTestId("edit-meeting").click();
      await expect(edit.getByRole("textbox", { name: "Meeting title" })).toHaveValue("Community garden review");
      await edit.getByRole("button", { name: "Cancel", exact: true }).click();
    });

    test("committee validation preserves the draft, then structure, members and tasks can be saved", async ({ page }) => {
      await page.goto("/demo/app/committees");
      await page.getByRole("button", { name: "New committee", exact: true }).first().click();
      const create = page.getByRole("dialog", { name: "New committee", exact: true });
      await checkDrawer(create);
      await create.getByLabel("Mission", { exact: true }).fill("Steward community gardens");
      const save = create.getByRole("button", { name: "Create", exact: true });
      await save.click();
      await expect(create).toContainText("Give the committee a name.");
      await expect(create.getByLabel("Mission", { exact: true })).toHaveValue("Steward community gardens");
      await create.getByLabel("Name", { exact: true }).fill("Community gardens committee");
      await keepDraft(page, create);
      await save.click();
      await expect(page.getByRole("heading", { name: "Community gardens committee", exact: true })).toBeVisible();
      await expect(page.getByText("Steward community gardens", { exact: true })).toBeVisible();

      const structure = page.locator(".card").filter({ has: page.getByRole("heading", { name: "Body, cadence and mandate" }) });
      await structure.getByRole("button", { name: "Edit", exact: true }).click();
      const cadence = page.getByRole("dialog", { name: "Structure: Community gardens committee" });
      await checkDrawer(cadence);
      await cadence.getByLabel("Cadence label").fill("Every spring");
      await keepDraft(page, cadence);
      await cadence.getByRole("button", { name: "Save", exact: true }).click();
      await expect(structure).toContainText("Every spring");

      await page.locator(".tabs").getByText("Members", { exact: true }).click();
      await page.getByRole("button", { name: "Add member", exact: true }).click();
      const member = page.getByRole("dialog", { name: "Add committee member", exact: true });
      await checkDrawer(member);
      await member.getByLabel("Name", { exact: true }).fill("Avery Pine");
      await member.getByRole("button", { name: "Add", exact: true }).click();
      await expect(member).toBeHidden();
      const row = recordRows(page).filter({ hasText: "Avery Pine" });
      await runRowAction(row, "Edit Avery Pine", "Edit");
      const editMember = page.getByRole("dialog", { name: "Edit committee member", exact: true });
      await editMember.getByLabel("Name", { exact: true }).fill("Avery Pinewood");
      await editMember.getByRole("button", { name: "Save", exact: true }).click();
      await expect(row).toContainText("Avery Pinewood");

      await page.locator(".tabs").getByText("Tasks", { exact: true }).click();
      await page.getByRole("button", { name: "Add task", exact: true }).click();
      const task = page.getByRole("dialog", { name: "New task", exact: true });
      await checkDrawer(task);
      const add = task.getByRole("button", { name: "Create", exact: true });
      await expect(add).toBeDisabled();
      await task.getByLabel("Title", { exact: true }).fill("Book a garden visit");
      await add.click();
      await expect(recordRows(page).filter({ hasText: "Book a garden visit" })).toBeVisible();
    });

    for (const template of [true, false]) {
      test(`motion ${template ? "template" : "backlog"} tags and footer work on touch and keyboard`, async ({ page }) => {
        await page.goto(template ? "/demo/app/motion-library" : "/demo/app/motion-backlog");
        const title = template ? "New template" : "New backlog motion";
        await page.getByRole("button", { name: title, exact: true }).click();
        const create = page.getByRole("dialog", { name: title, exact: true });
        await checkDrawer(create);
        await create.getByLabel("Title", { exact: true }).fill("Garden motion");
        await create.locator("[contenteditable=true]").fill("Approve the garden plan.");
        const label = template ? "tag" : "label";
        const name = "Add " + label;
        const input = create.getByPlaceholder(name, { exact: true });
        await input.fill("plants");
        await create.getByRole("button", { name, exact: true }).click();
        await create.getByRole("button", { name: "Remove " + label + " plants", exact: true }).click();
        await input.fill("community");
        await keepDraft(page, create);
        await create.getByRole("button", { name: template ? "Add template" : "Add to backlog", exact: true }).click();
        const saved = page.locator(template ? ".motion-library__template" : ".motion-backlog__item").filter({ hasText: "Garden motion" });
        await expect(saved).toContainText("community");
        await expect(saved).not.toContainText("plants");
        if (template) {
          await saved.getByRole("button", { name: "Edit Garden motion", exact: true }).click();
          const edit = page.getByRole("dialog", { name: "Edit template", exact: true });
          await checkDrawer(edit);
          await edit.getByLabel("Title", { exact: true }).fill("Updated garden motion");
          await edit.getByRole("button", { name: "Save changes", exact: true }).click();
          await expect(page.locator(".motion-library__template").filter({ hasText: "Updated garden motion" })).toBeVisible();
        } else {
          await saved.getByRole("button", { name: "Remove Garden motion", exact: true }).click();
          await page.getByRole("dialog", { name: "Remove backlog motion?" }).getByRole("button", { name: "Cancel" }).click();
          await expect(saved).toBeVisible();
        }
      });
    }
  });
}
