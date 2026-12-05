// The payment list styles (.batch-items) shared with payment batches.
import "../automation/financeWorkflow.css";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Check } from "lucide-react";
import { api } from "@/lib/convexApi";
import { usePermissionedMutation } from "@/hooks/usePermissionedMutation";
import { RecordPanel } from "@/platform/record-engine";
import { Field, InspectorNote } from "@/components/ui";
import { DatePicker } from "@/components/DatePicker";
import { Modal } from "@/components/Modal";
import { Money } from "@/components/Money";
import { StatusPill } from "@/components/StatusPill";
import { useToast } from "@/components/Toast";
import { formatDate, formatDateTime, pluralize } from "@/lib/format";
import { AGREEMENT_STAGE_LABEL, AGREEMENT_STAGE_MEANING, agreementStage, errorText, padHref, type PadAgreement, type PadWorkspace } from "./types";

/**
 * One agreement in the record panel: its terms (and a raise waiting for
 * approval beside them), the signed agreement, its approvals and history,
 * the debits it covered recently, and Approve, Change, Withdraw the raise and
 * End.
 */
export function AgreementPanel({ agreement, data, canWrite, onClose, onEdit }: { agreement: PadAgreement; data: PadWorkspace; canWrite: boolean; onClose: () => void; onEdit: () => void }) {
  const approve = usePermissionedMutation(api.padAgreements.approve, true);
  const discard = usePermissionedMutation(api.padAgreements.discardChange, canWrite);
  const end = usePermissionedMutation(api.padAgreements.end, canWrite);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [ending, setEnding] = useState(false);
  const [endDate, setEndDate] = useState(data.today);
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const stage = agreementStage(agreement, data.today);
  const waiting = agreement.status === "awaiting_approval" || Boolean(agreement.pending);
  const debits = [...data.covered, ...data.flagged, ...data.resolved].filter((row) => row.agreementId === agreement._id).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8);

  const run = async (label: string, work: () => Promise<unknown>, success: string, description?: string) => {
    setBusy(true);
    try {
      await work();
      toast.success(success, description);
      return true;
    } catch (error) {
      toast.error(`Couldn't ${label}`, errorText(error));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const primaryAction = waiting && agreement.canApprove ? (
    <button type="button" className="btn btn--accent" disabled={busy} onClick={() => void run("approve the agreement", () => approve({ id: agreement._id }), agreement.approvalsRemaining <= 1 ? "Agreement approved" : "Approval recorded", agreement.approvalsRemaining <= 1 ? "Its debits are checked against these terms now." : undefined)}>
      <Check size={12} aria-hidden="true" /> Approve
    </button>
  ) : null;
  const secondaryActions = canWrite && agreement.status !== "canceled" ? (
    <>
      <button type="button" className="btn" disabled={busy} onClick={onEdit}>Change</button>
      {agreement.pending && <button type="button" className="btn" disabled={busy} onClick={() => void run("withdraw the raise", () => discard({ id: agreement._id }), "Raise withdrawn")}>Withdraw the raise</button>}
    </>
  ) : null;
  const menu = canWrite && agreement.status !== "canceled" ? [{ id: "end", label: "End the agreement…", destructive: true, disabled: busy, onSelect: () => setEnding(true) }] : [];

  return (
    <RecordPanel
      recordId={agreement._id}
      kind="Pre-authorized debit agreement"
      noun="agreement"
      title={agreement.vendorName}
      titleText={`${agreement.vendorName} pre-authorized debit agreement`}
      status={<StatusPill meaning={AGREEMENT_STAGE_MEANING[stage]}>{AGREEMENT_STAGE_LABEL[stage]}</StatusPill>}
      meta={`${agreement.frequencyLabel} · ${agreement.bankAccountName}`}
      onClose={onClose}
      menu={menu}
      primaryAction={primaryAction}
      secondaryActions={secondaryActions}
      className="pad-panel"
    >
      <div className="claim-drawer__hero">
        <Money cents={agreement.maxAmountCents} variant="hero" />
        <span className="muted pad-hero-note">at most, per debit</span>
      </div>
      <dl className="claim-drawer__facts">
        <div><dt>Vendor</dt><dd><Link to={`/app/bills/vendors?vendor=${encodeURIComponent(agreement.vendorId)}`}>{agreement.vendorName}</Link></dd></div>
        {agreement.statementName && <div><dt>On statements as</dt><dd>{agreement.statementName}</dd></div>}
        <div><dt>Draws on</dt><dd>{agreement.bankAccountName}</dd></div>
        {agreement.expectedAmountCents && <div><dt>Usual amount</dt><dd><Money cents={agreement.expectedAmountCents} /></dd></div>}
        <div><dt>How often</dt><dd>{agreement.frequencyLabel}</dd></div>
        <div><dt>From</dt><dd>{formatDate(agreement.startDate)}</dd></div>
        <div><dt>Until</dt><dd>{agreement.endDate ? formatDate(agreement.endDate) : "No end date"}</dd></div>
        <div><dt>Signed agreement</dt><dd>{agreement.documentId ? <Link to={`/app/documents/${agreement.documentId}`}>{agreement.documentTitle ?? "Open"}</Link> : <span className="muted">Not attached</span>}</dd></div>
        {agreement.approvedAtISO && <div><dt>Approved</dt><dd>{formatDate(agreement.approvedAtISO)}</dd></div>}
      </dl>
      {agreement.notes && <p className="claim-drawer__notes">{agreement.notes}</p>}

      {agreement.pending && (
        <InspectorNote title="A raise is waiting for approval">
          Up to <Money cents={agreement.pending.maxAmountCents} /> {(agreement.pending.frequencyLabel ?? agreement.pending.frequency).toLowerCase()} from {agreement.pending.bankAccountName ?? "the bank account"},
          from {formatDate(agreement.pending.startDate)}{agreement.pending.endDate ? ` until ${formatDate(agreement.pending.endDate)}` : ", with no end date"}. The terms above stay in force until it's approved.
        </InspectorNote>
      )}
      {agreement.status === "canceled" && <InspectorNote tone="warn" title="Ended">{agreement.cancelReason}{agreement.endDate ? ` · ${formatDate(agreement.endDate)}` : ""}</InspectorNote>}

      {waiting && (
        <section className="claim-drawer__section" aria-labelledby="pad-approvals-title">
          <h3 id="pad-approvals-title" className="claim-drawer__section-title">Approvals</h3>
          {agreement.approvals.length ? (
            <ul className="claim-drawer__votes">{agreement.approvals.map((vote) => <li key={`${vote.userId}-${vote.atISO}`}>{vote.name} approved {formatDateTime(vote.atISO)}</li>)}</ul>
          ) : <p className="muted">No approvals yet.</p>}
          <p className="claim-drawer__rule muted">It needs {pluralize(agreement.approvalsRequired, "approval")} under your approval rules for payments, not from whoever recorded or changed it.</p>
          {!agreement.canApprove && agreement.cannotApproveReason && <p className="claim-drawer__reason" role="note"><strong>Why you can't approve:</strong> {agreement.cannotApproveReason}</p>}
        </section>
      )}

      <section className="claim-drawer__section" aria-labelledby="pad-debits-title">
        <h3 id="pad-debits-title" className="claim-drawer__section-title">Recent debits</h3>
        {debits.length ? (
          <ul className="batch-items">
            {debits.map((debit) => (
              <li key={debit._id} className="batch-items__item">
                <div className="batch-items__head">
                  <span className="batch-items__payee"><Link to={padHref({ debit: debit._id, ...(debit.status !== "flagged" ? { status: debit.status } : {}) })}>{debit.description}</Link></span>
                  <Money cents={debit.amountCents} tone="out" />
                </div>
                <div className="batch-items__meta muted"><span>{formatDate(debit.date)}</span><span>{debit.status === "covered" ? "Covered" : debit.status === "flagged" ? debit.reasonLabels.join("; ") : debit.resolution?.label}</span></div>
              </li>
            ))}
          </ul>
        ) : <p className="muted">No debits from {agreement.vendorName} have come in yet in the last few months.</p>}
      </section>

      <section className="claim-drawer__section" aria-labelledby="pad-history-title">
        <h3 id="pad-history-title" className="claim-drawer__section-title">History</h3>
        <ol className="claim-trail">
          {[...agreement.timeline].reverse().map((entry, index) => (
            <li key={`${entry.atISO}-${index}`} className={`claim-trail__item claim-trail__item--${entry.kind}`}>
              <span className="claim-trail__dot" aria-hidden="true" />
              <span>{entry.label}{entry.actorName ? <span className="muted"> · {entry.actorName}</span> : null}<span className="claim-trail__time muted"> · {formatDateTime(entry.atISO)}</span></span>
            </li>
          ))}
        </ol>
      </section>

      {ending && (
        <Modal open onClose={() => setEnding(false)} title={`End ${agreement.vendorName}'s agreement?`} footer={<>
          <button type="button" className="btn" onClick={() => setEnding(false)}>Cancel</button>
          <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void (async () => {
            setTried(true);
            if (!reason.trim()) return;
            if (await run("end the agreement", () => end({ id: agreement._id, endDate, reason: reason.trim() }), "Agreement ended", "Debits from this vendor after the end date are flagged.")) setEnding(false);
          })()}>End agreement</button>
        </>}>
          <p className="muted">Record that the agreement was cancelled with the vendor. Debits from them after this date are flagged. Tell your bank too, so it refuses further debits.</p>
          <div className="cheque-end-form">
            <Field label="Ended on"><DatePicker value={endDate} clearable={false} onChange={(value) => value && setEndDate(value)} /></Field>
            <Field label="Why" error={tried && !reason.trim() ? "Say why." : undefined}><input className="input" value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} placeholder="Switched to paying by e-Transfer" /></Field>
          </div>
        </Modal>
      )}
    </RecordPanel>
  );
}
