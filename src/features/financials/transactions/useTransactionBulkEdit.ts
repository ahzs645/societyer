import { useCallback } from "react";
import { useMutation } from "convex/react";
import { api } from "@/lib/convexApi";
import { useToast } from "../../../components/Toast";
import { pluralize } from "../../../lib/format";
import { booksLockedNote, joinNotes, restoredMessage } from "./booksLockNote";
import { chunked, mergeChunkResults } from "./bulkChunks";
import { notifyTransactionsChanged, optimisticBulkPatch, PartialTransactionWriteError, trackChunkedTransactionWrite } from "./transactionSnapshotSync";
import type { Id } from "../../../../convex/_generated/dataModel";

type RestoreRows = Array<{ id: string; values: Record<string, unknown> }>;
type RestoreResult = { restored: number; skipped?: number; skippedLocked?: number };

/**
 * Undo of a bulk change: the snapshots go back in chunks the server accepts,
 * and the table re-reads each chunk's lines as it lands (and the rest if a
 * chunk fails, so the screen shows what the server holds).
 */
export async function restoreInChunks(
  restore: (args: { societyId: Id<"societies">; rows: RestoreRows }) => Promise<unknown>,
  societyId: string,
  rows: RestoreRows,
): Promise<RestoreResult> {
  const total: RestoreResult = { restored: 0, skipped: 0, skippedLocked: 0 };
  const chunks = chunked(rows);
  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    let result: RestoreResult;
    try {
      result = (await restore({ societyId: societyId as Id<"societies">, rows: chunk })) as RestoreResult;
    } catch (error) {
      notifyTransactionsChanged(societyId, chunks.slice(index).flat().map((row) => row.id));
      throw error;
    }
    notifyTransactionsChanged(societyId, chunk.map((row) => row.id));
    total.restored += result.restored;
    total.skipped = (total.skipped ?? 0) + (result.skipped ?? 0);
    total.skippedLocked = (total.skippedLocked ?? 0) + (result.skippedLocked ?? 0);
  }
  return total;
}

/**
 * A bulk change. A category is a ledger account: pass `accountingAccountId`
 * with its name as `category` (the server takes the name from the account).
 */
export type BulkTransactionPatch = { category?: string; accountingAccountId?: string; fundRestrictionId?: string | null; reviewed?: boolean; spendBudgetId?: string | null };

type BulkResult = { updated: number; skipped: number; splitSkipped?: number; skippedLocked?: number; budgetSkipped?: number; previous: Array<{ id: string; values: Record<string, unknown> }> };

/** The patch as the server's argument types name it. */
function serverPatch(patch: BulkTransactionPatch) {
  return {
    ...(patch.category !== undefined ? { category: patch.category } : {}),
    ...(patch.accountingAccountId !== undefined ? { accountingAccountId: patch.accountingAccountId as Id<"financialAccounts"> } : {}),
    ...(patch.fundRestrictionId !== undefined ? { fundRestrictionId: patch.fundRestrictionId as Id<"fundRestrictions"> | null } : {}),
    ...(patch.reviewed !== undefined ? { reviewed: patch.reviewed } : {}),
    ...(patch.spendBudgetId !== undefined ? { spendBudgetId: patch.spendBudgetId as Id<"spendBudgets"> | null } : {}),
  };
}

function errorMessage(error: unknown): string | undefined {
  return error instanceof Error ? error.message : undefined;
}

/**
 * Runs one bulk change on transactions and shows a toast with Undo. The
 * server returns each changed line's previous values (the same snapshot a
 * rule application keeps), and Undo puts exactly those back.
 *
 * Large selections go in chunks the server accepts (bulkChunks.ts). The table
 * shows the change on every selected line at once and re-reads each chunk as
 * it lands; if a chunk fails, the lines not yet changed are re-read too, so
 * the screen matches the server, and the toast says how many did change
 * (with Undo for those).
 */
export function useTransactionBulkEdit(societyId: string | undefined) {
  const bulkUpdate = useMutation(api.financialHub.bulkUpdateTransactions);
  const restore = useMutation(api.financialHub.restoreTransactions);
  const toast = useToast();

  return useCallback(
    async (ids: string[], patch: BulkTransactionPatch, describe: (count: number) => string) => {
      if (!societyId || ids.length === 0) return;
      const undoAction = (previous: RestoreRows) => ({
        label: "Undo",
        onClick: () => {
          void restoreInChunks(restore, societyId, previous)
            .then((undone) => toast.info(...restoredMessage(undone)))
            .catch((error: unknown) => toast.error("Could not undo", errorMessage(error)));
        },
      });
      let result: BulkResult;
      try {
        const results = await trackChunkedTransactionWrite(
          societyId,
          chunked(ids),
          optimisticBulkPatch(patch, new Date().toISOString()),
          async (chunk) => (await bulkUpdate({ societyId: societyId as Id<"societies">, ids: chunk as Id<"financialTransactions">[], patch: serverPatch(patch) })) as BulkResult,
        );
        result = mergeChunkResults(results);
      } catch (error) {
        const done = error instanceof PartialTransactionWriteError && error.completed.length ? mergeChunkResults(error.completed as BulkResult[]) : null;
        if (done && done.updated > 0) {
          toast.error(`${describe(done.updated)}, then stopped`, {
            description: joinNotes(`The other ${pluralize(ids.length - done.updated, "selected transaction")} ${ids.length - done.updated === 1 ? "is" : "are"} as they were.`, errorMessage(error)),
            duration: 15_000,
            action: undoAction(done.previous),
          });
          return;
        }
        toast.error("Could not update the transactions", errorMessage(error));
        return;
      }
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
        action: undoAction(result.previous),
      });
    },
    [bulkUpdate, restore, societyId, toast],
  );
}
