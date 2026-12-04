import { useCallback } from "react";
import { useMutation } from "convex/react";
import { api } from "@/lib/convexApi";
import { useToast } from "../../../components/Toast";
import { pluralize } from "../../../lib/format";
import { booksLockedNote, joinNotes, restoredMessage } from "./booksLockNote";
import { chunked, runInChunks } from "./bulkChunks";
import type { Id } from "../../../../convex/_generated/dataModel";

type RestoreRows = Array<{ id: string; values: Record<string, unknown> }>;
type RestoreResult = { restored: number; skipped?: number; skippedLocked?: number };

/** Undo of a bulk change: the snapshots go back in chunks the server accepts. */
export async function restoreInChunks(
  restore: (args: { societyId: Id<"societies">; rows: RestoreRows }) => Promise<unknown>,
  societyId: string,
  rows: RestoreRows,
): Promise<RestoreResult> {
  const total: RestoreResult = { restored: 0, skipped: 0, skippedLocked: 0 };
  for (const chunk of chunked(rows)) {
    const result = (await restore({ societyId: societyId as Id<"societies">, rows: chunk })) as RestoreResult;
    total.restored += result.restored;
    total.skipped = (total.skipped ?? 0) + (result.skipped ?? 0);
    total.skippedLocked = (total.skippedLocked ?? 0) + (result.skippedLocked ?? 0);
  }
  return total;
}

export type BulkTransactionPatch = { category?: string; fundRestrictionId?: string | null; reviewed?: boolean; spendBudgetId?: string | null };

type BulkResult = { updated: number; skipped: number; splitSkipped?: number; skippedLocked?: number; budgetSkipped?: number; previous: Array<{ id: string; values: Record<string, unknown> }> };

/**
 * Runs one bulk change on transactions and shows a toast with Undo. The
 * server returns each changed line's previous values (the same snapshot a
 * rule application keeps), and Undo puts exactly those back.
 */
export function useTransactionBulkEdit(societyId: string | undefined) {
  const bulkUpdate = useMutation(api.financialHub.bulkUpdateTransactions);
  const restore = useMutation(api.financialHub.restoreTransactions);
  const toast = useToast();

  return useCallback(
    async (ids: string[], patch: BulkTransactionPatch, describe: (count: number) => string) => {
      if (!societyId || ids.length === 0) return;
      try {
        // Large selections go in chunks the server accepts (bulkChunks.ts).
        const result = await runInChunks(ids, async (chunk) => (await bulkUpdate({ societyId: societyId as any, ids: chunk as any, patch: patch as any })) as BulkResult);
        // A category is never forced onto a split; say so rather than skip it silently.
        const splitNote = result.splitSkipped ? `${pluralize(result.splitSkipped, "split transaction")} kept ${result.splitSkipped === 1 ? "its" : "their"} lines.` : undefined;
        // Lines inside the books close date are skipped too; say how many.
        const budgetNote = result.budgetSkipped ? `${pluralize(result.budgetSkipped, "transaction")} can't count against the budget (money in, or outside its dates).` : undefined;
        const notes = joinNotes(splitNote, booksLockedNote(result.skippedLocked), budgetNote);
        if (result.updated === 0) {
          toast.info("Nothing changed", notes ?? `The selected ${ids.length === 1 ? "transaction already has" : "transactions already have"} that value.`);
          return;
        }
        toast.success(describe(result.updated), {
          description: notes,
          duration: 10_000,
          action: {
            label: "Undo",
            onClick: () => {
              void restoreInChunks(restore, societyId, result.previous)
                .then((undone) => toast.info(...restoredMessage(undone)))
                .catch((error: any) => toast.error("Could not undo", error?.message));
            },
          },
        });
      } catch (error: any) {
        toast.error("Could not update the transactions", error?.message);
      }
    },
    [bulkUpdate, restore, societyId, toast],
  );
}
