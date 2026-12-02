import { useId, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Check, ChevronDown, ChevronRight, FileSearch, Sparkles, Tag } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { PaperlessDocumentAction } from "../../../components/PaperlessDocumentAction";
import { Badge } from "../../../components/ui";
import { DatePicker } from "../../../components/DatePicker";
import { useToast } from "../../../components/Toast";
import { centsToDollarInput } from "../../../lib/format";
import { formatMoney, parseMoneyInput } from "../../../lib/money";
import {
  confidenceLevel,
  RECEIPT_AMOUNT_FIELDS,
  RECEIPT_FIELD_LABELS,
  type ReceiptAmountField,
  type ReceiptFieldKey,
  type ReceiptFields,
} from "../../../../shared/receiptExtraction";
import { errorMessage } from "../banking/types";
import { useReceiptReading } from "./useReceiptReading";
import { browserCanRead } from "./receiptText";
import { isLocalDataRuntime } from "../../../lib/staticRuntime";
import type { InboxItem, ReceiptReading } from "./types";

const SOURCE_LABEL: Record<string, string> = {
  manual: "Confirmed",
  paperless: "Paperless",
  "pdf-text": "PDF text",
  email: "Email",
  text: "Text",
  ai: "AI",
  "file-name": "File name",
};

const LEVEL = {
  high: { tone: "success", label: "Clear" },
  medium: { tone: "warn", label: "Check" },
  low: { tone: "neutral", label: "Guess" },
} as const;

type Draft = Record<ReceiptFieldKey, string>;

function draftFrom(fields: ReceiptFields): Draft {
  const amount = (key: ReceiptAmountField) => (fields[key] ? centsToDollarInput(fields[key]!.value) : "");
  return {
    vendor: fields.vendor?.value ?? "",
    date: fields.date?.value ?? "",
    invoiceNumber: fields.invoiceNumber?.value ?? "",
    currency: fields.currency?.value ?? "",
    subtotalCents: amount("subtotalCents"),
    gstCents: amount("gstCents"),
    hstCents: amount("hstCents"),
    pstCents: amount("pstCents"),
    totalCents: amount("totalCents"),
  };
}

function summary(reading: ReceiptReading): string {
  const { values } = reading;
  const parts: string[] = [];
  const currency = values.currency;
  if (values.totalCents !== undefined) parts.push(`Total ${formatMoney(values.totalCents, { currency })}`);
  for (const [key, label] of [["gstCents", "GST"], ["hstCents", "HST"], ["pstCents", "PST"]] as const) {
    if (values[key] !== undefined) parts.push(`${label} ${formatMoney(values[key]!, { currency })}`);
  }
  if (!parts.length && values.vendor) parts.push(values.vendor);
  return parts.join(" · ") || "Nothing found yet";
}

function FieldLevel({ fields, name }: { fields: ReceiptFields; name: ReceiptFieldKey }) {
  const field = fields[name];
  if (!field) return null;
  if (field.source === "manual") return <Badge tone="success">Confirmed</Badge>;
  const level = LEVEL[confidenceLevel(field.confidence)];
  return <span title={`Read from: ${SOURCE_LABEL[field.source] ?? field.source}`}><Badge tone={level.tone}>{level.label}</Badge></span>;
}

/**
 * What was read from one receipt: vendor, date, number, currency, subtotal,
 * taxes and total, each marked Clear, Check or Guess. People confirm or fix
 * the values (which then fill the receipt's merchant, total, date and
 * currency), read the file again, read Paperless's OCR text, or ask the
 * workspace's AI when the workspace allows it.
 */
export function ReceiptReadingPanel({ item, societyId, canWrite, aiReadingEnabled }: { item: InboxItem; societyId: string; canWrite: boolean; aiReadingEnabled: boolean }) {
  const reading = item.reading;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [edits, setEdits] = useState<Partial<Draft>>({});
  const draft = { ...draftFrom(reading?.fields ?? {}), ...edits };
  if (!reading) {
    draft.vendor = edits.vendor ?? item.merchant ?? "";
    draft.date = edits.date ?? item.date ?? "";
    draft.currency = edits.currency ?? item.currency ?? "";
    draft.totalCents = edits.totalCents ?? centsToDollarInput(item.amountCents);
  }
  const confirm = useMutation(api.receiptCapture.confirm);
  const reader = useReceiptReading(societyId);
  const toast = useToast();
  const target = useQuery(api.receiptCapture.paperlessTarget, open ? { societyId, documentId: item.documentId } : "skip") as
    | { paperlessDocumentId: number; mode: "server" | "browser"; baseUrl?: string }
    | null
    | undefined;
  const editable = canWrite && item.status === "unmatched" && !busy;
  const toCheck = Object.values(reading?.fields ?? {}).filter((field) => field && field.source !== "manual" && confidenceLevel(field.confidence) !== "high").length;
  const canReadFile = browserCanRead(item.fileName) && !item.document?.paperlessLinkOnly;

  const run = async (label: string, work: () => Promise<unknown>, empty?: string) => {
    setBusy(label);
    try {
      const result = await work();
      if (result === null && empty) toast.info(empty);
      if (result) setEdits({});
    } catch (error: unknown) {
      toast.error(`Could not ${label}`, errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const save = () => {
    const values: Record<string, string | number> = {};
    for (const key of ["vendor", "date", "invoiceNumber", "currency"] as const) if (draft[key].trim()) values[key] = draft[key].trim();
    for (const key of RECEIPT_AMOUNT_FIELDS) {
      if (!draft[key].trim()) continue;
      const cents = parseMoneyInput(draft[key]);
      if (cents === undefined || cents < 0) {
        toast.error(`Enter the ${RECEIPT_FIELD_LABELS[key].toLowerCase()} as an amount, for example 12.50`);
        return;
      }
      values[key] = cents;
    }
    void run("save the details", async () => {
      await confirm({ societyId, documentId: item.documentId, values });
      setEdits({});
      toast.success("Receipt details confirmed");
    });
  };

  const set = (key: ReceiptFieldKey, value: string) => setEdits((current) => ({ ...current, [key]: value }));
  const fields = reading?.fields ?? {};
  const panelId = useId();

  return (
    <div className="receipt-reading">
      <button type="button" className="receipt-reading__toggle" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((value) => !value)}>
        {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
        <span className="receipt-reading__title">Details from the receipt</span>
        <span className="receipt-reading__summary muted">
          {reading ? summary(reading) : "Not read yet"}
          {reading?.confirmedAtISO ? " · Confirmed" : toCheck ? ` · ${toCheck} to check` : ""}
        </span>
      </button>
      {open && (
        <div className="receipt-reading__body" id={panelId}>
          {reading && (
            <p className="receipt-reading__sources muted">
              Read from {reading.sources.filter((source) => source !== "manual").map((source) => SOURCE_LABEL[source] ?? source).join(", ") || "what you entered"}
              {reading.confirmedByName ? ` · Confirmed by ${reading.confirmedByName}` : ""}
              {reading.taxIncluded ? " · Taxes included in the total" : ""}
            </p>
          )}
          {reading?.notes.map((note) => <p key={note} className="receipt-reading__note">{note}</p>)}
          <div className="receipt-reading__grid">
            <label className="receipt-reading__field receipt-reading__field--wide">
              <span>{RECEIPT_FIELD_LABELS.vendor} <FieldLevel fields={fields} name="vendor" /></span>
              <input className="input input--sm" value={draft.vendor} disabled={!editable} onChange={(event) => set("vendor", event.target.value)} />
            </label>
            <div className="receipt-reading__field">
              <span><label htmlFor={`${panelId}-date`}>{RECEIPT_FIELD_LABELS.date}</label> <FieldLevel fields={fields} name="date" /></span>
              <DatePicker id={`${panelId}-date`} value={draft.date} disabled={!editable} onChange={(date) => set("date", date)} />
            </div>
            <label className="receipt-reading__field">
              <span>Number <FieldLevel fields={fields} name="invoiceNumber" /></span>
              <input className="input input--sm" value={draft.invoiceNumber} disabled={!editable} onChange={(event) => set("invoiceNumber", event.target.value)} />
            </label>
            <label className="receipt-reading__field">
              <span>{RECEIPT_FIELD_LABELS.currency} <FieldLevel fields={fields} name="currency" /></span>
              <input className="input input--sm" value={draft.currency} maxLength={3} placeholder="CAD" disabled={!editable} onChange={(event) => set("currency", event.target.value.toUpperCase())} />
            </label>
            {RECEIPT_AMOUNT_FIELDS.map((key) => (
              <label key={key} className={`receipt-reading__field${key === "totalCents" ? " receipt-reading__field--total" : ""}`}>
                <span>{RECEIPT_FIELD_LABELS[key]} <FieldLevel fields={fields} name={key} /></span>
                <input className="input input--sm" inputMode="decimal" value={draft[key]} placeholder="0.00" disabled={!editable} onChange={(event) => set(key, event.target.value)} />
              </label>
            ))}
          </div>
          {reading?.suggestion?.category && (
            <p className="receipt-reading__suggestion">
              <Tag size={12} aria-hidden="true" /> Suggested category: <strong>{reading.suggestion.category}</strong>
              <span className="muted"> · {reading.suggestion.reason}</span>
            </p>
          )}
          <div className="receipt-reading__actions">
            <button type="button" className="btn btn--sm btn--accent" disabled={!editable} onClick={save}>
              <Check size={12} aria-hidden="true" /> {busy === "save the details" ? "Saving…" : "Confirm details"}
            </button>
            {canReadFile && (
              <button type="button" className="btn btn--sm" disabled={!editable} onClick={() => void run("read the file", () => reader.readStored(item.documentId), "No text in this file. Photos and scans need Paperless to read them.")}>
                <FileSearch size={12} aria-hidden="true" /> {busy === "read the file" ? "Reading…" : "Read the file"}
              </button>
            )}
            {target === null && editable && !isLocalDataRuntime() && /\.(?:pdf|png|jpe?g|heic|heif|webp|gif)$/i.test(item.fileName) && (
              <PaperlessDocumentAction documentId={item.documentId as Id<"documents">} societyId={societyId as Id<"societies">} syncLabel="Send to Paperless" />
            )}
            {target && (!isLocalDataRuntime() || target.mode === "browser") && (
              <button type="button" className="btn btn--sm" disabled={!editable} onClick={() => void run("read from Paperless", () => reader.readFromPaperless(item.documentId, target))}>
                <FileSearch size={12} aria-hidden="true" /> {busy === "read from Paperless" ? "Reading…" : "Read from Paperless"}
              </button>
            )}
            {aiReadingEnabled && reading?.hasText && (
              <button type="button" className="btn btn--sm" disabled={!editable} onClick={() => void run("ask AI to read it", () => reader.readWithAi(item.documentId))}>
                <Sparkles size={12} aria-hidden="true" /> {busy === "ask AI to read it" ? "Reading…" : "Ask AI to read it"}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
