import type { LedgerSetInput } from "../../../../shared/booksReports";
export type CompleteBooks = Pick<LedgerSetInput, "accounts" | "entries" | "lines"> & { counterpartyNames: Map<string, string>; loadedAtISO: string; budgets: Record<string, any>[] };
/**
 * One complete source snapshot for statements, charts, drilldowns and every
 * export, shared by every screen in the session and kept fresh
 * (financeSnapshotStore.ts).
 */
export { useCompleteBooks } from "./financeSnapshotStore";
