import { useState } from "react";
import { useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { FileCheck2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import { usePermissionedMutation } from "@/hooks/usePermissionedMutation";
import { Money } from "@/components/Money";
import { useToast } from "@/components/Toast";
import { formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { notifyTransactionsChanged } from "../transactions/transactionSnapshotSync";
import { chequeHref, errorText } from "./types";

type ForTransaction = {
  canWrite: boolean;
  cleared: { _id: string; number: string; payeeName: string; amountCents: number; source: string } | null;
  proposal: { kind: "match" | "amount_differs"; chequeId: string; number: string; payeeName: string; date: string; amountCents: number } | null;
};

/**
 * In the transaction panel's reconciliation section, for a withdrawal: the
 * cheque it cleared (linked to the register), or the outstanding cheque its
 * description names, to clear with one click. The same number for another
 * amount is shown as a warning and never matched. Self-contained, beside
 * "Match to…".
 */
export function TransactionChequeSection({ transactionId, societyId }: { transactionId: string; societyId: string }) {
  const data = useQuery(api.cheques.forTransaction, { id: transactionId }) as ForTransaction | undefined;
  const clear = usePermissionedMutation(api.cheques.clear, Boolean(data?.canWrite));
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!data || (!data.cleared && !data.proposal)) return null;
  if (data.cleared) {
    return (
      <p className="txn-cheque">
        <FileCheck2 size={14} aria-hidden="true" />
        <span>Cleared <Link to={chequeHref(data.cleared._id)}>cheque {data.cleared.number}</Link> to {data.cleared.payeeName}.</span>
      </p>
    );
  }
  const proposal = data.proposal!;
  if (proposal.kind === "amount_differs") {
    return (
      <p className="txn-cheque txn-cheque--warn" role="note">
        <FileCheck2 size={14} aria-hidden="true" />
        <span>
          This withdrawal names <Link to={chequeHref(proposal.chequeId)}>cheque {proposal.number}</Link> to {proposal.payeeName}, written for {formatMoney(proposal.amountCents)}.
          The amounts differ, so it isn't matched. Check the cheque before going further.
        </span>
      </p>
    );
  }
  return (
    <div className="txn-cheque txn-cheque--match">
      <FileCheck2 size={14} aria-hidden="true" />
      <span>
        Looks like <Link to={chequeHref(proposal.chequeId)}>cheque {proposal.number}</Link> to {proposal.payeeName}, written {formatDate(proposal.date)} for <Money cents={proposal.amountCents} />.
      </span>
      {data.canWrite && (
        <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void (async () => {
          setBusy(true);
          try {
            await clear({ id: proposal.chequeId, financialTransactionId: transactionId });
            notifyTransactionsChanged(societyId, [transactionId]);
            toast.success(`Cheque ${proposal.number} cleared`, "The withdrawal is reconciled against the payment already in the books.");
          } catch (error) {
            toast.error("Couldn't clear the cheque", errorText(error));
          } finally {
            setBusy(false);
          }
        })()}>Clear cheque {proposal.number}</button>
      )}
    </div>
  );
}
