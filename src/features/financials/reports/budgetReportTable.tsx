import type { ReportColumn, ReportRow } from "../../../components/ReportTable";
import type { BooksReportRow } from "../../../../shared/booksReports";
import type { BudgetColumn, BudgetReport, BudgetReportRow } from "../../../../shared/budgetVsActual";

export type BudgetRowMeta = { drill?: BooksReportRow["drill"] };

/** "+12.5%" / "−4.0%", or a dash when nothing was budgeted. */
export function formatBudgetRatio(ratio: number | null | undefined) {
  if (ratio == null || !Number.isFinite(ratio)) return "—";
  const percent = Math.round(ratio * 1000) / 10;
  if (percent === 0) return "0.0%";
  return `${percent > 0 ? "+" : "−"}${Math.abs(percent).toFixed(1)}%`;
}

/** Report columns for a budget comparison; Actual columns of the last range are emphasised. */
export function budgetTableColumns(report: BudgetReport, ranges: Array<{ id: string; start: string; end: string }>): ReportColumn[] {
  const last = ranges[ranges.length - 1]?.id;
  return report.columns.map((column) => ({
    id: column.id,
    label: column.label,
    title: column.title,
    emphasis: column.range === last && column.measure === "actual",
    help: column.measure === "diff"
      ? "Positive is favourable: revenue above budget, or expenses under budget."
      : column.measure === "pct"
        ? "The difference as a share of the budget. Blank when nothing was budgeted."
        : column.measure === "remaining"
          ? "The full-year budget less the actual so far: left to spend, or still to come in."
          : undefined,
  }));
}

function ratioTone(ratio: number | null | undefined) {
  if (ratio == null || ratio === 0) return "neutral";
  return ratio > 0 ? "good" : "bad";
}

/** Budget rows as ReportTable rows: percent columns become text cells with a favourable/unfavourable tone. */
export function budgetTableRows(rows: BudgetReportRow[], columns: BudgetColumn[]): ReportRow<BudgetRowMeta>[] {
  const pctColumns = columns.filter((column) => column.measure === "pct");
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
    drilldown: row.drill ? row.drilldown : false,
    cells: row.ratios
      ? Object.fromEntries(pctColumns.map((column) => [column.id, <span key={column.id} className={`budget-report__pct budget-report__pct--${ratioTone(row.ratios?.[column.id])}`}>{formatBudgetRatio(row.ratios?.[column.id])}</span>]))
      : undefined,
    meta: { drill: row.drill },
    children: row.children ? budgetTableRows(row.children, columns) : undefined,
  }));
}
