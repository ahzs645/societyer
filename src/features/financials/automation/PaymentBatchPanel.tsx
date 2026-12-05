import { useState } from "react";
import { useQuery } from "convex/react";
import { useSociety } from "@/hooks/useSociety";
import { api } from "@/lib/convexApi";
import { usePermissionedMutation } from "@/hooks/usePermissionedMutation";
import { Badge, Field, InspectorNote, type ToneVariant } from "@/components/ui";
import { RecordPanel } from "@/platform/record-engine";
import { Ban } from "lucide-react";
import { Select } from "@/components/Select";
import { STATUS_MEANING_TONE, StatusPill, type StatusMeaning } from "@/components/StatusPill";
import { Money } from "@/components/Money";
import { Modal, useConfirm, usePrompt } from "@/components/Modal";
import { useToast } from "@/components/Toast";
import { formatDate, formatDateTime, pluralize } from "@/lib/format";
import { downloadText } from "../../assets/assetUtils";
import { escapeCsvCell } from "@/lib/csv";
import {
  MANUAL_PAYMENT_METHODS,
  MANUAL_PAYMENT_METHOD_LABELS,
  PAYMENT_BATCH_FORMAT_LABELS,
  manualReferenceProblem,
  type ManualPaymentMethod,
} from "../../../../shared/paymentFiles";
import type { Batch, BatchWorkspace } from "./PaymentBatchForms";
import { Link } from "react-router-dom";
import { financeRecordHref } from "../financeRecordLinks";
import { RemittanceAdviceList } from "../remittance/RemittanceAdvice";
import { offerRemittancePrompt, type RemittanceOffer } from "../remittance/remittanceEvents";

/** The bill, claim or pay run a batch payment settles, where it opens. */
function batchItemHref(item: { kind: string; billId?: string; expenseReportId?: string; payrollCalculationId?: string }): string | null {
  if (item.kind === "bill") return financeRecordHref("bills", item.billId);
  if (item.kind === "expense_claim") return financeRecordHref("expenseReports", item.expenseReportId);
  if (item.kind === "payroll") return financeRecordHref("payrollCalculations", item.payrollCalculationId);
  return null;
}

export type BatchStage = "draft" | "approval" | "ready" | "sent" | "completed" | "canceled";

/** Where a batch sits: a manual run is complete once sent (each payment matches its own bank line). */
export function batchStage(batch: Pick<Batch, "status" | "isManual">): BatchStage {
  if (batch.status === "draft") return "draft";
  if (batch.status === "awaiting_approval") return "approval";
  if (batch.status === "approved") return "ready";
  if (batch.status === "sent") return batch.isManual ? "completed" : "sent";
  if (batch.status === "matched") return "completed";
  return "canceled";
}

export const STAGE_LABEL: Record<BatchStage, string> = {
  draft: "Draft",
  approval: "Needs approval",
  ready: "Ready to send",
  sent: "Sent, waiting for the bank",
  completed: "Paid",
  canceled: "Canceled",
};

/** What each stage means; its colour comes from StatusPill's one map. */
export const STAGE_MEANING: Record<BatchStage, StatusMeaning> = {
  draft: "draft",
  approval: "waiting",
  ready: "open",
  sent: "waiting",
  completed: "paid",
  canceled: "void",
};

export const STAGE_TONE: Record<BatchStage, ToneVariant> = Object.fromEntries(
  Object.entries(STAGE_MEANING).map(([stage, meaning]) => [stage, STATUS_MEANING_TONE[meaning]]),
) as Record<BatchStage, ToneVariant>;

const KIND_LABEL = { bill: "Bill", expense_claim: "Reimbursement", payroll: "Net pay" } as const;

function errorText(error: unknown) {
  return error instanceof Error && error.message ? error.message.replace(/^.*Uncaught Error:\s*/, "").split("\n")[0] : "Try again.";
}

/** A CSV of a manual run, to print or work through: payee, email, amount, how and reference. */
function manualRunCsv(batch: Batch): string {
  // Payee names and references are typed by people: escapeCsvCell defuses formula-looking text, also inside quotes.
  const quote = (value: string) => escapeCsvCell(value);
  const rows = batch.items.map((item) => [
    item.payeeName,
    item.payeeEmail ?? "",
    (item.amountCents / 100).toFixed(2),
    item.method && item.method in MANUAL_PAYMENT_METHOD_LABELS ? MANUAL_PAYMENT_METHOD_LABELS[item.method as ManualPaymentMethod] : "",
    item.reference,
    item.paymentReference ?? "",
  ]);
  return [["Payee", "Email", "Amount", "Method", "For", "Cheque or confirmation"], ...rows].map((row) => row.map((cell) => quote(String(cell))).join(",")).join("\n");
}

/**
 * One payment batch in the side panel: what it pays (each payee, amount and
 * how), its totals, the approvals it has and needs, the bank file, and its
 * history, with the actions its stage allows. Approvers see when each
 * payee's bank details last changed, and a warning when that was after the
 * payee was last paid. A paid item whose money came back can be marked
 * returned, which reopens its bill or claim.
 */
export function PaymentBatchPanel({
  batch,
  data,
  canWrite,
  canDownload,
  onClose,
  onEdit,
}: {
  batch: Batch;
  data: BatchWorkspace;
  canWrite: boolean;
  canDownload: boolean;
  onClose: () => void;
  onEdit: () => void;
}) {
  const submit = usePermissionedMutation(api.paymentBatches.submit, canWrite);
  const approve = usePermissionedMutation(api.paymentBatches.approve, true);
  const decline = usePermissionedMutation(api.paymentBatches.decline, canWrite);
  const cancel = usePermissionedMutation(api.paymentBatches.cancel, canWrite);
  const generate = usePermissionedMutation(api.paymentBatches.generateFile, canDownload);
  const sent = usePermissionedMutation(api.paymentBatches.confirmSent, canWrite);
  const match = usePermissionedMutation(api.paymentBatches.matchBankDebit, canWrite);
  const unmatch = usePermissionedMutation(api.paymentBatches.unmatchBankDebit, canWrite);
  const returned = usePermissionedMutation(api.paymentBatches.markItemReturned, canWrite);
  const setMethod = usePermissionedMutation(api.paymentBatches.setItemMethod, canWrite);
  const confirm = useConfirm();
  const prompt = usePrompt();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const stage = batchStage(batch);
  const formatLabel = PAYMENT_BATCH_FORMAT_LABELS[batch.format];
  const hasFile = (batch.files as Array<{ format: string }>).some((file) => file.format === batch.format);
  const candidates = data.debitCandidates[batch._id] ?? [];
  const reviewing = batch.status === "awaiting_approval" || batch.status === "approved";

  const run = async (label: string, work: () => Promise<unknown>, success?: string) => {
    setBusy(true);
    try {
      await work();
      if (success) toast.success(success);
      return true;
    } catch (error) {
      toast.error(`Couldn't ${label}`, errorText(error));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const returnToDraft = async () => {
    const reason = await prompt({
      title: `Return ${batch.number} to draft?`,
      message: hasFile ? "Discard any bank file you downloaded, and check the bank has received no file for this batch." : "Its approvals are cleared and it can be edited again.",
      placeholder: "Why it's going back",
      confirmLabel: "Return to draft",
      required: true,
    });
    if (reason) await run("return the batch to draft", () => decline({ id: batch._id, reason }), "Returned to draft");
  };

  const markReturned = async (item: Batch["items"][number]) => {
    const reason = await prompt({
      title: `${item.payeeName}'s payment came back?`,
      message: item.kind === "bill"
        ? "The bill payment is reversed (dated today) and the bill is owed again. The payee's bank details are flagged to check before paying them again."
        : "The reimbursement is reversed (dated today) and the claim goes back to approved, ready to pay again. The payee's bank details are flagged to check.",
      placeholder: "What the bank said, for example account closed",
      confirmLabel: "Mark returned",
      required: true,
    });
    if (reason) await run("mark the payment returned", () => returned({ id: batch._id, itemKey: item.key, reason }), "Marked returned");
  };

  const cancelBatch = async () => {
    if (await confirm({ title: `Cancel ${batch.number}?`, message: batch.isManual ? "Cancel only if none of these payments was sent." : "Cancel only if the bank has not received a file for this batch.", confirmLabel: "Cancel batch", tone: "danger" })) {
      await run("cancel the batch", () => cancel({ id: batch._id }), "Batch canceled");
    }
  };
  const confirmSent = () => {
    if (batch.isManual) setSending(true);
    else void (async () => {
      if (await confirm({ title: "Confirm the bank has the file", message: "Confirm only after uploading this batch's file to the bank. This records the payments and uses the file number.", confirmLabel: "Confirm sent" })) {
        await run("confirm the batch was sent", async () => offerRemittancePrompt(((await sent({ id: batch._id })) as { remittance?: RemittanceOffer[] } | null)?.remittance), "Payments recorded");
      }
    })();
  };

  // The footer's one primary action follows the batch's stage: submit a
  // draft, approve it, confirm it sent. Canceling sits in the "…" menu.
  const primaryAction = canWrite && batch.status === "draft" ? (
    <button type="button" className="btn btn--accent" disabled={busy} onClick={() => void run("submit the batch", () => submit({ id: batch._id }), "Sent for approval")}>Submit for approval</button>
  ) : batch.status === "awaiting_approval" && batch.canApprove ? (
    <button type="button" className="btn btn--accent" disabled={busy} onClick={() => void run("approve the batch", () => approve({ id: batch._id }), "Approval recorded")}>Approve</button>
  ) : batch.status === "approved" && canWrite ? (
    <button type="button" className="btn btn--accent" disabled={busy || (!batch.isManual && !hasFile)} title={!batch.isManual && !hasFile ? "Download the bank file first." : undefined} onClick={confirmSent}>Confirm sent</button>
  ) : null;
  const secondaryActions = (
    <>
      {canWrite && batch.status === "draft" && (
        <button type="button" className="btn" disabled={busy || batch.items.length !== batch.itemCount} onClick={onEdit}>Edit</button>
      )}
      {canWrite && reviewing && <button type="button" className="btn" disabled={busy} onClick={() => void returnToDraft()}>Return to draft</button>}
      {batch.status === "approved" && !batch.isManual && canDownload && (
        <button type="button" className="btn" disabled={busy} onClick={() => void run("make the bank file", async () => {
          const file = await generate({ id: batch._id });
          downloadText(file.fileName, file.content, file.mimeType);
        }, "Bank file downloaded")}>Download bank file</button>
      )}
      {batch.status === "matched" && batch.financialTransactionId && (
        <Link className="btn" to={`/app/financials/transactions?transaction=${encodeURIComponent(batch.financialTransactionId)}`}>Open the bank debit</Link>
      )}
      {canWrite && batch.status === "matched" && (
        <button type="button" className="btn" disabled={busy} onClick={() => void run("unmatch the bank debit", () => unmatch({ id: batch._id }), "Bank debit unmatched")}>Unmatch bank debit</button>
      )}
    </>
  );
  const menu = canWrite && ["draft", "awaiting_approval", "approved"].includes(batch.status)
    ? [{ id: "cancel", label: "Cancel batch…", icon: <Ban size={14} />, destructive: true, disabled: busy, onSelect: () => void cancelBatch() }]
    : [];

  return (
    <RecordPanel
      recordId={batch._id}
      kind="Payment batch"
      noun="batch"
      title={batch.number}
      titleText={`Payment batch ${batch.number}`}
      status={<StatusPill meaning={STAGE_MEANING[stage]}>{STAGE_LABEL[stage]}</StatusPill>}
      meta={`${formatLabel} · ${formatDate(batch.paymentDate)}`}
      onClose={onClose}
      // Payments being confirmed keep the panel on this batch.
      beforeStep={() => {
        if (!sending) return false;
        toast.warn("Finish or cancel confirming the payments first", { dedupeKey: "batch-panel-unsaved" });
        return true;
      }}
      menu={menu}
      primaryAction={primaryAction}
      secondaryActions={secondaryActions}
      className="batch-panel"
    >
      <div className="claim-drawer__hero">
        <Money cents={batch.totalCents} currency={batch.currency} variant="hero" />
      </div>
      <dl className="claim-drawer__facts">
        <div><dt>Payment date</dt><dd>{formatDate(batch.paymentDate)}</dd></div>
        <div><dt>How it's paid</dt><dd>{formatLabel}</dd></div>
        <div><dt>Payments</dt><dd>{pluralize(batch.itemCount, "payment")}{batch.returnedCount ? `, ${batch.returnedCount} returned` : ""}</dd></div>
        <div><dt>Approvals</dt><dd>{batch.approvals.length} of {batch.approvalsRequired}</dd></div>
        {batch.fundingAccountName && <div><dt>Paid from</dt><dd>{batch.fundingAccountName}</dd></div>}
        {batch.sentAtISO && <div><dt>Sent</dt><dd>{formatDate(batch.sentAtISO)}{batch.sentByName ? ` by ${batch.sentByName}` : ""}</dd></div>}
      </dl>

      {batch.declinedReason && batch.status === "draft" && <InspectorNote tone="warn" title="Returned to draft">{batch.declinedReason}</InspectorNote>}
      {batch.status === "awaiting_approval" && !batch.canApprove && batch.cannotApproveReason && <InspectorNote title="Your approval">{batch.cannotApproveReason.replace(/claim/g, "batch")}</InspectorNote>}
      {batch.isManual && batch.status === "approved" && (
        <InspectorNote title="Send each payment">
          Send each e-Transfer or write each cheque, then choose Confirm sent and enter the cheque numbers or e-Transfer confirmations.{" "}
          <button type="button" className="link-button" onClick={() => downloadText(`${batch.number} payments.csv`, manualRunCsv(batch), "text/csv")}>Download the list</button>
        </InspectorNote>
      )}

      <section className="claim-drawer__section" aria-labelledby="batch-items-title">
        <h3 id="batch-items-title" className="claim-drawer__section-title">Payments</h3>
        <ul className="batch-items">
          {batch.items.map((item) => {
            const changed = item.bankingChangedSinceLastPayment && !batch.isManual && reviewing;
            return (
              <li key={item.key} className={`batch-items__item${item.status === "returned" ? " batch-items__item--returned" : ""}`}>
                <div className="batch-items__head">
                  <span className="batch-items__payee">{item.payeeName}</span>
                  <Money cents={item.amountCents} currency={batch.currency} />
                </div>
                <div className="batch-items__meta muted">
                  <span>{batchItemHref(item) ? <Link to={batchItemHref(item)!}>{KIND_LABEL[item.kind]}</Link> : KIND_LABEL[item.kind]} · {item.reference}</span>
                  {batch.isManual && item.method && !(canWrite && ["draft", "awaiting_approval", "approved"].includes(batch.status)) && <span>{MANUAL_PAYMENT_METHOD_LABELS[item.method as ManualPaymentMethod] ?? item.method}{item.paymentReference ? ` ${item.paymentReference}` : ""}</span>}
                  {!batch.isManual && (item.banking ? <span>Account {item.banking.accountMasked}</span> : <span>Bank details needed</span>)}
                  {!batch.isManual && item.bankingUpdatedAtISO && <span className={changed ? "batch-items__warn" : undefined}>Bank details changed {formatDate(item.bankingUpdatedAtISO)}{changed ? (item.lastPaidAtISO ? ", after the last payment" : ", never paid before") : ""}</span>}
                  {item.bankingNeedsCheck && item.status !== "returned" && <span className="batch-items__warn">A payment came back: check the bank details</span>}
                </div>
                {item.status === "returned" && (
                  <p className="batch-items__returned"><Badge tone="danger">Returned</Badge> {item.returnReason}{item.returnedDate ? ` · ${formatDate(item.returnedDate)}` : ""}{item.returnedByName ? ` · ${item.returnedByName}` : ""}</p>
                )}
                <div className="batch-items__actions">
                  {batch.isManual && canWrite && ["draft", "awaiting_approval", "approved"].includes(batch.status) && (
                    <Select<ManualPaymentMethod>
                      value={(item.method as ManualPaymentMethod) ?? "e_transfer"}
                      onChange={(method) => void run("change how it's paid", () => setMethod({ id: batch._id, itemKey: item.key, method }))}
                      options={MANUAL_PAYMENT_METHODS.map((method) => ({ value: method, label: MANUAL_PAYMENT_METHOD_LABELS[method] }))}
                      disabled={busy}
                      aria-label={`How ${item.payeeName} is paid`}
                    />
                  )}
                  {canWrite && (batch.status === "sent" || batch.status === "matched") && item.status === "paid" && item.kind !== "payroll" && (
                    <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void markReturned(item)}>Payment came back</button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        <p className="batch-items__total"><span>Total</span> <Money cents={batch.totalCents} currency={batch.currency} /></p>
      </section>

      {batch.status === "sent" && !batch.isManual && (
        <section className="claim-drawer__section" aria-labelledby="batch-debit-title">
          <h3 id="batch-debit-title" className="claim-drawer__section-title">Bank debit</h3>
          {candidates.length ? (
            <ul className="batch-items">
              {candidates.map((candidate) => (
                <li key={candidate._id} className="batch-items__item">
                  <div className="batch-items__head">
                    <span className="batch-items__payee">{candidate.description || "Bank debit"}</span>
                    <Money cents={candidate.amountCents} currency={batch.currency} />
                  </div>
                  <div className="batch-items__meta muted"><span>{formatDate(candidate.date)}</span></div>
                  {canWrite && <div className="batch-items__actions"><button type="button" className="btn btn--sm" disabled={busy} onClick={() => void run("match the bank debit", () => match({ id: batch._id, financialTransactionId: candidate._id }), "Bank debit matched")}>Match</button></div>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No bank withdrawal of exactly this total has been imported yet. Once the bank's debit for the batch arrives, match it here.</p>
          )}
        </section>
      )}

      {(batch.status === "sent" || batch.status === "matched") && <RemittanceAdviceList batchId={batch._id} />}

      <section className="claim-drawer__section" aria-labelledby="batch-approvals-title">
        <h3 id="batch-approvals-title" className="claim-drawer__section-title">Approvals</h3>
        {batch.approvals.length ? (
          <ul className="claim-drawer__votes">
            {(batch.approvals as Array<{ userId: string; name: string; atISO: string }>).map((approval) => <li key={approval.userId}>{approval.name} approved {formatDateTime(approval.atISO)}</li>)}
          </ul>
        ) : (
          <p className="muted">{batch.status === "draft" ? "Submit the batch to ask for approval." : "No approvals yet."}</p>
        )}
        <p className="claim-drawer__rule muted">It needs {pluralize(batch.approvalsRequired, "approval")} under your approval rules, not from the person who made it.</p>
      </section>

      {!batch.isManual && (
        <section className="claim-drawer__section" aria-labelledby="batch-file-title">
          <h3 id="batch-file-title" className="claim-drawer__section-title">Bank file</h3>
          {(batch.files as Array<{ fileName: string; generatedAtISO: string; generatedByName: string; fileCreationNumber?: number }>).length ? (
            <ul className="batch-files">
              {(batch.files as Array<{ fileName: string; generatedAtISO: string; generatedByName: string; fileCreationNumber?: number }>).map((file) => (
                <li key={file.fileName}>{file.fileName}{file.fileCreationNumber ? ` · file ${file.fileCreationNumber}` : ""} · made by {file.generatedByName} {formatDateTime(file.generatedAtISO)}</li>
              ))}
            </ul>
          ) : (
            <p className="muted">{batch.status === "approved" ? "Download the bank file and upload it to your bank." : "The bank file can be made once the batch is approved."} The file itself is never stored.</p>
          )}
        </section>
      )}

      <section className="claim-drawer__section" aria-labelledby="batch-history-title">
        <h3 id="batch-history-title" className="claim-drawer__section-title">History</h3>
        <ol className="claim-trail">
          {[...(batch.timeline as Array<{ atISO: string; kind: string; label: string; actorName?: string }>)].reverse().map((entry, index) => (
            <li key={`${entry.atISO}-${index}`} className={`claim-trail__item claim-trail__item--${entry.kind}`}>
              <span className="claim-trail__dot" aria-hidden="true" />
              <span>
                {entry.label}{entry.actorName ? <span className="muted"> · {entry.actorName}</span> : null}
                <span className="claim-trail__time muted"> · {formatDateTime(entry.atISO)}</span>
              </span>
            </li>
          ))}
        </ol>
      </section>

      {sending && <ConfirmManualRun batch={batch} busy={busy} onClose={() => setSending(false)} onConfirm={async (payments) => {
        const ok = await run("record the payments", async () => offerRemittancePrompt(((await sent({ id: batch._id, payments })) as { remittance?: RemittanceOffer[] } | null)?.remittance), "Payments recorded");
        if (ok) setSending(false);
      }} />}
    </RecordPanel>
  );
}

/** "Confirm sent" for a manual run: each payment's method and cheque number or e-Transfer confirmation. */
function ConfirmManualRun({ batch, busy, onClose, onConfirm }: {
  batch: Batch;
  busy: boolean;
  onClose: () => void;
  onConfirm: (payments: Array<{ key: string; method: string; reference: string }>) => Promise<void>;
}) {
  const pending = batch.items.filter((item) => item.status === "pending");
  // The cheque register suggests the next number on the run's bank account; each cheque gets the next one after.
  const society = useSociety();
  const next = useQuery(api.cheques.nextNumber, batch.fundingAccountId && society ? { societyId: society._id, bankAccountId: batch.fundingAccountId } : "skip") as { nextNumber: string } | undefined;
  const [rows, setRows] = useState(() => Object.fromEntries(pending.map((item) => [item.key, { method: (item.method as ManualPaymentMethod) ?? "e_transfer", reference: "" }])) as Record<string, { method: ManualPaymentMethod; reference: string }>);
  const suggested = (key: string) => {
    if (!next?.nextNumber) return "";
    const index = pending.filter((item) => rows[item.key].method === "cheque").findIndex((item) => item.key === key);
    return index < 0 ? "" : String(Number(next.nextNumber) + index).padStart(next.nextNumber.length, "0");
  };
  const [tried, setTried] = useState(false);
  const problems = Object.fromEntries(pending.map((item) => [item.key, manualReferenceProblem(rows[item.key].method, rows[item.key].reference)]));
  const anyProblem = Object.values(problems).some(Boolean);
  return (
    <Modal
      open
      onClose={onClose}
      title={`Record ${pluralize(pending.length, "payment")} sent`}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn--accent" disabled={busy} onClick={() => {
            setTried(true);
            if (anyProblem) return;
            void onConfirm(pending.map((item) => ({ key: item.key, method: rows[item.key].method, reference: rows[item.key].reference.trim() })));
          }}>Confirm sent</button>
        </>
      }
    >
      <p className="muted">Enter each cheque number or e-Transfer confirmation. Each bill and claim is recorded as paid from the run's bank account today.</p>
      <ul className="batch-confirm">
        {pending.map((item) => (
          <li key={item.key} className="batch-confirm__row">
            <div className="batch-items__head"><span className="batch-items__payee">{item.payeeName}</span><Money cents={item.amountCents} currency={batch.currency} /></div>
            <div className="batch-confirm__fields">
              <Field label="How">
                <Select<ManualPaymentMethod> value={rows[item.key].method} onChange={(method) => setRows({ ...rows, [item.key]: { ...rows[item.key], method } })} options={MANUAL_PAYMENT_METHODS.map((method) => ({ value: method, label: MANUAL_PAYMENT_METHOD_LABELS[method] }))} />
              </Field>
              <Field label={rows[item.key].method === "cheque" ? "Cheque number" : "Confirmation"} hint={rows[item.key].method === "cheque" && suggested(item.key) ? `Next in the cheque register: ${suggested(item.key)}` : undefined} error={tried ? problems[item.key] ?? undefined : undefined}>
                <input className="input" inputMode={rows[item.key].method === "cheque" ? "numeric" : "text"} value={rows[item.key].reference} maxLength={60} onChange={(event) => setRows({ ...rows, [item.key]: { ...rows[item.key], reference: event.target.value } })} />
              </Field>
            </div>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
