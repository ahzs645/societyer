/**
 * Finance seats and the documents behind the books.
 *
 * Bookkeepers and Accountants hold no `documents:read`, so the library stays
 * closed to them. They may open a finance source document (receipt, bill,
 * financial or bank statement) when, and only when, a finance record in the
 * same workspace cites it. Payroll documents, meeting materials, in-camera
 * material, governance and restricted documents, uncited documents and other
 * workspaces' documents stay refused, and nobody else gains anything.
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
];
const txn = (key: string, receiptDocumentId: string, society = societyId) => ({
  _id: `financialTransactions_${key}`, societyId: society, accountId: "financialAccounts_cash", date: "2026-05-01",
  description: key, amountCents: -1000, receiptDocumentId,
});
const db = new MemoryDb({
  seed: {
    societies: [{ _id: societyId, name: "Finance docs", fiscalYearEnd: "12-31" }, { _id: otherSocietyId, name: "Other" }],
    users,
    documents,
    documentVersions: documents.map((row) => ({ _id: `documentVersions_${row._id}`, societyId: row.societyId, documentId: row._id, version: 1, storageProvider: "demo", storageKey: `key_${row._id}`, fileName: `${row.title}.pdf`, uploadedAtISO: now, isCurrent: true })),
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
      { _id: "bills_2", societyId, vendorName: "Landlord", billDate: "2026-05-01", dueDate: "2026-05-30", status: "draft", terms: "net_30", currency: "CAD", lines: [], totalCents: 1000, paidCents: 0, payments: [], approvals: [], timeline: [], createdAtISO: now, updatedAtISO: now, documentId: "documents_agreement" },
    ],
    expenseReports: [{ _id: "expenseReports_1", societyId, claimantName: "Sam", title: "Supplies", category: "Office", amountCents: 1000, currency: "CAD", incurredAtISO: "2026-05-01", status: "Submitted", receiptDocumentId: "documents_claimReceipt", createdAtISO: now, updatedAtISO: now }],
    receiptInboxItems: [{ _id: "receiptInboxItems_1", societyId, documentId: "documents_inboxReceipt", status: "unmatched", createdAtISO: now, updatedAtISO: now }],
    reconciliationPeriods: [{ _id: "reconciliationPeriods_1", societyId, accountId: "financialAccounts_cash", startDate: "2026-05-01", endDate: "2026-05-31", endingBalanceCents: 0, statementDocumentId: "documents_statement", status: "completed", createdAtISO: now, updatedAtISO: now }],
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

const allowed = ["txnReceipt", "billPdf", "claimReceipt", "inboxReceipt", "statement", "adjustmentSupport", "reimbursementReceipt"];
const refused = ["payStub", "payTagged", "meetingMaterial", "meetingFiled", "committeeFiled", "inCameraSource", "minutesDoc", "policyDoc", "governanceSection", "confidential", "agreement", "archived", "uncitedReceipt"];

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

// The pure eligibility rule.
assert.equal(financeSourceDocumentEligible({ category: "Receipt", tags: [] }), true);
assert.equal(financeSourceDocumentEligible({ category: "Other", tags: ["bank statement"] }), true);
assert.equal(financeSourceDocumentEligible({ category: "Other", tags: [] }), false);
assert.equal(financeSourceDocumentEligible({ category: "Payroll", tags: [] }), false);
assert.equal(financeSourceDocumentEligible({ category: "Receipt", tags: ["paystub"] }), false);
assert.equal(financeSourceDocumentEligible({ category: "Receipt", tags: [], agendaItemId: "agendaItems_1" }), false);
assert.equal(financeSourceDocumentEligible({ category: "Bylaws", tags: ["receipt"] }), false);

console.log("Finance seats open the documents finance records cite, and nothing else.");
