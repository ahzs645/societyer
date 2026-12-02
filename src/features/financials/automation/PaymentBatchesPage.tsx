import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { api } from "@/lib/convexApi";
import { isLocalDataRuntime } from "@/lib/staticRuntime";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { useSociety } from "@/hooks/useSociety";
import { useConfirm } from "@/components/Modal";
import { PageHeader, PageLoading, SeedPrompt } from "@/pages/_helpers";
import { downloadText } from "../../assets/assetUtils";
import { PAYMENT_FILE_FORMAT_LABELS } from "../../../../shared/paymentFiles";
import { BatchEditor, BatchSettings, PayeeSetup, type Batch, type BatchWorkspace } from "./PaymentBatchForms";
import { FinancePanel, money, useFinanceOperation } from "./financeWorkflow";

const STATUS: Record<Batch["status"], string> = { draft: "Draft", awaiting_approval: "Awaiting approval", approved: "Approved", sent: "Sent", matched: "Matched", canceled: "Canceled" };

export function PaymentBatchesPage() {
  const society = useSociety();
  const hosted = !isLocalDataRuntime();
  const { canManageIntegration, canWrite, canExport } = useFinancePermissions();
  const data = useQuery(api.paymentBatches.workspace, society ? { societyId: society._id } : "skip") as BatchWorkspace | undefined;
  const [editing, setEditing] = useState<string>();
  if (society === undefined || (society && !data)) return <PageLoading />;
  if (!society || !data) return <SeedPrompt />;
  return <div className="page finance-workflow__stack">
    <PageHeader title="Payment batches" actions={<>
      <Link className="btn-action" to="/app/bills">Bills</Link>
      {canWrite && <button className="btn-action btn-action--primary" onClick={() => setEditing("new")}>New batch</button>}
    </>} />
    {!hosted && <p className="notice notice--info">A hosted workspace is required to save encrypted bank details and download bank files.</p>}
    {editing && <BatchEditor key={editing} societyId={society._id} data={data} batch={data.batches.find((batch) => batch._id === editing)} onClose={() => setEditing(undefined)} />}
    {data.batches.length ? data.batches.map((batch) => <BatchReview key={batch._id} batch={batch} candidates={data.debitCandidates[batch._id] ?? []} canWrite={canWrite} canDownload={hosted && canManageIntegration && canExport} onEdit={() => setEditing(batch._id)} />)
      : <FinancePanel title="Batches"><p className="muted">No payment batches yet.</p></FinancePanel>}
    {hosted && canManageIntegration && <BatchSettings societyId={society._id} data={data} />}
    <PayeeSetup societyId={society._id} data={data} canManage={hosted && canManageIntegration} />
  </div>;
}

function BatchReview({ batch, candidates, canWrite, canDownload, onEdit }: {
  batch: Batch;
  candidates: BatchWorkspace["debitCandidates"][string];
  canWrite: boolean;
  canDownload: boolean;
  onEdit: () => void;
}) {
  const submit = useMutation(api.paymentBatches.submit);
  const approve = useMutation(api.paymentBatches.approve);
  const decline = useMutation(api.paymentBatches.decline);
  const cancel = useMutation(api.paymentBatches.cancel);
  const generate = useMutation(api.paymentBatches.generateFile);
  const sent = useMutation(api.paymentBatches.confirmSent);
  const match = useMutation(api.paymentBatches.matchBankDebit);
  const unmatch = useMutation(api.paymentBatches.unmatchBankDebit);
  const confirm = useConfirm();
  const { busy, run, feedback } = useFinanceOperation();
  const format = PAYMENT_FILE_FORMAT_LABELS[batch.format];
  const hasFile = (batch.files as { format: string }[]).some((file) => file.format === batch.format);
  const waiting = batch.status === "awaiting_approval";
  const approved = batch.status === "approved";
  return <FinancePanel title={batch.number}>
    <p><strong>{STATUS[batch.status]}</strong> · {money(batch.totalCents, batch.currency)} · {batch.paymentDate} · {format}</p>
    <p>{batch.itemCount} {batch.itemCount === 1 ? "payment" : "payments"} · {batch.approvals.length} of {batch.approvalsRequired} approvals</p>
    <details>
      <summary>Review payments and approvals</summary>
      <ul>{batch.items.map((item) => <li key={item.key}>{item.payeeName} · {money(item.amountCents, batch.currency)} · {item.banking ? `Account ${item.banking.accountMasked}` : "Bank details needed"}</li>)}</ul>
      <ul>{(batch.approvals as { name: string; userId: string; atISO: string }[]).map((approval) => <li key={approval.userId}>{approval.name} approved on {approval.atISO.slice(0, 10)}</li>)}</ul>
    </details>
    {batch.declinedReason && <p>Returned to draft · {batch.declinedReason}</p>}
    {waiting && !batch.canApprove && batch.cannotApproveReason && <p className="muted">{batch.cannotApproveReason}</p>}
    <div className="finance-workflow__actions">
      {canWrite && batch.status === "draft" && <>
        <button className="btn" disabled={busy || batch.items.length !== batch.itemCount} onClick={onEdit}>Edit draft</button>
        <button className="btn btn--primary" disabled={busy} onClick={() => void run(() => submit({ id: batch._id }), "Batch submitted for independent review.")}>Submit for approval</button>
      </>}
      {waiting && batch.canApprove && <button className="btn btn--primary" disabled={busy} onClick={() => void run(() => approve({ id: batch._id }), "Approval recorded.")}>Approve batch</button>}
      {approved && canDownload && <button className="btn" disabled={busy} onClick={() => void run(async () => {
        const file = await generate({ id: batch._id });
        downloadText(file.fileName, file.content, file.mimeType);
      }, "Bank file downloaded.")}>Download {format}</button>}
      {approved && canWrite && <button className="btn btn--primary" disabled={busy || !hasFile} onClick={() => void run(async () => {
        if (await confirm({ title: "Confirm bank submission", message: "Confirm only after uploading this batch’s file to the bank. This records the payments and uses the file number.", confirmLabel: "Confirm sent" })) await sent({ id: batch._id });
      })}>Confirm sent</button>}
      {canWrite && ["draft", "awaiting_approval", "approved"].includes(batch.status) && <button className="btn" disabled={busy} onClick={() => void run(async () => {
        if (await confirm({ title: "Cancel this batch?", message: "Cancel only if the bank has not received a file for this batch.", confirmLabel: "Cancel batch" })) await cancel({ id: batch._id });
      })}>Cancel batch</button>}
      {canWrite && batch.status === "sent" && candidates.map((candidate) => <button className="btn" key={candidate._id} disabled={busy} onClick={() => void run(() => match({ id: batch._id, financialTransactionId: candidate._id }), "Bank debit matched.")}>Match {candidate.date} · {candidate.description || "bank debit"}</button>)}
      {canWrite && batch.status === "matched" && <button className="btn" disabled={busy} onClick={() => void run(() => unmatch({ id: batch._id }), "Bank debit match removed.")}>Unmatch bank debit</button>}
    </div>
    {canWrite && (waiting || approved) && <details>
      <summary>Return to draft</summary>
      <form className="finance-workflow__stack" onSubmit={(event) => {
        event.preventDefault();
        const reason = String(new FormData(event.currentTarget).get("reason"));
        void run(() => decline({ id: batch._id, reason }), "Batch returned to draft.");
      }}>
        <label>Reason<input name="reason" maxLength={500} required /></label>
        {hasFile && <p>Discard earlier downloads and verify that the bank has received no file for this batch.</p>}
        <div className="finance-workflow__actions"><button className="btn" disabled={busy}>Return batch to draft</button></div>
      </form>
    </details>}
    {feedback}
  </FinancePanel>;
}
