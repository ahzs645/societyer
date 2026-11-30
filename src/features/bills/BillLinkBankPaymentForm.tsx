import { useMemo, useState } from "react";
import { Landmark, Link2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../convex/_generated/dataModel";
import { usePermissionedMutation } from "../../hooks/usePermissionedMutation";
import { Select } from "../../components/Select";
import { Money } from "../../components/Money";
import { useToast } from "../../components/Toast";
import { formatDate } from "../../lib/format";
import { formatMoney } from "../../lib/money";
import { providerLabel, suggestBillPayments } from "../../../shared/bills";
import { errorMessage, type BillRow, type BillsWorkspace, type MoneyOutTransaction } from "./types";

/**
 * "Link bank payment" for a bill imported from Wave that was never posted:
 * pick the money-out bank line that paid it (suggested by amount, date and
 * payee). The payment takes the line's date and amount and the line is
 * matched to the bill; nothing is posted to the books and the line keeps its
 * category and reconciliation.
 */
export function BillLinkBankPaymentForm({ bill, workspace, canWrite, onDone, onCancel }: {
  bill: BillRow;
  workspace: BillsWorkspace;
  canWrite: boolean;
  onDone: () => void;
  onCancel: () => void;
}) {
  const link = usePermissionedMutation(api.bills.linkBankPayment, canWrite);
  const toast = useToast();
  const available = useMemo(
    () => workspace.transactions.filter((txn) => !txn.linkedBillId && !txn.matchedElsewhere && -txn.amountCents <= bill.balanceCents),
    [bill.balanceCents, workspace.transactions],
  );
  const suggestions = useMemo(() => suggestBillPayments(bill, available), [bill, available]);
  const [txnId, setTxnId] = useState(suggestions[0]?.exact ? suggestions[0]._id : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const linked = available.find((txn) => txn._id === txnId);
  const otherOptions = available
    .filter((txn) => !suggestions.some((suggestion) => suggestion._id === txn._id))
    .slice(0, 80)
    .map((txn) => ({ value: txn._id, label: `${formatDate(txn.date)} · ${formatMoney(-txn.amountCents)} · ${txn.counterparty || txn.description || "Payment"}` }));
  const source = providerLabel(bill.provider) || "the import";

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!linked) return setError("Choose the bank payment that paid this bill.");
    setBusy(true);
    setError(null);
    try {
      const result = await link({ id: bill._id as Id<"bills">, financialTransactionId: linked._id as Id<"financialTransactions"> }) as { remainingCents: number };
      toast.success(
        result.remainingCents <= 0 ? "Bank payment linked · bill paid" : `Bank payment of ${formatMoney(-linked.amountCents)} linked`,
        result.remainingCents > 0 ? `${formatMoney(result.remainingCents)} still owed. Nothing was posted to the books.` : "Nothing was posted to the books.",
      );
      onDone();
    } catch (err) {
      setError(errorMessage(err, "Couldn't link the bank payment."));
    } finally {
      setBusy(false);
    }
  };

  const describe = (txn: MoneyOutTransaction) => [formatDate(txn.date), txn.method, txn.accountLabel].filter(Boolean).join(" · ");

  return (
    <form className="pay-form" onSubmit={submit} aria-label={`Link a bank payment to ${bill.vendorName ?? "this bill"}`}>
      <p className="muted">
        This bill came from {source} and isn't in these books. Linking records which bank line paid it, on that line's date and for its amount, without posting anything.
      </p>
      <fieldset className="pay-form__bank">
        <legend><Landmark size={14} aria-hidden="true" /> Bank payment</legend>
        {suggestions.length > 0 ? (
          <ul className="pay-form__suggestions">
            {suggestions.map((txn) => (
              <li key={txn._id}>
                <label className={`pay-suggestion${txnId === txn._id ? " is-selected" : ""}`}>
                  <input type="radio" name={`bill-link-${bill._id}`} checked={txnId === txn._id} onChange={() => setTxnId(txn._id)} />
                  <span className="pay-suggestion__text">
                    <span className="pay-suggestion__desc">{txn.counterparty || txn.description || "Payment"}</span>
                    <span className="muted">{describe(txn)}{txn.reasons.length ? ` · ${txn.reasons.join(", ")}` : ""}</span>
                  </span>
                  <Money cents={txn.amountCents} tone="out" />
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted pay-form__none">No unmatched bank payments look like this bill.</p>
        )}
        <div className="pay-form__other">
          <Select
            value={linked && !suggestions.some((suggestion) => suggestion._id === linked._id) ? linked._id : ""}
            onChange={(value) => setTxnId(value)}
            options={otherOptions}
            placeholder="Choose another bank payment…"
            searchable
            clearable
            clearLabel="None"
            aria-label="Choose another bank payment"
          />
        </div>
      </fieldset>
      {linked && (
        <p className="muted bill-pay__from">
          Records <Money cents={-linked.amountCents} currency={bill.currency} /> paid {formatDate(linked.date)}{linked.accountLabel ? ` from ${linked.accountLabel}` : ""}.
        </p>
      )}
      {error && <p className="field__error" role="alert">{error}</p>}
      <div className="pay-form__actions">
        <button type="button" className="btn btn--sm" onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn btn--sm btn--accent" disabled={busy || !canWrite || !linked}>
          <Link2 size={12} aria-hidden="true" /> Link bank payment
        </button>
      </div>
    </form>
  );
}
