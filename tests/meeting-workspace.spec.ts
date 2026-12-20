import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import JSZip from "jszip";
import { MINUTES_EXPORT_STYLES } from "../src/features/meetings/lib/minutesExportStyles";

const privateText = /Staffing options|Internal recruitment|Confidential child|Sam Rivera|Jamie Park|jamie@example|Private transcript|Closed session wording/i;

async function word(page: Page) {
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export Word", exact: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toContain("public-minutes");
  const document = await JSZip.loadAsync(await readFile(await file.path()));
  const xml = await document.file("word/document.xml")!.async("string");
  expect(xml).not.toMatch(privateText);
  expect(xml).toContain("Public copy");
  return xml;
}

test("formal meeting public preview, files, approval and draft publication", async ({ page, context }) => {
  test.setTimeout(340_000);
  const errors: string[] = [];
  context.on("page", tab => tab.on("pageerror", error => errors.push(error.message)));
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/app", { waitUntil: "networkidle" });
  const data = await page.evaluate(async () => {
    const { localDataClient: client } = await import("/src/lib/localDataClient.ts");
    const { setStoredSocietyId } = await import("/src/hooks/useSociety.ts");
    const { societyId } = await client.mutation("society:createWorkspace", {
      name: "Minutes review", jurisdictionCode: "CA-BC", entityType: "society",
    });
    setStoredSocietyId(societyId);
    const meetingId = await client.mutation("meetings:create", {
      societyId, type: "Board", recordKind: "minutes", title: "Winter board meeting",
      status: "Held", electronic: false, scheduledAt: "2025-12-01T18:00:00.000Z", attendeeIds: ["Jamie Park", "Sam Rivera"],
    });
    const minutes = await client.query("minutes:getByMeeting", { meetingId });
    await client.mutation("minutes:update", { id: minutes._id, patch: {
      chairName: "Jamie Park", secretaryName: "Sam Rivera", discussion: "Meeting opened.", draftTranscript: "Private transcript",
      sections: [
        { title: "Application window", type: "discussion", discussion: "Questions can go to jamie@example.org.", decisions: ["Extend the deadline."], actionItems: [] },
        { title: "Staffing options", type: "discussion", publicVisible: false, discussion: "Internal recruitment", decisions: [], actionItems: [] },
        { title: "Confidential child", type: "discussion", depth: 1, discussion: "Private", decisions: [], actionItems: [] },
        { title: "Personnel", type: "executive_session", discussion: "Closed session wording", decisions: [], actionItems: [] },
      ],
    } });
    return { societyId, meetingId, id: minutes._id };
  });
  await page.goto(`/app/meetings/${data.meetingId}?tab=export&includeTranscript=1`);
  const preview = page.locator(".minutes-docx-preview__render");
  await expect(preview).toContainText("Staffing options", { timeout: 60_000 });
  await page.getByRole("button", { name: "Public", exact: true }).click();
  await expect(preview).toContainText("Public copy");
  await expect(preview).not.toContainText(privateText);
  await expect(preview).not.toContainText("There being no further business");
  await expect(page.getByRole("button", { name: "Prepare post" })).toHaveCount(0);
  const headerFacts = page.getByTestId("meeting-subtitle").locator(".meeting-detail-summary");
  await expect(headerFacts).toContainText(/Present\s*2/);
  await expect(page.locator(".meeting-detail-page > .meeting-detail-summary")).toHaveCount(0);
  const actions = page.getByRole("group", { name: "Export minutes" }).getByRole("button");
  await expect(actions).toHaveCount(3);
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const height = width <= 760 ? 40 : 32;
    await expect.poll(() => actions.evaluateAll(buttons => {
      const boxes = buttons.map(button => button.getBoundingClientRect());
      return boxes.every(box => box.top === boxes[0].top && Math.abs(box.width - boxes[0].width) < 1);
    })).toBe(true);
    for (const name of ["Public", "Export Word", "Download PDF", "Print", "Open separate page"]) {
      const control = page.getByRole("button", { name, exact: true });
      await expect(control).toBeVisible();
      await expect.poll(() => control.evaluate(button => {
        const bounds = button.getBoundingClientRect();
        return bounds.left >= 0 && bounds.right <= window.innerWidth ? bounds.height : 0;
      })).toBe(height);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const approved of [false, true]) {
    if (approved) {
      await page.evaluate(async id => {
        const { localDataClient: client } = await import("/src/lib/localDataClient.ts");
        await client.mutation("minutes:update", { id, patch: { approvedAt: new Date().toISOString() } });
      }, data.id);
      await expect(preview).toContainText("Approved · Public copy");
      await expect(headerFacts).toContainText("Approved");
    }
    for (const style of [...MINUTES_EXPORT_STYLES].sort((a, b) => Number(a.id === "numbered-agenda") - Number(b.id === "numbered-agenda"))) {
      await page.evaluate(styleId => {
        const url = new URL(location.href);
        url.searchParams.set("style", styleId);
        history.replaceState({}, "", url);
        dispatchEvent(new PopStateEvent("popstate"));
      }, style.id);
      await expect(page.locator(".minutes-preview__toolbar")).toContainText(style.label);
      const xml = await word(page);
      expect(xml).toContain(approved ? "Approved · Public copy" : "Draft · Unapproved");
    }
  }
  const inline = await word(page);
  const opened = context.waitForEvent("page");
  await page.getByRole("button", { name: "Open separate page" }).click();
  const standalone = await opened;
  await expect(standalone.getByRole("heading", { name: "Minutes preview" })).toBeVisible({ timeout: 80_000 });
  await expect(standalone).toHaveURL(/audience=public/);
  expect(await word(standalone)).toEqual(inline);
  await standalone.close();

  await page.getByRole("button", { name: "Prepare post" }).click();
  const dialog = page.getByRole("dialog", { name: "Review public post" });
  await expect(dialog).not.toContainText(privateText);
  await dialog.getByRole("button", { name: "Save publication draft" }).click();
  await expect(page.getByText(/Public minutes · Revision 1/)).toBeVisible({ timeout: 20_000 });
  const posts = await page.evaluate(async societyId => {
    const { localDataClient: client } = await import("/src/lib/localDataClient.ts");
    return client.query("transparency:listPublications", { societyId });
  }, data.societyId);
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ status: "Draft", reviewStatus: "Draft", minutesCopy: { revision: 1 } });
  expect(posts[0].minutesCopy.text).not.toMatch(privateText);
  expect(errors).toEqual([]);
});

test("working recap, follow-up defaults and selective transfer to minutes", async ({ page }) => {
  test.setTimeout(260_000);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/app", { waitUntil: "networkidle" });
  const id = await page.evaluate(async () => {
    const { localDataClient: client } = await import("/src/lib/localDataClient.ts");
    const { setStoredSocietyId } = await import("/src/hooks/useSociety.ts");
    const { societyId } = await client.mutation("society:createWorkspace", {
      name: "Working meetings", jurisdictionCode: "CA-BC", entityType: "society",
    });
    setStoredSocietyId(societyId);
    const id = await client.mutation("meetings:create", {
      societyId, type: "Working", recordKind: "notes", title: "Grants check-in",
      status: "Held", electronic: false, scheduledAt: "2025-12-01T18:00:00.000Z", attendeeIds: [],
      workingNotes: "Internal planning notes",
    });
    await client.mutation("meetings:saveNotesDraft", {
      id, template: "external_call", generatedBy: "Fixture", usedNotes: true, usedTranscript: false,
      draft: { summary: "Application dates", decisions: ["Extend the deadline."], actionItems: [{ text: "Revise the form" }] },
    });
    return id;
  });
  await page.goto(`/app/meetings/${id}?tab=share`);
  const text = page.locator(".recap-text");
  await expect(text).toContainText("Extend the deadline.", { timeout: 70_000 });
  await expect(text).not.toContainText("Internal planning notes");
  await page.getByRole("button", { name: "Internal", exact: true }).click();
  await page.getByRole("checkbox", { name: "Team and shared notes" }).check();
  await expect(text).toContainText("Internal planning notes");
  await page.getByRole("button", { name: "Participants", exact: true }).click();
  await expect(text).not.toContainText("Internal planning notes");

  const prepare = page.getByRole("navigation", { name: "Meeting workflow" }).getByRole("button", { name: /^Prepare/ });
  await prepare.click();
  await page.getByRole("button", { name: "Schedule", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Schedule next meeting" });
  await expect(dialog.locator("select").first()).toHaveValue("notes");
  await expect(dialog.locator("select").last()).toHaveValue("external_call");
  await expect(dialog.getByText(/approve the previous minutes/)).toHaveCount(0);
  await dialog.getByRole("button", { name: "Schedule meeting" }).click();
  await expect(page.getByRole("button", { name: "Mark held", exact: true })).toBeVisible({ timeout: 30_000 });
  await prepare.click();
  const brief = page.locator(".meeting-brief");
  await expect(brief).toContainText("Revise the form");
  await expect(brief).toContainText("Extend the deadline.");
  await brief.getByRole("link").click();
  await page.getByRole("button", { name: "Turn notes into minutes" }).click();
  const review = page.getByRole("dialog", { name: "Turn notes into minutes?" });
  await review.getByRole("checkbox", { name: "Team notes as discussion" }).uncheck();
  await review.getByRole("button", { name: "Turn into minutes" }).click();
  await expect(page).toHaveURL(url => url.searchParams.get("tab") === "minutes", { timeout: 20_000 });
  await expect(page.getByRole("navigation", { name: "Meeting workflow" }).getByRole("button", { name: "Review" })).toHaveAttribute("aria-current", "step");
  const minutes = await page.evaluate(async meetingId => {
    const { localDataClient: client } = await import("/src/lib/localDataClient.ts");
    return client.query("minutes:getByMeeting", { meetingId });
  }, id);
  expect(minutes.discussion).toBe("");
  expect(minutes.decisions).toEqual(["Extend the deadline."]);
  expect(minutes.actionItems).toMatchObject([{ text: "Revise the form" }]);
  expect(errors).toEqual([]);
});

test("Simple and Advanced views share one section, preserve edits and follow the user across pages", async ({ page }) => {
  test.setTimeout(290_000);
  await page.goto("/app", { waitUntil: "networkidle" });
  const id = await page.evaluate(async () => {
    const { localDataClient: client } = await import("/src/lib/localDataClient.ts");
    const { setStoredSocietyId } = await import("/src/hooks/useSociety.ts");
    const { societyId } = await client.mutation("society:createWorkspace", {
      name: "Shared views", jurisdictionCode: "CA-BC", entityType: "society",
    });
    setStoredSocietyId(societyId);
    return client.mutation("meetings:create", {
      societyId, type: "Working", recordKind: "notes", title: "Planning session",
      status: "Held", electronic: false, scheduledAt: "2025-12-01T18:00:00.000Z", attendeeIds: [],
    });
  });
  await page.goto(`/app/meetings/${id}?tab=sources`);
  const workflow = page.getByRole("navigation", { name: "Meeting workflow" });
  const picker = page.getByRole("group", { name: "Interface view" });
  const simple = picker.getByRole("button", { name: "Simple" });
  await expect(workflow).toBeVisible({ timeout: 65_000 });
  await expect(simple).toHaveAttribute("aria-pressed", "true");
  await expect(workflow.getByRole("tablist")).toHaveCount(0);
  const capture = workflow.getByRole("button", { name: "Capture" });
  await expect(capture).toHaveAttribute("aria-current", "step");
  const menu = workflow.getByRole("button", { name: /Meeting sections/ });
  await menu.click();
  await page.getByRole("menuitem", { name: /Materials/ }).click();
  await expect(page).toHaveURL(/tab=package/);
  await expect(menu).toHaveAccessibleName("Meeting sections, viewing Materials");
  const materialsUrl = page.url();
  await menu.press("Enter");
  await page.keyboard.press("End");
  await expect(page.getByRole("menuitem", { name: /Switch to Advanced view/ })).toBeFocused();
  await page.keyboard.press("Enter");
  const materials = workflow.getByRole("tab", { name: /Materials/ });
  await expect(materials).toHaveAttribute("aria-selected", "true");
  await expect(materials).toBeFocused();
  await expect(capture).toHaveCount(0);
  await expect(page).toHaveURL(materialsUrl);
  await workflow.getByRole("button", { name: "Switch to Simple view" }).click();
  await expect(workflow.getByRole("button", { name: "Prepare" })).toBeFocused();
  await capture.click();
  const editor = page.locator(".meeting-notes-doc [contenteditable=true]").first();
  await editor.fill("Draft before switching");
  await picker.getByRole("button", { name: "Advanced" }).click();
  await expect(editor).toContainText("Draft before switching");
  await expect(workflow.getByRole("tab", { name: "Notes", exact: true })).toHaveAttribute("aria-selected", "true");

  await page.goto("/app/meetings");
  await expect(page.locator(".page__subtitle").filter({ hasText: /Working sessions/ })).toBeVisible({ timeout: 65_000 });
  await simple.click();
  await expect(page.locator(".page__subtitle").filter({ hasText: /Working sessions/ })).toHaveCount(0);
  await page.getByRole("button", { name: "About Meetings" }).click();
  const help = page.getByRole("dialog", { name: "About Meetings" });
  await expect(help).toContainText("Working sessions");
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".bottom-nav").getByText("More", { exact: true }).click();
  await expect(simple).toHaveAttribute("aria-pressed", "true");
  await picker.getByRole("button", { name: "Advanced" }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".page__subtitle--description")).toHaveCount(0);
  await page.getByRole("button", { name: "About Meetings" }).click();
  await expect(help).toContainText("Working sessions");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator(".page__subtitle").filter({ hasText: /Working sessions/ })).toBeVisible();
});
