import { CheckCircle2, Paperclip, Sparkles } from "lucide-react";
import { Money } from "../../../components/Money";
import { TableDate } from "@/platform/record-engine";
import { splitLabel, type LineTransaction } from "../../../../shared/transactionLines";
import { shownSuggestion, type SuggestionRow } from "../rules/AcceptSuggestions";

export type TransactionCardRow = SuggestionRow &
  LineTransaction & {
    _id: string;
    date?: string;
    description?: string;
    counterparty?: string;
    payeeName?: string;
    amountCents: number;
    currency?: string;
    account?: string;
    category?: string | null;
    status?: string;
    reviewState?: string;
    attention?: readonly string[];
  };

/**
 * A transaction on a phone: the payee, date and amount on the first line;
 * the category (or its suggestion), the account and a status or attention
 * mark under them. The whole card opens the transaction panel.
 */
export function TransactionPhoneCard({
  txn,
  accountLabel,
  onOpen,
  selecting,
}: {
  txn: TransactionCardRow;
  /** "5200 Facilities" for a ledger account id. */
  accountLabel: (value: string) => string | undefined;
  onOpen: () => void;
  selecting: boolean;
}) {
  const payee = txn.payeeName || txn.counterparty || txn.description || "Transaction";
  const suggestion = shownSuggestion(txn);
  const split = splitLabel(txn);
  const category = split ?? (txn.category ? accountLabel(String(txn.category)) ?? String(txn.category) : null);
  const attention = new Set(txn.attention ?? []);
  const mark = txn.status === "pending"
    ? <span className="txn-card__mark txn-card__mark--pending">Pending</span>
    : attention.has("receipt")
      ? <span className="txn-card__mark txn-card__mark--warn"><Paperclip size={11} aria-hidden="true" /> Receipt missing</span>
      : attention.has("flagged")
        ? <span className="txn-card__mark txn-card__mark--warn">Flagged</span>
        : txn.reviewState === "reviewed"
          ? <span className="txn-card__mark txn-card__mark--done"><CheckCircle2 size={11} aria-hidden="true" /> Reviewed</span>
          : null;
  return (
    <button type="button" className="record-phone-card txn-card" onClick={onOpen} tabIndex={selecting ? -1 : undefined}>
      <span className="txn-card__payee" title={txn.description}>{payee}</span>
      <span className="txn-card__date"><TableDate value={txn.date} /></span>
      <span className="txn-card__amount">
        <Money cents={txn.amountCents} currency={txn.currency} tone={txn.amountCents > 0 ? "in" : "auto"} />
      </span>
      <span className="txn-card__meta">
        {category ? (
          <span className="txn-card__category">{category}</span>
        ) : suggestion ? (
          <span className="txn-card__category txn-card__category--suggested">
            <Sparkles size={11} aria-hidden="true" /> {accountLabel(suggestion.accountingAccountId) ?? suggestion.category}
            <span className="sr-only"> (suggested)</span>
          </span>
        ) : (
          <span className="txn-card__category txn-card__category--missing">Uncategorized</span>
        )}
        {txn.account && <span className="txn-card__account"> · {txn.account}</span>}
      </span>
      {mark}
    </button>
  );
}
