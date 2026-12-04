import { isUncategorized } from "./transactionRules";

/**
 * Money out at or above this needs a receipt before the line stops asking for
 * attention, when the organization hasn't set its own receipt threshold.
 * Smaller purchases (bank fees, transit fares) are left alone.
 */
export const DEFAULT_RECEIPT_THRESHOLD_CENTS = 75_00;
/** The default threshold, kept under its old name for callers that don't know the workspace's own. */
export const RECEIPT_ATTENTION_THRESHOLD_CENTS = DEFAULT_RECEIPT_THRESHOLD_CENTS;

/**
 * One receipt rule for the organization: the expense-claim policy's receipt
 * threshold ("claims over this need a receipt") also decides which bank and
 * card lines need one. With no threshold set on the claim policy, $75.
 */
export function receiptThresholdCents(policy: { receiptOverCents?: number | null } | null | undefined): number {
  const value = policy?.receiptOverCents;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : DEFAULT_RECEIPT_THRESHOLD_CENTS;
}

export type AttentionReason = "uncategorized" | "receipt" | "unreviewed" | "flagged";

export type CategorizedByValue = "rule" | "suggestion" | "manual" | "imported";

export type AttentionTransaction = {
  amountCents: number;
  category?: string | null;
  categorizedBy?: string | null;
  receiptStatus?: string | null;
  receiptDocumentId?: string | null;
  reviewedAtISO?: string | null;
  reconciledAtISO?: string | null;
  reconciliationNote?: string | null;
  /** A person accepted a suggested category (it was not set automatically). */
  suggestionAcceptedAtISO?: string | null;
};

/** How the category was set; a category with no stamp came in with the import. */
export function categorizedByValue(txn: AttentionTransaction): CategorizedByValue | undefined {
  const stamp = txn.categorizedBy;
  if (stamp === "rule" || stamp === "suggestion" || stamp === "manual") return stamp;
  return isUncategorized(txn) ? undefined : "imported";
}

export function needsReceipt(txn: AttentionTransaction, thresholdCents = DEFAULT_RECEIPT_THRESHOLD_CENTS): boolean {
  if (txn.receiptDocumentId || txn.receiptStatus !== "missing") return false;
  return txn.amountCents <= -thresholdCents;
}

/**
 * A statement import flagged the line for review (e.g. a Vancity line with no
 * Wave match): its reconciliation note asks for a review.
 */
export function needsStatementReview(txn: Pick<AttentionTransaction, "reconciliationNote">): boolean {
  return /\breview/i.test(String(txn.reconciliationNote ?? ""));
}

/**
 * Why a line needs someone: no category, a missing receipt on a larger
 * payment, a category set automatically (rule or suggestion) that nobody
 * has reviewed and that isn't reconciled yet, or a statement import that
 * flagged it for review and nobody has reviewed it since.
 */
export function attentionReasons(txn: AttentionTransaction, options: { receiptThresholdCents?: number } = {}): AttentionReason[] {
  const reasons: AttentionReason[] = [];
  if (isUncategorized(txn)) reasons.push("uncategorized");
  if (needsReceipt(txn, options.receiptThresholdCents)) reasons.push("receipt");
  // An accepted suggestion was chosen by a person, like a hand-picked category.
  const automatic = txn.categorizedBy === "rule" || (txn.categorizedBy === "suggestion" && !txn.suggestionAcceptedAtISO);
  if (automatic && !txn.reviewedAtISO && !txn.reconciledAtISO) reasons.push("unreviewed");
  if (needsStatementReview(txn) && !txn.reviewedAtISO) reasons.push("flagged");
  return reasons;
}

export const ATTENTION_LABELS: Record<AttentionReason, string> = {
  uncategorized: "No category",
  receipt: "Receipt missing",
  unreviewed: "Not reviewed",
  flagged: "Flagged for review",
};

export const CATEGORIZED_BY_LABELS: Record<CategorizedByValue, string> = {
  rule: "Rule",
  suggestion: "Suggested",
  manual: "Manual",
  imported: "Imported",
};
