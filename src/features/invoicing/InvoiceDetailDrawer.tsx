import { useRecycleRecords } from "@/hooks/useRecycleRecords";
import { InvoicePayLink } from "../financials/automation/InvoicePayLink";
import { InvoicePdfExportDialog } from "./InvoicePdfExportDialog";
import type { InvoiceDocumentData } from "./InvoiceDocument";
import { InvoicePdfPreview } from "./InvoicePdfPreview";
import { InvoiceAdjustmentsPanel } from "./InvoiceAdjustmentsPanel";
import { Fragment, useRef, useState, type ReactNode } from "react";
import { useConvex, useMutation } from "convex/react";
import { Link } from "react-router-dom";
import { AlertTriangle, Ban, Bell, BookCheck, CheckCircle2, CircleDashed, Copy, Download, Eye, FileCheck2, FilePlus2, Landmark, Link2, MessageSquare, Pencil, Printer, Repeat, RotateCcw, Send, Trash2, Undo2, Wallet } from "lucide-react";
import type { Id } from "../../../convex/_generated/dataModel";
import { api } from "@/lib/convexApi";
import { RecordPanel } from "@/platform/record-engine";

import { Money } from "../../components/Money";
import { Modal, useConfirm, usePrompt } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { formatDate, formatDateTime } from "../../lib/format";
import { formatMoney } from "../../lib/money";
import { INVOICE_TERMS_LABEL, PAYMENT_METHOD_LABEL, isOpenStatus, partyKey, type InvoiceTerms, type PaymentMethod } from "../../../shared/invoicing";
import { InvoiceCreditPanel, SendCreditNote, customerCreditHref } from "./InvoiceCreditPanel";
import { InvoicePrintPortal } from "./InvoiceDocument";
import { InvoiceStatusPill, NeedsActionPill } from "./InvoiceStatusPill";
import { RecordPaymentForm } from "./RecordPaymentForm";
import { InvoiceDepositLink } from "./InvoiceDepositLink";
import { BillingDocumentPreview } from "./BillingDocumentPreview";
import { paymentReceiptDocument } from "./billingDocuments";
import type { NeedsActionFlag } from "../../../shared/invoiceLedger";
import type { InvoiceRow, InvoiceWorkspace } from "./types";
import { InvoiceWorkflowPanel } from "./InvoiceWorkflowPanel";
import { InvoiceRemindersCard } from "./InvoiceReminderSchedule";
import { SendInvoiceDrawer } from "./SendInvoiceDrawer";
import { useDeliveryRunner } from "./useDeliveryRunner";
import { invoiceDraftReopenBlocker } from "../../../shared/invoiceDraftCorrection";
import { JournalEntryLink } from "../financials/components/JournalNumber";

const TIMELINE_ICONS: Record<string, typeof CircleDashed> = {
  created: FilePlus2,
  issued: FileCheck2,
  returned_to_draft: Pencil,
  client_response: MessageSquare,
  issued_from_series: Repeat,
  duplicated: Copy,
  sent: Send,
  reminder: Bell,
  payment: Wallet,
  payment_removed: Undo2,
  reverted: RotateCcw,
  voided: Ban,
  restored: RotateCcw,
  posted: BookCheck,
  reversed: Undo2,
  deposit: Link2,
};

type Props = {
  invoice: InvoiceRow;
  workspace: InvoiceWorkspace;
  logoUrl?: string | null;
  canWrite: boolean;
  canExport: boolean;
  onClose: () => void;
  onEdit: (id: string) => void;
  onOpenSeries: (seriesId: string) => void;
  onEditMapping: () => void;
  /** Admins may post an invoice that isn't in the books yet. */
  canPost: boolean;
};

/** What a settlement is, as the payments list names it. */
function settlementLabel(payment: InvoiceRow["payments"][number]) {
  if (payment.kind === "customer_credit") return "Paid by credit";
  if (payment.kind === "refund" && payment.method === "customer_credit") return "Kept as customer credit";
  if (payment.kind && payment.kind !== "payment") return ({ credit: "Credit note", write_off: "Write-off", refund: "Refund" } as const)[payment.kind];
  return PAYMENT_METHOD_LABEL[payment.method as PaymentMethod] ?? payment.method;
}

/** Invoice panel: balance, actions, payments (with bank links), timeline and a preview. */
export function InvoiceDetailDrawer({ invoice, workspace, logoUrl, canWrite, canExport, onClose, onEdit, onOpenSeries, onEditMapping, canPost }: Props) {
  const client = useConvex();
  const issue = useMutation(api.invoices.issue);
  const returnToDraft = useMutation(api.invoices.returnToDraft);
  const voidInvoices = useMutation(api.invoices.voidInvoices);
  const restoreVoided = useMutation(api.invoices.restoreVoided);
  const duplicate = useMutation(api.invoices.duplicate);
  const { moved } = useRecycleRecords();
  const remove = useMutation(api.invoices.remove);
  const revertToUnpaid = useMutation(api.invoices.revertToUnpaid);
  const removePayment = useMutation(api.invoices.removePayment);
  const sendReminders = useMutation(api.invoices.sendReminders);
  const postExisting = useMutation(api.invoices.postExisting);
  const confirm = useConfirm();
  const prompt = usePrompt();
  const toast = useToast();
  const [paying, setPaying] = useState(false);
  const [sending, setSending] = useState(false);
  const reminderDelivery = useDeliveryRunner(invoice.societyId, canWrite);
  const senderReady = Boolean(workspace.delivery?.ready);
  const [showPreview, setShowPreview] = useState(false);
  const [linkingKey, setLinkingKey] = useState<string | null>(null);
  const [receiptKey, setReceiptKey] = useState<string | null>(null);
  const [documentBusy, setDocumentBusy] = useState(false);
  const [exportDocument, setExportDocument] = useState<InvoiceDocumentData | null>(null);
  const documentInFlight = useRef(false);
  const depositLabel = (id: string | undefined) => workspace.ledger.accounts.deposit.find((account) => account._id === id)?.label;
  const defaultDeposit = depositLabel(workspace.settings.depositAccountId) ?? workspace.ledger.defaults.deposit?.label ?? "Undeposited funds";

  const fix = (flag: NeedsActionFlag) => {
    if (flag.fix === "edit_mapping") onEditMapping();
    else if (flag.fix === "link_deposit") setLinkingKey(flag.paymentKey ?? invoice.payments[0]?.key ?? null);
    else document.getElementById("inv-payments")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const ledgerNote = (() => {
    const { ledger } = invoice;
    if (ledger.state === "posted") return ledger.reasons.length ? `In the books. Not posted: ${ledger.reasons.join(" ")}` : "In the books.";
    if (ledger.state === "ready") return ledger.entryId ? `In the books; ${ledger.paymentsToPost === 1 ? "a payment isn't" : `${ledger.paymentsToPost} payments aren't`} posted yet.` : "Not in the books yet.";
    if (ledger.state === "blocked") return `Not in the books: ${ledger.reasons.join(" ")}`;
    return null;
  })();

  const open = isOpenStatus(invoice.status);
  const organization = { ...workspace.organization, logoUrl };
  let receipt: ReturnType<typeof paymentReceiptDocument> | undefined;
  let receiptError = "";
  if (receiptKey) {
    try { receipt = paymentReceiptDocument(invoice, receiptKey, workspace); }
    catch (failure) { receiptError = failure instanceof Error ? failure.message : "This receipt is no longer available."; }
  }
  const run = async (action: () => Promise<unknown>, success: string, description?: string) => {
    try {
      await action();
      toast.success(success, description);
    } catch (err: any) {
      toast.error("Something went wrong", err?.message);
    }
  };

  const finalize = async (download: boolean) => {
    if (documentInFlight.current || !canWrite || (download && !canExport)) return;
    documentInFlight.current = true;
    setDocumentBusy(true);
    let finalized = false;
    try {
      const credit = invoice.availableCreditCents ?? 0;
      // The customer's unused credit: applied on finalizing when the setting is on, otherwise offered on this panel.
      const creditNote = credit > 0 ? workspace.settings.autoApplyCredit ? ` ${invoice.billToName}'s ${formatMoney(Math.min(credit, invoice.balanceCents), { currency: invoice.currency })} of credit will be applied to it.` : ` ${invoice.billToName} has ${formatMoney(credit, { currency: invoice.currency })} of credit; you can apply it here once the invoice is finalized.` : "";
      const ok = await confirm({ title: `Finalize ${invoice.number}?`, message: `This locks the invoice details, removes Draft, and records the invoice in the books when its accounts are configured. You will send it yourself and record sending afterward.${creditNote}`, confirmLabel: download ? "Finalize and download" : "Finalize invoice" });
      if (!ok) return;
      const result = await issue({ societyId: invoice.societyId, ids: [invoice._id] });
      finalized = result.issued > 0;
      const document = await client.query(api.invoices.document, { id: invoice._id });
      if (!document || document.lifecycle === "draft" || document.lifecycle === "void") throw new Error("The finalized invoice could not be loaded. Review its current state.");
      finalized = true;
      if (download) {
        const { downloadInvoicePdf } = await import("./invoicePdf");
        await downloadInvoicePdf(document, organization, workspace.settings.paymentInstructions);
      }
      toast.success(download ? "Invoice finalized and PDF downloaded" : "Invoice finalized", result.creditAppliedCents ? `${formatMoney(result.creditAppliedCents, { currency: invoice.currency })} of ${invoice.billToName}'s credit was applied. Ready for you to send to the client.` : "Ready for you to send to the client.");
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "Please try again.";
      toast.error(finalized ? download ? "Invoice finalized; PDF download failed" : "Invoice finalized; refresh needed" : "Could not finalize invoice", finalized ? `${message} ${download ? "Use Download PDF to retry" : "Refresh the invoice panel to review it"}; the invoice is already finalized.` : message);
    } finally {
      setDocumentBusy(false);
      documentInFlight.current = false;
    }
  };

  const downloadPdf = async (previousVersionId?: string) => {
    if (documentInFlight.current || !canExport) return;
    documentInFlight.current = true;
    setDocumentBusy(true);
    try {
      const document = previousVersionId
        ? await client.query(api.invoices.previousDocument, { id: previousVersionId })
        : await client.query(api.invoices.document, { id: invoice._id });
      if (!document) throw new Error("The invoice could not be loaded.");
      const { downloadInvoicePdf } = await import("./invoicePdf");
      await downloadInvoicePdf(document, organization, workspace.settings.paymentInstructions, previousVersionId ? "-previous-finalization" : "");
      toast.success(previousVersionId ? "Previous version downloaded" : "PDF downloaded");
    } catch (failure) {
      toast.error("Could not download PDF", failure instanceof Error ? failure.message : undefined);
    } finally {
      documentInFlight.current = false;
      setDocumentBusy(false);
    }
  };

  const openPdfOptions = async () => {
    if (documentInFlight.current || !canExport) return;
    documentInFlight.current = true;
    setDocumentBusy(true);
    try {
      const document = await client.query(api.invoices.document, { id: invoice._id });
      if (!document) throw new Error("The saved invoice could not be loaded.");
      setExportDocument(document);
    } catch (failure) { toast.error("Could not open PDF options", failure instanceof Error ? failure.message : undefined); }
    finally { documentInFlight.current = false; setDocumentBusy(false); }
  };

  const doReturnToDraft = async () => {
    if (documentInFlight.current || !canWrite) return;
    documentInFlight.current = true;
    setDocumentBusy(true);
    try {
      const reason = await prompt({
        title: `Return ${invoice.number} to draft?`,
        message: "Use this only if the invoice has never been sent or provided to the client, and has not been reported in a tax return. Its number and previous version stay in the history. Seller and tax details will be refreshed when you finalize again; receiving instructions reset to your current invoice defaults. Enter the reason for the correction.",
        placeholder: "Reason for the correction (required)", confirmLabel: "Return to draft",
      });
      if (reason == null) return;
      if (!reason.trim()) throw new Error("Enter a reason for the correction.");
      const id = await returnToDraft({ id: invoice._id, reason: reason.trim() });
      toast.success(`${invoice.number} returned to draft`, "The prior finalization is retained in its timeline.");
      onEdit(id);
    } catch (failure) {
      toast.error("Could not return invoice to draft", failure instanceof Error ? failure.message : undefined);
    } finally {
      documentInFlight.current = false;
      setDocumentBusy(false);
    }
  };

  const doVoid = async () => {
    const reason = await prompt({
      title: `Void ${invoice.number}?`,
      message: "A void invoice stays on record with its number but no longer counts as owed. You can restore it later. Add a reason if you like.",
      placeholder: "Reason (optional): issued in error, booking cancelled…",
      confirmLabel: "Void invoice",
    });
    if (reason === null || reason === undefined) return;
    const result: any = await voidInvoices({ societyId: invoice.societyId as any, ids: [invoice._id as any], reason: String(reason) || undefined }).catch((err: any) => {
      toast.error("Could not void", err?.message);
      return null;
    });
    if (!result) return;
    if (result.skippedPaid) toast.warn("Remove the payments first", "An invoice with payments can't be voided. Revert it to unpaid, then void it.");
    else toast.success(`${invoice.number} voided`);
  };

  const doRevert = async () => {
    const ok = await confirm({
      title: `Revert ${invoice.number} to unpaid?`,
      message: `This removes ${invoice.payments.length === 1 ? "the payment" : `all ${invoice.payments.length} payments`} (${formatMoney(invoice.paidCents)}) and unlinks any bank deposits. The bank lines themselves are not changed.`,
      confirmLabel: "Revert to unpaid",
      tone: "warn",
    });
    if (ok) await run(() => revertToUnpaid({ id: invoice._id as any }), `${invoice.number} is unpaid again`);
  };

  const doDelete = async () => {
    const ok = await confirm({ title: `Move draft ${invoice.number} to Recycle Bin?`, message: "You can restore the draft with its original number if still available.", confirmLabel: "Move to Recycle Bin", tone: "danger" });
    if (!ok) return;
    try {
      await moved(await remove({ id: invoice._id as any }));
      onClose();
    } catch (error) {
      toast.error("Could not move draft", error instanceof Error ? error.message : "Try again.");
    }
  };

  const moreItems = [
    { id: "preview", label: showPreview ? "Hide preview" : "Preview invoice", icon: <Eye size={14} />, onSelect: () => setShowPreview((v) => !v) },
    { id: "download-pdf", label: invoice.lifecycle === "draft" ? "Download draft PDF" : "Download PDF", icon: <Download size={14} />, disabled: documentBusy || !canExport, onSelect: () => void downloadPdf() },
    { id: "pdf-options", label: "PDF export options", icon: <Download size={14} />, disabled: documentBusy || !canExport, onSelect: () => void openPdfOptions() },
    { id: "print", label: "Print / Save as PDF", icon: <Printer size={14} />, disabled: documentBusy || !canExport, onSelect: () => window.print() },
    ...(invoice.lifecycle === "draft" ? [{ id: "finalize", label: "Finalize without downloading", icon: <FileCheck2 size={14} />, disabled: documentBusy || !canWrite, onSelect: () => void finalize(false) }] : []),
    ...(!invoiceDraftReopenBlocker(invoice) ? [{ id: "return-to-draft", label: "Return to draft", icon: <Pencil size={14} />, disabled: documentBusy || !canWrite, onSelect: () => void doReturnToDraft() }] : []),
    { id: "duplicate", label: "Duplicate", icon: <Copy size={14} />, disabled: documentBusy || !canWrite, onSelect: () => void duplicate({ id: invoice._id as any }).then((id: string) => { toast.success(`Duplicated ${invoice.number}`); onEdit(id); }).catch((err: any) => toast.error("Could not duplicate", err?.message)) },
    ...(invoice.seriesId ? [{ id: "series", label: `Open series${invoice.seriesName ? ` · ${invoice.seriesName}` : ""}`, icon: <Repeat size={14} />, onSelect: () => onOpenSeries(invoice.seriesId!) }] : []),
    ...(invoice.payments.length ? [{ id: "revert", label: "Revert to unpaid", icon: <RotateCcw size={14} />, disabled: documentBusy || !canWrite, onSelect: () => void doRevert() }] : []),
    ...(invoice.lifecycle === "void"
      ? [{ id: "restore", label: "Restore from void", icon: <RotateCcw size={14} />, disabled: documentBusy || !canWrite, onSelect: () => void run(() => restoreVoided({ id: invoice._id as any }), `${invoice.number} restored`) }]
      : [{ id: "void", label: "Void invoice", icon: <Ban size={14} />, destructive: true, disabled: documentBusy || !canWrite, onSelect: () => void doVoid() }]),
    ...(invoice.lifecycle === "draft" && !invoice.issuerSnapshot && !invoice.issuerTaxRegistrationsSnapshot && !invoice.reopenedAtISO && !invoice.payments.length ? [{ id: "delete", label: "Move to Recycle Bin", icon: <Trash2 size={14} />, destructive: true, disabled: documentBusy || !canWrite, onSelect: () => void doDelete() }] : []),
  ];

  // The footer's actions follow the invoice's status: a draft is finalized,
  // an issued one sent, an open one paid. Edit and the next most useful
  // action sit beside it; everything else is in the "…" menu.
  const editable = invoice.lifecycle === "draft" && !invoice.issuerSnapshot && !invoice.issuerTaxRegistrationsSnapshot;
  const canRecordPayment = (open || invoice.lifecycle === "draft") && invoice.balanceCents > 0;
  const canRemind = open && invoice.lifecycle === "sent";
  const sendButton = (accent: boolean) => (
    <button type="button" className={`btn${accent ? " btn--accent" : ""}`} disabled={documentBusy || !canWrite} onClick={() => setSending(true)}>
      <Send size={14} aria-hidden="true" /> {invoice.lifecycle === "draft" ? "Finalize and send…" : "Send by email…"}
    </button>
  );
  const finalizeButton = (accent: boolean) => (
    <button type="button" className={`btn${accent ? " btn--accent" : ""}`} disabled={documentBusy || !canWrite || !canExport} onClick={() => void finalize(true)}>
      <Download size={14} aria-hidden="true" /> {documentBusy ? "Preparing…" : "Finalize & download"}
    </button>
  );
  const paymentButton = (accent: boolean) => (
    <button type="button" className={`btn${accent ? " btn--accent" : ""}`} aria-label="Record payment" disabled={documentBusy || !canWrite} aria-expanded={paying} onClick={() => setPaying((v) => !v)}>
      <Wallet size={14} aria-hidden="true" /> Record payment
    </button>
  );
  const remind = () =>
    void sendReminders({ societyId: invoice.societyId as Id<"societies">, ids: [invoice._id as Id<"invoices">] }).then(async (r: { emailed?: number; created?: number }) => {
      if (r.emailed) {
        await reminderDelivery.runDue().catch(() => null);
        toast.success("Reminder sent", "It's recorded when the email provider accepts it.");
      } else toast.success(r.created ? "Reminder drafted in the Outbox" : "No reminder drafted", r.created ? "Review and send it from the Outbox." : undefined);
    }).catch((err: unknown) => toast.error("Could not send a reminder", err instanceof Error ? err.message : undefined));
  const reminderButton = (
    <button
      type="button"
      className="btn"
      disabled={!canWrite || !invoice.billToEmail}
      title={invoice.billToEmail ? undefined : "Add an email address to send reminders"}
      onClick={remind}
    >
      <Bell size={14} aria-hidden="true" /> {senderReady ? "Send reminder now" : "Draft reminder email"}
    </button>
  );
  const draftSendable = invoice.lifecycle === "draft" || invoice.lifecycle === "issued";
  const primaryAction = invoice.lifecycle === "draft"
    ? (senderReady ? sendButton(true) : finalizeButton(true))
    : invoice.lifecycle === "issued" && senderReady
      ? sendButton(true)
      : canRecordPayment
        ? paymentButton(true)
        : null;
  const primaryIs = invoice.lifecycle === "draft" ? (senderReady ? "send" : "finalize") : invoice.lifecycle === "issued" && senderReady ? "send" : canRecordPayment ? "payment" : null;
  // Up to two secondary actions, in order of use; the rest go to the menu.
  const secondaryCandidates: { id: string; node: ReactNode }[] = [
    ...(editable ? [{ id: "edit", node: (
      <button type="button" className="btn" aria-label="Edit" disabled={documentBusy || !canWrite} onClick={() => onEdit(invoice._id)}>
        <Pencil size={14} aria-hidden="true" /> Edit
      </button>
    ) }] : []),
    ...(invoice.lifecycle === "draft" && primaryIs !== "finalize" ? [{ id: "finalize", node: finalizeButton(false) }] : []),
    ...(senderReady && draftSendable && primaryIs !== "send" ? [{ id: "send", node: sendButton(false) }] : []),
    ...(canRecordPayment && primaryIs !== "payment" ? [{ id: "payment", node: paymentButton(false) }] : []),
    ...(canRemind ? [{ id: "remind", node: reminderButton }] : []),
  ];
  const secondary = secondaryCandidates.slice(0, 2);
  const overflow = secondaryCandidates.slice(2).map((candidate) => candidate.id);
  const overflowItems = [
    ...(overflow.includes("send") ? [{ id: "send-overflow", label: invoice.lifecycle === "draft" ? "Finalize and send…" : "Send by email…", icon: <Send size={14} />, disabled: documentBusy || !canWrite, onSelect: () => setSending(true) }] : []),
    ...(overflow.includes("payment") ? [{ id: "payment-overflow", label: "Record payment", icon: <Wallet size={14} />, disabled: documentBusy || !canWrite, onSelect: () => setPaying(true) }] : []),
    ...(overflow.includes("remind") ? [{ id: "remind-overflow", label: senderReady ? "Send reminder now" : "Draft reminder email", icon: <Bell size={14} />, disabled: !canWrite || !invoice.billToEmail, onSelect: remind }] : []),
  ];

  return (
    <RecordPanel
      recordId={invoice._id}
      kind="Invoice"
      noun="invoice"
      title={invoice.number}
      titleText={`Invoice ${invoice.number}`}
      status={<><InvoiceStatusPill status={invoice.status} daysOverdue={invoice.daysOverdue} partial={invoice.paidCents > 0} /><NeedsActionPill flags={invoice.needsAction} /></>}
      onClose={onClose}
      // A payment being entered keeps the panel on this invoice.
      beforeStep={() => {
        if (!paying) return false;
        toast.warn("Finish or cancel the payment first", { description: "Moving to another invoice would drop what you've entered.", dedupeKey: "invoice-panel-unsaved" });
        return true;
      }}
      menu={[...overflowItems, ...moreItems]}
      primaryAction={primaryAction}
      secondaryActions={secondary.map((candidate) => <Fragment key={candidate.id}>{candidate.node}</Fragment>)}
      className="invoice-drawer"
    >
      <section className="invoice-drawer__summary">
        <div>
          <div className="invoice-drawer__party">{invoice.billToName}</div>
          <div className="muted invoice-drawer__meta">
            {invoice.lifecycle === "draft" ? "Invoice date" : "Issued"} {formatDate(invoice.issueDate)} · {invoice.status === "draft" ? "Due" : invoice.status === "overdue" ? "Was due" : "Due"} {formatDate(invoice.dueDate)} · {INVOICE_TERMS_LABEL[invoice.terms as InvoiceTerms] ?? invoice.terms}
            {invoice.reference ? ` · Ref ${invoice.reference}` : ""}
          </div>
        </div>
        <dl className="invoice-drawer__figures">
          <div><dt>Total</dt><dd><Money cents={invoice.totalCents} currency={invoice.currency} struck={invoice.status === "void"} /></dd></div>
          <div><dt>Paid</dt><dd><Money cents={invoice.paidCents} currency={invoice.currency} /></dd></div>
          <div className={invoice.status === "overdue" ? "is-overdue" : undefined}>
            <dt>Balance due</dt>
            <dd className="invoice-drawer__balance"><Money cents={invoice.status === "void" ? 0 : invoice.balanceCents} currency={invoice.currency} /></dd>
          </div>
        </dl>
      </section>

      <InvoiceWorkflowPanel invoice={invoice} today={workspace.today} canWrite={canWrite && !documentBusy} />
      {invoice.lifecycle !== "void" && <InvoiceRemindersCard key={`reminders-${invoice._id}`} invoiceId={invoice._id} />}
      {sending && (
        <SendInvoiceDrawer
          open
          invoiceId={invoice._id}
          invoiceNumber={invoice.number}
          societyId={invoice.societyId}
          canWrite={canWrite}
          onPreviewPdf={canExport ? () => void downloadPdf() : undefined}
          onClose={() => setSending(false)}
          creditNote={<SendCreditNote invoice={invoice} workspace={workspace} canWrite={canWrite} />}
        />
      )}

      {invoice.voidReason && invoice.lifecycle === "void" && <p className="muted invoice-drawer__note">Voided: {invoice.voidReason}</p>}

      {invoice.needsAction.length > 0 && (
        <section className="invoice-drawer__section invoice-needs-action" aria-labelledby="inv-needs-action">
          <h3 id="inv-needs-action" className="invoice-drawer__heading"><AlertTriangle size={14} aria-hidden="true" /> Needs action</h3>
          <ul className="invoice-needs-action__list">
            {invoice.needsAction.map((flag, index) => (
              <li key={`${flag.code}-${index}`} className="invoice-needs-action__item">
                <span className="invoice-needs-action__text">
                  <strong>{flag.title}</strong>
                  <span className="muted">{flag.detail}</span>
                </span>
                {flag.fix === "record_manually" ? (
                  <Link className="btn btn--sm" to="/app/financials/journal-entries">{flag.fixLabel}</Link>
                ) : (
                  <button type="button" className="btn btn--sm" disabled={!canWrite && flag.fix !== "review_payments"} onClick={() => fix(flag)}>{flag.fixLabel}</button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {(invoice.lifecycle === "issued" || invoice.lifecycle === "sent" || invoice.sentAtISO) && !invoice.issuerTaxRegistrationsSnapshot && <p className="muted" style={{ fontSize: 13 }}>Tax registration numbers were not saved when this invoice was issued. Its preview does not substitute today's organization numbers; consult the original issued document for those details.</p>}
      {ledgerNote && (
        <p className="muted invoice-drawer__note invoice-drawer__ledger">
          <BookCheck size={14} aria-hidden="true" /> {ledgerNote}
          {invoice.ledger.entryId && <> <JournalEntryLink entryId={String(invoice.ledger.entryId)} fallback="View entry" /></>}
          {invoice.ledger.state === "ready" && canPost && (
            <> <button type="button" className="btn btn--ghost btn--sm" onClick={() => void run(() => postExisting({ societyId: invoice.societyId as Id<"societies">, ids: [invoice._id as Id<"invoices">] }), "Posted to the books")}>Post now</button></>
          )}
        </p>
      )}

      {invoice.repairJobId && <p className="invoice-drawer__note"><Link to={`/app/invoices?tab=repairs&repair=${encodeURIComponent(invoice.repairJobId)}`}>View linked repair {workspace.repairJobs?.find((job) => job._id === invoice.repairJobId)?.number}</Link></p>}
      {paying && (
        <RecordPaymentForm
          invoice={invoice}
          transactions={workspace.transactions}
          today={workspace.today}
          depositAccounts={workspace.ledger.accounts.deposit}
          defaultDepositLabel={defaultDeposit}
          onDone={() => setPaying(false)}
          onCancel={() => setPaying(false)}
        />
      )}

      {invoice.lifecycle !== "draft" && <InvoicePayLink key={invoice._id} invoiceId={invoice._id} canWrite={canWrite} />}
      <InvoiceCreditPanel key={`credit-${invoice._id}-${invoice.balanceCents}-${invoice.availableCreditCents ?? 0}`} invoice={invoice} workspace={workspace} canWrite={canWrite} />
      <InvoiceAdjustmentsPanel invoice={invoice} workspace={workspace} canWrite={canWrite}/>
      <section className="invoice-drawer__section" aria-labelledby="inv-payments">
        <h3 id="inv-payments" className="invoice-drawer__heading">Payments</h3>
        {invoice.payments.length === 0 ? (
          <p className="muted">No payments recorded yet.</p>
        ) : (
          <ul className="invoice-payments">
            {invoice.payments.map((payment) => (
              <li key={payment.key} className="invoice-payments__row">
                <span className="invoice-payments__icon" aria-hidden="true"><CheckCircle2 size={14} /></span>
                <span className="invoice-payments__main">
                  <span>{formatDate(payment.date)} · {settlementLabel(payment)}{payment.reversedDate?` · reversed ${formatDate(payment.reversedDate)}`:""}{payment.reference ? ` · ${payment.reference}` : ""}</span>
                  {payment.method === "customer_credit" ? (
                    <Link className="muted invoice-payments__deposit" to={customerCreditHref(partyKey(invoice))}>{payment.kind === "refund" ? "Held as the customer's credit" : "From the customer's credit"}{payment.note ? ` · ${payment.note}` : ""}</Link>
                  ) : payment.transaction ? (
                    <Link className="invoice-bank-chip" to={`/app/financials?tab=transactions&transaction=${encodeURIComponent(payment.transaction._id)}`} title="Linked bank deposit">
                      <Landmark size={12} aria-hidden="true" />
                      <span className="invoice-bank-chip__text">{payment.transaction.description ?? "Bank deposit"} · {formatDate(payment.transaction.date)} · {workspace.transactions.find((txn) => txn._id === payment.transaction?._id)?.accountLabel ?? depositLabel(payment.depositAccountId) ?? defaultDeposit}</span>
                    </Link>
                  ) : (
                    <span className="muted invoice-payments__deposit">{payment.kind==="credit"||payment.kind==="write_off"?"Noncash adjustment · ":"Destination: "}{payment.kind==="credit"||payment.kind==="write_off"?payment.note:depositLabel(payment.depositAccountId) ?? (payment.journalEntryId ? defaultDeposit : "Not recorded")}</span>
                  )}
                </span>
                <Money cents={payment.amountCents} currency={invoice.currency} tone="in" />
                {["issued", "sent"].includes(invoice.lifecycle) && !payment.reversedDate && (payment.kind??"payment")==="payment" && payment.amountCents>0 && <button type="button" className="btn btn--ghost btn--sm" aria-label={`Preview receipt for payment ${payment.key}`} onClick={() => setReceiptKey(payment.key)}><Eye size={14} aria-hidden="true" />Receipt</button>}
                {canWrite && !payment.reversedDate && (payment.kind??"payment")==="payment" && linkingKey !== payment.key && (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm btn--icon"
                    aria-label={`${payment.financialTransactionId ? "Change the deposit for" : "Link a deposit to"} the ${formatMoney(payment.amountCents)} payment from ${formatDate(payment.date)}`}
                    title={payment.financialTransactionId ? "Change deposit" : "Link deposit"}
                    onClick={() => setLinkingKey(payment.key)}
                  >
                    <Link2 size={14} />
                  </button>
                )}
                {canWrite && !payment.reversedDate && (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm btn--icon"
                    aria-label={`Remove the ${formatMoney(payment.amountCents)} payment from ${formatDate(payment.date)}`}
                    onClick={async () => {
                      const ok = await confirm({ title: "Reverse this settlement?", message: `${formatMoney(payment.amountCents)} received ${formatDate(payment.date)}${payment.transaction ? " (its bank deposit is unlinked, not deleted)" : ""}.`, confirmLabel: "Record reversal", tone: "warn" });
                      if (ok) await run(() => removePayment({ id: invoice._id as any, paymentKey: payment.key }), "Settlement reversed");
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
                {/* The deposit picker takes the row's full width instead of squeezing into the description column. */}
                {linkingKey === payment.key && (
                  <div className="invoice-payments__link">
                    <InvoiceDepositLink invoice={invoice} payment={payment} transactions={workspace.transactions} onDone={() => setLinkingKey(null)} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="invoice-drawer__section" aria-labelledby="inv-timeline">
        <h3 id="inv-timeline" className="invoice-drawer__heading">Timeline</h3>
        <ol className="invoice-timeline">
          {[...invoice.timeline].sort((a, b) => b.atISO.localeCompare(a.atISO)).map((event, index) => {
            const Icon = TIMELINE_ICONS[event.kind] ?? CircleDashed;
            return (
              <li key={`${event.atISO}-${index}`} className={`invoice-timeline__item invoice-timeline__item--${event.kind.replace(/_/g, "-")}`}>
                <span className="invoice-timeline__dot" aria-hidden="true"><Icon size={12} /></span>
                <span className="invoice-timeline__body">
                  <span>{event.label}{event.amountCents != null ? <> · <Money cents={event.amountCents} currency={invoice.currency} /></> : null}</span>
                  {event.previousVersionId && <button type="button" className="btn btn--ghost btn--sm" disabled={documentBusy || !canExport} onClick={() => void downloadPdf(event.previousVersionId)}>Download previous version</button>}
                  {(event.clientResponse?.note || event.externalDelivery?.note) && <span className="invoice-workflow__note">{event.clientResponse?.note || event.externalDelivery?.note}</span>}
                  {(event.clientResponse?.reference || event.externalDelivery?.reference) && <span className="muted">Reference: {event.clientResponse?.reference || event.externalDelivery?.reference}</span>}
                  {event.externalDelivery?.recipient && <span className="muted">Sent to: {event.externalDelivery.recipient}</span>}
                  <span className="muted">{formatDateTime(event.atISO)}{event.actorName ? ` · ${event.actorName}` : ""}</span>
                </span>
              </li>
            );
          })}
        </ol>
      </section>

      {showPreview && (
        <section className="invoice-drawer__section" aria-label="Invoice preview">
          <div className="invoice-paper invoice-paper--pdf">
            <InvoicePdfPreview invoice={invoice} organization={organization} paymentInstructions={workspace.settings.paymentInstructions} />
          </div>
        </section>
      )}
      {exportDocument && <InvoicePdfExportDialog invoice={exportDocument} organization={organization} paymentInstructions={workspace.settings.paymentInstructions} onClose={() => setExportDocument(null)} />}
      <InvoicePrintPortal invoice={invoice} organization={organization} paymentInstructions={workspace.settings.paymentInstructions} />
      {receiptKey && receipt && <BillingDocumentPreview title={`Receipt ${invoice.number} · ${invoice.payments.find((payment) => payment.key === receiptKey)?.date}`} document={receipt} organization={organization} downloadLabel="Download receipt PDF" canExport={canExport} onClose={() => setReceiptKey(null)} />}
      {receiptKey && receiptError && <Modal open title="Receipt unavailable" onClose={() => setReceiptKey(null)} footer={<button className="btn" onClick={() => setReceiptKey(null)}>Close</button>}><p className="field__error" role="alert">{receiptError}</p></Modal>}
    </RecordPanel>
  );
}
