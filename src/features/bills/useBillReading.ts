import { useMemo } from "react";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../convex/_generated/dataModel";
import { billDraftFromReading, type BillDraft } from "../../../shared/receiptDrafts";
import type { ReceiptReading } from "../financials/receipts/types";
import type { BillsWorkspace } from "./types";

/** The bill draft a reading suggests, matched against this workspace's vendors and earlier bills. */
export function draftFromWorkspace(reading: Pick<ReceiptReading, "values" | "bill" | "suggestion" | "taxIncluded">, workspace: BillsWorkspace): BillDraft {
  return billDraftFromReading({
    values: reading.values,
    details: reading.bill ?? null,
    taxIncluded: reading.taxIncluded,
    suggestion: reading.suggestion,
    vendors: workspace.vendors,
    bills: workspace.bills.map((bill) => ({ _id: bill._id, vendorId: bill.vendorId, billDate: bill.billDate, totalCents: bill.totalCents, lifecycle: bill.lifecycle, lines: bill.lines })),
    lineAccountIds: new Set(workspace.accounts.expense.map((account) => String(account._id))),
    today: workspace.today,
  });
}

/**
 * What the bill's document says, as a draft: undefined while loading, null
 * when the document has no reading (a scan nobody has read yet).
 */
export function useBillReading(societyId: string, documentId: string | undefined, workspace: BillsWorkspace): BillDraft | null | undefined {
  const reading = useQuery(api.receiptCapture.forDocument, documentId ? { societyId: societyId as Id<"societies">, documentId: documentId as Id<"documents"> } : "skip") as ReceiptReading | null | undefined;
  return useMemo(() => {
    if (!documentId) return null;
    if (reading === undefined) return undefined;
    if (!reading || reading.status === "no_text") return null;
    return draftFromWorkspace(reading, workspace);
  }, [documentId, reading, workspace]);
}
