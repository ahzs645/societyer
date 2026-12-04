// Bank reconciliation tied to the books, on the portable engine seeded with
// the demo workspace: the statement guard rails (earlier statements first,
// unmatching inside a completed statement, the books close date on a bank row
// added by hand).
import assert from "node:assert/strict";
import { society as demoSociety, tables } from "../src/lib/staticConvexFixtures";
import { DEMO_RECONCILIATION, feedTransactionId } from "../src/lib/staticFinanceWorkflowFixtures";
import { MemoryDb } from "../shared/portable/memoryDb";
import { makeCapabilities } from "../shared/portable/capabilities";
import type { PortableMutationCtx } from "../shared/portable/ctx";
import * as recon from "../shared/functions/reconciliation";
import * as accounting from "../shared/functions/accounting";
import { fiscalYearLabelForDate, fiscalYearWindowForDate, fiscalYearWindowForLabel, inFiscalYear } from "../shared/fiscalYearWindow";
import { earlierStatementBlocker, statementDateOf, statementRangeLabel, transactionsInPeriod } from "../shared/reconciliationPeriods";

type Row = Record<string, unknown> & { _id: string };

function freshDb() {
  const seed: Record<string, Row[]> = {};
  for (const [key, value] of Object.entries(tables as Record<string, Row[]>)) seed[key] = JSON.parse(JSON.stringify(value));
  seed.users = seed.users.map((user) => ({ ...user, status: "Active", authIssuer: "https://issuer.test", authSubject: `sub-${user._id}` }));
  // The in-browser store adds the organization row itself (src/lib/staticDemoStore.ts).
  seed.societies ??= [JSON.parse(JSON.stringify(demoSociety))];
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

/* ------------------------------------------------ fiscal years are picked by date */

{
  // Pure windows: records first, then the year-end setting.
  assert.deepEqual(fiscalYearWindowForDate("2026-03-31", [], "03-31"), { label: "2025-2026", startDate: "2025-04-01", endDate: "2026-03-31" });
  assert.deepEqual(fiscalYearWindowForDate("2026-04-01", [], "03-31"), { label: "2026-2027", startDate: "2026-04-01", endDate: "2027-03-31" });
  assert.deepEqual(fiscalYearWindowForDate("2026-07-01", [], "06-30"), { label: "2026-2027", startDate: "2026-07-01", endDate: "2027-06-30" });
  assert.deepEqual(fiscalYearWindowForDate("2026-07-01", [], null), { label: "2026", startDate: "2026-01-01", endDate: "2026-12-31" }, "no setting is a calendar year");
  assert.deepEqual(fiscalYearWindowForLabel("2026", [], "03-31"), { label: "2026", startDate: "2025-04-01", endDate: "2026-03-31" }, "a bare year is the year that ends in it");
  assert.deepEqual(fiscalYearWindowForLabel("FY2025-26", [], "06-30"), { label: "FY2025-26", startDate: "2025-07-01", endDate: "2026-06-30" });
  const records = [
    { fiscalYear: "FY2026", startDate: "2025-07-01", endDate: "2025-12-31" },
    { fiscalYear: "FY2026", startDate: "2026-01-01", endDate: "2026-06-30" },
  ];
  assert.deepEqual(fiscalYearWindowForLabel("FY2026", records, "03-31"), { label: "FY2026", startDate: "2025-07-01", endDate: "2026-06-30" }, "fiscal-period records win over the setting");
  assert.equal(fiscalYearWindowForDate("2026-02-10", records, null).label, "FY2026");
  assert.equal(inFiscalYear({ date: "2026-03-15", fiscalYear: "typo" }, { label: "2025-2026", window: fiscalYearWindowForLabel("2025-2026", [], "03-31") }), true, "a mistyped label no longer drops an entry");
  assert.equal(inFiscalYear({ date: "not a date", fiscalYear: "2025-2026" }, { label: "2025-2026", window: fiscalYearWindowForLabel("2025-2026", [], "03-31") }), true, "an entry with no usable date falls back to its label");
  assert.equal(fiscalYearLabelForDate("2026-06-30", [], "06-30"), "2025-2026");
}

async function fiscalYearScenario(fiscalYearEnd: string, records: Array<{ fiscalYear: string; startDate: string; endDate: string }>, cases: { before: string; after: string; yearOfBefore: string; yearOfAfter: string }) {
  const { db: yearDb, seed: yearSeed } = freshDb();
  const society = String(yearSeed.users[0].societyId);
  const owner = { ...ctxFor(String(yearSeed.users[0]._id)), db: yearDb } as PortableMutationCtx;
  await yearDb.patch(society, { fiscalYearEnd });
  for (const row of await yearDb.query("accountingFiscalPeriods").collect()) await yearDb.delete(String(row._id));
  for (const row of records) await yearDb.insert("accountingFiscalPeriods", { societyId: society, ...row, periodLabel: row.fiscalYear, status: "open", createdAtISO: "2026-01-01T00:00:00.000Z", updatedAtISO: "2026-01-01T00:00:00.000Z" });
  const settings = await yearDb.query("booksSettings").collect();
  for (const row of settings) await yearDb.patch(String(row._id), { closeDate: undefined, booksStartDate: "2020-01-01" });
  const connection = String(yearSeed.financialAccounts[0].connectionId);
  const cash = await yearDb.insert("financialAccounts", { societyId: society, connectionId: connection, externalId: "fy-cash", code: "1999", name: "Year-end test cash", currency: "CAD", accountType: "Asset", balanceCents: 0, isRestricted: false, normalBalance: "debit" });
  const income = await yearDb.insert("financialAccounts", { societyId: society, connectionId: connection, externalId: "fy-income", code: "4999", name: "Year-end test income", currency: "CAD", accountType: "Income", balanceCents: 0, isRestricted: false, normalBalance: "credit" });
  const post = (date: string, cents: number, memo: string, fiscalYear?: string) => accounting.upsertJournalEntryPortable(owner, {
    societyId: society, date, memo, source: "manual", status: "posted", fiscalYear,
    lines: [{ accountId: String(cash), amountCents: cents, side: "debit" }, { accountId: String(income), amountCents: cents, side: "credit" }],
  });
  const beforeId = await post(cases.before, 10_000, "Last day of the year", "1999");
  const afterId = await post(cases.after, 25_000, "First day of the next year", "1999");
  assert.equal((await yearDb.get(String(beforeId)))?.fiscalYear, cases.yearOfBefore, "the label is derived from the date, not typed");
  assert.equal((await yearDb.get(String(afterId)))?.fiscalYear, cases.yearOfAfter);
  // An older entry stored with a wrong label still lands in its year by date.
  const legacy = await yearDb.insert("journalEntries", { societyId: society, date: cases.before, memo: "Legacy mislabelled entry", source: "manual", status: "posted", fiscalYear: "2099", createdAtISO: "2026-01-01T00:00:00.000Z", updatedAtISO: "2026-01-01T00:00:00.000Z" });
  await yearDb.insert("journalLines", { societyId: society, journalEntryId: legacy, accountId: String(cash), lineOrder: 0, amountCents: 700, side: "debit", createdAtISO: "2026-01-01T00:00:00.000Z", updatedAtISO: "2026-01-01T00:00:00.000Z" });
  await yearDb.insert("journalLines", { societyId: society, journalEntryId: legacy, accountId: String(income), lineOrder: 1, amountCents: 700, side: "credit", createdAtISO: "2026-01-01T00:00:00.000Z", updatedAtISO: "2026-01-01T00:00:00.000Z" });

  for (const [year, expectedCents, memoIn, memoOut] of [
    [cases.yearOfBefore, 10_700, "Last day of the year", "First day of the next year"],
    [cases.yearOfAfter, 25_000, "First day of the next year", "Last day of the year"],
  ] as const) {
    const trial = await accounting.trialBalancePortable(owner, { societyId: society, fiscalYear: year });
    assert.equal(trial.find((row: Row & { account?: Row }) => row.account?._id === cash)?.balanceCents, expectedCents, `${fiscalYearEnd}: trial balance for ${year}`);
    const trialCsv = await accounting.exportCsvPortable(owner, { societyId: society, kind: "trial_balance", fiscalYear: year });
    assert.match(trialCsv.csv, new RegExp(`1999,Year-end test cash,${expectedCents},0,${expectedCents}`), `${fiscalYearEnd}: trial balance CSV for ${year}`);
    for (const kind of ["journal_entries", "general_ledger"]) {
      const csv = (await accounting.exportCsvPortable(owner, { societyId: society, kind, fiscalYear: year })).csv;
      assert.ok(csv.includes(memoIn), `${fiscalYearEnd}: ${kind} for ${year} has ${memoIn}`);
      assert.ok(!csv.includes(memoOut), `${fiscalYearEnd}: ${kind} for ${year} leaves out ${memoOut}`);
    }
    const pack = await accounting.boardAuditorPackagePortable(owner, { societyId: society, fiscalYear: year, packageKind: "board_auditor" });
    const file = (path: string) => pack.files.find((row: { path: string }) => row.path === path)?.content ?? "";
    assert.match(file("trial-balance.csv"), new RegExp(`1999,Year-end test cash,${expectedCents},0,${expectedCents}`), `${fiscalYearEnd}: auditor package trial balance for ${year}`);
    assert.ok(file("general-ledger.csv").includes(memoIn) && !file("general-ledger.csv").includes(memoOut), `${fiscalYearEnd}: auditor package ledger for ${year}`);
  }
  assert.equal(
    (await accounting.trialBalancePortable(owner, { societyId: society })).find((row: Row & { account?: Row }) => row.account?._id === cash)?.balanceCents,
    35_700,
    "no fiscal year still means every year",
  );
}

// A March 31 year end with no fiscal-period records: the organization's year end decides.
await fiscalYearScenario("03-31", [], { before: "2026-03-31", after: "2026-04-01", yearOfBefore: "2025-2026", yearOfAfter: "2026-2027" });
// A June 30 year end whose fiscal-period records carry their own labels.
await fiscalYearScenario(
  "06-30",
  [
    { fiscalYear: "FY2026", startDate: "2025-07-01", endDate: "2026-06-30" },
    { fiscalYear: "FY2027", startDate: "2026-07-01", endDate: "2027-06-30" },
  ],
  { before: "2026-06-30", after: "2026-07-01", yearOfBefore: "FY2026", yearOfAfter: "FY2027" },
);
console.log("reconciliation ledger: fiscal years by date ok");
