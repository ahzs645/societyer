/**
 * Finance seats and the documents behind the books.
 *
 * Bookkeepers and Accountants hold no `documents:read`, so the library stays
 * closed to them. They may open a finance source document (receipt, bill,
 * financial or bank statement) when, and only when, a finance record in the
 * same workspace cites it. Payroll documents, meeting materials, in-camera
 * material, governance and restricted documents, uncited documents and other
 * workspaces' documents stay refused, and nobody else gains anything.
 *
 * Journal entry attachments, journal line documents and the receipts on a
 * claim's expense items are kept in arrays the grant can't search by index;
 * they count through the citation link table (financeDocumentCitations),
 * written with each entry, line and claim and filled for existing rows by a
 * bounded backfill job. Adding one goes through requireCitableDocument, a
 * citation from another workspace counts for nothing, and removing it
 * removes the access. A file uploaded from the journal entry form (tagged
 * "journal-entry") is finance source material.
 *
 * Money-out citations: a bill made from a receipt inbox document ("Make a
 * bill") cites it through the bill and through the inbox item linked to the
 * bill (`matchedBillId`). Manual payment runs (e-Transfers and cheques) carry
 * no documents. The file hash kept on a bill for the duplicate warning only
 * reaches someone who may open the file, and is compared only within the
 * workspace, so it never tells anyone about another workspace's documents.
 */
import assert from "node:assert/strict";
import { makeCapabilities } from "../shared/portable/capabilities";
import { PortableRuntime } from "../shared/portable/define";
import { MemoryDb } from "../shared/portable/memoryDb";
import { PORTABLE_FUNCTIONS } from "../shared/functions/registry";
import { hasPermission } from "../shared/functions/permissions";
import { financeSourceDocumentEligible } from "../shared/functions/documents";

// The finance seats still never hold library-wide document access.
for (const role of ["Bookkeeper", "Accountant"]) {
  assert.equal(hasPermission(role, "documents:read"), false, `${role} must not hold documents:read`);
  assert.equal(hasPermission(role, "members:read"), false);
  assert.equal(hasPermission(role, "financials:read"), true);
}

const societyId = "societies_fin_docs";
const otherSocietyId = "societies_other";
const now = "2026-06-01T00:00:00.000Z";
const user = (key: string, role: string, society = societyId) => ({ _id: `users_${key}`, societyId: society, role, status: "Active", displayName: key });
const users = [
  user("bookkeeper", "Bookkeeper"),
  user("accountant", "Accountant"),
  user("treasurer", "Treasurer"),
  user("viewer", "Viewer"),
  user("member", "Member"),
  user("owner", "Owner"),
  user("otherbookkeeper", "Bookkeeper", otherSocietyId),
];
const doc = (key: string, fields: Record<string, unknown> = {}) => ({
  _id: `documents_${key}`, societyId, title: key, category: "Receipt", tags: [], flaggedForDeletion: false, createdAtISO: now,
  storageId: `storage_${key}`, ...fields,
});
const documents = [
  doc("txnReceipt"),
  doc("billPdf", { category: "Bill", tags: ["bill"] }),
  doc("claimReceipt"),
  doc("inboxReceipt"),
  doc("statement", { category: "FinancialStatement", tags: ["finance", "bank statement"], librarySection: "finance" }),
  doc("adjustmentSupport", { category: "Other", librarySection: "finance" }),
  doc("reimbursementReceipt"),
  doc("inboxBill", { category: "Bill", tags: ["bill"] }),
  doc("linkedInboxBill", { category: "Bill", tags: ["bill"] }),
  // A statement reconciled after hundreds of others: found by its index, not a capped scan.
  doc("lateStatement", { category: "FinancialStatement", tags: ["bank statement"] }),
  // A bill paid from a bank line ("Match to…"): its file is cited by the bill.
  doc("matchedBillPdf", { category: "Bill", tags: ["bill"] }),
  // Attached only to a journal entry seeded without its citation row: refused
  // until the citation backfill has run (and the entry is re-cited below).
  doc("journalOnly", { category: "Receipt" }),
  // Cited by records seeded before the citation link table: opened after the backfill.
  doc("oldEntryAttachment", { category: "Receipt" }),
  doc("oldLineDocument", { category: "Bill", tags: ["bill"] }),
  doc("oldClaimItemReceipt", { category: "Receipt" }),
  // Cited only by another workspace's journal entry: never opened here.
  doc("foreignJournalCited", { category: "Receipt" }),
  // Cited through the new paths below.
  doc("jeUpload", { category: "Other", tags: ["journal-entry"] }),
  doc("jeLineDoc", { category: "Receipt" }),
  doc("claimItemReceipt", { category: "Receipt" }),
  // The general library: not finance source material, whatever cites it.
  doc("libraryOther", { category: "Other" }),
  // Refused, though a finance record cites each of them:
  doc("payStub", { category: "Payroll" }),
  doc("payTagged", { category: "Receipt", tags: ["pay statement"] }),
  doc("meetingMaterial", { category: "FinancialStatement" }),
  doc("meetingFiled", { category: "FinancialStatement", meetingId: "meetings_board" }),
  doc("committeeFiled", { category: "Receipt", committeeId: "committees_finance" }),
  doc("inCameraSource", { category: "FinancialStatement" }),
  doc("minutesDoc", { category: "Minutes" }),
  doc("policyDoc", { category: "Policy" }),
  doc("governanceSection", { category: "FinancialStatement", librarySection: "governance" }),
  doc("confidential", { category: "Receipt", tags: ["confidential"] }),
  doc("agreement", { category: "Agreement" }),
  doc("archived", { category: "Receipt", archivedAtISO: now }),
  // Refused because nothing cites it: the general library.
  doc("uncitedReceipt"),
  doc("otherWorkspace", { societyId: otherSocietyId }),
  // Another workspace's bill file with the same bytes as this workspace's inbox bill.
  doc("otherWorkspaceBill", { societyId: otherSocietyId, category: "Bill", tags: ["bill"] }),
];
/** The same file in two workspaces: the hash must not connect them. */
const SAME_BYTES = "sha_same_bytes";
const versionSha: Record<string, string> = { documents_inboxBill: SAME_BYTES, documents_otherWorkspaceBill: SAME_BYTES, documents_agreement: "sha_agreement" };
const txn = (key: string, receiptDocumentId: string, society = societyId) => ({
  _id: `financialTransactions_${key}`, societyId: society, accountId: "financialAccounts_cash", date: "2026-05-01",
  description: key, amountCents: -1000, receiptDocumentId,
});
const db = new MemoryDb({
  seed: {
    societies: [{ _id: societyId, name: "Finance docs", fiscalYearEnd: "12-31" }, { _id: otherSocietyId, name: "Other" }],
    users,
    documents,
    documentVersions: documents.map((row) => ({ _id: `documentVersions_${row._id}`, societyId: row.societyId, documentId: row._id, version: 1, storageProvider: "demo", storageKey: `key_${row._id}`, fileName: `${row.title}.pdf`, uploadedAtISO: now, isCurrent: true, ...(versionSha[row._id] ? { sha256: versionSha[row._id] } : {}) })),
    storageOwnership: documents.map((row) => ({ _id: `storageOwnership_${row._id}`, societyId: row.societyId, storageId: row.storageId })),
    financialTransactions: [
      txn("t1", "documents_txnReceipt"),
      ...["payStub", "payTagged", "meetingMaterial", "meetingFiled", "committeeFiled", "inCameraSource", "minutesDoc", "policyDoc", "governanceSection", "confidential", "archived"]
        .map((key) => txn(`cites_${key}`, `documents_${key}`)),
      // A record in another workspace citing this workspace's document grants nothing.
      txn("foreign", "documents_uncitedReceipt", otherSocietyId),
    ],
    bills: [
      { _id: "bills_1", societyId, vendorName: "Printer", billDate: "2026-05-01", dueDate: "2026-05-30", status: "draft", terms: "net_30", currency: "CAD", lines: [], totalCents: 1000, paidCents: 0, payments: [], approvals: [], timeline: [], createdAtISO: now, updatedAtISO: now, documentId: "documents_billPdf" },
      { _id: "bills_2", societyId, vendorName: "Landlord", billDate: "2026-05-01", dueDate: "2026-05-30", status: "draft", terms: "net_30", currency: "CAD", lines: [], totalCents: 1000, paidCents: 0, payments: [], approvals: [], timeline: [], createdAtISO: now, updatedAtISO: now, documentId: "documents_agreement", documentSha256: "sha_agreement" },
      // Made from an inbox document earlier ("Make a bill"); the inbox item below points back at it.
      { _id: "bills_made", societyId, vendorName: "Hall rental", billDate: "2026-05-02", dueDate: "2026-06-01", status: "draft", terms: "net_30", currency: "CAD", lines: [], totalCents: 0, paidCents: 0, payments: [], approvals: [], timeline: [], createdAtISO: now, updatedAtISO: now, documentId: "documents_linkedInboxBill" },
      // Paid from a bank line through "Match to…": the bill keeps citing its file.
      { _id: "bills_matched", societyId, vendorName: "Hydro", billDate: "2026-05-01", dueDate: "2026-05-30", status: "paid", terms: "net_30", currency: "CAD", lines: [], totalCents: 1000, paidCents: 1000, payments: [{ key: "p1", date: "2026-05-02", amountCents: 1000, transactionId: "financialTransactions_t1" }], approvals: [], timeline: [], createdAtISO: now, updatedAtISO: now, documentId: "documents_matchedBillPdf" },
      // Another workspace's bill with the same file bytes as this workspace's inbox bill.
      { _id: "bills_other", societyId: otherSocietyId, vendorName: "Elsewhere", billNumber: "X-1", billDate: "2026-05-01", dueDate: "2026-05-30", status: "draft", terms: "net_30", currency: "CAD", lines: [], totalCents: 0, paidCents: 0, payments: [], approvals: [], timeline: [], createdAtISO: now, updatedAtISO: now, documentId: "documents_otherWorkspaceBill", documentSha256: SAME_BYTES },
    ],
    expenseReports: [
      { _id: "expenseReports_1", societyId, claimantName: "Sam", title: "Supplies", category: "Office", amountCents: 1000, currency: "CAD", incurredAtISO: "2026-05-01", status: "Submitted", receiptDocumentId: "documents_claimReceipt", createdAtISO: now, updatedAtISO: now },
      { _id: "expenseReports_old", societyId, claimantName: "Sam", title: "Older items", category: "Office", amountCents: 500, currency: "CAD", incurredAtISO: "2026-04-01", status: "Draft", lines: [{ description: "Tape", category: "Office", incurredAtISO: "2026-04-01", amountCents: 500, receiptDocumentId: "documents_oldClaimItemReceipt" }], createdAtISO: now, updatedAtISO: now },
    ],
    receiptInboxItems: [
      { _id: "receiptInboxItems_1", societyId, documentId: "documents_inboxReceipt", status: "unmatched", createdAtISO: now, updatedAtISO: now },
      // Waiting to be made into a bill by the Bookkeeper below.
      { _id: "receiptInboxItems_bill", societyId, documentId: "documents_inboxBill", fileName: "hall.pdf", status: "unmatched", createdAtISO: now, updatedAtISO: now },
      // Already linked to the bill made from it.
      { _id: "receiptInboxItems_linked", societyId, documentId: "documents_linkedInboxBill", fileName: "hall-may.pdf", status: "matched", matchedBillId: "bills_made", createdAtISO: now, updatedAtISO: now },
    ],
    reconciliationPeriods: [
      { _id: "reconciliationPeriods_1", societyId, accountId: "financialAccounts_cash", startDate: "2026-05-01", endDate: "2026-05-31", endingBalanceCents: 0, statementDocumentId: "documents_statement", status: "completed", createdAtISO: now, updatedAtISO: now },
      // Someone cited board minutes as a bank statement: their title must not reach a finance seat.
      { _id: "reconciliationPeriods_minutes", societyId, accountId: "financialAccounts_minutes", startDate: "2026-05-01", endDate: "2026-05-31", endingBalanceCents: 0, statementDocumentId: "documents_minutesDoc", status: "completed", createdAtISO: now, updatedAtISO: now },
      // Five hundred earlier statements, then the one citing lateStatement: a scan capped at 500 would miss it.
      ...Array.from({ length: 500 }, (_, index) => ({ _id: `reconciliationPeriods_filler_${index}`, societyId, accountId: "financialAccounts_cash", startDate: "2010-01-01", endDate: "2010-01-31", endingBalanceCents: 0, status: "completed", createdAtISO: now, updatedAtISO: now })),
      { _id: "reconciliationPeriods_late", societyId, accountId: "financialAccounts_cash", startDate: "2026-06-01", endDate: "2026-06-30", endingBalanceCents: 0, statementDocumentId: "documents_lateStatement", status: "completed", createdAtISO: now, updatedAtISO: now },
      // Another workspace's statement citing this workspace's document grants nothing.
      { _id: "reconciliationPeriods_foreign", societyId: otherSocietyId, accountId: "financialAccounts_x", startDate: "2026-05-01", endDate: "2026-05-31", endingBalanceCents: 0, statementDocumentId: "documents_uncitedReceipt", status: "completed", createdAtISO: now, updatedAtISO: now },
    ],
    financialAccounts: [
      { _id: "financialAccounts_cash", societyId, name: "Chequing", accountType: "Bank", currency: "CAD", balanceCents: 0, isRestricted: false },
      { _id: "financialAccounts_minutes", societyId, name: "Savings", accountType: "Bank", currency: "CAD", balanceCents: 0, isRestricted: false },
      { _id: "financialAccounts_expense", societyId, name: "Office supplies", accountType: "Expense", currency: "CAD", balanceCents: 0, isRestricted: false },
    ],
    journalEntries: [
      { _id: "journalEntries_1", societyId, date: "2026-05-31", memo: "Accrual", source: "manual", status: "posted", sourceDocumentIds: ["documents_journalOnly"], createdAtISO: now, updatedAtISO: now },
      { _id: "journalEntries_old", societyId, date: "2026-04-30", memo: "Older accrual", source: "manual", status: "posted", sourceDocumentIds: ["documents_oldEntryAttachment"], createdAtISO: now, updatedAtISO: now },
      { _id: "journalEntries_foreign", societyId: otherSocietyId, date: "2026-04-30", memo: "Elsewhere", source: "manual", status: "posted", sourceDocumentIds: ["documents_foreignJournalCited"], createdAtISO: now, updatedAtISO: now },
    ],
    journalLines: [
      { _id: "journalLines_old", societyId, journalEntryId: "journalEntries_old", accountId: "financialAccounts_cash", lineOrder: 0, amountCents: 1000, side: "debit", documentIds: ["documents_oldLineDocument"], createdAtISO: now, updatedAtISO: now },
      { _id: "journalLines_old_2", societyId, journalEntryId: "journalEntries_old", accountId: "financialAccounts_expense", lineOrder: 1, amountCents: 1000, side: "credit", createdAtISO: now, updatedAtISO: now },
    ],
    adjustingEntries: [{ _id: "adjustingEntries_1", societyId, date: "2026-05-31", memo: "Accrual", reason: "Year end", lines: [], status: "proposed", proposedByName: "Accountant", proposedAtISO: now, sourceDocumentIds: ["documents_adjustmentSupport"], createdAtISO: now, updatedAtISO: now }],
    reimbursementImportEntries: [{ _id: "reimbursementImportEntries_1", societyId, sourceTransactionId: "financialTransactions_t1", accountName: "Cash", claimantName: "Sam", date: "2026-05-01", description: "Paid back", amountCents: 1000, currency: "CAD", receiptDocumentId: "documents_reimbursementReceipt", state: "review", createdAtISO: now, updatedAtISO: now }],
    meetingMaterials: [{ _id: "meetingMaterials_1", societyId, meetingId: "meetings_board", documentId: "documents_meetingMaterial", label: "Treasurer's report", accessLevel: "board", createdAtISO: now }],
    minutes: [{ _id: "minutes_1", societyId, meetingId: "meetings_board", heldAt: "2026-04-01", sections: [{ title: "In camera", type: "in_camera" }], sourceDocumentIds: ["documents_inCameraSource"] }],
  },
});
const runtime = (userId: string, society = societyId) => new PortableRuntime({
  db, capabilities: makeCapabilities({ storage: { createUploadUrl: async () => ({ uploadUrl: "https://upload.test", storageKey: "new" }), getDownloadUrl: async ({ storageKey }) => ({ url: `https://files.test/${storageKey}` }), delete: async () => {} } }),
  principalProvider: () => ({ kind: "user", runtime: "test", assurance: "trusted-workspace", subject: userId, userId, societyId: society }),
}).registerAll(PORTABLE_FUNCTIONS);

const bookkeeper = runtime("users_bookkeeper");
const accountant = runtime("users_accountant");
const viewer = runtime("users_viewer");
const member = runtime("users_member");

const opens = async (rt: PortableRuntime, key: string) => {
  const row = await rt.runQuery("documents:get", { id: `documents_${key}` }) as { _id?: string; inCameraWithheld?: boolean } | null;
  return !!row && row._id === `documents_${key}` && !row.inCameraWithheld;
};
const downloads = async (rt: PortableRuntime, key: string) => {
  try {
    await rt.runQuery("files:getUrl", { storageId: `storage_${key}` });
    return true;
  } catch {
    return false;
  }
};

const versionOpens = async (rt: PortableRuntime, key: string) => {
  try {
    return !!(await rt.runQuery("documentVersions:get", { id: `documentVersions_documents_${key}` }));
  } catch {
    return false;
  }
};

const allowed = ["txnReceipt", "billPdf", "claimReceipt", "inboxReceipt", "statement", "adjustmentSupport", "reimbursementReceipt", "inboxBill", "linkedInboxBill", "lateStatement", "matchedBillPdf"];
const refused = ["payStub", "payTagged", "meetingMaterial", "meetingFiled", "committeeFiled", "inCameraSource", "minutesDoc", "policyDoc", "governanceSection", "confidential", "agreement", "archived", "uncitedReceipt", "journalOnly"];

for (const [label, rt] of [["Bookkeeper", bookkeeper], ["Accountant", accountant]] as const) {
  for (const key of allowed) {
    assert.equal(await opens(rt, key), true, `${label} opens the finance source document ${key}`);
    assert.equal(await downloads(rt, key), true, `${label} downloads the finance source document ${key}`);
    assert.equal(await versionOpens(rt, key), true, `${label} reaches the stored version of ${key}`);
  }
  for (const key of refused) {
    assert.equal(await opens(rt, key), false, `${label} must not open ${key}`);
    assert.equal(await downloads(rt, key), false, `${label} must not download ${key}`);
    assert.equal(await versionOpens(rt, key), false, `${label} must not reach the stored version of ${key}`);
  }
  // The library itself stays closed: no documents:read.
  await assert.rejects(() => rt.runQuery("documents:list", { societyId }), /documents:read|Permission/);
}

// The grant is for finance seats only: a Viewer holds financials:read but is not a finance seat, a Member neither.
for (const [label, rt] of [["Viewer", viewer], ["Member", member]] as const) {
  for (const key of ["txnReceipt", "billPdf", "statement"]) assert.equal(await opens(rt, key), false, `${label} must not gain ${key}`);
}

// The grant only views: a document a finance seat may open through a record still can't be archived or removed by them.
await assert.rejects(() => bookkeeper.runMutation("documents:remove", { id: "documents_txnReceipt" }));

const { bills } = await bookkeeper.runQuery("bills:workspace", { societyId }) as { bills: Array<{ _id: string; document?: { _id: string } | null }> };
assert.equal(bills.find((bill) => bill._id === "bills_1")?.document?._id, "documents_billPdf", "a Bookkeeper sees the bill's PDF on the bill");
assert.equal(bills.find((bill) => bill._id === "bills_2")?.document ?? null, null, "an agreement attached to a bill stays unnamed for a Bookkeeper");

// --- Money-out citations: a bill made from an inbox document, and the file hash kept on bills ---------
type BillRowView = { _id: string; document?: { _id: string } | null; documentSha256?: string };
{
  // "Make a bill" by the Bookkeeper: the inbox document becomes the bill's file and the item links to the bill.
  const made = await bookkeeper.runMutation("bills:upsert", { societyId, billDate: "2026-05-03", lines: [], documentId: "documents_inboxBill", receiptInboxItemId: "receiptInboxItems_bill" }) as { id: string; duplicateOf: unknown };
  assert.equal(made.duplicateOf, null, "the same bytes in another workspace are not a duplicate here, and say nothing about that workspace");
  const inboxRow = await db.get("receiptInboxItems_bill", "receiptInboxItems") as { status?: string; matchedBillId?: string } | null;
  assert.equal(inboxRow?.status, "matched");
  assert.equal(inboxRow?.matchedBillId, made.id, "the inbox item is linked to the bill made from it");
  for (const [label, rt] of [["Bookkeeper", bookkeeper], ["Accountant", accountant]] as const) {
    for (const key of ["inboxBill", "linkedInboxBill"]) {
      assert.equal(await opens(rt, key), true, `${label} opens ${key}, cited by a bill and its inbox item`);
      assert.equal(await downloads(rt, key), true, `${label} downloads ${key}`);
    }
    // Reading what a cited bill says is viewing it; an uncited or refused document stays closed.
    assert.equal(await rt.runQuery("receiptCapture:forDocument", { societyId, documentId: "documents_inboxBill" }), null, `${label} may read a cited bill's reading (none yet)`);
    await assert.rejects(() => rt.runQuery("receiptCapture:forDocument", { societyId, documentId: "documents_uncitedReceipt" }), /not found/);
    await assert.rejects(() => rt.runQuery("receiptCapture:forDocument", { societyId, documentId: "documents_payTagged" }), /not found/);
  }
  const views = (await bookkeeper.runQuery("bills:workspace", { societyId }) as { bills: BillRowView[] }).bills;
  const madeView = views.find((bill) => bill._id === made.id);
  assert.equal(madeView?.document?._id, "documents_inboxBill");
  assert.equal(madeView?.documentSha256, SAME_BYTES, "the hash reaches someone who may open the file");
  assert.equal(views.find((bill) => bill._id === "bills_2")?.documentSha256, undefined, "the hash of a file the reader may not open never reaches them");
  assert.ok(!views.some((bill) => bill._id === "bills_other"), "another workspace's bills never appear");
  // A bill can't take another workspace's document (and so never stores its hash), even for someone
  // who may open it there: this test's local principal is trusted in every local workspace, and the
  // other workspace's record cites that file, so only the same-workspace check refuses it.
  await assert.rejects(() => bookkeeper.runMutation("bills:upsert", { societyId, billDate: "2026-05-03", lines: [], documentId: "documents_otherWorkspaceBill" }), /not found/);
  await assert.rejects(() => bookkeeper.runMutation("bills:attachDocument", { id: made.id, documentId: "documents_otherWorkspaceBill" }), /not found/);
  // Attaching a document nothing cites is still refused to a finance seat (no library access).
  await assert.rejects(() => bookkeeper.runMutation("bills:upsert", { societyId, billDate: "2026-05-03", lines: [], documentId: "documents_uncitedReceipt" }), /not found/);
  // Every refused category stays refused after the new citations.
  for (const [label, rt] of [["Bookkeeper", bookkeeper], ["Accountant", accountant]] as const) {
    for (const key of [...refused, "otherWorkspace"]) {
      assert.equal(await opens(rt, key), false, `${label} still must not open ${key}`);
      assert.equal(await downloads(rt, key), false, `${label} still must not download ${key}`);
      assert.equal(await versionOpens(rt, key), false, `${label} still must not reach the stored version of ${key}`);
    }
  }
  // The Viewer and the Member gain nothing from the new citations either.
  for (const [label, rt] of [["Viewer", viewer], ["Member", member]] as const) {
    for (const key of ["inboxBill", "linkedInboxBill"]) assert.equal(await opens(rt, key), false, `${label} must not gain ${key}`);
  }
}

// --- A finance seat can't cite its way into the library (second-wave security review) --------------
// Every write that stores a citation the grant reads must refuse a document the writer can't already
// open; otherwise a Bookkeeper attaches any uncited finance document to a record and opens it.
{
  const uncited = "documents_uncitedReceipt";
  await assert.rejects(
    () => bookkeeper.runMutation("financialHub:updateTransaction", { id: "financialTransactions_t1", patch: { receiptDocumentId: uncited } }),
    /not found/,
    "a bank line's receipt can't be set to a document the Bookkeeper can't open",
  );
  await assert.rejects(
    () => bookkeeper.runMutation("reconciliation:startPeriod", { societyId, accountId: "financialAccounts_cash", startDate: "2026-06-01", endDate: "2026-06-30", endingBalanceCents: 0, statementDocumentId: uncited }),
    /not found/,
    "a reconciliation can't cite a document the Bookkeeper can't open",
  );
  await assert.rejects(
    () => bookkeeper.runMutation("accounting:setJournalEntryAttachments", { id: "journalEntries_1", sourceDocumentIds: [uncited] }),
    /not found/,
    "a journal entry can't be given an attachment the Bookkeeper can't open",
  );
  await assert.rejects(
    () => bookkeeper.runMutation("accounting:createReconciliationRun", { societyId, financialAccountId: "financialAccounts_cash", statementDate: "2026-06-30", statementBalanceCents: 0, sourceDocumentIds: [uncited] }),
    /not found/,
    "a reconciliation run can't cite a document the Bookkeeper can't open",
  );
  assert.equal(await opens(bookkeeper, "uncitedReceipt"), false, "the uncited receipt stays closed");
  // Re-citing a document the Bookkeeper may already open still works.
  await bookkeeper.runMutation("accounting:setJournalEntryAttachments", { id: "journalEntries_1", sourceDocumentIds: ["documents_txnReceipt"] });

  // A reconciliation that cites a document the reader may not open never names it.
  const months = await bookkeeper.runQuery("reconciliation:accountMonths", { societyId, accountId: "financialAccounts_minutes", year: 2026, month: "2026-05" }) as { detail?: { statementDocument?: unknown } } & Record<string, unknown>;
  const text = JSON.stringify(months);
  assert.equal(text.includes("minutesDoc"), false, "the title of minutes cited as a statement doesn't reach a Bookkeeper");
  const ownMonths = JSON.stringify(await bookkeeper.runQuery("reconciliation:accountMonths", { societyId, accountId: "financialAccounts_cash", year: 2026, month: "2026-05" }));
  assert.ok(ownMonths.includes("documents_statement"), "a statement the Bookkeeper may open is still named");
}

// --- Journal entry attachments, journal line documents and claim item receipts ----------------------
// They live in arrays the grant can't search; the citation link table records each one.
{
  const treasurer = runtime("users_treasurer");
  const owner = runtime("users_owner");
  const seats = [["Bookkeeper", bookkeeper], ["Accountant", accountant]] as const;
  const citations = async () => (await db.query("financeDocumentCitations").collect()) as Array<{ societyId: string; documentId: string; recordTable: string; recordId: string }>;

  // Records written before the link table: refused until the backfill has run.
  for (const [label, rt] of seats) for (const key of ["oldEntryAttachment", "oldLineDocument", "oldClaimItemReceipt"]) {
    assert.equal(await opens(rt, key), false, `${label}: ${key} waits for the citation backfill`);
  }
  // The backfill: a bounded job (pages of 200 rows) that a finance writer may start; safe to run twice.
  const job = await bookkeeper.runMutation("transactionRules:startCitationBackfill", { societyId }) as { job: { status: string; kind: string; changed: number }; more: boolean };
  assert.equal(job.job.kind, "cite_documents");
  assert.equal(job.job.status, "done", "the local runtime finishes the backfill in one call");
  assert.ok(job.job.changed >= 3, "the seeded entry, line and claim were linked");
  await runtime("users_otherbookkeeper", otherSocietyId).runMutation("transactionRules:startCitationBackfill", { societyId: otherSocietyId });
  const rowsAfter = (await citations()).length;
  await bookkeeper.runMutation("transactionRules:startCitationBackfill", { societyId });
  assert.equal((await citations()).length, rowsAfter, "running the backfill again adds nothing");
  for (const [label, rt] of seats) {
    for (const key of ["oldEntryAttachment", "oldLineDocument", "oldClaimItemReceipt"]) {
      assert.equal(await opens(rt, key), true, `${label} opens ${key} once the backfill linked it`);
      assert.equal(await downloads(rt, key), true, `${label} downloads ${key}`);
    }
    // A journal entry in another workspace citing this workspace's document counts for nothing.
    assert.equal(await opens(rt, "foreignJournalCited"), false, `${label}: another workspace's citation grants nothing`);
  }
  assert.ok((await citations()).some((row) => row.documentId === "documents_foreignJournalCited" && row.societyId === otherSocietyId), "the foreign entry's row keeps its own workspace");

  // A journal entry attachment added by someone who may open it, including a file uploaded from the
  // journal entry form (tagged "journal-entry", which counts as finance source material).
  await treasurer.runMutation("accounting:setJournalEntryAttachments", { id: "journalEntries_old", sourceDocumentIds: ["documents_oldEntryAttachment", "documents_jeUpload"] });
  for (const [label, rt] of seats) assert.equal(await opens(rt, "jeUpload"), true, `${label} opens a journal-form upload attached to an entry`);
  // Removing the attachment removes the access.
  await treasurer.runMutation("accounting:setJournalEntryAttachments", { id: "journalEntries_old", sourceDocumentIds: ["documents_oldEntryAttachment"] });
  for (const [label, rt] of seats) {
    assert.equal(await opens(rt, "jeUpload"), false, `${label} loses the upload when it is no longer attached`);
    assert.equal(await downloads(rt, "jeUpload"), false, `${label} can't download it either`);
  }

  // A document on a journal line (a manual entry), then taken off the line.
  const lines = (documentIds?: string[]) => [
    { accountId: "financialAccounts_expense", amountCents: 2500, side: "debit", description: "Supplies", ...(documentIds ? { documentIds } : {}) },
    { accountId: "financialAccounts_cash", amountCents: 2500, side: "credit", description: "Paid" },
  ];
  const entryId = await treasurer.runMutation("accounting:upsertJournalEntry", { societyId, date: "2026-05-20", memo: "Supplies", source: "manual", status: "posted", lines: lines(["documents_jeLineDoc"]) }) as string;
  for (const [label, rt] of seats) assert.equal(await opens(rt, "jeLineDoc"), true, `${label} opens a document cited by a journal line`);
  await treasurer.runMutation("accounting:upsertJournalEntry", { id: entryId, societyId, date: "2026-05-20", memo: "Supplies", source: "manual", status: "posted", lines: lines() });
  for (const [label, rt] of seats) assert.equal(await opens(rt, "jeLineDoc"), false, `${label} loses a document taken off the line`);

  // A receipt on a claim's expense item; edited off, put back, then the claim deleted.
  const claim = (receiptDocumentId?: string) => ({ societyId, claimantName: "Sam", title: "Supplies", category: "Office", amountCents: 700, currency: "CAD", incurredAtISO: "2026-05-02", status: "Draft", lines: [{ description: "Pens", category: "Office", incurredAtISO: "2026-05-02", amountCents: 700, ...(receiptDocumentId ? { receiptDocumentId } : {}) }] });
  const claimId = await treasurer.runMutation("expenseReports:upsert", claim("documents_claimItemReceipt")) as string;
  for (const [label, rt] of seats) assert.equal(await opens(rt, "claimItemReceipt"), true, `${label} opens the receipt on a claim item`);
  await treasurer.runMutation("expenseReports:upsert", { id: claimId, ...claim() });
  for (const [label, rt] of seats) assert.equal(await opens(rt, "claimItemReceipt"), false, `${label} loses an item receipt taken off the claim`);
  await treasurer.runMutation("expenseReports:upsert", { id: claimId, ...claim("documents_claimItemReceipt") });
  assert.equal(await opens(bookkeeper, "claimItemReceipt"), true);
  await treasurer.runMutation("expenseReports:remove", { id: claimId });
  for (const [label, rt] of seats) assert.equal(await opens(rt, "claimItemReceipt"), false, `${label} loses an item receipt when the claim is deleted`);
  assert.equal((await citations()).some((row) => row.recordId === claimId), false, "a deleted claim leaves no citation rows");

  // A finance seat can't cite a document it may not open through these paths either.
  const uncited = "documents_uncitedReceipt";
  await assert.rejects(() => bookkeeper.runMutation("accounting:upsertJournalEntry", { societyId, date: "2026-05-21", memo: "Try", source: "manual", status: "posted", lines: lines([uncited]) }), /not found/, "a journal line can't cite a document the Bookkeeper can't open");
  await assert.rejects(() => bookkeeper.runMutation("accounting:upsertJournalEntry", { societyId, date: "2026-05-21", memo: "Try", source: "manual", status: "posted", sourceDocumentIds: [uncited], lines: lines() }), /not found/, "nor an entry");
  await assert.rejects(() => bookkeeper.runMutation("expenseReports:upsert", claim(uncited)), /this workspace/, "a claim item can't cite a document the Bookkeeper can't open");
  assert.equal(await opens(bookkeeper, "uncitedReceipt"), false);

  // Every refused category stays refused when an owner attaches it to a journal entry or a claim item.
  const refusedKeys = ["payStub", "payTagged", "meetingMaterial", "meetingFiled", "committeeFiled", "inCameraSource", "minutesDoc", "policyDoc", "governanceSection", "confidential", "agreement", "libraryOther"];
  const attached: string[] = [];
  for (const key of refusedKeys) {
    try {
      await owner.runMutation("accounting:setJournalEntryAttachments", { id: "journalEntries_old", sourceDocumentIds: ["documents_oldEntryAttachment", ...attached.map((k) => `documents_${k}`), `documents_${key}`] });
      attached.push(key);
    } catch {
      // A document even the owner may not cite (in-camera material) is simply not attached.
    }
  }
  assert.ok(attached.includes("payStub") && attached.includes("meetingMaterial") && attached.includes("libraryOther"), "the owner could attach the refused documents");
  for (const key of attached.slice(0, 3)) await owner.runMutation("expenseReports:upsert", claim(`documents_${key}`)).catch(() => undefined);
  for (const [label, rt] of seats) for (const key of refusedKeys) {
    assert.equal(await opens(rt, key), false, `${label} still must not open ${key}, though a journal entry cites it`);
    assert.equal(await downloads(rt, key), false, `${label} still must not download ${key}`);
  }
  for (const [label, rt] of [["Viewer", viewer], ["Member", member]] as const) {
    for (const key of ["oldEntryAttachment", "oldLineDocument", "oldClaimItemReceipt"]) assert.equal(await opens(rt, key), false, `${label} gains nothing from journal citations`);
  }
}

// The pure eligibility rule.
assert.equal(financeSourceDocumentEligible({ category: "Other", tags: ["journal-entry"] }), true, "a journal-form upload is finance source material");
assert.equal(financeSourceDocumentEligible({ category: "Receipt", tags: [] }), true);
assert.equal(financeSourceDocumentEligible({ category: "Other", tags: ["bank statement"] }), true);
assert.equal(financeSourceDocumentEligible({ category: "Other", tags: [] }), false);
assert.equal(financeSourceDocumentEligible({ category: "Payroll", tags: [] }), false);
assert.equal(financeSourceDocumentEligible({ category: "Receipt", tags: ["paystub"] }), false);
assert.equal(financeSourceDocumentEligible({ category: "Receipt", tags: [], agendaItemId: "agendaItems_1" }), false);
assert.equal(financeSourceDocumentEligible({ category: "Bylaws", tags: ["receipt"] }), false);

console.log("Finance seats open the documents finance records cite, and nothing else.");
