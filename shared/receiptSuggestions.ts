/**
 * A category for a receipt or bill, before it has a bank transaction: the
 * first transaction rule that would code a payment to this vendor (rules
 * match on payee and amount, so the receipt stands in as a money-out line),
 * else what earlier payments to the same vendor were coded to.
 *
 * Pure TypeScript: no Convex, DOM or Node imports.
 */
import { findMatchingRule, isUncategorized, type TransactionRuleLike } from "./transactionRules";
import { merchantSimilarity } from "./receiptMatching";

export type ReceiptCategorySuggestion = {
  category?: string;
  accountingAccountId?: string;
  source: "rule" | "history";
  ruleId?: string;
  /** Plain words for why ("Your rule “Hydro bills”", "Used for 2 of 3 earlier payments to Hillcrest Hardware"). */
  reason: string;
  confidence: number;
};

export type VendorHistoryRow = {
  counterparty?: string | null;
  description?: string | null;
  category?: string | null;
  accountingAccountId?: string | null;
  amountCents: number;
};

const SAME_VENDOR = 0.99;

export function suggestReceiptCategory(
  receipt: { vendor?: string | null; totalCents?: number | null },
  rules: readonly TransactionRuleLike[],
  history: readonly VendorHistoryRow[],
): ReceiptCategorySuggestion | null {
  const vendor = receipt.vendor?.trim();
  if (!vendor) return null;
  const rule = findMatchingRule(rules, { description: vendor, counterparty: vendor, amountCents: -Math.abs(receipt.totalCents ?? 0) });
  if (rule && (rule.actions.category || rule.actions.accountingAccountId)) {
    return {
      category: rule.actions.category,
      accountingAccountId: rule.actions.accountingAccountId,
      source: "rule",
      ruleId: rule._id ? String(rule._id) : undefined,
      reason: `Your rule “${rule.name}”`,
      confidence: 0.85,
    };
  }
  const tally = new Map<string, { category?: string; accountingAccountId?: string; count: number }>();
  let total = 0;
  for (const row of history) {
    if (row.amountCents >= 0) continue;
    const similarity = Math.max(merchantSimilarity(vendor, row.counterparty), merchantSimilarity(vendor, row.description));
    if (similarity < SAME_VENDOR) continue;
    if (isUncategorized({ category: row.category }) && !row.accountingAccountId) continue;
    total += 1;
    const key = `${row.category ?? ""}|${row.accountingAccountId ?? ""}`;
    const entry = tally.get(key) ?? { category: row.category ?? undefined, accountingAccountId: row.accountingAccountId ?? undefined, count: 0 };
    entry.count += 1;
    tally.set(key, entry);
  }
  const best = [...tally.values()].sort((a, b) => b.count - a.count)[0];
  if (!best) return null;
  const share = best.count / total;
  return {
    category: best.category,
    accountingAccountId: best.accountingAccountId,
    source: "history",
    reason: total === 1 ? `Used for the one earlier payment to ${vendor}` : `Used for ${best.count} of ${total} earlier payments to ${vendor}`,
    confidence: Math.round((0.45 + 0.4 * share) * 100) / 100,
  };
}
