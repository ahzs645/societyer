import { test, expect, type Locator, type Page, type TestInfo } from "@playwright/test";
import { PDFDocument, StandardFonts } from "pdf-lib";

// Receipt capture at desktop, touch-phone and narrow-phone sizes on the local
// demo workspace: an emailed receipt is uploaded and read, the details are
// checked and confirmed by touch, the Email and reading drawer fits a 360px
// screen, and an uploaded bill PDF opens as a prefilled draft.

const BC_RECEIPT = [
  "HILLCREST HARDWARE",
  "123 Main St, Victoria BC",
  "Invoice # 55821",
  "Date: 2026-11-03",
  "Subtotal 48.00",
  "GST 5% 2.40",
  "PST 7% 3.36",
  "TOTAL $53.76",
];

function receiptEmail(): Buffer {
  return Buffer.from(
    [
      "From: Hillcrest Hardware <orders@hillcrest.example>",
      "To: treasurer@example.org",
      "Subject: Your Hillcrest Hardware receipt",
      "Date: Tue, 03 Nov 2026 10:15:00 -0800",
      "Content-Type: text/plain; charset=UTF-8",
      "",
      ...BC_RECEIPT,
      "",
      "Thank you for shopping with us.",
    ].join("\r\n"),
  );
}

async function billPdf(): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([420, 595]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const lines = ["Coastal Hydro", "Invoice # INV-2231", "Invoice date: 2026-10-12", "Subtotal 153.70", "GST 7.68", "Total due $161.38"];
  lines.forEach((line, index) => page.drawText(line, { x: 40, y: 540 - index * 22, size: 12, font }));
  return Buffer.from(await pdf.save());
}

const touch = (testInfo: TestInfo) => Boolean(testInfo.project.use.hasTouch);
async function press(locator: Locator, testInfo: TestInfo) {
  await locator.scrollIntoViewIfNeeded();
  if (touch(testInfo)) await locator.tap();
  else await locator.click();
}

/** The page, the open drawer and every nested element stay inside the viewport. */
async function noOverflow(page: Page, testInfo: TestInfo, stage: string) {
  const result = await page.evaluate(() => {
    const viewport = document.documentElement.clientWidth;
    const scopes = [...document.querySelectorAll<HTMLElement>(".page, [role=dialog]")].filter((element) => element.getBoundingClientRect().width > 0);
    return {
      viewport,
      documentWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      scopes: scopes.map((element) => ({ class: element.className.toString().slice(0, 80), clientWidth: element.clientWidth, scrollWidth: element.scrollWidth, right: element.getBoundingClientRect().right })),
      offenders: scopes
        .flatMap((scope) => [...scope.querySelectorAll<HTMLElement>("*")])
        .filter((element) => {
          const rect = element.getBoundingClientRect();
          if (rect.width === 0 || rect.right <= viewport + 2) return false;
          // Content inside a horizontal scroll surface may extend past the screen.
          for (let parent = element.parentElement; parent; parent = parent.parentElement) {
            const overflowX = getComputedStyle(parent).overflowX;
            if ((overflowX === "auto" || overflowX === "scroll") && parent.getBoundingClientRect().right <= viewport + 2) return false;
          }
          return true;
        })
        .slice(0, 20)
        .map((element) => ({ tag: element.tagName, class: element.className.toString().slice(0, 100), right: element.getBoundingClientRect().right, text: element.textContent?.slice(0, 60) })),
    };
  });
  await testInfo.attach(`${stage}-viewport`, { body: JSON.stringify(result, null, 2), contentType: "application/json" });
  expect(result.documentWidth, `${stage}: document width`).toBeLessThanOrEqual(result.viewport + 2);
  expect(result.bodyWidth, `${stage}: body width`).toBeLessThanOrEqual(result.viewport + 2);
  for (const scope of result.scopes) {
    expect(scope.right, `${stage}: ${scope.class} fits the viewport`).toBeLessThanOrEqual(result.viewport + 2);
    expect(scope.scrollWidth, `${stage}: ${scope.class} has no sideways scroll`).toBeLessThanOrEqual(scope.clientWidth + 2);
  }
  expect(result.offenders, `${stage}: nothing pokes past the screen`).toEqual([]);
}

/** On touch screens every button, field and switch in the scope is at least 40px tall. */
async function tapTargets(scope: Locator, testInfo: TestInfo, stage: string) {
  if (!touch(testInfo)) return;
  const small = await scope.evaluate((root) =>
    [...root.querySelectorAll<HTMLElement>("button, input:not([type=checkbox]):not([type=file]):not([type=hidden]), textarea, select, label.check-row, a.btn")]
      .filter((element) => element.offsetParent !== null && element.getBoundingClientRect().width > 0)
      .filter((element) => {
        const hitArea = getComputedStyle(element, "::after");
        return Math.max(element.offsetHeight, hitArea.content === '""' ? Number.parseFloat(hitArea.height) || 0 : 0) < 40;
      })
      .map((element) => `${element.tagName}.${element.className.toString().slice(0, 60)} "${(element.textContent || element.getAttribute("aria-label") || "").trim().slice(0, 40)}" ${element.offsetHeight}px`),
  );
  expect(small, `${stage}: tap targets of at least 40px`).toEqual([]);
}

/** Text in the scope wraps or ellipsizes instead of being clipped. */
async function noClippedText(scope: Locator, stage: string) {
  const clipped = await scope.evaluate((root) =>
    [...root.querySelectorAll<HTMLElement>("p, span, strong, code, h3, h4, li, label")]
      .filter((element) => element.offsetParent !== null && element.children.length === 0 && (element.textContent ?? "").trim())
      .filter((element) => {
        const style = getComputedStyle(element);
        if (style.textOverflow === "ellipsis") return false;
        return element.scrollWidth > element.clientWidth + 2 && style.overflowX !== "visible";
      })
      .map((element) => `${element.tagName}.${element.className.toString().slice(0, 60)} "${element.textContent?.trim().slice(0, 40)}"`),
  );
  expect(clipped, `${stage}: no clipped text`).toEqual([]);
}

async function headerAction(page: Page, testInfo: TestInfo, name: string) {
  const direct = page.getByRole("button", { name, exact: true });
  if (await direct.isVisible()) return press(direct, testInfo);
  await press(page.getByRole("button", { name: "More actions", exact: true }), testInfo);
  await press(page.getByRole("menuitem", { name, exact: true }), testInfo);
}

test("receipts are read, checked and confirmed, and the email drawer fits, at each viewport", async ({ page }, testInfo) => {
  page.setDefaultTimeout(30_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });

  await page.goto("/demo/app/financials/receipt-inbox");
  await expect(page.getByRole("heading", { name: "Receipt inbox", exact: true })).toBeVisible();
  await expect(page.locator(".receipt-inbox__list > li").first()).toBeVisible();
  await noOverflow(page, testInfo, "inbox");

  // Phones can open the camera: the upload takes photos and PDFs, and a separate input captures a photo.
  const accepts = await page.locator(".receipt-upload input[type=file]").evaluateAll((inputs) => inputs.map((input) => ({ accept: input.getAttribute("accept") ?? "", capture: input.getAttribute("capture") })));
  expect(accepts.some((input) => input.accept.includes("image/*") && input.accept.includes("application/pdf")), "the upload accepts photos and PDFs").toBe(true);
  expect(accepts.some((input) => input.capture === "environment" && input.accept.includes("image/*")), "a camera input exists").toBe(true);
  const camera = page.getByRole("button", { name: "Take a photo", exact: true });
  if (touch(testInfo)) {
    await expect(camera).toBeVisible();
    await tapTargets(page.locator(".receipt-upload"), testInfo, "camera");
    await page.locator('input[capture="environment"]').setInputFiles({
      name: "camera-fixture.png",
      mimeType: "image/png",
      buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aYz8AAAAASUVORK5CYII=", "base64"),
    });
    await expect(page.locator(".receipt-inbox__list > li").filter({ hasText: "camera-fixture.png" })).toHaveCount(1);
  } else {
    await expect(camera).toBeHidden();
  }

  // Upload an emailed receipt: it is read in the browser and prefilled.
  const fileName = `hillcrest-${testInfo.project.name}.eml`;
  await page.locator(".receipt-inbox__drop input[type=file]").setInputFiles({ name: fileName, mimeType: "message/rfc822", buffer: receiptEmail() });
  await expect(page.getByText("added to the inbox", { exact: false }).first()).toBeVisible();
  const item = page.locator(".receipt-inbox__list > li").filter({ hasText: fileName });
  await expect(item).toHaveCount(1);
  const toggle = item.getByRole("button", { name: /Details from the receipt/ });
  await expect(toggle).toContainText("Total $53.76");
  await expect(toggle).toContainText("GST $2.40");
  await press(toggle, testInfo);
  const panel = item.locator(".receipt-reading__body");
  await expect(panel).toBeVisible();
  await expect(panel.getByLabel(/^Total/)).toHaveValue("53.76");
  await expect(panel.getByLabel(/^PST/)).toHaveValue("3.36");
  await expect(panel.getByLabel(/^Subtotal/)).toHaveValue("48.00");
  await expect(panel.getByLabel(/^Number/)).toHaveValue("55821");
  await expect(item.getByLabel("Amount", { exact: true })).toHaveValue("53.76");
  await noOverflow(page, testInfo, "reading-open");
  await tapTargets(item.locator(".receipt-reading"), testInfo, "reading-open");

  // A long vendor name wraps; confirm the details by touch.
  const longVendor = "Hillcrest Hardware and Building Supply Co-operative of Greater Victoria (Langford Yard Location)";
  const vendor = panel.getByLabel(/^Vendor/);
  await press(vendor, testInfo);
  await vendor.fill(longVendor);
  await press(panel.getByRole("button", { name: "Confirm details", exact: true }), testInfo);
  await expect(page.getByText("Receipt details confirmed").first()).toBeVisible();
  await expect(toggle).toContainText("Confirmed");
  await expect(item.getByLabel("Merchant", { exact: true })).toHaveValue(longVendor);
  await noOverflow(page, testInfo, "reading-confirmed");
  await noClippedText(item, "reading-confirmed");
  await item.screenshot({ path: testInfo.outputPath(`${testInfo.project.name}-receipt-item.png`) });
  await page.screenshot({ path: testInfo.outputPath(`${testInfo.project.name}-inbox.png`) });

  // The Email and reading drawer is usable at this width.
  await headerAction(page, testInfo, "Email and reading");
  const drawer = page.getByRole("dialog");
  await expect(drawer.getByText("Forward receipts by email", { exact: true })).toBeVisible();
  await expect(drawer.getByText("Reading with AI", { exact: true })).toBeVisible();
  const box = await drawer.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box && box.x >= -1 && box.x + box.width <= viewport.width + 1, "the drawer fits the screen").toBe(true);
  // A real forwarding address is long and has no spaces; it must wrap inside the drawer.
  await drawer.locator(".receipt-capture__section").first().evaluate((section) => {
    const row = document.createElement("div");
    row.className = "receipt-capture__address";
    row.innerHTML = '<code>receipts-k3q7m2x9w4p8z6c5v2b7n4h3j2@receipts.a-long-society-name.example.org</code><button type="button" class="btn btn--sm">Copy</button>';
    section.append(row);
  });
  await noOverflow(page, testInfo, "email-drawer");
  await noClippedText(drawer, "email-drawer");
  for (const section of await drawer.getByRole("region").all()) {
    await tapTargets(section, testInfo, "email-drawer");
  }
  await page.screenshot({ path: testInfo.outputPath(`${testInfo.project.name}-email-drawer.png`) });
  await press(drawer.getByRole("button", { name: /close/i }).first(), testInfo);
  await expect(drawer).toBeHidden();

  // A synthetic bank transaction can be suggested, then linked by the reviewer.
  const match = page.locator(".receipt-inbox__list > li").filter({ hasText: "Greenway-Market" });
  await expect(match.getByRole("list", { name: "Suggested transactions" })).toContainText("High confidence");
  await press(match.getByRole("button", { name: "Match", exact: true }), testInfo);
  await expect(match).toHaveCount(0);
  await press(page.getByRole("tab", { name: /^Linked/ }), testInfo);
  await expect(match).toContainText("Greenway Market");

  expect(errors, "no console errors").toEqual([]);
});

test("an uploaded bill PDF opens as a prefilled draft at each viewport", async ({ page }, testInfo) => {
  page.setDefaultTimeout(30_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });

  await page.goto("/demo/app/bills");
  await expect(page.getByRole("heading", { name: "Bills", exact: true })).toBeVisible();
  await noOverflow(page, testInfo, "bills");

  // Lists wider than a phone scroll sideways in one surface, not inside nested ones.
  const surfaces = await page.locator(".page").evaluate((root) =>
    [...root.querySelectorAll<HTMLElement>("*")].filter((element) => {
      const overflowX = getComputedStyle(element).overflowX;
      return (overflowX === "auto" || overflowX === "scroll") && element.scrollWidth > element.clientWidth + 2 && element.querySelector("table");
    }).map((element) => [...element.querySelectorAll<HTMLElement>("*")].filter((inner) => {
      const overflowX = getComputedStyle(inner).overflowX;
      return (overflowX === "auto" || overflowX === "scroll") && inner.scrollWidth > inner.clientWidth + 2;
    }).length),
  );
  for (const nested of surfaces) expect(nested, "a table scrolls in one surface").toBe(0);

  await page.locator("input[type=file]").first().setInputFiles({ name: `coastal-hydro-${testInfo.project.name}.pdf`, mimeType: "application/pdf", buffer: await billPdf() });
  await expect(page.getByText("Details were read from the file", { exact: false }).first()).toBeVisible();
  const drawer = page.getByRole("dialog");
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("textbox", { name: "Bill #", exact: true })).toHaveValue("INV-2231");
  await expect(drawer.getByLabel("Amount for line 1")).toHaveValue("161.38");
  await noOverflow(page, testInfo, "bill-draft");
  await page.screenshot({ path: testInfo.outputPath(`${testInfo.project.name}-bill-draft.png`) });

  expect(errors, "no console errors").toEqual([]);
});
