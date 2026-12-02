/**
 * Stripe webhook events for invoice payments, reduced to what Societyer
 * records (shared/functions/onlinePayments.ts). Pure: no network, no
 * database. Unknown or irrelevant events come back as "ignored" with a reason.
 *
 * - checkout.session.completed / checkout.session.async_payment_succeeded with
 *   payment_status "paid" and Societyer's invoice metadata → a payment.
 * - payout.paid / payout.failed / payout.canceled → Stripe's transfer to the bank.
 */

export const INVOICE_CHECKOUT_KIND = "societyer_invoice";

export type StripeInvoicePaymentEvent = {
  kind: "invoice_payment";
  eventId: string;
  createdISO: string;
  checkoutSessionId: string;
  paymentIntentId: string;
  amountCents: number;
  currency: string;
  societyId: string;
  invoiceId: string;
  payLinkId?: string;
};

export type StripePayoutEvent = {
  kind: "payout";
  eventId: string;
  createdISO: string;
  payoutId: string;
  amountCents: number;
  currency: string;
  arrivalDate: string;
  status: "paid" | "failed" | "canceled";
};

export type StripeIgnoredEvent = { kind: "ignored"; eventId: string; reason: string };
export type ParsedStripeEvent = StripeInvoicePaymentEvent | StripePayoutEvent | StripeIgnoredEvent;

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

function asObject(value: unknown): JsonObject | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : null;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function unixDate(value: unknown): string | undefined {
  return typeof value === "number" && Number.isFinite(value) ? new Date(value * 1000).toISOString() : undefined;
}

export function parseStripeEvent(raw: unknown): ParsedStripeEvent {
  const event = asObject(raw);
  const eventId = str(event?.id) ?? "";
  if (!event || !eventId) return { kind: "ignored", eventId, reason: "Not a Stripe event." };
  const type = str(event.type) ?? "";
  const object = asObject(asObject(event.data)?.object);
  const createdISO = unixDate(event.created) ?? new Date().toISOString();
  if (!object) return { kind: "ignored", eventId, reason: "The event has no object." };

  if (type === "checkout.session.completed" || type === "checkout.session.async_payment_succeeded") {
    const metadata = asObject(object.metadata) ?? {};
    if (str(metadata.kind) !== INVOICE_CHECKOUT_KIND) return { kind: "ignored", eventId, reason: "Not an invoice checkout." };
    if (str(object.payment_status) !== "paid") return { kind: "ignored", eventId, reason: "The payment hasn't cleared yet." };
    const checkoutSessionId = str(object.id);
    const paymentIntentId = str(object.payment_intent) ?? str(asObject(object.payment_intent)?.id);
    const societyId = str(metadata.societyId);
    const invoiceId = str(metadata.invoiceId);
    const amountCents = object.amount_total;
    const currency = str(object.currency)?.toUpperCase();
    if (!checkoutSessionId || !paymentIntentId || !societyId || !invoiceId || typeof amountCents !== "number" || !Number.isSafeInteger(amountCents) || amountCents <= 0 || !currency) {
      return { kind: "ignored", eventId, reason: "The checkout is missing its payment details." };
    }
    return { kind: "invoice_payment", eventId, createdISO, checkoutSessionId, paymentIntentId, amountCents, currency, societyId, invoiceId, ...(str(metadata.payLinkId) ? { payLinkId: str(metadata.payLinkId) } : {}) };
  }

  if (type === "payout.paid" || type === "payout.failed" || type === "payout.canceled") {
    const payoutId = str(object.id);
    const amountCents = object.amount;
    const currency = str(object.currency)?.toUpperCase();
    const arrival = unixDate(object.arrival_date);
    if (!payoutId || typeof amountCents !== "number" || !Number.isSafeInteger(amountCents) || !currency || !arrival) {
      return { kind: "ignored", eventId, reason: "The payout is missing its details." };
    }
    return { kind: "payout", eventId, createdISO, payoutId, amountCents, currency, arrivalDate: arrival.slice(0, 10), status: type === "payout.paid" ? "paid" : type === "payout.failed" ? "failed" : "canceled" };
  }
  return { kind: "ignored", eventId, reason: `Societyer doesn't use ${type || "this"} events for invoices.` };
}

/**
 * The fee Stripe kept, from a payment intent retrieved with
 * `expand[]=latest_charge.balance_transaction`. Null when it isn't there yet.
 */
export function feeFromPaymentIntent(raw: unknown, chargeCurrency?: string): { feeCents: number; netCents: number } | null {
  const intent = asObject(raw);
  const charge = asObject(intent?.latest_charge);
  const balance = asObject(charge?.balance_transaction);
  if (chargeCurrency && str(balance?.currency)?.toUpperCase() !== chargeCurrency) return null;
  const fee = balance?.fee;
  const net = balance?.net;
  if (typeof fee !== "number" || typeof net !== "number" || !Number.isSafeInteger(fee) || !Number.isSafeInteger(net) || fee < 0) return null;
  return { feeCents: fee, netCents: net };
}

/** Dr Payment processing fees / Cr Stripe clearing. */
export function feePostingLines(input: { feeCents: number; feeAccountId: string; clearingAccountId: string; label: string }) {
  return [
    { accountId: input.feeAccountId, side: "debit" as const, amountCents: input.feeCents, description: `Stripe fee: ${input.label}` },
    { accountId: input.clearingAccountId, side: "credit" as const, amountCents: input.feeCents, description: `Stripe fee: ${input.label}` },
  ];
}

/** Dr bank (the deposit's line) / Cr Stripe clearing. */
export function payoutPostingLines(input: { amountCents: number; bankAccountId: string; clearingAccountId: string; financialTransactionId: string; label: string }) {
  return [
    { accountId: input.bankAccountId, side: "debit" as const, amountCents: input.amountCents, description: input.label, financialTransactionId: input.financialTransactionId },
    { accountId: input.clearingAccountId, side: "credit" as const, amountCents: input.amountCents, description: input.label },
  ];
}

/** Bank deposits that could be this payout: same amount, within five days of arrival, not matched yet. */
export function payoutDepositCandidates<T extends { _id: string; date: string; amountCents: number; matchedKind?: string | null }>(payout: { amountCents: number; arrivalDate: string }, transactions: readonly T[]): T[] {
  const day = 86_400_000;
  const arrival = Date.parse(`${payout.arrivalDate}T00:00:00Z`);
  return transactions
    .filter((txn) => txn.amountCents === payout.amountCents && !txn.matchedKind && Math.abs(Date.parse(`${txn.date}T00:00:00Z`) - arrival) <= 5 * day)
    .sort((a, b) => Math.abs(Date.parse(`${a.date}T00:00:00Z`) - arrival) - Math.abs(Date.parse(`${b.date}T00:00:00Z`) - arrival));
}
