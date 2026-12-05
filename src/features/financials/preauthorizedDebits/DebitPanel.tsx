import { Link } from "react-router-dom";
import { RecordPanel } from "@/platform/record-engine";
import { InspectorNote } from "@/components/ui";
import { Money } from "@/components/Money";
import { StatusPill } from "@/components/StatusPill";
import { formatDate, formatDateTime } from "@/lib/format";
import { financeRecordHref } from "../financeRecordLinks";
import { DebitResolveForm } from "./DebitResolveForm";
import { DEBIT_STATUS_LABEL, DEBIT_STATUS_MEANING, type PadDebit, type PadWorkspace } from "./types";

/**
 * One withdrawal the watch looked at: why it was flagged (or which agreement
 * covers it), the window to dispute it with the bank, and the three ways to
 * clear a flag (an agreement now on file, an authorized one-off, disputed),
 * each recorded with who and a note.
 */
export function DebitPanel({ debit, data, canWrite, onClose, onRecordAgreement }: { debit: PadDebit; data: PadWorkspace; canWrite: boolean; onClose: () => void; onRecordAgreement: (vendorId?: string) => void }) {
  const vendorId = data.agreements.find((row) => row._id === debit.agreementId)?.vendorId;
  return (
    <RecordPanel
      recordId={debit._id}
      kind="Bank debit"
      noun="debit"
      title={debit.vendorName ?? debit.description}
      titleText={debit.description}
      status={<StatusPill meaning={DEBIT_STATUS_MEANING[debit.status]}>{DEBIT_STATUS_LABEL[debit.status]}</StatusPill>}
      meta={formatDate(debit.date)}
      onClose={onClose}
      secondaryActions={<Link className="btn" to={financeRecordHref("financialTransactions", debit._id) ?? "#"}>Open the transaction</Link>}
      className="pad-panel"
    >
      <div className="claim-drawer__hero"><Money cents={debit.amountCents} tone="out" variant="hero" /></div>
      <dl className="claim-drawer__facts">
        <div><dt>Bank line</dt><dd>{debit.description}</dd></div>
        {debit.counterparty && <div><dt>Payee</dt><dd>{debit.counterparty}</dd></div>}
        <div><dt>Date</dt><dd>{formatDate(debit.date)}</dd></div>
        {debit.agreementLabel && <div><dt>Agreement</dt><dd><Link to={`/app/financials/pre-authorized-debits?tab=agreements&agreement=${encodeURIComponent(debit.agreementId ?? "")}`}>{debit.agreementLabel}</Link></dd></div>}
        {debit.status === "flagged" && <div><dt>Dispute by</dt><dd>{debit.disputeClosed ? `${formatDate(debit.disputeDeadline)} (passed)` : `${formatDate(debit.disputeDeadline)}, in ${debit.disputeDaysLeft} day${debit.disputeDaysLeft === 1 ? "" : "s"}`}</dd></div>}
      </dl>
      {debit.status === "flagged" && (
        <InspectorNote tone="warn" title="Why it needs checking">
          <ul className="pad-reasons">{debit.reasonLabels.map((label) => <li key={label}>{label}</li>)}</ul>
          {debit.disputeClosing && <p>The window to dispute this debit with your bank (generally 90 days for an unauthorized pre-authorized debit) closes on {formatDate(debit.disputeDeadline)}.</p>}
          {debit.disputeClosed && <p>The usual 90-day window to dispute it with your bank has passed; ask your bank what can still be done.</p>}
        </InspectorNote>
      )}
      {debit.resolution && (
        <InspectorNote title={debit.resolution.label}>
          {debit.resolution.note} <span className="muted">· {debit.resolution.byName}, {formatDateTime(debit.resolution.atISO)}</span>
        </InspectorNote>
      )}
      {debit.status === "flagged" && canWrite && (
        <section className="claim-drawer__section" aria-labelledby="pad-resolve-title">
          <h3 id="pad-resolve-title" className="claim-drawer__section-title">Clear the flag</h3>
          <DebitResolveForm debit={debit} agreements={data.agreements.filter((row) => row.status === "active").map((row) => ({ _id: row._id, label: `${row.vendorName} · up to $${(row.maxAmountCents / 100).toFixed(2)}` }))} canWrite={canWrite} onRecordAgreement={() => onRecordAgreement(vendorId)} />
        </section>
      )}
    </RecordPanel>
  );
}

