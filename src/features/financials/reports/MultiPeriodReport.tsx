import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { BookOpen } from "lucide-react";
import { ReportTable, type ReportColumn, type ReportRow } from "../../../components/ReportTable";
import { EmptyState } from "../../../components/ui";
import { formatDate, formatDateTime } from "../../../lib/format";
import { COMPARISON_CURRENT, COMPARISON_PRIOR, buildBooksReport, buildComparisonReport, buildReportPeriods, singlePeriod, type BooksReport, type BooksReportRow, type ComparisonReport, type ReportPeriod } from "../../../../shared/booksReports";
import { useCompleteBooks } from "./useCompleteBooks";
import { buildBudgetVsActual, type BudgetLineRow } from "../../../../shared/budgetVsActual";
import { budgetTableColumns, budgetTableRows } from "./budgetReportTable";
import { ReportChartStrip } from "./ReportChartStrip";
import { ReportPdfDownload } from "./ReportPdfDownload";
import { comparisonPdfData, statementPdfData } from "./brandedReportData";
import { ReportDrilldown, type DrillTarget } from "./ReportDrilldown";
import { BASIS_LABELS, REPORT_TITLES, STATEMENT_KINDS, describeFilter, isFiltered, toReportFilter, type StatementSlug } from "./reportFilters";
import { REPORT_PRESETS, booksFiscalCalendar, comparisonRange, compareParam, formatPeriodRange, shownRange, statementRangeProblem, type CompareMode } from "./reportPeriods";
import { ComparisonControl, FrequencyControl, PeriodControl, ReportFilterControls, ReportOptions, ReportToolbar, reportOptionsActive } from "./ReportToolbar";
import { useIsMobile } from "../../../lib/useIsMobile";
import type { ReportState, ReportStateActions } from "./useReportState";
import type { BooksSettingsView, ReportContext } from "./types";

type Meta = { drill?: BooksReportRow["drill"] };

const PERIOD_NOUN = { MTD: "month", QTD: "quarter", YTD: "fiscal year" } as const;
/** Placeholder columns so the loading skeleton has the statement's shape. */
const LOADING_COLUMNS: ReportColumn[] = [0, 1, 2].map((index) => ({ id: `loading-${index}`, label: "", title: "Loading" }));

type ToolbarOptions = { programs: string[]; currencies: string[] };
const BUDGET_CHOICE = [{ value: "budget" as const, label: "Budget" }];

function toTableRows(rows: BooksReportRow[]): ReportRow<Meta>[] {
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    label: row.label,
    title: row.title,
    code: row.code,
    values: row.values,
    note: row.note,
    calculated: row.calculated,
    favourable: row.favourable,
    // Only rows that say how they are built can be drilled into.
    drilldown: row.drill ? row.drilldown : false,
    meta: { drill: row.drill },
    children: row.children ? toTableRows(row.children) : undefined,
  }));
}

function periodHelp(period: ReportPeriod) {
  if (period.toDate) {
    return `Through ${formatDate(period.end, "MMM d")}. The ${PERIOD_NOUN[period.toDate]} is still running, so this column covers ${formatPeriodRange(period.start, period.end)}.`;
  }
  if (period.clipped) return `Covers ${formatPeriodRange(period.start, period.end)} only: the report range cuts this period short.`;
  return undefined;
}

function toColumns(report: BooksReport): ReportColumn[] {
  const last = report.periods.length - 1;
  const columns: ReportColumn[] = report.periods.map((period, index) => ({
    id: period.id,
    label: period.label,
    title: formatPeriodRange(period.start, period.end),
    help: periodHelp(period),
    emphasis: index === last,
  }));
  if (report.totalColumn && report.periods.length) {
    const first = report.periods[0];
    columns.push({ id: report.totalColumn, label: "Total", title: `Total, ${formatPeriodRange(first.start, report.periods[last].end)}` });
  }
  return columns;
}

/** The two comparison columns: the shown range (emphasised) and the one it is compared with. */
function comparisonColumns(report: ComparisonReport, slug: StatementSlug): ReportColumn[] {
  const asAt = slug === "balance-sheet";
  const column = (period: ReportPeriod, emphasis: boolean): ReportColumn => ({
    id: period.id,
    label: asAt ? formatDate(period.end) : period.label,
    title: asAt ? `As at ${formatDate(period.end)}` : formatPeriodRange(period.start, period.end),
    emphasis,
  });
  return [column(report.current, true), column(report.prior, false)];
}

/**
 * One multi-period statement (balance sheet, statement of operations or cash
 * flow): toolbar, summary charts, the statement with a column per period and
 * drilldown into the journal lines behind any amount.
 */
export function MultiPeriodReport({
  slug,
  context,
  settings,
  state,
  actions,
}: {
  slug: StatementSlug;
  context: ReportContext;
  settings: BooksSettingsView;
  state: ReportState;
  actions: ReportStateActions;
}) {
  const kind = STATEMENT_KINDS[slug];
  const title = REPORT_TITLES[slug];
  const [drill, setDrill] = useState<DrillTarget | null>(null);
  const filter = useMemo(() => toReportFilter(state.filter, context.tags.groupOf), [state.filter, context.tags]);
  const filterText = useMemo(
    () => describeFilter(state.filter, context.fundNames, { tagName: context.tags.tagName, groupName: (id) => context.tags.group(context.tags.groupOf(id) ?? "")?.name }),
    [state.filter, context.fundNames, context.tags],
  );
  const fiscal = useMemo(() => booksFiscalCalendar(settings), [settings]);
  const problem = useMemo(
    () => statementRangeProblem(state.range, state.frequency, state.today, fiscal),
    [fiscal, state.frequency, state.range, state.today],
  );

  const complete = useCompleteBooks(context.societyId);
  // Statement of operations only: Actual, Budget and Difference ($ and %) over the whole range.
  const [params, setParams] = useSearchParams();
  const compareBudget = slug === "operations" && params.get("budget") === "1";
  // One "Compare with" choice: the previous period, the same period last year, or (operations) the budget.
  const setComparison = (choice: CompareMode | "budget") => setParams((current) => {
    const next = new URLSearchParams(current);
    if (choice === "budget") next.set("budget", "1");
    else next.delete("budget");
    const mode = choice === "budget" ? null : compareParam(choice);
    if (mode) next.set("compare", mode);
    else next.delete("compare");
    return next;
  }, { replace: true });
  const comparing = !compareBudget && state.compare !== "none";
  const showFrequency = !compareBudget && !comparing;
  const isMobile = useIsMobile();
  const ranges = useMemo(() => {
    if (state.compare === "none" || problem) return null;
    const current = shownRange(state.range, state.today);
    const prior = comparisonRange(state.range, state.compare, state.today);
    return { current, prior };
  }, [problem, state.compare, state.range, state.today]);
  const budgetRange = useMemo(() => ({ id: "range", label: formatPeriodRange(state.range.from, state.range.to), start: state.range.from, end: state.range.to }), [state.range.from, state.range.to]);
  const budgetReport = useMemo(() => compareBudget && complete.books && !problem ? buildBudgetVsActual({
    accounts: complete.books.accounts,
    entries: complete.books.entries,
    lines: complete.books.lines,
    budgets: complete.books.budgets as BudgetLineRow[],
    fiscalYearEnd: settings.fiscalYearEnd ?? null,
    ranges: [budgetRange],
    basis: state.basis,
    currency: state.currency,
    filter,
  }) : undefined, [compareBudget, complete.books, problem, settings.fiscalYearEnd, budgetRange, state.basis, state.currency, filter]);
  const comparison = useMemo<ComparisonReport | undefined>(() => comparing && ranges && complete.books ? buildComparisonReport(
    kind,
    { ...complete.books, basis: state.basis, currency: state.currency, filter },
    singlePeriod(COMPARISON_CURRENT, formatPeriodRange(ranges.current.from, ranges.current.to), ranges.current.from, ranges.current.to),
    singlePeriod(COMPARISON_PRIOR, formatPeriodRange(ranges.prior.from, ranges.prior.to), ranges.prior.from, ranges.prior.to),
  ) : undefined, [comparing, ranges, complete.books, kind, state.basis, state.currency, filter]);
  const report = useMemo(() => complete.books && !problem && !comparing ? buildBooksReport(kind, {
    ...complete.books, periods: buildReportPeriods({ from: state.range.from, to: state.range.to, frequency: state.frequency, today: state.today, fiscalCalendar: fiscal }), basis: state.basis, currency: state.currency, filter,
  }) : undefined, [complete.books, problem, comparing, kind, state.range.from, state.range.to, state.frequency, state.today, fiscal, state.basis, state.currency, filter]);

  // Keep the last report's program and currency options while the next one loads.
  const [options, setOptions] = useState<ToolbarOptions>({ programs: [], currencies: [] });
  useEffect(() => {
    const source = report ?? comparison;
    if (source) setOptions({ programs: source.dimensionValues.programCode, currencies: source.currencies });
  }, [report, comparison]);

  const columns = useMemo(() => {
    if (compareBudget) return budgetReport ? budgetTableColumns(budgetReport, [budgetRange]) : LOADING_COLUMNS;
    if (comparing) return comparison ? comparisonColumns(comparison, slug) : LOADING_COLUMNS;
    return report ? toColumns(report) : LOADING_COLUMNS;
  }, [compareBudget, budgetReport, budgetRange, comparing, comparison, slug, report]);
  const rows = useMemo(() => {
    if (compareBudget) return budgetReport ? budgetTableRows(budgetReport.rows, budgetReport.columns) : [];
    if (comparing) return comparison ? toTableRows(comparison.rows) : [];
    return report ? toTableRows(report.rows) : [];
  }, [compareBudget, budgetReport, comparing, comparison, report]);
  const currency = report?.currency ?? comparison?.currency ?? state.currency ?? "CAD";
  const rangeText = comparison
    ? formatPeriodRange(comparison.current.start, comparison.current.end)
    : report?.periods.length ? formatPeriodRange(report.periods[0].start, report.periods[report.periods.length - 1].end) : formatPeriodRange(state.range.from, state.range.to);
  const comparisonText = comparison ? `Compared with ${formatPeriodRange(comparison.prior.start, comparison.prior.end)}` : null;
  const download = useMemo(
    () =>
      context.canExport
        ? {
            fileName: `${title} ${state.range.from} to ${state.range.to}`,
            sheetName: title,
            title: [context.societyName, title, `${BASIS_LABELS[state.basis]} basis · ${currency}`, rangeText, ...(comparisonText ? [comparisonText] : []), ...(filterText ? [filterText] : [])],
          }
        : undefined,
    [context.canExport, context.societyName, currency, filterText, rangeText, comparisonText, state.basis, state.range.from, state.range.to, title],
  );

  const openDrill = (row: ReportRow<Meta>, column: ReportColumn) => {
    const target = row.meta?.drill;
    if (comparison && target) {
      const period = column.id === COMPARISON_PRIOR ? comparison.prior : comparison.current;
      setDrill({
        accountIds: target.accountIds,
        scope: target.scope,
        from: target.scope === "balance" ? undefined : period.start,
        to: period.end,
        title: `${row.code ? `${row.code} · ` : ""}${row.title ?? String(row.label)}`,
        columnLabel: period.label,
        totalCents: row.values?.[column.id] ?? null,
      });
      return;
    }
    if (!report || !target) return;
    if (compareBudget) {
      if (column.id !== "range:actual") return;
      setDrill({ accountIds: target.accountIds, scope: "period", from: budgetRange.start, to: budgetRange.end, title: `${row.code ? `${row.code} · ` : ""}${row.title ?? String(row.label)}`, columnLabel: "Actual", totalCents: row.values?.[column.id] ?? null });
      return;
    }
    const period = report.periods.find((candidate) => candidate.id === column.id);
    const start = period?.start ?? report.periods[0]?.start;
    const end = period?.end ?? report.periods[report.periods.length - 1]?.end;
    if (!start || !end) return;
    setDrill({
      accountIds: target.accountIds,
      scope: target.scope,
      from: target.scope === "balance" ? undefined : start,
      to: end,
      title: `${row.code ? `${row.code} · ` : ""}${row.title ?? String(row.label)}`,
      columnLabel: typeof column.label === "string" ? column.label : "Amount",
      totalCents: row.values?.[column.id] ?? null,
    });
  };

  const pdfReport = useMemo(() => comparison ? comparisonPdfData(comparison, title, [
    `${BASIS_LABELS[comparison.basis]} basis · ${comparison.currency}`,
    `Period: ${rangeText}`,
    comparisonText ?? "",
    filterText ? `Filters: ${filterText}` : "Funds, programs and tags: all",
    "Source: posted journal entries; draft and voided entries excluded.",
  ]) : report ? statementPdfData(report, title, [
    `${BASIS_LABELS[report.basis]} basis · ${report.currency}`,
    `Period: ${rangeText}`,
    `Requested range: ${state.range.from} to ${state.range.to}; as of ${state.today}`,
    `Columns: ${state.frequency}`,
    filterText ? `Filters: ${filterText}` : "Funds, programs and tags: all",
    "Source: posted journal entries; draft and voided entries excluded.",
  ]) : undefined, [comparison, comparisonText, report, title, rangeText, state.range.from, state.range.to, state.today, state.frequency, filterText]);
  const noPostings = (report ?? comparison)?.postedLineCount === 0;
  const filtered = isFiltered(state.filter);

  return (
    <section className="books-report" aria-label={title}>
      <ReportToolbar label="Report period">
        <PeriodControl presets={REPORT_PRESETS} preset={state.preset} range={state.range} onPreset={actions.setPreset} onRange={actions.setRange} />
        {!isMobile && showFrequency && <FrequencyControl value={state.frequency} onChange={actions.setFrequency} />}
        <ComparisonControl<"budget">
          value={compareBudget ? "budget" : state.compare}
          onChange={setComparison}
          extra={slug === "operations" ? BUDGET_CHOICE : []}
        />
      </ReportToolbar>
      <ReportOptions active={reportOptionsActive(state.basis, state.defaultBasis, state.filter) + (showFrequency && state.frequency !== "month" ? 1 : 0)}>
      {isMobile && showFrequency && <ReportToolbar label="Columns"><FrequencyControl value={state.frequency} onChange={actions.setFrequency} /></ReportToolbar>}
      <ReportFilterControls
        basis={state.basis}
        defaultBasis={state.defaultBasis}
        filter={state.filter}
        funds={context.funds}
        tags={context.tags}
        programs={options.programs}
        currencies={options.currencies}
        currency={currency}
        actions={actions}
      />

      <div className="books-report__meta">
        <div className="financials-snapshot books-report__note" role="status">
          <span className="financials-snapshot__text">
            {complete.books
              ? <>Complete source snapshot loaded at {formatDateTime(complete.books.loadedAtISO)}.<span className="finance-label-wide"> Refresh after posting or editing entries.</span></>
              : `Loading complete ledger: ${complete.progress.toLocaleString()} records…`}
          </span>
          <button className="btn btn--sm" onClick={complete.refresh}><span>Refresh<span className="finance-label-wide"> complete report</span></span></button>
        </div>
        {context.canExport && !problem && <ReportPdfDownload societyId={context.societyId} report={pdfReport} filename={`${title} ${state.range.from} to ${state.range.to}`} />}
      </div>
      </ReportOptions>
      {complete.error && <p className="field__error" role="alert">{complete.error}</p>}

      {problem ? (
        <p className="books-report__note books-report__note--warn" role="alert">{problem}</p>
      ) : noPostings ? (
        <EmptyState
          icon={<BookOpen size={20} />}
          title="Nothing posted yet"
          description={filtered ? "No posted journal lines match these filters on this basis." : "Reports are built from posted journal entries. Post opening balances or bank transactions in the accounting workbench to see figures here."}
          action={
            filtered ? (
              <button type="button" className="btn btn--sm" onClick={actions.clearFilters}>Clear filters</button>
            ) : (
              <Link className="btn btn--sm" to="/app/financials/accounting">Open the workbench</Link>
            )
          }
        />
      ) : (
        <>
          {(report ?? comparison)?.warnings.map((warning) => (
            <p key={warning} className="books-report__note books-report__note--warn" role="alert">{warning}</p>
          ))}
          {filtered && (
            <p className="books-report__note">
              Filtered to {filterText ?? "a subset of lines"}. A single fund's, program's or tag's lines need not balance on their own.
            </p>
          )}
          {compareBudget ? (
            <p className="books-report__note">
              Actual, budget and the difference for {formatPeriodRange(state.range.from, state.range.to)}. Difference is positive when it's good news.{" "}
              <Link to="/app/financials/budgets">Edit budgets</Link>
            </p>
          ) : comparison ? (
            <p className="books-report__note">
              {formatPeriodRange(comparison.current.start, comparison.current.end)} beside {formatPeriodRange(comparison.prior.start, comparison.prior.end)}, with the change in dollars and percent. The percent is blank when the earlier amount is zero.
            </p>
          ) : <ReportChartStrip kind={kind} report={report} />}
          {budgetReport?.warnings.map((warning) => <p key={warning} className="books-report__note books-report__note--warn" role="alert">{warning}</p>)}
          <ReportTable<Meta>
            key={`${slug}:${state.frequency}:${compareBudget ? "budget" : comparing ? "compare" : "periods"}`}
            ariaLabel={title}
            columns={columns}
            rows={rows}
            currency={currency}
            loading={compareBudget ? budgetReport === undefined : comparing ? comparison === undefined : report === undefined}
            comparison={comparison ? { current: COMPARISON_CURRENT, prior: COMPARISON_PRIOR, deltaLabel: "Change $" } : null}
            onDrilldown={openDrill}
            drillColumn={columns.find((column) => column.emphasis)?.id}
            maxHeight="none"
            download={download}
            empty="Nothing to report for this range."
          />
        </>
      )}

      <ReportDrilldown books={complete.books} context={context} target={drill} basis={state.basis} filter={filter} filterText={filterText} currency={currency} onClose={() => setDrill(null)} />
    </section>
  );
}
