import { useState } from "react";
import { useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { api } from "@/lib/convexApi";
import { formatDate } from "@/lib/format";
import { DebitResolveForm } from "./DebitResolveForm";
import { padHref, type PadDebit } from "./types";

type ForTransaction = { canWrite: boolean; debit: PadDebit; agreementOptions: Array<{ _id: string; label: string }> } | null;

/**
 * In the transaction panel, for a withdrawal the pre-authorized debit watch
 * looked at: covered by an agreement, flagged (why, the dispute window, and
 * clearing the flag), or resolved (how, by whom).
 */
export function TransactionDebitCheck({ transactionId }: { transactionId: string; societyId: string }) {
  const data = useQuery(api.padAgreements.forTransaction, { id: transactionId }) as ForTransaction | undefined;
  const [open, setOpen] = useState(false);
  if (!data) return null;
  const { debit } = data;
  if (debit.status === "covered") {
    return (
      <p className="txn-cheque">
        <ShieldCheck size={14} aria-hidden="true" />
        <span>Pre-authorized debit covered by <Link to={padHref({ tab: "agreements", agreement: debit.agreementId ?? "" })}>{debit.agreementLabel ?? "its agreement"}</Link>.</span>
      </p>
    );
  }
  if (debit.status === "resolved") {
    return (
      <p className="txn-cheque">
        <ShieldCheck size={14} aria-hidden="true" />
        <span>{debit.resolution?.label ?? "Resolved"}: {debit.resolution?.note} <span className="muted">({debit.resolution?.byName})</span></span>
      </p>
    );
  }
  return (
    <div className="txn-cheque txn-cheque--warn txn-pad">
      <ShieldAlert size={14} aria-hidden="true" />
      <span>
        <strong>Pre-authorized debit to check:</strong> {debit.reasonLabels.join("; ")}.{" "}
        {debit.disputeClosed ? "The usual 90-day window to dispute it has passed." : `Dispute it with the bank by ${formatDate(debit.disputeDeadline)} if it wasn't authorized.`}
      </span>
      {data.canWrite && !open && <button type="button" className="btn btn--sm" onClick={() => setOpen(true)}>Clear the flag</button>}
      {open && <div className="txn-pad__form"><DebitResolveForm debit={debit} agreements={data.agreementOptions} canWrite={data.canWrite} onDone={() => setOpen(false)} /></div>}
    </div>
  );
}
