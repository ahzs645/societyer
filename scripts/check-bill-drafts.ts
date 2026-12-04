// Bill drafts from documents: what a bill's text says beyond the receipt
// fields (printed due date, terms, GST/HST number, email, line items), the
// draft built from a reading (vendor matched on name, GST number, email
// domain and earlier bills; the account from the vendor's earlier bills;
// GST/PST/HST as the lines' purchase tax codes; checks when the amounts don't
// add up), and the duplicate warnings (same file, same number, same vendor
// and amount within 14 days).
import assert from "node:assert/strict";
import { readBillDocument, readGstNumber } from "../shared/billReading";
import { accountFromVendorBills, billDraftFromReading, matchVendor, normalizeVendorName, taxCodeForAmounts, type DraftBillHistory, type DraftVendor } from "../shared/receiptDrafts";
import { readReceiptText, fieldValues } from "../shared/receiptExtraction";
import { billDuplicateWarnings, billTotalCents } from "../shared/bills";

const TODAY = "2026-12-04";
const vendors: DraftVendor[] = [
  { _id: "v-hydro", name: "Coastal Hydro Inc.", email: "billing@coastalhydro.ca", taxIdentifier: "123456789 RT0001", defaultAccountId: "acct-utilities" },
  { _id: "v-print", name: "Peak Printing Ltd", email: "accounts@peakprint.ca" },
  { _id: "v-gmail", name: "Jo's Catering", email: "jos.catering@gmail.com" },
];
const accounts = new Set(["acct-utilities", "acct-printing", "acct-office"]);
const history: DraftBillHistory[] = [
  { _id: "b1", vendorId: "v-print", billDate: "2026-10-01", totalCents: 33600, lifecycle: "approved", lines: [{ accountId: "acct-printing" }] },
  { _id: "b2", vendorId: "v-print", billDate: "2026-11-01", totalCents: 12000, lifecycle: "approved", lines: [{ accountId: "acct-printing" }, { accountId: "acct-office" }] },
  { _id: "b3", vendorId: "v-print", billDate: "2026-11-15", totalCents: 9000, lifecycle: "canceled", lines: [{ accountId: "acct-office" }] },
];

/* ------------------------------------------------- reading a bill's text */
{
  const text = [
    "Peak Printing Ltd",
    "accounts@peakprint.ca",
    "GST Reg. No. 987654321 RT0001",
    "Invoice # PP-2044",
    "Invoice Date: 2026-11-20   Due Date: 2026-12-20",
    "Terms: Net 30",
    "Business cards (500)        120.00",
    "Event posters               180.00",
    "Subtotal                    300.00",
    "GST 5%                       15.00",
    "PST 7%                       21.00",
    "Total due                   336.00",
  ].join("\n");
  const reading = readReceiptText(text, { source: "pdf-text" });
  const values = fieldValues(reading.fields);
  assert.equal(values.totalCents, 33600);
  assert.equal(values.subtotalCents, 30000);
  const details = readBillDocument(text, { subtotalCents: values.subtotalCents, totalCents: values.totalCents, hasTax: true });
  assert.equal(details.dueDate, "2026-12-20", "the printed due date");
  assert.equal(details.termsDays, 30);
  assert.equal(details.gstNumber, "987654321 RT0001");
  assert.equal(details.email, "accounts@peakprint.ca");
  assert.deepEqual(details.lineItems, [{ description: "Business cards (500)", amountCents: 12000 }, { description: "Event posters", amountCents: 18000 }], "line items that add up to the subtotal");

  // A header row above a row of dates.
  const table = readBillDocument("Invoice Date      Due Date\n2026-11-01        2026-11-30\nTotal 50.00");
  assert.equal(table.dueDate, "2026-11-30", "the date under the due-date heading");
  assert.equal(readBillDocument("Amount due: $50.00\nDue on receipt").dueDate, undefined, "'amount due' is not a due date");
  assert.equal(readBillDocument("Payment terms: due on receipt").termsDays, 0);
  assert.equal(readGstNumber("GST/HST # 123 456 789"), "123456789");
  assert.equal(readBillDocument("Widgets 10.00\nGizmos 5.00\nSubtotal 20.00", { subtotalCents: 2000 }).lineItems, undefined, "lines that don't add up are not offered");

  // The draft from that reading.
  const draft = billDraftFromReading({ values, details, taxIncluded: reading.taxIncluded, suggestion: null, vendors, bills: history, lineAccountIds: accounts, today: TODAY });
  assert.equal(draft.vendorId, "v-print");
  assert.equal(draft.vendorMatch?.strength, "strong");
  assert.ok(draft.vendorMatch?.reasons.includes("same email address"));
  assert.equal(draft.billNumber, "PP-2044");
  assert.equal(draft.billDate, "2026-11-20");
  assert.equal(draft.dueDate, "2026-12-20");
  assert.equal(draft.terms, "net_30", "the terms printed agree with the due date");
  assert.deepEqual(draft.lines.map((line) => [line.memo, line.amountCents, line.taxCode, line.taxIncluded, line.accountId]), [
    ["Business cards (500)", 12000, "GST_PST_BC", false, "acct-printing"],
    ["Event posters", 18000, "GST_PST_BC", false, "acct-printing"],
  ], "separate lines, before tax, coded GST + PST so the GST is an input tax credit");
  assert.equal(billTotalCents(draft.lines), 33600, "the lines with tax come to the printed total");
  assert.deepEqual(draft.checks, [], "everything adds up");
  assert.match(draft.accountReason ?? "", /2 earlier bills from Peak Printing/, "the account most used on the vendor's live earlier bills");
  assert.ok(draft.read.dueDate && draft.read.tax && draft.read.lines && draft.read.vendor);
}

/* ------------------------------------------- taxes that don't add up */
{
  // Subtotal 100 + GST 5 + PST 7 = 112, but the bill says 115.
  const values = { vendor: "Coastal Hydro", date: "2026-11-02", subtotalCents: 10000, gstCents: 500, pstCents: 700, totalCents: 11500, currency: "CAD" };
  const draft = billDraftFromReading({ values, suggestion: null, vendors, bills: [], lineAccountIds: accounts, today: TODAY });
  assert.equal(draft.lines.length, 1);
  assert.equal(draft.lines[0].amountCents, 11500, "the printed total is kept");
  assert.equal(draft.lines[0].taxCode, "GST_PST_BC");
  const kinds = draft.checks.map((check) => check.kind);
  assert.ok(kinds.includes("total"), "subtotal plus taxes differs from the total");
  assert.ok(kinds.includes("tax"), "the tax code works out to different GST and PST than printed");
  assert.match(draft.checks.find((check) => check.kind === "total")!.message, /\$112\.00.*\$115\.00/);

  // GST on everything, PST on only part of it: two lines, one with PST and one without.
  const partly = billDraftFromReading({ values: { subtotalCents: 20000, gstCents: 1000, pstCents: 700, totalCents: 21700 }, suggestion: null, vendors, lineAccountIds: accounts, today: TODAY });
  assert.deepEqual(partly.lines.map((line) => [line.amountCents, line.taxCode, line.taxIncluded]), [[10000, "GST_PST_BC", false], [10000, "GST", false]]);
  assert.equal(billTotalCents(partly.lines), 21700);
  assert.deepEqual(partly.checks, [], "the split accounts for every tax printed");
  // GST that isn't 5% of anything sensible: one line for the total, and the tax check says so.
  const odd = billDraftFromReading({ values: { subtotalCents: 20000, gstCents: 900, totalCents: 20900 }, suggestion: null, vendors, lineAccountIds: accounts, today: TODAY });
  assert.deepEqual(odd.checks.map((check) => check.kind), ["tax"], "the totals add up but the GST isn't 5%");

  // A due date before the bill date is left out, with a warning.
  const early = billDraftFromReading({ values: { date: "2026-11-10", totalCents: 1000 }, details: { dueDate: "2026-10-01" }, suggestion: null, vendors, lineAccountIds: accounts, today: TODAY });
  assert.equal(early.dueDate, undefined);
  assert.deepEqual(early.checks.map((check) => check.kind), ["due_date"]);

  // Terms without a printed date give the due date; a foreign-currency bill carries no Canadian tax code.
  const terms = billDraftFromReading({ values: { date: "2026-11-10", totalCents: 1000, gstCents: 48, currency: "USD" }, details: { termsDays: 15 }, suggestion: null, vendors, lineAccountIds: accounts, today: TODAY });
  assert.equal(terms.terms, "net_15");
  assert.equal(terms.dueDate, "2026-11-25");
  assert.equal(terms.lines[0].taxCode, undefined);
}

/* ------------------------------------------------------- tax codes */
assert.equal(taxCodeForAmounts({ subtotalCents: 10000, hstCents: 1300, totalCents: 11300 }), "HST_ON");
assert.equal(taxCodeForAmounts({ subtotalCents: 10000, hstCents: 1500, totalCents: 11500 }), "HST_NB");
assert.equal(taxCodeForAmounts({ subtotalCents: 10000, hstCents: 1400 }), "HST_NS");
assert.equal(taxCodeForAmounts({ gstCents: 500 }), "GST");
assert.equal(taxCodeForAmounts({ pstCents: 700 }), "PST_BC");
assert.equal(taxCodeForAmounts({ totalCents: 100 }), undefined);

/* ------------------------------------------------------- vendor matching */
assert.equal(normalizeVendorName("COASTAL HYDRO, INC."), "coastal hydro");
assert.equal(normalizeVendorName("Smith & Sons Ltd."), "smith and sons");
{
  const byGst = matchVendor({ name: "CH Utilities", gstNumber: "123456789RT0001" }, vendors);
  assert.equal(byGst?.vendorId, "v-hydro");
  assert.equal(byGst?.strength, "strong");
  assert.ok(byGst?.reasons.includes("same GST/HST number"));
  const byDomain = matchVendor({ email: "ap@coastalhydro.ca" }, vendors);
  assert.equal(byDomain?.vendorId, "v-hydro");
  assert.ok(byDomain?.reasons.includes("same email domain (coastalhydro.ca)"));
  assert.equal(matchVendor({ email: "someone.else@gmail.com" }, vendors), null, "a shared mail domain proves nothing");
  const byName = matchVendor({ name: "Coastal Hydro" }, vendors);
  assert.equal(byName?.strength, "strong", "the same name once 'Inc.' is dropped");
  const similar = matchVendor({ name: "Peak Printing and Design" }, vendors, history);
  assert.equal(similar?.vendorId, "v-print");
  assert.equal(similar?.strength, "partial", "a similar name alone is only a partial match");
  assert.equal(matchVendor({ name: "Totally Different Co" }, vendors), null);
  // An unmatched vendor is offered for creation with what the bill says about it.
  const unknown = billDraftFromReading({ values: { vendor: "New Supplier Ltd", totalCents: 5000 }, details: { email: "hi@newsupplier.ca", gstNumber: "111222333 RT0001" }, suggestion: null, vendors, lineAccountIds: accounts, today: TODAY });
  assert.equal(unknown.vendorId, undefined);
  assert.equal(unknown.vendorNameOnBill, "New Supplier Ltd");
  assert.deepEqual(unknown.vendorDetails, { email: "hi@newsupplier.ca", gstNumber: "111222333 RT0001" });
  // A partial match fills nothing in but is offered.
  const partial = billDraftFromReading({ values: { vendor: "Peak Printing and Design", totalCents: 5000 }, suggestion: null, vendors, bills: history, lineAccountIds: accounts, today: TODAY });
  assert.equal(partial.vendorId, undefined);
  assert.equal(partial.vendorMatch?.vendorId, "v-print");
}
assert.deepEqual(accountFromVendorBills("v-print", history, accounts), { accountId: "acct-printing", billCount: 2 }, "canceled bills don't count");
assert.equal(accountFromVendorBills("v-print", history, new Set(["acct-office"]))?.accountId, "acct-office", "only accounts a bill line may use");

/* ------------------------------------------------------- duplicates */
{
  const others = [
    { _id: "d1", vendorId: "v1", billNumber: "INV-0042", billDate: "2026-11-01", totalCents: 5000, lifecycle: "approved" },
    { _id: "d2", vendorId: "v1", billDate: "2026-11-10", totalCents: 7500, lifecycle: "draft" },
    { _id: "d3", vendorId: "v2", billDate: "2026-11-10", totalCents: 7500, lifecycle: "approved", documentSha256: "abc" },
    { _id: "d4", vendorId: "v1", billDate: "2026-11-12", totalCents: 7500, lifecycle: "canceled" },
  ];
  const byNumber = billDuplicateWarnings({ vendorId: "v1", billNumber: "inv 42", billDate: "2026-12-01", totalCents: 1 }, others);
  assert.deepEqual(byNumber.map((row) => [row.bill._id, row.reason]), [["d1", "number"]]);
  const noNumber = billDuplicateWarnings({ vendorId: "v1", billDate: "2026-11-20", totalCents: 7500 }, others);
  assert.deepEqual(noNumber.map((row) => [row.bill._id, row.reason]), [["d2", "amount"]], "a bill without a number is caught by vendor and amount; canceled bills don't count");
  assert.deepEqual(billDuplicateWarnings({ vendorId: "v1", billDate: "2026-11-25", totalCents: 7500 }, others), [], "15 days apart is outside the window");
  const sameFile = billDuplicateWarnings({ vendorId: "v9", billDate: "2026-01-01", totalCents: 1, documentSha256: "abc" }, others);
  assert.deepEqual(sameFile.map((row) => [row.bill._id, row.reason]), [["d3", "file"]], "the same file, whatever the vendor");
  assert.deepEqual(billDuplicateWarnings({ _id: "d2", vendorId: "v1", billDate: "2026-11-10", totalCents: 7500 }, others), [], "a bill is not its own duplicate");
}

// The letterhead: a PDF's text layer runs the name into the address, and a
// "Terms: Net 30" line is a label, not a vendor.
{
  const joined = readReceiptText("Northshore Plumbing Co. 12 Lonsdale Ave, North Vancouver, BC V7M 2E4\nINVOICE\nInvoice number: NP-118\nTerms: Net 30\nTotal: $315.00", { source: "pdf-text" });
  assert.equal(joined.fields.vendor?.value, "Northshore Plumbing Co.");
  const labelsOnly = readReceiptText("INVOICE\nTerms: Net 30\nDue date: December 13, 2026\nTotal: $50.00", { source: "pdf-text" });
  assert.equal(labelsOnly.fields.vendor, undefined, "a label and its value is not a letterhead");
  const plain = readReceiptText("Westside Printing Co-op\n1120 Commercial Drive\nInvoice WP-1\nTotal $10.00", { source: "pdf-text" });
  assert.equal(plain.fields.vendor?.value, "Westside Printing Co-op");
}

console.log("bill draft checks passed");
