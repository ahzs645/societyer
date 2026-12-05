/**
 * Register rows → display-ready record-table records. Every metadata field
 * (convex/recordTableBooksObjects.ts) is a plain value so search, filters,
 * sorts and export read the same thing the cells show; the original refs ride
 * along for the composite cells and drawers.
 */
import type { chartOfAccountsRegisterPortable, journalEntryRegisterPortable } from "../../../../shared/functions/accounting";
import type { JournalRegisterRow } from "../../../../shared/booksReports";
import { buildAccountTree, type AccountTreeNode } from "../../../../shared/accountHierarchy";
import { accountSubtype } from "../../../../shared/accountSubtypes";
import { accountRefLabel, humanise } from "./registerModel";
import { journalNumberSearchText } from "../../../../shared/journalNumbers";

/** What `accounting.journalEntryRegister` returns (the Convex wrapper is typed `any`). */
export type JournalRegisterView = Awaited<ReturnType<typeof journalEntryRegisterPortable>>;
/** One row of `accounting.chartOfAccountsRegister`. */
export type ChartRegisterRowView = Awaited<ReturnType<typeof chartOfAccountsRegisterPortable>>[number];

export type JournalRecord = JournalRegisterRow & {
  _id: string;
  debitAccountNames: string;
  creditAccountNames: string;
  /** What the quick search also matches: the number as typed ("JE-123", "#123"). */
  _searchText: string;
};

export function toJournalRecords(rows: readonly JournalRegisterRow[]): JournalRecord[] {
  return rows.map((row) => ({
    ...row,
    _id: row.entryId,
    memo: row.memo || "Journal entry",
    debitAccountNames: row.debitAccounts.map(accountRefLabel).join(", "),
    creditAccountNames: row.creditAccounts.map(accountRefLabel).join(", "),
    _searchText: journalNumberSearchText(row),
  }));
}

export type ChartAccountRecord = ChartRegisterRowView & {
  _id: string;
  subtypeLabel: string;
  normalSide: "debit" | "credit";
  parentName: string;
  /** Position in the chart tree walk, so sub-accounts sit under their parent. */
  chartOrder: number;
};

/** "Capital assets", or "Capital assets (suggested)" while nobody has confirmed the guess. */
export function chartSubtypeLabel(row: Pick<ChartRegisterRowView, "subtypeId" | "subtypeGuessed" | "subtype">) {
  const subtype = accountSubtype(row.subtypeId);
  if (!subtype) return humanise(row.subtype);
  return row.subtypeGuessed ? `${subtype.label} (suggested)` : subtype.label;
}

export function toChartRecords(rows: readonly ChartRegisterRowView[]): ChartAccountRecord[] {
  const byId = new Map(rows.map((row) => [String(row._id), row]));
  const order = new Map<string, number>();
  const walk = (nodes: AccountTreeNode<ChartRegisterRowView>[]) => {
    for (const node of nodes) {
      order.set(String(node.account._id), order.size);
      walk(node.children);
    }
  };
  walk(buildAccountTree([...rows]));
  return rows.map((row) => {
    const parent = row.parentAccountId ? byId.get(String(row.parentAccountId)) : undefined;
    return {
      ...row,
      _id: String(row._id),
      subtypeLabel: chartSubtypeLabel(row),
      normalSide: row.creditNormal ? "credit" : "debit",
      parentName: parent ? accountRefLabel({ code: parent.code ?? undefined, name: parent.name }) : "",
      chartOrder: order.get(String(row._id)) ?? order.size,
    };
  });
}
