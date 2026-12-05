import { useState } from "react";
import { chequeNumberProblem } from "../../../shared/cheques";
import { offerRemittancePrompt, type RemittanceOffer } from "../financials/remittance/remittanceEvents";
import { useNavigate } from "react-router-dom";
import { Ban, Check, CircleDollarSign, Download, Send } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../convex/_generated/dataModel";
import { RecordTableBulkBar, formatCurrencyTotals, useRecordTableStoreHandle, type BulkAction } from "@/platform/record-engine";
import { usePermissionedMutation } from "../../hooks/usePermissionedMutation";
import { Modal, useConfirm, usePrompt } from "../../components/Modal";
import { Field } from "../../components/ui";
import { Select } from "../../components/Select";
import { DatePicker } from "../../components/DatePicker";
import { Money } from "../../components/Money";
import { useToast } from "../../components/Toast";
import { pluralize } from "../../lib/format";
import { formatMoney } from "../../lib/money";
import { BILL_PAYMENT_METHODS, BILL_PAYMENT_METHOD_LABEL, canPayStatus, type BillPaymentMethod } from "../../../shared/bills";
import { MANUAL_PAYMENT_METHODS, MANUAL_PAYMENT_METHOD_LABELS, PAYMENT_BATCH_FORMATS, PAYMENT_BATCH_FORMAT_LABELS, type ManualPaymentMethod, type PaymentBatchFormat } from "../../../shared/paymentFiles";
import { exportBillsCsv } from "./billExport";
import { errorMessage, type BillRow, type BillsWorkspace } from "./types";

/** What the bills still owe, per currency (a CAD and a USD bill are never added together). */
function owedByCurrency(bills: readonly BillRow[]): Array<{ currency: string; cents: number }> {
  const totals = new Map<string, number>();
  for (const bill of bills) {
    const currency = bill.currency || "CAD";
    totals.set(currency, (totals.get(currency) ?? 0) + bill.balanceCents);
  }
  return [...totals.entries()].map(([currency, cents]) => ({ currency, cents })).sort((a, b) => (a.currency === "CAD" ? -1 : b.currency === "CAD" ? 1 : a.currency.localeCompare(b.currency)));
}

/**
 * The floating selection island for the bills table: the selection's total
 * outstanding, approve, add to a new payment batch, mark paid (one date,
 * method and account for all), cancel and export. Bills an action doesn't
 * apply to are skipped and said so.
 */
export function BillsBulkBar({ societyId, workspace, canWrite, exportName }: { societyId: string; workspace: BillsWorkspace; canWrite: boolean; exportName: string }) {
  const toast = useToast();
  const confirm = useConfirm();
  const prompt = usePrompt();
  const handle = useRecordTableStoreHandle();
  const bulkApprove = usePermissionedMutation(api.bills.bulkApprove, true);
  const markPaid = usePermissionedMutation(api.bills.markPaid, canWrite);
  const cancel = usePermissionedMutation(api.bills.cancel, canWrite);
  const createBatch = usePermissionedMutation(api.paymentBatches.createBatch, canWrite);
  const navigate = useNavigate();
  const [batching, setBatching] = useState<BillRow[] | null>(null);
  const bankAccounts = workspace.accounts.payment.filter((account) => account.accountType === "Bank");
  const [batch, setBatch] = useState<{ date: string; format: PaymentBatchFormat; method: ManualPaymentMethod; fundingAccountId: string }>({ date: workspace.today, format: "manual", method: "e_transfer", fundingAccountId: bankAccounts[0]?._id ?? "" });
  const [paying, setPaying] = useState<BillRow[] | null>(null);
  const [payment, setPayment] = useState<{ date: string; method: BillPaymentMethod; cashAccountId: string; reference: string }>({ date: workspace.today, method: "eft", cashAccountId: workspace.accounts.payment[0]?._id ?? "", reference: "" });
  const [busy, setBusy] = useState(false);
  const byId = new Map(workspace.bills.map((bill) => [bill._id, bill]));
  const rowsFor = (ids: string[]) => ids.map((id) => byId.get(id)).filter((bill): bill is BillRow => Boolean(bill));
  const asIds = (rows: readonly BillRow[]) => rows.map((bill) => bill._id as Id<"bills">);

  const approve = async (ids: string[]) => {
    const rows = rowsFor(ids).filter((bill) => bill.status === "awaiting_approval");
    if (!rows.length) return toast.info("Only bills waiting for approval can be approved");
    const total = rows.reduce((sum, bill) => sum + bill.totalCents, 0);
    const ok = await confirm({
      title: `Approve ${pluralize(rows.length, "bill")}?`,
      message: (
        <div className="bulk-approve-confirm">
          <ul>
            {rows.map((bill) => (
              <li key={bill._id}>
                <span>{bill.vendorName}{bill.billNumber ? <span className="muted"> · {bill.billNumber}</span> : null}</span>
                <Money cents={bill.totalCents} currency={bill.currency} />
              </li>
            ))}
          </ul>
          <div className="bulk-approve-confirm__total"><span>Total</span><Money cents={total} /></div>
          <p className="muted">Bills that get their last approval are posted to Accounts payable.</p>
        </div>
      ),
      confirmLabel: `Approve ${pluralize(rows.length, "bill")}`,
    });
    if (!ok) return;
    try {
      const result = (await bulkApprove({ societyId: societyId as Id<"societies">, ids: asIds(rows) })) as { approved: number; recorded: number; skipped: Array<{ error: string }> };
      const parts = [result.approved ? `${pluralize(result.approved, "bill")} approved` : "", result.recorded ? `${pluralize(result.recorded, "approval")} recorded` : ""].filter(Boolean);
      toast.success(parts.join(", ") || "Nothing approved", result.skipped.length ? `${result.skipped.length} skipped: ${result.skipped[0].error}` : undefined);
    } catch (error) {
      toast.error("Couldn't approve the bills", errorMessage(error));
    }
  };

  const startBatch = (ids: string[]) => {
    const rows = rowsFor(ids).filter((bill) => canPayStatus(bill.status) && bill.balanceCents > 0 && !bill.unpostedImport);
    if (!rows.length) return toast.info("Only approved bills with a balance can go in a payment batch");
    setBatch((current) => ({ ...current, date: workspace.today }));
    setBatching(rows);
  };

  const confirmBatch = async () => {
    if (!batching) return;
    setBusy(true);
    try {
      const manual = batch.format === "manual";
      const id = await createBatch({
        societyId: societyId as Id<"societies">,
        paymentDate: batch.date,
        format: batch.format,
        items: batching.map((bill) => ({ kind: "bill" as const, billId: bill._id as Id<"bills"> })),
        ...(manual ? { paymentMethod: batch.method, ...(batch.fundingAccountId ? { fundingAccountId: batch.fundingAccountId as Id<"financialAccounts"> } : {}) } : {}),
      });
      toast.success(`Payment batch made with ${pluralize(batching.length, "bill")}`, "Check it and submit it for approval.");
      setBatching(null);
      handle.get().clearSelection();
      navigate(`/app/financials/payment-batches?batch=${encodeURIComponent(String(id))}`);
    } catch (error) {
      toast.error("Couldn't make the payment batch", errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const startPaying = (ids: string[]) => {
    const rows = rowsFor(ids).filter((bill) => canPayStatus(bill.status));
    if (!rows.length) return toast.info("Only approved bills with a balance can be marked paid");
    setPayment((current) => ({ ...current, date: workspace.today }));
    setPaying(rows);
  };

  const confirmPaid = async () => {
    if (!paying) return;
    setBusy(true);
    try {
      const result = (await markPaid({ societyId: societyId as Id<"societies">, ids: asIds(paying), date: payment.date, method: payment.method, cashAccountId: payment.cashAccountId as Id<"financialAccounts">, ...(payment.reference.trim() ? { reference: payment.reference.trim() } : {}) })) as { paid: number; paidCents: number; skipped: Array<{ error: string }>; remittance?: RemittanceOffer[] };
      offerRemittancePrompt(result.remittance);
      toast.success(`${pluralize(result.paid, "bill")} marked paid (${formatMoney(result.paidCents)})`, result.skipped.length ? `${result.skipped.length} skipped: ${result.skipped[0].error}` : "To match bank payments instead, record each payment from its bill.");
      setPaying(null);
      handle.get().clearSelection();
    } catch (error) {
      toast.error("Couldn't mark the bills paid", errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const cancelBills = async (ids: string[]) => {
    const rows = rowsFor(ids).filter((bill) => bill.status !== "canceled");
    if (!rows.length) return;
    const withPayments = rows.filter((bill) => bill.payments.length > 0).length;
    const posted = rows.filter((bill) => bill.journalEntryId && !bill.payments.length).length;
    const reason = await prompt({
      title: `Cancel ${pluralize(rows.length, "bill")}?`,
      message: (
        <div>
          {posted > 0 && <p>{pluralize(posted, "approved bill")} get a reversing entry dated today.</p>}
          {withPayments > 0 && <p className="muted">{pluralize(withPayments, "bill")} with payments will be skipped. Remove the payments first.</p>}
        </div>
      ),
      placeholder: "Reason (optional)",
      confirmLabel: `Cancel ${pluralize(rows.length, "bill")}`,
    });
    if (reason === null) return;
    try {
      const result = (await cancel({ societyId: societyId as Id<"societies">, ids: asIds(rows), reason: reason || undefined })) as { canceled: number; reversed: number; skippedPaid: number };
      toast.success(`${pluralize(result.canceled, "bill")} canceled`, [result.reversed ? `${result.reversed} reversed in the books` : "", result.skippedPaid ? `${result.skippedPaid} with payments skipped` : ""].filter(Boolean).join(". ") || undefined);
    } catch (error) {
      toast.error("Couldn't cancel the bills", errorMessage(error));
    }
  };

  const actions: BulkAction[] = [
    { id: "bills-approve", label: "Approve", icon: <Check size={12} aria-hidden="true" />, onRun: (ids) => approve(ids) },
    ...(canWrite
      ? [
          { id: "bills-batch", label: "Add to payment batch…", icon: <Send size={12} aria-hidden="true" />, keepSelection: true, onRun: (ids: string[]) => startBatch(ids) },
          { id: "bills-paid", label: "Mark paid…", icon: <CircleDollarSign size={12} aria-hidden="true" />, keepSelection: true, onRun: (ids: string[]) => startPaying(ids) },
          { id: "bills-cancel", label: "Cancel", icon: <Ban size={12} aria-hidden="true" />, tone: "danger" as const, onRun: (ids: string[]) => cancelBills(ids) },
        ]
      : []),
    {
      id: "bills-export",
      label: "Export",
      icon: <Download size={12} aria-hidden="true" />,
      keepSelection: true,
      onRun: (ids) => {
        const rows = rowsFor(ids);
        toast.success(`Exported ${pluralize(rows.length, "bill")}`, exportBillsCsv(rows, `${exportName} selection ${workspace.today}`));
      },
    },
  ];

  const payingTotal = (paying ?? []).reduce((sum, bill) => sum + bill.balanceCents, 0);
  const batchTotal = (batching ?? []).reduce((sum, bill) => sum + bill.balanceCents, 0);

  return (
    <>
      <RecordTableBulkBar
        actions={actions}
        summary={(records) => <><span className="record-table__aggregate-value--money">{formatCurrencyTotals(owedByCurrency(records.map((record) => byId.get(String(record._id))).filter((bill): bill is BillRow => Boolean(bill))))}</span> owed</>}
      />
      <Modal
        open={batching !== null}
        onClose={() => setBatching(null)}
        size="sm"
        title={`Pay ${pluralize(batching?.length ?? 0, "bill")} in a batch`}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setBatching(null)}>Cancel</button>
            <button type="button" className="btn btn--accent" disabled={busy || (batch.format === "manual" && !batch.fundingAccountId)} onClick={() => void confirmBatch()}>
              Make batch of <Money cents={batchTotal} />
            </button>
          </>
        }
      >
        <p className="muted">A draft payment batch is made with each bill's balance. Check it, then submit it for approval; nothing is paid until it's approved and sent.</p>
        <Field label="Payment date">
          <DatePicker value={batch.date} clearable={false} onChange={(date) => date && setBatch({ ...batch, date })} />
        </Field>
        <Field label="How it's paid">
          <Select<PaymentBatchFormat> value={batch.format} onChange={(format) => setBatch({ ...batch, format })} options={PAYMENT_BATCH_FORMATS.map((value) => ({ value, label: PAYMENT_BATCH_FORMAT_LABELS[value] }))} />
        </Field>
        {batch.format === "manual" && (
          <>
            <Field label="Usually sent by" hint="Each payment can be changed in the batch.">
              <Select<ManualPaymentMethod> value={batch.method} onChange={(method) => setBatch({ ...batch, method })} options={MANUAL_PAYMENT_METHODS.map((value) => ({ value, label: MANUAL_PAYMENT_METHOD_LABELS[value] }))} />
            </Field>
            <Field label="Paid from">
              <Select value={batch.fundingAccountId} onChange={(fundingAccountId) => setBatch({ ...batch, fundingAccountId })} options={bankAccounts.map((account) => ({ value: account._id, label: account.label }))} placeholder="Choose the bank account" />
            </Field>
          </>
        )}
      </Modal>
      <Modal
        open={paying !== null}
        onClose={() => setPaying(null)}
        size="sm"
        title={`Mark ${pluralize(paying?.length ?? 0, "bill")} paid`}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setPaying(null)}>Cancel</button>
            <button type="button" className="btn btn--accent" disabled={busy || !payment.cashAccountId || (payment.method === "cheque" && Boolean(chequeNumberProblem(payment.reference)))} onClick={() => void confirmPaid()}>
              Record <Money cents={payingTotal} />
            </button>
          </>
        }
      >
        <p className="muted">Each bill's whole balance is recorded as paid and posted against Accounts payable.</p>
        <Field label="Date paid">
          <DatePicker value={payment.date} clearable={false} onChange={(date) => date && setPayment({ ...payment, date })} />
        </Field>
        <Field label="Method">
          <Select<BillPaymentMethod> value={payment.method} onChange={(method) => setPayment({ ...payment, method })} options={BILL_PAYMENT_METHODS.map((value) => ({ value, label: BILL_PAYMENT_METHOD_LABEL[value] }))} />
        </Field>
        <Field label="Paid from">
          <Select value={payment.cashAccountId} onChange={(cashAccountId) => setPayment({ ...payment, cashAccountId })} options={workspace.accounts.payment.map((account) => ({ value: account._id, label: account.label }))} placeholder="Choose account" />
        </Field>
        <Field label={payment.method === "cheque" ? "Cheque number" : "Reference (optional)"} hint={payment.method === "cheque" ? "One cheque pays one vendor's bills; it goes into the cheque register." : undefined} error={payment.method === "cheque" && payment.reference.trim() ? chequeNumberProblem(payment.reference) ?? undefined : undefined}>
          <input className="input" inputMode={payment.method === "cheque" ? "numeric" : undefined} value={payment.reference} maxLength={60} onChange={(event) => setPayment({ ...payment, reference: event.target.value })} />
        </Field>
      </Modal>
    </>
  );
}
