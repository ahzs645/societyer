import { COMPARISON_CURRENT, COMPARISON_PRIOR, TRIAL_CREDIT, TRIAL_DEBIT, type BooksReport, type BooksReportRow, type ComparisonReport, type GeneralLedgerReport, type GroupedGeneralLedger, type TrialBalanceReport } from "../../../../shared/booksReports";
import type { BrandedReportChart, BrandedReportData, BrandedReportRow } from "./brandedReportTypes";
import { journalNumberOf } from "../../../../shared/journalNumbers";
import { accountLabel, contraLabel, lineDescription } from "./generalLedgerExport";

const monetary = (value: number | undefined, currency: string) => value === undefined ? "" : new Intl.NumberFormat("en-CA", { style: "currency", currency }).format(value / 100);

/** Flattens every row, including collapsed children, matching Excel/CSV exports. */
export function statementPdfRows(rows: BooksReportRow[], columnKeys: string[], currency: string, depth = 0): BrandedReportRow[] {
  return rows.flatMap((row) => [{
    key: row.id,
    kind: row.kind === "row" ? "data" as const : row.kind,
    depth,
    cells: [`${row.code ? `${row.code} · ` : ""}${row.label}${row.note ? ` — ${row.note}` : ""}`, ...columnKeys.map((key) => monetary(row.values?.[key], currency))],
  }, ...statementPdfRows(row.children ?? [], columnKeys, currency, depth + 1)]);
}

export function statementPdfCharts(report: BooksReport): BrandedReportChart[] {
  const labels = report.summary.map((point) => point.label);
  const series = (label: string, key: string, color: string, plotSign: 1 | -1 = 1) => ({ label, color, plotSign, values: report.summary.map((point) => point.values[key] ?? 0) });
  if (report.kind === "balance_sheet") return [{ title: "Working capital", description: "Current assets less current liabilities at each period end.", kind: "lines", labels, series: [series("Working capital", "workingCapital", "#245c46")] }];
  if (report.kind === "operations") return [{ title: "Revenue and expenses", description: "Revenue above the baseline, expenses below, and excess (deficiency) by period.", kind: "bars", labels, series: [series("Revenue", "revenue", "#245c46"), series("Expenses", "expenses", "#ba5b33", -1), series("Excess (net)", "net", "#315c9a")] }];
  return [
    { title: "Cash at period end", kind: "lines", curve: "step", labels, series: [series("Cash at period end", "ending", "#245c46")] },
    { title: "Cash in and out", kind: "bars", labels, series: [series("Cash in", "cashIn", "#245c46"), series("Cash out", "cashOut", "#ba5b33", -1), series("Net change", "movement", "#315c9a")] },
  ];
}

export function statementPdfData(report: BooksReport, title: string, filterSummary: string[]): BrandedReportData {
  const columns = report.periods.map((period) => ({ key: period.id, label: period.label, align: "right" as const }));
  if (report.totalColumn) columns.push({ key: report.totalColumn, label: "Total", align: "right" });
  return {
    title, currency: report.currency, filterSummary,
    columns: [{ key: "account", label: "Account", width: 2.4 }, ...columns],
    rows: statementPdfRows(report.rows, columns.map((column) => column.key), report.currency),
    charts: statementPdfCharts(report), warnings: report.warnings,
  };
}

/** A statement beside its comparison: both amounts, the change in dollars and in percent (blank on a zero base). */
export function comparisonPdfData(report: ComparisonReport, title: string, filterSummary: string[]): BrandedReportData {
  const percent = (current: number | undefined, prior: number | undefined) => {
    if (current === undefined && prior === undefined) return "";
    if (!prior) return "";
    const value = Math.round((((current ?? 0) - prior) / Math.abs(prior)) * 1000) / 10;
    return `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(1)}%`;
  };
  const flatten = (rows: BooksReportRow[], depth = 0): BrandedReportRow[] => rows.flatMap((row) => {
    const current = row.values?.[COMPARISON_CURRENT];
    const prior = row.values?.[COMPARISON_PRIOR];
    const change = current === undefined && prior === undefined ? undefined : (current ?? 0) - (prior ?? 0);
    return [{
      key: row.id,
      kind: row.kind === "row" ? "data" as const : row.kind,
      depth,
      cells: [`${row.code ? `${row.code} · ` : ""}${row.label}${row.note ? ` — ${row.note}` : ""}`, monetary(current, report.currency), monetary(prior, report.currency), monetary(change, report.currency), percent(current, prior)],
    }, ...flatten(row.children ?? [], depth + 1)];
  });
  return {
    title, currency: report.currency, filterSummary: filterSummary.filter(Boolean),
    columns: [
      { key: "account", label: "Account", width: 2.4 },
      { key: COMPARISON_CURRENT, label: report.current.label, align: "right" },
      { key: COMPARISON_PRIOR, label: report.prior.label, align: "right" },
      { key: "change", label: "Change $", align: "right" },
      { key: "changePercent", label: "Change %", align: "right" },
    ],
    rows: flatten(report.rows),
    warnings: report.warnings,
  };
}

/** The general ledger by account: heading, opening balance, lines, totals and closing balance per account. */
export function groupedLedgerPdfData(report: GroupedGeneralLedger, subtitle: string, filterSummary: string[]): BrandedReportData {
  const money = (value: number | undefined) => monetary(value, report.currency);
  const rows: BrandedReportRow[] = [];
  for (const group of report.groups) {
    const id = group.account.accountId;
    rows.push({ key: `${id}:head`, kind: "section", cells: [accountLabel(group.account), "", "", "", "", "", "", ""] });
    rows.push({ key: `${id}:opening`, kind: "subtotal", depth: 1, cells: [report.from, "", "Opening balance", "", "", "", "", money(group.openingBalanceCents)] });
    rows.push(...group.rows.map((row) => ({
      key: row.lineId,
      depth: 1,
      cells: [row.date, journalNumberOf(row) ?? "", contraLabel(row), [row.memo, lineDescription(row)].filter(Boolean).join(" — "), row.counterparty ?? "", row.debitCents ? money(row.debitCents) : "", row.creditCents ? money(row.creditCents) : "", money(row.balanceCents)],
    })));
    rows.push({ key: `${id}:total`, kind: "subtotal", depth: 1, cells: ["", "", "Total", "", "", money(group.debitCents), money(group.creditCents), ""] });
    rows.push({ key: `${id}:closing`, kind: "subtotal", depth: 1, cells: [report.to, "", "Closing balance", "", "", "", "", money(group.closingBalanceCents)] });
  }
  rows.push({ key: "totals", kind: "total", cells: ["", "", "Totals", "", "", money(report.totals.debitCents), money(report.totals.creditCents), ""] });
  return {
    title: "General ledger", subtitle, currency: report.currency, filterSummary,
    columns: [
      { key: "date", label: "Date", width: 0.9 }, { key: "entry", label: "Entry", width: 0.8 }, { key: "contra", label: "Contra account(s)", width: 1.3 },
      { key: "memo", label: "Memo / description", width: 1.9 }, { key: "party", label: "Vendor / customer", width: 1.2 },
      { key: "debit", label: "Debit", align: "right" }, { key: "credit", label: "Credit", align: "right" }, { key: "balance", label: "Balance", align: "right" },
    ],
    rows,
    warnings: [...report.warnings, ...(report.filtered ? ["Filters hide some lines. Opening, running and closing balances include every line on each account."] : [])],
  };
}

/** Trial balance: debit and credit per account, by section, with the totals. */
export function trialBalancePdfData(report: TrialBalanceReport, filterSummary: string[]): BrandedReportData {
  return {
    title: "Trial balance", currency: report.currency, filterSummary,
    columns: [{ key: "account", label: "Account", width: 2.4 }, { key: TRIAL_DEBIT, label: "Debit", align: "right" }, { key: TRIAL_CREDIT, label: "Credit", align: "right" }],
    rows: statementPdfRows(report.rows, [TRIAL_DEBIT, TRIAL_CREDIT], report.currency),
    warnings: report.warnings,
  };
}

export function ledgerPdfData(report: GeneralLedgerReport, filterSummary: string[]): BrandedReportData {
  const withBalance = Boolean(report.account);
  const rows: BrandedReportRow[] = [];
  if (report.account) rows.push({ key: "opening", kind: "subtotal", cells: [report.from, "Opening balance", "", "", "", "", "", monetary(report.account.openingBalanceCents, report.currency)] });
  rows.push(...report.rows.map((row) => ({ key: row.lineId, cells: [row.date, accountLabel(row.account), contraLabel(row), [row.memo, lineDescription(row)].filter(Boolean).join(" — "), row.counterparty ?? "", monetary(row.debitCents, report.currency), monetary(row.creditCents, report.currency), ...(withBalance ? [monetary(row.balanceCents, report.currency)] : [])] })));
  rows.push({ key: "totals", kind: "total", cells: ["", "Totals", "", "", "", monetary(report.totals.debitCents, report.currency), monetary(report.totals.creditCents, report.currency), ...(withBalance ? [""] : [])] });
  if (report.account) rows.push({ key: "closing", kind: "subtotal", cells: [report.to, "Closing balance", "", "", "", "", "", monetary(report.account.closingBalanceCents, report.currency)] });
  return {
    title: "General ledger", subtitle: report.account ? accountLabel(report.account) : "All accounts", currency: report.currency, filterSummary,
    columns: [
      { key: "date", label: "Date", width: 0.9 }, { key: "account", label: "Ledger account", width: 1.2 },
      { key: "contra", label: "Contra account(s)", width: 1.2 }, { key: "memo", label: "Memo / description", width: 1.8 },
      { key: "party", label: "Vendor / customer", width: 1.2 }, { key: "debit", label: "Debit", align: "right" },
      { key: "credit", label: "Credit", align: "right" }, ...(withBalance ? [{ key: "balance", label: "Balance", align: "right" as const }] : []),
    ], rows,
    warnings: [...report.warnings, ...(report.truncated ? [`Showing the first ${report.rows.length.toLocaleString()} lines; this PDF contains the same limited lines as the page. Totals cover every matching line. Narrow the range or choose an account for the rest.`] : [])],
  };
}
