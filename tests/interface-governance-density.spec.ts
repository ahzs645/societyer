import { expect, test } from "@playwright/test";

test("documents keep the register in reach and expose complete queues on demand", async ({ page }) => {
  await page.goto("/demo/app/documents");
  const quick = page.locator(".document-quick-access");
  const summary = quick.locator("summary");
  const action = quick.getByRole("link", { name: /FY2025 financial statements/ });
  const filters = page.locator('[aria-label="Document filters"]');
  await expect(summary).toContainText("Action required 4");
  await expect(action).toBeHidden();
  await expect(filters).toBeInViewport();
  await summary.press("Enter");
  await expect(action).toBeVisible();
  const mobile = page.viewportSize()!.width <= 760;
  const queue = mobile ? quick.getByRole("tabpanel", { name: "Action required" }) : quick.locator(".document-queue-card").filter({ hasText: "Action required" });
  await queue.getByRole("button", { name: "Show 1 more" }).click();
  await expect(queue.getByRole("link")).toHaveCount(4);
  await queue.getByRole("button", { name: "Show less" }).click();
  await expect(queue.getByRole("link")).toHaveCount(3);
  if (mobile) {
    await quick.getByRole("tab", { name: /Recent/ }).click();
    await expect(quick.getByRole("tabpanel", { name: "Recent documents" })).toBeVisible();
  } else {
    await expect(quick.getByRole("heading", { name: "Recent documents" })).toBeVisible();
  }
  await summary.click();
  await expect(quick.getByRole("link")).toHaveCount(0);
  await expect(filters).toBeInViewport();
});

test("a member has one copy of their contact details and a working return link", async ({ page }) => {
  await page.goto("/demo/app/members/static_member_mina");
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "Contact", exact: true })).toBeVisible();
  await expect(main.getByText("mina@riverside.example", { exact: true })).toHaveCount(1);
  await expect(main.getByText("Phone", { exact: true })).toHaveCount(0);
  await expect(main.getByText("Voting", { exact: true })).toBeVisible();
  const back = main.locator('a[href="/demo/app/members"]:visible');
  await expect(back).toHaveCount(1);
  await back.click();
  await expect(page.getByRole("heading", { name: "Members", level: 1 })).toBeVisible();
});

test("meeting status stays beside its action without a duplicate notice date", async ({ page }) => {
  await page.goto("/demo/app/meetings/static_meeting_board_q2");
  const summary = page.locator(".meeting-governance-strip");
  await expect(summary.getByRole("button", { name: "Mark sent" })).toBeVisible();
  await expect(summary.getByRole("button", { name: "Record approval" })).toBeVisible();
  await expect(summary.getByRole("button", { name: "Schedule", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Meeting details" })).toBeVisible();
  await expect(page.getByText("Notice sent", { exact: true })).toHaveCount(0);
  expect(await summary.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(2);
});

test("organization overview shows the registration number once and keeps it on related tabs", async ({ page }) => {
  await page.goto("/demo/app/society");
  const number = "S-0076543";
  await expect(page.getByRole("region", { name: "Key facts" })).toContainText(number);
  await expect(page.locator(".org-profile-facts")).not.toContainText(number);
  await expect(page.getByRole("heading", { name: "Coming up" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Needs attention" })).toHaveCount(0);
  await page.getByRole("tab", { name: "Offices & contacts" }).click();
  await expect(page.locator(".org-profile-facts")).toContainText(number);
});

test("directors keep outstanding consent, citations and review visible beside optional guidance", async ({ page }) => {
  await page.goto("/demo/app/directors");
  const flag = page.locator(".flag").filter({ hasText: "Consent to act isn't verified" });
  await expect(flag.getByRole("button", { name: "Review", exact: true })).toBeVisible();
  await expect(flag.getByRole("button", { name: /Societies Act/ })).toBeVisible();
  const help = flag.getByRole("button", { name: "How director consent is recorded" });
  await help.click();
  await expect(page.getByText(/Under the Societies Act, a director consents/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(help).toHaveAttribute("aria-expanded", "false");
});

test("task totals appear once between the current register and its filters", async ({ page }) => {
  await page.goto("/demo/app/tasks");
  const view = page.getByRole("button", { name: /^Task view:/ });
  await expect(page.getByRole("heading", { name: "Tasks", level: 1 })).toBeVisible();
  if (await view.isVisible()) await view.click();
  const register = page.getByRole("tablist", { name: "Task register" });
  await expect(register.getByRole("tab", { name: /^Current \(\d+\)/ })).toBeVisible();
  const filters = page.getByRole("group", { name: "Show tasks" });
  await expect(filters.getByRole("button", { name: "All", exact: true })).toBeVisible();
  await expect(filters.getByRole("button", { name: /^Open\s*\d+/ })).toBeVisible();
});
