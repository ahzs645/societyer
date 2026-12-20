import { useRecycleRecords } from "@/hooks/useRecycleRecords";
import { useInterfaceMode } from "@/hooks/useInterfaceMode";
import { InfoPopover } from "@/components/InfoPopover";
import { Tabs } from "@/components/primitives";
import { InvoicePdfExportDialog } from "./InvoicePdfExportDialog";
import type { InvoiceDocumentData } from "./InvoiceDocument";
import { defaultInvoicePayments, type InvoiceReceivingMethod } from "../../../shared/invoicePaymentMethods";
import { InvoicePaymentMethodsSelector } from "./InvoicePaymentMethodsSelector";
import { InvoiceSettingsDrawer } from "./InvoiceSettingsDrawer";
import { InvoicePdfPreview } from "./InvoicePdfPreview";
import { DocumentExtrasFields } from "./DocumentExtrasFields";
import { FinalTotalPanel } from "./FinalPricePanel";
import { InvoiceMoneyFields } from "./InvoiceMoneyFields";
import { cleanInvoiceMoney, type InvoiceMoneyOptions } from "../../../shared/invoiceMoney";
import { taxTransactionContextChanged, taxTransactionContextKey, reassessTaxLines } from "../../../shared/tax";
import { assignedPriceList, quantityCatalogRate, type BillingPricingWorkspace } from "../../../shared/billingPricing";
import { partyKey as billingPartyKey } from "../../../shared/invoicing";
import type { DocumentExtras } from "../../../shared/documentExtras";
import { INVOICE_CURRENCIES, catalogRate, cleanInvoiceTemplate, resolveDocumentDesign, type InvoiceTemplate } from "../../../shared/invoiceCommerce";
import { useEffect, useMemo, useRef, useState } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import { ArrowLeft, Download, Copy, Eye, FileCheck2, MoreHorizontal, Pencil, Printer, Repeat, Save, Send, Trash2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import { Banner, Drawer, Field } from "../../components/ui";
import { Toggle } from "../../components/Controls";
import { Select } from "../../components/Select";
import { DatePicker } from "../../components/DatePicker";
import { Menu } from "../../components/Menu";
import { Money } from "../../components/Money";
import { useToast } from "../../components/Toast";
import { useConfirm } from "../../components/Modal";
import { formatDate } from "../../lib/format";
import { parseMoneyInput } from "../../lib/money";
import {
  INVOICE_TERMS,
  INVOICE_TERMS_LABEL,
  SERIES_FREQUENCIES,
  SERIES_FREQUENCY_LABEL,
  computeInvoiceTotals,
  dueDateForTerms,
  validateInvoiceLines,
  type InvoiceLine,
} from "../../../shared/invoicing";
import { BillToPicker, type BillToValue } from "./BillToPicker";
import { InvoicePrintPortal } from "./InvoiceDocument";
import { InvoiceStatusPill } from "./InvoiceStatusPill";
import { LineItemsEditor, blankLine, toLineDraft, type LineDraft } from "./LineItemsEditor";
import { useFinanceTags } from "../financials/transactions/useFinanceTags";
import { findLikelyDuplicate } from "../../../shared/expensePolicy";
import { appRouteHref } from "../../lib/appRouteHref";
import type { InvoiceRow, InvoiceWorkspace } from "./types";
import { BillingScheduleForm } from "./BillingReportScheduleForm";
import { ReminderSchedulePreview } from "./InvoiceReminderSchedule";
import { SendInvoiceDrawer } from "./SendInvoiceDrawer";
import { cleanCcEmails, reminderOffsetsOf } from "../../../shared/invoiceReminders";

type RepeatDraft = { enabled: boolean; frequency: string; endKind: string; endAfterCount: string; endDate: string };
type Draft = BillToValue & {
  currency: string;
  money?: InvoiceMoneyOptions; documentExtras?: DocumentExtras;
  priceListId: string;
  documentTemplate: InvoiceTemplate;
  paymentMethods: InvoiceReceivingMethod[];
  paymentInstructions: string;
  issueDate: string;
  terms: string;
  dueDate: string;
  reference: string;
  shipToName: string;
  shipToAddress: string;
  lines: LineDraft[];
  discountKind: "percent" | "amount";
  discountInput: string;
  memo: string;
  repeat: RepeatDraft;
  /** CC addresses as typed (comma separated). */
  ccText: string;
  autoReminders: boolean;
};

function initialDraft(workspace: InvoiceWorkspace, invoice?: InvoiceRow | null, prefill?: BillToValue | null): Draft {
  const repeat: RepeatDraft = { enabled: false, frequency: "monthly", endKind: "never", endAfterCount: "12", endDate: "" };
  if (invoice) {
    return {
      currency: invoice.currency, money: invoice.money, documentExtras: invoice.documentExtras, priceListId: invoice.priceListId ?? "", documentTemplate: cleanInvoiceTemplate(invoice.documentTemplate),
      paymentMethods: invoice.paymentMethods ?? defaultInvoicePayments(workspace.settings).paymentMethods,
      paymentInstructions: invoice.paymentInstructions ?? workspace.settings.paymentInstructions ?? "",
      partyKind: invoice.partyKind,
      memberId: invoice.memberId,
      counterpartyId: invoice.counterpartyId,
      billToName: invoice.billToName,
      billToEmail: invoice.billToEmail,
      billToAddress: invoice.billToAddress,
      issueDate: invoice.issueDate,
      terms: invoice.terms,
      dueDate: invoice.dueDate,
      reference: invoice.reference ?? "",
      shipToName: invoice.shipToName ?? "",
      shipToAddress: invoice.shipToAddress ?? "",
      lines: invoice.lines.map(toLineDraft),
      discountKind: invoice.discount?.kind ?? "percent",
      discountInput: invoice.discount ? (invoice.discount.kind === "amount" ? (invoice.discount.value / 100).toFixed(2) : String(invoice.discount.value)) : "",
      memo: invoice.memo ?? "",
      repeat,
      ccText: (invoice.ccEmails ?? []).join(", "),
      autoReminders: Boolean(invoice.autoReminders),
    };
  }
  const terms = workspace.settings.defaultTerms || "net_30";
  return {
    currency: workspace.ledger.workspaceCurrency, priceListId: "", documentTemplate: cleanInvoiceTemplate(workspace.templates?.find((t) => t._id === workspace.settings.defaultTemplateId && t.active)?.config),
    ...defaultInvoicePayments(workspace.settings),
    partyKind: "custom",
    billToName: "",
    ...(prefill ?? {}),
    issueDate: workspace.today,
    terms,
    dueDate: dueDateForTerms(workspace.today, terms),
    reference: "",
    shipToName: "",
    shipToAddress: "",
    lines: [blankLine()],
    discountKind: "percent",
    discountInput: "",
    memo: workspace.settings.defaultMemo ?? "",
    repeat,
    ccText: "",
    autoReminders: workspace.settings.autoRemindersDefault === true,
  };
}

function cleanLines(lines: LineDraft[]): InvoiceLine[] {
  return lines.map(({ qtyInput: _q, priceInput: _p, ...line }) => {
    const out: InvoiceLine = { ...line };
    if (!out.description) delete out.description;
    if (!out.sku) delete out.sku;
    if (!out.taxRatePercent) {
      delete out.taxRatePercent;
      delete out.taxLabel;
      delete out.additionalTaxes;
    }
    if (!out.catalogItemId) delete out.catalogItemId;
    if (!out.tagIds?.length) delete out.tagIds;
    return out;
  });
}

function discountFrom(draft: Draft): { kind: "percent" | "amount"; value: number } | undefined {
  if (!draft.discountInput.trim()) return undefined;
  if (draft.discountKind === "percent") {
    const value = Number(draft.discountInput.replace("%", ""));
    return Number.isFinite(value) && value > 0 ? { kind: "percent", value } : undefined;
  }
  const cents = parseMoneyInput(draft.discountInput);
  return cents && cents > 0 ? { kind: "amount", value: cents } : undefined;
}

type Props = {
  workspace: InvoiceWorkspace;
  invoice?: InvoiceRow | null;
  /** Bill-to for a new invoice started from a customer. */
  prefill?: BillToValue | null;
  societyId: string;
  logoUrl?: string | null;
  showMembers: boolean;
  canWrite: boolean;
  canExport: boolean;
  onClose: () => void;
  /** Called after the first save so the URL can point at the saved invoice. */
  onSaved: (id: string) => void;
  onFinalized: (id: string) => void;
  onOpenBuilder: (id: string) => void;
};

/** Full-page invoice builder with a live, printable preview. */
export function InvoiceBuilder({ workspace, invoice, prefill, societyId, logoUrl, showMembers, canWrite, canExport, onClose, onSaved, onFinalized, onOpenBuilder }: Props) {
  const client = useConvex();
  const upsert = useMutation(api.invoices.upsert);
  const issue = useMutation(api.invoices.issue);
  const duplicate = useMutation(api.invoices.duplicate);
  const { moved } = useRecycleRecords();
  const remove = useMutation(api.invoices.remove);
  const upsertSeries = useMutation(api.invoices.upsertSeries);
  const upsertCounterparty = useMutation(api.accounting.upsertCounterparty);
  const toast = useToast();
  const confirm = useConfirm();
  const [draft, setDraft] = useState<Draft>(() => initialDraft(workspace, invoice, prefill));
  const pricing = useQuery(api.invoicePreferences.workspace, {societyId}) as (BillingPricingWorkspace & Record<string,unknown>) | undefined;
  const [priceListManual,setPriceListManual] = useState(Boolean(invoice?.priceListId));
  const [pricingChanged,setPricingChanged] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [exportDocument, setExportDocument] = useState<InvoiceDocumentData | null>(null);
  const finalizationInFlight = useRef(false);
  const savedId = useRef<string | null>(invoice?._id ?? null);
  const [error, setError] = useState<string | null>(null);
  const [deliveryOpen, setDeliveryOpen] = useState(false);
  const [paymentMethodsOpen, setPaymentMethodsOpen] = useState(false);
  const [mobileView, setMobileView] = useState<"edit" | "preview">("edit");
  // Soft duplicate check for a new invoice: same customer and total within 14 days.
  const [duplicateOk, setDuplicateOk] = useState(false);
  const [duplicateRetry, setDuplicateRetry] = useState<null | (() => void)>(null);
  // Save feedback renders in the Edit pane, which the phone Preview tab hides: switch back and bring it into view.
  const feedbackRef = useRef<HTMLDivElement>(null);
  const [feedbackRequest, setFeedbackRequest] = useState(0);
  const revealFeedback = () => { setMobileView("edit"); setFeedbackRequest((count) => count + 1); };
  useEffect(() => { if (feedbackRequest) feedbackRef.current?.scrollIntoView({ block: "nearest" }); }, [feedbackRequest]);
  const reportProblem = (message: string) => { setError(message); revealFeedback(); };

  const documentLocked = Boolean(invoice && (invoice.lifecycle !== "draft" || invoice.issuerSnapshot || invoice.issuerTaxRegistrationsSnapshot));
  const readOnly = !canWrite || documentLocked || finalizing;
  const working = busy || finalizing;
  useEffect(() => {
    if (invoice && documentLocked) {
      setDraft(initialDraft(workspace, invoice));
      setDirty(false);
    }
  }, [invoice?._id, invoice?.lifecycle, invoice?.issuedAtISO, documentLocked]);
  const update = (patch: Partial<Draft>) => {
    const repricing = ["issueDate","priceListId","currency","partyKind","memberId","counterpartyId","billToName"].some(key=>Object.prototype.hasOwnProperty.call(patch,key));
    if(repricing)setPricingChanged(true);
    setDraft((current) => {
      const next = {...current,...patch};
      if (taxTransactionContextChanged(current, next)) next.lines = reassessTaxLines(next.lines, next.issueDate);
      if(repricing&&pricing){
        if(!priceListManual&&!Object.prototype.hasOwnProperty.call(patch,"priceListId"))next.priceListId=assignedPriceList(workspace.priceLists??[],pricing,billingPartyKey(next),next.currency,next.issueDate)?._id??"";
        const list=workspace.priceLists?.find(value=>value._id===next.priceListId);
        next.lines=next.lines.map(line=>{if(line.rateOverridden||!line.catalogItemId)return line;const item=workspace.catalog.find(value=>value._id===line.catalogItemId);const rate=item?quantityCatalogRate(item,line.quantity,next.currency,next.issueDate,list,pricing,workspace.ledger.workspaceCurrency):null;return rate===null?line:{...line,unitPriceCents:rate,priceInput:(rate/100).toFixed(2)};});
      }
      if(next.currency===workspace.ledger.workspaceCurrency&&next.money?.fx)next.money={...next.money,fx:undefined};
      return next;
    });
    setDirty(true);
    setError(null);
  };

  useEffect(()=>{if(!invoice&&pricing&&!priceListManual&&!draft.priceListId&&draft.billToName.trim()){const assigned=assignedPriceList(workspace.priceLists??[],pricing,billingPartyKey(draft),draft.currency,draft.issueDate);if(assigned)update({priceListId:assigned._id});}},[pricing,priceListManual]);
  const lines = useMemo(() => cleanLines(draft.lines), [draft.lines]);
  const financeTags = useFinanceTags(societyId);
  const discount = discountFrom(draft);
  const totals = computeInvoiceTotals(lines, discount, draft.money);
  const dueDate = draft.terms === "custom" ? draft.dueDate || draft.issueDate : dueDateForTerms(draft.issueDate, draft.terms);
  const number = invoice?.number ?? workspace.settings.nextNumberPreview;
  const priceList = workspace.priceLists?.find((list) => list._id === draft.priceListId);
  const activeCatalog = workspace.catalog.filter((item) => item.active).flatMap((item) => {
    const rate = quantityCatalogRate(item,1,draft.currency,draft.issueDate,priceList,pricing??{profiles:[],assignments:[]},workspace.ledger.workspaceCurrency);
    // A price-list rate gives an open-priced item a set price.
    return rate === null ? [] : [{ ...item, unitPriceCents: rate, openPrice: item.openPrice && !rate }];
  });
  const hasTax = totals.taxes.length > 0;

  const draftPreviewData = {
    number,
    issueDate: draft.issueDate,
    dueDate,
    terms: draft.terms,
    reference: draft.reference || undefined,
    currency: draft.currency,
    documentTemplate: draft.documentTemplate,
    paymentMethods: draft.paymentMethods,
    paymentInstructions: draft.paymentInstructions,
    money: draft.money, documentExtras: draft.documentExtras,
    billToName: draft.billToName,
    billToEmail: draft.billToEmail,
    billToAddress: draft.billToAddress,
    shipToName: draft.shipToName || undefined,
    shipToAddress: draft.shipToAddress || undefined,
    lines,
    discount,
    memo: draft.memo || undefined,
    payments: invoice?.payments,
    status: invoice?.status ?? "draft",
    lifecycle: invoice?.lifecycle ?? "draft",
    issuedAtISO: invoice?.issuedAtISO,
    sentAtISO: invoice?.sentAtISO,
    issuerSnapshot: invoice?.issuerSnapshot,
    issuerLogoUrl: invoice?.issuerLogoUrl,
    issuerTaxRegistrationsSnapshot: invoice?.issuerTaxRegistrationsSnapshot,
  };
  // Another tab may finalize this invoice while this builder has unsaved edits.
  // All finalized preview/print/export content must come from the saved record.
  const previewData = invoice && documentLocked ? invoice : draftPreviewData;
  const organization = { ...workspace.organization, logoUrl };
  const partyKey = (party: { partyKind: string; memberId?: string; counterpartyId?: string; billToName: string }) =>
    party.partyKind === "member" && party.memberId ? `member:${party.memberId}` : party.partyKind === "organization" && party.counterpartyId ? `org:${party.counterpartyId}` : `name:${party.billToName.trim().toLowerCase()}`;
  const likelyDuplicate = invoice ? null : findLikelyDuplicate(
    { partyKey: draft.billToName.trim() ? partyKey(draft) : "", amountCents: totals.totalCents, date: draft.issueDate },
    workspace.invoices.filter((row) => row.lifecycle !== "void").map((row) => ({ _id: row._id, partyKey: partyKey(row), amountCents: row.totalCents, date: row.issueDate, title: `${row.number} · ${row.billToName}` })),
  );
  const guardDuplicate = (retry: () => void) => {
    if (!likelyDuplicate || duplicateOk) return false;
    setDuplicateRetry(() => retry);
    revealFeedback();
    return true;
  };

  const validate = () => {
    if (!draft.billToName.trim()) return "Choose who to bill.";
    const problem = validateInvoiceLines(lines);
    if (problem) return problem;
    if (totals.totalCents < 0) return "Withholding cannot exceed the invoice total.";
    try{cleanInvoiceMoney(draft.money,draft.currency,workspace.ledger.workspaceCurrency);}catch(error){return error instanceof Error?error.message:"Check the invoice charges.";}
    if((!invoice||pricingChanged)&&pricing&&lines.some(line=>line.catalogItemId&&!line.rateOverridden&&quantityCatalogRate(workspace.catalog.find(item=>item._id===line.catalogItemId)!,line.quantity,draft.currency,draft.issueDate,priceList,pricing,workspace.ledger.workspaceCurrency)===null))return "A catalog rate is not effective for this currency and date. Choose an active list or enter an explicit rate.";
    if (draft.repeat.enabled && draft.repeat.endKind === "on_date" && !draft.repeat.endDate) return "Choose when the series ends.";
    try { cleanCcEmails(draft.ccText); } catch (error) { return error instanceof Error ? error.message : "Check the CC addresses."; }
    return null;
  };

  const save = async (navigateAfterSave = true): Promise<string | null> => {
    const problem = validate();
    if (problem) {
      reportProblem(problem);
      return null;
    }
    setBusy(true);
    try {
      const id: string = await upsert({
        id: (invoice?._id ?? savedId.current ?? undefined) as any,
        societyId: societyId as any,
        partyKind: draft.partyKind,
        memberId: draft.partyKind === "member" ? (draft.memberId as any) : undefined,
        counterpartyId: draft.partyKind === "organization" ? (draft.counterpartyId as any) : undefined,
        billToName: draft.billToName,
        billToEmail: draft.billToEmail || undefined,
        billToAddress: draft.billToAddress || undefined,
        shipToName: draft.shipToName || undefined,
        shipToAddress: draft.shipToAddress || undefined,
        issueDate: draft.issueDate,
        terms: draft.terms,
        dueDate: draft.terms === "custom" ? draft.dueDate : undefined,
        reference: draft.reference || undefined,
        paymentMethodIds: invoice && JSON.stringify(draft.paymentMethods) === JSON.stringify(invoice.paymentMethods ?? defaultInvoicePayments(workspace.settings).paymentMethods) ? undefined : draft.paymentMethods.map((method) => method.id),
        currency: draft.currency, documentTemplate: draft.documentTemplate, money: draft.money, documentExtras:draft.documentExtras, priceListId: draft.priceListId || null, repairJobId: invoice?.repairJobId,
        lines,
        discount,
        memo: draft.memo || undefined,
        // A new invoice with no CC typed takes the saved customer's CC addresses.
        ccEmails: invoice || savedId.current || draft.ccText.trim() ? cleanCcEmails(draft.ccText) : undefined,
        autoReminders: draft.autoReminders,
      });
      savedId.current = id;
      if (draft.repeat.enabled && !invoice?.seriesId) {
        await upsertSeries({
          societyId: societyId as any,
          name: `${draft.billToName} · ${lines[0]?.item ?? "Invoice"}`.slice(0, 200),
          frequency: draft.repeat.frequency,
          currency: draft.currency,
          startDate: draft.issueDate,
          endKind: draft.repeat.endKind,
          endAfterCount: draft.repeat.endKind === "after_count" ? Number(draft.repeat.endAfterCount) : undefined,
          endDate: draft.repeat.endKind === "on_date" ? draft.repeat.endDate : undefined,
          autoSend: false,
          partyKind: draft.partyKind,
          memberId: draft.partyKind === "member" ? (draft.memberId as any) : undefined,
          counterpartyId: draft.partyKind === "organization" ? (draft.counterpartyId as any) : undefined,
          billToName: draft.billToName,
          billToEmail: draft.billToEmail || undefined,
          billToAddress: draft.billToAddress || undefined,
          shipToName: draft.shipToName || undefined,
          shipToAddress: draft.shipToAddress || undefined,
          terms: draft.terms === "custom" ? "net_30" : draft.terms,
          reference: draft.reference || undefined,
          lines,
          discount,
          memo: draft.memo || undefined,
          fromInvoiceId: id as any,
        });
        setDraft((current) => ({ ...current, repeat: { ...current.repeat, enabled: false } }));
      }
      setDirty(false);
      if (!invoice && navigateAfterSave) onSaved(id);
      return id;
    } catch (err: any) {
      reportProblem(err?.message ?? "Could not save the invoice.");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const saveDraft = async (force = false) => {
    if (!force && guardDuplicate(() => void saveDraft(true))) return;
    const id = await save();
    if (id) toast.success(invoice ? "Invoice saved" : `Draft ${number} saved`);
  };

  const finalizeInvoice = async (download: boolean, force = false) => {
    if (finalizationInFlight.current || readOnly || (download && !canExport)) return;
    if (!force && guardDuplicate(() => void finalizeInvoice(download, true))) return;
    const unpriced = lines.find((line) => !line.unitPriceCents && activeCatalog.some((item) => item._id === line.catalogItemId && item.openPrice));
    if (unpriced) {
      reportProblem(`${unpriced.item} has no set price. Enter the amount before finalizing.`);
      return;
    }
    finalizationInFlight.current = true;
    setFinalizing(true);
    let id: string | null = null;
    let finalized = false;
    try {
      const ok = await confirm({ title: "Finalize invoice?", message: "This locks the invoice details, removes Draft, and records the invoice in the books when its accounts are configured. You will send it to the client yourself and record sending afterward.", confirmLabel: download ? "Finalize and download" : "Finalize invoice" });
      if (!ok) return;
      id = await save(false);
      if (!id) return;
      const result = await issue({ societyId, ids: [id] });
      finalized = result.issued > 0;
      const document = await client.query(api.invoices.document, { id });
      if (!document || document.lifecycle === "draft" || document.lifecycle === "void") throw new Error("The finalized invoice could not be loaded. Open the invoice and review its current state.");
      finalized = true;
      if (download) {
        const { downloadInvoicePdf } = await import("./invoicePdf");
        await downloadInvoicePdf(document, organization, workspace.settings.paymentInstructions);
      }
      toast.success(download ? "Invoice finalized and PDF downloaded" : "Invoice finalized", "Ready for you to send to the client.");
    } catch (err: any) {
      toast.error(finalized ? download ? "Invoice finalized; PDF download failed" : "Invoice finalized; refresh needed" : "Could not finalize invoice", finalized ? `${err?.message ?? "Please try again."} Open the invoice panel${download ? " and use Download PDF to retry" : " to review it"}; the invoice is already finalized.` : err?.message);
    } finally {
      finalizationInFlight.current = false;
      setFinalizing(false);
      if (id && finalized) onFinalized(id);
      else if (!invoice && savedId.current) onSaved(savedId.current);
    }
  };

  const senderReady = Boolean(workspace.delivery?.ready);
  const advanced = useInterfaceMode() === "advanced";
  const draftHelp = senderReady
    ? "Save a draft to edit later. Finalize and send opens the delivery options."
    : "Save a draft to edit later. Finalize and download prepares a PDF for you to send.";
  const [sendingId, setSendingId] = useState<string | null>(null);
  const finalizeAndSend = async (force = false) => {
    if (readOnly || !senderReady) return;
    if (!force && guardDuplicate(() => void finalizeAndSend(true))) return;
    const unpriced = lines.find((line) => !line.unitPriceCents && activeCatalog.some((item) => item._id === line.catalogItemId && item.openPrice));
    if (unpriced) {
      reportProblem(`${unpriced.item} has no set price. Enter the amount before sending.`);
      return;
    }
    const id = await save(false);
    if (id) setSendingId(id);
  };

  const doDuplicate = async () => {
    if (!invoice) return;
    try {
      const id: string = await duplicate({ id: invoice._id as any });
      toast.success(`Duplicated ${invoice.number}`, "You're editing the copy.");
      onOpenBuilder(id);
    } catch (err: any) {
      toast.error("Could not duplicate", err?.message);
    }
  };

  const doDelete = async () => {
    if (!invoice) return;
    const ok = await confirm({ title: `Move draft ${invoice.number} to Recycle Bin?`, message: "You can restore the draft with its original number if still available.", confirmLabel: "Move to Recycle Bin", tone: "danger" });
    if (!ok) return;
    try {
      await moved(await remove({ id: invoice._id as any }));
      onClose();
    } catch (err: any) {
      toast.error("Could not delete", err?.message);
    }
  };

  const back = async () => {
    if (dirty && !readOnly) {
      const ok = await confirm({ title: "Leave without saving?", message: "Your changes to this invoice will be lost.", confirmLabel: "Leave", tone: "warn" });
      if (!ok) return;
    }
    onClose();
  };

  const createOrganization = canWrite
    ? async (name: string) => {
        try {
          const id: string = await upsertCounterparty({ societyId: societyId as any, name, kind: "customer", provider: "societyer" });
          toast.success(`${name} added as a customer`);
          return id;
        } catch (err: any) {
          toast.error("Could not add the customer", err?.message);
          return undefined;
        }
      }
    : undefined;

  const downloadPdf = async (withOptions = false) => {
    if (!canExport) return;
    setBusy(true);
    try {
      const document = invoice && documentLocked ? await client.query(api.invoices.document, { id: invoice._id }) : previewData;
      if (!document) throw new Error("The saved invoice could not be loaded.");
      if (withOptions) { setExportDocument(document); return; }
      const { downloadInvoicePdf } = await import("./invoicePdf");
      await downloadInvoicePdf(document, organization, workspace.settings.paymentInstructions);
    }
    catch (e) { toast.error("Could not generate PDF", e instanceof Error ? e.message : undefined); }
    finally { setBusy(false); }
  };
  const title = invoice ? `${invoice.lifecycle === "draft" ? documentLocked ? "Prepared invoice" : "Edit draft" : "Invoice"} ${invoice.number}` : `New invoice ${number}`;

  return (
    <div className="invoice-builder">
      <div className="invoice-builder__bar">
        <button type="button" className="btn btn--ghost btn--sm invoice-builder__back" aria-label="Invoices" disabled={working} onClick={() => void back()}>
          <ArrowLeft size={14} aria-hidden="true" /> <span>Invoices</span>
        </button>
        <h1 className="invoice-builder__title">
          {title}
          {invoice && <InvoiceStatusPill status={invoice.status} daysOverdue={invoice.daysOverdue} />}
        </h1>
        {!advanced && !documentLocked && <InfoPopover label="About invoice drafts">{draftHelp}</InfoPopover>}
        <div className="invoice-builder__actions">
          {!readOnly && (
            <button type="button" className="btn btn--sm invoice-builder__save" disabled={working} onClick={() => void saveDraft()}>
              <Save size={14} aria-hidden="true" /> {invoice && invoice.lifecycle !== "draft" ? "Save" : "Save draft"}
            </button>
          )}
          {!readOnly && (!invoice || invoice.lifecycle === "draft") && senderReady && (
            <button type="button" className="btn btn--sm btn--accent invoice-builder__send" disabled={working} onClick={() => void finalizeAndSend()}
              aria-label="Finalize and send…">
              <Send size={14} aria-hidden="true" /> Finalize &amp; send…
            </button>
          )}
          {!readOnly && (!invoice || invoice.lifecycle === "draft") && !senderReady && (
            <button type="button" className="btn btn--sm btn--accent" disabled={working || !canExport} onClick={() => void finalizeInvoice(true)}
              aria-label={finalizing ? "Finalizing…" : "Finalize & download"}>
              <Download size={14} aria-hidden="true" />
              {finalizing ? "Finalizing…" : <span>Finalize<span className="invoice-builder__download"> &amp; download</span></span>}
            </button>
          )}
          <Menu
            align="right"
            trigger={
              <button type="button" className="btn btn--ghost btn--sm btn--icon" aria-label="More invoice actions">
                <MoreHorizontal size={14} />
              </button>
            }
            sections={[
              {
                id: "main",
                items: [
                  { id: "download-pdf", label: !invoice || invoice.lifecycle === "draft" ? "Download draft PDF" : "Download PDF", icon: <Download size={14} />, disabled: working || !canExport, onSelect: () => void downloadPdf() },
                  { id: "pdf-options", label: "PDF export options", icon: <Download size={14} />, disabled: working || !canExport, onSelect: () => void downloadPdf(true) },
                  { id: "print", label: "Print / Save as PDF", icon: <Printer size={14} />, disabled: working || !canExport, onSelect: () => window.print() },
                  ...(!readOnly && (!invoice || invoice.lifecycle === "draft") && senderReady
                    ? [{ id: "finalize-download", label: "Finalize & download", icon: <Download size={14} />, disabled: working || !canExport, onSelect: () => void finalizeInvoice(true) }]
                    : []),
                  ...(!readOnly && (!invoice || invoice.lifecycle === "draft")
                    ? [{ id: "finalize", label: senderReady ? "Finalize without sending" : "Finalize without downloading", icon: <FileCheck2 size={14} />, disabled: working, onSelect: () => void finalizeInvoice(false) }]
                    : []),
                  ...(invoice ? [{ id: "duplicate", label: "Duplicate", icon: <Copy size={14} />, disabled: working || !canWrite, onSelect: () => void doDuplicate() }] : []),
                  ...(invoice?.lifecycle === "draft" && !documentLocked && !invoice.reopenedAtISO && !invoice.payments.length
                    ? [{ id: "delete", label: "Move to Recycle Bin", icon: <Trash2 size={14} />, destructive: true, disabled: working || !canWrite, onSelect: () => void doDelete() }]
                    : []),
                ],
              },
            ]}
          />
        </div>
      </div>

      <div className="invoice-builder__toggle">
        <Tabs<"edit" | "preview">
          tabRoles
          ariaLabel="Builder view"
          value={mobileView}
          onChange={setMobileView}
          items={[
            { id: "edit", label: "Edit", icon: <Pencil size={14} aria-hidden="true" /> },
            { id: "preview", label: "Preview", icon: <Eye size={14} aria-hidden="true" /> },
          ]}
        />
      </div>

      <div className={`invoice-builder__grid is-${mobileView}`}>
        <div className="invoice-builder__form">
          {invoice?.lifecycle === "void" && <Banner tone="warn" title="This invoice is void">Use the invoice panel to restore it, or duplicate it to prepare a replacement. Finalized document details remain locked.</Banner>}
          {invoice && documentLocked && invoice.lifecycle !== "void" && <Banner tone="info" title={invoice.lifecycle === "draft" ? "Prepared invoice" : "Finalized invoice"}>{invoice.lifecycle === "draft" ? "This document has been prepared and its details are locked. Use the invoice panel to finalize it, or duplicate it to prepare a changed version." : "These document details are locked. Use the invoice panel to record sending, a client response, payments, or adjustments. Duplicate the invoice to prepare a replacement."}</Banner>}
          {advanced && !documentLocked && <p className="muted">{draftHelp}</p>}
          {invoice && invoice.payments.length > 0 && invoice.lifecycle !== "void" && (
            <Banner tone="info" title="Payments recorded"><Money cents={invoice.paidCents} currency={draft.currency} /> has been recorded against this invoice. Use the invoice panel to review payments and adjustments.</Banner>
          )}
          {invoice && invoice.lifecycle !== "draft" && invoice.lines.some((line) => line.taxAssessment) && <Banner tone="info" title="Issued tax assessment">The supply, tax decisions, recipient, delivery details and date are fixed to this invoice. Void and replace it if those facts need to change.</Banner>}
          {(error || (duplicateRetry && likelyDuplicate)) && <div ref={feedbackRef} className="invoice-builder__feedback">
          {error && <Banner tone="danger" title="Check the invoice">{error}</Banner>}
          {duplicateRetry && likelyDuplicate && (
            <Banner tone="warn" title={`Looks like a duplicate of ${likelyDuplicate.title} (${formatDate(likelyDuplicate.date)})`}>
              Same customer and total within 14 days.{" "}
              <span className="invoice-builder__duplicate-actions">
                <a className="btn btn--sm" href={appRouteHref(`/app/invoices?invoice=${encodeURIComponent(likelyDuplicate._id)}`)} target="_blank" rel="noopener noreferrer">View</a>
                <button type="button" className="btn btn--sm btn--accent" onClick={() => { const retry = duplicateRetry; setDuplicateOk(true); setDuplicateRetry(null); retry(); }}>Save anyway</button>
              </span>
            </Banner>
          )}
          </div>}

          <section className="invoice-builder__section" aria-labelledby="ib-billto">
            <h2 id="ib-billto" className="invoice-builder__heading">Bill to</h2>
            <BillToPicker
              value={draft}
              onChange={(party) => update(party)}
              members={workspace.parties.members}
              organizations={workspace.parties.organizations}
              showMembers={showMembers}
              onCreateOrganization={createOrganization}
              customerEditing={{ societyId, canWrite }}
              disabled={readOnly}
            />
            <details style={{ marginTop: 12 }} open={draft.shipToName || draft.shipToAddress ? true : undefined}>
              <summary>Shipping details</summary>
              <div className="invoice-builder__row" style={{ marginTop: 8 }}>
                <Field label="Ship-to name"><input className="input" value={draft.shipToName} disabled={readOnly} onChange={(e) => update({ shipToName: e.target.value })} /></Field>
                <Field label="Ship-to address" hint="Enable the ship-to block in your document template to show these details."><textarea className="input textarea" value={draft.shipToAddress} disabled={readOnly} onChange={(e) => update({ shipToAddress: e.target.value })} /></Field>
              </div>
            </details>
          </section>

          <LineItemsEditor
            assessmentDate={draft.issueDate} assessmentContext={taxTransactionContextKey(draft)}
            organization={workspace.organization}
            lines={draft.lines}
            onChange={(next) => update({ lines: next })}
            catalog={activeCatalog}
            readOnly={readOnly}
            gstHint={hasTax && !workspace.organization.gstNumber}
            currency={draft.currency}
            getCatalogRate={(line,quantity)=>{const item=workspace.catalog.find(item=>item._id===line.catalogItemId);return item?quantityCatalogRate(item,quantity,draft.currency,draft.issueDate,priceList,pricing??{profiles:[],assignments:[]},workspace.ledger.workspaceCurrency):null;}}
            catalogEditing={{ societyId, canWrite }}
            tags={financeTags}
          />

          <section className="invoice-builder__section invoice-builder__dates" aria-labelledby="ib-dates">
            <h2 id="ib-dates" className="invoice-builder__heading">Dates and terms</h2>
            <div className="invoice-builder__row mobile-pair">
              <Field label="Issue date">
                <DatePicker value={draft.issueDate} clearable={false} disabled={readOnly} onChange={(value) => value && update({ issueDate: value })} />
              </Field>
              <Field label="Terms">
                <Select
                  value={draft.terms}
                  disabled={readOnly}
                  onChange={(value) => update({ terms: value, dueDate: value === "custom" ? dueDate : draft.dueDate })}
                  options={[
                    ...INVOICE_TERMS.map(terms => ({ value: terms, label: INVOICE_TERMS_LABEL[terms] })),
                    ...(draft.terms === "net_15" ? [{ value: "net_15", label: INVOICE_TERMS_LABEL.net_15 }] : []),
                  ]}
                />
              </Field>
              {draft.terms === "custom" ? (
                <Field label="Due date">
                  <DatePicker value={draft.dueDate} min={draft.issueDate} clearable={false} disabled={readOnly} onChange={(value) => value && update({ dueDate: value })} />
                </Field>
              ) : (
                <div className="invoice-builder__due">
                  <span className="field__label">Due</span>
                  <span>{formatDate(dueDate)}</span>
                </div>
              )}
              <Field label="PO or reference">
                <input className="input" value={draft.reference} disabled={readOnly} placeholder="Optional" onChange={(e) => update({ reference: e.target.value })} />
              </Field>
            </div>
          </section>

          <section className="invoice-builder__section" aria-labelledby="ib-design">
            <h2 id="ib-design" className="invoice-builder__heading">Design and pricing</h2>
            <div className="invoice-builder__row">
              <Field label="Template"><Select value={workspace.templates?.find((t) => JSON.stringify(t.config) === JSON.stringify(draft.documentTemplate))?._id ?? "snapshot"} disabled={readOnly} onChange={(id) => { const template = workspace.templates?.find((t) => t._id === id); if (template) update({ documentTemplate: template.config }); }} options={[{ value: "snapshot", label: draft.documentTemplate.name + " (current design)" }, ...(workspace.templates ?? []).filter((t) => t.active).map((t) => ({ value: t._id, label: t.config.name }))]} /></Field>
              <Field label="Currency" hint="Remove lines before changing currency. Saved rates are never converted automatically."><Select value={draft.currency} disabled={readOnly || draft.lines.some((line) => line.item.trim() || line.unitPriceCents) || Boolean(invoice?.payments.length || invoice?.journalEntryId)} onChange={(currency) => update({ currency, priceListId: "" })} options={INVOICE_CURRENCIES.map((value) => ({ value, label: value }))} /></Field>
              <Field label="Price list" hint="Uses effective dates and quantity tiers. Edited rates are preserved."><Select value={draft.priceListId} disabled={readOnly} onChange={(priceListId) => {setPriceListManual(true);update({ priceListId });}} options={[{ value: "", label: "Catalog rates" }, ...(workspace.priceLists ?? []).filter((list) => list.active && list.currency === draft.currency).map((list) => ({ value: list._id, label: `${list.name} (${list.currency})` }))]} /></Field>
            </div>
          </section>
          <InvoiceMoneyFields value={draft.money} onChange={money=>update({money})} currency={draft.currency} baseCurrency={workspace.ledger.workspaceCurrency} date={draft.issueDate} disabled={readOnly} fxLocked={Boolean(invoice&&invoice.lifecycle!=="draft")}/>
          <DocumentExtrasFields value={draft.documentExtras} disabled={readOnly} onChange={documentExtras=>{const design=resolveDocumentDesign(draft.documentTemplate),advanced=design.advanced!;update({documentExtras,documentTemplate:{...draft.documentTemplate,design:{...design,advanced:{...advanced,terms:{...advanced.terms,enabled:Boolean(documentExtras.termsAndConditions)||advanced.terms.enabled},bank:{...advanced.bank,enabled:Boolean(documentExtras.bankDetails?.length)||advanced.bank.enabled},onlinePayment:{...advanced.onlinePayment,enabled:Boolean(documentExtras.paymentUrl)||advanced.onlinePayment.enabled},annexures:{...advanced.annexures,enabled:Boolean(documentExtras.annexures?.length||documentExtras.attachments?.length)||advanced.annexures.enabled}}}}});}}/>

          <section className="invoice-builder__section invoice-builder__summary" aria-labelledby="ib-totals">
            <h2 id="ib-totals" className="invoice-builder__heading">Discount and totals</h2>
            <div className="invoice-builder__discount">
              <Field label="Discount">
                <div className="invoice-builder__discount-input">
                  <input
                    className="input num"
                    inputMode="decimal"
                    value={draft.discountInput}
                    disabled={readOnly}
                    placeholder={draft.discountKind === "percent" ? "0" : "0.00"}
                    onChange={(e) => update({ discountInput: e.target.value })}
                  />
                  <Select
                    value={draft.discountKind}
                    disabled={readOnly}
                    aria-label="Discount type"
                    onChange={(value) => update({ discountKind: value as "percent" | "amount" })}
                    options={[{ value: "percent", label: "%" }, { value: "amount", label: "$" }]}
                  />
                </div>
              </Field>
            </div>
            <FinalTotalPanel lines={draft.lines} discount={discount} money={draft.money} currency={draft.currency} disabled={readOnly} onApply={(next) => update({ lines: next.map((line) => ({ ...line, priceInput: (line.unitPriceCents / 100).toFixed(2), rateOverridden: true })) })} />
            <dl className="invoice-builder__totals" aria-live="polite">
              <div><dt>Subtotal</dt><dd><Money cents={totals.subtotalCents} currency={draft.currency} /></dd></div>
              {totals.discountCents > 0 && <div><dt>Discount</dt><dd><Money cents={-totals.discountCents} currency={draft.currency} /></dd></div>}
              {totals.shippingCents>0&&<div><dt>Shipping</dt><dd><Money cents={totals.shippingCents} currency={draft.currency}/></dd></div>}
              {totals.withholdingCents>0&&<div><dt>Tax withheld</dt><dd><Money cents={-totals.withholdingCents} currency={draft.currency}/></dd></div>}
              {totals.taxes.map((tax) => (
                <div key={`${tax.label}-${tax.ratePercent}`}><dt>{tax.label} {tax.ratePercent}%</dt><dd><Money cents={tax.cents} currency={draft.currency} /></dd></div>
              ))}
              <div className="invoice-builder__total"><dt>Total {draft.currency}</dt><dd><Money cents={totals.totalCents} currency={draft.currency} /></dd></div>
            </dl>
          </section>

          <section className="invoice-builder__section" aria-labelledby="ib-sending">
            <h2 id="ib-sending" className="invoice-builder__heading">Sending and reminders</h2>
            <Field label="CC" hint="More addresses that get this invoice and its reminders. Separate them with commas.">
              <input className="input" inputMode="email" autoComplete="off" value={draft.ccText} disabled={readOnly} placeholder={draft.billToEmail ? `Besides ${draft.billToEmail}` : "Optional"} onChange={(e) => update({ ccText: e.target.value })} />
            </Field>
            <ReminderSchedulePreview
              dueDate={dueDate}
              offsets={reminderOffsetsOf(workspace.settings)}
              today={workspace.today}
              enabled={draft.autoReminders}
              disabled={readOnly}
              senderHint={workspace.delivery?.ready ? null : workspace.delivery?.hint}
              onToggle={(autoReminders) => update({ autoReminders })}
            />
          </section>

          <section className="invoice-builder__section" aria-labelledby="ib-memo">
            <h2 id="ib-memo" className="invoice-builder__heading">Notes</h2>
            <Field label="Memo shown on the invoice">
              <textarea className="input textarea" rows={3} value={draft.memo} disabled={readOnly} placeholder="A thank-you, what the invoice covers, or anything else the customer should know" onChange={(e) => update({ memo: e.target.value })} />
            </Field>
            <InvoicePaymentMethodsSelector
              methods={(workspace.settings.paymentMethods ?? []).map((method) => invoice?.paymentMethods?.find((saved) => saved.id === method.id) ?? method)}
              selected={draft.paymentMethods}
              canWrite={!readOnly}
              onChange={(paymentMethods) => update({ paymentMethods })}
              onManage={() => setPaymentMethodsOpen(true)}
            />
          </section>

          {!readOnly && !invoice?.seriesId && (
            <section className="invoice-builder__section" aria-labelledby="ib-repeat">
              <div className="invoice-builder__heading-row">
                <h2 id="ib-repeat" className="invoice-builder__heading"><Repeat size={14} aria-hidden="true" /> Repeat</h2>
                <Toggle size="sm" checked={draft.repeat.enabled} onChange={(enabled) => update({ repeat: { ...draft.repeat, enabled } })} label="Make this a recurring series" />
              </div>
              {draft.repeat.enabled && (
                <div className="invoice-builder__row">
                  <Field label="Every">
                    <Select value={draft.repeat.frequency} onChange={(value) => update({ repeat: { ...draft.repeat, frequency: value } })} options={SERIES_FREQUENCIES.map((f) => ({ value: f, label: SERIES_FREQUENCY_LABEL[f] }))} />
                  </Field>
                  <Field label="Ends">
                    <Select
                      value={draft.repeat.endKind}
                      onChange={(value) => update({ repeat: { ...draft.repeat, endKind: value } })}
                      options={[{ value: "never", label: "Never" }, { value: "after_count", label: "After a number of invoices" }, { value: "on_date", label: "On a date" }]}
                    />
                  </Field>
                  {draft.repeat.endKind === "after_count" && (
                    <Field label="Invoices in total">
                      <input className="input num" inputMode="numeric" value={draft.repeat.endAfterCount} onChange={(e) => update({ repeat: { ...draft.repeat, endAfterCount: e.target.value } })} />
                    </Field>
                  )}
                  {draft.repeat.endKind === "on_date" && (
                    <Field label="Last issue date">
                      <DatePicker value={draft.repeat.endDate} min={draft.issueDate} onChange={(value) => update({ repeat: { ...draft.repeat, endDate: value } })} />
                    </Field>
                  )}
                  <p className="invoice-builder__hint">
                    Save this invoice to create the recurring series. You can then configure automatic delivery with recipients, a PDF template and delivery settings. New delivery schedules start paused. You can also create each next draft yourself from the Recurring tab.
                  </p>
                </div>
              )}
            </section>
          )}
          {!readOnly && invoice?.seriesId && (
            <section className="invoice-builder__section" aria-label="Recurring invoice delivery">
              <h2 className="invoice-builder__heading"><Repeat size={14} aria-hidden="true" /> Recurring series</h2>
              <p className="invoice-builder__hint">{invoice.seriesName ?? "This invoice belongs to a recurring series."} Automatic delivery uses its own schedule with confirmed recipients. New delivery schedules start paused.</p>
              <button type="button" className="btn btn--sm" onClick={() => setDeliveryOpen(true)}>Configure automatic delivery</button>
            </section>
          )}
        </div>

        <aside className="invoice-builder__preview" aria-label="Invoice preview">
          <div className="invoice-builder__preview-head">
            <span>PDF preview</span>
            <button type="button" className="btn btn--ghost btn--sm" disabled={busy || !canExport} onClick={() => void downloadPdf()}><Download size={14} aria-hidden="true" /> Download PDF</button>
            <button type="button" className="btn btn--ghost btn--sm" disabled={busy || !canExport} onClick={() => void downloadPdf(true)}>PDF options</button>
            <button type="button" className="btn btn--ghost btn--sm" disabled={!canExport} onClick={() => window.print()}>
              <Printer size={14} aria-hidden="true" /> Print / Save as PDF
            </button>
          </div>
          <div className="invoice-paper invoice-paper--pdf">
            <InvoicePdfPreview invoice={previewData} organization={organization} paymentInstructions={workspace.settings.paymentInstructions} />
          </div>
        </aside>
      </div>
      {exportDocument && <InvoicePdfExportDialog invoice={exportDocument} organization={organization} paymentInstructions={workspace.settings.paymentInstructions} onClose={() => setExportDocument(null)} />}
      <InvoicePrintPortal invoice={previewData} organization={organization} paymentInstructions={workspace.settings.paymentInstructions} />
      {paymentMethodsOpen && <InvoiceSettingsDrawer open paymentsOnly settings={workspace.settings} societyId={societyId} canWrite={!readOnly} onClose={() => setPaymentMethodsOpen(false)} onPaymentMethodsSaved={({ methods, addedIds, instructions }) => {
        const retained = draft.paymentMethods.flatMap((method) => {
          const saved = invoice?.paymentMethods?.find((item) => item.id === method.id);
          const current = methods.find((item) => item.id === method.id);
          return saved ?? current ?? [];
        });
        const added = methods.filter((method) => addedIds.includes(method.id) && !retained.some((item) => item.id === method.id));
        update({ paymentMethods: [...retained, ...added], ...(!invoice ? { paymentInstructions: instructions } : {}) });
      }} />}
      {sendingId && (
        <SendInvoiceDrawer
          open
          invoiceId={sendingId}
          invoiceNumber={number}
          societyId={societyId}
          canWrite={canWrite}
          onPreviewPdf={canExport ? () => void downloadPdf() : undefined}
          onClose={() => setSendingId(null)}
          onSent={() => onFinalized(sendingId)}
        />
      )}
      <Drawer open={deliveryOpen && Boolean(invoice?.seriesId)} title="Configure automatic delivery" onClose={() => setDeliveryOpen(false)}>
        {deliveryOpen && invoice?.seriesId && <BillingScheduleForm key={invoice.seriesId} societyId={societyId}
          schedule={{ kind: "recurring_invoice", sourceId: invoice.seriesId, name: `${invoice.seriesName ?? `${invoice.billToName} recurring invoice`} delivery`, recipients: invoice.billToEmail ? [invoice.billToEmail] : [], active: false, recipientsConfirmed: false }}
          onSaved={() => setDeliveryOpen(false)} onCancel={() => setDeliveryOpen(false)} />}
      </Drawer>
    </div>
  );
}
