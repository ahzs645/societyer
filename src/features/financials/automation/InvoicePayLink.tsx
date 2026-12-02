import { useAction, useMutation, useQuery } from "convex/react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api } from "@/lib/convexApi";
import { appRouteAbsoluteHref } from "@/lib/appRouteHref";
import { isLocalDataRuntime } from "@/lib/staticRuntime";
import type { forInvoicePortable, publicPayPagePortable } from "../../../../shared/functions/onlinePayments";
import { money, useFinanceOperation } from "./financeWorkflow";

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

export function PublicInvoicePayPage() {
  const { token = "" } = useParams();
  const [params] = useSearchParams();
  const returning = params.get("paid") === "1";
  const validToken = /^[a-f0-9]{48}$/.test(token);
  const data = useQuery(api.onlinePayments.publicPayPage, validToken ? { token } : "skip") as Awaited<ReturnType<typeof publicPayPagePortable>> | undefined;
  const startCheckout = useAction(api.onlinePayments.startCheckout);
  const { busy, run, feedback } = useFinanceOperation();
  const invoice = data?.invoice;
  return <main className="finance-workflow__public">
    <meta name="robots" content="noindex, nofollow" />
    <meta name="referrer" content="no-referrer" />
    <section className="panel finance-workflow" aria-labelledby="public-invoice-title">
      <h1 id="public-invoice-title">{invoice ? `Invoice ${invoice.number}` : "Pay an invoice"}</h1>
      {!validToken || data === null ? <p>This payment link is unavailable. Contact the organization that sent the invoice.</p> : !data || !invoice ? <p role="status">Loading invoice…</p> : <>
        <p>{data.organizationName}</p>
        {data.testMode && <p className="notice notice--info">Stripe test mode</p>}
        <dl className="record-kv">
          <div><dt>Billed to</dt><dd>{invoice.billToName}</dd></div>
          <div><dt>Due date</dt><dd>{invoice.dueDate}</dd></div>
          <div><dt>Invoice total</dt><dd>{money(invoice.totalCents, invoice.currency)}</dd></div>
          <div><dt>Paid</dt><dd>{money(invoice.paidCents, invoice.currency)}</dd></div>
          <div><dt>Balance due</dt><dd><strong>{money(invoice.balanceCents, invoice.currency)} {invoice.currency}</strong></dd></div>
        </dl>
        {data.paid ? <p role="status">This invoice is paid.</p> : returning ? <p role="status">Waiting for payment confirmation. Contact {data.organizationName} if the balance stays unchanged.</p> : data.reason && <p>{data.reason}</p>}
        {data.canPay && !returning && <div className="finance-workflow__actions">
          <button className="btn btn--primary" disabled={busy} onClick={() => void run(async () => {
            const result = await startCheckout({ token });
            window.location.assign(result.url);
          })}>{busy ? "Opening Stripe…" : "Pay by card"}</button>
        </div>}
        {feedback}
      </>}
    </section>
  </main>;
}
