import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { DEFAULT_RECEIPT_THRESHOLD_CENTS } from "../../../../shared/transactionAttention";

/**
 * The organization's one receipt rule: the amount at which bank and card
 * lines (and expense claims) need a receipt. The claim policy's receipt
 * threshold when it has one, otherwise $75; $75 while loading.
 */
export function useReceiptThreshold(societyId: string | undefined | null): number {
  const rule = useQuery(api.receiptCapture.receiptRule, societyId ? { societyId: societyId as Id<"societies"> } : "skip") as { thresholdCents: number } | undefined;
  return rule?.thresholdCents ?? DEFAULT_RECEIPT_THRESHOLD_CENTS;
}
