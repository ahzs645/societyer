import { expect, test, type Locator, type Page } from "@playwright/test";

async function fitsViewport(page: Page) {
  const size = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
    page: document.querySelector(".sales-tax-page")?.scrollWidth,
    pageWidth: document.querySelector(".sales-tax-page")?.clientWidth,
  }));
  expect(size.document).toBeLessThanOrEqual(size.viewport + 2);
  expect(size.page).toBeLessThanOrEqual((size.pageWidth ?? 0) + 2);
}

async function panSourceTable(page: Page, wrapper: Locator) {
  const session = await page.context().newCDPSession(page);
  try {
    await wrapper.scrollIntoViewIfNeeded();
    const rect = await wrapper.boundingBox();
    expect(rect).toBeTruthy();
    const left = rect!.x + 18, right = rect!.x + rect!.width - 18;
    const y = rect!.y + Math.min(72, rect!.height / 2);
    for (let swipe = 0; swipe < 4; swipe++) {
      await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: right, y }] });
      for (let step = 1; step <= 8; step++) {
        await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: right + (left - right) * step / 8, y }] });
      }
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
    await expect.poll(() => wrapper.evaluate((element) => element.scrollWidth - element.clientWidth - element.scrollLeft)).toBeLessThanOrEqual(2);
  } finally {
    await session.detach();
  }
}

test("sales tax settings, returns and filing history work in a local workspace", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date("2026-12-01T20:00:00Z"));
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Sales tax now sits with Books settings and the change log, not on the accounting tabs.
  await page.goto("/app/financials/books-settings", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Sales tax", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Sales tax", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("group", { name: "Registered for GST/HST", exact: true }).getByText("Yes", { exact: true }).click();
  await page.getByRole("group", { name: "Registered to collect B.C. PST", exact: true }).getByText("Yes", { exact: true }).click();
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Sales tax settings saved")).toBeVisible();

  await page.getByRole("button", { name: "GST/HST return", exact: true }).click();
  await expect(page.getByRole("table").getByRole("row", { name: /^106 / })).toBeVisible();
  await fitsViewport(page);
  await page.screenshot({ path: testInfo.outputPath("gst-return.png") });
  const sourceButton = page.getByRole("button", { name: "View source records for 101" });
  if (testInfo.project.use.hasTouch) await sourceButton.tap();
  else await sourceButton.click();
  const sources = page.getByRole("dialog", { name: /Sales and other revenue/ });
  const sourceTable = sources.getByTestId("sales-tax-facts-scroll");
  await expect(sourceTable).toBeVisible();
  if (testInfo.project.use.hasTouch) await panSourceTable(page, sourceTable);
  await sources.getByRole("button", { name: "Close drawer", exact: true }).click();
  await page.getByText("Enter adjustments", { exact: true }).click();
  await page.getByRole("textbox", { name: "Adjustment amount for 104", exact: true }).fill("25.00");
  await expect(page.getByRole("table").getByRole("row", { name: /^104 / })).toContainText("$25.00");
  await page.getByRole("textbox", { name: "Supporting note for 104", exact: true }).fill("Test adjustment");
  await page.getByRole("button", { name: "Mark as filed" }).click();
  let drawer = page.getByRole("dialog", { name: "Mark as filed" });
  await drawer.getByRole("textbox", { name: "Reference" }).fill("LOCAL-GST-01");
  const fileButton = drawer.getByRole("button", { name: "Mark as filed" });
  if (testInfo.project.use.hasTouch) {
    expect((await fileButton.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await fileButton.tap();
  } else await fileButton.click();
  await expect(page.getByText("Filing recorded")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Filing history" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("table").getByRole("row", { name: /^104 / })).toContainText("$25.00");
  await expect(page.getByText("The current books differ from the filed figures shown below.")).toHaveCount(0);
  await page.getByRole("button", { name: "Reopen worksheet" }).click();
  drawer = page.getByRole("dialog", { name: "Reopen worksheet" });
  await drawer.getByRole("textbox", { name: "Reason for reopening" }).fill("Local test correction");
  await drawer.getByRole("button", { name: "Reopen worksheet" }).click();
  await expect(page.getByText("Worksheet reopened")).toBeVisible();

  await page.getByRole("button", { name: "B.C. PST return", exact: true }).click();
  await expect(page.getByRole("table").getByRole("row", { name: /^H / })).toBeVisible();
  await expect(page.getByRole("table").getByRole("row", { name: /^I / })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Include commission", exact: false })).not.toBeChecked();
  await fitsViewport(page);
  await page.screenshot({ path: testInfo.outputPath("pst-return.png") });

  await page.getByRole("button", { name: "GST66 rebate", exact: true }).click();
  await expect(page.getByRole("heading", { name: "GST66 worksheet" })).toBeVisible();
  await expect(page.getByText("This worksheet covers the federal rebate", { exact: false })).toBeVisible();
  await fitsViewport(page);
  await page.screenshot({ path: testInfo.outputPath("gst66.png") });
  await page.goto("/app/bills?edit=new", { waitUntil: "domcontentloaded" });
  const bill = page.getByRole("dialog", { name: "New bill" });
  await bill.getByRole("button", { name: "Account for line 1" }).click();
  await page.getByRole("option").first().click();
  await bill.getByRole("textbox", { name: "Amount for line 1" }).fill("100.00");
  await bill.getByRole("button", { name: "Tax for line 1" }).click();
  await page.getByRole("option", { name: /^GST 5% \+ PST 7%/ }).click();
  await bill.getByRole("checkbox", { name: "Amount includes tax" }).uncheck();
  await bill.getByRole("checkbox", { name: "Exclude from input tax credits" }).check();
  await expect(bill.locator(".tax-breakdown")).toContainText("$112.00");
  await bill.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(page.getByText("Draft saved", { exact: false })).toBeVisible();
  expect(errors).toEqual([]);
});
