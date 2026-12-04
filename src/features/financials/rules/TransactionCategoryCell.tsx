import { useState, type MouseEvent } from "react";
import { Check, Sparkles } from "lucide-react";
import { Badge } from "../../../components/ui";
import { splitLabel, transactionTagIds, type LineTransaction } from "../../../../shared/transactionLines";
import { TagChips } from "../transactions/TagPicker";
import type { FinanceTagsApi } from "../transactions/useFinanceTags";
import { CategorizationProvenance, type ProvenanceTransaction } from "./CategorizationProvenance";
import { shownSuggestion, suggestionTitle, useAcceptSuggestions, type SuggestionRow } from "./AcceptSuggestions";

export type CategoryCellRow = ProvenanceTransaction & SuggestionRow & LineTransaction & { _id: string; amountCents: number };

/**
 * The transactions table's Category cell: how it was categorised, the ledger
 * account (or the split), the tags, and for an uncategorised line with a
 * learned suggestion the suggested account with one-click Accept (A on the
 * keyboard accepts the selected rows or the open one).
 */
export function TransactionCategoryCell({
  txn,
  societyId,
  canWrite,
  accountLabel,
  tags,
}: {
  txn: CategoryCellRow;
  societyId: string;
  canWrite: boolean;
  /** "5200 Facilities" for an account id the cell may briefly show while a save settles. */
  accountLabel: (value: string) => string | undefined;
  tags: FinanceTagsApi;
}) {
  const accept = useAcceptSuggestions(societyId, canWrite);
  // The table's snapshot refreshes later; show the accepted account at once.
  const [accepted, setAccepted] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const suggestion = accepted ? null : shownSuggestion(txn);
  const split = splitLabel(txn);

  const onAccept = async (event: MouseEvent) => {
    event.stopPropagation();
    event.preventDefault();
    setBusy(true);
    try {
      const lines = await accept([txn]);
      if (lines[0]) setAccepted(lines[0].category);
    } finally {
      setBusy(false);
    }
  };

  if (suggestion) {
    return (
      <span className="category-cell">
        <span className="category-suggestion" title={suggestionTitle(txn)}>
          <Sparkles size={12} aria-hidden="true" className="category-suggestion__icon" />
          <span className="category-suggestion__name">{accountLabel(suggestion.accountingAccountId) ?? suggestion.category}</span>
          <span className="sr-only">(suggested)</span>
          {canWrite && (
            <button
              type="button"
              className="category-suggestion__accept"
              disabled={busy}
              aria-label={`Accept the suggested category ${suggestion.category}`}
              aria-keyshortcuts="A"
              onClick={(event) => void onAccept(event)}
            >
              <Check size={12} aria-hidden="true" /> <span className="category-suggestion__accept-label">Accept</span>
            </button>
          )}
        </span>
        <TagChips tagIds={transactionTagIds(txn)} tags={tags} />
      </span>
    );
  }

  return (
    <span className="category-cell">
      <CategorizationProvenance txn={accepted ? { ...txn, categorizedBy: "suggestion", category: accepted } : txn} />
      <Badge>{split ?? accepted ?? accountLabel(String(txn.category)) ?? txn.category ?? "uncategorized"}</Badge>
      <TagChips tagIds={transactionTagIds(txn)} tags={tags} />
    </span>
  );
}
