// Imported bills gate: a bill imported from Wave (provider identity, no
// approval entry) was never posted to these books, so every posting path
// refuses it with a clear message and posts nothing (record payment, mark
// paid, vendor credit and write-off). "Link bank payment" records the bank
// line that paid it in the import's shape (payment dated the bank line's date
// for its amount, linked by financialTransactionId; the line matched to the
// bill) without journal entries or re-categorising the line, is idempotent,
// and can be removed again without touching the books. Then the record links
// behind the panels: a bank line names its bill, a receipt document names its
// bank lines, a pay stub names its pay run and employee (payroll access only),
// and the source record panel shows the raw import with restricted payloads
// withheld from readers without payroll access.
import assert from "node:assert/strict";
import { billPaymentMethodFromBank, isUnpostedImportedBill, providerLabel, unpostedImportedBillMessage } from "../shared/bills";
import { attentionReasons, needsStatementReview } from "../shared/transactionAttention";
import { categorisationMethods } from "../src/features/financials/transactions/transactionFilters";
import type { PortableDoc, PortableMutationCtx } from "../shared/portable/ctx";

const AT_REVIEWED = "2026-02-01T00:00:00.000Z";

// ---- pure helpers
{
  assert.equal(isUnpostedImportedBill({ provider: "wave" }), true);
  assert.equal(isUnpostedImportedBill({ provider: "wave", journalEntryId: "je" }), false, "an imported bill approved here is posted");
  assert.equal(isUnpostedImportedBill({}), false, "a bill entered here is not imported");
  assert.equal(providerLabel("wave"), "Wave");
  assert.equal(providerLabel("acme"), "Acme");
  assert.match(unpostedImportedBillMessage({ provider: "wave" }), /imported from Wave .*"Link bank payment"/);
  assert.equal(billPaymentMethodFromBank("Interac e-Transfer"), "e_transfer");
  assert.equal(billPaymentMethodFromBank("Pre-authorized debit"), "pre_authorized_debit");
  assert.equal(billPaymentMethodFromBank("Bank service charge"), "other");
  assert.equal(billPaymentMethodFromBank(undefined), "other");
  // A statement import's "needs review" note flags the line until someone reviews it.
  const flagged = { amountCents: -500, category: "Bank fees", categorizedBy: "imported", reconciliationNote: "Needs review: no Wave match for this Vancity line" };
  assert.ok(needsStatementReview(flagged) && !needsStatementReview({ reconciliationNote: "Matched to Vancity (statement line 4)" }));
  assert.ok(attentionReasons(flagged).includes("flagged"));
  assert.ok(!attentionReasons({ ...flagged, reviewedAtISO: AT_REVIEWED }).includes("flagged"), "reviewing it clears the flag");
  assert.ok(categorisationMethods(flagged).includes("flagged"), "the transactions filter finds it");
}

// ---- portable handlers on the demo seed, plus imported rows
const { tables, society } = await import("../src/lib/staticConvexFixtures");
const { MemoryDb } = await import("../shared/portable/memoryDb");
const { makeCapabilities } = await import("../shared/portable/capabilities");
const bills = await import("../shared/functions/bills");
const bankAccounts = await import("../shared/functions/bankAccounts");
const links = await import("../shared/functions/recordLinks");

type Row = PortableDoc;
const seed: Record<string, Row[]> = {};
for (const [key, rows] of Object.entries(tables as Record<string, Row[]>)) seed[key] = JSON.parse(JSON.stringify(rows));
const S = String(seed.users[0].societyId);
seed.users = [
  ...seed.users.filter((user) => user._id).map((user) => ({ ...user, status: "Active", authIssuer: "https://issuer.test", authSubject: `sub-${user._id}` })),
  { _id: "imported_viewer", societyId: S, role: "Viewer", status: "Active", displayName: "Read Only", authIssuer: "https://issuer.test", authSubject: "sub-imported_viewer" },
];
seed.societies = [JSON.parse(JSON.stringify(society))];

const AT = "2026-01-15T00:00:00.000Z";
const BANK = "static_financial_cash";
const CONNECTION = "static_financial_connection";
const WAVE_JSON = JSON.stringify({ id: "QmlsbDox", vendor: { name: "Harbour Print Shop" }, total: { value: "180.00" }, status: "PAID" });
seed.accountingCounterparties = [
  ...(seed.accountingCounterparties ?? []),
  { _id: "wave_vendor", societyId: S, kind: "vendor", name: "Harbour Print Shop", provider: "wave", externalId: "VmVuZG9yOjE=", createdAtISO: AT, updatedAtISO: AT },
];
const importedBill = (id: string, externalId: string, amountCents: number, billDate: string) => ({
  _id: id, societyId: S, billNumber: externalId, vendorId: "wave_vendor", vendorName: "Harbour Print Shop", billDate, terms: "net_30", dueDate: billDate, currency: "CAD",
  lines: [{ key: "wave", amountCents, memo: "Imported from Wave" }], status: "approved", totalCents: amountCents, paidCents: 0, payments: [], approvals: [], timeline: [],
  source: "wave_import", provider: "wave", externalId, createdAtISO: AT, updatedAtISO: AT,
});
seed.bills = [...seed.bills, importedBill("wave_bill", "W-100", 18000, "2025-02-01"), importedBill("wave_bill_2", "W-101", 9000, "2025-02-10")];
const bankLine = (id: string, amountCents: number, extra: Record<string, unknown> = {}) => ({
  _id: id, societyId: S, connectionId: CONNECTION, accountId: BANK, externalId: `vancity-${id}`, date: "2025-02-20", description: "INTERAC E-TRF HARBOUR PRINT", amountCents,
  counterparty: "Harbour Print Shop", method: "Interac e-Transfer", memo: "Vancity ••8874 ref 1", category: "Printing", categorizedBy: "imported",
  reconciledAtISO: AT, reconciledByName: "Vancity statement import", reconciliationNote: "Matched to Vancity (statement line 4)", ...extra,
});
seed.financialTransactions = [
  ...seed.financialTransactions,
  bankLine("vancity_part", -8000, { receiptDocumentId: "wave_receipt" }),
  bankLine("vancity_rest", -10000, { date: "2025-03-02" }),
  bankLine("vancity_too_big", -50000),
  bankLine("vancity_deposit", 8000),
  bankLine("vancity_payroll", -9000, { matchedKind: "payroll", matchedId: "wave_run" }),
];
// Vancity sub-accounts under the existing "Operating chequing" account.
seed.financialAccounts = [
  ...seed.financialAccounts,
  { _id: "vancity_savings", societyId: S, connectionId: CONNECTION, externalId: "vancity-savings", name: "Vancity savings", accountType: "Bank", currency: "CAD", parentAccountId: BANK },
  { _id: "vancity_chequing_2", societyId: S, connectionId: CONNECTION, externalId: "vancity-2", name: "A Vancity sub-account", accountType: "Bank", currency: "CAD", parentAccountId: BANK },
];
seed.documents = [
  ...(seed.documents ?? []),
  { _id: "wave_receipt", societyId: S, title: "Harbour Print receipt", category: "Receipt", tags: [], createdAtISO: AT },
  { _id: "wave_stub", societyId: S, title: "Pay stub February 2025", category: "Payroll", tags: ["payroll"], createdAtISO: AT },
];
seed.payRuns = [...(seed.payRuns ?? []), { _id: "wave_run", societyId: S, periodStart: "2025-02-01", periodEnd: "2025-02-15", payDate: "2025-02-20", grossCents: 10000, cppEmployeeCents: 0, eiEmployeeCents: 0, incomeTaxCents: 0, cppEmployerCents: 0, eiEmployerCents: 0, netCents: 9000, source: "import", providerName: "Wave" }];
seed.employees = [...(seed.employees ?? []), { _id: "wave_employee", societyId: S, firstName: "Sam", lastName: "Payee", startDate: "2025-01-01", employmentType: "FullTime", cppExempt: false, eiExempt: false }];
seed.payStatements = [...(seed.payStatements ?? []), {
  _id: "wave_statement", societyId: S, payRunId: "wave_run", employeeId: "wave_employee", provider: "Wave", providerStatementKey: "wave:run:1", originalDocumentId: "wave_stub",
  periodStart: "2025-02-01", periodEnd: "2025-02-15", payDate: "2025-02-20", statement: { employee: { name: "Sam Payee" }, totals: { netCents: 9000 } }, createdAtISO: AT, updatedAtISO: AT,
}];
seed.sourceEvidence = [
  ...(seed.sourceEvidence ?? []),
  { _id: "wave_bill_source", societyId: S, externalSystem: "wave", externalId: "QmlsbDox", sourceTitle: "Wave bill W-100", evidenceKind: "import_support", targetTable: "bills", targetId: "wave_bill", sensitivity: "standard", accessLevel: "internal", summary: "Wave bill", excerpt: WAVE_JSON, status: "Linked", sourceDocumentId: "wave_receipt", createdAtISO: AT },
  { _id: "wave_employee_source", societyId: S, externalSystem: "wave", externalId: "RW1wOjE=", sourceTitle: "Wave employee", evidenceKind: "import_support", targetTable: "employees", targetId: "wave_employee", sensitivity: "restricted", accessLevel: "restricted", summary: "Wave employee", excerpt: JSON.stringify({ sin: "046454286" }), status: "Linked", createdAtISO: AT },
  { _id: "wave_run_source", societyId: S, externalSystem: "wave", externalId: "UnVuOjE=", sourceTitle: "Wave pay run", evidenceKind: "import_support", targetTable: "payRuns", targetId: "wave_run", sensitivity: "restricted", accessLevel: "restricted", summary: "Wave pay run", excerpt: JSON.stringify({ sin: "046454286" }), status: "Linked", sourceDocumentId: "wave_stub", createdAtISO: AT },
];

const db = new MemoryDb({ seed });
const userById = (id: string) => seed.users.find((user) => user._id === id)!;
const contextFor = (user: Row): PortableMutationCtx => ({
  db,
  principal: { kind: "user", runtime: "test", assurance: "trusted-workspace", subject: `sub-${user._id}`, issuer: "https://issuer.test", userId: user._id, societyId: S },
  capabilities: makeCapabilities({}),
  runQuery: async () => { throw new Error("nested"); },
  runMutation: async () => { throw new Error("nested"); },
});
const owner = contextFor(seed.users.find((user) => user.role === "Owner")!);
const director = contextFor(userById("static_user_treasurer"));
const viewer = contextFor(userById("imported_viewer"));
const get = async (id: string) => (await db.get(id))!;
const journalCount = async () => (await db.query("journalEntries").collect()).length + (await db.query("journalLines").collect()).length;
const billView = async (id: string) => (await bills.workspacePortable(owner, { societyId: S })).bills.find((row) => row._id === id)!;
const today = (await bills.workspacePortable(owner, { societyId: S })).today;

// ---- the workspace marks it imported and offers its older bank lines
{
  const ws = await bills.workspacePortable(owner, { societyId: S });
  const view = ws.bills.find((row) => row._id === "wave_bill")!;
  assert.equal(view.unpostedImport, true);
  assert.equal(ws.bills.find((row) => row._id === "static_bill_hydro_march")!.unpostedImport, false);
  assert.ok(ws.transactions.some((txn) => txn._id === "vancity_part" && txn.method === "Interac e-Transfer"), "bank lines from before the usual window are offered for the imported bill");
  const vendor = ws.vendors.find((row) => row._id === "wave_vendor")!;
  assert.deepEqual([vendor.provider, vendor.externalId], ["wave", "VmVuZG9yOjE="], "the vendor keeps its provider identity");
  assert.equal(ws.vendors.find((row) => row._id !== "wave_vendor" && row.provider), undefined, "vendors added here show no provider");
}

// ---- every posting path refuses, and nothing is posted
const before = await journalCount();
await assert.rejects(() => bills.recordPaymentPortable(owner, { id: "wave_bill", date: "2025-02-20", amountCents: 8000, method: "e_transfer", cashAccountId: BANK }), /imported from Wave .*never posted/);
await assert.rejects(() => bills.recordPaymentPortable(owner, { id: "wave_bill", date: "2025-02-20", amountCents: 8000, method: "e_transfer", financialTransactionId: "vancity_part" }), /Link bank payment/);
{
  const result = await bills.markPaidPortable(owner, { societyId: S, ids: ["wave_bill"], date: today, method: "eft", cashAccountId: BANK });
  assert.equal(result.paid, 0);
  assert.match(result.skipped[0]?.error ?? "", /imported from Wave/, "bulk mark paid skips it and says why");
}
for (const kind of ["credit", "write_off"] as const) {
  await assert.rejects(() => bills.recordAdjustmentPortable(owner, { id: "wave_bill", kind, date: today, amountCents: 1000, reason: "Vendor credit", idempotencyKey: `imported-${kind}`, adjustmentAccountId: "static_financial_facilities_expense" }), /imported from Wave/);
}
assert.equal(await journalCount(), before, "no journal entry or line was written");
assert.equal((await get("wave_bill")).payments.length, 0);
assert.equal((await get("vancity_part")).matchedKind, undefined, "the bank line is untouched");

// ---- Link bank payment: refusals
await assert.rejects(() => bills.linkBankPaymentPortable(owner, { id: "static_bill_hydro_march", financialTransactionId: "vancity_part" }), /Only imported bills/, "a posted bill records payments the normal way");
await assert.rejects(() => bills.linkBankPaymentPortable(owner, { id: "wave_bill", financialTransactionId: "vancity_deposit" }), /money-out/);
await assert.rejects(() => bills.linkBankPaymentPortable(owner, { id: "wave_bill", financialTransactionId: "vancity_too_big" }), /more than the \$180\.00 balance/);
await assert.rejects(() => bills.linkBankPaymentPortable(owner, { id: "wave_bill", financialTransactionId: "vancity_payroll" }), /already matched to a payroll record/);
await assert.rejects(() => bills.linkBankPaymentPortable(viewer, { id: "wave_bill", financialTransactionId: "vancity_part" }), /Permission financials:write/, "linking is a finance edit");

// ---- Link bank payment: the import's shape, no postings, no re-categorising
const txnBefore = await get("vancity_part");
const first = await bills.linkBankPaymentPortable(owner, { id: "wave_bill", financialTransactionId: "vancity_part" });
assert.equal(first.created, true);
assert.equal(first.remainingCents, 10000);
{
  const bill = await get("wave_bill");
  assert.equal(bill.payments.length, 1);
  const [payment] = bill.payments;
  assert.deepEqual([payment.date, payment.amountCents, payment.method, payment.financialTransactionId], ["2025-02-20", 8000, "e_transfer", "vancity_part"], "dated the bank line's date for its amount, method from the bank line");
  assert.equal(payment.journalEntryId, undefined);
  assert.equal(payment.cashBasisJournalEntryId, undefined);
  assert.equal(bill.paidCents, 8000);
  const txn = await get("vancity_part");
  assert.deepEqual([txn.matchedKind, txn.matchedId], ["bill", "wave_bill"]);
  for (const field of ["category", "categorizedBy", "accountingAccountId", "reconciledAtISO", "reconciledByName", "reconciliationNote", "memo", "receiptDocumentId"]) {
    assert.deepEqual(txn[field], txnBefore[field], `linking leaves the bank line's ${field} alone`);
  }
  const view = await billView("wave_bill");
  assert.ok(["partially_paid", "overdue"].includes(view.status));
  assert.deepEqual([view.payments[0].transaction?._id, view.payments[0].transaction?.method, view.payments[0].transaction?.date], ["vancity_part", "Interac e-Transfer", "2025-02-20"], "the bill shows the linked bank line");
}
assert.equal(await journalCount(), before, "linking posts nothing");

// idempotent: the same line again changes nothing
{
  const again = await bills.linkBankPaymentPortable(owner, { id: "wave_bill", financialTransactionId: "vancity_part" });
  assert.deepEqual([again.created, again.key], [false, first.key]);
  assert.equal((await get("wave_bill")).payments.length, 1);
  assert.equal((await get("wave_bill")).timeline.length, 1, "no second activity entry");
}
await assert.rejects(() => bills.linkBankPaymentPortable(owner, { id: "wave_bill_2", financialTransactionId: "vancity_part" }), /already linked to another bill/);

// remove the link: nothing reversed in the books, the line's match goes back
await bills.removePaymentPortable(owner, { id: "wave_bill", paymentKey: first.key, date: today, reason: "Wrong bank line" });
{
  const bill = await get("wave_bill");
  assert.equal(bill.payments[0].reversedDate, today);
  assert.equal(bill.paidCents, 0);
  const txn = await get("vancity_part");
  assert.deepEqual([txn.matchedKind, txn.matchedId, txn.category, txn.reconciledAtISO, txn.reconciliationNote], [undefined, undefined, txnBefore.category, txnBefore.reconciledAtISO, txnBefore.reconciliationNote], "only the bill match is cleared");
}
assert.equal(await journalCount(), before, "removing a linked payment posts nothing either");

// relink, then pay the rest: paid in full, still nothing posted
assert.equal((await bills.linkBankPaymentPortable(owner, { id: "wave_bill", financialTransactionId: "vancity_part" })).created, true);
assert.equal((await bills.linkBankPaymentPortable(owner, { id: "wave_bill", financialTransactionId: "vancity_rest" })).remainingCents, 0);
assert.equal((await billView("wave_bill")).status, "paid");
await assert.rejects(() => bills.linkBankPaymentPortable(owner, { id: "wave_bill", financialTransactionId: "vancity_too_big" }), /already paid/);
assert.equal(await journalCount(), before);

// ---- the Accounts page lists sub-accounts right under their parent
{
  const { rows } = await bankAccounts.overviewPortable(owner, { societyId: S });
  const index = rows.findIndex((row) => row._id === BANK);
  assert.deepEqual(rows.slice(index + 1, index + 3).map((row) => [row._id, row.parentName]), [["vancity_chequing_2", "Operating chequing"], ["vancity_savings", "Operating chequing"]], "sub-accounts follow their parent, in name order");
  assert.equal(rows[index].parentAccountId, undefined);
}

// ---- a bank line names its bill; a payroll match names the pay run
assert.deepEqual((await links.transactionLinksPortable(owner, { id: "vancity_part" })).matched, { kind: "bill", id: "wave_bill", label: "Harbour Print Shop · W-100", date: "2025-02-01", imported: true });
assert.deepEqual((await links.transactionLinksPortable(owner, { id: "vancity_payroll" })).matched?.kind, "payRun");
assert.equal((await links.transactionLinksPortable(owner, { id: "vancity_deposit" })).matched, null);

// ---- a receipt names its bank lines; a pay stub its pay run and employee (payroll access only)
{
  const receipt = await links.documentLinksPortable(owner, { id: "wave_receipt" });
  assert.deepEqual(receipt.transactions.map((row) => [row._id, row.payee, row.amountCents]), [["vancity_part", "Harbour Print Shop", -8000]]);
  assert.deepEqual((await links.documentLinksPortable(director, { id: "wave_receipt" })).transactions.length, 1, "a director reads the receipt's bank lines");
  const stub = await links.documentLinksPortable(owner, { id: "wave_stub" });
  assert.deepEqual([stub.payStubs[0]?.payRun?._id, stub.payStubs[0]?.employee?.name], ["wave_run", "Sam Payee"]);
  await assert.rejects(() => links.documentLinksPortable(director, { id: "wave_stub" }), /documents not found/, "a director without payroll access can't open the pay stub at all");
}

// ---- source records: gated by the target, restricted payloads withheld
{
  const [row] = await links.sourceRecordsPortable(owner, { societyId: S, targetTable: "bills", targetId: "wave_bill" });
  assert.deepEqual([row.externalSystem, row.externalId, row.excerpt, row.sourceDocument?._id], ["wave", "QmlsbDox", WAVE_JSON, "wave_receipt"]);
  assert.equal((await links.sourceRecordsPortable(director, { societyId: S, targetTable: "bills", targetId: "wave_bill" }))[0].excerpt, WAVE_JSON, "standard payloads read with the bill");
  const [run] = await links.sourceRecordsPortable(director, { societyId: S, targetTable: "payRuns", targetId: "wave_run" });
  assert.deepEqual([run.excerpt, run.excerptWithheld, run.sourceDocument, run.sourceDocumentWithheld], [undefined, true, null, true], "restricted payload and the pay stub are withheld without payroll access");
  const [ownerRun] = await links.sourceRecordsPortable(owner, { societyId: S, targetTable: "payRuns", targetId: "wave_run" });
  assert.equal(ownerRun.excerptWithheld, false);
  assert.equal(ownerRun.sourceDocument?._id, "wave_stub");
  await assert.rejects(() => links.sourceRecordsPortable(owner, { societyId: S, targetTable: "users", targetId: "static_user_owner" }), /aren't kept/);
  await assert.rejects(() => links.sourceRecordsPortable(owner, { societyId: S, targetTable: "bills", targetId: "missing_bill" }), /not found/);
  await assert.rejects(() => links.sourceRecordsPortable(director, { societyId: S, targetTable: "documents", targetId: "wave_stub" }), /documents not found/, "a payroll document's sources need payroll access");
}

console.log("Imported bills and Vancity lines: posting paths refuse never-posted Wave bills and post nothing; Link bank payment records the bank line in the import's shape without postings, is idempotent and removable; bank lines, receipts and pay stubs name their linked records; source records follow the target's read rule and withhold restricted payloads; sub-accounts list under their parent and review-flagged lines are filterable.");
