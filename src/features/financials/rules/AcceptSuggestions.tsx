import { useCallback, useEffect, useRef } from "react";
import { useMutation } from "convex/react";
import { Sparkles } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { BulkAction } from "@/platform/record-engine";
import { useToast } from "../../../components/Toast";
import { pluralize } from "../../../lib/format";
import { isTypingTarget } from "../../../lib/shortcutsRegistry";
import { useRecordTableStoreHandle } from "../../../platform/record-engine/record-table/state/recordTableStore";
import { isUncategorized } from "../../../../shared/transactionRules";
import { suggestionReason } from "../../../../shared/categorySuggestions";
import { chunked } from "../transactions/bulkChunks";
import { booksLockedNote, joinNotes } from "../transactions/booksLockNote";
import { keyBelongsElsewhere } from "../transactions/transactionHotkeyTarget";
import { restoreInChunks } from "../transactions/useTransactionBulkEdit";
import { notifyTransactionsChanged } from "../transactions/transactionSnapshotSync";
import { useRuleDrawer } from "../transactions/RuleDrawerHost";
import { useRuleOfferAfterAccept, type AcceptedLine } from "./useRulePrompt";

/** A learned suggestion on a bank line (financialTransactions.suggestion). */
export type LineSuggestion = { accountingAccountId: string; category: string; uses: number; of: number };

export type SuggestionRow = {
  _id: string;
  amountCents: number;
  category?: string | null;
  lines?: readonly unknown[] | null;
  suggestion?: LineSuggestion | null;
};

/** The suggestion a row shows: only on an uncategorised, unsplit line. */
export function shownSuggestion(row: SuggestionRow): LineSuggestion | null {
  if (!row.suggestion || !isUncategorized(row)) return null;
  if (Array.isArray(row.lines) && row.lines.length > 1) return null;
  return row.suggestion;
}

/** "Used for 3 of the last 4 payments to this payee." */
export function suggestionTitle(row: SuggestionRow): string {
  const suggestion = shownSuggestion(row);
  return suggestion ? `Suggested: ${suggestion.category}. ${suggestionReason(suggestion, row.amountCents)}` : "";
}

type AcceptResult = {
  accepted: number;
  skipped: number;
  skippedLocked: number;
  previous: Array<{ id: string; values: Record<string, unknown> }>;
  lines: AcceptedLine[];
};

/**
 * Accept the suggested ledger account on lines: in chunks the server takes,
 * with an Undo toast, then the "create a rule?" offer when several accepted
 * lines share a payee. Resolves with the lines accepted.
 */
export function useAcceptSuggestions(societyId: string | undefined, canWrite: boolean) {
  const accept = useMutation(api.bankLines.acceptSuggestions);
  const restore = useMutation(api.financialHub.restoreTransactions);
  const toast = useToast();
  const drawer = useRuleDrawer();
  const offerRule = useRuleOfferAfterAccept({ openDraft: drawer?.openDraft, canWrite });

  return useCallback(
    async (rows: readonly SuggestionRow[]): Promise<AcceptedLine[]> => {
      if (!societyId || !canWrite) return [];
      const ids = rows.filter((row) => shownSuggestion(row)).map((row) => String(row._id));
      if (ids.length === 0) {
        toast.info("No suggestions to accept", rows.length === 1 ? "This line has no suggested category." : "None of the selected lines has a suggested category.");
        return [];
      }
      const total: AcceptResult = { accepted: 0, skipped: 0, skippedLocked: 0, previous: [], lines: [] };
      const chunks = chunked(ids);
      let written = 0;
      try {
        for (const chunk of chunks) {
          const result = (await accept({ societyId: societyId as Id<"societies">, ids: chunk as Id<"financialTransactions">[] })) as AcceptResult;
          written += 1;
          // The table and the review queue re-read these lines at once.
          notifyTransactionsChanged(societyId, chunk);
          total.accepted += result.accepted;
          total.skipped += result.skipped;
          total.skippedLocked += result.skippedLocked;
          total.previous.push(...result.previous);
          total.lines.push(...result.lines);
        }
      } catch (error) {
        // The chunk that failed (and any after it) were not written: re-read them so the screen matches the server.
        notifyTransactionsChanged(societyId, chunks.slice(written).flat());
        toast.error("Could not accept the suggestions", error instanceof Error ? error.message : undefined);
        return total.lines;
      }
      if (total.accepted === 0) {
        toast.info("Nothing changed", joinNotes(booksLockedNote(total.skippedLocked), total.skipped ? "The lines already have a category, or no longer have a suggestion." : undefined));
        return [];
      }
      toast.success(total.accepted === 1 ? `Categorised as ${total.lines[0].category}` : `Accepted ${pluralize(total.accepted, "suggested category", "suggested categories")}`, {
        description: booksLockedNote(total.skippedLocked),
        duration: 10_000,
        action: {
          label: "Undo",
          onClick: () => {
            void restoreInChunks(restore, societyId, total.previous)
              .then((undone) => toast.info(`Restored ${pluralize(undone.restored, "transaction")}`, booksLockedNote(undone.skippedLocked)))
              .catch((error: unknown) => toast.error("Could not undo", error instanceof Error ? error.message : undefined));
          },
        },
      });
      // A moment later, so the rule offer doesn't replace the Undo toast at once.
      window.setTimeout(() => offerRule(total.lines), 600);
      return total.lines;
    },
    [accept, canWrite, offerRule, restore, societyId, toast],
  );
}

/** "Accept suggestions" for the transactions table's bulk island (spread into its actions). */
export function useAcceptSuggestionsAction(societyId: string | undefined, canWrite: boolean): BulkAction[] {
  const accept = useAcceptSuggestions(societyId, canWrite);
  if (!canWrite) return [];
  return [
    {
      id: "bulk-accept-suggestions",
      label: "Accept suggestions",
      icon: <Sparkles size={12} aria-hidden="true" />,
      onRun: (_ids: string[], rows: SuggestionRow[]) => void accept(rows),
    },
  ];
}

/**
 * The A key on the transactions tab: accept the suggestions on the selected
 * rows, or on the transaction open in the panel. Mount inside the table scope.
 */
export function SuggestionHotkeys({ societyId, canWrite }: { societyId: string; canWrite: boolean }) {
  const handle = useRecordTableStoreHandle();
  const accept = useAcceptSuggestions(societyId, canWrite);
  const latest = useRef(accept);
  latest.current = accept;

  useEffect(() => {
    if (!canWrite) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "a") return;
      if (isTypingTarget(event.target) || keyBelongsElsewhere(event.target)) return;
      const state = handle.get();
      const records = state.records as SuggestionRow[];
      const selected = [...state.selectedRecordIds];
      const openId = new URLSearchParams(window.location.search).get("record");
      const ids = selected.length ? selected : openId ? [openId] : [];
      const rows = records.filter((row) => ids.includes(String(row._id)));
      if (!rows.some((row) => shownSuggestion(row))) return;
      event.preventDefault();
      event.stopPropagation();
      void latest.current(rows);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [canWrite, handle]);

  return null;
}
