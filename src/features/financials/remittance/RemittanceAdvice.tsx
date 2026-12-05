import { useEffect, useState } from "react";
import { useConvex, useQuery } from "convex/react";
import { Download, Mail, Send } from "lucide-react";
import { api } from "@/lib/convexApi";
import { useSociety } from "@/hooks/useSociety";
import { usePermissionedMutation } from "@/hooks/usePermissionedMutation";
import { Field } from "@/components/ui";
import { Modal } from "@/components/Modal";
import { Money } from "@/components/Money";
import { StatusPill, type StatusMeaning } from "@/components/StatusPill";
import { useToast } from "@/components/Toast";
import { formatDate, formatDateTime, pluralize } from "@/lib/format";
import { onRemittanceOffer, type RemittanceOffer } from "./remittanceEvents";
import type { BrandedReportData } from "../../../../shared/brandedReportTypes";
import type { BrandedReportPdfProps } from "../reports/BrandedReportPdfDocument";

type AdviceView = {
  _id: string;
  payeeName: string;
  payeeKind: string;
  paymentDate: string;
  methodLabel: string;
  reference?: string;
  totalCents: number;
  currency: string;
  lines: Array<{ label: string; number?: string; amountCents: number }>;
  status: "offered" | "queued" | "sent" | "drafted" | "skipped";
  suggestedTo?: string;
  deliveries: Array<{ to: string; atISO: string; byName: string; channel: string }>;
  report: BrandedReportData;
  fileName: string;
};
type AdviceData = { canWrite: boolean; sender: { ready: boolean; hint: string | null }; advices: AdviceView[] };

const STATUS_LABEL: Record<AdviceView["status"], string> = { offered: "Not sent", queued: "Sending", sent: "Sent", drafted: "In the Outbox", skipped: "Not sent" };
const STATUS_MEANING: Record<AdviceView["status"], StatusMeaning> = { offered: "draft", queued: "waiting", sent: "paid", drafted: "open", skipped: "void" };

function errorText(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  return message.replace(/^.*Uncaught Error:\s*/s, "").split("\n")[0] || "Try again.";
}

/** Download an advice's PDF, laid out like the organization's other documents. */
function useDownloadAdvice() {
  const client = useConvex();
  const society = useSociety();
  const toast = useToast();
  return async (advice: AdviceView) => {
    if (!society) return;
    try {
      const branding = await client.query(api.invoices.documentTemplates, { societyId: society._id }) as { organization: BrandedReportPdfProps["organization"]; selectedTemplate?: { config?: BrandedReportPdfProps["template"] } };
      const { downloadBrandedReportPdf } = await import("../reports/reportPdf");
      await downloadBrandedReportPdf({ report: advice.report, organization: branding.organization, template: branding.selectedTemplate?.config, includeGraphs: false }, advice.fileName);
    } catch (error) {
      toast.error("Couldn't make the PDF", errorText(error));
    }
  };
}

/** One advice: who, how much, its status and sends, an address to send to, Send and Download. */
function AdviceRow({ advice, canWrite, senderReady, compact = false }: { advice: AdviceView; canWrite: boolean; senderReady: boolean; compact?: boolean }) {
  const send = usePermissionedMutation(api.remittanceAdvice.send, canWrite);
  const skip = usePermissionedMutation(api.remittanceAdvice.skip, canWrite);
  const download = useDownloadAdvice();
  const toast = useToast();
  const [to, setTo] = useState(advice.suggestedTo ?? "");
  const [editing, setEditing] = useState(advice.status === "offered" && !compact);
  const [busy, setBusy] = useState(false);
  useEffect(() => setTo(advice.suggestedTo ?? ""), [advice._id, advice.suggestedTo]);
  const last = advice.deliveries.at(-1);
  const submit = async () => {
    setBusy(true);
    try {
      const result = await send({ id: advice._id, to: to.trim() }) as { status: string };
      toast.success(result.status === "drafted" ? "Remittance advice drafted in the Outbox" : "Remittance advice sent", result.status === "drafted" ? "No sender is set up, so it waits in the Outbox. Download the PDF and attach it before sending." : `To ${to.trim()}, with the PDF attached.`);
      setEditing(false);
    } catch (error) {
      toast.error("Couldn't send the remittance advice", errorText(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="remittance-advice">
      <div className="remittance-advice__head">
        <span className="remittance-advice__payee">{advice.payeeName}</span>
        <Money cents={advice.totalCents} currency={advice.currency} />
        <StatusPill meaning={STATUS_MEANING[advice.status]}>{STATUS_LABEL[advice.status]}</StatusPill>
      </div>
      <div className="remittance-advice__meta muted">
        {formatDate(advice.paymentDate)} · {advice.methodLabel}{advice.reference ? ` ${advice.reference}` : ""} · {pluralize(advice.lines.length, advice.payeeKind === "claimant" ? "item" : "bill")}
      </div>
      {last && <div className="remittance-advice__meta muted">{last.channel === "outbox" ? "Drafted in the Outbox" : "Emailed"} to {last.to} by {last.byName}, {formatDateTime(last.atISO)}{advice.deliveries.length > 1 ? ` (${advice.deliveries.length} times)` : ""}</div>}
      {editing && canWrite && (
        <div className="remittance-advice__send">
          <Field label="Send to">
            <input className="input" type="email" inputMode="email" value={to} onChange={(event) => setTo(event.target.value)} placeholder="payee@example.com" />
          </Field>
          {!senderReady && <p className="muted remittance-advice__hint">No sender is set up, so it's drafted in the Outbox for you to send.</p>}
        </div>
      )}
      <div className="remittance-advice__actions">
        {canWrite && (editing
          ? <button type="button" className="btn btn--sm btn--accent" disabled={busy || !to.trim()} onClick={() => void submit()}><Send size={12} aria-hidden="true" /> {senderReady ? "Send" : "Draft in the Outbox"}</button>
          : <button type="button" className="btn btn--sm" disabled={busy} onClick={() => setEditing(true)}><Mail size={12} aria-hidden="true" /> {advice.deliveries.length ? "Send again" : "Send"}</button>)}
        <button type="button" className="btn btn--sm btn--ghost" onClick={() => void download(advice)}><Download size={12} aria-hidden="true" /> PDF</button>
        {canWrite && advice.status === "offered" && editing && !compact && <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => void skip({ id: advice._id }).then(() => setEditing(false))}>Not this time</button>}
      </div>
    </li>
  );
}

/**
 * The remittance advice sent for a bill's payments, a claim or a batch: each
 * with its status, where and when it went and by whom, Send (again) and the PDF.
 */
export function RemittanceAdviceList({ billId, expenseReportId, batchId }: { billId?: string; expenseReportId?: string; batchId?: string }) {
  const data = useQuery(api.remittanceAdvice.forRecord, billId ? { billId } : expenseReportId ? { expenseReportId } : batchId ? { batchId } : "skip") as AdviceData | undefined;
  if (!data || !data.advices.length) return null;
  return (
    <div className="remittance-list">
      <h4 className="remittance-list__title">Remittance advice</h4>
      <ul className="remittance-list__items">
        {data.advices.map((advice) => <AdviceRow key={advice._id} advice={advice} canWrite={data.canWrite} senderReady={data.sender.ready} compact />)}
      </ul>
    </div>
  );
}

/**
 * Mounted once on each page that records payments: when a payment's advice
 * is offered ("ask each time"), asks whether to send it, with the address
 * ready to change; says when one went automatically.
 */
export function RemittancePromptHost() {
  const [offers, setOffers] = useState<RemittanceOffer[]>([]);
  const toast = useToast();
  useEffect(() => onRemittanceOffer((next) => {
    const asked = next.filter((offer) => offer.status === "offered");
    const automatic = next.filter((offer) => offer.status === "queued" || offer.status === "drafted");
    if (automatic.length) toast.info(automatic.length === 1 ? `Remittance advice ${automatic[0].status === "drafted" ? "drafted in the Outbox" : "sent"} to ${automatic[0].payeeName}` : `${automatic.length} remittance advices sent`, automatic.length === 1 && automatic[0].to ? `To ${automatic[0].to}.` : undefined);
    if (asked.length) setOffers(asked);
  }), [toast]);
  if (!offers.length) return null;
  return <RemittancePrompt ids={offers.map((offer) => offer.id)} onClose={() => setOffers([])} />;
}

function RemittancePrompt({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const data = useQuery(api.remittanceAdvice.get, { ids }) as AdviceData | undefined;
  const offered = (data?.advices ?? []).filter((advice) => advice.status === "offered");
  const done = data && !offered.length;
  return (
    <Modal open onClose={onClose} title={ids.length === 1 ? "Send a remittance advice?" : `Send ${ids.length} remittance advices?`} footer={<button type="button" className="btn" onClick={onClose}>{done ? "Done" : "Not now"}</button>}>
      <p className="muted">
        Tell {ids.length === 1 ? "the payee" : "each payee"} what was paid: the date, how, the reference and each bill or item, with a PDF. You can send it later from the payment.
      </p>
      {data === undefined ? <p className="muted">Loading…</p> : (
        <ul className="remittance-list__items">
          {data.advices.map((advice) => <AdviceRow key={advice._id} advice={advice} canWrite={data.canWrite} senderReady={data.sender.ready} />)}
        </ul>
      )}
    </Modal>
  );
}
