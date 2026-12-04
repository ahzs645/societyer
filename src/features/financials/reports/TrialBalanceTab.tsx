import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Scale } from "lucide-react";
import { ReportTable, type ReportColumn, type ReportRow } from "../../../components/ReportTable";
import { EmptyState } from "../../../components/ui";
import { formatDate, formatDateTime } from "../../../lib/format";
import { TRIAL_CREDIT, TRIAL_DEBIT, buildTrialBalanceReport, type BooksReportRow } from "../../../../shared/booksReports";
import { trialBalancePdfData } from "./brandedReportData";
import { ReportDrilldown, type DrillTarget } from "./ReportDrilldown";
import { ReportPdfDownload } from "./ReportPdfDownload";
import { BASIS_LABELS, describeFilter, isFiltered, toReportFilter } from "./reportFilters";
import { REPORT_PRESETS, formatPeriodRange, rangeProblem, shownRange } from "./reportPeriods";
import { PeriodControl, ReportFilterControls, ReportOptions, ReportToolbar, reportOptionsActive } from "./ReportToolbar";
import { useCompleteBooks } from "./useCompleteBooks";
import type { ReportState, ReportStateActions } from "./useReportState";
import type { ReportContext } from "./types";

type Meta = { drill?: BooksReportRow["drill"] };

const COLUMNS: ReportColumn[] = [
  { id: TRIAL_DEBIT, label: "Debit", title: "Debit" },
  { id: TRIAL_CREDIT, label: "Credit", title: "Credit" },
];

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
    drilldown: row.drill ? row.drilldown : false,
    meta: { drill: row.drill },
    children: row.children ? toTableRows(row.children) : undefined,
  }));
}

/**
 * Trial balance on the Reports page (/app/financials/reports/trial-balance):
 * every account's debit or credit for the chosen range, by date (not by a
 * stored fiscal-year label), with the same period control, filters, drill-down
 * and downloads as the statements.
 */
export function TrialBalanceTab({ context, state, actions }: { context: ReportContext; state: ReportState; actions: ReportStateActions }) {
  const filter = useMemo(() => toReportFilter(state.filter, context.tags.groupOf), [state.filter, context.tags]);
  const filterText = useMemo(
    () => describeFilter(state.filter, context.fundNames, { tagName: context.tags.tagName, groupName: (id) => context.tags.group(context.tags.groupOf(id) ?? "")?.name }),
    [state.filter, context.fundNames, context.tags],
  );
  const problem = rangeProblem(state.range);
  const range = useMemo(() => shownRange(state.range, state.today), [state.range, state.today]);
  const complete = useCompleteBooks(context.societyId);
  const report = useMemo(
    () => complete.books && !problem ? buildTrialBalanceReport({ ...complete.books, from: range.from, to: range.to, basis: state.basis, currency: state.currency, filter }) : undefined,
    [complete.books, problem, range.from, range.to, state.basis, state.currency, filter],
  );
  const [drill, setDrill] = useState<DrillTarget | null>(null);
  const [options, setOptions] = useState<{ programs: string[]; currencies: string[] }>({ programs: [], currencies: [] });
  useEffect(() => {
    if (report) setOptions({ programs: report.dimensionValues.programCode, currencies: report.currencies });
  }, [report]);

  const currency = report?.currency ?? state.currency ?? "CAD";
  const rangeText = formatPeriodRange(range.from, range.to);
  const rows = useMemo(() => (report ? toTableRows(report.rows) : []), [report]);
  const title = "Trial balance";
  const download = context.canExport
    ? { fileName: `${title} ${range.from} to ${range.to}`, sheetName: title, title: [context.societyName, title, `${BASIS_LABELS[state.basis]} basis · ${currency}`, rangeText, ...(filterText ? [filterText] : [])] }
    : undefined;
  const pdfReport = useMemo(() => report ? trialBalancePdfData(report, [
    `${BASIS_LABELS[report.basis]} basis · ${report.currency}`,
    `Period: ${rangeText}`,
    "Balance-sheet accounts at the end of the period; revenue and expenses for the period.",
    filterText ? `Filters: ${filterText}` : "Funds, programs and tags: all",
  ]) : undefined, [report, rangeText, filterText]);

  const openDrill = (row: ReportRow<Meta>, column: ReportColumn) => {
    const target = row.meta?.drill;
    if (!target) return;
    setDrill({
      accountIds: target.accountIds,
      scope: target.scope,
      from: target.scope === "balance" ? undefined : range.from,
      to: range.to,
      title: `${row.code ? `${row.code} · ` : ""}${row.title ?? String(row.label)}`,
      columnLabel: typeof column.label === "string" ? column.label : "Amount",
      totalCents: row.values?.[column.id] ?? null,
    });
  };
  const balanced = report ? report.totals.debitCents === report.totals.creditCents : true;

  return (
    <section className="books-report" aria-label={title}>
      <ReportToolbar label="Report period">
        <PeriodControl presets={REPORT_PRESETS} preset={state.preset} range={state.range} onPreset={actions.setPreset} onRange={actions.setRange} />
      </ReportToolbar>
      <ReportOptions active={reportOptionsActive(state.basis, state.defaultBasis, state.filter)}>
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
        {context.canExport && !problem && <ReportPdfDownload societyId={context.societyId} report={pdfReport} filename={`${title} ${range.from} to ${range.to}`} />}
      </div>
      </ReportOptions>
      {complete.error && <p className="field__error" role="alert">{complete.error}</p>}

      {problem ? (
        <p className="books-report__note books-report__note--warn" role="alert">{problem}</p>
      ) : report && report.postedLineCount === 0 ? (
        <EmptyState
          icon={<Scale size={20} />}
          title="Nothing posted yet"
          description={isFiltered(state.filter) ? "No posted journal lines match these filters on this basis." : "The trial balance lists every account's debit or credit from posted journal entries."}
          action={isFiltered(state.filter)
            ? <button type="button" className="btn btn--sm" onClick={actions.clearFilters}>Clear filters</button>
            : <Link className="btn btn--sm" to="/app/financials/journal-entries">Open journal entries</Link>}
        />
      ) : (
        <>
          {report?.warnings.map((warning) => <p key={warning} className="books-report__note books-report__note--warn" role="alert">{warning}</p>)}
          <p className="books-report__note">
            Asset, liability and net-asset balances at {formatDate(range.to)}; revenue and expenses for {rangeText}.
            {report && !report.filtered && balanced ? " Debits equal credits." : ""}
            {report?.filtered ? ` Filtered to ${filterText ?? "a subset of lines"}, so debits and credits need not balance.` : ""}
          </p>
          <ReportTable<Meta>
            ariaLabel={title}
            columns={COLUMNS}
            rows={rows}
            currency={currency}
            loading={!report}
            onDrilldown={openDrill}
            drillColumn={TRIAL_DEBIT}
            maxHeight="none"
            zeroAsDash
            download={download}
            empty="Nothing posted for this range."
          />
        </>
      )}
      <ReportDrilldown books={complete.books} context={context} target={drill} basis={state.basis} filter={filter} filterText={filterText} currency={currency} onClose={() => setDrill(null)} />
    </section>
  );
}
