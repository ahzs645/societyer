// Bank reconciliation tied to the books, on the portable engine seeded with
// the demo workspace: the statement guard rails (earlier statements first,
// unmatching inside a completed statement, the books close date on a bank row
// added by hand).
import assert from "node:assert/strict";
import { tables } from "../src/lib/staticConvexFixtures";
import { DEMO_RECONCILIATION, feedTransactionId } from "../src/lib/staticFinanceWorkflowFixtures";
import { MemoryDb } from "../shared/portable/memoryDb";
import { makeCapabilities } from "../shared/portable/capabilities";
import type { PortableMutationCtx } from "../shared/portable/ctx";
import * as recon from "../shared/functions/reconciliation";
import { earlierStatementBlocker, statementDateOf, statementRangeLabel, transactionsInPeriod } from "../shared/reconciliationPeriods";

type Row = Record<string, unknown> & { _id: string };

function freshDb() {
  const seed: Record<string, Row[]> = {};
  for (const [key, value] of Object.entries(tables as Record<string, Row[]>)) seed[key] = JSON.parse(JSON.stringify(value));
  seed.users = seed.users.map((user) => ({ ...user, status: "Active", authIssuer: "https://issuer.test", authSubject: `sub-${user._id}` }));
  return { db: new MemoryDb({ seed }), seed };
}

const { db, seed } = freshDb();
const S = String(seed.users[0].societyId);
const ctxFor = (userId: string): PortableMutationCtx => ({
  db,
  principal: { kind: "user", runtime: "test", assurance: "trusted-workspace", subject: `sub-${userId}`, issuer: "https://issuer.test", userId, societyId: S },
  capabilities: makeCapabilities({}),
  runQuery: async () => { throw new Error("nested"); },
} as unknown as PortableMutationCtx);
const mina = ctxFor(String(seed.users[0]._id));
const cashId = "static_financial_cash";
const R = DEMO_RECONCILIATION;

/* ------------------------------------------------ pure helpers */

assert.equal(statementRangeLabel("2026-03-01", "2026-03-31"), "Mar 1 – Mar 31, 2026");
assert.equal(statementRangeLabel("2025-12-01", "2026-01-31"), "Dec 1, 2025 – Jan 31, 2026");
assert.equal(statementDateOf({ date: "2026-01-31" }), "2026-01-31");
assert.equal(statementDateOf({ date: "2026-01-31", reconciliationDate: "2026-02-01" }), "2026-02-01", "a moved row is reconciled under its statement date");
assert.deepEqual(
  transactionsInPeriod(
    [
      { _id: "a", accountId: "acct", date: "2026-01-31", amountCents: 1 },
      { _id: "b", accountId: "acct", date: "2026-01-31", amountCents: 2, reconciliationDate: "2026-02-01" },
      { _id: "c", accountId: "acct", date: "2026-02-03", amountCents: 3, reconciliationDate: "2026-01-31" },
    ],
    { accountId: "acct", startDate: "2026-01-01", endDate: "2026-01-31" },
  ).map((row) => row._id),
  ["a", "c"],
  "a row moved to the next statement leaves January; one moved back joins it",
);
const blocks = earlierStatementBlocker(
  [
    { period: { _id: "jan", startDate: "2026-01-01", endDate: "2026-01-31" }, status: "completed" },
    { period: { _id: "feb", startDate: "2026-02-01", endDate: "2026-02-28" }, status: "in_progress" },
    { period: { _id: "mar", startDate: "2026-03-01", endDate: "2026-03-31" }, status: "in_progress" },
  ],
  2,
);
assert.equal(blocks?.periodId, "feb");
assert.match(blocks!.message, /^Finish the Feb 1 – Feb 28, 2026 statement first/);
assert.equal(earlierStatementBlocker([{ period: { _id: "jan", startDate: "2026-01-01", endDate: "2026-01-31" }, status: "auto_reconciled" }], 1), null);

/* ------------------------------------------------ guard rails on the demo workspace */

// February's balances no longer match, so March can't be completed (or auto-reconciled) past it.
let periods = await recon.periodsPortable(mina, { societyId: S });
const march = periods.periods.find((row: Row) => row._id === R.marPeriodId);
assert.equal(march.blockedBy?.periodId, R.febPeriodId);
await assert.rejects(() => recon.completePeriodPortable(mina, { id: R.marPeriodId }), /^Error: Fix the Feb 1 – Feb 28, 2026 statement first/);
await assert.rejects(() => recon.autoReconcilePeriodPortable(mina, { id: R.marPeriodId }), /Fix the Feb 1 – Feb 28, 2026 statement first/);
assert.equal((await db.get(R.marPeriodId))?.status, "in_progress", "a refused completion changes nothing");

// Clearing February's line again lets March through to its own difference check.
await recon.markManualPortable(mina, { txnId: feedTransactionId(R.febUnmatchedKey), note: "On the statement" });
periods = await recon.periodsPortable(mina, { societyId: S });
assert.equal(periods.periods.find((row: Row) => row._id === R.marPeriodId).blockedBy, undefined);
await assert.rejects(() => recon.completePeriodPortable(mina, { id: R.marPeriodId }), /difference must be \$0\.00/);

// Unmatching a line inside a completed statement needs the person's go-ahead, and records who did it.
const januaryLine = (await db.query("financialTransactions").withIndex("by_account", (q) => q.eq("accountId", cashId)).collect())
  .find((row) => String(row.date).startsWith("2026-01") && row.reconciledAtISO && !["bill", "invoice"].includes(String(row.matchedKind ?? "")));
assert.ok(januaryLine, "a cleared January line");
await assert.rejects(() => recon.unmatchPortable(mina, { txnId: String(januaryLine._id) }), /completed Jan 1 – Jan 31, 2026 statement/);
assert.ok((await db.get(String(januaryLine._id)))?.reconciledAtISO, "refused: the line stays matched");
await recon.unmatchPortable(mina, { txnId: String(januaryLine._id), acknowledgeCompletedStatement: true });
const january = await db.get(R.janPeriodId);
assert.equal(january?.status, "out_of_balance");
assert.ok(january?.outOfBalanceByName, "the statement keeps who unmatched the line");
assert.match(String(january?.outOfBalanceNote), /^Unmatched /);
const logged = (await db.query("ledgerChanges").withIndex("by_society", (q) => q.eq("societyId", S)).collect()).filter((row) => row.recordId === januaryLine._id);
assert.equal(logged.length, 1, "and the change is in the books change log");
// A line in an open statement unmatches without any acknowledgement.
const marchLine = (await db.query("financialTransactions").withIndex("by_account", (q) => q.eq("accountId", cashId)).collect())
  .find((row) => String(row.date).startsWith("2026-03") && row.reconciledAtISO && !["bill", "invoice"].includes(String(row.matchedKind ?? "")));
assert.ok(marchLine);
await recon.unmatchPortable(mina, { txnId: String(marchLine._id) });

// A bank row added by hand follows the books close date like every other entry point.
{
  const settingsId = await db.insert("booksSettings", { societyId: S, closeDate: "2026-02-28", createdAtISO: new Date().toISOString(), updatedAtISO: "9999-01-01T00:00:00.000Z" });
  const before = (await db.query("financialTransactions").collect()).length;
  await assert.rejects(
    () => recon.addManualTransactionPortable(mina, { societyId: S, accountId: cashId, date: "2026-02-15", description: "Late bank fee", amountCents: -500 }),
    /books are closed through 2026-02-28, so entries dated 2026-02-15 can't be added/,
  );
  assert.equal((await db.query("financialTransactions").collect()).length, before, "nothing is added inside the close date");
  const added = await recon.addManualTransactionPortable(mina, { societyId: S, accountId: cashId, date: "2026-03-02", description: "Bank fee", amountCents: -500 });
  assert.ok(added, "a date after the close date is still accepted");
  await db.delete(settingsId);
}

console.log("reconciliation ledger: guard rails ok");
