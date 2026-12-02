import { Link2, X } from "lucide-react";
import { Money } from "../../components/Money";
import { formatDate, pluralize } from "../../lib/format";
import type { MatchConfidence } from "../../../shared/payables/matching";
import type { PayableItemView, PayableSuggestionView } from "./types";

const CONFIDENCE: Record<MatchConfidence, { label: string; badge: string; help: string }> = {
  high: { label: "Sure", badge: "badge--success", help: "The reference, or the payee and the exact amount, are on the bank line." },
  medium: { label: "Likely", badge: "badge--info", help: "The amount fits, but the name only partly matches or another payment fits too." },
  low: { label: "Possible", badge: "badge--warn", help: "Only the amount, or a part payment. Check before confirming." },
};

const MATCHED_ELSEWHERE: Record<string, string> = { bill: "Also recorded as a bill payment", payroll: "Also recorded as payroll" };

/** One suggested match: the bank line, the items it seems to pay, and Confirm / Not this. */
export function PayoutSuggestionRow({ suggestion, items, canWrite, busy, onDecide }: {
  suggestion: PayableSuggestionView;
  items: PayableItemView[];
  canWrite: boolean;
  busy: boolean;
  onDecide: (decision: "confirmed" | "rejected") => void;
}) {
  const confidence = CONFIDENCE[suggestion.confidence];
  const txn = suggestion.transaction;
  const elsewhere = txn.matchedKind ? MATCHED_ELSEWHERE[txn.matchedKind] : undefined;
  return (
    <li className="payout-match">
      <div className="payout-match__side">
        <div className="payout-match__label">Bank</div>
        <div className="payout-match__title"><Money cents={suggestion.paidCents} /> on {formatDate(txn.date)}</div>
        <div className="muted">{txn.description}</div>
        <div className="muted payout-items">{[txn.accountLabel, txn.method, elsewhere].filter(Boolean).join(" · ")}</div>
      </div>
      <div className="payout-match__side">
        <div className="payout-match__label">{items[0]?.sourceName || "Owed"}</div>
        <div className="payout-match__title">{items[0]?.payeeName ?? "—"}: <Money cents={suggestion.itemsCents} /> for {pluralize(items.length, "item")}</div>
        <ul className="payout-items payout-items--list">
          {items.slice(0, 6).map((item) => (
            <li key={item._id}>
              {item.description || "Untitled item"} <span className="muted">· <Money cents={item.openCents ?? item.amountCents} currency={item.currency} />{item.group ? ` · ${item.group}` : ""}</span>
            </li>
          ))}
          {items.length > 6 && <li className="muted">and {items.length - 6} more</li>}
        </ul>
      </div>
      <div className="payout-match__verdict">
        <span className={`badge ${confidence.badge}`} title={confidence.help}>{confidence.label}</span>
        <div className="muted payout-items">{suggestion.reasons.join(" · ")}</div>
        {canWrite && (
          <div className="payout-match__actions">
            <button type="button" className="btn-action btn-action--primary" disabled={busy} onClick={() => onDecide("confirmed")}>
              <Link2 size={12} aria-hidden="true" /> Confirm
            </button>
            <button type="button" className="btn-action" disabled={busy} onClick={() => onDecide("rejected")}>
              <X size={12} aria-hidden="true" /> Not this
            </button>
          </div>
        )}
      </div>
    </li>
  );
}
