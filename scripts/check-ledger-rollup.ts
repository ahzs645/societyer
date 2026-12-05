/**
 * Stored monthly balances and cash movements (shared/ledgerRollup.ts,
 * shared/cashFlowRollup.ts, shared/functions/ledgerWriter.ts,
 * shared/functions/ledgerCashWriter.ts, shared/functions/ledgerRollup.ts)
 * must never change a reported number.
 *
 * 1. A generated ledger of several thousand lines is written through the
 *    ledger writer in random order: entries posted, drafted, edited, re-dated,
 *    voided, reversed (the real reverse), moved between accounts (as an
 *    account merge does), re-coded to other funds and programs, replaced,
 *    deleted line by line and whole (leaving orphan lines), on every basis,
 *    with year-end closing, opening-balance and fund-transfer entries, and
 *    accounts reclassified (cash-flow class, subtype, parent). Part of it is
 *    written before the totals exist, part while they are being built (one
 *    step at a time between writes), part after, and a second build runs
 *    midway. Accounts are then merged (lines moved, the old account deleted),
 *    a new cash account is added, and accounts with lines become or stop
 *    being cash accounts (the cash movements go stale and are built again).
 * 2. The stored rows (balances and cash movements) equal an independent
 *    recount from the lines and their entries, every line's copy of its entry
 *    is right, and the built-in check finds no difference.
 * 3. Every balance sheet, statement of operations, cash flow statement and
 *    trial balance is identical with and without the stored totals, on both
 *    bases, with fund and program filters, for calendar, March and mid-June
 *    fiscal years, for monthly, quarterly and yearly columns, over whole and
 *    part-month ranges; so are comparisons, budget against actual and the
 *    statements by fund. The server reports (booksReport, the storedReports
 *    queries, trialBalance, restrictedFundBalances) and the paged drill-down
 *    are compared with the stored totals in use and switched off.
 * 4. The same for the demo workspace's books.
 */
import assert from "node:assert/strict";
import { MemoryDb, PortableRuntime, definePortableMutation, definePortableQuery, makeCapabilities } from "../shared/portable/index";
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx, PortablePrincipal } from "../shared/portable/ctx";
import {
  buildBalanceSheet,
  buildBooksReport,
  buildCashFlow,
  buildGroupedGeneralLedger,
  buildComparisonReport,
  buildReportPeriods,
  buildStatementOfOperations,
  buildTrialBalanceReport,
  reportDrillLines,
  singlePeriod,
  type AccountingBasis,
  type BooksAccount,
  type BooksEntry,
  type BooksLine,
  type BooksReportKind,
  type ReportLineFilter,
} from "../shared/booksReports";
import {
  accumulate,
  amountsOf,
  contributionOf,
  keyString,
  rollupBooksReport,
  rollupTrialBalanceReport,
  sameAmounts,
  sameStamp,
  stampOf,
  storedStampOf,
  type BalanceAmounts,
  type BalanceKey,
  type BalanceRow,
  type CarvedEntries,
  type DatedLine,
} from "../shared/ledgerRollup";
import { cashAccountIdsOf, cashAmountsOf, cashFlowKeyString, entryCashFlows, keyOfCashRow, rollupCashFlowReport, sameCashAmounts, type CashFlowAmounts, type CashFlowKey, type CashFlowRow } from "../shared/cashFlowRollup";
import { storedBudgetVsActual, storedComparison, storedFundStatement, storedStatement, type StoredLedger } from "../shared/storedReports";
import { buildBudgetVsActual, type BudgetLineRow, type BudgetRange } from "../shared/budgetVsActual";
import { CLOSING_ENTRY_SOURCES, INTERFUND_TRANSFER_SOURCE, buildFundStatement, type FundStatementKind } from "../shared/fundStatements";
import { projectCommerceSourceRow } from "../shared/functions/commerceReports";
import { continuePortable, ensureBuiltPortable, startBuildPortable, startVerifyPortable, statusPortable } from "../shared/functions/ledgerRollup";
import { booksReportPortable, chartOfAccountsRegisterPortable, restrictedFundBalancesPortable, reverseJournalEntryPortable, trialBalancePortable, upsertJournalEntryPortable, updateBooksSettingsPortable } from "../shared/functions/accounting";
import { budgetVsActualPortable, drillLinesPortable, fundStatementPortable, generalLedgerPortable, ledgerFiguresPortable, statementPortable, trialBalanceReportPortable } from "../shared/functions/storedReports";
import { ledgerFiguresOf } from "../shared/storedReports";
import { cashPositionByAccount, fundMovement, ledgerAssetsToDate, ledgerTotalsForWindow, notableEntries, restrictedFundNetAssets } from "../shared/boardReport";
import { portableTestPrincipal, seedPortableTestMembership } from "./portable-test-fixture";

/* ------------------------------------------------------------ runtime */

let seed = 20261204;
const random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};
const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)];
const chance = (p: number) => random() < p;

function harness(db: MemoryDb, principal: () => PortablePrincipal) {
  let counter = 0;
  const runtime = () => new PortableRuntime({ db, capabilities: makeCapabilities({}), principalProvider: principal });
  return {
    mutate<R>(handler: (ctx: PortableMutationCtx) => Promise<R>): Promise<R> {
      const name = `rollup:m${(counter += 1)}`;
      return runtime().register(definePortableMutation({ name, handler: (ctx: PortableMutationCtx) => handler(ctx) })).runMutation<R>(name, {});
    },
    read<R>(handler: (ctx: PortableQueryCtx) => Promise<R>): Promise<R> {
      const name = `rollup:q${(counter += 1)}`;
      return runtime().register(definePortableQuery({ name, handler: (ctx: PortableQueryCtx) => handler(ctx) })).runQuery<R>(name, {});
    },
  };
}

/* ------------------------------------------------------------ reading the stored rows back */

async function stateOf(db: MemoryDb, societyId: string) {
  return (await db.query("ledgerRollupStates").collect()).find((row) => row.societyId === societyId) ?? null;
}

async function storedRows(db: MemoryDb, societyId: string, generation: number): Promise<Map<string, BalanceRow>> {
  const rows = (await db.query("ledgerBalances").collect()).filter((row) => row.societyId === societyId && row.generation === generation);
  const out = new Map<string, BalanceRow>();
  for (const row of rows) {
    const key: BalanceKey = { accountId: row.accountId, month: row.month, basis: row.basis, status: row.status, fundKey: row.fundKey, programKey: row.programKey };
    assert.ok(!out.has(keyString(key)), "one stored row per key");
    out.set(keyString(key), { ...key, ...amountsOf(row) });
  }
  return out;
}

async function storedCashRows(db: MemoryDb, societyId: string, generation: number): Promise<Map<string, CashFlowRow>> {
  const rows = (await db.query("ledgerCashFlows").collect()).filter((row) => row.societyId === societyId && row.generation === generation);
  const out = new Map<string, CashFlowRow>();
  for (const row of rows) {
    const key = keyOfCashRow(row as unknown as CashFlowKey);
    assert.ok(!out.has(cashFlowKeyString(key)), "one stored cash row per key");
    out.set(cashFlowKeyString(key), { ...key, ...cashAmountsOf(row) });
  }
  return out;
}

/** The rows a recount from every line and its entry gives (not from the lines' copies). */
async function recount(db: MemoryDb, societyId: string) {
  const [lines, entries] = await Promise.all([db.query("journalLines").collect(), db.query("journalEntries").collect()]);
  const entryById = new Map(entries.map((entry) => [String(entry._id), entry]));
  const counted = new Map<string, { key: BalanceKey; amounts: BalanceAmounts }>();
  let staleStamps = 0;
  for (const line of lines.filter((row) => row.societyId === societyId)) {
    const stamp = stampOf(entryById.get(String(line.journalEntryId)) ?? null);
    if (!sameStamp(storedStampOf(line), stamp)) staleStamps += 1;
    const { key, amounts } = contributionOf(line, stamp);
    accumulate(counted, key, amounts);
  }
  return { counted, staleStamps };
}

/** The cash movements a recount from every entry and all its lines gives, with the build's cash accounts. */
async function cashRecount(db: MemoryDb, societyId: string, cash: ReadonlySet<string>) {
  const [lines, entries] = await Promise.all([db.query("journalLines").collect(), db.query("journalEntries").collect()]);
  const byEntry = new Map<string, PortableDoc[]>();
  for (const line of lines.filter((row) => row.societyId === societyId)) {
    const list = byEntry.get(String(line.journalEntryId)) ?? [];
    list.push(line);
    byEntry.set(String(line.journalEntryId), list);
  }
  const entryById = new Map(entries.map((entry) => [String(entry._id), entry]));
  const counted = new Map<string, { key: CashFlowKey; amounts: CashFlowAmounts }>();
  for (const [entryId, own] of byEntry) {
    for (const { key, amounts } of entryCashFlows(entryById.get(entryId) ?? null, own, cash)) {
      const id = cashFlowKeyString(key);
      const current = counted.get(id);
      counted.set(id, { key, amounts: current ? { debitCents: current.amounts.debitCents + amounts.debitCents, creditCents: current.amounts.creditCents + amounts.creditCents, lineCount: current.amounts.lineCount + amounts.lineCount } : amounts });
    }
  }
  return counted;
}

async function assertStoredEqualsRecount(db: MemoryDb, societyId: string, generation: number, label: string) {
  const stored = await storedRows(db, societyId, generation);
  const { counted, staleStamps } = await recount(db, societyId);
  assert.equal(staleStamps, 0, `${label}: every line's copy of its entry is current`);
  for (const [id, { amounts }] of counted) {
    const row = stored.get(id);
    assert.ok(row, `${label}: a stored row for ${id}`);
    assert.ok(sameAmounts(amountsOf(row), amounts), `${label}: stored ${JSON.stringify(amountsOf(row))} = counted ${JSON.stringify(amounts)} for ${id}`);
  }
  for (const [id, row] of stored) {
    if (counted.has(id)) continue;
    assert.ok(sameAmounts(amountsOf(row), amountsOf({})), `${label}: a stored row with nothing behind it is zero (${id})`);
  }
  // The cash movements, unless a cash account changed (then they wait for a build).
  const state = await stateOf(db, societyId);
  if (!state?.cashFlowStale) {
    const cash = new Set((state?.cashAccountIds ?? []) as string[]);
    const storedCash = await storedCashRows(db, societyId, generation);
    const countedCash = await cashRecount(db, societyId, cash);
    for (const [id, { amounts }] of countedCash) {
      const row = storedCash.get(id);
      assert.ok(row, `${label}: a stored cash row for ${id}`);
      assert.ok(sameCashAmounts(cashAmountsOf(row), amounts), `${label}: stored cash ${JSON.stringify(cashAmountsOf(row))} = counted ${JSON.stringify(amounts)} for ${id}`);
    }
    for (const [id, row] of storedCash) {
      if (countedCash.has(id)) continue;
      assert.ok(sameCashAmounts(cashAmountsOf(row), { debitCents: 0, creditCents: 0, lineCount: 0 }), `${label}: a stored cash row with nothing behind it is zero (${id})`);
    }
  }
}

/* ------------------------------------------------------------ comparing reports */

type Books = { accounts: BooksAccount[]; entries: BooksEntry[]; lines: BooksLine[] };
type LoadedBooks = Books & { rows: BalanceRow[]; dated: DatedLine[]; ledger: StoredLedger; budgets: BudgetLineRow[]; funds: Array<{ _id: string; name: string; fundClass?: string; status?: string }> };

async function booksOf(db: MemoryDb, societyId: string): Promise<LoadedBooks> {
  const state = await stateOf(db, societyId);
  const generation = Number(state?.generation);
  const [accounts, entries, lines, budgets, funds] = await Promise.all([db.query("financialAccounts").collect(), db.query("journalEntries").collect(), db.query("journalLines").collect(), db.query("budgets").collect(), db.query("fundRestrictions").collect()]);
  const own = <T extends PortableDoc>(rows: T[]) => rows.filter((row) => row.societyId === societyId);
  const ownLines = own(lines);
  const ownEntries = own(entries);
  // As the reports read them: the books snapshot's projection.
  const projectedAccounts = own(accounts).map((row) => projectCommerceSourceRow("financialAccounts", row)) as unknown as BooksAccount[];
  const rows = [...(await storedRows(db, societyId, generation)).values()];
  const dated = ownLines.filter((line) => line.entryStatus === "posted") as unknown as DatedLine[];
  const cashUsable = Boolean(state && state.cashFlowVersion === 1 && !state.cashFlowStale && state.phase === "ready");
  const carvedSources = new Set([...CLOSING_ENTRY_SOURCES.filter((source) => source !== "year_end_close"), INTERFUND_TRANSFER_SOURCE]);
  const carvedEntries = ownEntries.filter((entry) => entry.status === "posted" && carvedSources.has(String(entry.source)));
  const carvedIds = new Set(carvedEntries.map((entry) => String(entry._id)));
  const carved: CarvedEntries = {
    entries: new Map(carvedEntries.map((entry) => [String(entry._id), projectCommerceSourceRow("journalEntries", entry) as unknown as BooksEntry])),
    lines: ownLines.filter((line) => carvedIds.has(String(line.journalEntryId))) as unknown as DatedLine[],
  };
  return {
    accounts: projectedAccounts,
    entries: ownEntries.map((row) => projectCommerceSourceRow("journalEntries", row)) as unknown as BooksEntry[],
    lines: ownLines.map((row) => projectCommerceSourceRow("journalLines", row)) as unknown as BooksLine[],
    rows,
    dated,
    budgets: own(budgets).map((row) => projectCommerceSourceRow("budgets", row)) as unknown as BudgetLineRow[],
    funds: own(funds).map((row) => projectCommerceSourceRow("fundRestrictions", row)) as unknown as LoadedBooks["funds"],
    ledger: {
      accounts: projectedAccounts,
      balanceRows: rows,
      cashRows: cashUsable ? [...(await storedCashRows(db, societyId, generation)).values()] : null,
      cashAccountIds: ((state?.cashAccountIds ?? []) as string[]),
      edgeLines: dated,
      openingEntryIds: new Set(ownEntries.filter((entry) => entry.source === "opening_balance").map((entry) => String(entry._id))),
      carved,
    },
  };
}

let reportsCompared = 0;
// Board figures that were non-empty (so the comparison proves something).
const figuresSeen = { notable: 0, cash: 0, funds: 0, restricted: 0 };

function filtersFor(funds: string[], programs: string[]): Array<ReportLineFilter | null> {
  return [
    null,
    { fund: "all" },
    { fund: "unrestricted" },
    ...funds.map((fund) => ({ fund })),
    ...programs.map((program) => ({ dimensions: [{ kind: "programCode", values: [program] }] })),
    ...(funds[0] && programs[0] ? [{ fund: funds[0], dimensions: [{ kind: "programCode", values: [programs[0]] }] }] : []),
  ];
}

function compareReports(books: LoadedBooks, label: string, options: { funds: string[]; programs: string[]; today: string; ranges: Array<[string, string]> }) {
  const filters = filtersFor(options.funds, options.programs);
  assert.ok(books.ledger.cashRows, `${label}: the cash movements are ready to compare`);
  const cashEdge = { lines: books.dated, openingEntryIds: books.ledger.openingEntryIds };
  for (const fiscalYearEnd of ["12-31", "03-31", "06-15"]) {
    for (const basis of ["accrual", "cash"] as AccountingBasis[]) {
      for (const filter of filters) {
        for (const [from, to] of options.ranges) {
          for (const frequency of ["month", "quarter", "year"] as const) {
            let periods;
            try {
              periods = buildReportPeriods({ from, to, frequency, today: options.today, fiscalCalendar: { periods: [], fiscalYearEnd } });
            } catch {
              continue; // more columns than a report allows
            }
            const base = { accounts: books.accounts, entries: books.entries, lines: books.lines, basis, filter, periods };
            const where = `${label} ${fiscalYearEnd} ${basis} ${JSON.stringify(filter)} ${from}..${to} ${frequency}`;
            assert.deepEqual(rollupBooksReport("balance_sheet", base, books.rows, books.dated), buildBalanceSheet(base), `balance sheet: ${where}`);
            assert.deepEqual(rollupBooksReport("operations", base, books.rows, books.dated), buildStatementOfOperations(base), `operations: ${where}`);
            assert.deepEqual(rollupCashFlowReport(base, books.rows, books.ledger.cashRows!, cashEdge, new Set(books.ledger.cashAccountIds)), buildCashFlow(base), `cash flow: ${where}`);
            reportsCompared += 3;
          }
          const trial = { accounts: books.accounts, entries: books.entries, lines: books.lines, basis, filter, from, to };
          assert.deepEqual(rollupTrialBalanceReport(trial, books.rows, books.dated), buildTrialBalanceReport(trial), `trial balance: ${label} ${basis} ${JSON.stringify(filter)} ${from}..${to}`);
          reportsCompared += 1;
        }
      }
    }
  }
  // Comparison columns, budget against actual and the statements by fund.
  const input = (basis: AccountingBasis, filter: ReportLineFilter | null) => ({ accounts: books.accounts, entries: books.entries, lines: books.lines, basis, filter });
  for (const basis of ["accrual", "cash"] as AccountingBasis[]) {
    for (const filter of filters) {
      for (const [from, to] of options.ranges) {
        const current = singlePeriod("current", "Current", from, to);
        const priorEnd = new Date(`${from}T00:00:00Z`);
        priorEnd.setUTCDate(priorEnd.getUTCDate() - 1);
        const priorStart = new Date(priorEnd);
        priorStart.setUTCFullYear(priorStart.getUTCFullYear() - 1);
        const prior = singlePeriod("prior", "Prior", priorStart.toISOString().slice(0, 10), priorEnd.toISOString().slice(0, 10));
        for (const kind of ["balance_sheet", "operations", "cash_flow"] as BooksReportKind[]) {
          assert.deepEqual(storedComparison(kind, { basis, filter }, current, prior, books.ledger), buildComparisonReport(kind, input(basis, filter), current, prior), `comparison ${kind}: ${label} ${basis} ${JSON.stringify(filter)} ${from}..${to}`);
          reportsCompared += 1;
        }
        const ranges: BudgetRange[] = [{ id: "month", label: "Month", start: from, end: from.slice(0, 8) + "28" < to ? from.slice(0, 8) + "28" : to }, { id: "ytd", label: "Year to date", start: from, end: to }];
        for (const groupBy of ["none", "program", "fund"] as const) {
          const budgetInput = { budgets: books.budgets, fiscalYearEnd: "03-31", ranges, annual: { start: from, end: to, label: "Year" }, groupBy, names: { funds: new Map(books.funds.map((fund) => [String(fund._id), fund.name])) } };
          assert.deepEqual(storedBudgetVsActual({ ...budgetInput, basis, filter }, books.ledger), buildBudgetVsActual({ ...input(basis, filter), ...budgetInput }), `budget ${groupBy}: ${label} ${basis} ${JSON.stringify(filter)} ${from}..${to}`);
          reportsCompared += 1;
        }
      }
    }
    for (const [from, to] of options.ranges) {
      for (const kind of ["operations", "position", "changes", "functional"] as FundStatementKind[]) {
        for (const mode of ["class", "fund"] as const) {
          assert.deepEqual(storedFundStatement(kind, { basis, funds: books.funds, mode, from, to }, books.ledger), buildFundStatement(kind, { ...input(basis, null), funds: books.funds, mode, from, to }), `fund ${kind} ${mode}: ${label} ${basis} ${from}..${to}`);
          reportsCompared += 1;
        }
      }
    }
  }
}

/** Every page of a drill-down, oldest first. */
async function drillAll(h: ReturnType<typeof harness>, args: Parameters<typeof drillLinesPortable>[1]) {
  const pages: Array<ReturnType<typeof reportDrillLines>> = [];
  let through: string | undefined;
  for (let guard = 0; guard < 500; guard += 1) {
    const page = await h.read((ctx) => drillLinesPortable(ctx, { ...args, ...(through ? { through } : {}) }));
    assert.ok(page.available, "the drill-down reads the stored lines");
    pages.unshift(page.lines);
    if (!page.nextThrough) return pages.flat();
    through = page.nextThrough;
  }
  throw new Error("The drill-down never finished.");
}

/** The server reports with the stored totals in use, and with them switched off, against the line-by-line builds. */
async function compareServerReports(h: ReturnType<typeof harness>, db: MemoryDb, societyId: string, label: string, fiscalYears: string[], options: { from: string; to: string; asOf: string; funds: string[]; programs: string[] }) {
  const state = (await stateOf(db, societyId))!;
  assert.equal(state.phase, "ready", `${label}: the stored balances are ready`);
  const books = await booksOf(db, societyId);
  const filters = filtersFor(options.funds.slice(0, 1), options.programs.slice(0, 1));
  const run = () => h.read(async (ctx) => {
    const out: Record<string, unknown> = {};
    for (const fiscalYear of [undefined, ...fiscalYears]) {
      out[`trial:${fiscalYear ?? "all"}`] = await trialBalancePortable(ctx, { societyId, fiscalYear });
      out[`funds:${fiscalYear ?? "all"}`] = await restrictedFundBalancesPortable(ctx, { societyId, fiscalYear });
    }
    out.chart = await chartOfAccountsRegisterPortable(ctx, { societyId });
    for (const report of ["balance_sheet", "operations", "cash_flow"]) {
      for (const basis of ["accrual", "cash"]) {
        for (const frequency of ["month", "quarter", "year"]) {
          out[`${report}:${basis}:${frequency}`] = await booksReportPortable(ctx, { societyId, report, from: options.from, to: options.to, frequency, basis, asOf: options.asOf });
          out[`${report}:${basis}:${frequency}:unrestricted`] = await booksReportPortable(ctx, { societyId, report, from: options.from, to: options.to, frequency, basis, asOf: options.asOf, filter: { fund: "unrestricted" } });
        }
      }
    }
    return out;
  });
  const withRollup = await run();
  await db.patch(String(state._id), { phase: "mismatch" });
  const withoutRollup = await run();
  await db.patch(String(state._id), { phase: "ready" });
  for (const key of Object.keys(withoutRollup)) assert.deepEqual(withRollup[key], withoutRollup[key], `${label}: server ${key} is the same with and without the stored totals`);
  reportsCompared += Object.keys(withoutRollup).length;

  // The Reports page's queries against the same reports built from every line (as the page built them before).
  const calendar = await h.read(async (ctx) => {
    const [periods, society] = await Promise.all([ctx.db.query("accountingFiscalPeriods").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(500), ctx.db.get(societyId)]);
    return { periods: periods.map((row) => ({ fiscalYear: row.fiscalYear as string | undefined, startDate: String(row.startDate), endDate: String(row.endDate) })), fiscalYearEnd: typeof society?.fiscalYearEnd === "string" ? society.fiscalYearEnd : null };
  });
  for (const basis of ["accrual", "cash"] as AccountingBasis[]) {
    for (const filter of filters) {
      const filterArg = filter ? { ...(filter.fund ? { fund: filter.fund } : {}), ...(filter.dimensions ? { dimensions: filter.dimensions } : {}) } : undefined;
      for (const report of ["balance_sheet", "operations", "cash_flow"] as BooksReportKind[]) {
        for (const frequency of ["month", "quarter", "year"] as const) {
          const served = await h.read((ctx) => statementPortable(ctx, { societyId, report, from: options.from, to: options.to, frequency, basis, asOf: options.asOf, filter: filterArg }));
          assert.ok(served.available && "report" in served, `${label}: the statement is served (${report})`);
          const periods = buildReportPeriods({ from: options.from, to: options.to, frequency, today: options.asOf, fiscalCalendar: calendar });
          assert.deepEqual(served.report, buildBooksReport(report, { ...books, basis, filter, periods }), `${label}: storedReports:statement ${report} ${basis} ${frequency} ${JSON.stringify(filter)}`);
          reportsCompared += 1;
        }
        const compare = { current: { start: "2025-04-01", end: "2026-03-31", label: "This year" }, prior: { start: "2024-04-01", end: "2025-03-31", label: "Last year" } };
        const comparison = await h.read((ctx) => statementPortable(ctx, { societyId, report, from: options.from, to: options.to, frequency: "month", basis, asOf: options.asOf, filter: filterArg, compare }));
        assert.ok(comparison.available && "comparison" in comparison, `${label}: the comparison is served`);
        assert.deepEqual(comparison.comparison, buildComparisonReport(report, { ...books, basis, filter }, singlePeriod("current", compare.current.label, compare.current.start, compare.current.end), singlePeriod("prior", compare.prior.label, compare.prior.start, compare.prior.end)), `${label}: storedReports:statement comparison ${report} ${basis}`);
        reportsCompared += 1;
      }
      const trial = await h.read((ctx) => trialBalanceReportPortable(ctx, { societyId, from: "2024-02-15", to: options.asOf, basis, filter: filterArg }));
      assert.ok(trial.available);
      assert.deepEqual(trial.report, buildTrialBalanceReport({ ...books, basis, filter, from: "2024-02-15", to: options.asOf }), `${label}: storedReports:trialBalance ${basis}`);
      const ranges: BudgetRange[] = [{ id: "month", label: "Month", start: "2025-06-01", end: "2025-06-30" }, { id: "ytd", label: "Year to date", start: "2025-04-01", end: "2025-06-30" }];
      const budget = await h.read((ctx) => budgetVsActualPortable(ctx, { societyId, ranges, annual: { start: "2025-04-01", end: "2026-03-31", label: "2026" }, groupBy: "fund", basis, filter: filterArg }));
      assert.ok(budget.available);
      assert.deepEqual(budget.report, buildBudgetVsActual({ ...books, basis, filter, budgets: books.budgets, fiscalYearEnd: calendar.fiscalYearEnd, ranges, annual: { start: "2025-04-01", end: "2026-03-31", label: "2026" }, groupBy: "fund", names: { funds: new Map(books.funds.map((fund) => [String(fund._id), fund.name])) } }), `${label}: storedReports:budgetVsActual ${basis}`);
      reportsCompared += 2;
    }
    for (const kind of ["operations", "position", "changes", "functional"] as FundStatementKind[]) {
      const served = await h.read((ctx) => fundStatementPortable(ctx, { societyId, kind, mode: "fund", from: "2025-04-15", to: options.asOf, basis }));
      assert.ok(served.available);
      assert.deepEqual(served.statement, buildFundStatement(kind, { ...books, basis, funds: books.funds, mode: "fund", from: "2025-04-15", to: options.asOf }), `${label}: storedReports:fundStatement ${kind} ${basis}`);
      reportsCompared += 1;
    }
    // The paged drill-down equals the drill-down over every line.
    const cashAccounts = cashAccountIdsOf(books.accounts);
    const anAccount = books.accounts.find((account) => account.accountType === "Expense")!;
    const targets: Array<{ accountIds: string[]; scope: "balance" | "period" | "cash"; from?: string }> = [
      { accountIds: [cashAccounts[0]], scope: "balance" },
      { accountIds: books.accounts.filter((account) => account.accountType === "Income").map((account) => String(account._id)), scope: "period", from: "2024-03-01" },
      { accountIds: [String(anAccount._id)], scope: "cash", from: "2023-01-01" },
    ];
    for (const target of targets) {
      const currency = "CAD";
      const all = await drillAll(h, { societyId, accountIds: target.accountIds, scope: target.scope, from: target.from, to: options.asOf, basis, currency });
      const expected = reportDrillLines({ ...books, basis, currency, accountIds: target.accountIds, scope: target.scope, start: target.from ?? null, end: options.asOf });
      const order = (rows: typeof all) => [...rows].sort((a, b) => a.entry.date.localeCompare(b.entry.date) || a.journalEntryId.localeCompare(b.journalEntryId) || a.lineOrder - b.lineOrder || a._id.localeCompare(b._id));
      assert.deepEqual(order(all), order(expected), `${label}: drill-down ${target.scope} ${basis}`);
      reportsCompared += 1;
    }
    // The general ledger: opening and closing balances identical under every filter.
    const counterpartyNames = new Map((await db.query("accountingCounterparties").collect()).filter((row) => row.societyId === societyId).map((row) => [String(row._id), String(row.name)]));
    const archivedAccountIds = new Set(books.accounts.filter((account) => account.archivedAtISO).map((account) => String(account._id)));
    const ledgerCases: Array<{ from: string; to: string; accountIds?: string[]; sources?: Array<"manual" | "invoice" | "bill" | "payroll" | "bank" | "other">; minAmountCents?: number; maxAmountCents?: number; filter?: ReportLineFilter | null }> = [
      { from: "2025-04-01", to: "2025-06-30" },
      { from: "2024-02-15", to: "2025-11-20", accountIds: [cashAccounts[0]] },
      { from: "2025-01-10", to: "2025-03-05", accountIds: books.accounts.filter((account) => account.accountType === "Expense").slice(0, 2).map((account) => String(account._id)), filter: filters[filters.length - 1] },
      { from: "2023-01-01", to: options.asOf, sources: ["manual", "payroll"], minAmountCents: 1_000, maxAmountCents: 250_000 },
      ...filters.slice(1).map((filter) => ({ from: "2025-07-15", to: "2025-09-30", filter })),
    ];
    for (const ledgerCase of ledgerCases) {
      const filterArg = ledgerCase.filter ? { ...(ledgerCase.filter.fund ? { fund: ledgerCase.filter.fund } : {}), ...(ledgerCase.filter.dimensions ? { dimensions: ledgerCase.filter.dimensions } : {}) } : undefined;
      const served = await h.read((ctx) => generalLedgerPortable(ctx, { societyId, from: ledgerCase.from, to: ledgerCase.to, basis, accountIds: ledgerCase.accountIds, sources: ledgerCase.sources, minAmountCents: ledgerCase.minAmountCents, maxAmountCents: ledgerCase.maxAmountCents, filter: filterArg }));
      assert.ok(served.available, `${label}: the general ledger is served`);
      const expected = buildGroupedGeneralLedger({ ...books, basis, filter: ledgerCase.filter ?? null, from: ledgerCase.from, to: ledgerCase.to, accountIds: ledgerCase.accountIds, sources: ledgerCase.sources, minAmountCents: ledgerCase.minAmountCents, maxAmountCents: ledgerCase.maxAmountCents, counterpartyNames, archivedAccountIds });
      assert.deepEqual(served.report, expected, `${label}: storedReports:generalLedger ${basis} ${JSON.stringify(ledgerCase)}`);
      reportsCompared += 1;
    }
    // The board report's and overview's own figures (cash by account, fund movement, restricted
    // funds, revenue and expenses, assets, notable entries) and its one-column statements: the
    // same from the stored totals as from every line, as the board report and overview built them.
    const figureCases = [
      { from: "2025-04-01", to: "2026-03-31", asOf: options.asOf },
      { from: "2025-04-15", to: "2025-06-20", asOf: "2025-06-20" },
      { from: "2024-01-01", to: "2024-12-31", asOf: "2024-12-31" },
      { from: "2026-01-01", to: options.asOf, asOf: options.asOf },
      { from: "2023-02-10", to: "2026-11-15", asOf: "2026-02-28" },
    ];
    for (const figureCase of figureCases) {
      const served = await h.read((ctx) => ledgerFiguresPortable(ctx, { societyId, ...figureCase, basis, notable: true }));
      assert.ok(served.available, `${label}: the ledger figures are served`);
      const input = { accounts: books.accounts, entries: books.entries, lines: books.lines, basis };
      const expected = ledgerFiguresOf(input, { funds: books.funds, ...figureCase });
      // As the board report and overview built them before (shared/boardReport.ts over every line).
      assert.deepEqual(expected.cash, cashPositionByAccount(input, figureCase.from, figureCase.to));
      assert.deepEqual(expected.funds, fundMovement({ ...input, funds: books.funds, from: figureCase.from, to: figureCase.to }));
      assert.deepEqual(expected.restricted, restrictedFundNetAssets({ ...input, funds: books.funds, asOf: figureCase.asOf }));
      assert.deepEqual(expected.totals, ledgerTotalsForWindow(input, { start: figureCase.from, end: figureCase.to }));
      assert.equal(expected.assetsCents, ledgerAssetsToDate(input, figureCase.asOf));
      assert.deepEqual(served.figures, expected, `${label}: storedReports:ledgerFigures ${basis} ${JSON.stringify(figureCase)}`);
      assert.deepEqual(served.notable, notableEntries(input, figureCase.from, figureCase.to), `${label}: notable entries ${basis} ${JSON.stringify(figureCase)}`);
      figuresSeen.notable += served.notable?.length ?? 0;
      figuresSeen.cash += expected.cash.rows.length;
      figuresSeen.funds += expected.funds.rows.length;
      figuresSeen.restricted += expected.restricted.rows.length;
      // The board report's one-column statements (`period`).
      for (const report of ["operations", "balance_sheet"] as BooksReportKind[]) {
        const one = await h.read((ctx) => statementPortable(ctx, { societyId, report, from: figureCase.from, to: figureCase.to, frequency: "month", basis, period: { start: figureCase.from, end: figureCase.to, label: "The period" } }));
        assert.ok(one.available && "report" in one);
        assert.deepEqual(one.report, buildBooksReport(report, { ...books, basis, periods: [singlePeriod("current", "The period", figureCase.from, figureCase.to)] }), `${label}: one-column ${report} ${basis}`);
      }
      reportsCompared += 4;
    }
    // A board report budget (one range, no annual budget, as the board asks for it).
    const boardRanges: BudgetRange[] = [{ id: "range", label: "The period", start: "2025-04-15", end: "2025-09-30" }];
    const boardBudget = await h.read((ctx) => budgetVsActualPortable(ctx, { societyId, ranges: boardRanges, groupBy: "none", basis }));
    assert.ok(boardBudget.available);
    assert.deepEqual(boardBudget.report, buildBudgetVsActual({ ...books, basis, budgets: books.budgets, fiscalYearEnd: calendar.fiscalYearEnd, ranges: boardRanges }), `${label}: board budget ${basis}`);
    reportsCompared += 1;
  }
}

/* ------------------------------------------------------------ 1. a generated ledger */

{
  const db = new MemoryDb({ seed: {} });
  const h = harness(db, portableTestPrincipal);
  const ids = await h.mutate(async (ctx) => {
    const societyId = await ctx.db.insert("societies", { name: "Rollup Co", fiscalYearEnd: "03-31" });
    await seedPortableTestMembership(ctx, societyId);
    const connectionId = await ctx.db.insert("financialConnections", { societyId, provider: "societyer", status: "connected", accountLabel: "Ledger", syncMode: "internal", connectedAtISO: "2026-01-01T00:00:00.000Z", demo: false });
    const account = (code: string, name: string, accountType: string, extra: Record<string, unknown> = {}) =>
      ctx.db.insert("financialAccounts", { societyId, connectionId, externalId: `societyer:${code}`, code, name, currency: "CAD", accountType, balanceCents: 0, isRestricted: false, ...extra });
    const accounts = [
      await account("1000", "Chequing", "Bank"),
      await account("1010", "Savings", "Bank"),
      await account("1100", "Receivables", "Asset", { subtype: "receivable" }),
      await account("1500", "Equipment", "Asset", { subtype: "fixed_asset" }),
      await account("2000", "Payables", "Liability"),
      await account("2100", "Visa", "Credit"),
      await account("2500", "Loan", "Liability", { statementSubtype: "long_term_debt" }),
      await account("3000", "Net assets", "Equity"),
      await account("4000", "Donations", "Income"),
      await account("4100", "Grants", "Income"),
      await account("5000", "Supplies", "Expense"),
      await account("5100", "Wages", "Expense"),
      await account("5200", "Rent", "Expense"),
      await account("9000", "US dollar account", "Bank", { currency: "USD" }),
      // Cash by a confirmed subtype, and by the old guess on a free-text one.
      await account("1050", "Petty cash", "Asset", { statementSubtype: "cash" }),
      await account("1060", "Cash float", "Asset", { subtype: "cash float" }),
    ];
    // Accounts merged away later (lines moved, then the account deleted).
    const mergeAway = [await account("1001", "Old chequing", "Bank"), await account("5001", "Old supplies", "Expense")];
    const fund = (name: string) => ctx.db.insert("fundRestrictions", { societyId, name, purpose: name, status: "active", fundClass: "externally_restricted", createdAtISO: "2026-01-01T00:00:00.000Z", updatedAtISO: "2026-01-01T00:00:00.000Z" });
    const funds = [await fund("Youth fund"), await fund("Building fund")];
    await ctx.db.insert("accountingFiscalPeriods", { societyId, fiscalYear: "2025-2026", periodLabel: "FY 2025-2026", startDate: "2025-04-01", endDate: "2026-03-31", status: "open", createdAtISO: "2026-01-01T00:00:00.000Z", updatedAtISO: "2026-01-01T00:00:00.000Z" });
    const budget = (fiscalYear: string, accountId: string, plannedCents: number, extra: Record<string, unknown> = {}) =>
      ctx.db.insert("budgets", { societyId, fiscalYear, category: "Budget", accountId, plannedCents, currency: "CAD", createdAtISO: "2026-01-01T00:00:00.000Z", updatedAtISO: "2026-01-01T00:00:00.000Z", ...extra });
    await budget("2026", String(accounts[8]), 5_000_000, { programCode: "Youth" });
    await budget("2026", String(accounts[10]), 1_200_000, { fundRestrictionId: funds[0] });
    await budget("2026", String(accounts[11]), 3_000_000);
    return { societyId, accounts: accounts.map(String), mergeAway: mergeAway.map(String), funds: funds.map(String) };
  });
  const { societyId: S, funds } = ids;
  const accounts = [...ids.accounts, ...ids.mergeAway];
  const programs = ["Youth", " Arts ", "Unallocated"];
  const sources = ["manual", "manual", "manual", "invoice", "bill_cash_basis", "opening_balance", "year_end_close", "payroll", "financialTransactionBackfill", INTERFUND_TRANSFER_SOURCE, "closing"];
  const bases = [undefined, undefined, "accrual-only", "cash-only", "both"];
  const randomDate = () => {
    const day = Math.floor(random() * (4 * 365));
    return new Date(Date.UTC(2023, 0, 1 + day)).toISOString().slice(0, 10);
  };
  const lineDoc = (societyId: string, journalEntryId: string, lineOrder: number, side: "debit" | "credit", amountCents: number) => ({
    societyId,
    journalEntryId,
    accountId: pick(accounts),
    lineOrder,
    amountCents,
    side,
    ...(chance(0.3) ? { fundRestrictionId: pick(funds) } : {}),
    ...(chance(0.35) ? { programCode: pick(programs) } : {}),
    createdAtISO: "2026-01-01T00:00:00.000Z",
    updatedAtISO: "2026-01-01T00:00:00.000Z",
  });

  const createEntry = () => h.mutate(async (ctx) => {
    const source = pick(sources);
    const basis = pick(bases);
    const entryId = await ctx.db.insert("journalEntries", {
      societyId: S, date: randomDate(), memo: "Generated", source, status: chance(0.85) ? "posted" : "draft",
      ...(basis ? { basis } : {}), createdAtISO: "2026-01-01T00:00:00.000Z", updatedAtISO: "2026-01-01T00:00:00.000Z",
    });
    const count = 2 + Math.floor(random() * 3);
    const amount = 100 + Math.floor(random() * 500_000);
    for (let index = 0; index < count; index++) await ctx.db.insert("journalLines", lineDoc(S, entryId, index, index % 2 === 0 ? "debit" : "credit", index < 2 ? amount : Math.floor(random() * 20_000)));
    return entryId;
  });

  const someLine = async () => pick((await db.query("journalLines").collect()).filter((row) => row.societyId === S));
  const someEntry = async (status?: string) => {
    const entries = (await db.query("journalEntries").collect()).filter((row) => row.societyId === S && (!status || row.status === status));
    return entries.length ? pick(entries) : null;
  };

  // Reclassifications that never change which accounts are cash accounts (their attribution is read with the report).
  const reclassify = async () => {
    const choices: Array<[string, Record<string, unknown>]> = [
      [ids.accounts[2], { statementSubtype: pick(["accounts_receivable", "short_term_investments", undefined]) }],
      [ids.accounts[3], { cashFlowClass: pick(["operating", "investing", "financing", undefined]) }],
      [ids.accounts[6], { statementSubtype: pick(["long_term_debt", "current_debt"]) }],
      [ids.accounts[4], { cashFlowClass: pick(["financing", undefined]) }],
      [ids.accounts[11], { parentAccountId: pick([ids.accounts[10], undefined]) }],
      [ids.accounts[1], { parentAccountId: pick([ids.accounts[0], undefined]), cashFlowClass: pick(["investing", undefined]) }],
    ];
    const [id, patch] = pick(choices);
    await h.mutate((ctx) => ctx.db.patch(id, patch));
  };

  const operations: Array<[string, () => Promise<unknown>]> = [
    ["create", createEntry],
    ["create", createEntry],
    ["create through the journal form", () => h.mutate((ctx) => upsertJournalEntryPortable(ctx, {
      societyId: S, date: randomDate(), memo: "Manual", source: "manual", status: "posted", allowClosedPeriodAdjustment: true,
      lines: [{ accountId: accounts[10], amountCents: 12_345, side: "debit", fundRestrictionId: funds[0], programCode: "Youth" }, { accountId: accounts[0], amountCents: 12_345, side: "credit" }],
    }))],
    ["edit an amount", async () => { const line = await someLine(); if (line) await h.mutate((ctx) => ctx.db.patch(String(line._id), { amountCents: Math.floor(random() * 300_000), side: pick(["debit", "credit"]) })); }],
    ["move a line to another account (merge)", async () => { const line = await someLine(); if (line) await h.mutate((ctx) => ctx.db.patch(String(line._id), { accountId: pick(accounts) })); }],
    ["recode fund and program", async () => { const line = await someLine(); if (line) await h.mutate((ctx) => ctx.db.patch(String(line._id), { fundRestrictionId: chance(0.5) ? pick(funds) : undefined, programCode: chance(0.5) ? pick(programs) : undefined })); }],
    ["re-date an entry", async () => { const entry = await someEntry(); if (entry) await h.mutate((ctx) => ctx.db.patch(String(entry._id), { date: randomDate() })); }],
    ["change an entry's source", async () => { const entry = await someEntry(); if (entry) await h.mutate((ctx) => ctx.db.patch(String(entry._id), { source: pick(sources) })); }],
    ["post a draft", async () => { const entry = await someEntry("draft"); if (entry) await h.mutate((ctx) => ctx.db.patch(String(entry._id), { status: "posted" })); }],
    ["void", async () => { const entry = await someEntry("posted"); if (entry) await h.mutate((ctx) => ctx.db.patch(String(entry._id), { status: "void", voidedAtISO: "2026-06-01T00:00:00.000Z" })); }],
    ["change basis", async () => { const entry = await someEntry(); if (entry) await h.mutate((ctx) => ctx.db.patch(String(entry._id), { basis: pick(["both", "accrual-only", "cash-only"]) })); }],
    ["reverse", async () => {
      const entry = (await db.query("journalEntries").collect()).find((row) => row.societyId === S && row.status === "posted" && row.source === "manual" && !row.reversedByEntryId && !row.reversesEntryId);
      if (entry) await h.mutate((ctx) => reverseJournalEntryPortable(ctx, { id: String(entry._id), date: randomDate(), reason: "Generated reversal" })).catch(() => undefined);
    }],
    ["replace a line", async () => { const line = await someLine(); if (line) await h.mutate(async (ctx) => { const { _id, _creationTime, entityId, ...rest } = line; void _creationTime; void entityId; await ctx.db.replace(String(_id), { ...rest, amountCents: 777, side: "credit", accountId: pick(accounts) }); }); }],
    ["delete a line", async () => { const line = await someLine(); if (line) await h.mutate((ctx) => ctx.db.delete(String(line._id))); }],
    ["delete an entry and its lines", async () => {
      const entry = await someEntry();
      if (!entry) return;
      await h.mutate(async (ctx) => {
        for (const line of (await ctx.db.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", String(entry._id))).collect())) await ctx.db.delete(String(line._id));
        await ctx.db.delete(String(entry._id));
      });
    }],
    ["delete an entry, leaving its lines", async () => { const entry = await someEntry(); if (entry && chance(0.3)) await h.mutate((ctx) => ctx.db.delete(String(entry._id))); }],
    ["move a line to another entry", async () => { const [line, entry] = [await someLine(), await someEntry()]; if (line && entry) await h.mutate((ctx) => ctx.db.patch(String(line._id), { journalEntryId: String(entry._id) })); }],
    ["several lines of one entry in one mutation", async () => {
      const entry = await someEntry();
      if (!entry) return;
      await h.mutate(async (ctx) => {
        const lines = await ctx.db.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", String(entry._id))).collect();
        for (const line of lines) await ctx.db.patch(String(line._id), { accountId: pick(accounts) });
        await ctx.db.insert("journalLines", lineDoc(S, String(entry._id), lines.length, "debit", 500));
        await ctx.db.patch(String(entry._id), { date: randomDate(), source: pick(sources) });
      });
    }],
    ["reclassify an account", reclassify],
  ];
  const randomOps = async (count: number) => {
    for (let index = 0; index < count; index++) await pick(operations)[1]();
  };

  // Before the stored totals exist: lines are only stamped.
  for (let index = 0; index < 700; index++) await createEntry();
  await randomOps(300);
  assert.equal((await db.query("ledgerBalances").collect()).length, 0, "nothing is stored before a build");
  assert.equal((await db.query("ledgerCashFlows").collect()).length, 0, "no cash movements are stored before a build");
  const unstamped = (await db.query("journalLines").collect()).filter((line) => line.entryStatus === undefined).length;
  assert.equal(unstamped, 0, "lines written through the writer carry their entry's date, status and basis");
  // Lines written before the copy existed (as on a live workspace): strip some stamps.
  for (const line of (await db.query("journalLines").collect()).slice(0, 400)) await db.patch(String(line._id), { entryDate: undefined, entryStatus: undefined, entryBasis: undefined });

  // The first visit of someone who may write starts the build (once).
  let step = await h.mutate((ctx) => startBuildPortable(ctx, { societyId: S, maxSteps: 1 }));
  let guard = 0;
  while (step.more && step.state.phase !== "verifying") {
    await randomOps(4);
    step = await h.mutate((ctx) => continuePortable(ctx, { societyId: S, maxSteps: 1 }));
    assert.ok((guard += 1) < 500, "the build finishes");
  }
  // The check, without writes, finds nothing.
  step = await h.mutate((ctx) => continuePortable(ctx, { societyId: S }));
  assert.equal(step.state.phase, "ready", `the first build checks out: ${JSON.stringify(step.state)}`);
  assert.equal(step.state.cashFlow, "ready", "the cash movements check out too");
  let generation = Number((await stateOf(db, S))!.generation);
  await assertStoredEqualsRecount(db, S, generation, "after the first build");

  // The writer keeps the totals while the books change.
  for (let index = 0; index < 600; index++) await createEntry();
  await randomOps(500);
  await assertStoredEqualsRecount(db, S, generation, "after more writes");

  // A second build (re-run) with writes between its steps, then the check.
  step = await h.mutate((ctx) => startBuildPortable(ctx, { societyId: S, maxSteps: 1 }));
  guard = 0;
  while (step.more && step.state.phase !== "verifying") {
    await randomOps(3);
    step = await h.mutate((ctx) => continuePortable(ctx, { societyId: S, maxSteps: 1 }));
    assert.ok((guard += 1) < 500, "the rebuild finishes");
  }
  step = await h.mutate((ctx) => continuePortable(ctx, { societyId: S }));
  if (step.state.phase !== "ready") console.log(JSON.stringify(await stateOf(db, S), null, 1).slice(0, 3000));
  assert.equal(step.state.phase, "ready", "the rebuild checks out");
  const states = await db.query("ledgerRollupStates").collect();
  assert.equal(states.length, 1, "one state row per workspace");
  assert.ok(Number(states[0].generation) > generation, "a rebuild writes a new generation");
  generation = Number(states[0].generation);
  assert.ok((await db.query("ledgerBalances").collect()).every((row) => row.generation === generation), "the previous build's rows and the check's rows are gone");
  assert.ok((await db.query("ledgerCashFlows").collect()).every((row) => row.generation === generation), "the previous build's cash rows and the check's are gone");
  await assertStoredEqualsRecount(db, S, generation, "after the rebuild");
  await randomOps(200);
  await assertStoredEqualsRecount(db, S, generation, "after the rebuild and more writes");

  // A check that finds a difference keeps the reports on the lines.
  const victim = (await db.query("ledgerBalances").collect()).find((row) => row.status === "posted")!;
  await db.patch(String(victim._id), { debitCents: Number(victim.debitCents) + 1 });
  step = await h.mutate((ctx) => startVerifyPortable(ctx, { societyId: S }));
  assert.equal(step.state.phase, "mismatch", "a changed row fails the check");
  assert.equal(step.state.differenceCount, 1);
  await db.patch(String(victim._id), { debitCents: Number(victim.debitCents) });
  // A changed cash row keeps only the cash flow statement on the lines.
  const cashVictim = (await db.query("ledgerCashFlows").collect())[0];
  await db.patch(String(cashVictim._id), { creditCents: Number(cashVictim.creditCents) + 1 });
  step = await h.mutate((ctx) => startVerifyPortable(ctx, { societyId: S }));
  assert.equal(step.state.phase, "ready", "the balances still check out");
  assert.equal(step.state.cashFlow, "mismatch", "a changed cash row fails the cash check");
  const refused = await h.read((ctx) => statementPortable(ctx, { societyId: S, report: "cash_flow", from: "2025-04-01", to: "2026-03-31", frequency: "month", asOf: "2026-08-17" }));
  assert.deepEqual(refused, { available: false, reason: "cash_flow" }, "the cash flow statement reads the lines after a cash difference");
  await db.patch(String(cashVictim._id), { creditCents: Number(cashVictim.creditCents) });
  step = await h.mutate((ctx) => startVerifyPortable(ctx, { societyId: S }));
  assert.equal(step.state.phase, "ready");
  assert.equal(step.state.cashFlow, "ready");
  assert.equal((await h.read((ctx) => statusPortable(ctx, { societyId: S }))).ready, true);

  const lineTotal = (await db.query("journalLines").collect()).length;
  assert.ok(lineTotal >= 3000, `several thousand lines (${lineTotal})`);
  const ranges: Array<[string, string]> = [["2023-01-01", "2026-12-31"], ["2024-02-15", "2025-11-20"], ["2025-04-01", "2026-03-31"], ["2026-06-10", "2026-06-20"]];
  compareReports(await booksOf(db, S), "generated", { funds, programs: ["Youth", "Arts", "Unallocated"], today: "2026-08-17", ranges });
  await h.mutate((ctx) => updateBooksSettingsPortable(ctx, { societyId: S, accountingBasis: "cash" }));
  await compareServerReports(h, db, S, "generated (cash books)", ["2024-2025", "2025-2026"], { from: "2023-04-01", to: "2026-11-15", asOf: "2026-08-17", funds, programs: ["Youth"] });
  await h.mutate((ctx) => updateBooksSettingsPortable(ctx, { societyId: S, accountingBasis: "accrual" }));
  await compareServerReports(h, db, S, "generated (accrual books)", ["2024-2025", "2025-2026"], { from: "2023-04-01", to: "2026-11-15", asOf: "2026-08-17", funds, programs: ["Youth"] });

  // Account merges: every line moved to the surviving account, then the old account deleted.
  for (const [from, into] of [[ids.mergeAway[0], ids.accounts[0]], [ids.mergeAway[1], ids.accounts[10]]]) {
    await h.mutate(async (ctx) => {
      for (const line of await ctx.db.query("journalLines").withIndex("by_account", (q) => q.eq("accountId", from)).collect()) await ctx.db.patch(String(line._id), { accountId: into });
      await ctx.db.delete(from);
    });
    accounts.splice(accounts.indexOf(from), 1);
  }
  assert.equal((await stateOf(db, S))!.cashFlowStale, false, "merging into an account of the same kind keeps the cash movements");
  // A new cash account (no lines yet) joins the build's cash accounts, then gets lines.
  const till = await h.mutate((ctx) => ctx.db.insert("financialAccounts", { societyId: S, connectionId: (ids as { societyId: string }).societyId, externalId: "societyer:1070", code: "1070", name: "Till", currency: "CAD", accountType: "Asset", statementSubtype: "cash", balanceCents: 0, isRestricted: false }));
  assert.ok(((await stateOf(db, S))!.cashAccountIds as string[]).includes(String(till)), "a new cash account joins the set");
  accounts.push(String(till));
  await randomOps(150);
  await assertStoredEqualsRecount(db, S, generation, "after merges and a new cash account");
  compareReports(await booksOf(db, S), "after merges", { funds, programs: ["Youth"], today: "2026-08-17", ranges: [ranges[1], ranges[3]] });
  await compareServerReports(h, db, S, "after merges", ["2025-2026"], { from: "2023-04-01", to: "2026-11-15", asOf: "2026-08-17", funds, programs: ["Youth"] });

  // An account with lines becomes a cash account: the cash movements go stale and the statement reads the lines.
  await h.mutate((ctx) => ctx.db.patch(ids.accounts[3], { statementSubtype: "cash" }));
  assert.equal((await stateOf(db, S))!.cashFlowStale, true, "a cash account with lines makes the cash movements stale");
  assert.equal((await h.read((ctx) => statusPortable(ctx, { societyId: S }))).cashFlow, "stale");
  const stale = await h.read((ctx) => statementPortable(ctx, { societyId: S, report: "cash_flow", from: "2025-04-01", to: "2026-03-31", frequency: "month", asOf: "2026-08-17" }));
  assert.deepEqual(stale, { available: false, reason: "cash_flow" }, "stale cash movements are not served");
  await randomOps(60);
  // And one stops being a cash account; then a rebuild brings the cash movements back.
  await h.mutate((ctx) => ctx.db.patch(ids.accounts[15], { statementSubtype: "other_current_assets" }));
  assert.ok((await h.mutate((ctx) => ensureBuiltPortable(ctx, { societyId: S }))).started === false, "a stale workspace waits for someone to build again");
  step = await h.mutate((ctx) => startBuildPortable(ctx, { societyId: S }));
  assert.equal(step.state.phase, "ready");
  assert.equal(step.state.cashFlow, "ready", "the rebuild attributes with the new cash accounts");
  generation = Number((await stateOf(db, S))!.generation);
  await assertStoredEqualsRecount(db, S, generation, "after cash accounts changed and a rebuild");
  compareReports(await booksOf(db, S), "after cash accounts changed", { funds, programs: ["Youth"], today: "2026-08-17", ranges: [ranges[0], ranges[2]] });
  await compareServerReports(h, db, S, "after cash accounts changed", ["2025-2026"], { from: "2023-04-01", to: "2026-11-15", asOf: "2026-08-17", funds, programs: ["Youth"] });

  // A cash account changed some way the writer did not see: the reports notice and read the lines.
  await db.patch(ids.accounts[2], { statementSubtype: "cash" });
  const unseen = await h.read((ctx) => statementPortable(ctx, { societyId: S, report: "cash_flow", from: "2025-04-01", to: "2026-03-31", frequency: "month", asOf: "2026-08-17" }));
  assert.deepEqual(unseen, { available: false, reason: "cash_flow" }, "cash accounts that differ from the build's are never served");
  await db.patch(ids.accounts[2], { statementSubtype: undefined });
  console.log(`✓ generated ledger: ${lineTotal} lines, stored balances and cash movements equal a recount through builds, rebuilds, random writes, merges and cash-account changes`);
}

/* ------------------------------------------------------------ 2. built before cash movements existed */

{
  const db = new MemoryDb({ seed: {} });
  const h = harness(db, portableTestPrincipal);
  const S = await h.mutate(async (ctx) => {
    const societyId = await ctx.db.insert("societies", { name: "Old build", fiscalYearEnd: "12-31" });
    await seedPortableTestMembership(ctx, societyId);
    const bank = await ctx.db.insert("financialAccounts", { societyId, connectionId: societyId, externalId: "b", code: "1000", name: "Bank", currency: "CAD", accountType: "Bank", balanceCents: 0, isRestricted: false });
    const revenue = await ctx.db.insert("financialAccounts", { societyId, connectionId: societyId, externalId: "r", code: "4000", name: "Revenue", currency: "CAD", accountType: "Income", balanceCents: 0, isRestricted: false });
    const entry = await ctx.db.insert("journalEntries", { societyId, date: "2026-02-03", memo: "Sale", source: "manual", status: "posted", createdAtISO: "x", updatedAtISO: "x" });
    await ctx.db.insert("journalLines", { societyId, journalEntryId: entry, accountId: bank, lineOrder: 0, amountCents: 1000, side: "debit", createdAtISO: "x", updatedAtISO: "x" });
    await ctx.db.insert("journalLines", { societyId, journalEntryId: entry, accountId: revenue, lineOrder: 1, amountCents: 1000, side: "credit", createdAtISO: "x", updatedAtISO: "x" });
    return societyId;
  });
  const first = await h.mutate((ctx) => ensureBuiltPortable(ctx, { societyId: S }));
  assert.equal(first.started, true, "the first visit starts the build");
  assert.equal(first.state.phase, "ready", "on this device it runs to the end");
  assert.equal((await h.mutate((ctx) => ensureBuiltPortable(ctx, { societyId: S }))).started, false, "a second visit starts nothing");
  // As a workspace built before the cash movements: no version, no cash rows.
  const state = (await stateOf(db, S))!;
  await db.patch(String(state._id), { cashFlowVersion: undefined, cashAccountIds: undefined, autoBuildVersion: undefined, autoBuildAtISO: undefined });
  for (const row of await db.query("ledgerCashFlows").collect()) await db.delete(String(row._id));
  const status = await h.read((ctx) => statusPortable(ctx, { societyId: S }));
  assert.equal(status.ready, true, "the balances stay in use");
  assert.equal(status.cashFlow, "missing", "the cash movements show as needing a build");
  assert.deepEqual(await h.read((ctx) => statementPortable(ctx, { societyId: S, report: "cash_flow", from: "2026-01-01", to: "2026-12-31", frequency: "month", asOf: "2026-12-04" })), { available: false, reason: "cash_flow" }, "half a roll-up is never served");
  // Writes meanwhile store no cash rows (nothing half-kept).
  await h.mutate(async (ctx) => {
    const entry = await ctx.db.insert("journalEntries", { societyId: S, date: "2026-03-03", memo: "Sale", source: "manual", status: "posted", createdAtISO: "x", updatedAtISO: "x" });
    const accounts = await ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", S)).collect();
    await ctx.db.insert("journalLines", { societyId: S, journalEntryId: entry, accountId: accounts[0]._id, lineOrder: 0, amountCents: 50, side: "debit", createdAtISO: "x", updatedAtISO: "x" });
  });
  assert.equal((await db.query("ledgerCashFlows").collect()).length, 0, "nothing is half kept");
  const again = await h.mutate((ctx) => ensureBuiltPortable(ctx, { societyId: S }));
  assert.equal(again.started, true, "the next visit rebuilds with cash movements, once");
  assert.equal(again.state.cashFlow, "ready");
  assert.equal((await h.mutate((ctx) => ensureBuiltPortable(ctx, { societyId: S }))).started, false);
  console.log("✓ a workspace built before the cash movements reads the lines for cash flow until it is built again, once, on a visit");
}

/* ------------------------------------------------------------ 3. the demo workspace */

{
  const { tables } = await import("../src/lib/staticConvexFixtures");
  const fixture: Record<string, PortableDoc[]> = {};
  for (const [table, rows] of Object.entries(tables as Record<string, PortableDoc[]>)) fixture[table] = JSON.parse(JSON.stringify(rows));
  fixture.users = fixture.users.map((user) => ({ ...user, status: "Active", authIssuer: "https://issuer.test", authSubject: `sub-${user._id}` }));
  const owner = fixture.users.find((user) => user.role === "Owner") ?? fixture.users[0];
  const S = String(owner.societyId);
  const db = new MemoryDb({ seed: fixture });
  const h = harness(db, () => ({ kind: "user", runtime: "test", assurance: "trusted-workspace", subject: `sub-${owner._id}`, issuer: "https://issuer.test", userId: String(owner._id), societyId: S } as PortablePrincipal));
  const step = await h.mutate((ctx) => startBuildPortable(ctx, { societyId: S }));
  assert.equal(step.state.phase, "ready", `the demo builds and checks out: ${JSON.stringify(step.state)}`);
  assert.equal(step.state.cashFlow, "ready");
  const generation = Number((await stateOf(db, S))!.generation);
  await assertStoredEqualsRecount(db, S, generation, "demo");
  const books = await booksOf(db, S);
  assert.ok(books.lines.length > 20, "the demo has journal lines");
  const funds = books.funds.map((fund) => String(fund._id));
  const programs = [...new Set(books.lines.map((line) => String(line.programCode ?? "").trim()).filter(Boolean))].slice(0, 2);
  compareReports(books, "demo", { funds: funds.slice(0, 2), programs, today: "2026-12-04", ranges: [["2024-01-01", "2026-12-31"], ["2025-03-15", "2026-10-20"]] });
  await compareServerReports(h, db, S, "demo", [], { from: "2024-01-01", to: "2026-12-31", asOf: "2026-12-04", funds, programs });
  console.log(`✓ demo workspace: ${books.lines.length} lines`);
}

for (const [kind, count] of Object.entries(figuresSeen)) assert.ok(count > 0, `the board figures compared include ${kind} rows`);
console.log(`ledger roll-up checks passed: ${reportsCompared} reports identical with and without stored totals (board figures compared: ${JSON.stringify(figuresSeen)}).`);
