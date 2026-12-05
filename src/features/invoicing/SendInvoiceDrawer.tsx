import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "convex/react";
import { FileText, Send } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../convex/_generated/dataModel";
import { Drawer, Field } from "../../components/ui";
import { DatePicker } from "../../components/DatePicker";
import { useToast } from "../../components/Toast";
import { usePermissionedMutation } from "../../hooks/usePermissionedMutation";
import { formatDate } from "../../lib/format";
import { cleanCcEmails } from "../../../shared/invoiceReminders";
import type { ReminderSlot } from "../../../shared/invoiceReminders";
import { useDeliveryRunner } from "./useDeliveryRunner";

type SendDraft = { sender: { ready: boolean; hint: string | null; fromEmail?: string }; today: string; to: string; cc: string[]; subject: string; message: string };
type ReminderPlan = { enabled: boolean; slots: ReminderSlot[] };

/**
 * The review step before an invoice is emailed: recipient, CC, subject,
 * message, the PDF that goes with it, and the reminder schedule. "Send now"
 * finalizes a draft and emails it; "Schedule send" emails it on a chosen
 * date. Either way the invoice is recorded as sent only when the email
 * provider accepts the message.
 */
export function SendInvoiceDrawer({ open, invoiceId, invoiceNumber, societyId, canWrite, onClose, onPreviewPdf, onSent, creditNote }: {
  open: boolean;
  invoiceId: string;
  invoiceNumber: string;
  societyId: string;
  canWrite: boolean;
  onClose: () => void;
  onPreviewPdf?: () => void;
  onSent?: () => void;
  /** The customer holds credit: said, and offered, before sending (InvoiceCreditPanel's SendCreditNote). */
  creditNote?: ReactNode;
}) {
  const draft = useQuery(api.invoices.sendDraft, open ? { id: invoiceId as Id<"invoices"> } : "skip") as SendDraft | undefined;
  const plan = useQuery(api.invoices.reminderPlan, open ? { id: invoiceId as Id<"invoices"> } : "skip") as ReminderPlan | undefined;
  const send = usePermissionedMutation(api.invoices.send, canWrite);
  const { runDue } = useDeliveryRunner(societyId, canWrite);
  const toast = useToast();
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [when, setWhen] = useState<"now" | "later">("now");
  const [date, setDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);

  useEffect(() => {
    if (!draft || loadedFor === invoiceId) return;
    setTo(draft.to);
    setCc(draft.cc.join(", "));
    setSubject(draft.subject);
    setMessage(draft.message);
    setDate(draft.today);
    setLoadedFor(invoiceId);
  }, [draft, invoiceId, loadedFor]);

  const submit = async () => {
    setError(null);
    let ccList: string[];
    try {
      ccList = cleanCcEmails(cc);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Check the CC addresses.");
      return;
    }
    if (!to.trim()) return setError("Add the customer's email address.");
    if (when === "later" && !date) return setError("Choose the date to send.");
    setBusy(true);
    try {
      const result = await send({ id: invoiceId as Id<"invoices">, to: to.trim(), cc: ccList, subject, message, ...(when === "later" ? { sendDate: date } : {}) }) as { now: boolean; sendDate: string };
      if (result.now) {
        // Deliver right away rather than waiting for the next scheduled check.
        const delivered = await runDue().catch(() => null);
        toast.success(
          delivered && delivered.accepted > 0 ? `${invoiceNumber} sent` : `${invoiceNumber} is on its way`,
          delivered && delivered.accepted > 0 ? "The email provider accepted it; it's recorded as sent." : "It's recorded as sent once the email provider accepts it. Check Invoices › Setup › Automation for its delivery.",
        );
      } else {
        toast.success(`${invoiceNumber} scheduled`, `It will be emailed on ${formatDate(result.sendDate)} at 9:00.`);
      }
      onSent?.();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message.replace(/^.*Uncaught Error:\s*/s, "").split("\n")[0] : "Couldn't send the invoice.");
    } finally {
      setBusy(false);
    }
  };

  const senderHint = draft && !draft.sender.ready ? draft.sender.hint : null;
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={`Send ${invoiceNumber}`}
      footer={
        <div className="send-invoice__footer">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn btn--accent" onClick={() => void submit()} disabled={busy || !draft || Boolean(senderHint) || !canWrite}>
            <Send size={14} aria-hidden="true" /> {busy ? "Sending…" : when === "now" ? "Finalize and send" : "Schedule send"}
          </button>
        </div>
      }
    >
      {!draft ? <p className="muted">Loading…</p> : (
        <div className="form-stack send-invoice">
          {senderHint && <p className="invoice-reminders__note" role="status">{senderHint}</p>}
          {creditNote}
          {draft.sender.fromEmail && <p className="muted">From {draft.sender.fromEmail}</p>}
          <Field label="To"><input className="input" type="email" inputMode="email" autoComplete="off" value={to} onChange={(event) => setTo(event.target.value)} /></Field>
          <Field label="CC" hint="Separate addresses with commas. They also get reminders."><input className="input" inputMode="email" autoComplete="off" value={cc} onChange={(event) => setCc(event.target.value)} /></Field>
          <Field label="Subject"><input className="input" value={subject} onChange={(event) => setSubject(event.target.value)} /></Field>
          <Field label="Message"><textarea className="input textarea" rows={7} value={message} onChange={(event) => setMessage(event.target.value)} /></Field>
          <div className="send-invoice__attachment">
            <FileText size={16} aria-hidden="true" />
            <span>{invoiceNumber}.pdf <span className="muted">· attached</span></span>
            {onPreviewPdf && <button type="button" className="btn btn--sm btn--ghost" onClick={onPreviewPdf}>Preview PDF</button>}
          </div>
          {plan?.enabled && (
            <div className="send-invoice__reminders">
              <strong>Reminders</strong>
              <span className="muted">{plan.slots.length ? plan.slots.map((slot) => formatDate(slot.date)).join(" · ") : "No reminder days are set."}</span>
            </div>
          )}
          <fieldset className="send-invoice__when">
            <legend>When</legend>
            <label className="send-invoice__choice"><input type="radio" name="send-when" checked={when === "now"} onChange={() => setWhen("now")} /> Send now</label>
            <label className="send-invoice__choice"><input type="radio" name="send-when" checked={when === "later"} onChange={() => setWhen("later")} /> Schedule send</label>
            {when === "later" && (
              <Field label="Send on" hint="It goes out at 9:00 in your time zone.">
                <DatePicker value={date} onChange={(value) => setDate(value ?? "")} min={draft.today} clearable={false} sheetTitle="Send on" />
              </Field>
            )}
          </fieldset>
          <p className="muted">A draft is finalized first. The invoice is recorded as sent when the email provider accepts the message.</p>
          {error && <p className="field__error" role="alert">{error}</p>}
        </div>
      )}
    </Drawer>
  );
}
