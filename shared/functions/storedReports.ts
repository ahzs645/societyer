/**
 * PORTABLE FUNCTIONS: finished books reports from the stored roll-ups.
 *
 * The Reports page (and any other page, such as a board report) asks one of
 * these for the finished report of a period, basis, filter and comparison.
 * Each reads the stored monthly balances and cash movements
 * (shared/functions/ledgerRollup.ts), the lines of the months the report's
 * dates cut through (by the lines' date index), and a handful of entries
 * whose source a report reads, then builds the report with the same pure
 * function the line-by-line path uses (shared/storedReports.ts).
 *
 * When the stored roll-ups can't serve a request (not built and checked yet,
 * a tag, counterparty or grant filter, or the cash movements not ready) the
 * answer is `{ available: false, reason }` and nothing else is read: the
 * caller computes the report from the journal lines as before.
 *
 * `drillLines` returns the lines behind one amount, a page at a time (newest
 * first), read by account and date through the lines' date index.
 */
import type { PortableDoc, PortableQueryCtx } from "../portable/ctx";
import { requirePermissionPortable } from "./permissions";
import { getOwned } from "./access";
import { booksAccountingBasis } from "./booksLock";
import { projectCommerceSourceRow } from "./commerceReports";
import { takeInIndexOrder } from "./indexOrder";
import { todayDateOnly } from "../dateOnly";
import {
  ACCOUNTING_BASES,
  BOOKS_REPORT_KINDS,
  COMPARISON_CURRENT,
  REPORT_FREQUENCIES,
  buildReportPeriods,
  LEDGER_SOURCE_KINDS,
  isIsoDate,
  reportDrillLines,
  singlePeriod,
  validateLineFilter,
  type AccountingBasis,
  type BooksAccount,
  type BooksEntry,
  type BooksLine,
  type BooksReportKind,
  type LedgerSourceKind,
  type ReportFrequency,
  type ReportLineFilter,
} from "../booksReports";
import { partialMonths, rollupServesFilter, type BalanceRow, type DatedLine } from "../ledgerRollup";
import { cashAccountIdsOf, sameIdSet } from "../cashFlowRollup";
import { CLOSING_ENTRY_SOURCES, INTERFUND_TRANSFER_SOURCE, type FundColumnMode, type FundStatementKind } from "../fundStatements";
import type { BudgetGroupBy, BudgetLineRow, BudgetRange } from "../budgetVsActual";
import { YEAR_END_CLOSE_SOURCE } from "../booksReports";
import {
  ledgerFiguresBoundaries,
  rangeBoundaries,
  rangeNotableEntries,
  statementServed,
  storedLedgerFigures,
  storedBudgetVsActual,
  storedComparison,
  storedFundStatement,
  storedGeneralLedger,
  storedProgramCodes,
  storedStatement,
  storedTrialBalance,
  type NotStoredReason,
  type StoredLedger,
} from "../storedReports";
import { reportBoundaries } from "../ledgerRollup";
import { balanceRows, cashFlowRows, datedPostedLines, readyCashFlows, readyGeneration } from "./ledgerRollup";
import type { FiscalPeriodLike } from "../fiscalYearWindow";

type ReportFilterArg = { fund?: string; dimensions?: Array<{ kind: string; values: string[] }> };
type RangeArg = { start: string; end: string; label: string };

/** Lines per page of a drill-down. */
export const DRILL_PAGE = 200;
/** Entries whose source a report reads (older closing names and transfers between funds). */
const CARVED_SOURCES = [...CLOSING_ENTRY_SOURCES.filter((source) => source !== YEAR_END_CLOSE_SOURCE), INTERFUND_TRANSFER_SOURCE];

function notStored(reason: NotStoredReason) {
  return { available: false as const, reason };
}

function requireBasis(value: string | undefined, fallback: AccountingBasis): AccountingBasis {
  if (value === undefined) return fallback;
  if (!(ACCOUNTING_BASES as readonly string[]).includes(value)) throw new Error("Accounting basis must be cash or accrual.");
  return value as AccountingBasis;
}

function requireDate(value: string | undefined | null, label: string) {
  if (value == null || value === "") return undefined;
  if (!isIsoDate(value)) throw new Error(`${label} must be a valid date (YYYY-MM-DD).`);
  return value;
}

function lineFilter(filter: ReportFilterArg | undefined): ReportLineFilter | undefined {
  if (!filter) return undefined;
  validateLineFilter(filter);
  return filter;
}

async function fiscalCalendarOf(ctx: PortableQueryCtx, societyId: string): Promise<{ periods: FiscalPeriodLike[]; fiscalYearEnd: string | null }> {
  const [periods, society] = await Promise.all([
    ctx.db.query("accountingFiscalPeriods").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(500),
    ctx.db.get(societyId),
  ]);
  return {
    periods: periods.map((row) => ({ fiscalYear: row.fiscalYear as string | undefined, startDate: String(row.startDate), endDate: String(row.endDate) })),
    fiscalYearEnd: typeof society?.fiscalYearEnd === "string" ? society.fiscalYearEnd : null,
  };
}

/** The chart as the reports read it (the projection the books snapshot uses). */
async function reportAccounts(ctx: PortableQueryCtx, societyId: string): Promise<BooksAccount[]> {
  const rows = await ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  return rows.map((row) => projectCommerceSourceRow("financialAccounts", row) as unknown as BooksAccount);
}

/** Posted lines of the months the boundaries cut through (by the lines' copy of their entry's date). */
async function edgeLines(ctx: PortableQueryCtx, societyId: string, boundaries: readonly string[]): Promise<DatedLine[]> {
  const months = partialMonths(boundaries);
  const chunks = await Promise.all(months.map((month) => datedPostedLines(ctx, societyId, `${month}-01`, `${month}-31`)));
  return chunks.flat() as unknown as DatedLine[];
}

/** The entries (and their lines) whose source a report reads: a few range reads by source. */
async function carvedEntries(ctx: PortableQueryCtx, societyId: string) {
  const entries = (await Promise.all(CARVED_SOURCES.map((source) => ctx.db.query("journalEntries").withIndex("by_society_source", (q) => q.eq("societyId", societyId).eq("source", source)).omitFields("rawJson").collect()))).flat().filter((entry) => entry.status === "posted");
  const lines = (await Promise.all(entries.map((entry) => ctx.db.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", String(entry._id))).omitFields("rawJson").collect()))).flat();
  return {
    entries: new Map(entries.map((entry) => [String(entry._id), projectCommerceSourceRow("journalEntries", entry) as unknown as BooksEntry])),
    lines: lines as unknown as DatedLine[],
  };
}

/**
 * Everything a stored report reads, or null when the stored balances aren't
 * built and checked. `boundaries` are the days the report's columns start
 * (and the day after the last ends); `cash` asks for the cash movements,
 * `carved` for the entries whose source a report reads.
 */
export async function storedLedgerFor(ctx: PortableQueryCtx, societyId: string, needs: { boundaries: readonly string[]; cash?: boolean; carved?: boolean }): Promise<StoredLedger | null> {
  const generation = await readyGeneration(ctx, societyId);
  if (generation === null) return null;
  const [accounts, rows, cash, lines, carved] = await Promise.all([
    reportAccounts(ctx, societyId),
    balanceRows(ctx, societyId, generation),
    needs.cash ? readyCashFlows(ctx, societyId) : Promise.resolve(null),
    edgeLines(ctx, societyId, needs.boundaries),
    needs.carved ? carvedEntries(ctx, societyId) : Promise.resolve(undefined),
  ]);
  // The cash movements count only while the cash accounts are the ones they were attributed with.
  const cashUsable = cash !== null && sameIdSet(cash.cashAccountIds, cashAccountIdsOf(accounts));
  // Only the months the report's columns cover (before them the stored balances of the cash accounts serve).
  const days = [...needs.boundaries].filter(isIsoDate).sort();
  const months = { first: days[0]?.slice(0, 7) ?? "", last: days.length ? previousDay(days[days.length - 1]).slice(0, 7) : "" };
  const cashRows = cashUsable ? await cashFlowRows(ctx, societyId, cash.generation, months) : null;
  const openingEntryIds = new Set<string>();
  if (cashRows && lines.length) {
    const opening = await ctx.db.query("journalEntries").withIndex("by_society_source", (q) => q.eq("societyId", societyId).eq("source", "opening_balance")).omitFields("rawJson").collect();
    for (const entry of opening) openingEntryIds.add(String(entry._id));
  }
  return { accounts, balanceRows: rows as BalanceRow[], cashRows, cashAccountIds: cash?.cashAccountIds ?? [], edgeLines: lines, openingEntryIds, carved };
}

/* ------------------------------------------------------------ statements */

/**
 * One statement (balance sheet, statement of operations or cash flow) for a
 * range with a column per month, quarter or fiscal year, or (`compare`) the
 * range beside another as two columns.
 */
export async function statementPortable(
  ctx: PortableQueryCtx,
  args: { societyId: string; report: string; from: string; to: string; frequency: string; basis?: string; currency?: string; filter?: ReportFilterArg; asOf?: string; compare?: { current: RangeArg; prior: RangeArg }; period?: RangeArg },
) {
  await requirePermissionPortable(ctx, args.societyId, "financials:read");
  if (!(BOOKS_REPORT_KINDS as readonly string[]).includes(args.report)) throw new Error("Unsupported report.");
  if (!(REPORT_FREQUENCIES as readonly string[]).includes(args.frequency)) throw new Error("Choose monthly, quarterly or yearly columns.");
  const kind = args.report as BooksReportKind;
  const filter = lineFilter(args.filter);
  if (!rollupServesFilter(filter)) return notStored("filter");
  if (await readyGeneration(ctx, args.societyId) === null) return notStored("not_built");
  const [calendar, defaultBasis] = await Promise.all([fiscalCalendarOf(ctx, args.societyId), booksAccountingBasis(ctx, args.societyId)]);
  const basis = requireBasis(args.basis, defaultBasis);
  if (args.compare) {
    const { current, prior } = args.compare;
    for (const range of [current, prior]) if (!isIsoDate(range.start) || !isIsoDate(range.end) || range.start > range.end) throw new Error("Choose a valid comparison range.");
    const boundaries = [...reportBoundaries([{ start: current.start, end: current.end }]), ...reportBoundaries([{ start: prior.start, end: prior.end }])];
    const ledger = await storedLedgerFor(ctx, args.societyId, { boundaries, cash: kind === "cash_flow" });
    if (!ledger) return notStored("not_built");
    const refusal = statementServed(kind, filter, ledger);
    if (refusal) return notStored(refusal);
    const report = storedComparison(kind, { basis, currency: args.currency ?? null, filter: filter ?? null }, singlePeriod("current", current.label, current.start, current.end), singlePeriod("prior", prior.label, prior.start, prior.end), ledger);
    return { available: true as const, comparison: report };
  }
  // `period`: the range as one column under its own label (the board report's statements).
  if (args.period && (!isIsoDate(args.period.start) || !isIsoDate(args.period.end) || args.period.start > args.period.end)) throw new Error("Choose a valid report range.");
  const periods = args.period
    ? [singlePeriod(COMPARISON_CURRENT, args.period.label, args.period.start, args.period.end)]
    : buildReportPeriods({ from: args.from, to: args.to, frequency: args.frequency as ReportFrequency, today: requireDate(args.asOf, "Report date") ?? todayDateOnly(), fiscalCalendar: calendar });
  const ledger = await storedLedgerFor(ctx, args.societyId, { boundaries: reportBoundaries(periods), cash: kind === "cash_flow" });
  if (!ledger) return notStored("not_built");
  const refusal = statementServed(kind, filter, ledger);
  if (refusal) return notStored(refusal);
  return { available: true as const, report: storedStatement(kind, { basis, currency: args.currency ?? null, filter: filter ?? null, periods }, ledger) };
}

/** The trial balance for [from, to]. */
export async function trialBalanceReportPortable(ctx: PortableQueryCtx, args: { societyId: string; from: string; to: string; basis?: string; currency?: string; filter?: ReportFilterArg }) {
  await requirePermissionPortable(ctx, args.societyId, "financials:read");
  if (!isIsoDate(args.from) || !isIsoDate(args.to) || args.from > args.to) throw new Error("Choose a valid date range.");
  const filter = lineFilter(args.filter);
  if (!rollupServesFilter(filter)) return notStored("filter");
  const [ledger, defaultBasis] = await Promise.all([
    storedLedgerFor(ctx, args.societyId, { boundaries: reportBoundaries([{ start: args.from, end: args.to }]) }),
    booksAccountingBasis(ctx, args.societyId),
  ]);
  if (!ledger) return notStored("not_built");
  return { available: true as const, report: storedTrialBalance({ basis: requireBasis(args.basis, defaultBasis), currency: args.currency ?? null, filter: filter ?? null, from: args.from, to: args.to }, ledger) };
}

/** Budget against actual for some ranges (and the fiscal year's annual budget), grouped by account, program or fund. */
export async function budgetVsActualPortable(
  ctx: PortableQueryCtx,
  args: { societyId: string; ranges: Array<{ id: string; label: string; start: string; end: string }>; annual?: RangeArg; groupBy?: string; basis?: string; currency?: string; filter?: ReportFilterArg },
) {
  await requirePermissionPortable(ctx, args.societyId, "financials:read");
  if (!args.ranges.length || args.ranges.length > 4) throw new Error("Choose one to four ranges.");
  for (const range of args.ranges) if (!isIsoDate(range.start) || !isIsoDate(range.end) || range.start > range.end) throw new Error("Choose a valid range.");
  const groupBy = (["none", "program", "fund", "grant"].includes(String(args.groupBy ?? "none")) ? args.groupBy ?? "none" : "none") as BudgetGroupBy;
  const filter = lineFilter(args.filter);
  if (!rollupServesFilter(filter)) return notStored("filter");
  if (groupBy === "grant") return notStored("grouping");
  const [ledger, defaultBasis, budgetRows, funds, society] = await Promise.all([
    storedLedgerFor(ctx, args.societyId, { boundaries: rangeBoundaries(args.ranges), carved: true }),
    booksAccountingBasis(ctx, args.societyId),
    ctx.db.query("budgets").withIndex("by_society_fy", (q) => q.eq("societyId", args.societyId)).collect(),
    ctx.db.query("fundRestrictions").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect(),
    ctx.db.get(args.societyId),
  ]);
  if (!ledger) return notStored("not_built");
  const budgets = budgetRows.map((row) => projectCommerceSourceRow("budgets", row) as unknown as BudgetLineRow);
  const report = storedBudgetVsActual({
    basis: requireBasis(args.basis, defaultBasis),
    currency: args.currency ?? null,
    filter: filter ?? null,
    budgets,
    fiscalYearEnd: typeof society?.fiscalYearEnd === "string" ? society.fiscalYearEnd : null,
    ranges: args.ranges as BudgetRange[],
    annual: args.annual ?? null,
    groupBy,
    names: { funds: new Map(funds.map((fund) => [String(fund._id), String(fund.name)])) },
  }, ledger);
  return { available: true as const, report, programs: storedProgramCodes(ledger, budgets) };
}

/** A statement by fund for [from, to]. */
export async function fundStatementPortable(ctx: PortableQueryCtx, args: { societyId: string; kind: string; mode?: string; from: string; to: string; basis?: string; currency?: string }) {
  await requirePermissionPortable(ctx, args.societyId, "financials:read");
  if (!["operations", "position", "changes", "functional"].includes(args.kind)) throw new Error("Unsupported statement.");
  if (!isIsoDate(args.from) || !isIsoDate(args.to) || args.from > args.to) throw new Error("Choose a valid date range.");
  const [ledger, defaultBasis, funds] = await Promise.all([
    storedLedgerFor(ctx, args.societyId, { boundaries: rangeBoundaries([{ start: args.from, end: args.to }]), carved: true }),
    booksAccountingBasis(ctx, args.societyId),
    ctx.db.query("fundRestrictions").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect(),
  ]);
  if (!ledger) return notStored("not_built");
  const statement = storedFundStatement(args.kind as FundStatementKind, {
    basis: requireBasis(args.basis, defaultBasis),
    currency: args.currency ?? null,
    funds: funds.map((fund) => projectCommerceSourceRow("fundRestrictions", fund) as unknown as { _id: string; name: string }),
    mode: args.mode === "fund" ? "fund" : ("class" as FundColumnMode),
    from: args.from,
    to: args.to,
  }, ledger);
  return { available: true as const, statement };
}

/**
 * The board report's and overview's own figures for [from, to]: cash by
 * account, fund movement, restricted fund net assets and asset balances as
 * at `asOf` (default `to`), revenue and expenses, and (`notable`) the
 * period's notable entries, which read the period's own lines and entries by
 * date (two index ranges).
 */
export async function ledgerFiguresPortable(ctx: PortableQueryCtx, args: { societyId: string; from: string; to: string; asOf?: string; basis?: string; currency?: string; notable?: boolean }) {
  await requirePermissionPortable(ctx, args.societyId, "financials:read");
  if (!isIsoDate(args.from) || !isIsoDate(args.to) || args.from > args.to) throw new Error("Choose a valid date range.");
  const asOf = requireDate(args.asOf, "As at date") ?? args.to;
  const [ledger, defaultBasis, fundRows] = await Promise.all([
    storedLedgerFor(ctx, args.societyId, { boundaries: ledgerFiguresBoundaries({ from: args.from, to: args.to, asOf }), carved: true }),
    booksAccountingBasis(ctx, args.societyId),
    ctx.db.query("fundRestrictions").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect(),
  ]);
  if (!ledger) return notStored("not_built");
  const basis = requireBasis(args.basis, defaultBasis);
  const funds = fundRows.map((fund) => projectCommerceSourceRow("fundRestrictions", fund) as unknown as { _id: string; name: string });
  const figures = storedLedgerFigures({ basis, currency: args.currency ?? null, funds, from: args.from, to: args.to, asOf }, ledger);
  if (!args.notable) return { available: true as const, figures, notable: null };
  const [lines, entries] = await Promise.all([
    datedPostedLines(ctx, args.societyId, args.from, args.to),
    ctx.db.query("journalEntries").withIndex("by_society_status_date", (q) => q.eq("societyId", args.societyId).eq("status", "posted").gte("date", args.from).lte("date", args.to)).omitFields("rawJson").collect(),
  ]);
  const notable = rangeNotableEntries({
    accounts: ledger.accounts,
    entries: entries.map((entry) => projectCommerceSourceRow("journalEntries", entry) as unknown as BooksEntry),
    lines: lines.map((line) => projectCommerceSourceRow("journalLines", line) as unknown as BooksLine),
    basis,
    currency: figures.currency,
  }, args.from, args.to);
  return { available: true as const, figures, notable };
}

/* ------------------------------------------------------------ drill-down */

/**
 * The lines behind one report amount, newest first, a page at a time: the
 * chosen accounts' posted lines by date (through `through`, inclusive, when
 * continuing), with their entries, on the report's basis, currency and
 * filter (any filter: these are the real lines). `nextThrough` continues with
 * the older lines; every date is returned whole, so no line is skipped or
 * repeated between pages.
 */
export async function drillLinesPortable(
  ctx: PortableQueryCtx,
  args: { societyId: string; accountIds: string[]; scope: string; from?: string; to: string; basis?: string; currency?: string; filter?: ReportFilterArg; through?: string },
) {
  await requirePermissionPortable(ctx, args.societyId, "financials:read");
  // Ownership before anything else, so another workspace's account reads as not found.
  const ids = [...new Set(args.accountIds.map(String))].slice(0, 200);
  for (const id of ids) await getOwned(ctx, "financialAccounts", id, args.societyId);
  if (!["balance", "period", "cash"].includes(args.scope)) throw new Error("Unsupported drilldown.");
  const end = requireDate(args.to, "To date") as string;
  const start = args.scope === "balance" ? undefined : requireDate(args.from, "From date");
  const through = requireDate(args.through, "Continue from") ?? end;
  if (through > end) throw new Error("Continue from must be within the range.");
  if (await readyGeneration(ctx, args.societyId) === null) return notStored("not_built");
  const filter = lineFilter(args.filter);
  // Each account's newest lines up to `through`, one bounded index read each.
  const perAccount = await Promise.all(ids.map((accountId) =>
    takeInIndexOrder(
      ctx,
      () => ctx.db.query("journalLines").withIndex("by_account_status_date", (q) => (start ? q.eq("accountId", accountId).eq("entryStatus", "posted").gte("entryDate", start).lte("entryDate", through) : q.eq("accountId", accountId).eq("entryStatus", "posted").lte("entryDate", through))).omitFields("rawJson"),
      ["entryDate"],
      "desc",
      DRILL_PAGE + 1,
    ),
  ));
  // Dates after the oldest date any cut-off account reached are complete on every account.
  let complete: string | null = null;
  perAccount.forEach((rows) => {
    if (rows.length > DRILL_PAGE) {
      const last = String(rows[rows.length - 1].entryDate);
      if (complete === null || last > complete) complete = last;
    }
  });
  let page = perAccount.flat().filter((line) => complete === null || String(line.entryDate) > complete);
  let nextThrough: string | null = complete;
  if (!page.length && complete !== null) {
    // One date holds more lines than a page: read that date whole.
    const day: string = complete;
    page = (await Promise.all(ids.map((accountId) => ctx.db.query("journalLines").withIndex("by_account_status_date", (q) => q.eq("accountId", accountId).eq("entryStatus", "posted").eq("entryDate", day)).omitFields("rawJson").take(2000)))).flat();
    nextThrough = start && day <= start ? null : previousDay(day);
  }
  if (nextThrough !== null && start && nextThrough < start) nextThrough = null;
  const entryIds = [...new Set(page.map((line) => String(line.journalEntryId)))];
  const [accounts, entries, defaultBasis, siblings] = await Promise.all([
    reportAccounts(ctx, args.societyId),
    Promise.all(entryIds.map((id) => ctx.db.get(id, "journalEntries", { omitFields: ["rawJson"] }))),
    booksAccountingBasis(ctx, args.societyId),
    // The cash scope asks whether each entry touches cash, which its other lines answer.
    args.scope === "cash" ? Promise.all(entryIds.map((id) => ctx.db.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", id)).omitFields("rawJson").collect())) : Promise.resolve([] as PortableDoc[][]),
  ]);
  const ownEntries = entries.filter((entry): entry is PortableDoc => Boolean(entry && String(entry.societyId) === args.societyId));
  const pageIds = new Set(page.map((line) => String(line._id)));
  const lines = [...page, ...siblings.flat().filter((line) => !pageIds.has(String(line._id)) && String(line.societyId) === args.societyId)];
  const result = reportDrillLines({
    accounts,
    entries: ownEntries.map((entry) => projectCommerceSourceRow("journalEntries", entry) as unknown as BooksEntry),
    lines: lines.map((line) => projectCommerceSourceRow("journalLines", line) as unknown as BooksLine),
    basis: requireBasis(args.basis, defaultBasis),
    currency: args.currency ?? null,
    filter: filter ?? null,
    accountIds: ids,
    scope: args.scope as "balance" | "period" | "cash",
    start: start ?? null,
    end: through,
  });
  return { available: true as const, lines: result, nextThrough };
}

function previousDay(day: string) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/* ------------------------------------------------------------ general ledger */

/**
 * The general ledger grouped by account for [from, to], with any filter: the
 * opening balances from the stored balances of the months before the one
 * `from` falls in, then that month's and the range's posted lines and their
 * entries, each read by date (two index ranges).
 */
export async function generalLedgerPortable(
  ctx: PortableQueryCtx,
  args: { societyId: string; from: string; to: string; basis?: string; currency?: string; filter?: ReportFilterArg; accountIds?: string[]; counterpartyIds?: string[]; sources?: string[]; minAmountCents?: number; maxAmountCents?: number },
) {
  await requirePermissionPortable(ctx, args.societyId, "financials:read");
  if (!isIsoDate(args.from) || !isIsoDate(args.to) || args.from > args.to) throw new Error("Choose a valid ledger date range.");
  // Ownership of every id the caller sent, so another workspace's reads as not found.
  const accountIds = [...new Set((args.accountIds ?? []).map(String))].slice(0, 200);
  for (const id of accountIds) await getOwned(ctx, "financialAccounts", id, args.societyId);
  const counterpartyIds = [...new Set((args.counterpartyIds ?? []).map(String))].slice(0, 200);
  for (const id of counterpartyIds) await getOwned(ctx, "accountingCounterparties", id, args.societyId);
  const filter = lineFilter(args.filter);
  const generation = await readyGeneration(ctx, args.societyId);
  if (generation === null) return notStored("not_built");
  const start = `${args.from.slice(0, 7)}-01`;
  const [accountRows, rows, lines, entries, counterparties, defaultBasis] = await Promise.all([
    ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect(),
    balanceRows(ctx, args.societyId, generation),
    datedPostedLines(ctx, args.societyId, start, args.to),
    ctx.db.query("journalEntries").withIndex("by_society_status_date", (q) => q.eq("societyId", args.societyId).eq("status", "posted").gte("date", start).lte("date", args.to)).omitFields("rawJson").collect(),
    ctx.db.query("accountingCounterparties").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect(),
    booksAccountingBasis(ctx, args.societyId),
  ]);
  const accounts = accountRows.map((row) => projectCommerceSourceRow("financialAccounts", row) as unknown as BooksAccount);
  const sources = (args.sources ?? []).filter((source): source is LedgerSourceKind => (LEDGER_SOURCE_KINDS as readonly string[]).includes(source));
  const report = storedGeneralLedger({
    basis: requireBasis(args.basis, defaultBasis),
    currency: args.currency ?? null,
    filter: filter ?? null,
    from: args.from,
    to: args.to,
    accountIds,
    counterpartyIds,
    sources,
    minAmountCents: typeof args.minAmountCents === "number" ? args.minAmountCents : null,
    maxAmountCents: typeof args.maxAmountCents === "number" ? args.maxAmountCents : null,
    counterpartyNames: new Map(counterparties.map((row) => [String(row._id), String(row.name)])),
    archivedAccountIds: new Set(accounts.filter((account) => account.archivedAtISO).map((account) => String(account._id))),
  }, {
    accounts,
    balanceRows: rows,
    rangeLines: lines.map((line) => projectCommerceSourceRow("journalLines", line) as unknown as BooksLine),
    rangeEntries: entries.map((entry) => projectCommerceSourceRow("journalEntries", entry) as unknown as BooksEntry),
  });
  return { available: true as const, report };
}
