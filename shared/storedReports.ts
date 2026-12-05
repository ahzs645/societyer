/**
 * Finished reports from the stored roll-ups: the pure part.
 *
 * Each function takes what a server query reads (the stored monthly balances,
 * the stored cash movements, the lines of the months a report's dates cut
 * through, and the few entries whose source a report reads) and builds the
 * report with the same pure function the line-by-line path uses
 * (shared/booksReports.ts, shared/fundStatements.ts, shared/budgetVsActual.ts),
 * over stand-in lines (shared/ledgerRollup.ts rollupReportInput). The results
 * are identical to the reports built from every line; the check
 * (scripts/check-ledger-rollup.ts) compares them over a generated ledger.
 */
import {
  COMPARISON_CURRENT,
  COMPARISON_PRIOR,
  addIsoDays,
  buildBooksReport,
  buildGroupedGeneralLedger,
  buildTrialBalanceReport,
  comparisonOf,
  ledgerSet,
  lineCountOf,
  type AccountingBasis,
  type BooksAccount,
  type BooksEntry,
  type BooksLine,
  type BooksReport,
  type GroupedGeneralLedger,
  type LedgerLineQuery,
  type LedgerSetInput,
  type BooksReportKind,
  type ComparisonReport,
  type ReportLineFilter,
  type ReportPeriod,
  type TrialBalanceReport,
} from "./booksReports";
import { buildBudgetVsActual, type BudgetGroupBy, type BudgetLineRow, type BudgetRange, type BudgetReport } from "./budgetVsActual";
import { buildFundStatement, type FundColumnMode, type FundInfo, type FundStatement, type FundStatementKind } from "./fundStatements";
import { INVALID_MONTH, reportBoundaries, rollupLedgerInput, rollupReportInput, rollupServesFilter, type BalanceRow, type CarvedEntries, type DatedLine } from "./ledgerRollup";
import { rollupCashFlowReport, type CashFlowRow } from "./cashFlowRollup";
import { cashPositionByAccount, fundMovement, ledgerAssetsToDate, ledgerTotalsForWindow, notableEntries, restrictedFundNetAssets, type CashPosition, type LedgerYearTotals, type NotableEntry } from "./boardReport";

/** What the server reads for a stored report. */
export type StoredLedger = {
  accounts: BooksAccount[];
  balanceRows: readonly BalanceRow[];
  /** Null when the stored cash movements can't be used (not built, stale or not checked); else at least the report's months. */
  cashRows: readonly CashFlowRow[] | null;
  /** The cash accounts the cash movements were attributed with (the chart's, when they are used). */
  cashAccountIds: readonly string[];
  /** Posted lines of the months the report's dates cut through. */
  edgeLines: readonly DatedLine[];
  /** Opening-balance entries among the edge lines' entries (the cash flow statement starts cash with them). */
  openingEntryIds: ReadonlySet<string>;
  /** Entries whose source the fund statements and budget read (older closing names, transfers between funds). */
  carved?: CarvedEntries;
};

export type StoredReportBase = { basis: AccountingBasis; currency?: string | null; filter?: ReportLineFilter | null };

/** Why a report can't come from the stored roll-ups (the caller then reads the lines). */
export type NotStoredReason = "not_built" | "filter" | "cash_flow" | "grouping";

/** Whether a statement can be served: the filter is by fund or program only, and the cash flow statement has its cash movements. */
export function statementServed(kind: BooksReportKind, filter: ReportLineFilter | null | undefined, ledger: Pick<StoredLedger, "cashRows">): NotStoredReason | null {
  if (!rollupServesFilter(filter)) return "filter";
  if (kind === "cash_flow" && !ledger.cashRows) return "cash_flow";
  return null;
}

/** One multi-period statement (balance sheet, operations or cash flow) from the stored roll-ups. */
export function storedStatement(kind: BooksReportKind, base: StoredReportBase & { periods: ReportPeriod[] }, ledger: StoredLedger): BooksReport {
  const full = { accounts: ledger.accounts, basis: base.basis, currency: base.currency ?? null, filter: base.filter ?? null, periods: base.periods };
  if (kind === "cash_flow") {
    if (!ledger.cashRows) throw new Error("The stored cash movements aren't ready.");
    return rollupCashFlowReport(full, ledger.balanceRows, ledger.cashRows, { lines: ledger.edgeLines, openingEntryIds: ledger.openingEntryIds }, new Set(ledger.cashAccountIds));
  }
  const { input, postedLineCount } = rollupReportInput(full, ledger.balanceRows, ledger.edgeLines, reportBoundaries(base.periods));
  const report = buildBooksReport(kind, { ...input, periods: base.periods });
  return { ...report, postedLineCount: postedLineCount(input) };
}

/** A statement for `current` beside the same statement for `prior`, from the stored roll-ups. */
export function storedComparison(kind: BooksReportKind, base: StoredReportBase, current: ReportPeriod, prior: ReportPeriod, ledger: StoredLedger): ComparisonReport {
  return comparisonOf(kind, { ...current, id: COMPARISON_CURRENT }, { ...prior, id: COMPARISON_PRIOR }, (period) => storedStatement(kind, { ...base, periods: [period] }, ledger));
}

/** The trial balance for [from, to] from the stored balances. */
export function storedTrialBalance(base: StoredReportBase & { from: string; to: string }, ledger: StoredLedger): TrialBalanceReport {
  const { input, postedLineCount } = rollupReportInput({ ...base, accounts: ledger.accounts }, ledger.balanceRows, ledger.edgeLines, reportBoundaries([{ start: base.from, end: base.to }]));
  const report = buildTrialBalanceReport({ ...input, from: base.from, to: base.to });
  return { ...report, postedLineCount: postedLineCount(input) };
}

/** Every range's first day and the day after its last: the edges a budget comparison's actuals cut through. */
export function rangeBoundaries(ranges: ReadonlyArray<{ start: string; end: string }>) {
  const out = new Set<string>();
  for (const range of ranges) {
    out.add(range.start);
    out.add(addIsoDays(range.end, 1));
  }
  return [...out];
}

/** Budget vs actual from the stored balances (not grouped by grant: lines carry the grant, the balances don't). */
export function storedBudgetVsActual(
  input: StoredReportBase & { budgets: BudgetLineRow[]; fiscalYearEnd: string | null; ranges: BudgetRange[]; annual?: { start: string; end: string; label: string } | null; groupBy?: BudgetGroupBy; names?: { funds?: Map<string, string>; grants?: Map<string, string> } },
  ledger: StoredLedger,
): BudgetReport {
  const { input: ledgerInput } = rollupReportInput({ ...input, accounts: ledger.accounts }, ledger.balanceRows, ledger.edgeLines, rangeBoundaries(input.ranges), ledger.carved);
  return buildBudgetVsActual({ ...input, ...ledgerInput, filter: input.filter ?? null });
}

/** Program codes on any journal line or budget line, as the budget report's program filter lists them. */
export function storedProgramCodes(ledger: Pick<StoredLedger, "balanceRows">, budgets: ReadonlyArray<{ programCode?: unknown }>) {
  const codes = new Set<string>();
  for (const row of ledger.balanceRows) if (row.lineCount > 0 && row.programKey.trim()) codes.add(row.programKey.trim());
  for (const row of budgets) if (typeof row.programCode === "string" && row.programCode.trim()) codes.add(row.programCode.trim());
  return [...codes].sort((a, b) => a.localeCompare(b));
}

/** A statement by fund (operations, financial position, changes in net assets, expenses by function) from the stored balances. */
export function storedFundStatement(kind: FundStatementKind, input: StoredReportBase & { funds: FundInfo[]; mode?: FundColumnMode; from: string; to: string }, ledger: StoredLedger): FundStatement {
  const { input: ledgerInput } = rollupReportInput({ ...input, accounts: ledger.accounts }, ledger.balanceRows, ledger.edgeLines, rangeBoundaries([{ start: input.from, end: input.to }]), ledger.carved);
  return buildFundStatement(kind, { ...ledgerInput, funds: input.funds, mode: input.mode, from: input.from, to: input.to });
}

/* ------------------------------------------------------------ general ledger */

/**
 * The general ledger grouped by account for [from, to] (any filter: the lines
 * shown are real ones). Every month before the one `from` falls in comes
 * from the stored balances (only the opening balances read them); that month
 * through `to` from the real lines and their entries. What the ledger says
 * about the whole ledger (its currency, warnings and the programs offered)
 * comes from the stored balances of every month, as the line-by-line ledger
 * reads every line.
 */
export function storedGeneralLedger(
  input: StoredReportBase & LedgerLineQuery & { from: string; to: string; accountIds?: string[] | null; counterpartyNames?: Map<string, string>; archivedAccountIds?: ReadonlySet<string> },
  ledger: { accounts: BooksAccount[]; balanceRows: readonly BalanceRow[]; rangeLines: readonly BooksLine[]; rangeEntries: readonly BooksEntry[] },
): GroupedGeneralLedger {
  const whole = rollupReportInput({ ...input, accounts: ledger.accounts }, ledger.balanceRows, [], []);
  const facts = ledgerSet(whole.input);
  const firstMonth = input.from.slice(0, 7);
  const before = rollupLedgerInput(ledger.balanceRows.filter((row) => row.month !== INVALID_MONTH && row.month < firstMonth), [], new Set());
  const report = buildGroupedGeneralLedger({
    ...input,
    accounts: ledger.accounts,
    entries: [...before.entries, ...ledger.rangeEntries],
    lines: [...before.lines, ...ledger.rangeLines],
    currency: facts.currency,
    filter: input.filter ?? null,
  });
  return { ...report, warnings: [...facts.warnings], dimensionValues: facts.dimensionValues };
}

/* ------------------------------------------------------------ board and overview figures */

/** The board report's and overview's own figures for a period, from the stored totals or from every line. */
export type LedgerFigures = {
  currency: string;
  /** Each cash account's opening, money in, money out and closing over [from, to]. */
  cash: CashPosition;
  /** Net assets of each fund at the start of `from`, the change and at `to`. */
  funds: ReturnType<typeof fundMovement>;
  /** Net assets of restricted funds as at `asOf`. */
  restricted: ReturnType<typeof restrictedFundNetAssets>;
  /** Revenue, expenses and net from lines dated in [from, to]. */
  totals: LedgerYearTotals;
  /** Asset, bank and credit balances as at `asOf`. */
  assetsCents: number;
  /** Posted lines on this basis and currency, any date (none: the ledger is empty). */
  postedLineCount: number;
};

export type LedgerFiguresRequest = { basis: AccountingBasis; currency?: string | null; funds: readonly FundInfo[]; from: string; to: string; asOf: string };

/** The figures over any ledger input: the line-by-line path (the books snapshot) and the stored one share this. */
export function ledgerFiguresOf(input: LedgerSetInput, request: Pick<LedgerFiguresRequest, "funds" | "from" | "to" | "asOf">): LedgerFigures {
  const set = ledgerSet({ ...input, filter: null });
  const currency = set.currency;
  const ledger = { ...input, currency, filter: null };
  return {
    currency,
    postedLineCount: lineCountOf(set.all),
    cash: cashPositionByAccount(ledger, request.from, request.to),
    funds: fundMovement({ ...ledger, funds: request.funds, from: request.from, to: request.to }),
    restricted: restrictedFundNetAssets({ ...ledger, funds: request.funds, asOf: request.asOf }),
    totals: ledgerTotalsForWindow(ledger, { start: request.from, end: request.to }),
    assetsCents: ledgerAssetsToDate(ledger, request.asOf),
  };
}

/** The edges the figures cut through: the period's first day, the day after its end and the day after `asOf`. */
export function ledgerFiguresBoundaries(request: Pick<LedgerFiguresRequest, "from" | "to" | "asOf">) {
  return [...new Set([...rangeBoundaries([{ start: request.from, end: request.to }]), addIsoDays(request.asOf, 1)])];
}

/** The figures from the stored totals (whole months as stand-in lines, the months cut through as real lines). */
export function storedLedgerFigures(request: LedgerFiguresRequest, ledger: StoredLedger): LedgerFigures {
  const { input } = rollupReportInput({ basis: request.basis, currency: request.currency ?? null, filter: null, accounts: ledger.accounts }, ledger.balanceRows, ledger.edgeLines, ledgerFiguresBoundaries(request), ledger.carved);
  return ledgerFiguresOf(input, request);
}

/**
 * The period's notable entries from its own lines and entries (an entry's
 * size needs its lines, which the stored totals don't keep), in the currency
 * of the whole ledger.
 */
export function rangeNotableEntries(input: { accounts: BooksAccount[]; entries: readonly BooksEntry[]; lines: readonly BooksLine[]; basis: AccountingBasis; currency: string }, from: string, to: string): NotableEntry[] {
  return notableEntries({ accounts: input.accounts, entries: [...input.entries], lines: [...input.lines], basis: input.basis, currency: input.currency }, from, to);
}
