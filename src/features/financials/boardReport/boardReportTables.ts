/**
 * The board report's sections as report tables (the rows and columns the
 * shared <ReportTable> draws, the Excel sheet writer reads and the branded
 * PDF prints), built from the shared report builders' output and the board
 * report's own figures (shared/boardReport.ts). Nothing here computes a
 * figure; it lays figures out.
 */
import type { ReportColumn, ReportComparison, ReportRow } from "../../../components/ReportTable";
import { COMPARISON_CURRENT, COMPARISON_PRIOR, type BooksReport, type BooksReportRow, type ComparisonReport } from "../../../../shared/booksReports";
import type { AgingReport } from "../../../../shared/agingReport";
import type { CashPosition, ClaimsByPersonRow, FundMovementRow } from "../../../../shared/boardReport";
import { formatDate } from "../../../lib/format";
import { formatPeriodRange } from "../reports/reportPeriods";

export type DrillMeta = { drill?: BooksReportRow["drill"] };

/** A section's table: what the page shows, the workbook writes and the PDF prints. */
export type BoardTable = {
  id: string;
  title: string;
  labelHeader: string;
  columns: ReportColumn[];
  /** The columns a phone shows (the rest are in the downloads). */
  phoneColumns?: string[];
  rows: ReportRow<DrillMeta>[];
  comparison: ReportComparison | null;
  currency: string;
  /** Lines printed under the title in the PDF and above the sheet in Excel. */
  notes: string[];
};

export function toTableRows(rows: BooksReportRow[]): ReportRow<DrillMeta>[] {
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
    meta: { drill: row.drill },
    children: row.children ? toTableRows(row.children) : undefined,
  }));
}

/** A statement for the period, beside the comparison period when there is one. */
export function statementTable(id: string, title: string, report: BooksReport | ComparisonReport, notes: string[], asAt: boolean): BoardTable {
  if ("current" in report) {
    const column = (period: ComparisonReport["current"], emphasis: boolean): ReportColumn => ({
      id: period.id,
      label: asAt ? formatDate(period.end) : formatPeriodRange(period.start, period.end),
      title: asAt ? `As at ${formatDate(period.end)}` : formatPeriodRange(period.start, period.end),
      emphasis,
    });
    return {
      id,
      title,
      labelHeader: "Account",
      columns: [column(report.current, true), column(report.prior, false)],
      rows: toTableRows(report.rows),
      comparison: { current: COMPARISON_CURRENT, prior: COMPARISON_PRIOR, deltaLabel: "Change $" },
      currency: report.currency,
      notes,
    };
  }
  const period = report.periods[0];
  return {
    id,
    title,
    labelHeader: "Account",
    columns: period ? [{ id: period.id, label: asAt ? formatDate(period.end) : formatPeriodRange(period.start, period.end), title: asAt ? `As at ${formatDate(period.end)}` : formatPeriodRange(period.start, period.end), emphasis: true }] : [],
    rows: toTableRows(report.rows),
    comparison: null,
    currency: report.currency,
    notes,
  };
}

export function cashTable(cash: CashPosition, range: { from: string; to: string }, notes: string[]): BoardTable {
  return {
    id: "cash",
    title: "Cash position by account",
    labelHeader: "Account",
    columns: [
      { id: "opening", label: "At the start", title: `Balance at the start of ${formatDate(range.from)}` },
      { id: "in", label: "Money in" },
      { id: "out", label: "Money out" },
      { id: "closing", label: "At the end", title: `Balance at the end of ${formatDate(range.to)}`, emphasis: true },
    ],
    phoneColumns: ["closing"],
    rows: [
      ...cash.rows.map((row): ReportRow<DrillMeta> => ({
        id: row.accountId,
        kind: "row",
        label: row.name,
        code: row.code ?? undefined,
        values: { opening: row.openingCents, in: row.inCents, out: -row.outCents, closing: row.closingCents },
        meta: { drill: { accountIds: [row.accountId], scope: "balance" } },
        drilldown: true,
      })),
      ...(cash.rows.length > 1 ? [{ id: "total", kind: "total" as const, label: "Total cash", values: { opening: cash.totals.openingCents, in: cash.totals.inCents, out: -cash.totals.outCents, closing: cash.totals.closingCents } }] : []),
    ],
    comparison: null,
    currency: cash.currency,
    notes,
  };
}

export function fundTable(rows: FundMovementRow[], totals: { openingCents: number; changeCents: number; closingCents: number }, currency: string, notes: string[]): BoardTable {
  return {
    id: "funds",
    title: "Net assets by fund",
    labelHeader: "Fund",
    columns: [
      { id: "opening", label: "At the start" },
      { id: "change", label: "Change" },
      { id: "closing", label: "At the end", emphasis: true },
    ],
    phoneColumns: ["change", "closing"],
    rows: [
      ...rows.map((row): ReportRow<DrillMeta> => ({ id: row.key, kind: "row", label: row.name, note: row.restricted ? undefined : "Lines with no fund", values: { opening: row.openingCents, change: row.changeCents, closing: row.closingCents } })),
      ...(rows.length > 1 ? [{ id: "total", kind: "total" as const, label: "Total net assets", values: { opening: totals.openingCents, change: totals.changeCents, closing: totals.closingCents } }] : []),
    ],
    comparison: null,
    currency,
    notes,
  };
}

export type GrantRow = { grantId: string; title: string; funder?: string; purpose?: string; inflowCents: number; outflowCents: number; balanceCents: number };

export function grantTable(grants: GrantRow[], notes: string[]): BoardTable {
  return {
    id: "grants",
    title: "Restricted grants",
    labelHeader: "Grant",
    columns: [
      { id: "in", label: "Received" },
      { id: "out", label: "Spent" },
      { id: "left", label: "Left to spend", emphasis: true },
    ],
    phoneColumns: ["left"],
    rows: [
      ...grants.map((grant): ReportRow<DrillMeta> => ({ id: grant.grantId, kind: "row", label: grant.title, note: [grant.funder, grant.purpose].filter(Boolean).join(" · ") || undefined, values: { in: grant.inflowCents, out: -grant.outflowCents, left: grant.balanceCents } })),
      ...(grants.length > 1 ? [{ id: "total", kind: "total" as const, label: "Total", values: { in: grants.reduce((sum, grant) => sum + grant.inflowCents, 0), out: -grants.reduce((sum, grant) => sum + grant.outflowCents, 0), left: grants.reduce((sum, grant) => sum + grant.balanceCents, 0) } }] : []),
    ],
    comparison: null,
    currency: "CAD",
    notes,
  };
}

const AGING_SHOWN = 6;

/** An aging summary: the largest balances by customer or vendor, the rest together, and the totals by age. */
export function agingTable(report: AgingReport, notes: string[]): BoardTable {
  const party = report.kind === "payable" ? "Vendor" : "Customer";
  // Receivables with customer credit held: its own negative column and a net total, as on the Reports page's aging.
  const columns: ReportColumn[] = [
    ...report.buckets.map((bucket) => ({ id: bucket.id, label: bucket.overdue ? `${bucket.label} days` : bucket.label, title: bucket.overdue ? `${bucket.label} days overdue` : "Not yet due" })),
    { id: "overdue", label: "Overdue" },
    ...(report.hasCredits ? [{ id: "credit", label: "Unapplied credit", title: "Customer credit held, not yet applied to an invoice" }] : []),
    report.hasCredits ? { id: "total", label: "Net owed", title: "Open invoices less unapplied credit", emphasis: true } : { id: "total", label: "Total", emphasis: true },
  ];
  const shown = report.rows.slice(0, AGING_SHOWN);
  const rest = report.rows.slice(AGING_SHOWN);
  const values = (row: { values: Record<string, number>; overdueCents: number; totalCents: number; unappliedCreditCents: number }) => ({ ...row.values, overdue: row.overdueCents, ...(report.hasCredits ? { credit: row.unappliedCreditCents } : {}), total: row.totalCents });
  const sum = (key: string) => rest.reduce((total, row) => total + (key === "overdue" ? row.overdueCents : key === "total" ? row.totalCents : key === "credit" ? row.unappliedCreditCents : row.values[key] ?? 0), 0);
  return {
    id: report.kind === "payable" ? "payables" : "receivables",
    title: report.kind === "payable" ? "Payables aging" : "Receivables aging",
    labelHeader: party,
    columns,
    phoneColumns: ["overdue", "total"],
    rows: report.rows.length === 0 ? [] : [
      ...shown.map((row): ReportRow<DrillMeta> => ({ id: row.key, kind: "row", label: row.name, values: values(row) })),
      ...(rest.length ? [{ id: "others", kind: "row" as const, label: `${rest.length} other ${party.toLowerCase()}s`, values: Object.fromEntries(columns.map((column) => [column.id, sum(column.id)])) }] : []),
      { id: "total", kind: "total", label: "Total", values: values({ values: report.totals.values, overdueCents: report.totals.overdueCents, totalCents: report.totals.totalCents, unappliedCreditCents: report.totals.unappliedCreditCents }) },
    ],
    comparison: null,
    currency: report.currency,
    notes,
  };
}

export function claimsTable(rows: ClaimsByPersonRow[], currency: string, notes: string[]): BoardTable {
  const shown = rows.filter((row) => row.currency === currency);
  const total = (key: "awaitingCents" | "toPayCents" | "paidInPeriodCents") => shown.reduce((sum, row) => sum + row[key], 0);
  return {
    id: "claims",
    title: "Expense claims by person",
    labelHeader: "Person",
    columns: [
      { id: "awaiting", label: "Waiting for approval" },
      { id: "toPay", label: "Approved, to pay", emphasis: true },
      { id: "paid", label: "Paid in the period" },
    ],
    phoneColumns: ["awaiting", "toPay"],
    rows: shown.length === 0 ? [] : [
      ...shown.map((row): ReportRow<DrillMeta> => ({ id: row.key, kind: "row", label: row.name, values: { awaiting: row.awaitingCents, toPay: row.toPayCents, paid: row.paidInPeriodCents } })),
      ...(shown.length > 1 ? [{ id: "total", kind: "total" as const, label: "Total", values: { awaiting: total("awaitingCents"), toPay: total("toPayCents"), paid: total("paidInPeriodCents") } }] : []),
    ],
    comparison: null,
    currency,
    notes,
  };
}

/** A row of `fundingSources.rollup`: one source's money in the period, from every register that records it. */
export type FundingMixRow = {
  key: string;
  name: string;
  sourceType?: string;
  observedFrom?: string[];
  collectionAgents?: string[];
  collectionFrequencies?: string[];
  nextExpectedCollectionDate?: string;
  receivedCents: number;
  plannedCents: number;
};
export type FundingRollup = { rows: FundingMixRow[]; totalReceivedCents: number; totalPlannedCents: number };

const FUNDING_SHOWN = 8;

/** The funding mix: the largest sources, the rest together, and the totals. */
export function fundingMixTable(rollup: FundingRollup, notes: string[]): BoardTable {
  const shown = rollup.rows.slice(0, FUNDING_SHOWN);
  const rest = rollup.rows.slice(FUNDING_SHOWN);
  const detail = (row: FundingMixRow) => [
    row.sourceType,
    row.observedFrom?.join(", ") || "register",
    row.collectionAgents?.length ? `via ${row.collectionAgents.join(", ")}` : "",
    row.collectionFrequencies?.length ? row.collectionFrequencies.join(", ") : "",
    row.nextExpectedCollectionDate ? `next ${formatDate(row.nextExpectedCollectionDate)}` : "",
  ].filter(Boolean).join(" · ");
  return {
    id: "funding",
    title: "Funding mix",
    labelHeader: "Source",
    columns: [{ id: "received", label: "Received", emphasis: true }, { id: "expected", label: "Expected" }],
    phoneColumns: ["received"],
    rows: rollup.rows.length === 0 ? [] : [
      ...shown.map((row): ReportRow<DrillMeta> => ({ id: row.key, kind: "row", label: row.name, note: detail(row), values: { received: row.receivedCents, expected: row.plannedCents || null } })),
      ...(rest.length ? [{ id: "others", kind: "row" as const, label: `${rest.length} other sources`, values: { received: rest.reduce((sum, row) => sum + row.receivedCents, 0), expected: rest.reduce((sum, row) => sum + row.plannedCents, 0) || null } }] : []),
      { id: "total", kind: "total", label: "Total", values: { received: rollup.totalReceivedCents, expected: rollup.totalPlannedCents || null } },
    ],
    comparison: null,
    currency: "CAD",
    notes,
  };
}

/** The table as a phone shows it: only its phone columns, when it names them. */
export function forPhone(table: BoardTable, isMobile: boolean): ReportColumn[] {
  if (!isMobile || !table.phoneColumns) return table.columns;
  const keep = new Set(table.phoneColumns);
  return table.columns.filter((column) => keep.has(column.id));
}
