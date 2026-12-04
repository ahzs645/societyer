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
import { NOT_RECORDED_REASONS, compareStatementWithBooks, type BookLine } from "../shared/reconciliationBooks";
import { closeReadinessItems, overrideNote } from "../shared/closeReadiness";
import { reconciliationReportCsv, reconciliationReportDocument, reconciliationReportSheet, reconciliationReportView, reportFigures } from "../src/features/financials/reconciliation/reconciliationReport";
import type { StatementData } from "../src/features/financials/reconciliation/types";
import { earlierStatementBlocker, statementDateOf, statementFileFigures, statementRangeLabel, statementWindowCheck, transactionsInPeriod } from "../shared/reconciliationPeriods";
import { parseOfx } from "../shared/financeImport/ofx";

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

/* ------------------------------------------------ the statement against the books (pure) */

{
  const line = (id: string, date: string, signed: number, extra: Partial<BookLine> = {}): BookLine => ({
    _id: id, journalEntryId: `e-${id}`, date, side: signed >= 0 ? "debit" : "credit", amountCents: Math.abs(signed), source: "financialTransactionBackfill", memo: id, ...extra,
  });
  const statement = { _id: "jan", startDate: "2026-01-01", endDate: "2026-01-31", endingBalanceCents: 100_000 + 5_000 - 2_000 - 7_500 };
  const rows = [
    { _id: "r-fee", date: "2026-01-05", amountCents: 5_000 },
    { _id: "r-dep", date: "2026-01-10", amountCents: -2_000 },
    { _id: "r-unbooked", date: "2026-01-20", amountCents: -7_500, description: "Bank charge" },
    { _id: "r-feb", date: "2026-02-03", amountCents: -30_000 },
    { _id: "r-moved", date: "2026-01-31", reconciliationDate: "2026-02-01", amountCents: -1_000 },
  ];
  const lines = [
    line("opening", "2026-01-01", 100_000, { source: "opening_balance", financialTransactionId: null }),
    line("l-fee", "2026-01-05", 5_000, { financialTransactionId: "r-fee" }),
    line("l-dep", "2026-01-10", -2_000, { financialTransactionId: "r-dep" }),
    // A cheque written in January that the bank cleared in February.
    line("l-cheque", "2026-01-28", -30_000, { source: "bill_payment", financialTransactionId: "r-feb" }),
    // A manual deposit nobody has taken to the bank yet.
    line("l-deposit", "2026-01-30", 12_000, { source: "manual" }),
    // The bank dated this one January 31; it's on February's statement.
    line("l-moved", "2026-01-31", -1_000, { financialTransactionId: "r-moved" }),
    // February's own activity is ignored for January.
    line("l-later", "2026-02-10", -999),
  ];
  const result = compareStatementWithBooks({ statement, firstStatementStart: "2026-01-01", lines, rows, manualClearings: [] });
  assert.deepEqual(result.outstanding.map((item) => item.journalLineId), ["l-cheque", "l-deposit", "l-moved"], "outstanding: the uncleared cheque, the deposit in transit and the line moved to February");
  assert.equal(result.outstanding[0].clearingDate, "2026-02-03", "the cheque says when the bank cleared it");
  assert.equal(result.outstandingPaymentsCents, 31_000);
  assert.equal(result.depositsInTransitCents, 12_000);
  assert.equal(result.bookBalanceCents, 100_000 + 5_000 - 2_000 - 30_000 + 12_000 - 1_000);
  assert.equal(result.adjustedBankBalanceCents, statement.endingBalanceCents - 31_000 + 12_000);
  assert.deepEqual(result.notRecorded.map((row) => [row.transactionId, row.reason, row.unrecordedCents]), [["r-unbooked", "not_recorded", -7_500]]);
  assert.equal(result.differenceCents, -7_500, "the bank charge not in the books is the whole difference");
  assert.equal(result.differenceCents, result.notRecordedCents);
  assert.equal(NOT_RECORDED_REASONS[result.notRecorded[0].reason], "Not in the books yet");

  // Recording the charge closes the difference.
  const recorded = compareStatementWithBooks({ statement, firstStatementStart: "2026-01-01", lines: [...lines, line("l-charge", "2026-01-20", -7_500, { financialTransactionId: "r-unbooked" })], rows, manualClearings: [] });
  assert.equal(recorded.differenceCents, 0);
  assert.equal(recorded.notRecorded.length, 0);
  assert.notEqual(recorded.fingerprint, result.fingerprint);

  // February: the cheque and the moved line clear, the deposit carries forward.
  const february = compareStatementWithBooks({
    statement: { _id: "feb", startDate: "2026-02-01", endDate: "2026-02-28", endingBalanceCents: statement.endingBalanceCents - 30_000 - 1_000 - 7_500 },
    firstStatementStart: "2026-01-01",
    lines: [...lines, line("l-charge", "2026-01-20", -7_500, { financialTransactionId: "r-unbooked" })],
    rows,
    manualClearings: [],
  });
  assert.deepEqual(february.outstanding.map((item) => item.journalLineId), ["l-deposit", "l-later"], "the deposit carries forward; February's own unbanked entry joins it");
  // Marking the deposit cleared by hand on February takes it off February and later statements, not January.
  const marked = compareStatementWithBooks({
    statement: { _id: "feb", startDate: "2026-02-01", endDate: "2026-02-28", endingBalanceCents: 0 },
    firstStatementStart: "2026-01-01", lines, rows,
    manualClearings: [{ journalLineId: "l-deposit", periodId: "feb", periodEndDate: "2026-02-28" }],
  });
  assert.ok(!marked.outstanding.some((item) => item.journalLineId === "l-deposit"));
  assert.deepEqual(marked.clearedHereIds, ["l-deposit"]);
  assert.ok(compareStatementWithBooks({ statement, firstStatementStart: "2026-01-01", lines, rows, manualClearings: [{ journalLineId: "l-deposit", periodId: "feb", periodEndDate: "2026-02-28" }] }).outstanding.some((item) => item.journalLineId === "l-deposit"));

  // A bill payment that took over a bank line: the bank line's first posting, the
  // system transfer that reverses it and the payment net to the bank amount.
  const takeover = compareStatementWithBooks({
    statement: { _id: "jan", startDate: "2026-01-01", endDate: "2026-01-31", endingBalanceCents: -4_000 },
    firstStatementStart: "2026-01-01",
    rows: [{ _id: "r-pay", date: "2026-01-12", amountCents: -4_000 }],
    lines: [
      line("first-posting", "2026-01-12", -4_000, { financialTransactionId: "r-pay" }),
      line("transfer", "2026-01-15", 4_000, { source: "bill_bank_transfer" }),
      line("payment", "2026-01-15", -4_000, { source: "bill_payment", financialTransactionId: "r-pay" }),
    ],
    manualClearings: [],
  });
  assert.equal(takeover.outstanding.length, 0, "the transfer clears with the bank line it reclassifies");
  assert.equal(takeover.notRecorded.length, 0);
  assert.equal(takeover.differenceCents, 0);
  // Lines before the first statement are brought forward in its opening balance.
  const early = compareStatementWithBooks({ statement, firstStatementStart: "2026-01-01", lines: [line("old", "2025-12-15", -3_000, { source: "manual" })], rows: [], manualClearings: [] });
  assert.equal(early.outstanding.length, 0);
}
console.log("reconciliation ledger: book comparison ok");

/* ------------------------------------------------ the statement against the books (demo workspace) */

{
  const { db: bookDb, seed: bookSeed } = freshDb();
  const society = String(bookSeed.users[0].societyId);
  const owner = { ...ctxFor(String(bookSeed.users[0]._id)), db: bookDb } as PortableMutationCtx;
  // February first, so March can complete; then March's two unticked lines.
  await recon.markManualPortable(owner, { txnId: feedTransactionId(R.febUnmatchedKey), note: "On the statement" });
  for (const key of R.marUnclearedKeys) await recon.markManualPortable(owner, { txnId: feedTransactionId(key), note: "On the statement" });

  let march = await recon.statementPortable(owner, { id: R.marPeriodId });
  assert.equal(march.ledger?.isSelf, true, "the demo chequing account is its own ledger account");
  assert.ok(march.books, "the demo books are kept for chequing, so the statement compares with them");
  assert.equal(march.books!.bookBalanceCents, march.period.endingBalanceCents, "the demo books agree with the March statement");
  assert.equal(march.books!.outstanding.length, 0, "the opening balance entry is brought forward, not outstanding");
  assert.equal(march.books!.differenceCents, 0);
  assert.ok(march.bankRows.length > 0 && march.bankRows.every((row: { recorded: boolean | null }) => row.recorded === true));

  // A cheque written on March 30 that hasn't cleared: an outstanding payment, and the books still tie.
  const expense = String(bookSeed.financialAccounts.find((row) => row.accountType === "Expense")?._id);
  const chequeEntry = await accounting.upsertJournalEntryPortable(owner, {
    societyId: society, date: "2026-03-30", memo: "Cheque 1042 to Harbour Printing", source: "manual", status: "posted",
    lines: [{ accountId: expense, amountCents: 50_000, side: "debit" }, { accountId: cashId, amountCents: 50_000, side: "credit" }],
  });
  march = await recon.statementPortable(owner, { id: R.marPeriodId });
  assert.deepEqual(march.books!.outstanding.map((item: { description: string; amountCents: number }) => [item.description, item.amountCents]), [["Cheque 1042 to Harbour Printing", -50_000]]);
  assert.equal(march.books!.outstandingPaymentsCents, 50_000);
  assert.equal(march.books!.adjustedBankBalanceCents, march.period.endingBalanceCents - 50_000);
  assert.equal(march.books!.differenceCents, 0, "statement less the outstanding cheque equals the book balance");

  // Complete March: the report keeps the figures, the outstanding cheque and who completed it.
  await recon.completePeriodPortable(owner, { id: R.marPeriodId });
  march = await recon.statementPortable(owner, { id: R.marPeriodId });
  assert.equal(march.period.effectiveStatus, "completed");
  assert.equal(march.report?.booksCompared, true);
  assert.equal(march.report?.outstandingPaymentsCents, 50_000);
  assert.equal(march.report?.outstanding?.[0]?.journalLineId, march.books!.outstanding[0].journalLineId);
  assert.ok(march.report?.completedByName);
  assert.equal(march.booksChangedSinceCompletion, false);
  // Old completed statements keep their stored figures and have no report.
  const january = await recon.statementPortable(owner, { id: R.janPeriodId });
  assert.equal(january.period.effectiveStatus, "completed");
  assert.equal(january.report, null);
  assert.equal((await bookDb.get(R.janPeriodId))?.clearedBalanceCents, (bookSeed.reconciliationPeriods.find((row) => row._id === R.janPeriodId) as Row).clearedBalanceCents, "stored figures untouched");

  // April: the cheque clears at the bank, but the bank line isn't in the books yet.
  const chequeRow = await recon.addManualTransactionPortable(owner, { societyId: society, accountId: cashId, date: "2026-04-03", description: "Cheque 1042", amountCents: -50_000 });
  const april = await recon.startPeriodPortable(owner, { societyId: society, accountId: cashId, endDate: "2026-04-30", endingBalanceCents: 0 });
  let aprilView = await recon.statementPortable(owner, { id: String(april) });
  const aprilRows = aprilView.bankRows as Array<{ _id: string; amountCents: number; recorded: boolean | null }>;
  const bankTotal = aprilRows.reduce((sum, row) => sum + row.amountCents, 0);
  await recon.updatePeriodPortable(owner, { id: String(april), endingBalanceCents: aprilView.period.beginningBalanceCents + bankTotal });
  aprilView = await recon.statementPortable(owner, { id: String(april) });
  const unrecorded = aprilView.books!.notRecorded.find((row: { transactionId: string }) => row.transactionId === String(chequeRow));
  assert.ok(unrecorded, "the cheque's bank line is listed as not recorded in the books");
  assert.equal(aprilView.books!.outstanding.find((item: { journalLineId: string }) => item.journalLineId === march.books!.outstanding[0].journalLineId)?.amountCents, -50_000, "and the cheque is still outstanding: the two aren't matched yet");
  assert.notEqual(aprilView.books!.differenceCents, 0, "the unrecorded bank line leaves a difference");
  assert.equal(aprilView.books!.differenceCents, aprilView.books!.notRecordedCents, "the unrecorded bank lines are the difference (the cheque counts once: outstanding in the books, unrecorded at the bank)");
  for (const row of aprilRows) await recon.markManualPortable(owner, { txnId: row._id, note: "On the statement" });
  assert.equal((await recon.statementPortable(owner, { id: String(april) })).period.differenceCents, 0, "every bank line is ticked off");
  await assert.rejects(() => recon.completePeriodPortable(owner, { id: String(april) }), /The books don't agree with this statement yet/);
  // Match the bank line to the cheque already in the books: no second entry, the cheque clears.
  const entriesBefore = (await bookDb.query("journalEntries").collect()).length;
  await recon.matchBookEntryPortable(owner, { txnId: String(chequeRow), journalLineId: march.books!.outstanding[0].journalLineId });
  assert.equal((await bookDb.query("journalEntries").collect()).length, entriesBefore, "matching posts nothing");
  assert.equal((await bookDb.get(String(chequeRow)))?.matchedKind, "journal");
  aprilView = await recon.statementPortable(owner, { id: String(april) });
  assert.ok(!aprilView.books!.notRecorded.some((row: { transactionId: string }) => row.transactionId === String(chequeRow)));
  assert.ok(!aprilView.books!.outstanding.some((item: { journalEntryId: string }) => item.journalEntryId === String(chequeEntry)));
  assert.equal(aprilView.books!.differenceCents, aprilView.books!.notRecordedCents, "what's left of the difference is bank lines not in the books");
  // March is completed, so the cheque stays on March's report as outstanding at March 31.
  march = await recon.statementPortable(owner, { id: R.marPeriodId });
  assert.equal(march.books!.outstanding[0]?.journalEntryId, String(chequeEntry), "March still shows it outstanding at its own end date");
  assert.equal(march.booksChangedSinceCompletion, false, "and March's books haven't changed");
  // Unmatch and match again.
  await recon.unmatchBookEntryPortable(owner, { txnId: String(chequeRow) });
  assert.equal((await bookDb.get(String(chequeRow)))?.matchedKind, undefined);
  await recon.matchBookEntryPortable(owner, { txnId: String(chequeRow), journalLineId: march.books!.outstanding[0].journalLineId });
  await assert.rejects(() => recon.unmatchPortable(owner, { txnId: String(chequeRow) }), /Use Unmatch from the book entry/);
  // Matching and unmatching are in the books change log with who and when, and move no date, account or amount.
  const matchLog = (await bookDb.query("ledgerChanges").collect()).filter((row) => row.recordTable === "journalEntries" && row.recordId === String(chequeEntry) && /matched the bank line/i.test(String(row.summary)));
  assert.deepEqual(matchLog.map((row) => String(row.summary).split(" the bank line")[0]), ["Matched", "Unmatched", "Matched"]);
  for (const row of matchLog) {
    assert.ok(row.actorName && row.atISO, "each match is logged with the person and the time");
    assert.ok(!(row.changedFields as string[] | undefined)?.some((field) => /date|accountId|amountCents|side/.test(field)), "only the bank link changes");
  }
  const chequeLines = (await bookDb.query("journalLines").collect()).filter((row) => row.journalEntryId === String(chequeEntry));
  assert.deepEqual(chequeLines.map((row) => [String(row.accountId), row.side, row.amountCents]).sort(), [[cashId, "credit", 50_000], [expense, "debit", 50_000]].sort());
  assert.equal((await bookDb.get(String(chequeEntry)))?.date, "2026-03-30");

  // A deposit recorded in the books that the bank feed never carried: mark it cleared by hand.
  const income = String(bookSeed.financialAccounts.find((row) => row.accountType === "Income")?._id);
  const deposit = await accounting.upsertJournalEntryPortable(owner, {
    societyId: society, date: "2026-04-20", memo: "Cash deposit, bake sale", source: "manual", status: "posted",
    lines: [{ accountId: cashId, amountCents: 8_000, side: "debit" }, { accountId: income, amountCents: 8_000, side: "credit" }],
  });
  aprilView = await recon.statementPortable(owner, { id: String(april) });
  const depositItem = aprilView.books!.outstanding.find((item: { journalEntryId: string }) => item.journalEntryId === String(deposit));
  assert.equal(depositItem?.kind, "deposit");
  await recon.setBookLineClearedPortable(owner, { id: String(april), journalLineId: depositItem!.journalLineId, cleared: true });
  aprilView = await recon.statementPortable(owner, { id: String(april) });
  assert.ok(!aprilView.books!.outstanding.some((item: { journalEntryId: string }) => item.journalEntryId === String(deposit)));
  assert.deepEqual(aprilView.books!.clearedHereIds, [depositItem!.journalLineId]);
  await recon.setBookLineClearedPortable(owner, { id: String(april), journalLineId: depositItem!.journalLineId, cleared: false });
  await assert.rejects(() => recon.setBookLineClearedPortable(owner, { id: R.marPeriodId, journalLineId: depositItem!.journalLineId, cleared: true }), /Reopen the reconciliation/);

  // Move a line to the next statement (none yet) and back.
  const lastApril = [...aprilRows].sort((a, b) => String(a._id).localeCompare(String(b._id)))[0];
  const moved = await recon.moveTransactionPortable(owner, { txnId: lastApril._id, direction: "next" });
  assert.equal(moved.statementDate, "2026-05-01");
  aprilView = await recon.statementPortable(owner, { id: String(april) });
  assert.ok(!aprilView.bankRows.some((row: { _id: string }) => row._id === lastApril._id), "the moved line leaves April");
  await assert.rejects(() => recon.moveTransactionPortable(owner, { txnId: lastApril._id, direction: "previous" }), /isn't on a statement yet/);
  await bookDb.patch(lastApril._id, { reconciliationDate: undefined });
  await assert.rejects(() => recon.moveTransactionPortable(owner, { txnId: lastApril._id, direction: "previous" }), /Mar 1 – Mar 31, 2026 statement is completed. Reopen it/);

  // The report on screen, as CSV and as PDF data, from the stored report.
  const view = reconciliationReportView(march as unknown as StatementData);
  assert.equal(view.rebuilt, false);
  assert.equal(view.books?.outstandingPaymentsCents, 50_000);
  assert.deepEqual(reportFigures(view).map((row) => row.key), ["beginning", "cleared-deposits", "cleared-payments", "cleared-balance", "ending", "outstanding-payments", "deposits-in-transit", "adjusted", "book", "difference"]);
  const csv = reconciliationReportCsv(view);
  assert.ok(csv.some((row) => row[1] === "Cheque 1042 to Harbour Printing" && row[2] === "-500.00"), "the CSV lists the outstanding cheque");
  assert.ok(csv.some((row) => row[0] === "Adjusted bank balance"));
  // The download the other reports use: an Excel / CSV sheet with the outstanding cheque in cents.
  const sheet = reconciliationReportSheet(view);
  assert.deepEqual(sheet.columns.map((column) => column.header), ["Date", "Figure or item", "Amount"]);
  assert.ok(sheet.rows.some((row) => Array.isArray(row) && row[1] === "Cheque 1042 to Harbour Printing" && row[2] === -50_000));
  assert.equal(sheet.title?.[0], "Bank reconciliation");
  const pdf = reconciliationReportDocument(view);
  assert.equal(pdf.sections?.[1]?.title, "Outstanding items");
  assert.match(pdf.filterSummary[2], /^Completed \d{4}-\d{2}-\d{2} by /);
  // An older completed statement is rebuilt from its stored figures and says so.
  const januaryView = reconciliationReportView(january as unknown as StatementData);
  assert.equal(januaryView.rebuilt, true);
  assert.equal(januaryView.statement.clearedBalanceCents, january.period.clearedBalanceCents);
  assert.ok(reconciliationReportDocument(januaryView).warnings?.[0]?.startsWith("This statement was completed before reconciliation reports were kept"));
  console.log("reconciliation ledger: statement against the books ok");
}

/* ------------------------------------------------ a ledger account too long to compare */

{
  const { db: bigDb, seed: bigSeed } = freshDb();
  const owner = { ...ctxFor(String(bigSeed.users[0]._id)), db: bigDb } as PortableMutationCtx;
  const society = String(bigSeed.users[0].societyId);
  await recon.markManualPortable(owner, { txnId: feedTransactionId(R.febUnmatchedKey), note: "On the statement" });
  for (const key of R.marUnclearedKeys) await recon.markManualPortable(owner, { txnId: feedTransactionId(key), note: "On the statement" });
  // Lines past the comparison limit (they needn't balance: only their count matters here).
  for (let index = 0; index <= 4000; index += 1) {
    await bigDb.insert("journalLines", { societyId: society, journalEntryId: "static_unused_entry", accountId: cashId, side: "debit", amountCents: 1 });
  }
  const view = await recon.statementPortable(owner, { id: R.marPeriodId });
  assert.equal(view.books, null, "the books aren't compared past the limit");
  assert.match(String(view.booksUnavailable), /more than 4,000 book lines.*You can still complete it once the bank lines balance.*open the general ledger/);
  assert.equal(view.period.differenceCents, 0);
  await recon.completePeriodPortable(owner, { id: R.marPeriodId });
  assert.equal((await recon.statementPortable(owner, { id: R.marPeriodId })).period.effectiveStatus, "completed", "and the statement completes on the bank lines alone");
  console.log("reconciliation ledger: long ledger account ok");
}

/* ------------------------------------------------ ready to close */

{
  const items = closeReadinessItems({
    endDate: "2026-03-31",
    accounts: [
      { _id: "a", name: "Chequing", reconciledThrough: "2026-03-31" },
      { _id: "b", name: "Visa", reconciledThrough: "2026-01-31" },
      { _id: "c", name: "Savings" },
      { _id: "d", name: "Grants", reconciledThrough: "2026-01-31", problem: { periodId: "p", startDate: "2026-02-01", endDate: "2026-02-28", status: "out_of_balance" } },
    ],
    uncategorizedCount: 3,
    draftEntryCount: 1,
    draftBillCount: 0,
    draftInvoiceCount: 2,
  });
  assert.deepEqual(items.map((item) => [item.key, item.status]), [
    ["account:a", "ok"], ["account:b", "warn"], ["account:c", "warn"], ["account:d", "warn"],
    ["uncategorized", "warn"], ["draft-entries", "warn"], ["draft-bills", "ok"], ["draft-invoices", "warn"],
  ]);
  assert.equal(items[1].label, "Visa: reconciled only through Jan 31, 2026");
  assert.equal(items[2].label, "Savings: not reconciled yet");
  assert.equal(items[3].href, "/app/reconciliation?account=d&period=p", "a statement that no longer balances links straight to it");
  assert.equal(items[4].label, "3 bank lines not categorized yet");
  assert.match(overrideNote(items, "Card statement late"), /^Card statement late \(closed with 6 open items: Visa: reconciled only/);

  // On the demo: February no longer balances, so closing FY 2025-2026 asks for a reason.
  const { db: closeDb, seed: closeSeed } = freshDb();
  const society = String(closeSeed.users[0].societyId);
  const owner = { ...ctxFor(String(closeSeed.users[0]._id)), db: closeDb } as PortableMutationCtx;
  const readiness = await recon.closeReadinessPortable(owner, { societyId: society, startDate: "2025-04-01", endDate: "2026-03-31" });
  const cash = readiness.items.find((item) => item.key === `account:${cashId}`);
  assert.equal(cash?.status, "warn");
  assert.match(String(cash?.label), /Feb 1 – Feb 28, 2026 statement no longer balances/);
  assert.equal(cash?.href, `/app/reconciliation?account=${cashId}&period=${R.febPeriodId}`);
  const year = (await closeDb.query("accountingFiscalPeriods").collect()).find((row) => row.fiscalYear === "2025-2026")!;
  await assert.rejects(() => accounting.closeFiscalPeriodPortable(owner, { id: String(year._id) }), /FY 2025-2026 isn't ready to close: .*Fix them, or give a reason to close anyway/);
  assert.equal((await closeDb.get(String(year._id)))?.status, "open", "a refused close changes nothing");
  await accounting.closeFiscalPeriodPortable(owner, { id: String(year._id), overrideReason: "Card statements reconciled on paper" });
  assert.equal((await closeDb.get(String(year._id)))?.status, "closed");
  const closeLog = (await closeDb.query("ledgerChanges").withIndex("by_society", (q) => q.eq("societyId", society)).collect()).find((row) => row.recordId === year._id && row.action === "closed");
  assert.match(String(closeLog?.reason), /^Card statements reconciled on paper \(closed with \d+ open items?: /, "the reason and the open items are in the books change log");

  // An account archived in the chart of accounts leaves the reconciliation list and the readiness list,
  // unless it has bank lines (or statements) to show.
  const pettyCash = await closeDb.insert("financialAccounts", { societyId: society, name: "Petty cash tin", accountType: "Cash", currency: "CAD", isActive: true, archivedAtISO: "2026-01-01T00:00:00.000Z" });
  const listed = async () => (await recon.periodsPortable(owner, { societyId: society })).accounts.map((account: { _id: string }) => account._id);
  const ready = async () => (await recon.closeReadinessPortable(owner, { societyId: society, startDate: "2026-04-01", endDate: "2026-04-30" })).items.map((item) => item.key);
  assert.ok(!(await listed()).includes(String(pettyCash)), "an archived account without activity isn't offered");
  assert.ok(!(await ready()).includes(`account:${pettyCash}`));
  await closeDb.insert("financialTransactions", { societyId: society, accountId: pettyCash, date: "2026-04-10", description: "Stamps", amountCents: -1_200, category: "Office" });
  assert.ok((await listed()).includes(String(pettyCash)), "an archived account with bank lines still shows");
  assert.ok((await ready()).includes(`account:${pettyCash}`), "and is still checked when its lines fall in the period");
  console.log("reconciliation ledger: close readiness ok");
}

/* ------------------------------------------------ starting from a statement file */

{
  const ofx = `OFXHEADER:100
DATA:OFXSGML
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>CAD<BANKACCTFROM><BANKID>001<ACCTID>123456789<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST><DTSTART>20260401<DTEND>20260430
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260403<TRNAMT>-500.00<FITID>1<NAME>Cheque 1042</STMTTRN>
</BANKTRANLIST><LEDGERBAL><BALAMT>12345.67<DTASOF>20260430</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
  const figures = statementFileFigures(parseOfx(ofx).statements);
  assert.deepEqual(figures, { startDate: "2026-04-01", endDate: "2026-04-30", endingBalanceCents: 1_234_567, transactionCount: 1 });
  assert.equal(statementWindowCheck("2026-04-01", figures?.startDate), null, "follows on from March");
  assert.equal(statementWindowCheck("2026-03-01", "2026-04-01")?.kind, "gap");
  assert.match(String(statementWindowCheck("2026-03-01", "2026-04-01")?.message), /starts Apr 1, 2026, but the previous one ended the day before Mar 1, 2026/);
  assert.equal(statementWindowCheck("2026-05-01", "2026-04-01")?.kind, "overlap");
  console.log("reconciliation ledger: statement file prefill ok");
}
