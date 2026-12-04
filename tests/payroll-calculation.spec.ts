import { assertPayrollFits, checkPayrollResponsiveViewport, watchPayrollResponsiveErrors } from "./helpers/payrollResponsiveChecks";
import { test, expect, type Download, type Locator, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import type { PayrollWorkspace } from "../src/features/businessRegisters/types";
import { payRunHref, payrollRemittanceHref } from "../src/features/businessRegisters/payrollLinks";

test.beforeEach(watchPayrollResponsiveErrors);
test.afterEach(checkPayrollResponsiveViewport);

async function pick(scope: Locator, label: string, option: string) {
  await scope.getByLabel(label, { exact: true }).click();
  await scope.page().getByRole("option", { name: option, exact: true }).click();
}
async function checked(scope: Locator, label: string | RegExp) {
  const input = scope.getByRole("checkbox", { name: label, exact: typeof label === "string" });
  if (!await input.isChecked()) await input.locator("xpath=ancestor::label[1]").click();
  await expect(input).toBeChecked();
}
async function csv(download: Download) { return readFile((await download.path())!, "utf8"); }
async function tools(page: Page) {
  await page.goto("/app/payroll/calculator?tab=tools");
  await expect(page.getByRole("heading", { name: "Payroll calculator", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Mileage reimbursement calculator", exact: true })).toBeVisible();
}

async function inspectPdf(download: Download) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const document = await getDocument({ data: new Uint8Array(await readFile((await download.path())!)), useSystemFonts: true, disableFontFace: true }).promise;
  let text = "";
  for (let number = 1; number <= document.numPages; number++) text += (await (await document.getPage(number)).getTextContent()).items.map((item: any) => item.str ?? "").join(" ") + " ";
  const pages = document.numPages; await document.destroy(); return { text: text.replace(/\s+/g, " "), pages };
}

async function createRegisterWorkspace(page: Page) {
  await page.clock.setFixedTime(new Date("2026-10-15T16:00:00Z"));
  await page.goto("/app/payroll");
  await expect(page.getByRole("heading", { name: "Payroll", exact: true })).toBeVisible();
  return page.evaluate(async () => {
    const { localDataClient: client } = await import("/src/lib/localDataClient.ts");
    const { setStoredSocietyId } = await import("/src/hooks/useSociety.ts");
    const { setStoredUserId } = await import("/src/hooks/useCurrentUser.ts");
    const { societyId } = await client.mutation("society:createWorkspace", {
      name: "Synthetic payroll register", jurisdictionCode: "CA-BC", seedDocumentPackets: false,
    });
    setStoredSocietyId(societyId);
    const users = await client.query("users:list", { societyId });
    setStoredUserId(users.find((user: { role: string }) => user.role === "Owner")._id);
    return societyId;
  });
}

function readRegister(page: Page, societyId: string): Promise<PayrollWorkspace> {
  return page.evaluate(async (id) => {
    const { localDataClient: client } = await import("/src/lib/localDataClient.ts");
    return client.query("payroll:workspace", { societyId: id });
  }, societyId);
}

test("manual payroll records save and reopen in a workspace with no setup or provider", async ({ page }, info) => {
  const societyId = await createRegisterWorkspace(page);
  await page.reload();
  await expect(page.getByText("Manual entry is available without setup.", { exact: true })).toBeVisible();
  const enter = page.getByRole("button", { name: "Enter pay run manually" });
  await expect(enter).toBeVisible();
  await assertPayrollFits(page);
  await info.attach("empty-manual-register", { body: await page.screenshot(), contentType: "image/png" });
  await enter.click();
  const manual = page.getByRole("dialog", { name: "New pay run", exact: true });
  await manual.getByLabel("Taxable gross pay", { exact: true }).fill("100.00");
  await manual.getByLabel("Combined income tax withheld", { exact: true }).fill("12.00");
  await manual.getByLabel("Net pay", { exact: true }).fill("88.00");
  await manual.getByLabel("Notes", { exact: true }).fill("October payroll register");
  await manual.getByRole("button", { name: "Save", exact: true }).click();
  await expect(manual).toBeHidden();
  await page.reload();
  const { runs, remittances } = await readRegister(page, societyId);
  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({ source: "manual", grossCents: 10000, incomeTaxCents: 1200, netCents: 8800 });
  expect(runs[0].providerName).toBeUndefined();
  await page.goto(payRunHref(runs[0]._id));
  const edit = page.getByRole("dialog", { name: "Pay run", exact: true });
  await expect(edit.getByLabel("Notes", { exact: true })).toHaveValue("October payroll register");
  await edit.getByLabel("Notes", { exact: true }).fill("Checked against the October register");
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit).toBeHidden();

  expect(remittances).toHaveLength(1);
  await page.goto(payrollRemittanceHref(remittances[0]._id));
  const receipt = page.getByRole("dialog", { name: /Remittance for/ });
  await receipt.getByLabel("CRA payroll account for this payment").fill("123456789RP0001");
  await receipt.getByLabel("Confirmation number").fill("TEST-RECEIPT-12");
  await receipt.getByRole("button", { name: "Record payment" }).click();
  await expect(receipt).toBeHidden();
  await page.reload();
  const saved = await readRegister(page, societyId);
  expect(saved.runs[0].notes).toBe("Checked against the October register");
  expect(saved.remittances[0]).toMatchObject({ paidCents: 1200, status: "paid", payrollAccountNumber: "123456789RP0001", confirmationNumber: "TEST-RECEIPT-12" });
  expect(saved.settings).toEqual({ remitterType: "regular" });
  await page.evaluate(async (societyId) => {
    const { localDataClient: client } = await import("/src/lib/localDataClient.ts");
    await client.mutation("costPlanning:savePeriod", { societyId, fields: {
      name: "Autumn", startDate: "2026-09-01", endDate: "2026-12-31", currency: "CAD",
      allocationCents: 0, openingBalanceCents: 0, reserveCents: 0, basis: "cash", includePlanned: true,
    } });
  }, societyId);
  await page.goto("/app/financials/planning");
  await expect(page.getByText("Manual entry is available without setup.", { exact: true })).toBeVisible();
});

test("manual payroll records include draft slips and records of employment without staff or setup", async ({ page }) => {
  const societyId = await createRegisterWorkspace(page);
  await page.reload();
  await page.getByRole("tab", { name: /Year-end slips/ }).click();
  await page.getByRole("button", { name: "New slip", exact: true }).click();
  const slip = page.getByRole("dialog", { name: "New slip", exact: true });
  await slip.getByLabel("Recipient", { exact: true }).fill("Example recipient");
  await slip.getByLabel("Employment income").fill("100.00");
  await slip.getByRole("button", { name: "Save", exact: true }).click();
  await expect(slip).toBeHidden();
  await page.getByRole("tab", { name: /Records of employment/ }).click();
  await page.getByRole("button", { name: "New record of employment", exact: true }).click();
  const roe = page.getByRole("dialog", { name: "New record of employment", exact: true });
  await roe.getByLabel("Employee name", { exact: true }).fill("Example recipient");
  await roe.getByLabel("Last day paid", { exact: true }).click();
  const date = page.getByRole("textbox", { name: "Type a date", exact: true });
  await date.fill("2026-10-15");
  await date.press("Enter");
  await roe.getByRole("button", { name: "Save", exact: true }).click();
  await expect(roe).toBeHidden();
  await page.reload();
  const saved = await readRegister(page, societyId);
  expect(saved.slips).toEqual([expect.objectContaining({ recipientName: "Example recipient", status: "draft", employmentIncomeCents: 10000 })]);
  expect(saved.roes).toEqual([expect.objectContaining({ employeeName: "Example recipient", lastDayPaid: "2026-10-15", status: "to_issue" })]);
  expect(saved.settings).toEqual({ remitterType: "regular" });
});

test("the register imports same-date provider runs, preserves employee lines on a note edit, and saves ordinary manual runs", async ({ page }) => {
  const societyId = await createRegisterWorkspace(page);
  const readRuns = async () => (await readRegister(page, societyId)).runs;
  await page.reload();
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByText("Import pay runs from CSV", { exact: true }).click();
  const importer = page.getByRole("dialog", { name: "Import pay runs" });
  const csv = [
    "Period start,Period end,Pay date,Employee,Employee ID,Provider run ID,Run type,Gross,Non cash taxable,Non taxable cash,CPP,CPP2,EI,Federal tax,Provincial tax,Other deductions,Employer CPP,Employer CPP2,Employer EI,Net",
    "2026-01-01,2026-01-15,2026-01-15,Alex Example,EMP-A,REG-1,regular,1000,0,0,10,2,5,100,50,,10,2,7,833",
    "2026-01-01,2026-01-15,2026-01-15,Robin Example,EMP-B,REG-1,regular,1000,0,0,10,2,5,100,50,0,10,2,7,833",
    "2026-01-01,2026-01-15,2026-01-15,Alex Example,EMP-A,BON-1,bonus,200,0,0,0,0,0,10,5,0,0,0,0,185",
  ].join("\n");
  await importer.getByLabel("Payroll provider").fill("Synthetic provider");
  await importer.locator('input[type="file"]').setInputFiles({ name: "provider.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  const submit = importer.getByRole("button", { name: "Import 2 pay runs" });
  await expect(submit).toBeDisabled();
  await expect(importer.getByRole("row").filter({ hasText: "REG-1" })).toContainText("$300.00");
  await importer.getByText("I verified that all remaining missing amounts are zero", { exact: true }).click();
  await submit.click();
  await expect(importer).toBeHidden();
  const runs = await readRuns();
  expect(runs).toHaveLength(2);
  const importedRun = runs.find((run) => run.providerRunId === "REG-1");
  if (!importedRun) throw new Error("The regular provider run is missing");
  expect(importedRun).toMatchObject({ incomeTaxCents: 30000, cpp2EmployeeCents: 400, cpp2EmployerCents: 400, missingValuesConfirmed: true });
  expect(importedRun.lines).toHaveLength(2);

  await page.goto(`/app/payroll?run=${encodeURIComponent(importedRun._id)}`);
  const editor = page.getByRole("dialog", { name: "Pay run", exact: true });
  await expect(editor.getByRole("table", { name: "Employees on this pay run" })).toContainText("Alex Example");
  await expect(editor.getByRole("button", { name: "Remove", exact: true })).toHaveCount(0);
  await editor.getByLabel("Register note", { exact: true }).fill("Reviewed against provider statement");
  await editor.getByRole("button", { name: "Save register note", exact: true }).click();
  await expect(editor).toBeHidden();
  await page.reload();
  const saved = (await readRuns()).find((run) => run._id === importedRun._id);
  expect(saved?.registerNote).toBe("Reviewed against provider statement");
  expect(saved?.notes).toBe(importedRun.notes);
  expect(saved?.lines).toEqual(importedRun.lines);

  await page.goto(`/app/payroll?run=${encodeURIComponent(importedRun._id)}`);
  await editor.getByLabel("Register note", { exact: true }).fill("");
  await editor.getByRole("button", { name: "Save register note", exact: true }).click();
  await expect(editor).toBeHidden();
  await page.reload();
  const cleared = (await readRuns()).find((run) => run._id === importedRun._id);
  expect(cleared?.lines).toEqual(importedRun.lines);
  expect(cleared?.registerNote).toBeFalsy();
  expect(cleared?.notes).toBe(importedRun.notes);

  await page.getByRole("button", { name: "New pay run", exact: true }).click();
  const manual = page.getByRole("dialog", { name: "New pay run", exact: true });
  await manual.getByLabel("Taxable gross pay", { exact: true }).fill("100.00");
  await manual.getByLabel("Net pay", { exact: true }).fill("100.00");
  await manual.getByLabel("Notes", { exact: true }).fill("Manual register entry");
  await manual.getByRole("button", { name: "Save", exact: true }).click();
  await expect(manual).toBeHidden();
  await page.reload();
  expect(await readRuns()).toContainEqual(expect.objectContaining({ notes: "Manual register entry", netCents: 10000, grossCents: 10000 }));
});

test("reviewed employer and employee setup produces a persisted, approved, frozen pay run and branded statement", async ({ page }, testInfo) => {
  page.setDefaultTimeout(30_000);
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await page.goto("/app/payroll/calculator");
  await expect(page.getByRole("heading", { name: "Payroll calculator", exact: true })).toBeVisible();
  const seeded = await page.evaluate(async () => {
    const { localDataClient: client } = await import("/src/lib/localDataClient.ts");
    const { setStoredSocietyId } = await import("/src/hooks/useSociety.ts");
    const { setStoredUserId } = await import("/src/hooks/useCurrentUser.ts");
    const created = await client.mutation("society:createWorkspace", { name: "Synthetic payroll browser", jurisdictionCode: "CA-BC", seedDocumentPackets: false, isCharity: false, isMemberFunded: false });
    const societyId = created.societyId;
    const owners = await client.query("users:list", { societyId });
    setStoredSocietyId(societyId); setStoredUserId(owners.find((row: any) => row.role === "Owner")._id);
    const employeeId = await client.mutation("employees:create", { societyId, firstName: "Avery", lastName: "Payroll browser", role: "Student assistant", startDate: "2025-01-01", birthDate: "2000-02-03", province: "ON", employmentType: "PartTime", cppExempt: false, eiExempt: false });
    const accounts: Record<string, string> = {};
    for (const [key, name, accountType] of [["wages", "Browser wages", "Expense"], ["employer", "Browser employer costs", "Expense"], ["net", "Browser net payable", "Liability"], ["deductions", "Browser deductions", "Liability"], ["benefits", "Browser benefits", "Liability"], ["bank", "Browser CAD bank", "Bank"]]) accounts[key] = await client.mutation("accounting:upsertChartAccount", { societyId, name, accountType, currency: "CAD", code: `PB${key.toUpperCase()}` });
    const { freshDocumentTemplatePreset } = await import("/shared/documentTemplatePresets.ts");
    const config = freshDocumentTemplatePreset("ddcnorth-signature"); config.name = "Payroll branded sample"; config.footer = "Payroll browser branded statement";
    if (config.design) config.design.footer = { ...config.design.footer, text: config.footer, continuationText: config.footer };
    await client.mutation("invoices:upsertTemplate", { societyId, config, makeDefault: true });
    return { societyId, employeeId, accounts };
  });
  await page.reload();
  const tab = (name: string) => page.getByRole("tablist", { name: "Payroll calculator sections", exact: true }).getByRole("tab", { name, exact: true });
  await tab("Employer setup").click();
  await page.getByRole("button", { name: "Configure employer year", exact: true }).click();
  let form = page.getByRole("form", { name: "Employer setup", exact: true });
  await pick(form, "How often people are paid", "Twice a month");
  await form.getByRole("button", { name: "Enter dates by hand instead", exact: true }).click();
  await form.getByLabel("Pay dates", { exact: true }).fill(Array.from({ length: 12 }, (_, month) => [7, 22].map(day => `2026-${String(month + 1).padStart(2, "0")}-${day.toString().padStart(2, "0")}`)).flat().join("\n"));
  for (const [label, value] of [["EI employer multiplier", "1.4"], ["Permanent establishment days in year", "365"], ["EHT opening covered through", "2025-12-31"], ["EHT opening source reference", "Reviewed synthetic opening; no earlier pay"], ["WorkSafe rate per $100", "1"], ["Annual WorkSafe assessable earnings limit", "127500.00"], ["WorkSafe classification code", "Reviewed synthetic class"], ["WorkSafe rate evidence", "Actual synthetic net-rate evidence"], ["Employer benefits per pay", "10.00"]]) await form.getByLabel(label, { exact: true }).fill(value);
  await checked(form, "EHT opening remuneration is complete and confirmed");
  await checked(form, "Default employer EI, benefits and pension assumptions reviewed for employees without overrides");
  for (const [label, account] of [["Wages expense account", "PBWAGES Browser wages"], ["Employer cost expense account", "PBEMPLOYER Browser employer costs"], ["Net pay liability account", "PBNET Browser net payable"], ["Deductions liability account", "PBDEDUCTIONS Browser deductions"], ["Benefits liability account", "PBBENEFITS Browser benefits"]]) {
    if (!await form.getByLabel(label, { exact: true }).isVisible()) await form.getByText("Optional accrual ledger mappings", { exact: true }).click();
    await pick(form, label, account);
  }
  await form.getByRole("button", { name: "Save employer setup", exact: true }).click(); await expect(form).toBeHidden();
  await expect(page.getByRole("region", { name: "Employer setup", exact: true })).toContainText("24 actual pay dates");

  await tab("Employee profiles").click(); await page.getByRole("button", { name: "New employee profile", exact: true }).click();
  form = page.getByRole("form", { name: "Employee profile", exact: true });
  await pick(form, "Employee", "Avery Payroll browser");
  for (const [label, value] of [["Profile effective from", "2025-01-01"], ["Hourly rate or salary for selected basis", "25.00"], ["Normal weekly hours", "40"], ["Average weekly hours", "40"], ["Complete work history from", "2026-04-01"], ["Complete work history through", "2026-05-16"], ["TD1 declaration reference", "Reviewed synthetic paper TD1"]]) await form.getByLabel(label, { exact: true }).fill(value);
  for (const label of ["Daily and weekly rest periods reviewed", "Year-to-date history is complete for this legal employer", "Current TD1 declaration reviewed and confirmed"]) await checked(form, label);
  await form.getByRole("button", { name: "Add funding allocation", exact: true }).click();
  await form.getByLabel("Allocation 1 label", { exact: true }).fill("Student support");
  await form.getByLabel("Allocation 1 program code", { exact: true }).fill("STUDENT");
  await form.getByRole("button", { name: "Save employee profile", exact: true }).click(); await expect(form).toBeHidden();
  await expect(page.getByRole("region", { name: "Employee profiles", exact: true })).toContainText("BC employment");

  await tab("Opening balances").click(); await page.getByRole("button", { name: "Add opening balance", exact: true }).click();
  form = page.getByRole("form", { name: "Opening balance", exact: true });
  await pick(form, "Employee", "Avery Payroll browser");
  await form.getByLabel("Opening covered through", { exact: true }).fill("2026-04-30");
  await form.getByLabel("Opening source reference", { exact: true }).fill("Confirmed zero same-employer opening");
  await checked(form, "Opening is complete for this legal employer and year");
  await form.getByRole("button", { name: "Save opening balance", exact: true }).click(); await expect(form).toBeHidden();
  await page.evaluate(async ({ societyId, employeeId }) => {
    const { localDataClient: client } = await import("/src/lib/localDataClient.ts");
    for (const day of [1, 4, 5, 6, 7, 8, 11, 12, 13, 14]) await client.mutation("payrollCalculation:saveWorkDay", { societyId, employeeId, fields: { date: `2026-05-${String(day).padStart(2, "0")}`, minutes: 480 } });
  }, seeded);
  await tab("Work & leave").click(); await page.getByRole("button", { name: "One day", exact: true }).click(); await page.getByRole("button", { name: "Add work day", exact: true }).click();
  form = page.getByRole("form", { name: "Work day", exact: true });
  await pick(form, "Employee", "Avery Payroll browser");
  await form.getByLabel("Work date", { exact: true }).fill("2026-05-15");
  await form.getByLabel("Hours worked", { exact: true }).fill("8");
  await form.getByRole("button", { name: "Save work day", exact: true }).click(); await expect(form).toBeHidden();

  await tab("Calculate").click();
  form = page.getByRole("form", { name: "Payroll run inputs", exact: true });
  await form.getByLabel("Pay period start", { exact: true }).fill("2026-05-01");
  await form.getByLabel("Pay period end", { exact: true }).fill("2026-05-15");
  await form.getByLabel("Payment date", { exact: true }).fill("2026-05-22");
  await checked(form, /Avery Payroll browser/);
  await form.getByRole("button", { name: "Preview calculation", exact: true }).click();
  const live = page.getByRole("region", { name: "Live payroll preview", exact: true });
  // The pay table shows one row per employee; the row opens the full breakdown.
  await expect(live.getByRole("region", { name: "Pay table", exact: true })).toContainText("$2,200.00");
  await expect(live).toContainText("$2,492.42");
  await expect(live.getByRole("alert")).toHaveCount(0);
  await live.getByText("Avery Payroll browser", { exact: true }).first().click();
  const breakdown = page.getByRole("dialog", { name: "Avery Payroll browser", exact: true });
  await expect(breakdown.getByRole("region", { name: "Payroll calculation result", exact: true })).toContainText("$2,200.00");
  await expect(breakdown).toContainText("Province of employment: BC");
  await page.keyboard.press("Escape");
  await live.getByRole("button", { name: "Save payroll draft", exact: true }).click();
  const saved = page.getByRole("region", { name: "Saved payroll calculation", exact: true });
  await expect(saved).toContainText("Draft Version");
  await saved.getByRole("button", { name: "Approve calculation", exact: true }).click();
  await expect(saved).toContainText("Approved Version");
  await checked(saved, /^Post this run to the ledger/);
  await saved.getByRole("button", { name: "Finalize calculation", exact: true }).click();
  await expect(saved).toContainText("Finalized Version");
  await expect(saved.getByRole("button", { name: "Edit draft inputs", exact: true })).toHaveCount(0);
  // The run's statement panel above also lists people; open the row in the pay table.
  await saved.getByRole("region", { name: "Pay table", exact: true }).getByText("Avery Payroll browser", { exact: true }).first().click();
  const downloading = page.waitForEvent("download");
  await page.getByRole("dialog", { name: "Avery Payroll browser", exact: true }).getByRole("button", { name: "Download pay statement PDF", exact: true }).click();
  const download = await downloading; await download.saveAs(testInfo.outputPath("finalized-pay-statement.pdf"));
  const pdf = await inspectPdf(download); expect(pdf.pages).toBeGreaterThan(0);
  for (const text of ["Pay statement", "Avery Payroll browser", "Payroll browser branded statement", "$2,200.00", "$2,492.42", "Employee CPP2", "finalized"]) expect(pdf.text).toContain(text);
  await page.reload(); await expect(saved).toContainText("Finalized Version");
  const stored = await page.evaluate(async ({ societyId }) => {
    const { localDataClient: client } = await import("/src/lib/localDataClient.ts");
    return { runs: (await client.query("payroll:workspace", { societyId })).runs, records: (await client.query("payrollCalculation:workspace", { societyId, collection: "calculations", year: 2026 })).page };
  }, seeded);
  expect(stored.runs).toHaveLength(1); expect(stored.runs[0].lines).toHaveLength(1); expect(stored.runs[0].lines[0].employeeId).toBe(seeded.employeeId);
  expect(stored.records).toHaveLength(1); expect(stored.records[0].status).toBe("finalized");
  expect(errors).toEqual([]);
});

test("supporting payroll tools preserve current-year mileage, exact allocated cents and actual-period disclosure", async ({ page }) => {
  page.setDefaultTimeout(30_000);
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await tools(page);
  const mileage = page.getByRole("region", { name: "Mileage reimbursement calculator", exact: true });
  await mileage.getByLabel("Travel date", { exact: true }).fill("2026-08-15");
  await mileage.getByLabel("Business kilometres", { exact: true }).fill("200");
  await mileage.getByLabel("Earlier business kilometres this calendar year", { exact: true }).fill("4900");
  await mileage.getByLabel("Business purpose", { exact: true }).fill("Student event supplies");
  for (const label of ["The employee owns the vehicle", "The allowance is based only on documented business kilometres", "No duplicate reimbursement or combined fixed allowance covers this vehicle use"]) await checked(mileage, label);
  await mileage.getByRole("button", { name: "Calculate mileage allowance", exact: true }).click();
  await expect(mileage.getByRole("heading", { name: /Reasonable-rate benchmark:/ })).toContainText("$140.00");
  let downloading = page.waitForEvent("download");
  await mileage.getByRole("button", { name: "Download mileage support CSV", exact: true }).click();
  expect(await csv(await downloading)).toContain('"140.00"');
  await mileage.getByLabel("Business kilometres", { exact: true }).fill("100");
  await expect(mileage.getByRole("button", { name: "Download mileage support CSV", exact: true })).toHaveCount(0);
  await mileage.getByLabel("Travel date", { exact: true }).fill("2027-01-01");
  await mileage.getByRole("button", { name: "Calculate mileage allowance", exact: true }).click();
  await expect(mileage.getByRole("alert")).toContainText("2026 only");

  const classification = page.getByRole("region", { name: "Payment classification review", exact: true });
  await classification.getByLabel("Payment description", { exact: true }).fill("Director honorarium");
  await classification.getByRole("button", { name: "Review payment classification", exact: true }).click();
  await expect(classification).toContainText("Classification remains unresolved");
  await pick(classification, "Reviewed relationship", "Office holder / director");
  await classification.getByLabel("Classification evidence", { exact: true }).fill("Reviewed appointment and office-holder relationship");
  await classification.getByRole("button", { name: "Review payment classification", exact: true }).click();
  await expect(classification).toContainText("Employment / office income — T4 path");

  const allocation = page.getByRole("region", { name: "Employer cost allocation calculator", exact: true });
  const fields = ["Cash remuneration (CAD)", "Unpaid vacation accrual (CAD)", "Employer CPP (CAD)", "Employer CPP2 (CAD)", "Employer EI (CAD)", "WorkSafeBC cost (CAD)", "Employer health tax cost (CAD)", "Additional benefits cost (CAD)", "Additional pension cost (CAD)", "Less: previously expensed vacation now paid (CAD)"];
  for (const label of fields) await allocation.getByLabel(label, { exact: true }).fill(label === fields[0] ? "100.01" : "0.00");
  await allocation.getByLabel("Allocation 1 label", { exact: true }).fill("Student program");
  await allocation.getByLabel("Allocation 1 percent", { exact: true }).fill("50");
  await allocation.getByRole("button", { name: "Add cost allocation", exact: true }).click();
  await allocation.getByLabel("Allocation 2 label", { exact: true }).fill("General fund");
  await allocation.getByLabel("Allocation 2 percent", { exact: true }).fill("50");
  await allocation.getByRole("button", { name: "Calculate allocated employer costs", exact: true }).click();
  const allocated = allocation.getByRole("table", { name: "Allocated employer cost components", exact: true });
  await expect(allocated.getByRole("row").filter({ hasText: "Student program" })).toContainText("$50.01");
  await expect(allocated.getByRole("row").filter({ hasText: "General fund" })).toContainText("$50.00");
  downloading = page.waitForEvent("download");
  await allocation.getByRole("button", { name: "Download cost allocation CSV", exact: true }).click();
  const allocationCsv = await csv(await downloading); expect(allocationCsv).toContain('"50.01"'); expect(allocationCsv).toContain('"50.00"');

  const disclosure = page.getByRole("region", { name: "Society remuneration disclosure calculator", exact: true });
  await disclosure.getByLabel("Disclosure period start", { exact: true }).fill("2026-01-01");
  await disclosure.getByLabel("Disclosure period end", { exact: true }).fill("2026-12-31");
  await disclosure.getByLabel("Actual payment CSV", { exact: true }).fill([
    "recipient_key,paid_date,amount_cad,kind,position_or_service,director_capacity,remuneration,name",
    "worker,2026-03-01,40000,employee,Coordinator,,true,Private worker",
    "worker,2026-09-01,36000,contractor,Services,,true,Private worker",
    "director,2026-02-01,500,director,Board service,director,true,Private director",
    "director,2026-06-01,1000,director,Event work,other,true,Private director",
    "outside,2025-12-31,90000,employee,Prior year,,true,Prior person",
    "reimbursement,2026-07-01,90000,employee,Travel,,false,Expense person",
  ].join("\n"));
  await checked(disclosure, "I confirmed actual paid dates and amounts, complete recipient payments and reimbursement exclusions");
  await disclosure.getByRole("button", { name: "Calculate remuneration disclosure", exact: true }).click();
  await expect(disclosure).toContainText("Employees/contractors meeting the threshold: 1");
  await expect(disclosure).toContainText("$76,000.00");
  const disclosureTable = disclosure.getByRole("table", { name: "Remuneration disclosure results", exact: true });
  await expect(disclosureTable).toContainText("$1,500.00"); await expect(disclosureTable).toContainText("$500.00"); await expect(disclosureTable).toContainText("$1,000.00");
  await expect(disclosureTable).not.toContainText("Private"); await expect(disclosureTable).not.toContainText("outside"); await expect(disclosureTable).not.toContainText("reimbursement");
  downloading = page.waitForEvent("download");
  await disclosure.getByRole("button", { name: "Download permitted worker aggregate CSV", exact: true }).click();
  const aggregate = await csv(await downloading); expect(aggregate).toContain('"76000.00"'); expect(aggregate).not.toContain("Private");
  expect(errors).toEqual([]);
});

test("live payroll setup records external arrangements and review evidence across reloads", async ({ page }, info) => {
  await createRegisterWorkspace(page);
  const phone = (page.viewportSize()?.width ?? 1440) < 600;
  if (phone) await page.evaluate(async () => {
    const { storeThemePreference, applyThemePreference } = await import("/src/lib/theme.ts");
    storeThemePreference("dark"); applyThemePreference("dark");
  });
  await page.goto("/app/payroll?setup=1");
  const drawer = page.getByRole("dialog", { name: "Payroll settings", exact: true });
  const arrangements = drawer.locator("summary").filter({ hasText: "External payments and submissions" });
  const comparison = drawer.locator("summary").filter({ hasText: "CRA calculator comparison" });
  const signoff = drawer.locator("summary").filter({ hasText: "Canadian payroll professional sign-off" });
  await expect(arrangements).toHaveText("External payments and submissions");
  await expect(comparison).toHaveText("CRA calculator comparison");
  await expect(signoff).toHaveText("Canadian payroll professional sign-off");
  const provider = drawer.locator("summary").filter({ hasText: "Licensed provider connection (optional)" });
  const guide = drawer.getByRole("link", { name: "Payroll setup and provider guide" });
  await expect(guide).toHaveCount(0);
  await provider.click();
  await expect(drawer.getByText(/Manual entry and CSV import are available/)).toBeVisible();
  await expect(guide).toHaveAttribute("href", /docs\/payroll-provider-setup\.md$/);
  await provider.click();
  if (phone) expect((await arrangements.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await arrangements.focus(); await page.keyboard.press("Enter");
  for (const [label, value] of [["Employee deposits", "Treasury procedure A"], ["CRA remittance payments", "Bank procedure B"], ["CRA slip submissions", "CRA filings procedure C"], ["Service Canada ROE submissions", "ROE Web procedure D"]]) {
    await drawer.getByLabel(label, { exact: true }).fill(value);
  }
  await expect(arrangements).toContainText("4 recorded");
  await arrangements.click();
  await comparison.click();
  await expect(drawer.getByRole("link", { name: /Open CRA/ })).toHaveAttribute("href", /canada\.ca\/.*payroll-deductions-online-calculator/);
  const date = async (label: string, value: string) => {
    await drawer.getByLabel(label, { exact: true }).click();
    const input = page.getByRole("textbox", { name: "Type a date", exact: true });
    await input.fill(value); await input.press("Enter");
  };
  await date("Comparison date", "2099-05-14");
  await expect(page.getByText(/The date must be on or before/)).toBeVisible();
  const comparisonDate = page.getByRole("textbox", { name: "Type a date", exact: true });
  await comparisonDate.fill("2025-05-14");
  await comparisonDate.press("Enter");
  await pick(drawer, "Comparison result", "Differences still open");
  await drawer.getByLabel("Comparison evidence reference").fill("Synthetic PDOC fixture A");
  await expect(comparison).toContainText("Differences open");
  await assertPayrollFits(page);
  await info.attach("payroll-setup-drawer", { body: await page.screenshot(), contentType: "image/png" });
  await drawer.getByRole("button", { name: "Save", exact: true }).click();
  await expect(drawer).toBeHidden();
  await expect(page.getByText("1 saved item to review · Manual entry available", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "New pay run", exact: true })).toBeEnabled();

  await page.goto("/app/payroll?setup=1");
  await expect(arrangements).toContainText("4 recorded");
  await expect(comparison).toContainText("Differences open");
  await comparison.click();
  await expect(drawer.getByLabel("Comparison evidence reference")).toHaveValue("Synthetic PDOC fixture A");
  await pick(drawer, "Comparison result", "Differences explained and reconciled");
  await comparison.click();
  await signoff.click();
  await drawer.getByLabel("Reviewing payroll professional").fill("Synthetic reviewer");
  await date("Sign-off date", "2025-05-15");
  await expect(signoff).toContainText("Partially recorded");
  await drawer.getByLabel("Signed review reference").fill("Synthetic sign-off B");
  await expect(signoff).toContainText("Recorded");
  await drawer.getByRole("button", { name: "Save", exact: true }).click();
  await expect(drawer).toBeHidden();
  await page.goto("/app/payroll?setup=1");
  await expect(comparison).toContainText("Recorded");
  await expect(signoff).toContainText("Recorded");
  await signoff.click();
  await drawer.getByLabel("Signed review reference").fill("");
  await drawer.getByRole("button", { name: "Save", exact: true }).click();
  await expect(drawer).toBeHidden();
  await page.goto("/app/payroll?setup=1");
  await expect(signoff).toContainText("Partially recorded");
  await expect(comparison).toContainText("Recorded");
});

test("provider lookup controls render registered operations and recover from a failed lookup", async ({ page }) => {
  await page.goto("/app/payroll?setup=1");
  const drawer = page.getByRole("dialog", { name: "Payroll settings", exact: true });
  const section = drawer.locator("details").filter({ has: page.locator("summary", { hasText: "Licensed provider connection (optional)" }) });
  await section.locator("summary").click();
  const calls: Array<{ provider: string; operation: string; cursor?: string }> = [];
  await page.route("**/__payroll-provider-fixture", async (route) => {
    const args = route.request().postDataJSON();
    calls.push(args);
    if (calls.length === 1 || calls.length === 3) return route.fulfill({ status: 403 });
    return route.fulfill({ json: args.cursor ? { rows: [] } : { rows: [{ label: "2025-05-01 – 2025-05-15", detail: "Regular" }], nextCursor: "page-two" } });
  });
  const { payrollProviderCatalog } = await import("../convex/providers/payroll/service");
  const catalog = payrollProviderCatalog("unused", () => undefined);
  const connected = { ...catalog[0], status: "configured" as const, environment: "sandbox" as const };
  await section.evaluate(async (target, providers) => {
    const { mountProviderFixture } = await import("/tests/helpers/payrollProviderHarness.tsx");
    mountProviderFixture(target, providers, true);
  }, [connected, { ...catalog[0], key: "unassigned", name: "Synthetic unassigned provider" }]);
  await expect(section.getByText(/Credentials configured \(sandbox\)/)).toBeVisible();
  const lookup = section.getByRole("button", { name: "List payroll cycles" });
  await lookup.click();
  await expect(section.getByRole("alert")).toContainText("denied access");
  await lookup.click();
  await expect(section.getByText(/2025-05-01 – 2025-05-15/)).toBeVisible();
  await section.getByRole("button", { name: "Next page" }).click();
  await expect(section.getByRole("alert")).toContainText("denied access");
  await expect(section.getByText(/2025-05-01 – 2025-05-15/)).toBeVisible();
  await section.getByRole("button", { name: "Next page" }).click();
  await expect(section.getByText(/Connection verified/)).toBeVisible();
  expect(calls.map(({ provider, operation, cursor }) => [provider, operation, cursor])).toEqual([["deel", "cycles", undefined], ["deel", "cycles", undefined], ["deel", "cycles", "page-two"], ["deel", "cycles", "page-two"]]);
  await pick(section, "Provider connection", "Synthetic unassigned provider");
  await expect(section.getByText(/No connection assigned to this workspace/)).toBeVisible();
  await expect(lookup).toHaveCount(0);
  await assertPayrollFits(page);
});
