// Billing adapter — Stripe in live mode, simulated subscriptions otherwise.
import { providers } from "./env";

export type CheckoutSession = {
  provider: "stripe" | "demo";
  id: string;
  url: string;
  expiresAtISO: string;
};

export async function createCheckoutSession(args: {
  priceCents: number;
  currency: string;
  interval: "month" | "year" | "one_time";
  successUrl: string;
  cancelUrl: string;
  email: string;
  priceId?: string;
  metadata?: Record<string, string>;
  demo?: boolean;
}): Promise<CheckoutSession> {
  const p = providers.billing();
  const id = `cs_${Math.random().toString(36).slice(2, 10)}`;
  const expiresAtISO = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  if (args.demo === true) {
    // Demo returns a deep-link the browser treats as "click-through and we're
    // done" — the Checkout page itself emulates the hosted-checkout UX.
    const meta = args.metadata ? `&meta=${encodeURIComponent(JSON.stringify(args.metadata))}` : "";
    return {
      provider: "demo",
      id,
      url: `#demo-checkout?amount=${args.priceCents}&currency=${args.currency}&email=${encodeURIComponent(args.email)}&interval=${args.interval}${meta}`,
      expiresAtISO,
    };
  }

  if (p.id === "demo") throw new Error("Membership checkout requires configured STRIPE_SECRET_KEY. Simulation is available only in an explicit demo workspace.");

  const secretKey = (globalThis as any)?.process?.env?.STRIPE_SECRET_KEY;
  if (!secretKey) {
    throw new Error("Live Stripe checkout requires STRIPE_SECRET_KEY.");
  }

  const body = new URLSearchParams();
  body.set("mode", args.interval === "one_time" ? "payment" : "subscription");
  body.set("success_url", args.successUrl);
  body.set("cancel_url", args.cancelUrl);
  body.set("customer_email", args.email);
  body.set("line_items[0][quantity]", "1");

  if (args.priceId) {
    body.set("line_items[0][price]", args.priceId);
  } else {
    body.set("line_items[0][price_data][currency]", args.currency.toLowerCase());
    body.set("line_items[0][price_data][unit_amount]", String(args.priceCents));
    if (args.interval !== "one_time") {
      body.set("line_items[0][price_data][recurring][interval]", args.interval);
    }
    body.set("line_items[0][price_data][product_data][name]", "Society membership");
  }

  for (const [key, value] of Object.entries(args.metadata ?? {})) {
    body.set(`metadata[${key}]`, value);
    if (args.interval !== "one_time") {
      body.set(`subscription_data[metadata][${key}]`, value);
    } else {
      body.set(`payment_intent_data[metadata][${key}]`, value);
    }
  }

  const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });

  if (!response.ok) {
    throw new Error(`Stripe checkout failed with status ${response.status}.`);
  }

  const data = await response.json().catch(() => ({}));
  if (typeof (data as any)?.id !== "string" || typeof (data as any)?.url !== "string" || !String((data as any).url).startsWith("https://checkout.stripe.com/")) {
    throw new Error("Stripe checkout did not return a hosted URL.");
  }

  return {
    provider: "stripe" as const,
    id: String((data as any).id),
    url: String((data as any).url),
    expiresAtISO:
      typeof (data as any).expires_at === "number"
        ? new Date((data as any).expires_at * 1000).toISOString()
        : expiresAtISO,
  };
}

export type BillingEvent =
  | { type: "subscription.activated"; email: string; subscriptionId: string; amountCents: number }
  | { type: "subscription.canceled"; subscriptionId: string }
  | { type: "invoice.paid"; subscriptionId: string; amountCents: number };

export function simulateWebhookFromCheckout(args: {
  email: string;
  priceCents: number;
  interval: "month" | "year" | "one_time";
}): BillingEvent {
  const subscriptionId = `sub_demo_${Math.random().toString(36).slice(2, 10)}`;
  return {
    type: "subscription.activated",
    email: args.email,
    subscriptionId,
    amountCents: args.priceCents,
  };
}

/* ------------------------------------------------------------------
 * Invoice payments through the workspace's own Stripe account
 * (convex/onlinePayments.ts). The key comes from the workspace's access
 * vault, never from the deployment environment.
 * ---------------------------------------------------------------- */

type StripeJson = { [key: string]: unknown };

async function stripeRequest(secretKey: string, path: string, init: { method: "GET" | "POST"; body?: URLSearchParams; idempotencyKey?: string }): Promise<StripeJson> {
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: init.method,
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Bearer ${secretKey}`,
      ...(init.body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      ...(init.idempotencyKey ? { "Idempotency-Key": init.idempotencyKey } : {}),
    },
    ...(init.body ? { body: init.body } : {}),
  });
  if (!response.ok) throw new Error(`Stripe answered with status ${response.status}.`);
  const data: unknown = await response.json().catch(() => null);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Stripe returned an unreadable answer.");
  return data as StripeJson;
}

/** A one-time Checkout Session for an invoice's balance, in the workspace's Stripe account. */
export async function createInvoiceCheckoutSession(args: {
  secretKey: string;
  amountCents: number;
  currency: string;
  description: string;
  successUrl: string;
  cancelUrl: string;
  email?: string;
  metadata: Record<string, string>;
  idempotencyKey: string;
}): Promise<CheckoutSession> {
  if (!Number.isSafeInteger(args.amountCents) || args.amountCents < 50) throw new Error("The amount is too small to pay by card.");
  const body = new URLSearchParams();
  body.set("mode", "payment");
  body.set("payment_method_types[0]", "card");
  body.set("success_url", args.successUrl);
  body.set("cancel_url", args.cancelUrl);
  if (args.email) body.set("customer_email", args.email);
  body.set("line_items[0][quantity]", "1");
  body.set("line_items[0][price_data][currency]", args.currency.toLowerCase());
  body.set("line_items[0][price_data][unit_amount]", String(args.amountCents));
  body.set("line_items[0][price_data][product_data][name]", args.description.slice(0, 250));
  for (const [key, value] of Object.entries(args.metadata)) {
    body.set(`metadata[${key}]`, value);
    body.set(`payment_intent_data[metadata][${key}]`, value);
  }
  const data = await stripeRequest(args.secretKey, "checkout/sessions", { method: "POST", body, idempotencyKey: args.idempotencyKey });
  const id = data.id;
  const url = data.url;
  if (typeof id !== "string" || typeof url !== "string" || !url.startsWith("https://checkout.stripe.com/")) throw new Error("Stripe checkout did not return a hosted URL.");
  const expires = data.expires_at;
  return {
    provider: "stripe",
    id,
    url,
    expiresAtISO: typeof expires === "number" ? new Date(expires * 1000).toISOString() : new Date(Date.now() + 30 * 60 * 1000).toISOString(),
  };
}

/** The payment intent with its balance transaction, for the fee Stripe kept. */
export async function retrievePaymentIntentWithFee(args: { secretKey: string; paymentIntentId: string }): Promise<StripeJson> {
  if (!/^pi_[A-Za-z0-9]+$/.test(args.paymentIntentId)) throw new Error("Not a payment intent id.");
  return stripeRequest(args.secretKey, `payment_intents/${args.paymentIntentId}?expand[]=latest_charge.balance_transaction`, { method: "GET" });
}
