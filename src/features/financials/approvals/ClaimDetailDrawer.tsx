import { pickableAccounts } from "../../../../shared/accountPicker";
import { DocumentPreviewByIdButton } from "../../../components/DocumentFilePreview";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Link } from "react-router-dom";
import ReactMarkdown from "react-markdown";
import { BellRing, Check, CircleDollarSign, Link2, Send, Undo2, X } from "lucide-react";
import { api } from "@/lib/convexApi";
import { optimisticClaimDecision } from "./optimisticDecisions";
import { Badge, Banner, Field } from "../../../components/ui";
import { RecordPanel } from "@/platform/record-engine";
import { Select } from "../../../components/Select";
import { Money } from "../../../components/Money";
import { usePrompt } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { formatDate, formatDateTime } from "../../../lib/format";
import { formatMoney } from "../../../lib/money";
import { ApprovalProgress, ClaimStatusPill } from "./ApprovalProgress";
import { DuplicateNotice, ExceptionRequest, PolicyNotice, ReminderMeta, useClaimShareActions } from "./ClaimChecks";
import { ReceiptDropZone } from "./ReceiptDropZone";
import { PaperlessLinkButton } from "../../paperless/PaperlessPickerContext";
import { useDocumentPickerOptions } from "../components/useDocumentPickerOptions";
import { FINANCE_EDIT_REQUIRED_REASON } from "../../../../shared/expenseApprovals";
import {
  claimPartyKey,
  claimSubmissionDecision,
  evaluateClaimPolicy,
  findLikelyDuplicate,
  formatDistanceKm,
  formatMileageRate,
  type ExpenseClaimPolicy,
} from "../../../../shared/expensePolicy";
import { todayDateOnly } from "../../../../shared/dateOnly";
import { chequeNumberProblem } from "../../../../shared/cheques";
import { RemittanceAdviceList } from "../remittance/RemittanceAdvice";
import { offerRemittancePrompt, type RemittanceOffer } from "../remittance/remittanceEvents";
import type { QueueRow } from "./types";
import type { Id } from "../../../../convex/_generated/dataModel";
import { spendBudgetHref } from "../spendBudgets/spendBudgetLinks";

/** Reasons that come from the matching rule (who it names, self-approval) rather than workspace access. */
const RULE_REASON = /approver for claims of this size|own claim/;

/** How a reimbursement was paid; a cheque goes into the cheque register. */
const CLAIM_PAYMENT_METHODS = [
  { value: "e_transfer", label: "e-Transfer" },
  { value: "cheque", label: "Cheque" },
  { value: "eft", label: "Direct deposit (EFT)" },
  { value: "cash", label: "Cash" },
  { value: "other", label: "Other" },
];

const TRAIL_LABEL: Record<string, string> = {
  submitted: "Submitted",
  approved: "Approved",
  declined: "Declined",
  changes_requested: "Changes requested",
  paid: "Marked paid",
  recalled: "Recalled",
  reset: "Approvals reset",
  draft: "Moved to draft",
  reminded: "Approvers reminded",
  receipt: "Receipt attached",
};

/** Statuses a claim can be (re)submitted from in this drawer. */
const SUBMITTABLE = new Set(["Draft", "Rejected", "Recalled"]);

export function ClaimDetailDrawer({
  row,
  rows = [],
  policy,
  societyId,
  canWrite,
  onClose,
  onOpenClaim,
}: {
  row: QueueRow | null;
  /** Every claim in the queue, for the duplicate check on (re)submit. */
  rows?: readonly QueueRow[];
  /** The workspace claim policy, checked before (re)submitting. */
  policy?: ExpenseClaimPolicy;
  societyId: string;
  canWrite: boolean;
  onClose: () => void;
  /** Open another claim (the duplicate's "View"). */
  onOpenClaim?: (id: string) => void;
}) {
  // The decision shows at once in the queue; Convex rolls it back if the server refuses.
  const decide = useMutation(api.expenseReports.decide).withOptimisticUpdate(optimisticClaimDecision);
  // Wait for the server to verify the setup window and the reviewed version.
  const decideDuringSetup = useMutation(api.expenseReports.decide);
  const setStatus = useMutation(api.expenseReports.setStatus);
  const attachReceipt = useMutation(api.expenseReports.attachReceipt);
  const setSupportingDocument = useMutation(api.expenseReports.setSupportingDocument);
  const accounts = useQuery(api.financialHub.accounts, row ? { societyId: societyId as any } : "skip") as any[] | undefined;
  const prompt = usePrompt();
  const toast = useToast();
  const share = useClaimShareActions();
  const [busy, setBusy] = useState(false);
  const [payment, setPayment] = useState({ method: "e_transfer", reference: "", expenseAccountId: "", bankAccountId: "" });
  const [exceptionReason, setExceptionReason] = useState("");
  const [submitTried, setSubmitTried] = useState(false);
  const [duplicateAcknowledged, setDuplicateAcknowledged] = useState(false);
  const [duplicatePrompt, setDuplicatePrompt] = useState(false);
  const [choosingEvidence, setChoosingEvidence] = useState(false);
  const evidenceOptions = useDocumentPickerOptions(societyId, Boolean(row && choosingEvidence));

  useEffect(() => {
    setPayment({ method: "e_transfer", reference: row?.paymentReference ?? "", expenseAccountId: "", bankAccountId: "" });
  }, [row?._id, row?.paymentReference]);
  useEffect(() => {
    setExceptionReason("");
    setSubmitTried(false);
    setDuplicateAcknowledged(false);
    setDuplicatePrompt(false);
    setChoosingEvidence(false);
  }, [row?._id]);

  // (Re)submission checks run here too, so the requester sees them before the server refuses.
  const submittable = Boolean(row && SUBMITTABLE.has(row.status));
  const submitIssues = useMemo(
    () => (row && submittable && policy
      ? evaluateClaimPolicy(policy, { claimType: row.claimType, amountCents: row.amountCents, receiptDocumentId: row.receiptDocument?._id, notes: row.notes, incurredAtISO: row.incurredAtISO }, todayDateOnly())
      : []),
    [row, submittable, policy],
  );
  const submitDuplicate = useMemo(() => {
    if (!row || !submittable) return null;
    const candidates = rows
      .filter((other) => !["Rejected", "Recalled"].includes(other.status))
      .map((other) => ({ _id: other._id, partyKey: claimPartyKey(other), amountCents: other.amountCents, date: other.incurredAtISO, title: other.title }));
    return findLikelyDuplicate({ _id: row._id, partyKey: claimPartyKey(row), amountCents: row.amountCents, date: row.incurredAtISO }, candidates);
  }, [row, rows, submittable]);

  if (!row) return null;

  const submit = async (label: string, success: string, duplicateOk = duplicateAcknowledged) => {
    setSubmitTried(true);
    if (policy && !claimSubmissionDecision(policy, submitIssues, exceptionReason).allowed) return;
    if (submitDuplicate && !duplicateOk) {
      setDuplicatePrompt(true);
      return;
    }
    await run(label, () => setStatus({ id: row._id as any, status: "Submitted", policyExceptionReason: exceptionReason.trim() || undefined }), success,
      submitIssues.length ? (exceptionReason.trim() ? "Approvers will see your exception request." : "Approvers will see that it misses the claim policy.") : undefined);
  };

  const onReceipt = async (documentId: string) => {
    try {
      await attachReceipt({ id: row._id as any, receiptDocumentId: documentId as any });
      toast.success("Receipt attached");
    } catch (error: any) {
      toast.error("Could not attach the receipt", error?.message);
    }
  };

  const run = async (label: string, action: () => Promise<unknown>, success: string, description?: string) => {
    setBusy(true);
    try {
      await action();
      toast.success(success, description);
    } catch (error: any) {
      toast.error(`Could not ${label}`, error?.message);
    } finally {
      setBusy(false);
    }
  };

  const supportingDocuments = row.supportingDocuments ?? [];
  const setEvidence = (documentId: string, attached: boolean) => setSupportingDocument({
    id: row._id as Id<"expenseReports">, documentId: documentId as Id<"documents">, attached,
  });

  const approve = () =>
    run("approve", () => decide({ id: row._id as any, decision: "approve" }), row.approvalsRemaining <= 1 ? "Claim approved" : "Approval recorded",
      row.approvalsRemaining <= 1 ? "It's ready to pay." : `${row.approvalsRemaining - 1} more approval needed.`);

  const approveDuringSetup = async () => {
    const setupApproval = row.setupApproval;
    if (!setupApproval || busy) return;
    const amount = formatMoney(row.amountCents, { currency: row.currency });
    const reason = await prompt({
      title: "Record a setup self-approval?",
      message: `“${row.title}” for ${row.claimantName} · ${amount} ${row.currency}. Your name and reason will appear in the claim history. This counts as one approval and sends no money.`,
      placeholder: "Why is self-approval needed during setup? (5–500 characters)",
      required: true,
      multiline: true,
      confirmLabel: "Approve during setup",
    });
    if (!reason) return;
    await run("approve during setup", () => decideDuringSetup({
      id: row._id as Id<"expenseReports">, decision: "approve", setupApproval, reason,
    }), "Setup approval recorded", row.approvalsRemaining > 1 ? "Further approval is required." : "Payment is a separate step.");
  };

  const decline = async () => {
    const reason = await prompt({
      title: "Decline claim",
      message: `Tell ${row.claimantName} why “${row.title}” is declined.`,
      placeholder: "Reason",
      required: true,
      multiline: true,
      confirmLabel: "Decline claim",
    });
    if (!reason) return;
    await run("decline", () => decide({ id: row._id as any, decision: "decline", reason }), "Claim declined");
  };

  const requestChanges = async () => {
    const reason = await prompt({
      title: "Ask for changes",
      message: `Tell ${row.claimantName} what to fix on “${row.title}”. They can edit it and send it back for approval.`,
      placeholder: "What needs to change",
      required: true,
      multiline: true,
      confirmLabel: "Ask for changes",
    });
    if (!reason) return;
    await run("ask for changes", () => decide({ id: row._id as any, decision: "request_changes", reason }), "Sent back for changes");
  };

  const markPaid = () =>
    run(
      "mark paid",
      async () =>
        offerRemittancePrompt(((await setStatus({
          id: row._id as any,
          status: "Paid",
          paymentReference: payment.reference.trim() || undefined,
          paymentMethod: payment.method,
          expenseAccountId: (payment.expenseAccountId || undefined) as any,
          bankAccountId: (payment.bankAccountId || undefined) as any,
        })) as { remittance?: RemittanceOffer } | null)?.remittance),
      "Marked paid",
      payment.expenseAccountId && payment.bankAccountId ? "The reimbursement was posted to the ledger." : undefined,
    );

  // New payments post to accounts not archived in the chart (shared/accountPicker.ts).
  const expenseAccounts = pickableAccounts(accounts ?? [], payment.expenseAccountId).filter((account) => account.accountType === "Expense" && account.currency === row.currency);
  const bankAccounts = (accounts ?? []).filter((account) => (account.accountType === "Bank" || account.accountType === "Credit" || account.accountType === "Cash") && account.currency === row.currency);

  // The footer's one primary action follows the claim's status; Decline and
  // Ask for changes sit beside Approve, Recall beside nothing.
  const deciding = row.status === "Submitted" && !row.isMine;
  const canDecide = !busy && (row.canApprove || row.cannotApproveReason === "You've already approved this claim.");
  const primaryAction = row.status === "Draft" ? (
    <button className="btn btn--accent" type="button" disabled={!canWrite || busy} onClick={() => void submit("submit", "Claim submitted for approval")}>
      <Send size={12} aria-hidden="true" /> Submit for approval
    </button>
  ) : row.status === "Submitted" && row.setupApproval ? (
    <button className="btn btn--accent" type="button" disabled={busy} onClick={() => void approveDuringSetup()}>
      <Check size={12} aria-hidden="true" /> Approve during setup
    </button>
  ) : deciding ? (
    <button className="btn btn--accent" type="button" disabled={busy || !row.canApprove} title={row.cannotApproveReason} onClick={() => void approve()}>
      <Check size={12} aria-hidden="true" /> Approve
    </button>
  ) : row.status === "Approved" ? (
    <button className="btn btn--accent" type="button" disabled={!canWrite || busy || Boolean((row.taxCode || payment.method === "cheque") && (!payment.expenseAccountId || !payment.bankAccountId)) || (payment.method === "cheque" && Boolean(chequeNumberProblem(payment.reference)))} onClick={() => void markPaid()}>
      <CircleDollarSign size={12} aria-hidden="true" /> Mark paid
    </button>
  ) : row.status === "Rejected" || row.status === "Recalled" ? (
    <button className="btn btn--accent" type="button" disabled={!canWrite || busy} onClick={() => void submit("resubmit", "Claim resubmitted")}>
      <Undo2 size={12} aria-hidden="true" /> {row.changesRequested ? "Resubmit with changes" : "Resubmit"}
    </button>
  ) : null;
  const secondaryActions = deciding ? (
    <>
      <button className="btn btn--danger" type="button" disabled={!canDecide} onClick={() => void decline()}>
        <X size={12} aria-hidden="true" /> Decline
      </button>
      <button className="btn" type="button" disabled={!canDecide} onClick={() => void requestChanges()}>
        Ask for changes
      </button>
    </>
  ) : row.status === "Submitted" && row.isMine ? (
    <button className="btn" type="button" disabled={!canWrite || busy} onClick={() => void run("recall", () => setStatus({ id: row._id as Id<"expenseReports">, status: "Recalled" }), "Claim recalled")}>
      <Undo2 size={12} aria-hidden="true" /> Recall
    </button>
  ) : null;

  return (
    <RecordPanel
      recordId={row._id}
      kind={row.claimType === "mileage" ? "Mileage claim" : "Expense claim"}
      noun="claim"
      title={row.title}
      status={<ClaimStatusPill status={row.status} changesRequested={row.changesRequested} />}
      meta={`${row.claimantName}${row.isMine ? " (you)" : ""} · ${formatDate(row.incurredAtISO)}`}
      onClose={onClose}
      primaryAction={primaryAction}
      secondaryActions={secondaryActions}
      className="claim-drawer"
    >
      <div className="claim-drawer__hero">
        <Money cents={row.amountCents} currency={row.currency} variant="hero" />
        {row.originalExpense && <span className="muted">Original: <Money cents={row.originalExpense.amountCents} currency={row.originalExpense.currency} /> · 1 {row.originalExpense.currency} = {row.originalExpense.rate} {row.currency}</span>}
        <span className="claim-drawer__badges">
          {row.policyException && <Badge tone="warn">Policy exception</Badge>}
          {!row.policyException && row.policyIssues.length > 0 && row.status === "Submitted" && <Badge tone="warn">Misses policy</Badge>}
          {row.possibleDuplicate && <Badge tone="orange">Possible duplicate</Badge>}
        </span>
      </div>
      <dl className="claim-drawer__facts">
        <div><dt>Requester</dt><dd>{row.claimantName}{row.isMine ? " (you)" : ""}</dd></div>
        <div><dt>Category</dt><dd>{row.category}</dd></div>
        <div><dt>{row.claimType === "mileage" ? "Trip date" : "Incurred"}</dt><dd>{formatDate(row.incurredAtISO)}</dd></div>
        {row.mileage && (
          <>
            <div><dt>Distance</dt><dd>{formatDistanceKm(row.mileage.distanceKm)} × {formatMileageRate(row.mileage.rateCentsPerKm)}</dd></div>
            {(row.mileage.fromLocation || row.mileage.toLocation) && <div><dt>Route</dt><dd>{[row.mileage.fromLocation, row.mileage.toLocation].filter(Boolean).join(" → ")}</dd></div>}
            {row.mileage.tripDescription && <div><dt>Trip</dt><dd>{row.mileage.tripDescription}</dd></div>}
          </>
        )}
        {row.spendBudget && (
          <div><dt>Spend budget</dt><dd><Link to={spendBudgetHref(row.spendBudget._id)}>{row.spendBudget.name}</Link></dd></div>
        )}
        {row.submittedAtISO && <div><dt>Submitted</dt><dd>{formatDate(row.submittedAtISO)}</dd></div>}
        <div>
          <dt>Receipt</dt>
          <dd>{row.receiptDocument ? <><Link to={`/app/documents/${row.receiptDocument._id}`}>{row.receiptDocument.title}</Link> <DocumentPreviewByIdButton documentId={row.receiptDocument._id} /></> : <span className="muted">{row.claimType === "mileage" ? "Not needed for mileage" : "No receipt attached"}</span>}</dd>
        </div>
        {row.paymentReference && <div><dt>Payment reference</dt><dd>{row.paymentReference}</dd></div>}
      </dl>
      {Boolean(row.lines?.length) && <section aria-label="Expense items">
        <h3>Expense items</h3>
        <ul>
          {row.lines?.map((line, index) => <li key={index}>
            <strong>{line.description}</strong> · <Money cents={line.amountCents} currency={row.originalExpense?.currency ?? row.currency} />
            <div className="muted">{[line.merchant, line.category, formatDate(line.incurredAtISO)].filter(Boolean).join(" · ")}</div>
            {line.receiptDocumentId && <DocumentPreviewByIdButton documentId={line.receiptDocumentId} label={`Preview receipt for item ${index + 1}`} />}
          </li>)}
        </ul>
      </section>}
      {row.spendBudget?.exceeds && ["Draft", "Submitted", "Approved"].includes(row.status) && (
        <Banner tone="warn" title="Over the spend budget">
          This claim takes {row.spendBudget.name} over its {formatMoney(row.spendBudget.limitCents)} limit by {formatMoney(-row.spendBudget.remainingAfterCents)} for {formatDate(row.spendBudget.window.start, "MMM d")} – {formatDate(row.spendBudget.window.end)}.
        </Banner>
      )}
      {!row.receiptDocument && row.status !== "Paid" && canWrite && row.claimType !== "mileage" && (
        <ReceiptDropZone societyId={societyId} claimTitle={row.title} onUploaded={(documentId) => onReceipt(documentId)} />
      )}
      {(supportingDocuments.length > 0 || (canWrite && row.status !== "Paid")) && <section aria-label="Supporting documents">
        <h3>Supporting documents</h3>
        {supportingDocuments.length > 0 && <ul>{supportingDocuments.map(document => <li key={document._id}>
          <Link to={`/app/documents/${document._id}`}>{document.title}</Link>{" "}
          <DocumentPreviewByIdButton documentId={document._id} />
          {canWrite && row.status !== "Paid" && <button type="button" className="btn btn--ghost btn--sm" disabled={busy} aria-label={`Unlink ${document.title}`}
            onClick={() => void run("unlink the document", () => setEvidence(document._id, false), "Supporting document unlinked")}><X size={14} /></button>}
        </li>)}</ul>}
        {canWrite && row.status !== "Paid" && <div className="row">
          {choosingEvidence ? <Select value="" searchable placeholder="Choose from Documents" aria-label="Choose a supporting document" disabled={busy}
            options={(evidenceOptions ?? []).filter(document => document._id !== row.receiptDocument?._id
              && !row.lines?.some(line => line.receiptDocumentId === document._id)
              && !supportingDocuments.some(current => current._id === document._id)).map(document => ({ value: document._id, label: document.title }))}
            onChange={id => id && void run("attach the document", async () => { await setEvidence(id, true); setChoosingEvidence(false); }, "Supporting document attached")} />
            : <button type="button" className="btn btn--sm" disabled={busy} onClick={() => setChoosingEvidence(true)}>Choose from Documents</button>}
          <PaperlessLinkButton disabled={busy} onPaperlessLinks={async items => {
            for (const item of items) {
              const id = await item.link({ category: "Other", tags: ["expense-claim", "supporting-evidence"], retentionYears: 7 });
              await setEvidence(id, true);
            }
            toast.success("Supporting document attached");
          }} />
        </div>}
      </section>}
      {row.notes && <div className="claim-drawer__notes">
        <ReactMarkdown skipHtml disallowedElements={["img"]}>{row.notes}</ReactMarkdown>
      </div>}

      {row.status === "Submitted" && <PolicyNotice issues={row.policyIssues} exception={row.policyException} />}
      {row.status !== "Submitted" && !submittable && row.policyException && <PolicyNotice issues={[]} exception={row.policyException} />}
      {row.status === "Submitted" && row.possibleDuplicate && (
        <DuplicateNotice duplicate={row.possibleDuplicate} onView={onOpenClaim ? () => onOpenClaim(row.possibleDuplicate!._id) : undefined} />
      )}
      {submittable && canWrite && policy && (
        <ExceptionRequest issues={submitIssues} enforcement={policy.enforcement} value={exceptionReason} onChange={setExceptionReason} showError={submitTried} />
      )}
      {submittable && submitDuplicate && (duplicatePrompt || row.status === "Draft") && !duplicateAcknowledged && (
        <DuplicateNotice
          duplicate={submitDuplicate}
          onView={onOpenClaim ? () => onOpenClaim(submitDuplicate._id) : undefined}
          onContinue={duplicatePrompt ? () => { setDuplicateAcknowledged(true); setDuplicatePrompt(false); void submit(row.status === "Draft" ? "submit" : "resubmit", row.status === "Draft" ? "Claim submitted for approval" : "Claim resubmitted", true); } : undefined}
          continueLabel={row.status === "Draft" ? "Submit anyway" : "Resubmit anyway"}
        />
      )}

      {row.status === "Submitted" && (
        <section className="claim-drawer__section claim-drawer__share" aria-label="Nudge approvers">
          <div className="claim-drawer__share-actions">
            <button
              type="button"
              className="btn btn--sm"
              disabled={!row.canRemind}
              title={row.canRemind ? undefined : row.nextReminderAtISO ? "Approvers can be reminded once a day." : "Only the requester or someone with finance edit access can remind approvers."}
              onClick={() => void share.remindApprovers(row._id)}
            >
              <BellRing size={12} aria-hidden="true" /> Remind approvers
            </button>
            <button type="button" className="btn btn--sm btn--ghost" onClick={() => void share.copyApprovalLink(row._id)}>
              <Link2 size={12} aria-hidden="true" /> Copy approval link
            </button>
          </div>
          <ReminderMeta lastReminderAtISO={row.lastReminderAtISO} nextReminderAtISO={row.nextReminderAtISO} />
        </section>
      )}

      {row.status !== "Draft" && (
        <section className="claim-drawer__section" aria-labelledby="claim-approvals">
          <h3 id="claim-approvals" className="claim-drawer__section-title">Approvals</h3>
          <ApprovalProgress row={row} />
          <p className="claim-drawer__rule muted">
            {row.ruleThresholdCents > 0 ? `Claims of ${formatMoney(row.ruleThresholdCents)} or more need` : "Every claim needs"} {row.requiredApprovals} approval{row.requiredApprovals === 1 ? "" : "s"}
            {row.ruleBlocksSelfApproval && !row.setupApproval ? ". The standard rule blocks self-approval." : "."}
          </p>
          {row.approvals.length > 0 && (
            <ul className="claim-drawer__votes">
              {row.approvals.map((vote) => (
                <li key={`${vote.userId}-${vote.atISO}`}>
                  <Check size={12} aria-hidden="true" /> <strong>{vote.name}</strong>
                  {vote.role ? <span className="muted"> · {vote.role}</span> : null}
                  <span className="muted"> · {formatDateTime(vote.atISO)}</span>
                </li>
              ))}
            </ul>
          )}
          {row.status === "Submitted" && row.setupApproval && (
            <Banner tone="warn" title="Setup self-approval available">
              You can record one vote with a reason until {formatDateTime(row.setupApproval.untilISO)}. Payment is separate.
            </Banner>
          )}
          {row.status === "Submitted" && !row.setupApproval && !row.canApprove && row.cannotApproveReason && (
            <p className="claim-drawer__reason" role="note">
              <strong>Why you can't approve:</strong> {row.cannotApproveReason}
              {row.setupEligible ? (
                <span className="claim-drawer__reason-source">
                  {" "}During workspace setup, you can temporarily enable admin self-approval in <Link to="/app/approvals?tab=rules">Approval rules</Link>.
                </span>
              ) : row.cannotApproveReason === FINANCE_EDIT_REQUIRED_REASON ? (
                <span className="claim-drawer__reason-source">
                  {" "}Set by this workspace's <Link to="/app/approvals?tab=rules" onClick={onClose}>who can approve claims</Link> setting.
                </span>
              ) : RULE_REASON.test(row.cannotApproveReason) ? (
                <span className="claim-drawer__reason-source">
                  {" "}Set by the approval rule for claims of {formatMoney(row.ruleThresholdCents)} or more.
                </span>
              ) : null}
            </p>
          )}
          {row.declinedReason && (
            <p className="claim-drawer__declined"><strong>{row.changesRequested ? "Changes requested:" : "Declined:"}</strong> {row.declinedReason}</p>
          )}
        </section>
      )}

      {row.status === "Approved" && (
        <section className="claim-drawer__section" aria-labelledby="claim-payment">
          <h3 id="claim-payment" className="claim-drawer__section-title">Payment</h3>
          <Field label="Paid by">
            <Select value={payment.method} onChange={(method) => setPayment({ ...payment, method })} options={CLAIM_PAYMENT_METHODS} aria-label="How the reimbursement was paid" />
          </Field>
          <Field
            label={payment.method === "cheque" ? "Cheque number" : "Payment reference"}
            hint={payment.method === "cheque" ? "The cheque goes into the cheque register. Choose both accounts below so it is in the books until it clears." : "e-Transfer confirmation or EFT reference."}
            error={payment.method === "cheque" && payment.reference.trim() ? chequeNumberProblem(payment.reference) ?? undefined : undefined}
          >
            <input className="input" inputMode={payment.method === "cheque" ? "numeric" : undefined} value={payment.reference} onChange={(event) => setPayment({ ...payment, reference: event.target.value })} />
          </Field>
          {row.taxCode && accounts?.length === 0 && <p className="muted">Add expense and bank accounts before recording this reimbursement.</p>}
          {(accounts ?? []).length > 0 && (
            <div className="claim-drawer__accounts">
              <Field label="Expense account" hint={row.taxCode ? "Choose both accounts to record the reimbursement and its tax." : "Optional. Choose both accounts to post the reimbursement to the ledger."}>
                <Select value={payment.expenseAccountId} onChange={(expenseAccountId) => setPayment({ ...payment, expenseAccountId })} clearable={!row.taxCode} clearLabel="Don't post" placeholder={row.taxCode ? "Choose account" : "Don't post"}
                  options={expenseAccounts.map((account) => ({ value: account._id, label: account.code ? `${account.code} · ${account.name}` : account.name }))} />
              </Field>
              <Field label="Paid from">
                <Select value={payment.bankAccountId} onChange={(bankAccountId) => setPayment({ ...payment, bankAccountId })} clearable={!row.taxCode} clearLabel="Don't post" placeholder={row.taxCode ? "Choose account" : "Don't post"}
                  options={bankAccounts.map((account) => ({ value: account._id, label: account.code ? `${account.code} · ${account.name}` : account.name }))} />
              </Field>
            </div>
          )}
        </section>
      )}

      {row.status === "Paid" && <RemittanceAdviceList expenseReportId={row._id} />}

      <section className="claim-drawer__section" aria-labelledby="claim-activity">
        <h3 id="claim-activity" className="claim-drawer__section-title">Activity</h3>
        {row.trail.length === 0 ? (
          <p className="muted">No activity recorded yet.</p>
        ) : (
          <ol className="claim-trail">
            {[...row.trail].reverse().map((entry, index) => (
              <li key={`${entry.atISO}-${index}`} className={`claim-trail__item claim-trail__item--${entry.action}`}>
                <span className="claim-trail__dot" aria-hidden="true" />
                <div>
                  <div><strong>{TRAIL_LABEL[entry.action] ?? entry.action.replace(/_/g, " ").replace(/^./, (first) => first.toUpperCase())}</strong> by {entry.actorName}</div>
                  {entry.note && <div className="claim-trail__note">{entry.note}</div>}
                  <div className="muted claim-trail__time">{formatDateTime(entry.atISO)}</div>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
    </RecordPanel>
  );
}
