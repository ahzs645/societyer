/**
 * Aging report downloads: the same rows as the page (one per customer or
 * vendor, then its documents indented under it, then the totals), as an
 * Excel/CSV sheet and as branded PDF data.
 */
import type { XlsxColumn, XlsxRowInput, XlsxSheet } from "../../../lib/xlsx/types";
import type { AgingReport } from "../../../../shared/agingReport";
import type { BrandedReportData, BrandedReportRow } from "./brandedReportTypes";

export const AGING_TITLES = { receivable: "Receivables aging", payable: "Payables aging" } as const;
export const AGING_PARTY = { receivable: "Customer", payable: "Vendor" } as const;

/** "Days overdue" or "Days since the document date". */
export function agingAgeLabel(report: Pick<AgingReport, "ageBy">) {
  return report.ageBy === "document" ? "Days old" : "Days overdue";
}

const percentText = (share: number | null) => (share == null ? "" : `${(Math.round(share * 1000) / 10).toFixed(1)}%`);

export function agingSheet(report: AgingReport, title: string[]): XlsxSheet {
  const money = (header: string): XlsxColumn => ({ header, type: "accounting", cents: true, currency: report.currency });
  const columns: XlsxColumn[] = [
    { header: AGING_PARTY[report.kind] },
    { header: "Document" },
    { header: report.kind === "payable" ? "Bill date" : "Invoice date", type: "date" },
    { header: "Due", type: "date" },
    { header: agingAgeLabel(report), type: "integer" },
    ...report.buckets.map((bucket) => money(bucket.label)),
    // Receivables: customers' unapplied credit, in the total so it ties to receivables less credits.
    ...(report.hasCredits ? [money("Unapplied credit")] : []),
    money(report.hasCredits ? "Net owed" : "Total"),
    { header: "% of total", type: "percent" },
  ];
  const credit = (cents: number) => (report.hasCredits ? [cents || null] : []);
  const rows: XlsxRowInput[] = [];
  for (const row of report.rows) {
    rows.push({ cells: [row.name, "", null, null, null, ...report.buckets.map((bucket) => row.values[bucket.id] || null), ...credit(row.unappliedCreditCents), row.totalCents, row.share], style: "subtotal" });
    for (const document of row.documents) {
      rows.push([
        { value: row.name, indent: 1 },
        document.number,
        document.documentDate || null,
        document.dueDate || null,
        document.ageDays,
        ...report.buckets.map((bucket) => (bucket.id === document.bucketId ? document.openCents : null)),
        ...credit(0),
        document.openCents,
        null,
      ]);
    }
  }
  rows.push({ cells: ["Total", "", null, null, null, ...report.buckets.map((bucket) => report.totals.values[bucket.id]), ...credit(report.totals.unappliedCreditCents), report.totals.totalCents, report.totals.totalCents ? 1 : null], style: "total" });
  return { name: AGING_TITLES[report.kind], columns, rows, title };
}

export function agingPdfData(report: AgingReport, filterSummary: string[]): BrandedReportData {
  const money = (cents: number | undefined) => (cents ? new Intl.NumberFormat("en-CA", { style: "currency", currency: report.currency }).format(cents / 100) : "");
  const credit = (cents: number) => (report.hasCredits ? [money(cents)] : []);
  const rows: BrandedReportRow[] = [];
  for (const row of report.rows) {
    rows.push({ key: row.key, kind: "subtotal", cells: [row.name, ...report.buckets.map((bucket) => money(row.values[bucket.id])), ...credit(row.unappliedCreditCents), money(row.totalCents) || "$0.00", percentText(row.share)] });
    for (const document of row.documents) {
      rows.push({
        key: `${row.key}:${document.id}`,
        depth: 1,
        cells: [`${document.number} · due ${document.dueDate}`, ...report.buckets.map((bucket) => (bucket.id === document.bucketId ? money(document.openCents) : "")), ...credit(0), money(document.openCents), ""],
      });
    }
  }
  rows.push({ key: "total", kind: "total", cells: ["Total", ...report.buckets.map((bucket) => money(report.totals.values[bucket.id])), ...credit(report.totals.unappliedCreditCents), money(report.totals.totalCents) || "$0.00", report.totals.totalCents ? "100.0%" : ""] });
  return {
    title: AGING_TITLES[report.kind],
    subtitle: `As of ${report.asOf}`,
    currency: report.currency,
    filterSummary,
    columns: [
      { key: "party", label: AGING_PARTY[report.kind], width: 2.2 },
      ...report.buckets.map((bucket) => ({ key: bucket.id, label: bucket.label, align: "right" as const })),
      ...(report.hasCredits ? [{ key: "credit", label: "Unapplied credit", align: "right" as const }] : []),
      { key: "total", label: report.hasCredits ? "Net owed" : "Total", align: "right" },
      { key: "share", label: "% of total", align: "right" },
    ],
    rows,
    charts: [{ title: "Open amount by age", kind: "bars", labels: report.buckets.map((bucket) => bucket.label), series: [{ label: "Open amount", color: "#315c9a", values: report.buckets.map((bucket) => report.totals.values[bucket.id]) }] }],
  };
}
