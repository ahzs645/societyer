/**
 * Finished books reports for any page: from the server's stored totals when
 * they can serve the request (api.storedReports.*, shared/functions/storedReports.ts),
 * otherwise built here from the shared books snapshot exactly as before
 * (financeSnapshotStore.ts), which is then downloaded only for that case.
 *
 * Every hook returns the same report object either way, built by the same
 * pure function (shared/booksReports.ts and friends), so tables, charts and
 * the PDF, Excel and CSV downloads read one result. While new arguments load,
 * the last report of the same kind stays on screen (`refreshing`), so
 * switching a period never empties the table.
 *
 * Another page asks for a finished report like this:
 *
 *   const { report, loading } = useStatementReport({ societyId, kind: "operations",
 *     range: { from, to }, frequency: "month", today, fiscal, basis, currency: null,
 *     filter: undefined, compare: null });
 *
 * `compare` takes the two ranges of a comparison (`comparisonRange` in
 * reportPeriods.ts gives the prior one) and fills `comparison` instead.
 *
 * Diagnostic: `?reportSource=lines` on the page's URL forces the old path, to
 * compare figures on screen.
 */
import { useMemo, useRef } from "react";
import { useQuery } from "convex/react";
import { useSearchParams } from "react-router-dom";
import { api } from "@/lib/convexApi";
import {
  COMPARISON_CURRENT,
  COMPARISON_PRIOR,
  buildBooksReport,
  buildComparisonReport,
  buildGroupedGeneralLedger,
  buildReportPeriods,
  buildTrialBalanceReport,
  singlePeriod,
  type AccountingBasis,
  type BooksReport,
  type BooksReportKind,
  type ComparisonReport,
  type GroupedGeneralLedger,
  type LedgerLineQuery,
  type ReportFrequency,
  type ReportLineFilter,
  type TrialBalanceReport,
} from "../../../../shared/booksReports";
import type { FiscalCalendar } from "../../../../shared/fiscalYearWindow";
import { buildBudgetVsActual, type BudgetGroupBy, type BudgetLineRow, type BudgetRange, type BudgetReport } from "../../../../shared/budgetVsActual";
import { buildFundStatement, type FundColumnMode, type FundInfo, type FundStatement, type FundStatementKind } from "../../../../shared/fundStatements";
import { ledgerFiguresOf, type LedgerFigures } from "../../../../shared/storedReports";
import { notableEntries, type NotableEntry } from "../../../../shared/boardReport";
import { useCompleteBooks } from "./useCompleteBooks";
import type { DateRange } from "./reportPeriods";

/** Where a report came from: the stored totals, the books snapshot, or not known yet. */
export type ReportSource = "stored" | "snapshot" | "pending";

type NotStored = { available: false; reason: string };
type Stored<T> = ({ available: true } & T) | NotStored;

/** The snapshot fallback for one report: loaded only when the server says it can't serve it. */
function useFallbackBooks(societyId: string, wanted: boolean) {
  return useCompleteBooks(societyId, wanted);
}

/** `?reportSource=lines` forces the report to be built from the books snapshot (a diagnostic). */
export function useForcedLines() {
  const [params] = useSearchParams();
  return params.get("reportSource") === "lines";
}

/** Keep the last value of the same kind while the next one loads. */
function useLastOf<T>(value: T | undefined, kindKey: string): { value: T | undefined; refreshing: boolean } {
  const last = useRef<{ key: string; value: T } | null>(null);
  if (value !== undefined) last.current = { key: kindKey, value };
  if (value === undefined && last.current?.key === kindKey) return { value: last.current.value, refreshing: true };
  return { value, refreshing: false };
}

function filterArg(filter: ReportLineFilter | undefined) {
  if (!filter) return undefined;
  return { ...(filter.fund ? { fund: filter.fund } : {}), ...(filter.dimensions?.length ? { dimensions: filter.dimensions.map((dimension) => ({ kind: dimension.kind, values: [...dimension.values] })) } : {}) };
}

export type StatementRequest = {
  societyId: string;
  kind: BooksReportKind;
  range: DateRange;
  frequency: ReportFrequency;
  /** The organization's today: the running period ends here. */
  today: string;
  fiscal: FiscalCalendar;
  basis: AccountingBasis;
  currency: string | null;
  filter: ReportLineFilter | undefined;
  /** Two one-column ranges instead of columns per period. */
  compare: { current: DateRange & { label: string }; prior: DateRange & { label: string } } | null;
  /** The whole range as one column under this label (the board report), instead of columns per period. */
  single?: string | null;
  /** False while the page can't ask yet (a bad range). */
  enabled?: boolean;
};

/** A statement (balance sheet, operations, cash flow), with columns per period or as a comparison. */
export function useStatementReport(request: StatementRequest) {
  const forced = useForcedLines();
  const enabled = request.enabled !== false;
  const args = enabled && !forced
    ? {
        societyId: request.societyId,
        report: request.kind,
        from: request.range.from,
        to: request.range.to,
        frequency: request.frequency,
        basis: request.basis,
        ...(request.currency ? { currency: request.currency } : {}),
        ...(request.filter ? { filter: filterArg(request.filter) } : {}),
        asOf: request.today,
        ...(request.compare ? { compare: { current: { start: request.compare.current.from, end: request.compare.current.to, label: request.compare.current.label }, prior: { start: request.compare.prior.from, end: request.compare.prior.to, label: request.compare.prior.label } } } : {}),
        ...(!request.compare && request.single != null ? { period: { start: request.range.from, end: request.range.to, label: request.single } } : {}),
      }
    : "skip";
  const served = useQuery(api.storedReports.statement, args) as Stored<{ report?: BooksReport; comparison?: ComparisonReport }> | undefined;
  const fallback = enabled && (forced || served?.available === false);
  const complete = useFallbackBooks(request.societyId, fallback);
  const built = useMemo(() => {
    if (!fallback || !complete.books) return undefined;
    const input = { ...complete.books, basis: request.basis, currency: request.currency, filter: request.filter };
    if (request.compare) {
      const { current, prior } = request.compare;
      return { comparison: buildComparisonReport(request.kind, input, singlePeriod(COMPARISON_CURRENT, current.label, current.from, current.to), singlePeriod(COMPARISON_PRIOR, prior.label, prior.from, prior.to)) };
    }
    const periods = request.single != null
      ? [singlePeriod(COMPARISON_CURRENT, request.single, request.range.from, request.range.to)]
      : buildReportPeriods({ from: request.range.from, to: request.range.to, frequency: request.frequency, today: request.today, fiscalCalendar: request.fiscal });
    return { report: buildBooksReport(request.kind, { ...input, periods }) };
  }, [fallback, complete.books, request.basis, request.currency, request.filter, request.compare, request.single, request.kind, request.range.from, request.range.to, request.frequency, request.today, request.fiscal]);
  const fresh = fallback ? built : served?.available ? served : undefined;
  const { value, refreshing } = useLastOf(fresh, `${request.kind}:${request.compare ? "compare" : request.single != null ? "single" : "periods"}`);
  const source: ReportSource = fallback ? "snapshot" : served?.available ? "stored" : "pending";
  return { report: value?.report, comparison: value?.comparison, loading: fresh === undefined, refreshing, source, snapshot: complete };
}

/** The trial balance for a range. */
export function useTrialBalanceReport(request: { societyId: string; range: DateRange; basis: AccountingBasis; currency: string | null; filter: ReportLineFilter | undefined; enabled?: boolean }) {
  const forced = useForcedLines();
  const enabled = request.enabled !== false;
  const served = useQuery(
    api.storedReports.trialBalance,
    enabled && !forced ? { societyId: request.societyId, from: request.range.from, to: request.range.to, basis: request.basis, ...(request.currency ? { currency: request.currency } : {}), ...(request.filter ? { filter: filterArg(request.filter) } : {}) } : "skip",
  ) as Stored<{ report: TrialBalanceReport }> | undefined;
  const fallback = enabled && (forced || served?.available === false);
  const complete = useFallbackBooks(request.societyId, fallback);
  const built = useMemo(
    () => (fallback && complete.books ? { report: buildTrialBalanceReport({ ...complete.books, from: request.range.from, to: request.range.to, basis: request.basis, currency: request.currency, filter: request.filter }) } : undefined),
    [fallback, complete.books, request.range.from, request.range.to, request.basis, request.currency, request.filter],
  );
  const fresh = fallback ? built : served?.available ? served : undefined;
  const { value, refreshing } = useLastOf(fresh, "trial");
  return { report: value?.report, loading: fresh === undefined, refreshing, source: (fallback ? "snapshot" : served?.available ? "stored" : "pending") as ReportSource, snapshot: complete };
}

/** Budget against actual for some ranges, with the program codes the filter offers. */
export function useBudgetVsActualReport(request: {
  societyId: string;
  ranges: BudgetRange[];
  annual: { start: string; end: string; label: string } | null;
  groupBy: BudgetGroupBy;
  basis: AccountingBasis;
  currency: string | null;
  filter: ReportLineFilter | undefined;
  fiscalYearEnd: string | null;
  names: { funds?: Map<string, string>; grants?: Map<string, string> };
  enabled?: boolean;
}) {
  const forced = useForcedLines();
  const enabled = request.enabled !== false;
  const served = useQuery(
    api.storedReports.budgetVsActual,
    enabled && !forced
      ? {
          societyId: request.societyId,
          ranges: request.ranges.map((range) => ({ id: range.id, label: range.label, start: range.start, end: range.end })),
          ...(request.annual ? { annual: request.annual } : {}),
          groupBy: request.groupBy,
          basis: request.basis,
          ...(request.currency ? { currency: request.currency } : {}),
          ...(request.filter ? { filter: filterArg(request.filter) } : {}),
        }
      : "skip",
  ) as Stored<{ report: BudgetReport; programs: string[] }> | undefined;
  const fallback = enabled && (forced || served?.available === false);
  const complete = useFallbackBooks(request.societyId, fallback);
  const built = useMemo(() => {
    if (!fallback || !complete.books) return undefined;
    const report = buildBudgetVsActual({
      accounts: complete.books.accounts,
      entries: complete.books.entries,
      lines: complete.books.lines,
      budgets: complete.books.budgets as BudgetLineRow[],
      fiscalYearEnd: request.fiscalYearEnd,
      ranges: request.ranges,
      annual: request.annual,
      groupBy: request.groupBy,
      basis: request.basis,
      currency: request.currency,
      filter: request.filter,
      names: request.names,
    });
    const codes = new Set<string>();
    for (const line of complete.books.lines) if (line.programCode?.trim()) codes.add(line.programCode.trim());
    for (const row of complete.books.budgets) if (typeof row.programCode === "string" && row.programCode.trim()) codes.add(row.programCode.trim());
    return { report, programs: [...codes].sort((a, b) => a.localeCompare(b)) };
  }, [fallback, complete.books, request.fiscalYearEnd, request.ranges, request.annual, request.groupBy, request.basis, request.currency, request.filter, request.names]);
  const fresh = fallback ? built : served?.available ? served : undefined;
  const { value, refreshing } = useLastOf(fresh, `budget:${request.groupBy}`);
  return { report: value?.report, programs: value?.programs ?? [], loading: fresh === undefined, refreshing, source: (fallback ? "snapshot" : served?.available ? "stored" : "pending") as ReportSource, snapshot: complete };
}

/** A statement by fund for a range. */
export function useFundStatementReport(request: { societyId: string; kind: FundStatementKind; mode: FundColumnMode; range: DateRange; basis: AccountingBasis; currency: string | null; funds: FundInfo[]; enabled?: boolean }) {
  const forced = useForcedLines();
  const enabled = request.enabled !== false;
  const served = useQuery(
    api.storedReports.fundStatement,
    enabled && !forced ? { societyId: request.societyId, kind: request.kind, mode: request.mode, from: request.range.from, to: request.range.to, basis: request.basis, ...(request.currency ? { currency: request.currency } : {}) } : "skip",
  ) as Stored<{ statement: FundStatement }> | undefined;
  const fallback = enabled && (forced || served?.available === false);
  const complete = useFallbackBooks(request.societyId, fallback);
  const built = useMemo(
    () => (fallback && complete.books ? { statement: buildFundStatement(request.kind, { accounts: complete.books.accounts, entries: complete.books.entries, lines: complete.books.lines, funds: request.funds, mode: request.mode, from: request.range.from, to: request.range.to, basis: request.basis, currency: request.currency }) } : undefined),
    [fallback, complete.books, request.kind, request.funds, request.mode, request.range.from, request.range.to, request.basis, request.currency],
  );
  const fresh = fallback ? built : served?.available ? served : undefined;
  const { value, refreshing } = useLastOf(fresh, `fund:${request.kind}:${request.mode}`);
  return { statement: value?.statement, loading: fresh === undefined, refreshing, source: (fallback ? "snapshot" : served?.available ? "stored" : "pending") as ReportSource, snapshot: complete };
}

/** The general ledger grouped by account for a range, with line filters (any of them: the server reads the range's real lines). */
export function useGeneralLedgerReport(request: {
  societyId: string;
  range: DateRange;
  basis: AccountingBasis;
  currency: string | null;
  filter: ReportLineFilter | undefined;
  query: LedgerLineQuery & { accountIds: string[] };
  archivedAccountIds: ReadonlySet<string>;
  enabled?: boolean;
}) {
  const forced = useForcedLines();
  const enabled = request.enabled !== false;
  const { query } = request;
  const served = useQuery(
    api.storedReports.generalLedger,
    enabled && !forced
      ? {
          societyId: request.societyId,
          from: request.range.from,
          to: request.range.to,
          basis: request.basis,
          ...(request.currency ? { currency: request.currency } : {}),
          ...(request.filter ? { filter: filterArg(request.filter) } : {}),
          ...(query.accountIds.length ? { accountIds: query.accountIds } : {}),
          ...(query.counterpartyIds?.length ? { counterpartyIds: query.counterpartyIds } : {}),
          ...(query.sources?.length ? { sources: query.sources } : {}),
          ...(query.minAmountCents != null ? { minAmountCents: query.minAmountCents } : {}),
          ...(query.maxAmountCents != null ? { maxAmountCents: query.maxAmountCents } : {}),
        }
      : "skip",
  ) as Stored<{ report: GroupedGeneralLedger }> | undefined;
  const fallback = enabled && (forced || served?.available === false);
  const complete = useFallbackBooks(request.societyId, fallback);
  const built = useMemo(
    () => (fallback && complete.books ? { report: buildGroupedGeneralLedger({ ...complete.books, from: request.range.from, to: request.range.to, basis: request.basis, currency: request.currency, filter: request.filter, ...query, counterpartyNames: complete.books.counterpartyNames, archivedAccountIds: request.archivedAccountIds }) } : undefined),
    [fallback, complete.books, request.range.from, request.range.to, request.basis, request.currency, request.filter, query, request.archivedAccountIds],
  );
  const fresh = fallback ? built : served?.available ? served : undefined;
  const { value, refreshing } = useLastOf(fresh, "ledger");
  return { report: value?.report, loading: fresh === undefined, refreshing, source: (fallback ? "snapshot" : served?.available ? "stored" : "pending") as ReportSource, snapshot: complete };
}

/**
 * The board report's and overview's own figures for [from, to] (cash by
 * account, fund movement, restricted funds and assets as at `asOf`, revenue
 * and expenses) and, with `notable`, the period's notable entries: from the
 * stored totals when they can serve, otherwise from the books snapshot with
 * the same functions (shared/storedReports.ts ledgerFiguresOf).
 */
export function useLedgerFigures(request: { societyId: string; from: string; to: string; asOf?: string; basis: AccountingBasis; currency: string | null; funds: readonly FundInfo[] | undefined; notable?: boolean; enabled?: boolean }) {
  const forced = useForcedLines();
  const enabled = request.enabled !== false && Boolean(request.from && request.to);
  const asOf = request.asOf ?? request.to;
  const served = useQuery(
    api.storedReports.ledgerFigures,
    enabled && !forced ? { societyId: request.societyId, from: request.from, to: request.to, asOf, basis: request.basis, ...(request.currency ? { currency: request.currency } : {}), ...(request.notable ? { notable: true } : {}) } : "skip",
  ) as Stored<{ figures: LedgerFigures; notable: NotableEntry[] | null }> | undefined;
  const fallback = enabled && (forced || served?.available === false);
  const complete = useFallbackBooks(request.societyId, fallback);
  const built = useMemo(() => {
    if (!fallback || !complete.books || !request.funds) return undefined;
    const input = { accounts: complete.books.accounts, entries: complete.books.entries, lines: complete.books.lines, basis: request.basis, currency: request.currency };
    const figures = ledgerFiguresOf(input, { funds: request.funds, from: request.from, to: request.to, asOf });
    return { figures, notable: request.notable ? notableEntries({ ...input, currency: figures.currency }, request.from, request.to) : null };
  }, [fallback, complete.books, request.funds, request.basis, request.currency, request.from, request.to, asOf, request.notable]);
  const fresh = fallback ? built : served?.available ? served : undefined;
  const { value, refreshing } = useLastOf(fresh, "figures");
  return { figures: value?.figures, notable: value?.notable ?? null, loading: fresh === undefined, refreshing, source: (fallback ? "snapshot" : served?.available ? "stored" : "pending") as ReportSource, snapshot: complete };
}
