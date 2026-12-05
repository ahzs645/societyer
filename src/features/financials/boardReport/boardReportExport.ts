/**
 * The board report's downloads: one branded PDF (the organization's report
 * template, as the Reports page prints) and one Excel workbook with a sheet
 * per section. Both carry the same tables as the page, with every row
 * (collapsed rows included) and every column (phones see fewer).
 */
import type { ReportRow } from "../../../components/ReportTable";
import { nodeText, reportTableSheet } from "../../../lib/xlsx/reportSheet";
import type { XlsxSheet, XlsxWorkbook } from "../../../lib/xlsx";
import type { BrandedReportData, BrandedReportRow, BrandedReportSection } from "../reports/brandedReportTypes";
import type { BoardTable, DrillMeta } from "./boardReportTables";

export type NotableItem = { key: string; date: string; title: string; detail: string; amountCents: number | null };

const money = (cents: number | null | undefined, currency: string) =>
  cents == null ? "" : new Intl.NumberFormat("en-CA", { style: "currency", currency }).format(cents / 100);

const percent = (current: number | undefined, prior: number | undefined) => {
  if (!prior) return "";
  const value = Math.round((((current ?? 0) - prior) / Math.abs(prior)) * 1000) / 10;
  return `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(1)}%`;
};

function pdfRows(table: BoardTable, rows: ReportRow<DrillMeta>[], depth = 0): BrandedReportRow[] {
  return rows.flatMap((row) => {
    const values = row.values ?? {};
    const cells = [
      `${row.code ? `${row.code} · ` : ""}${nodeText(row.label)}${row.note ? ` — ${nodeText(row.note)}` : ""}`,
      // Text cells (the budget's Difference %) print as shown; amounts as money.
      ...table.columns.map((column) => (values[column.id] == null && row.cells?.[column.id] != null ? nodeText(row.cells[column.id]) : money(values[column.id], table.currency))),
    ];
    if (table.comparison) {
      const current = values[table.comparison.current] ?? undefined;
      const prior = values[table.comparison.prior] ?? undefined;
      const hasAny = current != null || prior != null;
      cells.push(hasAny ? money((current ?? 0) - (prior ?? 0), table.currency) : "", hasAny ? percent(current ?? undefined, prior ?? undefined) : "");
    }
    return [
      { key: `${table.id}:${row.id}`, kind: row.kind === "row" ? "data" as const : row.kind, depth, cells },
      ...pdfRows(table, row.children ?? [], depth + 1),
    ];
  });
}

function pdfSection(table: BoardTable): BrandedReportSection {
  return {
    title: table.title,
    description: table.notes.filter(Boolean).join(" "),
    columns: [
      { key: "label", label: table.labelHeader, width: 2.4 },
      ...table.columns.map((column) => ({ key: column.id, label: nodeText(column.label), align: "right" as const })),
      ...(table.comparison ? [{ key: "change", label: "Change $", align: "right" as const }, { key: "changePercent", label: "Change %", align: "right" as const }] : []),
    ],
    rows: table.rows.length ? pdfRows(table, table.rows) : [{ key: `${table.id}:empty`, kind: "note", cells: ["Nothing to report for this period.", ...table.columns.map(() => "")] }],
  };
}

export function boardReportPdf({ title, subtitle, summary, tables, notable, currency }: {
  title: string;
  subtitle: string;
  summary: string[];
  tables: BoardTable[];
  notable: NotableItem[];
  currency: string;
}): BrandedReportData {
  return {
    title,
    subtitle,
    currency,
    filterSummary: summary,
    sections: [
      ...tables.map(pdfSection),
      {
        title: "Notable items",
        description: "Large entries, changes to closed periods and bank accounts behind on reconciliation.",
        columns: [{ key: "date", label: "Date", width: 0.9 }, { key: "item", label: "Item", width: 2.6 }, { key: "amount", label: "Amount", align: "right" }],
        rows: notable.length
          ? notable.map((item) => ({ key: item.key, cells: [item.date, `${item.title}${item.detail ? ` — ${item.detail}` : ""}`, money(item.amountCents, currency)] }))
          : [{ key: "none", kind: "note", cells: ["", "Nothing stood out in this period.", ""] }],
      },
    ],
  };
}

/** Excel sheet names: at most 31 characters, unique. */
function sheetName(title: string, used: Set<string>) {
  const base = title.replace(/[\\/?*[\]:]/g, " ").slice(0, 31).trim() || "Sheet";
  let name = base;
  for (let index = 2; used.has(name); index += 1) name = `${base.slice(0, 27)} ${index}`;
  used.add(name);
  return name;
}

export function boardReportWorkbook({ title, heading, tables, notable, currency }: {
  title: string;
  heading: string[];
  tables: BoardTable[];
  notable: NotableItem[];
  currency: string;
}): XlsxWorkbook {
  const used = new Set<string>();
  const sheets: XlsxSheet[] = tables.map((table) =>
    reportTableSheet({
      name: sheetName(table.title, used),
      // The sheet writes amounts; a text column (the budget's Difference %) is left to the sheet's own arithmetic.
      columns: table.columns.filter((column) => !column.id.endsWith(":pct")),
      rows: table.rows as ReportRow<unknown>[],
      comparison: table.comparison,
      currency: table.currency,
      labelHeader: table.labelHeader,
      title: [...heading, table.title, ...table.notes.filter(Boolean)],
    }),
  );
  sheets.push({
    name: sheetName("Notable items", used),
    title: [...heading, "Notable items"],
    columns: [{ header: "Date", type: "date" }, { header: "Item" }, { header: "Detail" }, { header: "Amount", type: "accounting", cents: true, currency }],
    rows: notable.map((item) => [item.date || null, item.title, item.detail, item.amountCents]),
  });
  return { title, sheets };
}
