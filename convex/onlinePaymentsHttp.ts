/**
 * Stripe webhooks for invoice card payments, one address per workspace
 * connection: POST /stripe/workspace-webhook/<connection id>.
 *
 * The signature is checked with that connection's own signing secret (from
 * the access vault). For a completed checkout the fee is looked up on the
 * payment intent with the connection's key; if Stripe can't be reached the
 * payment is still recorded and the fee shows up in the payout difference.
 * The event is applied once (convex/onlinePayments.ts `_applyEvent`); Stripe
 * retries anything that didn't answer 2xx, and retries change nothing.
 */
import type { HttpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { retrievePaymentIntentWithFee } from "./providers/billing";
import { feeFromPaymentIntent, parseStripeEvent } from "../shared/stripeInvoiceEvents";

const PREFIX = "/stripe/workspace-webhook/";
const MAX_BODY = 256 * 1024;

type VerifySignature = (body: string, signatureHeader: string | null, secret?: string) => Promise<boolean>;

export function registerOnlinePaymentRoutes(http: HttpRouter, verifySignature: VerifySignature) {
  http.route({
    pathPrefix: PREFIX,
    method: "POST",
    handler: httpAction(async (ctx, request) => {
      const connectionId = new URL(request.url).pathname.slice(PREFIX.length);
      if (!/^[a-z0-9]{10,64}$/.test(connectionId)) return new Response("Unknown connection", { status: 404 });
      if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return new Response("Payload too large", { status: 413 });
      const body = await request.text();
      if (body.length > MAX_BODY) return new Response("Payload too large", { status: 413 });
      const secrets: { webhookSecret: string; secretKey: string | null } | null = await ctx.runQuery(internal.onlinePayments._webhookSecrets, { connectionId });
      if (!secrets) return new Response("Unknown connection", { status: 404 });
      if (!(await verifySignature(body, request.headers.get("stripe-signature"), secrets.webhookSecret))) {
        return new Response("Invalid Stripe signature", { status: 400 });
      }
      let raw: unknown;
      try {
        raw = JSON.parse(body);
      } catch {
        return new Response("Invalid Stripe payload", { status: 400 });
      }
      const event = parseStripeEvent(raw);
      // Events Societyer doesn't use are acknowledged so Stripe stops retrying them.
      if (event.kind === "ignored") return new Response("ok", { status: 200 });
      let fee: { feeCents: number; netCents: number } | null = null;
      if (event.kind === "invoice_payment" && secrets.secretKey) {
        try {
          fee = feeFromPaymentIntent(await retrievePaymentIntentWithFee({ secretKey: secrets.secretKey, paymentIntentId: event.paymentIntentId }), event.currency);
        } catch {
          fee = null;
        }
      }
      await ctx.runMutation(internal.onlinePayments._applyEvent, { connectionId, eventJson: body, ...(fee ? { fee } : {}) });
      return new Response("ok", { status: 200 });
    }),
  });
}
