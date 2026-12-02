import { expect, test, type Page } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { completeGuidedOrganizationSetup } from "./helpers/guidedSetup";

const archive = "https://paperless.example.test";

async function connectArchiveFixture(page: Page) {
  await page.evaluate(async baseUrl => {
    const { workspaceId } = JSON.parse(localStorage.getItem("societyer:app-runtime")!);
    const name = (await indexedDB.databases()).find(row => row.name?.startsWith("societyer-local") && row.name.includes(workspaceId))!.name!;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open(name); open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error);
    });
    const tx = db.transaction("records", "readwrite");
    const records = tx.objectStore("records");
    const read = records.index("table").get("societies");
    read.onsuccess = () => {
      const societyId = read.result.id, id = "picker-connection";
      const value = { _id: id, societyId, baseUrl, status: "connected", connectedAtISO: new Date().toISOString(),
        mode: "browser", autoUpload: false, autoCreateTags: false, demo: false };
      records.put({ table: "paperlessConnections", key: `paperlessConnections:${id}`, societyId, id, value });
      localStorage.setItem(`societyer.paperless.browserToken:${societyId}:${baseUrl}`, "fixture-device-token");
    };
    await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); });
    db.close();
  }, archive);
}

test("preview a Paperless certificate by search or link and confirm the certificate attachment", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/setup");
  await page.getByRole("button", { name: /Start a new organization/i }).click();
  await completeGuidedOrganizationSetup(page, "Picker Society");
  const openCertificate = async () => {
    await page.goto("/app/organization-setup#step-certificate");
    await page.locator("#step-certificate").getByRole("button", { name: "Record the certificate", exact: true }).click();
  };
  await openCertificate();
  const certificate = page.getByRole("dialog", { name: "Record your certificate" });
  await expect(certificate.getByRole("button", { name: "Choose file", exact: true })).toBeVisible();
  await expect(certificate.getByRole("button", { name: "Choose from Paperless" })).toHaveCount(0);
  const phaseTitle = page.locator(".setup-phase__title").first();
  // The open inspector reduces the setup column even at desktop viewport widths.
  await expect.poll(() => phaseTitle.evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThan(95);
  await connectArchiveFixture(page);

  const doc = { id: 1644, title: "Official certificate", created_date: "2025-01-20", original_file_name: "certificate.png" };
  let originals = 0;
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Certificate of incorporation");
  const previewPdf = Buffer.from(await pdf.save());
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/qXYAAAAASUVORK5CYII=", "base64");
  await page.route(archive + "/**", async route => {
    const req = route.request(), url = new URL(req.url());
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization", "Access-Control-Allow-Methods": "GET" } });
    expect((await req.allHeaders()).authorization).toBe("Token fixture-device-token");
    if (url.pathname === "/api/documents/") return route.fulfill({ json: { results: url.searchParams.get("query") === "absent" ? [] : [doc], next: null } });
    if (url.pathname === "/api/documents/1644/") return route.fulfill({ json: doc });
    if (url.pathname === "/api/documents/1644/preview/") return route.fulfill({ contentType: "application/pdf", body: previewPdf });
    expect(url.pathname + url.search).toBe("/api/documents/1644/download/?original=true");
    originals++;
    return route.fulfill({ contentType: "image/png", body: png });
  });
  await page.reload();
  await openCertificate();
  await certificate.getByRole("button", { name: "Choose from Paperless" }).click();
  const picker = page.getByRole("dialog", { name: "Choose from Paperless" });
  const search = picker.getByRole("searchbox", { name: "Search Paperless" });
  await search.fill("absent");
  await expect(picker.getByText("No documents found.")).toBeVisible();
  await search.fill("https://another.example.test/documents/1644/details");
  await expect(picker.getByRole("alert")).toContainText("this workspace");
  await search.fill(archive + "/documents/1644/details");
  await expect(picker.locator('canvas[aria-label="PDF page 1"]')).toBeVisible();
  expect(originals).toBe(0);
  await picker.getByRole("button", { name: "Link this document" }).click();
  await expect(picker).toHaveCount(0);
  const confirmation = certificate.getByRole("status");
  await expect(confirmation).toContainText("Certificate linked from Paperless");
  await expect(confirmation).toContainText(doc.title);
  await expect(confirmation.getByRole("link", { name: "Open in Paperless" })).toHaveAttribute("href", archive + "/documents/1644/details");
  const drop = certificate.getByRole("group", { name: "Certificate upload" });
  await expect(drop).toHaveCount(0);
  expect(originals).toBe(0);

  await certificate.getByRole("button", { name: "Change certificate" }).click();
  await expect(drop).toBeVisible();
  await certificate.getByRole("button", { name: "Keep current certificate" }).click();
  await expect(confirmation).toContainText(doc.title);
  await expect(drop).toHaveCount(0);
  await certificate.getByRole("button", { name: "Change certificate" }).click();
  await drop.locator('input[type="file"]').setInputFiles({ name: "wrong.txt", mimeType: "text/plain", buffer: Buffer.from("wrong type") });
  await expect(drop).toContainText("That file type isn't supported");
  await expect(certificate.getByText("Certificate uploaded", { exact: true })).toHaveCount(0);
  await drop.locator('input[type="file"]').setInputFiles({ name: "replacement.pdf", mimeType: "application/pdf", buffer: previewPdf });
  await expect(confirmation).toContainText("Certificate uploaded");
  await expect(confirmation).toContainText("replacement.pdf");
  await expect(drop).toHaveCount(0);
  await expect(confirmation.getByRole("link")).toHaveCount(0);

  // The compact bill uploader uses the same picker and keeps the device chooser accessible.
  await page.goto("/app/bills");
  await page.getByRole("button", { name: "Upload bill", exact: true }).click();
  const compact = page.getByRole("dialog", { name: "Choose a file", exact: true });
  const fileChooser = page.waitForEvent("filechooser");
  await compact.getByRole("button", { name: "Choose from device" }).click();
  expect((await fileChooser).isMultiple()).toBe(false);
  await expect(compact).toHaveCount(0);
  expect(originals).toBe(0);
  await page.getByRole("button", { name: "Upload bill", exact: true }).click();
  await compact.getByRole("searchbox").fill("1644");
  await expect(compact.locator('canvas[aria-label="PDF page 1"]')).toBeVisible();
  await compact.getByRole("button", { name: "Link this document" }).click();
  await expect(page).toHaveURL(/[?&]edit=[^&]+/);
});
