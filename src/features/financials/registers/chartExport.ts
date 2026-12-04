/**
 * The chart of accounts as a spreadsheet: every account in chart order with
 * its code, parent, type, subtype, normal balance, opening balance, balance,
 * line count and whether it is archived.
 */
import type { XlsxRowInput, XlsxSheet } from "../../../lib/xlsx/types";
import type { ChartAccountRecord } from "./registerRecords";

const TYPE_LABELS: Record<string, string> = { Asset: "Asset", Bank: "Bank", Liability: "Liability", Credit: "Credit card", Equity: "Net assets", Income: "Revenue", Expense: "Expense" };

export function chartOfAccountsSheet(records: readonly ChartAccountRecord[], title: string[]): XlsxSheet {
  const rows: XlsxRowInput[] = [...records]
    .sort((a, b) => a.chartOrder - b.chartOrder)
    .map((record) => [
      record.code ?? "",
      { value: record.name, indent: Math.min(record.depth, 3) },
      record.parentName,
      TYPE_LABELS[record.accountType] ?? record.accountType,
      record.subtypeLabel,
      record.creditNormal ? "Credit" : "Debit",
      { value: record.openingBalanceCents, currency: record.currency ?? undefined },
      { value: record.balanceCents, currency: record.currency ?? undefined },
      record.lineCount,
      record.currency ?? "",
      record.archived ? "Archived" : "Active",
    ]);
  return {
    name: "Chart of accounts",
    title,
    columns: [
      { header: "Code" },
      { header: "Account" },
      { header: "Parent account" },
      { header: "Type" },
      { header: "Subtype" },
      { header: "Normal balance" },
      { header: "Opening balance", type: "accounting", cents: true },
      { header: "Balance", type: "accounting", cents: true },
      { header: "Lines", type: "integer" },
      { header: "Currency" },
      { header: "Status" },
    ],
    rows,
  };
}

