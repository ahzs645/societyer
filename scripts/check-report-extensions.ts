// Reports extensions gate: receivables and payables aging (buckets, part
// payments, credits, due-on-the-day items, document-date aging), comparison
// ranges and the shared period presets, the trial balance and the grouped
// general ledger (opening balances from every earlier line under any filter),
// the fixed account subtypes with the legacy guess as fallback, chart account
// archive and delete rules, and the journal entry editor's options. Pure maths
// on in-memory rows plus portable functions on a MemoryDb; no live backend.

import assert from "node:assert/strict";
import { agingBuckets, agingCellDocuments, agingLayout, buildAgingReport } from "../shared/agingReport";
import {
  COMPARISON_CURRENT,
  COMPARISON_PRIOR,
  buildComparisonReport,
  buildGroupedGeneralLedger,
  ledgerSourceKind,
  buildTrialBalanceReport,
  singlePeriod,
  type BooksAccount,
  type BooksEntry,
  type BooksLine,
  type BooksReportRow,
} from "../shared/booksReports";
import { MemoryDb, PortableRuntime, definePortableMutation, definePortableQuery, makeCapabilities } from "../shared/portable/index";
import type { PortableMutationCtx, PortableQueryCtx } from "../shared/portable/ctx";
import {
  chartOfAccountsRegisterPortable,
  confirmAccountSubtypesPortable,
  deleteChartAccountPortable,
  journalEntryPortable,
  reverseJournalEntryPortable,
  setChartAccountArchivedPortable,
  setJournalEntryAttachmentsPortable,
  upsertChartAccountPortable,
  upsertJournalEntryPortable,
} from "../shared/functions/accounting";
import { nextPeriodStart as nextPeriodStartOf } from "../src/features/financials/reports/reportPeriods";
import { portableTestPrincipal, seedPortableTestMembership } from "./portable-test-fixture";
import { accountSubtype, legacyBalanceSheetGroup, resolveAccountSubtype, subtypesForType, systemAccountReason } from "../shared/accountSubtypes";
import { balanceSheetGroup, buildBalanceSheet, buildReportPeriods, cashFlowActivity, fiscalYearOf, isCashAccount } from "../shared/booksReports";
import { currentFiscalYearLabel, fiscalYearOfDate, fiscalYearWindowForDate, type FiscalCalendar } from "../shared/fiscalYearWindow";
import { PRESET_LABELS, REPORT_PRESETS, compareParam, comparisonRange, presetRange, readCompareMode, shiftIsoMonths, shownRange } from "../src/features/financials/reports/reportPeriods";

let passed = 0;
function check(label: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`✓ ${label}`);
}

/* ------------------------------------------------------------------ aging */

const ASOF = "2026-06-30";
const invoice = (id: string, fields: Record<string, unknown>) => ({ _id: id, status: "sent", currency: "CAD", issueDate: "2026-06-01", dueDate: "2026-06-30", totalCents: 10_000, payments: [], ...fields });
const invoices = [
  // Due exactly on the as-of date: current.
  invoice("inv-due-today", { number: "INV-1", billToName: "Harbour Café", counterpartyId: "cp-harbour", issueDate: "2026-06-01", dueDate: ASOF, totalCents: 50_000 }),
  // Part-paid, 15 days overdue: 1–30 with the unpaid part.
  invoice("inv-part", { number: "INV-2", billToName: "Harbour Café", counterpartyId: "cp-harbour", issueDate: "2026-05-01", dueDate: "2026-06-15", totalCents: 40_000, payments: [{ key: "p1", kind: "payment", date: "2026-06-20", amountCents: 15_000 }] }),
  // A credit note reduces the open amount; 45 days overdue: 31–60.
  invoice("inv-credit", { number: "INV-3", billToName: "Lakeside School", counterpartyId: "cp-lake", issueDate: "2026-04-01", dueDate: "2026-05-16", totalCents: 30_000, payments: [{ key: "c1", kind: "credit", date: "2026-06-01", amountCents: 10_000 }] }),
  // 75 days overdue: 61–90.
  invoice("inv-61", { number: "INV-4", billToName: "Lakeside School", counterpartyId: "cp-lake", issueDate: "2026-03-01", dueDate: "2026-04-16", totalCents: 12_345 }),
  // 120 days overdue: over 90.
  invoice("inv-old", { number: "INV-5", billToName: "Pine Arts", issueDate: "2026-01-01", dueDate: "2026-03-02", totalCents: 7_000 }),
  // Fully paid: left out.
  invoice("inv-paid", { number: "INV-6", billToName: "Pine Arts", totalCents: 5_000, payments: [{ key: "p2", kind: "payment", date: "2026-06-10", amountCents: 5_000 }] }),
  // A payment after the as-of date doesn't count yet: still open in full.
  invoice("inv-later-pay", { number: "INV-7", billToName: "Pine Arts", issueDate: "2026-06-05", dueDate: "2026-07-05", totalCents: 2_500, payments: [{ key: "p3", kind: "payment", date: "2026-07-02", amountCents: 2_500 }] }),
  // A reversed payment doesn't count.
  invoice("inv-reversed", { number: "INV-8", billToName: "Pine Arts", issueDate: "2026-06-05", dueDate: "2026-06-29", totalCents: 1_000, payments: [{ key: "p4", kind: "payment", date: "2026-06-10", amountCents: 1_000, reversedDate: "2026-06-12" }] }),
  // Drafts, voided invoices and invoices issued after the date are not owed.
  invoice("inv-draft", { number: "INV-9", status: "draft", billToName: "Pine Arts" }),
  invoice("inv-void", { number: "INV-10", status: "void", voidedAtISO: "2026-06-15T10:00:00Z", billToName: "Pine Arts" }),
  invoice("inv-future", { number: "INV-11", issueDate: "2026-07-01", dueDate: "2026-07-31", billToName: "Pine Arts" }),
  // Overpaid: a credit balance stays in its bucket so totals tie to the receivable.
  invoice("inv-over", { number: "INV-12", billToName: "Lakeside School", counterpartyId: "cp-lake", issueDate: "2026-06-10", dueDate: "2026-07-10", totalCents: 2_000, payments: [{ key: "p5", kind: "payment", date: "2026-06-12", amountCents: 2_600 }] }),
  // Another currency is reported separately.
  invoice("inv-usd", { number: "INV-13", currency: "USD", billToName: "Pine Arts", totalCents: 99_999 }),
];

check("aging buckets: Current, three 30-day periods and Over 90 by default; 1 to 12 periods", () => {
  assert.deepEqual(agingBuckets(3, 30).map((bucket) => bucket.label), ["Current", "1–30", "31–60", "61–90", "Over 90"]);
  assert.deepEqual(agingBuckets(1, 45).map((bucket) => bucket.label), ["Current", "1–45", "Over 45"]);
  assert.equal(agingBuckets(12, 7).length, 14);
  assert.deepEqual(agingLayout(0, 0), { periods: 1, periodDays: 1 });
  assert.deepEqual(agingLayout(40, 9999), { periods: 12, periodDays: 365 });
  assert.deepEqual(agingLayout(undefined, undefined), { periods: 3, periodDays: 30 });
});

check("receivables aging: due-today is current, part payment and credit reduce the open amount, buckets by days overdue", () => {
  const report = buildAgingReport(invoices, { kind: "receivable", asOf: ASOF });
  assert.equal(report.currency, "CAD");
  assert.deepEqual(report.currencies, ["CAD", "USD"]);
  const byNumber = new Map(report.rows.flatMap((row) => row.documents).map((document) => [document.number, document]));
  assert.deepEqual([...byNumber.keys()].sort(), ["INV-1", "INV-12", "INV-2", "INV-3", "INV-4", "INV-5", "INV-7", "INV-8"]);
  assert.equal(byNumber.get("INV-1")?.bucketId, "current");
  assert.equal(byNumber.get("INV-1")?.ageDays, 0);
  assert.equal(byNumber.get("INV-2")?.openCents, 25_000);
  assert.equal(byNumber.get("INV-2")?.bucketId, "d1");
  assert.equal(byNumber.get("INV-3")?.openCents, 20_000);
  assert.equal(byNumber.get("INV-3")?.bucketId, "d31");
  assert.equal(byNumber.get("INV-4")?.bucketId, "d61");
  assert.equal(byNumber.get("INV-5")?.bucketId, "over");
  assert.equal(byNumber.get("INV-5")?.ageDays, 120);
  assert.equal(byNumber.get("INV-7")?.openCents, 2_500);
  assert.equal(byNumber.get("INV-8")?.openCents, 1_000);
  assert.equal(byNumber.get("INV-8")?.bucketId, "d1");
  assert.equal(byNumber.get("INV-12")?.openCents, -600);
  assert.deepEqual(report.totals.values, { current: 50_000 + 2_500 - 600, d1: 25_000 + 1_000, d31: 20_000, d61: 12_345, over: 7_000 });
  assert.equal(report.totals.totalCents, 50_000 + 25_000 + 20_000 + 12_345 + 7_000 + 2_500 + 1_000 - 600);
  assert.equal(report.totals.overdueCents, 25_000 + 1_000 + 20_000 + 12_345 + 7_000);
  assert.equal(report.totals.creditCents, -600);
  assert.equal(report.totals.documentCount, 8);
  assert.equal(report.oldest?.number, "INV-5");
  // Rows by customer, largest first, with their share of the whole.
  assert.deepEqual(report.rows.map((row) => row.name), ["Harbour Café", "Lakeside School", "Pine Arts"]);
  const harbour = report.rows[0];
  assert.equal(harbour.totalCents, 75_000);
  assert.equal(harbour.overdueCents, 25_000);
  assert.ok(Math.abs((harbour.share ?? 0) - 75_000 / report.totals.totalCents) < 1e-12);
  const shares = report.rows.reduce((sum, row) => sum + (row.share ?? 0), 0);
  assert.ok(Math.abs(shares - 1) < 1e-9);
  // Each row's buckets add up to its total.
  for (const row of report.rows) assert.equal(Object.values(row.values).reduce((a, b) => a + b, 0), row.totalCents);
});

check("receivables aging: drill-down from any cell lists the documents in it", () => {
  const report = buildAgingReport(invoices, { kind: "receivable", asOf: ASOF });
  const lake = report.rows.find((row) => row.name === "Lakeside School");
  assert.ok(lake);
  assert.deepEqual(agingCellDocuments(report, lake.key, "d31").map((document) => document.number), ["INV-3"]);
  assert.deepEqual(agingCellDocuments(report, null, "current").map((document) => document.number).sort(), ["INV-1", "INV-12", "INV-7"]);
  assert.deepEqual(agingCellDocuments(report, null, "overdue").map((document) => document.number).sort(), ["INV-2", "INV-3", "INV-4", "INV-5", "INV-8"]);
  assert.equal(agingCellDocuments(report, null, null).length, report.totals.documentCount);
  for (const bucket of report.buckets) {
    assert.equal(agingCellDocuments(report, null, bucket.id).reduce((sum, document) => sum + document.openCents, 0), report.totals.values[bucket.id]);
  }
  assert.ok(agingCellDocuments(report, null, "d1").every((document) => document.href.startsWith("/app/invoices?invoice=")));
});

check("receivables aging: by document date, custom buckets, another currency and a customer search", () => {
  const byDocument = buildAgingReport(invoices, { kind: "receivable", asOf: ASOF, ageBy: "document", periods: 2, periodDays: 60 });
  const docs = new Map(byDocument.rows.flatMap((row) => row.documents).map((document) => [document.number, document]));
  assert.deepEqual(byDocument.buckets.map((bucket) => bucket.label), ["Current", "1–60", "61–120", "Over 120"]);
  assert.equal(docs.get("INV-1")?.ageDays, 29);
  assert.equal(docs.get("INV-1")?.bucketId, "d1");
  assert.equal(docs.get("INV-5")?.ageDays, 180);
  assert.equal(docs.get("INV-5")?.bucketId, "over");
  const usd = buildAgingReport(invoices, { kind: "receivable", asOf: ASOF, currency: "USD" });
  assert.equal(usd.totals.totalCents, 99_999);
  const unknown = buildAgingReport(invoices, { kind: "receivable", asOf: ASOF, currency: "EUR" });
  assert.equal(unknown.currency, "CAD");
  const searched = buildAgingReport(invoices, { kind: "receivable", asOf: ASOF, party: "harbour" });
  assert.deepEqual(searched.rows.map((row) => row.name), ["Harbour Café"]);
  assert.throws(() => buildAgingReport(invoices, { kind: "receivable", asOf: "June 30" }), /as-of date/);
});

check("payables aging: approved bills by vendor, drafts and cancelled bills left out, vendor credits reduce the open amount", () => {
  const bill = (id: string, fields: Record<string, unknown>) => ({ _id: id, status: "approved", currency: "CAD", billDate: "2026-06-01", dueDate: "2026-06-30", totalCents: 10_000, payments: [], ...fields });
  const bills = [
    bill("b-today", { billNumber: "B-1", vendorId: "v-hydro", vendorName: "BC Hydro", dueDate: ASOF, totalCents: 8_000 }),
    bill("b-part", { billNumber: "B-2", vendorId: "v-hydro", vendorName: "BC Hydro", dueDate: "2026-05-20", totalCents: 9_000, payments: [{ key: "x", kind: "payment", date: "2026-06-01", amountCents: 4_000 }] }),
    bill("b-credit", { billNumber: "B-3", vendorName: "Office Depot", dueDate: "2026-03-01", totalCents: 6_000, payments: [{ key: "y", kind: "credit", date: "2026-06-01", amountCents: 1_500 }] }),
    bill("b-draft", { billNumber: "B-4", status: "draft", vendorName: "Office Depot" }),
    bill("b-waiting", { billNumber: "B-5", status: "awaiting_approval", vendorName: "Office Depot" }),
    bill("b-cancel", { billNumber: "B-6", status: "canceled", canceledAtISO: "2026-06-02T00:00:00Z", vendorName: "Office Depot" }),
  ];
  const report = buildAgingReport(bills, { kind: "payable", asOf: ASOF });
  const docs = new Map(report.rows.flatMap((row) => row.documents).map((document) => [document.number, document]));
  assert.deepEqual([...docs.keys()].sort(), ["B-1", "B-2", "B-3"]);
  assert.equal(docs.get("B-1")?.bucketId, "current");
  assert.equal(docs.get("B-2")?.openCents, 5_000);
  assert.equal(docs.get("B-2")?.bucketId, "d31");
  assert.equal(docs.get("B-3")?.openCents, 4_500);
  assert.equal(docs.get("B-3")?.bucketId, "over");
  assert.equal(report.totals.totalCents, 17_500);
  assert.equal(report.totals.overdueCents, 9_500);
  assert.deepEqual(report.rows.map((row) => row.name), ["BC Hydro", "Office Depot"]);
  assert.ok(docs.get("B-1")?.href.startsWith("/app/financials/bills?bill="));
});

/* ---------------------------------------------- presets and comparisons */

check("every report offers the same presets, including last month and last quarter", () => {
  assert.deepEqual([...REPORT_PRESETS], ["this-month", "last-month", "this-quarter", "last-quarter", "this-fy", "last-fy", "fiscal-ytd", "ytd", "last-12", "custom"]);
  assert.deepEqual(presetRange("last-month", "2026-03-15", 1), { from: "2026-02-01", to: "2026-02-28" });
  assert.deepEqual(presetRange("last-month", "2026-01-10", 4), { from: "2025-12-01", to: "2025-12-31" });
  // Calendar quarters, and fiscal quarters for an April year.
  assert.deepEqual(presetRange("this-quarter", "2026-05-20", 1), { from: "2026-04-01", to: "2026-06-30" });
  assert.deepEqual(presetRange("last-quarter", "2026-05-20", 1), { from: "2026-01-01", to: "2026-03-31" });
  assert.deepEqual(presetRange("last-quarter", "2026-02-10", 1), { from: "2025-10-01", to: "2025-12-31" });
  assert.deepEqual(presetRange("last-quarter", "2026-05-20", 4), { from: "2026-01-01", to: "2026-03-31" });
  assert.deepEqual(presetRange("last-quarter", "2026-08-01", 4), { from: "2026-04-01", to: "2026-06-30" });
  assert.equal(PRESET_LABELS["last-quarter"], "Last quarter");
});

check("fiscal presets, statement columns and the server's fiscal-year selection agree for a March 31 year end", () => {
  const march: FiscalCalendar = { periods: [], fiscalYearEnd: "03-31" };
  const today = "2026-12-04";
  const year = fiscalYearWindowForDate(today, [], "03-31");
  assert.deepEqual(year, { label: "2026-2027", startDate: "2026-04-01", endDate: "2027-03-31" });
  assert.deepEqual(presetRange("this-fy", today, march), { from: year.startDate, to: year.endDate });
  assert.deepEqual(presetRange("last-fy", today, march), { from: "2025-04-01", to: "2026-03-31" });
  assert.deepEqual(presetRange("fiscal-ytd", today, march), { from: "2026-04-01", to: today });
  // Q3 of the April year is October to December; last quarter is July to September.
  assert.deepEqual(presetRange("this-quarter", today, march), { from: "2026-10-01", to: "2026-12-31" });
  assert.deepEqual(presetRange("last-quarter", today, march), { from: "2026-07-01", to: "2026-09-30" });
  assert.deepEqual(presetRange("last-quarter", "2026-05-20", march), { from: "2026-01-01", to: "2026-03-31" });
  // A start month and the matching year end are the same calendar.
  assert.deepEqual(presetRange("last-quarter", today, 4), presetRange("last-quarter", today, march));
  assert.equal(currentFiscalYearLabel(today, march), "2026-2027");
  // Columns use the same years and quarters.
  const quarters = buildReportPeriods({ from: "2026-04-01", to: "2026-12-04", frequency: "quarter", today, fiscalCalendar: march });
  assert.deepEqual(quarters.map((period) => [period.label, period.start, period.end]), [
    ["Q1 FY2026-27", "2026-04-01", "2026-06-30"],
    ["Q2 FY2026-27", "2026-07-01", "2026-09-30"],
    ["Q3 QTD", "2026-10-01", "2026-12-04"],
  ]);
  assert.deepEqual(fiscalYearOf(today, march), { start: "2026-04-01", end: "2027-03-31", label: "FY2026-27" });
  // Fiscal-period records win over the year end, here and on the server.
  const records: FiscalCalendar = { periods: [{ fiscalYear: "2026", startDate: "2025-07-01", endDate: "2026-06-30" }], fiscalYearEnd: "03-31" };
  assert.deepEqual(presetRange("this-fy", "2026-02-10", records), { from: "2025-07-01", to: "2026-06-30" });
  assert.deepEqual(presetRange("this-quarter", "2026-02-10", records), { from: "2026-01-01", to: "2026-03-31" });
  assert.equal(fiscalYearOfDate("2026-02-10", records).label, fiscalYearWindowForDate("2026-02-10", records.periods ?? [], "03-31").label);
});

check("comparison ranges: previous period by whole months or days, same period last year, stopped at today like the shown range", () => {
  const today = "2026-12-04";
  // Last month against the month before.
  assert.deepEqual(comparisonRange({ from: "2026-11-01", to: "2026-11-30" }, "previous-period", today), { from: "2026-10-01", to: "2026-10-31" });
  // A quarter against the quarter before (month ends differ).
  assert.deepEqual(comparisonRange({ from: "2026-04-01", to: "2026-06-30" }, "previous-period", today), { from: "2026-01-01", to: "2026-03-31" });
  // A fiscal year still running: the shown range stops today, so does the comparison.
  assert.deepEqual(shownRange({ from: "2026-04-01", to: "2027-03-31" }, today), { from: "2026-04-01", to: "2026-12-04" });
  assert.deepEqual(comparisonRange({ from: "2026-04-01", to: "2027-03-31" }, "previous-period", today), { from: "2025-04-01", to: "2025-12-04" });
  assert.deepEqual(comparisonRange({ from: "2026-04-01", to: "2027-03-31" }, "last-year", today), { from: "2025-04-01", to: "2025-12-04" });
  // Ten days against the ten days before.
  assert.deepEqual(comparisonRange({ from: "2026-06-11", to: "2026-06-20" }, "previous-period", today), { from: "2026-06-01", to: "2026-06-10" });
  // February in a leap year against the year before.
  assert.deepEqual(comparisonRange({ from: "2028-02-01", to: "2028-02-29" }, "last-year", "2028-12-31"), { from: "2027-02-01", to: "2027-02-28" });
  assert.equal(shiftIsoMonths("2026-03-31", -1), "2026-02-28");
  assert.equal(readCompareMode("prior"), "previous-period");
  assert.equal(readCompareMode("year"), "last-year");
  assert.equal(readCompareMode("nonsense"), "none");
  assert.equal(compareParam("last-year"), "year");
  assert.equal(compareParam("none"), null);
});

const coa: BooksAccount[] = [
  { _id: "cash", code: "1000", name: "Chequing", accountType: "Bank", currency: "CAD" },
  { _id: "gic", code: "1050", name: "Two-year GIC", accountType: "Asset", subtype: "investment", currency: "CAD" },
  { _id: "loan", code: "2500", name: "Equipment loan", accountType: "Liability", subtype: "equipment loan", currency: "CAD" },
  { _id: "net", code: "3000", name: "Unrestricted net assets", accountType: "Equity", currency: "CAD" },
  { _id: "donations", code: "4000", name: "Donations", accountType: "Income", currency: "CAD" },
  { _id: "grants", code: "4100", name: "Grant revenue", accountType: "Income", currency: "CAD" },
  { _id: "rent", code: "5200", name: "Rent", accountType: "Expense", currency: "CAD" },
  { _id: "audit", code: "5400", name: "Audit fees", accountType: "Expense", currency: "CAD" },
  { _id: "accrued", code: "2100", name: "Accrued liabilities", accountType: "Liability", subtype: "accrued_liabilities", currency: "CAD" },
];
const books: { entries: BooksEntry[]; lines: BooksLine[] } = { entries: [], lines: [] };
function postEntry(id: string, date: string, legs: Array<[string, "debit" | "credit", number, Partial<BooksLine>?]>, extra: Partial<BooksEntry> = {}) {
  books.entries.push({ _id: id, date, status: "posted", source: "manual", memo: id, ...extra });
  legs.forEach(([accountId, side, amountCents, more], index) => books.lines.push({ _id: `${id}:${index}`, journalEntryId: id, accountId, side, amountCents, lineOrder: index, ...more }));
}
postEntry("open", "2025-01-01", [["cash", "debit", 500_000], ["net", "credit", 500_000]], { source: "opening_balance" });
postEntry("grant-2025", "2025-03-10", [["cash", "debit", 80_000], ["grants", "credit", 80_000, { counterpartyId: "cp-foundation" }]], { source: "bank" });
postEntry("rent-2025", "2025-03-15", [["rent", "debit", 20_000], ["cash", "credit", 20_000]], { source: "bank" });
postEntry("don-2026", "2026-03-05", [["cash", "debit", 30_000], ["donations", "credit", 30_000, { counterpartyId: "cp-donor", tagIds: ["tag-gala"] }]], { source: "invoice_payment" });
postEntry("rent-2026", "2026-03-15", [["rent", "debit", 25_000, { counterpartyId: "cp-landlord" }], ["cash", "credit", 25_000]], { source: "bill_payment" });
postEntry("rent-feb-2026", "2026-02-15", [["rent", "debit", 25_000, { counterpartyId: "cp-landlord" }], ["cash", "credit", 25_000]], { source: "bill_payment" });
postEntry("loan-2026", "2026-03-20", [["cash", "debit", 100_000], ["loan", "credit", 100_000]], { source: "manual" });
// A month-end accrual on the accrual basis only.
postEntry("audit-accrual", "2026-03-31", [["audit", "debit", 9_000], ["accrued", "credit", 9_000]], { source: "manual", basis: "accrual-only" });
postEntry("payroll-2026", "2026-03-25", [["rent", "debit", 1_000, { programCode: "YOUTH" }], ["cash", "credit", 1_000]], { source: "payroll" });

check("comparison report: both amounts per row, an account with activity only in the earlier period still shows", () => {
  const input = { accounts: coa, entries: books.entries, lines: books.lines, basis: "accrual" as const };
  const report = buildComparisonReport("operations", input, singlePeriod(COMPARISON_CURRENT, "Mar 2026", "2026-03-01", "2026-03-31"), singlePeriod(COMPARISON_PRIOR, "Mar 2025", "2025-03-01", "2025-03-31"));
  const flat = (rows: BooksReportRow[]): BooksReportRow[] => rows.flatMap((row) => [row, ...flat(row.children ?? [])]);
  const byId = new Map(flat(report.rows).map((row) => [row.id, row]));
  assert.deepEqual(byId.get("revenue:donations")?.values, { current: 30_000, prior: 0 });
  assert.deepEqual(byId.get("revenue:grants")?.values, { current: 0, prior: 80_000 });
  assert.deepEqual(byId.get("expenses:rent")?.values, { current: 26_000, prior: 20_000 });
  assert.deepEqual(byId.get("expenses:audit")?.values, { current: 9_000, prior: 0 });
  assert.deepEqual(byId.get("total:net")?.values, { current: 30_000 - 35_000, prior: 60_000 });
  assert.ok(byId.get("revenue:grants")?.drill?.accountIds.includes("grants"));
  // The balance sheet compares balances at each end date.
  const balance = buildComparisonReport("balance_sheet", input, singlePeriod(COMPARISON_CURRENT, "Mar 31, 2026", "2026-01-01", "2026-03-31"), singlePeriod(COMPARISON_PRIOR, "Mar 31, 2025", "2025-01-01", "2025-03-31"));
  const sheet = new Map(flat(balance.rows).map((row) => [row.id, row]));
  assert.deepEqual(sheet.get("total:liabilities_net_assets")?.values, { current: 500_000 + 80_000 - 20_000 + 30_000 - 51_000 + 100_000, prior: 560_000 });
  assert.equal(balance.warnings.length, 0);
});

check("trial balance by date: debits equal credits, earlier revenue and expenses carried in net assets, cash basis drops the accrual", () => {
  const accrual = buildTrialBalanceReport({ accounts: coa, entries: books.entries, lines: books.lines, basis: "accrual", from: "2026-01-01", to: "2026-03-31" });
  assert.equal(accrual.totals.debitCents, accrual.totals.creditCents);
  const flat = (rows: BooksReportRow[]): BooksReportRow[] => rows.flatMap((row) => [row, ...flat(row.children ?? [])]);
  const byId = new Map(flat(accrual.rows).map((row) => [row.id, row]));
  assert.deepEqual(byId.get("trial:cash")?.values, { debit: 500_000 + 80_000 - 20_000 + 30_000 - 51_000 + 100_000, credit: 0 });
  assert.deepEqual(byId.get("trial:rent")?.values, { debit: 51_000, credit: 0 });
  assert.deepEqual(byId.get("trial:carried")?.values, { debit: 0, credit: 60_000 });
  assert.deepEqual(byId.get("trial:audit")?.values, { debit: 9_000, credit: 0 });
  assert.equal(byId.get("trial:carried")?.calculated, true);
  const cash = buildTrialBalanceReport({ accounts: coa, entries: books.entries, lines: books.lines, basis: "cash", from: "2026-01-01", to: "2026-03-31" });
  assert.equal(cash.totals.debitCents, cash.totals.creditCents);
  assert.ok(!flat(cash.rows).some((row) => row.id === "trial:audit"));
  assert.throws(() => buildTrialBalanceReport({ accounts: coa, entries: [], lines: [], basis: "cash", from: "2026-02-01", to: "2026-01-01" }), /valid date range/);
});

/* ------------------------------------------------ grouped general ledger */

check("general ledger by account: opening, lines with running balance, totals and closing per account, in chart order", () => {
  const ledger = buildGroupedGeneralLedger({ accounts: coa, entries: books.entries, lines: books.lines, basis: "accrual", from: "2026-01-01", to: "2026-03-31", counterpartyNames: new Map([["cp-landlord", "Harbour Properties"], ["cp-donor", "A. Donor"]]) });
  assert.deepEqual(ledger.groups.map((group) => group.account.code), ["1000", "2100", "2500", "4000", "5200", "5400"]);
  const cash = ledger.groups[0];
  assert.equal(cash.openingBalanceCents, 560_000);
  assert.deepEqual(cash.rows.map((row) => row.entryId), ["rent-feb-2026", "don-2026", "rent-2026", "loan-2026", "payroll-2026"]);
  assert.deepEqual(cash.rows.map((row) => row.balanceCents), [535_000, 565_000, 540_000, 640_000, 639_000]);
  assert.equal(cash.closingBalanceCents, 639_000);
  assert.equal(cash.debitCents, 130_000);
  assert.equal(cash.creditCents, 51_000);
  // A liability runs on its credit balance.
  const loan = ledger.groups.find((group) => group.account.code === "2500");
  assert.equal(loan?.closingBalanceCents, 100_000);
  assert.equal(loan?.account.creditNormal, true);
  // Counterparty names come from the line or its entry's other lines.
  assert.equal(cash.rows[0].counterparty, "Harbour Properties");
  assert.deepEqual(ledger.counterparties.map((party) => party.name), ["A. Donor", "Harbour Properties"]);
  assert.equal(ledger.totals.debitCents, ledger.totals.creditCents);
  assert.equal(ledger.filtered, false);
});

check("general ledger filters hide lines but balances count every line", () => {
  const base = { accounts: coa, entries: books.entries, lines: books.lines, basis: "accrual" as const, from: "2026-03-01", to: "2026-03-31" };
  const byParty = buildGroupedGeneralLedger({ ...base, accountIds: ["cash"], counterpartyIds: ["cp-landlord"] });
  assert.equal(byParty.groups.length, 1);
  const cash = byParty.groups[0];
  // Opening includes February's rent although the filter would show it; the running balance includes the donation it hides.
  assert.equal(cash.openingBalanceCents, 535_000);
  assert.deepEqual(cash.rows.map((row) => [row.entryId, row.balanceCents]), [["rent-2026", 540_000]]);
  assert.equal(cash.closingBalanceCents, 639_000);
  assert.equal(cash.creditCents, 25_000);
  assert.equal(byParty.filtered, true);
  // By source.
  assert.equal(ledgerSourceKind("invoice_payment"), "invoice");
  assert.equal(ledgerSourceKind("bill_payment"), "bill");
  assert.equal(ledgerSourceKind("payroll_accrual"), "payroll");
  assert.equal(ledgerSourceKind("transactionCandidate"), "bank");
  assert.equal(ledgerSourceKind("adjustment"), "manual");
  assert.equal(ledgerSourceKind("opening_balance"), "other");
  const payroll = buildGroupedGeneralLedger({ ...base, sources: ["payroll"] });
  assert.deepEqual(payroll.groups.map((group) => [group.account.code, group.rows.length]), [["1000", 1], ["5200", 1]]);
  assert.equal(payroll.groups[0].rows[0].balanceCents, 639_000);
  // By amount: lines from $250 to $1,000.
  const amount = buildGroupedGeneralLedger({ ...base, minAmountCents: 25_000, maxAmountCents: 100_000 });
  assert.ok(amount.groups.every((group) => group.rows.every((row) => Math.max(row.debitCents, row.creditCents) >= 25_000 && Math.max(row.debitCents, row.creditCents) <= 100_000)));
  assert.ok(!amount.groups.flatMap((group) => group.rows).some((row) => row.entryId === "payroll-2026"));
  // By tag (a report dimension): only the tagged donation line; the cash account's balance is untouched.
  const tagged = buildGroupedGeneralLedger({ ...base, filter: { dimensions: [{ kind: "tag", values: ["tag-gala"] }] } });
  assert.deepEqual(tagged.groups.map((group) => group.account.code), ["4000"]);
  assert.equal(tagged.groups[0].closingBalanceCents, 30_000);
  // Several accounts, and a chosen account with no lines still shows its balance.
  const several = buildGroupedGeneralLedger({ ...base, accountIds: ["rent", "gic", "net"] });
  assert.deepEqual(several.groups.map((group) => [group.account.code, group.rows.length, group.closingBalanceCents]), [["1050", 0, 0], ["3000", 0, 500_000], ["5200", 2, 71_000]]);
  // Cash basis leaves out the accrual-only audit entry.
  const cashBasis = buildGroupedGeneralLedger({ ...base, basis: "cash" });
  assert.ok(!cashBasis.groups.some((group) => group.account.code === "5400"));
});

/* ----------------------------------------------------- account subtypes */

check("account subtypes: guesses keep today's classification; a picked subtype decides the group and cash-flow activity", () => {
  const legacyCases: BooksAccount[] = [
    { _id: "a", name: "Chequing", accountType: "Bank", subtype: "chequing" },
    { _id: "b", name: "Receivable", accountType: "Asset", subtype: "receivable" },
    { _id: "c", name: "Projector", accountType: "Asset", subtype: "fixed_asset" },
    { _id: "d", name: "Equipment loan", accountType: "Liability", subtype: "equipment loan" },
    { _id: "e", name: "Two-year GIC", accountType: "Asset", subtype: "investment" },
    { _id: "f", name: "Card", accountType: "Credit", subtype: "credit_card" },
    { _id: "g", name: "Net assets", accountType: "Equity", subtype: "net_assets" },
    { _id: "h", name: "Odd", accountType: "Asset", subtype: "long_term deposit thing" },
    { _id: "i", name: "Payable", accountType: "Liability" },
    { _id: "j", name: "Rent", accountType: "Expense", subtype: "facilities" },
  ];
  for (const account of legacyCases) {
    const resolved = resolveAccountSubtype(account);
    assert.equal(resolved.guessed, true, account.name);
    // The guessed subtype always sits in the group the old rule put the account in.
    const group = accountSubtype(resolved.id)?.group ?? null;
    assert.equal(group, legacyBalanceSheetGroup(account), account.name);
    assert.equal(balanceSheetGroup(account), legacyBalanceSheetGroup(account), account.name);
  }
  assert.equal(resolveAccountSubtype(legacyCases[0]).id, "cash");
  assert.equal(resolveAccountSubtype(legacyCases[1]).id, "accounts_receivable");
  assert.equal(resolveAccountSubtype(legacyCases[2]).id, "capital_assets");
  assert.equal(resolveAccountSubtype(legacyCases[3]).id, "long_term_debt");
  assert.equal(resolveAccountSubtype(legacyCases[4]).id, "short_term_investments");
  assert.equal(resolveAccountSubtype(legacyCases[6]).id, "unrestricted_net_assets");
  assert.equal(resolveAccountSubtype(legacyCases[8]).id, "other_current_liabilities");
  assert.equal(resolveAccountSubtype(legacyCases[9]).id, "occupancy");
  // Picking fixes the old guesses: the equipment loan is current debt, the GIC a long-term investment.
  const loan: BooksAccount = { ...legacyCases[3], statementSubtype: "current_debt" };
  assert.deepEqual(resolveAccountSubtype(loan), { id: "current_debt", guessed: false });
  assert.equal(balanceSheetGroup(loan), "current_liabilities");
  assert.equal(cashFlowActivity(loan), "financing");
  const gic: BooksAccount = { ...legacyCases[4], statementSubtype: "long_term_investments" };
  assert.equal(balanceSheetGroup(gic), "capital_assets");
  assert.equal(cashFlowActivity(gic), "investing");
  // A subtype from another section is ignored; the guess stands.
  assert.equal(resolveAccountSubtype({ ...legacyCases[1], statementSubtype: "long_term_debt" }).guessed, true);
  // The explicit cash-flow override still wins.
  assert.equal(cashFlowActivity({ ...gic, cashFlowClass: "operating" }), "operating");
  // Cash: Bank accounts always; an asset account picked as Cash; else the old "cash" in the subtype.
  assert.equal(isCashAccount({ accountType: "Asset", subtype: "petty", statementSubtype: "cash" }), true);
  assert.equal(isCashAccount({ accountType: "Asset", subtype: "cash", statementSubtype: "short_term_investments" }), false);
  assert.equal(isCashAccount({ accountType: "Asset", subtype: "restricted_cash" }), true);
  assert.ok(subtypesForType("Credit").some((subtype) => subtype.id === "credit_card"));
  assert.ok(subtypesForType("Equity").some((subtype) => subtype.id === "endowment_net_assets"));
  assert.ok(subtypesForType("Liability").some((subtype) => subtype.id === "deferred_contributions"));
  assert.match(systemAccountReason({ accountType: "Asset", subtype: "receivable" }) ?? "", /post to this account automatically/);
  assert.match(systemAccountReason({ accountType: "Bank" }) ?? "", /Accounts page/);
  assert.equal(systemAccountReason({ accountType: "Expense", subtype: "facilities" }), null);
});

check("balance sheet moves an account only once its subtype is picked", () => {
  const accountsBefore: BooksAccount[] = [
    { _id: "cash", name: "Chequing", accountType: "Bank" },
    { _id: "loan", code: "2500", name: "Equipment loan", accountType: "Liability", subtype: "equipment loan" },
    { _id: "net", name: "Net assets", accountType: "Equity" },
  ];
  const entries: BooksEntry[] = [{ _id: "e1", date: "2026-01-05", status: "posted", source: "manual", memo: "Loan" }];
  const lines: BooksLine[] = [
    { _id: "l1", journalEntryId: "e1", accountId: "cash", side: "debit", amountCents: 50_000 },
    { _id: "l2", journalEntryId: "e1", accountId: "loan", side: "credit", amountCents: 50_000 },
  ];
  const periods = [singlePeriod("p", "Jan 2026", "2026-01-01", "2026-01-31")];
  const flat = (rows: BooksReportRow[]): string[] => rows.flatMap((row) => [row.id, ...flat(row.children ?? [])]);
  const ids = (report: ReturnType<typeof buildBalanceSheet>) => flat(report.rows).join(" ");
  const before = buildBalanceSheet({ accounts: accountsBefore, entries, lines, basis: "accrual", periods });
  assert.match(ids(before), /long_term_liabilities:loan/);
  const after = buildBalanceSheet({ accounts: accountsBefore.map((account) => account._id === "loan" ? { ...account, statementSubtype: "current_debt" } : account), entries, lines, basis: "accrual", periods });
  assert.match(ids(after), /current_liabilities:loan/);
  assert.doesNotMatch(ids(after), /long_term_liabilities/);
});

/* ---------------------------- chart upkeep and journal entries, portable */

const db = new MemoryDb({ seed: {} });
const caps = makeCapabilities({});
let counter = 0;
const runtime = () => new PortableRuntime({ db, capabilities: caps, principalProvider: portableTestPrincipal });
function mutate<R>(handler: (ctx: PortableMutationCtx) => Promise<R>): Promise<R> {
  const name = `reports:m${(counter += 1)}`;
  return runtime().register(definePortableMutation({ name, handler: (ctx: PortableMutationCtx) => handler(ctx) })).runMutation<R>(name, {});
}
function read<R>(handler: (ctx: PortableQueryCtx) => Promise<R>): Promise<R> {
  const name = `reports:q${(counter += 1)}`;
  return runtime().register(definePortableQuery({ name, handler: (ctx: PortableQueryCtx) => handler(ctx) })).runQuery<R>(name, {});
}
async function refused(label: string, pattern: RegExp, fn: () => Promise<unknown>) {
  await assert.rejects(fn, (error: unknown) => {
    assert.ok(error instanceof Error, label);
    assert.match(error.message, pattern, label);
    return true;
  }, label);
}
async function checkAsync(label: string, fn: () => Promise<void>) {
  await fn();
  passed += 1;
  console.log(`✓ ${label}`);
}

const ws = await mutate(async (ctx) => {
  const societyId = await ctx.db.insert("societies", { name: "Upkeep Co", fiscalYearEnd: "12-31" });
  await seedPortableTestMembership(ctx, societyId);
  const connectionId = await ctx.db.insert("financialConnections", { societyId, provider: "societyer", status: "connected", accountLabel: "Ledger", syncMode: "internal", connectedAtISO: "2026-01-01T00:00:00.000Z", demo: false });
  const account = (code: string, name: string, accountType: string, extra: Record<string, unknown> = {}) => ctx.db.insert("financialAccounts", { societyId, connectionId, externalId: `societyer:${code}`, code, name, currency: "CAD", accountType, balanceCents: 0, isRestricted: false, ...extra });
  const bank = await account("1000", "Chequing", "Bank", { subtype: "chequing" });
  const receivable = await account("1100", "Accounts receivable", "Asset", { subtype: "receivable" });
  const loan = await account("2500", "Equipment loan", "Liability", { subtype: "equipment loan" });
  const audit = await account("5400", "Audit fees", "Expense", { subtype: "professional_fees" });
  const accrued = await account("2150", "Year-end accruals", "Liability");
  const unused = await account("5990", "Never used", "Expense");
  const parent = await account("6000", "Office", "Expense");
  const child = await account("6010", "Postage", "Expense", { parentAccountId: parent });
  const mapped = await account("6100", "Mapped supplies", "Expense");
  await ctx.db.insert("accountingAccountMappings", { societyId, provider: "societyer", externalAccountName: "Supplies", financialAccountId: mapped, status: "active", createdAtISO: "2026-01-01T00:00:00.000Z", updatedAtISO: "2026-01-01T00:00:00.000Z" });
  const groupA = await ctx.db.insert("financeTagGroups", { societyId, name: "Program", sortOrder: 0, createdAtISO: "2026-01-01T00:00:00.000Z", updatedAtISO: "2026-01-01T00:00:00.000Z" });
  const groupB = await ctx.db.insert("financeTagGroups", { societyId, name: "Grant", sortOrder: 1, createdAtISO: "2026-01-01T00:00:00.000Z", updatedAtISO: "2026-01-01T00:00:00.000Z" });
  const tagYouth = await ctx.db.insert("financeTags", { societyId, groupId: groupA, name: "Youth", sortOrder: 0, createdAtISO: "2026-01-01T00:00:00.000Z", updatedAtISO: "2026-01-01T00:00:00.000Z" });
  const tagSeniors = await ctx.db.insert("financeTags", { societyId, groupId: groupA, name: "Seniors", sortOrder: 1, createdAtISO: "2026-01-01T00:00:00.000Z", updatedAtISO: "2026-01-01T00:00:00.000Z" });
  const tagHarbour = await ctx.db.insert("financeTags", { societyId, groupId: groupB, name: "Harbour Fund", sortOrder: 0, createdAtISO: "2026-01-01T00:00:00.000Z", updatedAtISO: "2026-01-01T00:00:00.000Z" });
  const document = await ctx.db.insert("documents", { societyId, title: "Audit engagement letter", category: "Other", tags: [], createdAtISO: "2026-01-01T00:00:00.000Z" });
  return { societyId, bank, receivable, loan, audit, accrued, unused, parent, child, mapped, tagYouth, tagSeniors, tagHarbour, document };
});

await checkAsync("chart accounts: a picked subtype is checked against the type, and an edit keeps the system's free-text subtype", async () => {
  await mutate((ctx) => upsertChartAccountPortable(ctx, { id: ws.loan, societyId: ws.societyId, code: "2500", name: "Equipment loan", accountType: "Liability", statementSubtype: "current_debt" }));
  const loan = await read((ctx) => ctx.db.get(ws.loan, "financialAccounts"));
  assert.equal(loan?.subtype, "equipment loan");
  assert.equal(loan?.statementSubtype, "current_debt");
  await refused("subtype from another section", /fits the account type/, () => mutate((ctx) => upsertChartAccountPortable(ctx, { id: ws.audit, societyId: ws.societyId, name: "Audit fees", accountType: "Expense", statementSubtype: "cash" })));
  // A system account can't leave its section even before it has lines.
  await refused("system account section", /post to this account automatically/, () => mutate((ctx) => upsertChartAccountPortable(ctx, { id: ws.receivable, societyId: ws.societyId, name: "Accounts receivable", accountType: "Expense" })));
  // The rules lane's create call (no subtypes at all) still works.
  const created = await mutate((ctx) => upsertChartAccountPortable(ctx, { societyId: ws.societyId, name: "Created from a category", accountType: "Expense" }));
  assert.ok(created);
  const register = await read((ctx) => chartOfAccountsRegisterPortable(ctx, { societyId: ws.societyId }));
  const byCode = new Map(register.map((row) => [row.code, row]));
  assert.equal(byCode.get("2500")?.subtypeGuessed, false);
  assert.equal(byCode.get("5400")?.subtypeId, "professional_fees");
  assert.equal(byCode.get("5400")?.subtypeGuessed, true);
  assert.ok(byCode.get("1100")?.systemReason);
  assert.equal(byCode.get("6000")?.childCount, 1);
  const confirmed = await mutate((ctx) => confirmAccountSubtypesPortable(ctx, { societyId: ws.societyId, items: [{ id: ws.audit, statementSubtype: "professional_fees" }] }));
  assert.equal(confirmed, 1);
  await refused("confirm with a wrong subtype", /fits/, () => mutate((ctx) => confirmAccountSubtypesPortable(ctx, { societyId: ws.societyId, items: [{ id: ws.audit, statementSubtype: "cash" }] })));
});

await checkAsync("journal entries: basis, tags (one per group), who posted, reversal on a chosen date, attachments", async () => {
  const entryId = await mutate((ctx) => upsertJournalEntryPortable(ctx, {
    societyId: ws.societyId,
    date: "2026-03-31",
    memo: "Accrue the audit fee",
    source: "manual",
    status: "posted",
    basis: "accrual-only",
    sourceDocumentIds: [ws.document],
    lines: [
      { accountId: ws.audit, side: "debit", amountCents: 450_000, tagIds: [ws.tagYouth, ws.tagHarbour] },
      { accountId: ws.accrued, side: "credit", amountCents: 450_000 },
    ],
  }));
  await refused("two tags from one group", /one tag from each tag group/, () => mutate((ctx) => upsertJournalEntryPortable(ctx, {
    societyId: ws.societyId, date: "2026-03-31", memo: "Bad tags", source: "manual", status: "posted",
    lines: [{ accountId: ws.audit, side: "debit", amountCents: 100, tagIds: [ws.tagYouth, ws.tagSeniors] }, { accountId: ws.accrued, side: "credit", amountCents: 100 }],
  })));
  const detail = await read((ctx) => journalEntryPortable(ctx, { id: entryId }));
  assert.equal(detail.basis, "accrual-only");
  assert.equal(detail.createdByName, "Portable fixture owner");
  assert.equal(detail.postedByName, "Portable fixture owner");
  assert.ok(detail.postedAtISO);
  const debit = detail.lines.find((line) => line.side === "debit");
  assert.deepEqual([...(debit?.tagIds ?? [])].sort(), [ws.tagYouth, ws.tagHarbour].sort());
  // The accrual is in accrual-basis reports only, and the tag filter finds its line.
  const books = await read(async (ctx) => ({
    accounts: (await ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", ws.societyId)).collect()) as BooksAccount[],
    entries: (await ctx.db.query("journalEntries").withIndex("by_society", (q) => q.eq("societyId", ws.societyId)).collect()) as BooksEntry[],
    lines: (await ctx.db.query("journalLines").withIndex("by_society", (q) => q.eq("societyId", ws.societyId)).collect()) as BooksLine[],
  }));
  const tb = (basis: "cash" | "accrual") => buildTrialBalanceReport({ ...books, basis, from: "2026-01-01", to: "2026-03-31" });
  assert.equal(tb("accrual").totals.debitCents, 450_000);
  assert.equal(tb("cash").totals.debitCents, 0);
  const tagged = buildGroupedGeneralLedger({ ...books, basis: "accrual", from: "2026-01-01", to: "2026-12-31", filter: { dimensions: [{ kind: "tag", values: [ws.tagYouth] }] } });
  assert.deepEqual(tagged.groups.map((group) => group.account.code), ["5400"]);
  // Reverse on the first day of the next period.
  assert.equal(nextPeriodStartOf("2026-03-31"), "2026-04-01");
  assert.equal(nextPeriodStartOf("2026-12-15"), "2027-01-01");
  const reversalId = await mutate((ctx) => reverseJournalEntryPortable(ctx, { id: entryId, date: "2026-04-01", reason: "Accrual reverses when the bill arrives" }));
  const reversal = await read((ctx) => journalEntryPortable(ctx, { id: reversalId }));
  assert.equal(reversal.date, "2026-04-01");
  assert.equal(reversal.basis, "accrual-only");
  assert.equal(reversal.postedByName, "Portable fixture owner");
  // Attachments can be changed on any entry; they move no amounts.
  await mutate((ctx) => setJournalEntryAttachmentsPortable(ctx, { id: entryId, sourceDocumentIds: [] }));
  assert.equal((await read((ctx) => journalEntryPortable(ctx, { id: entryId }))).sourceDocumentIds, undefined);
  await mutate((ctx) => setJournalEntryAttachmentsPortable(ctx, { id: reversalId, sourceDocumentIds: [ws.document] }));
  assert.deepEqual((await read((ctx) => journalEntryPortable(ctx, { id: reversalId }))).sourceDocumentIds, [ws.document]);
  // Each attachment change is in the books change log with who and when, dated to the entry, and changes nothing else.
  const attachmentLog = (await db.query("ledgerChanges").collect()).filter((row) => row.recordTable === "journalEntries" && /attach/i.test(String(row.summary)));
  assert.equal(attachmentLog.length, 2);
  for (const row of attachmentLog) {
    assert.ok(row.actorName && row.atISO);
    assert.deepEqual(row.changedFields, ["sourceDocumentIds"]);
  }
  assert.deepEqual(attachmentLog.find((row) => row.recordId === entryId)?.ledgerDates, ["2026-03-31"]);
});

await checkAsync("chart accounts: archive hides, keeps reports, restores; delete only the unused; system accounts protected", async () => {
  await refused("system account", /post to this account automatically/, () => mutate((ctx) => setChartAccountArchivedPortable(ctx, { id: ws.receivable, archived: true })));
  await refused("bank account", /Accounts page/, () => mutate((ctx) => setChartAccountArchivedPortable(ctx, { id: ws.bank, archived: true })));
  await refused("parent of an active sub-account", /sub-accounts/, () => mutate((ctx) => setChartAccountArchivedPortable(ctx, { id: ws.parent, archived: true })));
  await refused("mapped account", /mappings/, () => mutate((ctx) => setChartAccountArchivedPortable(ctx, { id: ws.mapped, archived: true })));
  await mutate((ctx) => setChartAccountArchivedPortable(ctx, { id: ws.audit, archived: true }));
  const archived = await read((ctx) => ctx.db.get(ws.audit, "financialAccounts"));
  assert.ok(archived?.archivedAtISO);
  const register = await read((ctx) => chartOfAccountsRegisterPortable(ctx, { societyId: ws.societyId }));
  assert.equal(register.find((row) => row.code === "5400")?.archived, true);
  // Still in reports for the period it has lines in.
  const books = await read(async (ctx) => ({
    accounts: (await ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", ws.societyId)).collect()) as BooksAccount[],
    entries: (await ctx.db.query("journalEntries").withIndex("by_society", (q) => q.eq("societyId", ws.societyId)).collect()) as BooksEntry[],
    lines: (await ctx.db.query("journalLines").withIndex("by_society", (q) => q.eq("societyId", ws.societyId)).collect()) as BooksLine[],
  }));
  const march = buildTrialBalanceReport({ ...books, basis: "accrual", from: "2026-03-01", to: "2026-03-31" });
  assert.equal(march.rows.flatMap((row) => row.children ?? []).find((row) => row.id === `trial:${ws.audit}`)?.values?.debit, 450_000);
  await mutate((ctx) => setChartAccountArchivedPortable(ctx, { id: ws.audit, archived: false }));
  assert.equal((await read((ctx) => ctx.db.get(ws.audit, "financialAccounts")))?.archivedAtISO, undefined);
  await refused("delete with lines", /Archive it instead/, () => mutate((ctx) => deleteChartAccountPortable(ctx, { id: ws.audit })));
  await refused("delete a parent", /sub-accounts/, () => mutate((ctx) => deleteChartAccountPortable(ctx, { id: ws.parent })));
  await refused("delete a mapped account", /mappings/, () => mutate((ctx) => deleteChartAccountPortable(ctx, { id: ws.mapped })));
  await refused("delete a system account", /post to this account automatically/, () => mutate((ctx) => deleteChartAccountPortable(ctx, { id: ws.receivable })));
  await mutate((ctx) => deleteChartAccountPortable(ctx, { id: ws.unused }));
  assert.equal(await read((ctx) => ctx.db.get(ws.unused, "financialAccounts")), null);
});

console.log(`\n${passed} report extension checks passed.`);
