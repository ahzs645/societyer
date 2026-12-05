import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Ban, CalendarCheck, Check, CircleDollarSign, Landmark, Link2, Pencil, Undo2, X } from "lucide-react";
import { api } from "@/lib/convexApi";
import { optimisticBillDecision } from "../financials/approvals/optimisticDecisions";
import type { Id } from "../../../convex/_generated/dataModel";
import { usePermissionedMutation } from "../../hooks/usePermissionedMutation";
import { Field, InspectorNote } from "../../components/ui";
import { RecordPanel } from "@/platform/record-engine";
import { DatePicker } from "../../components/DatePicker";
import { Money } from "../../components/Money";
import { usePrompt } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { formatDate, formatDateTime } from "../../lib/format";
import { formatMoney } from "../../lib/money";
import { BILL_PAYMENT_METHOD_LABEL, BILL_TERMS_LABEL, canPayStatus, isBillPaymentMethod, normalizeBillTerms, providerLabel } from "../../../shared/bills";
import { FINANCE_EDIT_REQUIRED_REASON } from "../../../shared/expenseApprovals";
import { BillDocumentDropZone } from "./BillDocumentDropZone";
import { BillAdjustments } from "./BillAdjustments";
import { BillPaymentForm } from "./BillPaymentForm";
import { RemittanceAdviceList } from "../financials/remittance/RemittanceAdvice";
import { BillLinkBankPaymentForm } from "./BillLinkBankPaymentForm";
import { ImportedBadge } from "../../components/ImportedBadge";
import { SourceRecordPanel } from "../../components/SourceRecordPanel";
import { BillStatusPill } from "./BillStatusPill";
import { TagChips } from "../financials/transactions/TagPicker";
import { useFinanceTags } from "../financials/transactions/useFinanceTags";
import { TaxBreakdown } from "../financials/salesTax/TaxCodeControls";
import { lineGrossCents, taxCodeLabel } from "../../../shared/salesTax/taxCodes";
import { errorMessage, type BillRow, type BillsWorkspace } from "./types";
import { displayProviderExternalId } from "../../../shared/providerExternalIds";
import { JournalEntryLink } from "../financials/components/JournalNumber";

const EVENT_DOT: Record<string, string> = {
  approved: "approved",
  posted: "approved",
  payment: "paid",
  declined: "declined",
  canceled: "declined",
  reversed: "declined",
  recalled: "recalled",
  reset: "reset",
  payment_removed: "reset",
  payment_reversed: "reset",
};

/**
 * One bill: amounts and dates, approval progress (approve, or decline with a
 * reason), the lines and where they post, payments with their bank matches
 * (record, or remove to undo and unlink), the planned payment date, the bill
 * file and the activity trail. Canceling an approved bill reverses its entry.
 * A bill imported from Wave and never posted says so, links bank payments
 * instead of posting them, and shows its source record.
 */
export function BillDetailDrawer({
  bill,
  workspace,
  societyId,
  canWrite,
  onClose,
  onEdit,
  onOpenBill,
}: {
  bill: BillRow;
  workspace: BillsWorkspace;
  societyId: string;
  canWrite: boolean;
  onClose: () => void;
  onEdit: () => void;
  onOpenBill: (id: string) => void;
}) {
  const toast = useToast();
  const prompt = usePrompt();
  // Approval votes are checked by the approval rules on the server, not by finance edit access alone.
  // The bill shows its new state at once; Convex rolls it back if the server refuses.
  const decide = usePermissionedMutation(api.bills.decide, true).withOptimisticUpdate(optimisticBillDecision);
  const recall = usePermissionedMutation(api.bills.recall, canWrite);
  const submit = usePermissionedMutation(api.bills.submit, canWrite);
  const setSchedule = usePermissionedMutation(api.bills.setSchedule, canWrite);
  const removePayment = usePermissionedMutation(api.bills.removePayment, canWrite);
  const cancel = usePermissionedMutation(api.bills.cancel, canWrite);
  const attachDocument = usePermissionedMutation(api.bills.attachDocument, canWrite);
  const tags = useFinanceTags(bill.lines.some((line) => line.tagIds?.length) ? societyId : undefined);
  const [paying, setPaying] = useState(false);
  const [scheduleDate, setScheduleDate] = useState(bill.scheduledDate ?? "");
  const [busy, setBusy] = useState(false);
  const [reversingPayment, setReversingPayment] = useState<string | null>(null);
  const [paymentReversalDate, setPaymentReversalDate] = useState(workspace.today);
  const [paymentReversalReason, setPaymentReversalReason] = useState("");
  const [paymentReversalError, setPaymentReversalError] = useState("");
  useEffect(() => {
    setPaying(false);
    setScheduleDate(bill.scheduledDate ?? "");
    setReversingPayment(null);
    setPaymentReversalReason("");
    setPaymentReversalError("");
  }, [bill._id, bill.scheduledDate]);

  const vendor = workspace.vendors.find((row) => row._id === bill.vendorId);
  const funds = new Map(workspace.funds.map((fund) => [fund._id, fund.name]));
  const awaiting = bill.status === "awaiting_approval";
  const payable = canPayStatus(bill.status);
  // Imported from Wave and never posted: payments are linked to bank lines, never posted.
  const unposted = bill.unpostedImport;
  const source = providerLabel(bill.provider);
  const reversingUnposted = Boolean(reversingPayment && unposted);

  const run = async (label: string, action: () => Promise<unknown>, success: string, description?: string) => {
    setBusy(true);
    try {
      await action();
      toast.success(success, description);
      return true;
    } catch (error) {
      toast.error(`Couldn't ${label}`, errorMessage(error));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const approve = () =>
    run("approve", () => decide({ id: bill._id as Id<"bills">, decision: "approve" }), bill.approvalsRemaining <= 1 ? "Bill approved" : "Approval recorded",
      bill.approvalsRemaining <= 1 ? "It's posted to Accounts payable and ready to pay." : `${bill.approvalsRemaining - 1} more approval needed.`);

  const decline = async () => {
    const reason = await prompt({ title: "Decline this bill?", message: <p>It goes back to draft with your reason, so it can be fixed and sent again.</p>, placeholder: "What needs to change", confirmLabel: "Decline", multiline: true, required: true });
    if (!reason) return;
    await run("decline", () => decide({ id: bill._id as Id<"bills">, decision: "decline", reason }), "Bill declined", "It's back in drafts with your reason.");
  };

  const cancelBill = async () => {
    const posted = Boolean(bill.journalEntryId);
    const reason = await prompt({
      title: "Cancel this bill?",
      message: <p>{posted ? "It was approved, so a reversing entry takes it back out of Accounts payable, dated today." : "Nothing was posted to the books for it yet."} Canceled bills stay in the list with their trail.</p>,
      placeholder: "Reason (optional)",
      confirmLabel: "Cancel bill",
    });
    if (reason === null) return;
    await run("cancel the bill", () => cancel({ societyId: societyId as Id<"societies">, ids: [bill._id as Id<"bills">], reason: reason || undefined }), "Bill canceled", posted ? "A reversing entry was posted." : undefined);
  };

  const reversePayment = async () => {
    if (!reversingPayment) return;
    setBusy(true); setPaymentReversalError("");
    try {
      if (!paymentReversalReason.trim()) throw new Error("Explain why this payment is being reversed.");
      await removePayment({ id: bill._id as Id<"bills">, paymentKey: reversingPayment, date: paymentReversalDate, reason: paymentReversalReason });
      if (reversingUnposted) toast.success("Bank payment unlinked", "Nothing was posted, so the books are unchanged.");
      else toast.success("Payment reversed", "The original payment and its dated reversal remain in the history.");
      setReversingPayment(null);
    } catch (error) { setPaymentReversalError(errorMessage(error, "Could not reverse the payment.")); }
    finally { setBusy(false); }
  };

  // Who may approve is the server's call (a rule may let the submitter approve, and an editor may not).
  const deciding = awaiting && (bill.canApprove || bill.canDecline);
  const canEdit = (awaiting || bill.status === "draft") && canWrite;
  const canCancel = canWrite && bill.status !== "canceled" && !bill.payments.some((payment) => !payment.reversedDate);
  const canTakeBack = awaiting && bill.isMine && canWrite;

  // The footer's one primary action follows the bill's status: approve it,
  // send it for approval, or record what was paid.
  const primaryAction = deciding ? (
    <button type="button" className="btn btn--accent" disabled={busy || !bill.canApprove} title={bill.cannotApproveReason} onClick={() => void approve()}>
      <Check size={12} aria-hidden="true" /> Approve
    </button>
  ) : bill.status === "draft" && canWrite ? (
    <button type="button" className="btn btn--accent" disabled={busy} onClick={() => void run("send the bill for approval", () => submit({ id: bill._id as Id<"bills"> }), "Sent for approval")}>
      Send for approval
    </button>
  ) : payable && !paying && canWrite ? (
    <button type="button" className="btn btn--accent" disabled={busy} onClick={() => setPaying(true)}>
      {unposted ? <><Link2 size={12} aria-hidden="true" /> Link bank payment</> : <><CircleDollarSign size={12} aria-hidden="true" /> Record payment</>}
    </button>
  ) : null;

  const secondaryActions = (
    <>
      {deciding && (
        <button type="button" className="btn btn--danger" disabled={busy || !bill.canDecline} onClick={() => void decline()}>
          <X size={12} aria-hidden="true" /> Decline
        </button>
      )}
      {canEdit && (
        <button type="button" className="btn" disabled={busy} onClick={onEdit}>
          <Pencil size={12} aria-hidden="true" /> Edit
        </button>
      )}
    </>
  );

  const menu = [
    ...(canTakeBack ? [{ id: "take-back", label: "Take back to draft", icon: <Undo2 size={14} />, disabled: busy, onSelect: () => void run("take the bill back", () => recall({ id: bill._id as Id<"bills"> }), "Bill taken back to draft") }] : []),
    ...(canCancel ? [{ id: "cancel", label: "Cancel bill…", icon: <Ban size={14} />, destructive: true, disabled: busy, onSelect: () => void cancelBill() }] : []),
  ];

  return (
    <RecordPanel
      recordId={bill._id}
      kind="Bill"
      noun="bill"
      title={`${bill.vendorName ?? "Bill"}${bill.billNumber ? ` · ${bill.billNumber}` : ""}`}
      status={<><BillStatusPill status={bill.status} daysOverdue={bill.daysOverdue} />{bill.provider && <ImportedBadge provider={bill.provider} posted={!unposted} />}</>}
      meta={bill.dueDate ? `Due ${formatDate(bill.dueDate)}` : undefined}
      onClose={onClose}
      // A payment or a reversal being entered keeps the panel on this bill.
      beforeStep={() => {
        if (!paying && !reversingPayment) return false;
        toast.warn("Finish or cancel the payment first", { description: "Moving to another bill would drop what you've entered.", dedupeKey: "bill-panel-unsaved" });
        return true;
      }}
      menu={menu}
      primaryAction={primaryAction}
      secondaryActions={secondaryActions}
      className="bill-detail"
    >
      <div className="claim-drawer__hero">
        <Money cents={bill.status === "canceled" ? bill.totalCents : bill.balanceCents} currency={bill.currency} variant="hero" struck={bill.status === "canceled"} />
      </div>
      <dl className="claim-drawer__facts">
        <div><dt>Vendor</dt><dd>{bill.vendorName ?? <span className="muted">Not set</span>}</dd></div>
        <div><dt>Bill #</dt><dd>{bill.billNumber ?? <span className="muted">None</span>}</dd></div>
        <div><dt>Bill date</dt><dd>{formatDate(bill.billDate)}</dd></div>
        <div><dt>Due</dt><dd>{formatDate(bill.dueDate)} <span className="muted">· {BILL_TERMS_LABEL[normalizeBillTerms(bill.terms)]}</span></dd></div>
        <div><dt>Amount</dt><dd><Money cents={bill.totalCents} currency={bill.currency} /></dd></div>
        <div><dt>Paid</dt><dd><Money cents={bill.paidCents} currency={bill.currency} /></dd></div>
        {bill.scheduledDate && bill.status !== "canceled" && <div><dt>Planned payment</dt><dd>{formatDate(bill.scheduledDate)}</dd></div>}
        {vendor?.paymentDetails && <div><dt>How to pay</dt><dd>{vendor.paymentDetails}</dd></div>}
        {bill.provider && bill.externalId && <div><dt>{source} bill id</dt><dd className="mono" title={bill.externalId}>{displayProviderExternalId(bill.provider, bill.externalId)}</dd></div>}
      </dl>
      {unposted && bill.status !== "canceled" && (
        <InspectorNote title={`Imported from ${source} · not posted`}>
          This bill came from {source} and was never posted to these books: there is no journal entry, so Accounts payable doesn't owe it.
          {" "}Its payments are linked to the bank lines that paid them, without posting. Recording a payment, credit or write-off here is turned off, because it would leave Accounts payable out of balance.
        </InspectorNote>
      )}
      {bill.notes && <p className="claim-drawer__notes">{bill.notes}</p>}
      {bill.possibleDuplicate && bill.status !== "canceled" && (
        <InspectorNote tone="warn" title="Possible duplicate">
          {bill.possibleDuplicate.reason === "file"
            ? "Another bill has the same file attached."
            : bill.possibleDuplicate.reason === "amount"
              ? `Another bill from ${bill.vendorName} has the same amount within 14 days${bill.possibleDuplicate.billNumber ? ` (${bill.possibleDuplicate.billNumber})` : ""}.`
              : `Another bill from ${bill.vendorName} has number ${bill.possibleDuplicate.billNumber}.`}{" "}
          <button type="button" className="link-button" onClick={() => onOpenBill(bill.possibleDuplicate!._id)}>Open it</button>
        </InspectorNote>
      )}
      {bill.status === "canceled" && (
        <InspectorNote title="Canceled">
          {bill.cancelReason ? `${bill.cancelReason}. ` : ""}{bill.reversalJournalEntryId ? "A reversing entry took it back out of Accounts payable." : "It was never posted to the books."}
        </InspectorNote>
      )}

      {(awaiting || bill.approvals.length > 0) && (
        <section className="claim-drawer__section" aria-labelledby="bill-approvals">
          <h3 id="bill-approvals" className="claim-drawer__section-title">Approvals</h3>
          <p className="bill-approvals__progress">
            <strong>{bill.approvals.length} of {bill.requiredApprovals}</strong> approval{bill.requiredApprovals === 1 ? "" : "s"}
            {bill.ruleLabel ? <span className="muted"> · {bill.ruleLabel} rule</span> : null}
          </p>
          {bill.approvals.length > 0 && (
            <ul className="claim-drawer__votes">
              {bill.approvals.map((vote) => (
                <li key={`${vote.userId}-${vote.atISO}`}>
                  <Check size={12} aria-hidden="true" /> <strong>{vote.name}</strong>
                  {vote.role ? <span className="muted"> · {vote.role}</span> : null}
                  <span className="muted"> · {formatDateTime(vote.atISO)}</span>
                </li>
              ))}
            </ul>
          )}
          {awaiting && !bill.canApprove && bill.cannotApproveReason && (
            <p className="claim-drawer__reason" role="note">
              <strong>Why you can't approve:</strong> {bill.cannotApproveReason}
              {bill.cannotApproveReason === FINANCE_EDIT_REQUIRED_REASON && (
                <> Set by this workspace's <Link to="/app/approvals?tab=rules" onClick={onClose}>who can approve</Link> setting.</>
              )}
            </p>
          )}
          {awaiting && <p className="claim-drawer__rule muted">Bills use the same approval rules as expense claims.</p>}
        </section>
      )}

      <section className="claim-drawer__section" aria-labelledby="bill-lines">
        <h3 id="bill-lines" className="claim-drawer__section-title">Lines</h3>
        <table className="table table--report">
          <thead>
            <tr><th>Account</th><th>Memo</th><th className="num">Amount</th></tr>
          </thead>
          <tbody>
            {bill.lines.map((line) => (
              <tr key={line.key}>
                <td>{line.accountLabel ?? <span className="muted">No account</span>}{line.fundRestrictionId && funds.get(line.fundRestrictionId) ? <div className="muted">{funds.get(line.fundRestrictionId)}</div> : null}</td>
                <td>{line.memo ?? <span className="muted">—</span>}{line.tagIds?.length ? <div><TagChips tagIds={line.tagIds} tags={tags} /></div> : null}
                  {line.taxCode ? (
                    <div className="bill-detail__tax">
                      {taxCodeLabel(line.taxCode)}
                      {line.taxIncluded === false ? " added on top" : ""}
                      {line.noItc ? " (not claimed back)" : ""}: <TaxBreakdown amountCents={line.amountCents} taxCode={line.taxCode} taxIncluded={line.taxIncluded !== false} />
                    </div>
                  ) : null}
                </td>
                <td className="num"><Money cents={lineGrossCents(line)} currency={bill.currency} /></td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr><td colSpan={2}>Total</td><td className="num"><Money cents={bill.totalCents} currency={bill.currency} /></td></tr>
          </tfoot>
        </table>
        {unposted && (
          <p className="muted bill-detail__posting">Not posted to the books: no journal entry was made for this imported bill{bill.lines.some((line) => !line.accountId) ? ", and its line has no account" : ""}.</p>
        )}
        {bill.journalEntryId && (
          <p className="muted bill-detail__posting">
            Posted {formatDate(bill.billDate)}: debit the accounts above, credit {workspace.accounts.payables?.label ?? "Accounts payable"}.{bill.taxItcAccountId ? " The GST/HST went to GST/HST paid on purchases, to claim back on the GST/HST return." : ""} <JournalEntryLink entryId={String(bill.journalEntryId)} fallback="Open the journal entry" />
          </p>
        )}
      </section>

      {!unposted && <BillAdjustments key={bill._id} bill={bill} workspace={workspace} canWrite={canWrite} />}
      {(payable || bill.payments.length > 0) && (
        <section className="claim-drawer__section" aria-labelledby="bill-payments">
          <h3 id="bill-payments" className="claim-drawer__section-title">Payments</h3>
          {paying && (unposted ? (
            <BillLinkBankPaymentForm bill={bill} workspace={workspace} canWrite={canWrite} onDone={() => setPaying(false)} onCancel={() => setPaying(false)} />
          ) : (
            <BillPaymentForm bill={bill} workspace={workspace} defaultMethod={vendor?.paymentMethod} canWrite={canWrite} onDone={() => setPaying(false)} onCancel={() => setPaying(false)} />
          ))}
          {bill.payments.filter((payment) => !payment.kind || payment.kind === "payment").length === 0 ? (
            !paying && <p className="muted">No payments recorded yet.</p>
          ) : (
            <ul className="bill-payments">
              {bill.payments.filter(payment => !payment.kind || payment.kind === "payment").map((payment) => (
                <li key={payment.key} className="bill-payments__item">
                  <span className="bill-payments__main">
                    <strong><Money cents={payment.amountCents} currency={bill.currency} /></strong>
                    <span className="muted">
                        {formatDate(payment.date)} · {isBillPaymentMethod(payment.method) ? BILL_PAYMENT_METHOD_LABEL[payment.method] : payment.method}
                        {payment.reversedDate ? ` · Reversed ${formatDate(payment.reversedDate)}` : ""}
                      {payment.reference ? ` · ${payment.reference}` : ""}
                      {payment.cashAccountLabel ? ` · from ${payment.cashAccountLabel}` : ""}
                    </span>
                    {payment.transaction && (
                      <span className="bill-payments__match">
                        <Landmark size={12} aria-hidden="true" /> {payment.reversedDate ? "Previously linked to" : "Paid by"}{" "}
                        <Link to={`/app/financials?tab=transactions&transactionId=${encodeURIComponent(payment.transaction._id)}`}>
                          {payment.transaction.counterparty || payment.transaction.description}
                        </Link>
                        {" "}· {[formatDate(payment.transaction.date), payment.transaction.method, payment.transaction.accountLabel].filter(Boolean).join(" · ")} · <Money cents={-payment.transaction.amountCents} currency={bill.currency} />
                      </span>
                    )}
                    {unposted && !payment.journalEntryId && <span className="muted">Linked, not posted</span>}
                  </span>
                  {payment.reversalReason && <p className="muted">{payment.reversalReason}</p>}
                  {canWrite && !payment.reversedDate && ["approved", "scheduled"].includes(bill.lifecycle) && (
                    <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => { setReversingPayment(payment.key); setPaymentReversalDate(payment.date > workspace.today ? payment.date : workspace.today); setPaymentReversalReason(""); setPaymentReversalError(""); setPaying(false); }}>
                      <Undo2 size={12} aria-hidden="true" /> {unposted ? "Remove link" : payment.financialTransactionId ? "Remove and unmatch" : "Remove"}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <RemittanceAdviceList billId={bill._id} />
          {reversingPayment && <form className="form-stack" aria-label="Reverse bill payment" onSubmit={(event) => { event.preventDefault(); void reversePayment(); }}>
            <p className="muted">{reversingUnposted
              ? "Nothing was posted for this payment, so nothing is reversed in the books. The payment is marked removed on the selected date and the bank line is unmatched; its category and reconciliation stay as they are."
              : "This correction posts a reversal on the selected date. The original payment stays in earlier statements. A linked bank transaction is unmatched, and its previous accounting is restored on the correction date when applicable."}</p>
            <Field label="Payment reversal date"><input className="input" type="date" value={paymentReversalDate} min={bill.payments.find((payment) => payment.key === reversingPayment)?.date} max={workspace.today} onChange={(event) => setPaymentReversalDate(event.target.value)} /></Field>
            <Field label="Payment reversal reason"><textarea className="input textarea" maxLength={1000} value={paymentReversalReason} onChange={(event) => setPaymentReversalReason(event.target.value)} /></Field>
            {paymentReversalError && <p className="field__error" role="alert">{paymentReversalError}</p>}
            <div className="pay-form__actions"><button type="button" className="btn" disabled={busy} onClick={() => setReversingPayment(null)}>Cancel payment reversal</button><button type="submit" className="btn btn--accent" disabled={busy || !canWrite}>{reversingUnposted ? "Remove link" : "Post payment reversal"}</button></div>
          </form>}
        </section>
      )}

      {payable && canWrite && (
        <section className="claim-drawer__section" aria-labelledby="bill-schedule">
          <h3 id="bill-schedule" className="claim-drawer__section-title">Planned payment</h3>
          <div className="bill-schedule">
            <Field label="Pay on" hint="A reminder for your team; Societyer doesn't send payments.">
              <DatePicker value={scheduleDate} onChange={setScheduleDate} />
            </Field>
            <button
              type="button"
              className="btn btn--sm"
              disabled={busy || (scheduleDate || "") === (bill.scheduledDate ?? "")}
              onClick={() => void run(
                "save the planned payment",
                () => setSchedule({ id: bill._id as Id<"bills">, scheduledDate: scheduleDate || undefined }),
                scheduleDate ? `Payment planned for ${formatDate(scheduleDate)}` : "Planned payment cleared",
              )}
            >
              <CalendarCheck size={12} aria-hidden="true" /> {scheduleDate ? "Schedule" : "Clear"}
            </button>
          </div>
        </section>
      )}

      <section className="claim-drawer__section" aria-labelledby="bill-document">
        <h3 id="bill-document" className="claim-drawer__section-title">Bill document</h3>
        {bill.document ? (
          <p className="bill-document"><Link to={`/app/documents/${bill.document._id}`}>{bill.document.title}</Link></p>
        ) : bill.status !== "canceled" && canWrite ? (
          <BillDocumentDropZone
            societyId={societyId}
            label={[bill.vendorName, bill.billNumber].filter(Boolean).join(" ")}
            onUploaded={(documentId) => void run("attach the document", () => attachDocument({ id: bill._id as Id<"bills">, documentId: documentId as Id<"documents"> }), "Bill document attached")}
          />
        ) : (
          <p className="muted">No document attached.</p>
        )}
      </section>

      <SourceRecordPanel societyId={societyId} targetTable="bills" targetId={bill._id} />

      <section className="claim-drawer__section" aria-labelledby="bill-activity">
        <h3 id="bill-activity" className="claim-drawer__section-title">Activity</h3>
        <ol className="claim-trail">
          {[...bill.timeline].reverse().map((entry, index) => (
            <li key={`${entry.atISO}-${index}`} className={`claim-trail__item claim-trail__item--${EVENT_DOT[entry.kind] ?? entry.kind}`}>
              <span className="claim-trail__dot" aria-hidden="true" />
              <div>
                <div><strong>{entry.label}</strong>{entry.actorName ? <> by {entry.actorName}</> : null}</div>
                {entry.amountCents != null && <div className="claim-trail__note"><Money cents={entry.amountCents} currency={bill.currency} /></div>}
                <div className="muted claim-trail__time">{formatDateTime(entry.atISO)}</div>
              </div>
            </li>
          ))}
        </ol>
      </section>
    </RecordPanel>
  );
}
