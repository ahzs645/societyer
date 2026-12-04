import assert from "node:assert/strict";
import { makeCapabilities } from "../shared/portable/capabilities";
import { PortableRuntime } from "../shared/portable/define";
import { MemoryDb } from "../shared/portable/memoryDb";
import { PORTABLE_FUNCTIONS } from "../shared/functions/registry";
import { hasPermission } from "../shared/functions/permissions";
import { effectiveT3010Line, isValidT3010Line, t1044LineFor } from "../shared/craCodes";

assert.equal(hasPermission("Treasurer", "financials:close"), true);
assert.equal(hasPermission("Treasurer", "settings:manage"), false);
assert.equal(hasPermission("Bookkeeper", "financials:write"), true);
assert.equal(hasPermission("Bookkeeper", "financials:approve"), false);
assert.equal(hasPermission("Accountant", "financials:adjust"), true);
// Finance seats never hold library-wide document access. They open only the
// finance source documents a finance record cites (link-based, checked at read
// time): scripts/check-finance-document-access.ts proves what opens and what stays refused.
for (const role of ["Bookkeeper", "Accountant"]) {
  assert.equal(hasPermission(role, "members:read"), false);
  assert.equal(hasPermission(role, "documents:read"), false);
}

const societyId = "societies_close";
const users = [
  { _id: "users_treasurer", societyId, role: "Treasurer", status: "Active", displayName: "Treasurer" },
  { _id: "users_bookkeeper", societyId, role: "Bookkeeper", status: "Active", displayName: "Bookkeeper" },
  { _id: "users_accountant", societyId, role: "Accountant", status: "Active", displayName: "Accountant" },
];
const account = (key: string, code: string, name: string, accountType: string) => ({
  _id: `financialAccounts_${key}`, societyId, code, name, accountType, currency: "CAD", isActive: true,
  isRestricted: false, balanceCents: 0,
});
const cash = account("cash", "1000", "Cash", "Bank");
const income = account("sales", "4100", "Advertising sales", "Income");
const equity = account("equity", "3000", "Unrestricted net assets", "Equity");
const expense = account("wages", "5100", "Wages", "Expense");
const db = new MemoryDb({
  seed: {
    societies: [{ _id: societyId, name: "Synthetic society", fiscalYearEnd: "12-31", isCharity: false }],
    users,
    financialAccounts: [cash, income, equity, expense],
  },
});
const runtime = (userId: string) => new PortableRuntime({
  db, capabilities: makeCapabilities({}),
  principalProvider: () => ({
    kind: "user", runtime: "test", assurance: "trusted-workspace", subject: userId, userId, societyId,
  }),
}).registerAll(PORTABLE_FUNCTIONS);
const treasurer = runtime(users[0]._id);
const bookkeeper = runtime(users[1]._id);
const accountant = runtime(users[2]._id);

await bookkeeper.runMutation("accounting:upsertJournalEntry", {
  societyId, date: "2025-06-30", memo: "Advertising sale", source: "manual", status: "posted",
  lines: [{ accountId: cash._id, side: "debit", amountCents: 10_000 }, { accountId: income._id, side: "credit", amountCents: 10_000 }],
});
const entryCount = db.dump("journalEntries").length;
const proposed = await accountant.runMutation("yearEndClose:proposeAdjustment", {
  societyId, date: "2025-12-31", memo: "Wages adjustment", reason: "Correction from year-end review",
  lines: [{ accountId: expense._id, side: "debit", amountCents: 2500 }, { accountId: cash._id, side: "credit", amountCents: 2500 }],
}) as string;
assert.equal(db.dump("journalEntries").length, entryCount);
await assert.rejects(() => accountant.runMutation("yearEndClose:decideAdjustment", { id: proposed, decision: "approve" }), /financials:approve/);
await assert.rejects(() => bookkeeper.runMutation("yearEndClose:decideAdjustment", { id: proposed, decision: "approve" }), /financials:approve/);
await assert.rejects(() => accountant.runMutation("yearEndClose:setCraCodes", { accountId: cash._id, gifiCode: "1001" }), /financials:manage/);
await treasurer.runMutation("yearEndClose:decideAdjustment", { id: proposed, decision: "approve" });
await treasurer.runMutation("yearEndClose:postAdjustment", { id: proposed });
assert.equal(db.dump("journalEntries").length, entryCount + 1);

const closing = { societyId, fiscalYear: "2025", unrestrictedEquityAccountId: equity._id };
await assert.rejects(() => treasurer.runMutation("yearEndClose:postClosingEntry", { ...closing, fiscalYear: "2099" }), /fiscal year ends/);
await assert.rejects(() => bookkeeper.runMutation("yearEndClose:postClosingEntry", closing), /financials:close/);
const result = await treasurer.runMutation("yearEndClose:postClosingEntry", closing) as { closeId: string; netIncomeCents: number };
assert.equal(result.netIncomeCents, 7500);
assert.equal(db.dump("journalEntries").length, entryCount + 2);
await assert.rejects(() => treasurer.runMutation("yearEndClose:postClosingEntry", closing), /already has a closing entry/);

const pack = await accountant.runQuery("yearEndClose:handoffPack", { societyId, fiscalYear: "2025" }) as { files: Array<{ path: string; content: string }> };
assert.ok(pack.files.find((file) => /trial-balance/.test(file.path)));
// The statements travel with the pack, and the closing entry does not empty the year's operations.
const operations = pack.files.find((file) => file.path === "statement-of-operations.csv");
assert.ok(operations && pack.files.some((file) => file.path === "statement-of-financial-position.csv"), "the hand-off pack carries both statements");
assert.ok(operations.content.split(/\r?\n/).some((row) => /revenues over expenses/i.test(row) && row.includes("75.00")), "the operations statement shows the year's 75.00 surplus");const worksheets = await accountant.runQuery("yearEndClose:worksheets", { societyId, fiscalYear: "2025" }) as { t3010: unknown; gifi: { balanced: boolean } };
assert.equal(worksheets.t3010, null);
assert.equal(worksheets.gifi.balanced, true);
assert.ok(db.dump("ledgerChanges").length >= 4);
await treasurer.runMutation("yearEndClose:reverseClosingEntry", { id: result.closeId, reason: "Reopen for a late adjusting entry" });
assert.equal(db.dump("journalEntries").length, entryCount + 3);

assert.equal(t1044LineFor({ gifiCode: "8210", name: "Gain on sale", accountType: "Income" }), null);
assert.equal(effectiveT3010Line({ gifiCode: "8223", name: "Gifts", accountType: "Income" }), null);
assert.equal(isValidT3010Line("4700"), false);
assert.equal(isValidT3010Line("5045"), true);
console.log("Finance roles, approval, closing and reversal, worksheets, hand-off and journal history checks passed.");
