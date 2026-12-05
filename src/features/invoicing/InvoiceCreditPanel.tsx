import { useState } from "react";
import { useMutation } from "convex/react";
import { Link } from "react-router-dom";
import { HandCoins } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../convex/_generated/dataModel";
import { Field } from "../../components/ui";
import { DatePicker } from "../../components/DatePicker";
import { Money } from "../../components/Money";
import { useToast } from "../../components/Toast";
import { formatMoney, parseMoneyInput } from "../../lib/money";
import { creditApplicable } from "../../../shared/customerCredits";
import { partyKey } from "../../../shared/invoicing";
import type { InvoiceRow, InvoiceWorkspace } from "./types";

function errorText(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : "";
  return message.replace(/^.*Uncaught Error:\s*/s, "").split("\n")[0] || fallback;
}

/** Where a customer's credit opens: the customers tab, on their credit. */
export function customerCreditHref(customerKey: string) {
  return `/app/invoices/customers?credit=${encodeURIComponent(customerKey)}`;
}

/**
 * Before an invoice is sent: its customer holds credit, so say so and offer
 * to apply it first (an issued invoice), or say when it will be applied (a
 * draft, which is finalized as it is sent).
 */
export function SendCreditNote({ invoice, workspace, canWrite }: { invoice: InvoiceRow; workspace: InvoiceWorkspace; canWrite: boolean }) {
  const apply = useMutation(api.invoices.applyCustomerCredit);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const available = invoice.availableCreditCents ?? 0;
  const applicable = creditApplicable({ balanceCents: invoice.balanceCents, availableCents: available });
  if (applicable <= 0 || invoice.lifecycle === "void") return null;
  const amount = formatMoney(applicable, { currency: invoice.currency });
  const issued = invoice.lifecycle === "issued" || invoice.lifecycle === "sent";
  const applyNow = async () => {
    setBusy(true);
    setError(null);
    try {
      await apply({ id: invoice._id as Id<"invoices">, amountCents: applicable, date: workspace.today });
      toast.success("Credit applied", `${amount} of ${invoice.billToName}'s credit paid ${invoice.number}.`);
    } catch (err) {
      setError(errorText(err, "Couldn't apply the credit."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="invoice-reminders__note invoice-credit__send" role="status">
      <span>
        {invoice.billToName} has {formatMoney(available, { currency: invoice.currency })} of credit.{" "}
        {issued ? "Apply it before sending so the balance they see is right." : workspace.settings.autoApplyCredit ? `${amount} of it is applied when this invoice is finalized, before it is sent.` : "You can apply it from the invoice once it is sent."}
      </span>
      {issued && canWrite && <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void applyNow()}>{busy ? "Applying…" : `Apply ${amount}`}</button>}
      {error && <span className="field__error" role="alert">{error}</span>}
    </div>
  );
}

/**
 * Customer credit on the invoice panel. An open invoice whose customer holds
 * credit offers "Apply credit" (up to the lower of the balance and the
 * credit, as a payment of kind customer credit, reversible like any
 * payment). A draft says the credit is there and when it will be used. An
 * overpaid invoice (for instance after a credit note on a paid invoice) can
 * keep what was paid over as the customer's credit instead of a refund.
 */
export function InvoiceCreditPanel({ invoice, workspace, canWrite }: { invoice: InvoiceRow; workspace: InvoiceWorkspace; canWrite: boolean }) {
  const apply = useMutation(api.invoices.applyCustomerCredit);
  const keep = useMutation(api.invoices.keepOverpaymentAsCredit);
  const toast = useToast();
  const available = invoice.availableCreditCents ?? 0;
  const applicable = creditApplicable({ balanceCents: invoice.balanceCents, availableCents: available });
  const [amountText, setAmountText] = useState((applicable / 100).toFixed(2));
  const [date, setDate] = useState(workspace.today);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const issued = invoice.lifecycle === "issued" || invoice.lifecycle === "sent";
  const overpaidCents = issued ? -invoice.balanceCents : 0;
  const customerHref = customerCreditHref(partyKey(invoice));

  if (invoice.lifecycle === "void") return null;
  if (overpaidCents > 0) {
    const keepAsCredit = async () => {
      setBusy(true);
      setError(null);
      try {
        await keep({ id: invoice._id as Id<"invoices">, date: workspace.today });
        toast.success("Kept as customer credit", `${formatMoney(overpaidCents, { currency: invoice.currency })} is held for ${invoice.billToName} until it pays an invoice or is refunded.`);
      } catch (err) {
        setError(errorText(err, "Couldn't keep the overpayment as credit."));
      } finally {
        setBusy(false);
      }
    };
    return (
      <section className="invoice-drawer__section invoice-credit" aria-labelledby={`inv-credit-${invoice._id}`}>
        <h3 id={`inv-credit-${invoice._id}`} className="invoice-drawer__heading"><HandCoins size={14} aria-hidden="true" /> Paid more than the invoice</h3>
        <p className="muted invoice-credit__text">
          {invoice.billToName} paid <Money cents={overpaidCents} currency={invoice.currency} /> more than this invoice now asks. Keep it as their credit for a later invoice, or refund it under "Credits, write-offs and refunds".
        </p>
        {error && <p className="field__error" role="alert">{error}</p>}
        {canWrite && (
          <div className="invoice-credit__actions">
            <button type="button" className="btn btn--sm btn--accent" disabled={busy} onClick={() => void keepAsCredit()}>{busy ? "Saving…" : "Keep as credit"}</button>
          </div>
        )}
      </section>
    );
  }
  if (available <= 0 || invoice.balanceCents <= 0) return null;

  if (!issued) {
    return (
      <section className="invoice-drawer__section invoice-credit" aria-label="Customer credit">
        <p className="muted invoice-credit__text">
          <HandCoins size={14} aria-hidden="true" /> {invoice.billToName} has <Money cents={available} currency={invoice.currency} /> of credit.{" "}
          {workspace.settings.autoApplyCredit ? "It is applied to this invoice automatically when you finalize it." : "Finalize the invoice, then apply the credit here."}
        </p>
      </section>
    );
  }

  const cents = parseMoneyInput(amountText) ?? 0;
  const tooMuch = cents > applicable;
  const submit = async () => {
    if (!(cents > 0) || tooMuch) return;
    setBusy(true);
    setError(null);
    try {
      await apply({ id: invoice._id as Id<"invoices">, amountCents: cents, date });
      toast.success("Credit applied", `${formatMoney(cents, { currency: invoice.currency })} of ${invoice.billToName}'s credit paid ${invoice.number}.`);
      setAmountText(((creditApplicable({ balanceCents: invoice.balanceCents - cents, availableCents: available - cents })) / 100).toFixed(2));
    } catch (err) {
      setError(errorText(err, "Couldn't apply the credit."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="invoice-drawer__section invoice-credit" aria-labelledby={`inv-credit-${invoice._id}`}>
      <h3 id={`inv-credit-${invoice._id}`} className="invoice-drawer__heading"><HandCoins size={14} aria-hidden="true" /> Customer credit</h3>
      <p className="muted invoice-credit__text">
        {invoice.billToName} has <Money cents={available} currency={invoice.currency} /> of unused <Link to={customerHref}>credit</Link>. Using it records a payment from their credit; no money moves.
      </p>
      {canWrite && (
        <div className="invoice-credit__form">
          <Field label={`Apply (${invoice.currency})`} hint={`Up to ${formatMoney(applicable, { currency: invoice.currency })}`}>
            <input className="input" inputMode="decimal" value={amountText} onChange={(event) => setAmountText(event.target.value)} aria-invalid={tooMuch || undefined} />
          </Field>
          <Field label="Date">
            <DatePicker value={date} clearable={false} max={workspace.today} onChange={(value) => value && setDate(value)} />
          </Field>
          <div className="invoice-credit__actions">
            <button type="button" className="btn btn--sm btn--accent" disabled={busy || !(cents > 0) || tooMuch} onClick={() => void submit()}>{busy ? "Applying…" : "Apply credit"}</button>
          </div>
        </div>
      )}
      {tooMuch && <p className="field__error" role="alert">That's more than {formatMoney(applicable, { currency: invoice.currency })}, the most this invoice can take.</p>}
      {error && <p className="field__error" role="alert">{error}</p>}
    </section>
  );
}
