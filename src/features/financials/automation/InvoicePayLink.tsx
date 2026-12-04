import { useState, type ReactNode } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { CheckCircle2, CreditCard, Download, Landmark, Mail, ReceiptText } from "lucide-react";
import { api } from "@/lib/convexApi";
import { appRouteAbsoluteHref } from "@/lib/appRouteHref";
import { isLocalDataRuntime } from "@/lib/staticRuntime";
import { formatDate } from "@/lib/format";
import type { forInvoicePortable, publicPayPagePortable } from "../../../../shared/functions/onlinePayments";
import { paymentReferenceRequest } from "../../../../shared/invoicePaymentMethods";
import type { InvoiceDocumentData } from "../../invoicing/InvoiceDocument";
import { money, useFinanceOperation } from "./financeWorkflow";

type PayPage = NonNullable<Awaited<ReturnType<typeof publicPayPagePortable>>>;

const METHOD_ICON: Record<string, typeof Mail> = { e_transfer: Mail, eft: Landmark, cheque: ReceiptText };

export function InvoicePayLink({ invoiceId, canWrite }: { invoiceId: string; canWrite: boolean }) {
  const local = isLocalDataRuntime();
  const data = useQuery(api.onlinePayments.forInvoice, local ? "skip" : { invoiceId }) as Awaited<ReturnType<typeof forInvoicePortable>> | undefined;
  const create = useMutation(api.onlinePayments.createPayLink);
  const revoke = useMutation(api.onlinePayments.revokePayLink);
  const { busy, run, feedback } = useFinanceOperation();
  if (local || !data) return null;
  const link = data.link;
  const url = link && appRouteAbsoluteHref(`/pay/${link.token}`);
  return <section className="invoice-drawer__section finance-workflow" aria-labelledby="invoice-card-payment">
    <h3 id="invoice-card-payment" className="invoice-drawer__heading">Card payment link</h3>
    {data.block && <p className="muted">{data.connected ? data.block : <Link to="/app/financials/online-payments">Set up Stripe in Online payments</Link>}</p>}
    {link && url && <label>Public payment link<input readOnly value={url} onFocus={(event) => event.target.select()} /></label>}
    <div className="finance-workflow__actions">
      {canWrite && !link && !data.block && <button className="btn" disabled={busy} onClick={() => void run(() => create({ invoiceId }), "Payment link created.")}>Create payment link</button>}
      {link && url && <>
        <button className="btn" disabled={busy} onClick={() => void run(() => navigator.clipboard.writeText(url), "Payment link copied.")}>Copy payment link</button>
        <Link className="btn" to={`/pay/${link.token}`} target="_blank" rel="noreferrer">Open payment page</Link>
        {canWrite && <button className="btn" disabled={busy} onClick={() => void run(() => revoke({ id: link._id }), "Payment link revoked.")}>Revoke link</button>}
      </>}
    </div>
    {feedback}
  </section>;
}

/**
 * The public pay page a customer opens from the invoice email, mostly on a
 * phone. It leads with who is asking, the amount due and the way to pay
 * (card when online payment is on, then every way the organization takes
 * payment: e-Transfer with the message to include, EFT, cheque), then the
 * invoice itself: dates, line items, tax, total, paid and balance, and the
 * PDF. Paid and void invoices say so at the top.
 */
export function PublicInvoicePayPage() {
  const { token = "" } = useParams();
  const [params] = useSearchParams();
  const returning = params.get("paid") === "1";
  const validToken = /^[a-f0-9]{48}$/.test(token);
  const data = useQuery(api.onlinePayments.publicPayPage, validToken ? { token } : "skip") as Awaited<ReturnType<typeof publicPayPagePortable>> | undefined;
  const startCheckout = useAction(api.onlinePayments.startCheckout);
  const { busy, run, feedback } = useFinanceOperation();
  return <main className="finance-workflow__public pay-page">
    <meta name="robots" content="noindex, nofollow" />
    <meta name="referrer" content="no-referrer" />
    {!validToken || data === null ? (
      <section className="panel pay-page__card" aria-labelledby="public-invoice-title">
        <h1 id="public-invoice-title">Pay an invoice</h1>
        <p>This payment link is unavailable. Contact the organization that sent the invoice.</p>
      </section>
    ) : !data ? (
      <section className="panel pay-page__card"><p role="status">Loading invoice…</p></section>
    ) : (
      <PayPageBody data={data} returning={returning} busy={busy} feedback={feedback} onPay={() => void run(async () => {
        const result = await startCheckout({ token });
        window.location.assign(result.url);
      })} />
    )}
  </main>;
}

function PayPageBody({ data, returning, busy, feedback, onPay }: { data: PayPage; returning: boolean; busy: boolean; feedback: ReactNode; onPay: () => void }) {
  const { invoice, organization } = data;
  const [downloading, setDownloading] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const accent = /^#[0-9a-f]{3,8}$/i.test(String(organization.accentColor ?? "")) ? String(organization.accentColor) : undefined;
  const due = money(data.voided ? 0 : invoice.balanceCents, invoice.currency);
  const reference = paymentReferenceRequest(invoice.number);
  const downloadPdf = async () => {
    if (!data.document) return;
    setDownloading(true);
    setPdfError(null);
    try {
      const { downloadInvoicePdf } = await import("../../invoicing/invoicePdf");
      await downloadInvoicePdf(data.document as InvoiceDocumentData, { name: organization.name, address: organization.address, email: organization.email, registrationNumber: organization.registrationNumber, logoUrl: organization.logoUrl ?? null });
    } catch {
      setPdfError("The PDF couldn't be prepared. Try again, or contact the organization for a copy.");
    } finally {
      setDownloading(false);
    }
  };
  const status = data.voided ? "void" : data.paid ? "paid" : returning ? "processing" : invoice.paidCents > 0 ? "partial" : "open";
  return <>
    <header className="pay-page__brand" style={accent ? { borderTopColor: accent } : undefined}>
      {organization.logoUrl ? <img className="pay-page__logo" src={organization.logoUrl} alt="" /> : null}
      <div className="pay-page__org">
        <strong>{organization.name}</strong>
        {organization.email && <span className="muted">{organization.email}</span>}
      </div>
    </header>

    <section className="panel pay-page__card pay-page__due" aria-labelledby="public-invoice-title">
      <h1 id="public-invoice-title" className="pay-page__title">Invoice {invoice.number}</h1>
      {status === "void" ? (
        <p className="pay-page__status is-void" role="status">This invoice was cancelled (void). Nothing is owed on it.</p>
      ) : status === "paid" ? (
        <p className="pay-page__status is-paid" role="status"><CheckCircle2 size={18} aria-hidden="true" /> Paid in full. Thank you.</p>
      ) : (
        <>
          <p className="pay-page__label">Amount due</p>
          <p className="pay-page__amount">{due} <span className="pay-page__currency">{invoice.currency}</span></p>
          <p className="muted pay-page__when">Due {formatDate(invoice.dueDate)}{invoice.paidCents > 0 ? ` · ${money(invoice.paidCents, invoice.currency)} already paid` : ""}</p>
          {status === "processing" && <p className="pay-page__status" role="status">Waiting for payment confirmation. Contact {organization.name} if the balance stays unchanged.</p>}
          {data.testMode && <p className="notice notice--info">Card payments are in test mode.</p>}
          {data.canPay && !returning && (
            <button type="button" className="btn btn--primary pay-page__pay" style={accent ? { background: accent, borderColor: accent } : undefined} disabled={busy} onClick={onPay}>
              <CreditCard size={16} aria-hidden="true" /> {busy ? "Opening secure payment…" : `Pay ${due} by card`}
            </button>
          )}
          {data.reason && !data.paymentMethods.length && <p className="muted">{data.reason}</p>}
          {feedback}
        </>
      )}
    </section>

    {status !== "void" && status !== "paid" && (data.paymentMethods.length > 0 || data.paymentInstructions) && (
      <section className="panel pay-page__card" aria-labelledby="pay-ways">
        <h2 id="pay-ways" className="pay-page__heading">{data.canPay ? "Other ways to pay" : "How to pay"}</h2>
        <ul className="pay-page__methods">
          {data.paymentMethods.map((method) => {
            const Icon = METHOD_ICON[method.type] ?? Landmark;
            return (
              <li key={`${method.type}-${method.name}`} className="pay-page__method">
                <Icon size={16} aria-hidden="true" />
                <div>
                  <strong>{method.name}</strong>
                  <p className="pay-page__details">{method.details}</p>
                  {(method.type === "e_transfer" || method.type === "eft") && reference && <p className="pay-page__reference">Include <strong>{invoice.number}</strong> in your {method.type === "e_transfer" ? "e-Transfer message" : "payment reference"}.</p>}
                  {method.type === "cheque" && <p className="pay-page__reference">Write <strong>{invoice.number}</strong> on the memo line.</p>}
                </div>
              </li>
            );
          })}
        </ul>
        {data.paymentInstructions && <p className="pay-page__details">{data.paymentInstructions}</p>}
      </section>
    )}

    <section className="panel pay-page__card" aria-labelledby="pay-invoice-details">
      <h2 id="pay-invoice-details" className="pay-page__heading">Invoice details</h2>
      <dl className="pay-page__facts">
        <div><dt>Billed to</dt><dd>{invoice.billToName}</dd></div>
        <div><dt>Issued</dt><dd>{formatDate(invoice.issueDate)}</dd></div>
        <div><dt>Due</dt><dd>{formatDate(invoice.dueDate)}</dd></div>
        {invoice.reference && <div><dt>Reference</dt><dd>{invoice.reference}</dd></div>}
      </dl>
      <ul className="pay-page__lines" aria-label="Items">
        {invoice.lines.map((line, index) => (
          <li key={`${line.item}-${index}`}>
            <div className="pay-page__line-text">
              <span>{line.item}</span>
              {line.description && <span className="muted">{line.description}</span>}
              {line.quantity !== 1 && <span className="muted">{line.quantity} × {money(line.unitPriceCents, invoice.currency)}</span>}
            </div>
            <span className="pay-page__num">{money(line.amountCents, invoice.currency)}</span>
          </li>
        ))}
      </ul>
      <dl className="pay-page__totals">
        <div><dt>Subtotal</dt><dd>{money(invoice.subtotalCents, invoice.currency)}</dd></div>
        {invoice.discountCents > 0 && <div><dt>Discount</dt><dd>−{money(invoice.discountCents, invoice.currency)}</dd></div>}
        {invoice.shippingCents > 0 && <div><dt>Shipping</dt><dd>{money(invoice.shippingCents, invoice.currency)}</dd></div>}
        {invoice.taxes.map((tax) => <div key={`${tax.label}-${tax.ratePercent}`}><dt>{tax.label} {tax.ratePercent}%</dt><dd>{money(tax.cents, invoice.currency)}</dd></div>)}
        {invoice.withholdingCents > 0 && <div><dt>Withheld</dt><dd>−{money(invoice.withholdingCents, invoice.currency)}</dd></div>}
        <div className="is-total"><dt>Total</dt><dd>{money(invoice.totalCents, invoice.currency)}</dd></div>
        <div><dt>Paid</dt><dd>{money(invoice.paidCents, invoice.currency)}</dd></div>
        <div className="is-total"><dt>Balance</dt><dd>{money(data.voided ? 0 : invoice.balanceCents, invoice.currency)}</dd></div>
      </dl>
      {invoice.memo && <p className="pay-page__details">{invoice.memo}</p>}
      {data.document && (
        <button type="button" className="btn pay-page__download" disabled={downloading} onClick={() => void downloadPdf()}>
          <Download size={16} aria-hidden="true" /> {downloading ? "Preparing PDF…" : "Download PDF"}
        </button>
      )}
      {pdfError && <p className="field__error" role="alert">{pdfError}</p>}
    </section>
  </>;
}
