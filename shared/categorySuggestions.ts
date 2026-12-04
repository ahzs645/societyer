/**
 * Learned category suggestions for bank lines: when a line arrives with no
 * category and no rule takes it, suggest the ledger account this payee was
 * coded to most often, among its most recent codings. A suggestion needs a
 * clear winner (used at least twice, and more often than any other account);
 * an even split suggests nothing. It is stored beside the line and is not a
 * category until someone accepts it.
 *
 * Payees are compared with `payeeKey` (the same grouping the starter-rule
 * suggestions use: lowercase words without reference numbers, card digits or
 * dates), so "BC HYDRO 0042 PAYMENT" and "BC Hydro 0043 payment" are one payee.
 * Like the receipt suggestions (shared/receiptSuggestions.ts), this is plain
 * history with the reason stated in words; no AI.
 *
 * Pure TypeScript: no Convex, DOM or Node imports.
 */
import { isUncategorized, normalizeRuleText, payeeKey, transactionPayee, type RuleTransaction } from "./transactionRules";

/** How many of a payee's most recent codings decide its suggestion. */
export const SUGGESTION_RECENT_USES = 10;
/** The fewest codings to one account before it is suggested. */
export const SUGGESTION_MIN_USES = 2;
/** Most recent lines read as history when computing suggestions (newest first). */
export const SUGGESTION_HISTORY_LINES = 1500;

/** A line as history: its payee, date and the ledger account it was coded to. */
export type CodedLine = RuleTransaction & {
  date?: string | null;
  accountingAccountId?: string | null;
  suggestion?: unknown;
};

export type PayeeHistory = Map<string, Array<{ accountId: string; date: string }>>;

export type CategorySuggestion = {
  accountingAccountId: string;
  /** Codings to this account among the payee's recent codings. */
  uses: number;
  /** The payee's recent codings that were counted. */
  of: number;
};

/** The grouping key of a line's payee, or "" when it has none worth learning from. */
export function suggestionPayeeKey(txn: Pick<RuleTransaction, "counterparty" | "description">): string {
  return payeeKey(transactionPayee({ ...txn, amountCents: 0 }));
}

/**
 * Payee history from categorised, unsplit lines. A line coded by name only
 * (an older import) counts when `accountByName` knows the name.
 */
export function buildPayeeHistory(rows: readonly CodedLine[], accountByName?: (name: string) => string | undefined): PayeeHistory {
  const history: PayeeHistory = new Map();
  for (const row of rows) {
    if (Array.isArray(row.lines) && row.lines.length > 1) continue;
    if (isUncategorized(row)) continue;
    const accountId = row.accountingAccountId ? String(row.accountingAccountId) : accountByName?.(normalizeRuleText(row.category));
    if (!accountId) continue;
    const key = suggestionPayeeKey(row);
    if (!key) continue;
    const list = history.get(key) ?? [];
    list.push({ accountId, date: String(row.date ?? "") });
    history.set(key, list);
  }
  for (const list of history.values()) list.sort((a, b) => b.date.localeCompare(a.date));
  return history;
}

/** The suggestion for a line from its payee's history, or null (no history, or no clear winner). */
export function suggestFromHistory(history: PayeeHistory, txn: Pick<RuleTransaction, "counterparty" | "description">): CategorySuggestion | null {
  const key = suggestionPayeeKey(txn);
  if (!key) return null;
  const recent = (history.get(key) ?? []).slice(0, SUGGESTION_RECENT_USES);
  if (recent.length < SUGGESTION_MIN_USES) return null;
  const counts = new Map<string, number>();
  for (const use of recent) counts.set(use.accountId, (counts.get(use.accountId) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const [winner, runnerUp] = ranked;
  if (!winner || winner[1] < SUGGESTION_MIN_USES) return null;
  if (runnerUp && runnerUp[1] >= winner[1]) return null;
  return { accountingAccountId: winner[0], uses: winner[1], of: recent.length };
}

/** "Used for 3 of the last 4 payments to this payee." */
export function suggestionReason(suggestion: Pick<CategorySuggestion, "uses" | "of">, amountCents?: number): string {
  const noun = amountCents !== undefined && amountCents > 0 ? "deposits from" : "payments to";
  return suggestion.uses === suggestion.of
    ? `Used for the last ${suggestion.of} ${noun} this payee.`
    : `Used for ${suggestion.uses} of the last ${suggestion.of} ${noun} this payee.`;
}

/** Lines that may carry a suggestion: uncategorised and not split. */
export function canSuggestFor(txn: Pick<RuleTransaction, "category" | "lines">): boolean {
  return isUncategorized(txn) && !(Array.isArray(txn.lines) && txn.lines.length > 1);
}
