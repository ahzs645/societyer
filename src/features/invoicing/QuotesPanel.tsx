import { BillingPanelTitle } from "./BillingPanelTitle";
import { useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Eye, FilePlus2, FileText, Plus } from "lucide-react";
import { FIELD_TYPES, RecordListTable, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import { api } from "@/lib/convexApi";
import { formatDate } from "../../lib/format";
import { Badge, Drawer, EmptyState, Field } from "../../components/ui";
import { Select } from "../../components/Select";
import { DatePicker } from "../../components/DatePicker";
import { Checkbox } from "../../components/Controls";
import { Money } from "../../components/Money";
import { usePrompt } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { addDays, partyKey } from "../../../shared/invoicing";
import { INVOICE_CURRENCIES, resolveDocumentDesign } from "../../../shared/invoiceCommerce";
import { assignedPriceList, quantityCatalogRate, type BillingPricingWorkspace } from "../../../shared/billingPricing";
import { QUOTE_STATUSES, type BillingQuote, type QuoteFields, type QuoteStatus } from "../../../shared/billingDocuments";
import { BillToPicker } from "./BillToPicker";
import { LineItemsEditor, toLineDraft, type LineDraft } from "./LineItemsEditor";
import { BillingDocumentPreview } from "./BillingDocumentPreview";
import { BillingDocumentPagination, useBillingDocumentPagination } from "./BillingDocumentPagination";
import { InvoiceMoneyFields } from "./InvoiceMoneyFields";
import { FinalTotalPanel } from "./FinalPricePanel";
import { defaultDocumentTemplate, quoteDocument } from "./billingDocuments";
import type { InvoiceWorkspace } from "./types";
import { taxTransactionContextChanged, taxTransactionContextKey, reassessTaxLines } from "../../../shared/tax";

type Draft = Omit<QuoteFields, "lines"> & { id?: string; lines: LineDraft[] };
type Props = {
  workspace: InvoiceWorkspace; societyId: string; canWrite: boolean; canExport: boolean; onOpenInvoice: (id: string) => void;
  /** Opens a customer the way the Customers tab does: their invoices. */
  onOpenCustomer?: (customer: { key: string; name: string }) => void;
};
type ListedQuote = BillingQuote & { effectiveStatus: string };
type QuotePage = { quotes: ListedQuote[]; quote: ListedQuote | null; revisions: Array<{ revision: number; fields: QuoteFields; status: QuoteStatus }>; isDone: boolean; continueCursor: string };

/** "Accepted", as repair statuses read (stored values stay lower case). */
const quoteStatusLabel = (status: string) => status.charAt(0).toUpperCase() + status.slice(1);

const QUOTE_STATUS_COLOR = { draft: "gray", sent: "blue", accepted: "green", declined: "red", expired: "amber" } as const;
const QUOTES_TABLE = staticRecordTable({
  id: "invoice-quotes",
  nameSingular: "quote",
  namePlural: "quotes",
  labelSingular: "Quote",
  labelPlural: "Quotes",
  labelIdentifierFieldName: "number",
  density: "comfortable",
  fields: [
    { name: "number", label: "Quote", fieldType: FIELD_TYPES.TEXT, size: 150, config: { groupable: false } },
    { name: "customer", label: "Customer", fieldType: FIELD_TYPES.TEXT, size: 220 },
    { name: "status", label: "Status", fieldType: FIELD_TYPES.SELECT, size: 120, config: { options: QUOTE_STATUSES.map((status) => ({ value: status, label: quoteStatusLabel(status), color: QUOTE_STATUS_COLOR[status] })) } },
    { name: "validUntil", label: "Valid until", fieldType: FIELD_TYPES.DATE, size: 130 },
    // Each quote carries its own currency, so the cell draws it and there are no totals.
    { name: "totalCents", label: "Amount", fieldType: FIELD_TYPES.CURRENCY, size: 150, config: { isCents: true } },
    { name: "invoice", label: "Invoice", fieldType: FIELD_TYPES.TEXT, size: 130 },
  ],
});
type QuoteRecord = { _id: string; number: string; customer: string; status: string; validUntil: string; totalCents: number; invoice: string; quote: ListedQuote };

export function QuotesPanel({ workspace, societyId, canWrite, canExport, onOpenInvoice, onOpenCustomer }: Props) {
  const [detailId, setDetailId] = useState<string | null>(null), [draft, setDraft] = useState<Draft | null>(null), [filter, setFilter] = useState("all"), [preview, setPreview] = useState<BillingQuote | null>(null);
  const [error, setError] = useState(""), [busy, setBusy] = useState(false), [priceListId, setPriceListId] = useState("");
  const [priceListManual, setPriceListManual] = useState(false);
  const pricing = useQuery(api.invoicePreferences.workspace, { societyId }) as BillingPricingWorkspace | undefined;
  const quotePagination = useBillingDocumentPagination(`${societyId}:${filter}`), revisionPagination = useBillingDocumentPagination(`${societyId}:${detailId ?? ""}`);
  const data = useQuery(api.billingDocuments.workspace, { societyId, collection: "quotes", status: filter, cursor: quotePagination.cursor }) as QuotePage | undefined;
  const detailData = useQuery(api.billingDocuments.workspace, detailId ? { societyId, collection: "quote", quoteId: detailId } : "skip") as QuotePage | undefined;
  const revisionData = useQuery(api.billingDocuments.workspace, detailId ? { societyId, collection: "revisions", quoteId: detailId, cursor: revisionPagination.cursor } : "skip") as QuotePage | undefined;
  const save = useMutation(api.billingDocuments.upsertQuote), status = useMutation(api.billingDocuments.setQuoteStatus), revise = useMutation(api.billingDocuments.reviseQuote), convert = useMutation(api.billingDocuments.convertQuote), createCustomer = useMutation(api.accounting.upsertCounterparty);
  const prompt = usePrompt(), toast = useToast();
  const detail = detailData?.quote;
  const quoteRecords = useMemo<QuoteRecord[]>(() => (data?.quotes ?? []).map((quote) => ({
    _id: quote._id,
    number: `${quote.number} · r${quote.revision}`,
    customer: quote.fields.billToName,
    status: quote.effectiveStatus,
    validUntil: quote.fields.validUntil,
    totalCents: quote.totalCents,
    invoice: quote.convertedInvoiceId ? "View invoice" : "",
    quote,
  })), [data]);
  const listFor = (value: Draft) => priceListManual ? workspace.priceLists?.find((list) => list._id === priceListId) : pricing ? assignedPriceList(workspace.priceLists ?? [], pricing, partyKey(value), value.currency, value.issueDate) : undefined;
  const reprice = (value: Draft, list: ReturnType<typeof listFor>) => ({ ...value, lines: value.lines.map((line) => { const item = workspace.catalog.find((item) => item._id === line.catalogItemId); if (!item || line.rateOverridden) return line; const rate = quantityCatalogRate(item, line.quantity, value.currency, value.issueDate, list, pricing ?? { profiles: [], assignments: [] }, workspace.ledger.workspaceCurrency); return rate === null ? line : { ...line, unitPriceCents: rate, priceInput: (rate / 100).toFixed(2) }; }) });
  const change = (patch: Partial<Draft>) => setDraft((current) => { if (!current) return current; const next = { ...current, ...patch }; if (taxTransactionContextChanged(current, next)) next.lines = reassessTaxLines(next.lines, next.issueDate); return ["partyKind", "memberId", "counterpartyId", "billToName", "currency", "issueDate"].some((key) => Object.hasOwn(patch, key)) ? reprice(next, listFor(next)) : next; });
  const run = async (action: () => Promise<void>) => { if (busy) return; setBusy(true); setError(""); try { await action(); } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not update the quote."); } finally { setBusy(false); } };
  const open = (quote?: BillingQuote) => { setError(""); setPriceListId(""); setPriceListManual(Boolean(quote)); setDraft(quote ? { ...quote.fields, id: quote._id, lines: quote.fields.lines.map((line) => toLineDraft({ ...line, rateOverridden: true })) } : { partyKind: "custom", billToName: "", issueDate: workspace.today, validUntil: addDays(workspace.today, 30), currency: workspace.ledger.workspaceCurrency, lines: [], documentTemplate: defaultDocumentTemplate(workspace) }); setDetailId(null); };
  const publish = (quote: BillingQuote, next: QuoteStatus) => run(async () => { const evidence = next === "accepted" || next === "declined" ? await prompt({ title: `Record customer ${next === "accepted" ? "acceptance" : "decline"}`, message: `Record ${quote.fields.billToName}'s decision and where it was confirmed (for example, signed quote or customer email).`, placeholder: "Decision evidence", confirmLabel: "Record decision" }) : ""; if (evidence === null || evidence === undefined) return; await status({ id: quote._id, status: next, note: evidence || undefined }); toast.success(`Quote ${next}`); });
  const selectedList = draft ? listFor(draft) : undefined;
  const catalog = draft ? workspace.catalog.filter((item) => item.active).map((item) => ({ ...item, unitPriceCents: quantityCatalogRate(item, 1, draft.currency, draft.issueDate, selectedList, pricing ?? { profiles: [], assignments: [] }, workspace.ledger.workspaceCurrency) ?? -1 })).filter((item) => item.unitPriceCents >= 0).map((item) => ({ ...item, openPrice: item.openPrice && !item.unitPriceCents })) : [];
  return <div className="card invoice-card">
    <div className="card__head"><div><BillingPanelTitle title="Quotes & estimates" description="Publish a revision, record the customer decision, and convert accepted terms to one linked invoice." /></div><button className="btn btn--accent btn--sm" disabled={!canWrite || !pricing} onClick={() => open()}><Plus size={14} />New quote</button></div>
    {error && !draft && !detail && <p className="field__error" role="alert">{error}</p>}
    {!(filter === "all" && data?.isDone && data.quotes.length === 0) && <div className="card__body"><Select aria-label="Quote status filter" value={filter} onChange={setFilter} options={[{ value: "all", label: "All quotes" }, ...["draft", "sent", "accepted", "declined", "expired"].map((value) => ({ value, label: quoteStatusLabel(value) }))]} /></div>}
    <RecordListTable<QuoteRecord>
      variant="card"
      table={QUOTES_TABLE}
      tableId="invoice-quotes"
      label="Quotes"
      icon={<FileText size={14} />}
      records={quoteRecords}
      loading={!data}
      onOpen={(record) => { setError(""); setDetailId(record._id); }}
      renderCell={({ record, field }) => {
        const quote = record.quote;
        switch (field.name) {
          case "customer":
            return onOpenCustomer
              ? <button type="button" className="invoice-table__link" title={`Show invoices for ${quote.fields.billToName}`} onClick={(event) => { event.stopPropagation(); onOpenCustomer({ key: partyKey(quote.fields), name: quote.fields.billToName }); }}>{quote.fields.billToName}</button>
              : undefined;
          case "status":
            return <Badge>{quote.effectiveStatus}</Badge>;
          case "totalCents":
            return <><Money cents={quote.totalCents} currency={quote.fields.currency} /> {quote.fields.currency}</>;
          case "invoice":
            return quote.convertedInvoiceId
              ? <button type="button" className="invoice-table__link" onClick={(event) => { event.stopPropagation(); onOpenInvoice(quote.convertedInvoiceId!); }}>View invoice</button>
              : <span className="muted">—</span>;
          default:
            return undefined;
        }
      }}
      renderPhoneCard={(record, { open, selecting }) => (
        <RecordTablePhoneCard
          title={record.number}
          badge={<Badge>{record.quote.effectiveStatus}</Badge>}
          meta={[record.customer, <span key="total"><Money cents={record.totalCents} currency={record.quote.fields.currency} /> {record.quote.fields.currency}</span>]}
          detail={[`Valid until ${formatDate(record.validUntil)}`]}
          onOpen={open}
          selecting={selecting}
        />
      )}
      emptyState={<EmptyState title="No quotes on this page" description={data?.isDone ? "No quotes match this selection. Save products and services into a new estimate." : "Continue to the next page to see the remaining matching quotes."} />}
    />
    <BillingDocumentPagination label="quotes" pagination={quotePagination} result={data} />
    <Drawer open={Boolean(detailId)} title={detail ? `${detail.number} · revision ${detail.revision}` : "Quote"} onClose={() => !busy && setDetailId(null)} size="wide">
      {error && <p className="field__error" role="alert">{error}</p>}{detailId && !detailData && <p className="muted">Loading quote…</p>}{detail && <div className="form-stack"><p><strong>{detail.fields.billToName}</strong> · <Badge>{detail.effectiveStatus}</Badge></p><p>Valid through {detail.fields.validUntil} · <Money cents={detail.totalCents} currency={detail.fields.currency} /> {detail.fields.currency}</p>
        <div className="invoice-commerce-actions"><button className="btn btn--sm" onClick={() => setPreview(detail)}><Eye size={14} />Preview quote</button>{detail.status === "draft" && <><button className="btn btn--sm" disabled={!canWrite || busy} onClick={() => open(detail)}>Edit quote</button><button className="btn btn--accent btn--sm" disabled={!canWrite || busy} onClick={() => void publish(detail, "sent")}>Mark quote sent</button></>}
          {detail.status === "sent" && detail.effectiveStatus !== "expired" && <><button className="btn btn--sm" disabled={!canWrite || busy} onClick={() => void publish(detail, "accepted")}>Record acceptance</button><button className="btn btn--sm" disabled={!canWrite || busy} onClick={() => void publish(detail, "declined")}>Record decline</button></>}
          {detail.status !== "draft" && !detail.convertedInvoiceId && <button className="btn btn--sm" disabled={!canWrite || busy} onClick={() => void run(async () => { await revise({ id: detail._id }); open({ ...detail, status: "draft", revision: detail.revision + 1 }); })}>New revision</button>}
          {detail.status === "accepted" && <button className="btn btn--accent btn--sm" disabled={!canWrite || busy} onClick={() => void run(async () => { const id = await convert({ id: detail._id, issueDate: workspace.today, terms: workspace.settings.defaultTerms === "custom" ? "net_30" : workspace.settings.defaultTerms }); onOpenInvoice(id); })}><FilePlus2 size={14} />{detail.convertedInvoiceId ? "View linked invoice" : "Convert to invoice"}</button>}
        </div><h3>Revision history</h3>{!revisionData && <p className="muted">Loading saved revisions…</p>}{revisionData?.revisions.map((revision) => <div key={revision.revision}><button className="btn btn--sm" onClick={() => setPreview({ ...detail, fields: revision.fields, revision: revision.revision, status: revision.status })}>Preview saved revision {revision.revision}</button></div>)}<BillingDocumentPagination label="revisions" pagination={revisionPagination} result={revisionData} /><h3 className="invoice-section-heading">Activity</h3>{detail.timeline.map((event, index) => <p className="muted" key={index}>{event.atISO} · {event.action}{event.note ? ` · ${event.note}` : ""}</p>)}</div>}
    </Drawer>
    <Drawer open={Boolean(draft)} title={draft?.id ? "Edit quote draft" : "New quote"} onClose={() => !busy && setDraft(null)} size="wide" footer={<><button className="btn" disabled={busy} onClick={() => setDraft(null)}>Cancel</button><button className="btn btn--accent" disabled={!canWrite || busy} onClick={() => void run(async () => { if (!draft) return; for (const line of draft.lines) { const item = workspace.catalog.find((item) => item._id === line.catalogItemId); if (item && !line.rateOverridden && quantityCatalogRate(item, line.quantity, draft.currency, draft.issueDate, selectedList, pricing ?? { profiles: [], assignments: [] }, workspace.ledger.workspaceCurrency) === null) throw new Error("A catalog quote rate is not effective for this date and currency. Choose an active list or enter an explicit rate."); } const { id, lines, ...fields } = draft; const savedId = await save({ societyId, id, fields: { ...fields, lines: lines.map(({ qtyInput: _quantity, priceInput: _price, ...line }) => line) } }); setDraft(null); setDetailId(savedId); toast.success("Quote saved"); })}>Save quote</button></>}>
      {error && <p className="field__error" role="alert">{error}</p>}{draft && <div className="form-stack"><BillToPicker value={draft} onChange={(party) => change(party)} members={workspace.parties.members} organizations={workspace.parties.organizations} showMembers={workspace.parties.members.length > 0} onCreateOrganization={async (name) => createCustomer({ societyId, name, kind: "customer", provider: "societyer" })} customerEditing={{ societyId, canWrite }} />
        <Field label="Quote date"><DatePicker value={draft.issueDate} clearable={false} onChange={(issueDate) => issueDate && change({ issueDate })} /></Field><Field label="Valid until"><DatePicker value={draft.validUntil} min={draft.issueDate} clearable={false} onChange={(validUntil) => validUntil && change({ validUntil })} /></Field>
        <Field label="Quote currency"><Select value={draft.currency} disabled={draft.lines.length > 0} onChange={(currency) => { setPriceListId(""); change({ currency }); }} options={INVOICE_CURRENCIES.map((value) => ({ value, label: value }))} /></Field>
        <Field label="Quote price list" hint="Assigned customer rates, effective dates and quantity tiers apply. Explicitly entered rates are preserved."><Select value={selectedList?._id ?? ""} onChange={(id) => { setPriceListManual(true); setPriceListId(id); setDraft((current) => current && reprice(current, workspace.priceLists?.find((list) => list._id === id))); }} options={[{ value: "", label: "Catalog rates" }, ...(workspace.priceLists ?? []).filter((list) => list.active && list.currency === draft.currency).map((list) => ({ value: list._id, label: list.name }))]} /></Field>
        <LineItemsEditor assessmentDate={draft.issueDate} assessmentContext={taxTransactionContextKey(draft)} organization={workspace.organization} lines={draft.lines} onChange={(lines) => change({ lines })} catalog={catalog} catalogEditing={{ societyId, canWrite, asModal: true }} currency={draft.currency} gstHint={false} readOnly={!canWrite} getCatalogRate={(line, quantity) => { const item = workspace.catalog.find((item) => item._id === line.catalogItemId); return item ? quantityCatalogRate(item, quantity, draft.currency, draft.issueDate, selectedList, pricing ?? { profiles: [], assignments: [] }, workspace.ledger.workspaceCurrency) : null; }} />
        <Field label="Quote discount percent"><input className="input" type="number" min={0} max={100} value={draft.discount?.kind === "percent" ? draft.discount.value : 0} onChange={(event) => change({ discount: Number(event.target.value) ? { kind: "percent", value: Number(event.target.value) } : undefined })} /></Field>
        <InvoiceMoneyFields value={draft.money} onChange={(money) => change({ money })} currency={draft.currency} baseCurrency={workspace.ledger.workspaceCurrency} date={draft.issueDate} />
        <FinalTotalPanel lines={draft.lines} discount={draft.discount} money={draft.money} currency={draft.currency} onApply={(lines) => change({ lines: lines.map((line) => ({ ...line, priceInput: (line.unitPriceCents / 100).toFixed(2), rateOverridden: true })) })} />
        <Field label="Quote document template"><Select value={workspace.templates?.find((template) => template.config.name === draft.documentTemplate.name)?._id ?? ""} onChange={(id) => change({ documentTemplate: workspace.templates?.find((template) => template._id === id)?.config ?? defaultDocumentTemplate(workspace) })} options={[{ value: "", label: "Workspace default" }, ...(workspace.templates ?? []).filter((template) => template.active).map((template) => ({ value: template._id, label: template.config.name }))]} /></Field>
        <Field label="Quote notes"><textarea className="input textarea" value={draft.memo ?? ""} onChange={(event) => change({ memo: event.target.value })} /></Field><Field label="Quote terms and conditions"><textarea className="input textarea" rows={5} value={draft.termsAndConditions ?? ""} onChange={(event) => { const design = resolveDocumentDesign(draft.documentTemplate); change({ termsAndConditions: event.target.value, documentTemplate: { ...draft.documentTemplate, design: { ...design, advanced: { ...design.advanced!, terms: { ...design.advanced!.terms, enabled: true } } } } }); }} /></Field>
        <Checkbox label="Show quote terms on PDF" checked={resolveDocumentDesign(draft.documentTemplate).advanced?.terms.enabled ?? false} onChange={(enabled) => { const design = resolveDocumentDesign(draft.documentTemplate); change({ documentTemplate: { ...draft.documentTemplate, design: { ...design, advanced: { ...design.advanced!, terms: { ...design.advanced!.terms, enabled } } } } }); }} />
      </div>}
    </Drawer>
    {preview && <BillingDocumentPreview title={`${preview.number} · revision ${preview.revision}`} document={quoteDocument(preview)} organization={workspace.organization} downloadLabel="Download quote PDF" canExport={canExport} onClose={() => setPreview(null)} />}
  </div>;
}
