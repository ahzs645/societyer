import { cleanInvoicePaymentMethods, type InvoiceReceivingMethod } from "../../../shared/invoicePaymentMethods";
import { InvoicePaymentMethodFields } from "./InvoicePaymentMethodFields";
import { useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@/lib/convexApi";
import { Drawer, Field } from "../../components/ui";
import { Select } from "../../components/Select";
import { useToast } from "../../components/Toast";
import { INVOICE_TERMS, INVOICE_TERMS_LABEL, formatInvoiceNumber, normalizeInvoicePrefix } from "../../../shared/invoicing";
import type { InvoiceSettings } from "./types";
import { Checkbox } from "../../components/Controls";
import { DEFAULT_REMINDER_OFFSETS, cleanReminderOffsets, reminderOffsetLabel } from "../../../shared/invoiceReminders";

export type SavedInvoicePaymentMethods = { methods: InvoiceReceivingMethod[]; defaultIds: string[]; addedIds: string[]; instructions: string };
type Props = { open: boolean; onClose: () => void; settings: InvoiceSettings; societyId: string; canWrite: boolean; paymentsOnly?: boolean; onPaymentMethodsSaved?: (result: SavedInvoicePaymentMethods) => void };

/** Numbering, default terms and the payment instructions printed on every invoice. */
export function InvoiceSettingsDrawer({ open, onClose, settings, societyId, canWrite, paymentsOnly = false, onPaymentMethodsSaved }: Props) {
  const save = useMutation(api.invoices.saveSettings);
  const toast = useToast();
  const [prefix, setPrefix] = useState(settings.prefix);
  const [nextNumber, setNextNumber] = useState(String(settings.nextNumber));
  const [defaultTerms, setDefaultTerms] = useState(settings.defaultTerms);
  const [paymentInstructions, setPaymentInstructions] = useState(settings.paymentInstructions ?? "");
  const [defaultMemo, setDefaultMemo] = useState(settings.defaultMemo ?? "");
  const [replyToEmail, setReplyToEmail] = useState(settings.replyToEmail ?? "");
  const [paymentMethods, setPaymentMethods] = useState(settings.paymentMethods ?? []);
  const [defaultPaymentMethodIds, setDefaultPaymentMethodIds] = useState(settings.defaultPaymentMethodIds ?? []);
  const [originalMethodIds] = useState(() => new Set((settings.paymentMethods ?? []).map((method) => method.id)));
  const [askPaymentReference, setAskPaymentReference] = useState(settings.askPaymentReference !== false);
  const [autoRemindersDefault, setAutoRemindersDefault] = useState(settings.autoRemindersDefault === true);
  const [autoApplyCredit, setAutoApplyCredit] = useState(settings.autoApplyCredit === true);
  const [reminderOffsets, setReminderOffsets] = useState<number[]>(settings.reminderOffsets ?? [...DEFAULT_REMINDER_OFFSETS]);
  const [newOffset, setNewOffset] = useState({ days: "", when: "after" as "before" | "after" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const addOffset = () => {
    const days = Number(newOffset.days);
    if (!Number.isInteger(days) || days < 0) return setError("Enter a whole number of days.");
    try {
      setReminderOffsets(cleanReminderOffsets([...reminderOffsets, newOffset.when === "before" ? -days : days]));
      setNewOffset({ days: "", when: newOffset.when });
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Check the reminder days.");
    }
  };

  const submit = async () => {
    if (!canWrite || busy) return;
    setBusy(true);
    try {
      const methods = cleanInvoicePaymentMethods(paymentMethods);
      const instructions = paymentInstructions.trim().slice(0, 2000);
      await save({
        societyId: societyId as any,
        prefix: paymentsOnly ? settings.prefix : prefix,
        nextNumber: paymentsOnly ? settings.nextNumber : Number(nextNumber),
        defaultTerms: paymentsOnly ? settings.defaultTerms : defaultTerms,
        paymentMethods: methods, defaultPaymentMethodIds,
        paymentInstructions: instructions || undefined,
        defaultMemo: (paymentsOnly ? settings.defaultMemo : defaultMemo) || undefined,
        replyToEmail: (paymentsOnly ? settings.replyToEmail : replyToEmail) || undefined,
        ...(paymentsOnly ? {} : { askPaymentReference, autoRemindersDefault, reminderOffsets: cleanReminderOffsets(reminderOffsets), autoApplyCredit }),
      });
      onPaymentMethodsSaved?.({ methods, defaultIds: defaultPaymentMethodIds, addedIds: methods.filter((method) => !originalMethodIds.has(method.id)).map((method) => method.id), instructions });
      toast.success(paymentsOnly ? "Payment methods saved" : "Invoice settings saved");
      onClose();
    } catch (err: any) {
      setError(err?.message ?? "Could not save the settings.");
    } finally { setBusy(false); }
  };

  const preview = formatInvoiceNumber(normalizeInvoicePrefix(prefix), Number(nextNumber) || 1);
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={paymentsOnly ? "Payment methods" : "Invoice settings"}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn--accent" disabled={!canWrite || busy} onClick={() => void submit()}>{busy ? "Saving…" : paymentsOnly ? "Save payment methods" : "Save"}</button>
        </>
      }
    >
      {error && <p className="field__error" role="alert">{error}</p>}
      {!paymentsOnly && <><div className="invoice-settings__row">
        <Field label="Number prefix">
          <input className="input" value={prefix} maxLength={12} onChange={(e) => setPrefix(e.target.value)} />
        </Field>
        <Field label="Next number" hint={`Next invoice: ${preview}`}>
          <input className="input num" inputMode="numeric" value={nextNumber} onChange={(e) => setNextNumber(e.target.value.replace(/\D/g, ""))} />
        </Field>
      </div>
      <Field label="Default terms">
        <Select value={defaultTerms} onChange={setDefaultTerms} options={INVOICE_TERMS.filter((t) => t !== "custom").map((t) => ({ value: t, label: INVOICE_TERMS_LABEL[t] }))} />
      </Field>
      </>}
      <InvoicePaymentMethodFields methods={paymentMethods} defaults={defaultPaymentMethodIds} disabled={!canWrite || busy} onChange={(methods, defaults) => { setPaymentMethods(methods); setDefaultPaymentMethodIds(defaults); }} />
      <Field label="Payment instructions" hint="Additional instructions copied onto new invoices alongside their selected payment methods.">
        <textarea className="input textarea" rows={4} maxLength={2000} value={paymentInstructions} onChange={(e) => setPaymentInstructions(e.target.value)} />
      </Field>
      {!paymentsOnly && <Checkbox checked={askPaymentReference} disabled={!canWrite || busy} onChange={setAskPaymentReference} label="Ask payers to quote the invoice number" hint="New invoices end their payment details with “Please include INV-0042 in your e-Transfer message or payment reference”, which helps match deposits." />}
      {!paymentsOnly && <><Field label="Default memo" hint="Pre-filled on new invoices; you can change it per invoice.">
        <textarea className="input textarea" rows={2} value={defaultMemo} onChange={(e) => setDefaultMemo(e.target.value)} />
      </Field>
      <Field label="Reply-to email" hint="Used on invoice and reminder emails drafted in the Outbox.">
        <input className="input" type="email" value={replyToEmail} onChange={(e) => setReplyToEmail(e.target.value)} />
      </Field>
      <fieldset className="invoice-settings__reminders">
        <legend>Reminders</legend>
        <Checkbox checked={autoRemindersDefault} disabled={!canWrite || busy} onChange={setAutoRemindersDefault} label="Send reminders automatically on new invoices" hint="Each invoice can still turn them off. Reminders are emailed only when a sender is set up under Automation." />
        {reminderOffsets.length ? (
          <ul className="invoice-settings__offsets">
            {reminderOffsets.map((offset) => (
              <li key={offset}>
                <span>{reminderOffsetLabel(offset)}</span>
                <button type="button" className="btn btn--sm btn--ghost" disabled={!canWrite || busy} onClick={() => setReminderOffsets(reminderOffsets.filter((value) => value !== offset))} aria-label={`Remove the reminder ${reminderOffsetLabel(offset).toLowerCase()}`}>Remove</button>
              </li>
            ))}
          </ul>
        ) : <p className="muted">No reminders are sent. Add a day below.</p>}
        <div className="invoice-settings__offset-add">
          <input className="input num" inputMode="numeric" aria-label="Days" placeholder="Days" value={newOffset.days} disabled={!canWrite || busy} onChange={(e) => setNewOffset({ ...newOffset, days: e.target.value.replace(/\D/g, "") })} />
          <Select value={newOffset.when} disabled={!canWrite || busy} onChange={(when) => setNewOffset({ ...newOffset, when: when === "before" ? "before" : "after" })} options={[{ value: "before", label: "before the due date" }, { value: "after", label: "after the due date" }]} aria-label="Before or after the due date" />
          <button type="button" className="btn btn--sm" disabled={!canWrite || busy || !newOffset.days} onClick={addOffset}>Add</button>
        </div>
      </fieldset>
      <fieldset className="invoice-settings__reminders">
        <legend>Customer credit</legend>
        <Checkbox checked={autoApplyCredit} disabled={!canWrite || busy} onChange={setAutoApplyCredit} label="Apply available credit to new invoices" hint="When an invoice is finalized (including recurring and dues invoices), any credit its customer holds pays it, up to its balance. Off: you apply credit from the invoice yourself." />
      </fieldset></>}
    </Drawer>
  );
}
