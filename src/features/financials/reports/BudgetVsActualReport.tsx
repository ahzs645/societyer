import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "convex/react";
import { Target } from "lucide-react";
import { api } from "@/lib/convexApi";
import { ReportTable, type ReportColumn, type ReportRow } from "../../../components/ReportTable";
import { EmptyState } from "../../../components/ui";
import { Segmented } from "../../../components/primitives";
import { Select } from "../../../components/Select";
import { formatDateTime } from "../../../lib/format";
import { addIsoDays, fiscalYearOf, isIsoDate } from "../../../../shared/booksReports";
import { budgetFiscalYearLabelFor } from "../../../../shared/budgetPhasing";
import { buildBudgetVsActual, type BudgetGroupBy, type BudgetLineRow, type BudgetRange } from "../../../../shared/budgetVsActual";
import { ReportControl } from "../components/FinanceReportControls";
import { useCompleteBooks } from "./useCompleteBooks";
import { ReportDrilldown, type DrillTarget } from "./ReportDrilldown";
import { budgetTableColumns, budgetTableRows, type BudgetRowMeta } from "./budgetReportTable";
import { BASIS_LABELS, describeFilter, isFiltered, toReportFilter } from "./reportFilters";
import { REPORT_PRESETS, booksFiscalCalendar, formatPeriodRange, rangeProblem } from "./reportPeriods";
import type { FiscalYearBasis } from "../../../../shared/fiscalYearWindow";
import { PeriodControl, ReportFilterControls, ReportOptions, ReportToolbar, reportOptionsActive } from "./ReportToolbar";
import { useIsMobile } from "../../../lib/useIsMobile";
import type { ReportState, ReportStateActions } from "./useReportState";
import type { BooksSettingsView, ReportContext } from "./types";

type BudgetMode = "month" | "ytd" | "custom";
const MODES: Array<{ id: BudgetMode; label: string }> = [
  { id: "month", label: "Month" },
  { id: "ytd", label: "Year to date" },
  { id: "custom", label: "Custom range" },
];
const GROUPS: Array<{ value: BudgetGroupBy; label: string }> = [
  { value: "none", label: "By account" },
  { value: "program", label: "By program" },
  { value: "fund", label: "By fund" },
  { value: "grant", label: "By grant" },
];

const isMode = (value: unknown): value is BudgetMode => value === "month" || value === "ytd" || value === "custom";
const isGroup = (value: unknown): value is BudgetGroupBy => value === "none" || value === "program" || value === "fund" || value === "grant";

function monthEnd(month: string) {
  const [year, value] = month.split("-").map(Number);
  return addIsoDays(`${value === 12 ? year + 1 : year}-${String(value === 12 ? 1 : value + 1).padStart(2, "0")}-01`, -1);
}

/** The ranges a budget comparison covers: a month with its year to date, the year to date, or a custom range. */
export function budgetRanges(mode: BudgetMode, month: string, custom: { from: string; to: string }, basis: FiscalYearBasis) {
  if (mode === "custom") {
    return { ranges: [{ id: "range", label: formatPeriodRange(custom.from, custom.to), start: custom.from, end: custom.to }] as BudgetRange[], annual: null };
  }
  const start = `${month}-01`;
  const end = monthEnd(month);
  const fiscal = fiscalYearOf(start, basis);
  const ytd: BudgetRange = { id: "ytd", label: "Year to date", start: fiscal.start, end };
  const ranges: BudgetRange[] = mode === "month" ? [{ id: "month", label: formatPeriodRange(start, end), start, end }, ytd] : [ytd];
  return { ranges, annual: { start: fiscal.start, end: fiscal.end, label: fiscal.label } };
}

/**
 * Budget vs actual (/app/financials/reports/budget): budget, actual and the
 * difference in dollars and percent for a month and its year to date, the
 * year to date, or any range, grouped by account, program, fund or grant.
 */
export function BudgetVsActualReport({ context, settings, state, actions }: { context: ReportContext; settings: BooksSettingsView; state: ReportState; actions: ReportStateActions }) {
  const [params, setParams] = useSearchParams();
  const mode: BudgetMode = isMode(params.get("bmode")) ? (params.get("bmode") as BudgetMode) : "month";
  const groupBy: BudgetGroupBy = isGroup(params.get("bgroup")) ? (params.get("bgroup") as BudgetGroupBy) : "none";
  const isMobile = useIsMobile();
  const rawMonth = params.get("bmonth") ?? "";
  const month = /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : state.today.slice(0, 7);
  const setParam = (key: string, value: string | null) => setParams((current) => {
    const next = new URLSearchParams(current);
    if (value) next.set(key, value);
    else next.delete(key);
    return next;
  }, { replace: true });

  const grants = useQuery(api.grants.list, { societyId: context.societyId }) as Array<{ _id: string; title: string }> | undefined;
  const complete = useCompleteBooks(context.societyId);
  const filter = useMemo(() => toReportFilter(state.filter, context.tags.groupOf), [state.filter, context.tags]);
  const filterText = useMemo(
    () => describeFilter(state.filter, context.fundNames, { tagName: context.tags.tagName, groupName: (id) => context.tags.group(context.tags.groupOf(id) ?? "")?.name }),
    [state.filter, context.fundNames, context.tags],
  );
  const problem = mode === "custom" ? rangeProblem(state.range) : null;
  const { ranges, annual } = useMemo(() => budgetRanges(mode, month, state.range, booksFiscalCalendar(settings)), [mode, month, state.range, settings]);
  const report = useMemo(() => complete.books && !problem ? buildBudgetVsActual({
    accounts: complete.books.accounts,
    entries: complete.books.entries,
    lines: complete.books.lines,
    budgets: complete.books.budgets as BudgetLineRow[],
    fiscalYearEnd: settings.fiscalYearEnd ?? null,
    ranges,
    annual,
    groupBy,
    basis: state.basis,
    currency: state.currency,
    filter,
    names: { funds: context.fundNames, grants: new Map((grants ?? []).map((grant) => [String(grant._id), grant.title])) },
  }) : undefined, [complete.books, problem, settings.fiscalYearEnd, ranges, annual, groupBy, state.basis, state.currency, filter, context.fundNames, grants]);
  const programs = useMemo(() => {
    const codes = new Set<string>();
    for (const line of complete.books?.lines ?? []) if (line.programCode?.trim()) codes.add(line.programCode.trim());
    for (const row of complete.books?.budgets ?? []) if (typeof row.programCode === "string" && row.programCode.trim()) codes.add(row.programCode.trim());
    return [...codes].sort((a, b) => a.localeCompare(b));
  }, [complete.books]);
  const [drill, setDrill] = useState<DrillTarget | null>(null);
  const columns: ReportColumn[] = useMemo(() => (report ? budgetTableColumns(report, ranges) : []), [report, ranges]);
  const rows: ReportRow<BudgetRowMeta>[] = useMemo(() => (report ? budgetTableRows(report.rows, report.columns) : []), [report]);
  const currency = report?.currency ?? state.currency ?? "CAD";
  const budgetYear = annual ? budgetFiscalYearLabelFor(annual.end, settings.fiscalYearEnd) : null;
  const title = "Budget vs actual";
  const rangeText = ranges.map((range) => `${range.label}: ${formatPeriodRange(range.start, range.end)}`).join(" · ");

  const openDrill = (row: ReportRow<BudgetRowMeta>, column: ReportColumn) => {
    const target = row.meta?.drill;
    const measure = report?.columns.find((candidate) => candidate.id === column.id);
    const range = ranges.find((candidate) => candidate.id === measure?.range);
    if (!target || !range || measure?.measure !== "actual") return;
    setDrill({ accountIds: target.accountIds, scope: "period", from: range.start, to: range.end, title: `${row.code ? `${row.code} · ` : ""}${row.title ?? String(row.label)}`, columnLabel: String(column.label), totalCents: row.values?.[column.id] ?? null });
  };

  const groupControl = (
    <ReportControl label="Group">
      <Select<BudgetGroupBy> size="sm" value={groupBy} onChange={(next) => setParam("bgroup", next === "none" ? null : next)} options={GROUPS} aria-label="Group rows" />
    </ReportControl>
  );

  return (
    <section className="books-report budget-report" aria-label={title}>
      <ReportToolbar label="Budget period">
        {isMobile ? (
          <ReportControl label="Compare">
            <Select<BudgetMode> size="sm" value={mode} onChange={(next) => setParam("bmode", next === "month" ? null : next)} options={MODES.map((item) => ({ value: item.id, label: item.label }))} aria-label="Compare" />
          </ReportControl>
        ) : (
          <div className="books-report-toolbar__group" role="group" aria-label="Compare">
            <Segmented<BudgetMode> value={mode} onChange={(next) => setParam("bmode", next === "month" ? null : next)} items={MODES} />
          </div>
        )}
        {mode === "custom" ? (
          <PeriodControl presets={REPORT_PRESETS} preset={state.preset} range={state.range} onPreset={actions.setPreset} onRange={actions.setRange} />
        ) : (
          <ReportControl label={mode === "month" ? "Month" : "Through"}>
            <input
              className="input input--sm budget-report__month"
              type="month"
              aria-label={mode === "month" ? "Month" : "Year to date through"}
              value={month}
              onChange={(event) => setParam("bmonth", /^\d{4}-\d{2}$/.test(event.target.value) && isIsoDate(`${event.target.value}-01`) ? event.target.value : null)}
            />
          </ReportControl>
        )}
        {!isMobile && groupControl}
      </ReportToolbar>
      <ReportOptions active={reportOptionsActive(state.basis, state.defaultBasis, state.filter) + (groupBy === "none" ? 0 : 1)}>
      {isMobile && <ReportToolbar label="Rows">{groupControl}</ReportToolbar>}
      <ReportFilterControls
        basis={state.basis}
        defaultBasis={state.defaultBasis}
        filter={state.filter}
        funds={context.funds}
        tags={context.tags}
        programs={programs}
        currencies={report?.currencies ?? []}
        currency={currency}
        actions={actions}
      />
      <div className="financials-snapshot books-report__note" role="status">
        <span className="financials-snapshot__text">
          {complete.books
            ? <>Complete source snapshot loaded at {formatDateTime(complete.books.loadedAtISO)}.<span className="finance-label-wide"> Refresh after posting entries or changing budgets.</span></>
            : `Loading complete ledger: ${complete.progress.toLocaleString()} records…`}
        </span>
        <button className="btn btn--sm" onClick={complete.refresh}><span>Refresh<span className="finance-label-wide"> report</span></span></button>
      </div>
      </ReportOptions>
      {complete.error && <p className="field__error" role="alert">{complete.error}</p>}
      {problem ? (
        <p className="books-report__note books-report__note--warn" role="alert">{problem}</p>
      ) : report && report.budgetLineCount === 0 && report.postedLineCount === 0 ? (
        <EmptyState
          icon={<Target size={20} />}
          title="No budget or posted figures for this period"
          description={isFiltered(state.filter) ? "Nothing budgeted or posted matches these filters." : "Add budget lines with a monthly spread, then compare them with what's posted."}
          action={<Link className="btn btn--sm" to="/app/financials/budgets">Open budgets</Link>}
        />
      ) : (
        <>
          {report?.warnings.map((warning) => <p key={warning} className="books-report__note books-report__note--warn" role="alert">{warning}</p>)}
          <p className="books-report__note">
            {budgetYear ? `Budget from the ${budgetYear} budget lines, spread by month. ` : "Budget from each line's monthly spread. "}
            Difference is positive when it's good news: revenue above budget or spending under it.{" "}
            <Link to="/app/financials/budgets">Edit budgets</Link>
          </p>
          <ReportTable<BudgetRowMeta>
            key={`${mode}:${groupBy}`}
            ariaLabel={title}
            columns={columns}
            rows={rows}
            currency={currency}
            loading={report === undefined}
            onDrilldown={openDrill}
            drillColumn={columns.find((column) => column.emphasis)?.id}
            maxHeight="none"
            empty="Nothing budgeted or posted for this period."
            download={context.canExport ? {
              fileName: `${title} ${ranges[ranges.length - 1]?.end ?? ""}`,
              sheetName: title,
              title: [context.societyName, title, `${BASIS_LABELS[state.basis]} basis · ${currency}`, rangeText, ...(filterText ? [filterText] : [])],
            } : undefined}
          />
        </>
      )}
      <ReportDrilldown books={complete.books} context={context} target={drill} basis={state.basis} filter={filter} filterText={filterText} currency={currency} onClose={() => setDrill(null)} />
    </section>
  );
}
