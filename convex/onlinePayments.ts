/**
 * Paying invoices online by card (shared/functions/onlinePayments.ts holds
 * the bookkeeping; this module holds what only the hosted server may do).
 *
 * - `connect` / `disconnect`: the workspace's own Stripe secret key and
 *   webhook signing secret go into the access vault (Admin). Nothing here
 *   calls Stripe to check them; the first webhook or payment shows they work.
 * - `startCheckout`: public, from the pay page. Opens a Stripe Checkout
 *   session for the invoice's balance with the workspace's key.
 * - `/stripe/workspace-webhook/<connection id>` (convex/http.ts) verifies the
 *   signature with that connection's signing secret, looks up the fee and
 *   hands the event to `_applyEvent`.
 */
import { v } from "convex/values";
import { authorizedAction, authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { action, internalMutation, internalQuery, mutation, query } from "./lib/untypedServer";
import { internal } from "./_generated/api";
import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import type { PortableDoc } from "../shared/portable/ctx";
import { toPortableMutationCtx, toPortableQueryCtx } from "./lib/portable";
import { financeServiceContext, serviceActorFor } from "./lib/financeService";
import { openVaultValue, revokeIntegrationCredential, writeIntegrationCredentialToVault } from "./secrets";
import { requireRole } from "./users";
import { createInvoiceCheckoutSession } from "./providers/billing";
import {
  applyStripeEvent,
  createPayLinkPortable,
  forInvoicePortable,
  matchPayoutPortable,
  payOnlineBlock,
  publicPayPagePortable,
  retryPaymentPortable,
  revokePayLinkPortable,
  saveAccountsPortable,
  unmatchPayoutPortable,
  workspacePortable,
} from "../shared/functions/onlinePayments";
import { workspaceCurrency } from "../shared/functions/ledgerOps";
import { computeInvoiceTotals, paidCents } from "../shared/invoicing";
import { INVOICE_CHECKOUT_KIND, parseStripeEvent } from "../shared/stripeInvoiceEvents";
import { isDeletionPending } from "../shared/workspaceDeletionLock";

const SECRET_KEY_PATTERN = /^(sk|rk)_(live|test)_[A-Za-z0-9]{10,250}$/;
const WEBHOOK_SECRET_PATTERN = /^whsec_[A-Za-z0-9+/=]{10,250}$/;

/** The app's address for links Stripe sends the customer back to. */
function appUrl(path: string): string {
  const base = process.env.APP_BASE_URL;
  if (!base) throw new Error("Online payment is temporarily unavailable. Contact the organization.");
  const url = new URL(base);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("Online payment is temporarily unavailable. Contact the organization.");
  }
  return `${url.href.replace(/\/$/, "")}${path}`;
}

/** Where Stripe should send this connection's events. */
function webhookUrl(connectionId: string): string | null {
  const site = process.env.CONVEX_SITE_URL;
  return site ? `${site.replace(/\/$/, "")}/stripe/workspace-webhook/${connectionId}` : null;
}

export const workspace = authorizedQuery("onlinePayments:workspace", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx: QueryCtx, args: { societyId: Id<"societies"> }) => workspacePortable(await toPortableQueryCtx(ctx), args),
});

/** The address to paste into Stripe for this workspace's webhook (hosted only). */
export const webhookAddress = authorizedQuery("onlinePayments:webhookAddress", query)({
  args: { societyId: v.id("societies") },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx: QueryCtx, args: { societyId: Id<"societies"> }) => {
    await requireRole(ctx, { societyId: args.societyId, required: "Admin" });
    const connection = await ctx.db.query("stripeConnections").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).first();
    return connection ? webhookUrl(String(connection._id)) : null;
  },
});

export const forInvoice = authorizedQuery("onlinePayments:forInvoice", query)({
  args: { invoiceId: v.id("invoices") },
  returns: v.any(),
  handler: async (ctx: QueryCtx, args: { invoiceId: Id<"invoices"> }) => forInvoicePortable(await toPortableQueryCtx(ctx), args),
});

export const createPayLink = authorizedMutation("onlinePayments:createPayLink", mutation)({
  args: { invoiceId: v.id("invoices") },
  returns: v.any(),
  handler: async (ctx: MutationCtx, args: { invoiceId: Id<"invoices"> }) => createPayLinkPortable(await toPortableMutationCtx(ctx), args),
});

export const revokePayLink = authorizedMutation("onlinePayments:revokePayLink", mutation)({
  args: { id: v.id("invoicePayLinks") },
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: { id: Id<"invoicePayLinks"> }) => revokePayLinkPortable(await toPortableMutationCtx(ctx), args),
});

export const saveAccounts = authorizedMutation("onlinePayments:saveAccounts", mutation)({
  args: { societyId: v.id("societies"), clearingAccountId: v.optional(v.id("financialAccounts")), feeAccountId: v.optional(v.id("financialAccounts")) },
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: { societyId: Id<"societies">; clearingAccountId?: Id<"financialAccounts">; feeAccountId?: Id<"financialAccounts"> }) =>
    saveAccountsPortable(await toPortableMutationCtx(ctx), args),
});

export const retryPayment = authorizedMutation("onlinePayments:retryPayment", mutation)({
  args: { id: v.id("stripeInvoicePayments") },
  returns: v.any(),
  handler: async (ctx: MutationCtx, args: { id: Id<"stripeInvoicePayments"> }) => retryPaymentPortable(await toPortableMutationCtx(ctx), args),
});

export const matchPayout = authorizedMutation("onlinePayments:matchPayout", mutation)({
  args: { id: v.id("stripePayouts"), financialTransactionId: v.id("financialTransactions") },
  returns: v.any(),
  handler: async (ctx: MutationCtx, args: { id: Id<"stripePayouts">; financialTransactionId: Id<"financialTransactions"> }) => matchPayoutPortable(await toPortableMutationCtx(ctx), args),
});

export const unmatchPayout = authorizedMutation("onlinePayments:unmatchPayout", mutation)({
  args: { id: v.id("stripePayouts") },
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: { id: Id<"stripePayouts"> }) => unmatchPayoutPortable(await toPortableMutationCtx(ctx), args),
});

/** The public pay page (anyone holding the link). */
export const publicPayPage = authorizedQuery("onlinePayments:publicPayPage", query)({
  args: { token: v.string() },
  returns: v.any(),
  handler: async (ctx: QueryCtx, args: { token: string }) => publicPayPagePortable(await toPortableQueryCtx(ctx), args),
});

/* ---------------------------------------------------- connection (Admin) */

type ConnectArgs = { societyId: Id<"societies">; secretKey?: string; webhookSecret?: string; label?: string; actingUserId?: Id<"users"> };

/**
 * Two steps, as Stripe needs: save the secret key (the webhook address then
 * shows), add that address in Stripe, then save its signing secret. Either
 * value can be replaced later on its own.
 */
export const connect = authorizedMutation("onlinePayments:connect", mutation)({
  args: { societyId: v.id("societies"), secretKey: v.optional(v.string()), webhookSecret: v.optional(v.string()), label: v.optional(v.string()), actingUserId: v.optional(v.id("users")) },
  returns: v.id("stripeConnections"),
  handler: async (ctx: MutationCtx, args: ConnectArgs): Promise<Id<"stripeConnections">> => {
    const { user } = await requireRole(ctx, { societyId: args.societyId, actingUserId: args.actingUserId, required: "Admin" });
    const secretKey = args.secretKey?.trim() || undefined;
    const webhookSecret = args.webhookSecret?.trim() || undefined;
    if (secretKey && !SECRET_KEY_PATTERN.test(secretKey)) throw new Error("Paste the secret key from Stripe (it starts with sk_live_ or sk_test_, or rk_ for a restricted key).");
    if (webhookSecret && !WEBHOOK_SECRET_PATTERN.test(webhookSecret)) throw new Error("Paste the webhook signing secret from Stripe (it starts with whsec_).");
    const existing = (await ctx.db.query("stripeConnections").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect())[0] ?? null;
    if (!secretKey && !existing?.secretKeyVaultItemId) throw new Error("Paste the secret key from Stripe first.");
    if (!secretKey && !webhookSecret) throw new Error("Paste the secret key or the webhook signing secret.");
    const mode = secretKey ? (secretKey.includes("_live_") ? "live" : "test") : (existing?.mode ?? "test");
    const modeChanged = existing && mode !== existing.mode;
    if (modeChanged && !webhookSecret && existing.webhookSecretVaultItemId) {
      await revokeIntegrationCredential(ctx, { societyId: args.societyId, vaultItemId: existing.webhookSecretVaultItemId, actorName: String(user?.displayName ?? "Admin") });
    }
    const secretKeyVaultItemId = secretKey
      ? await writeIntegrationCredentialToVault(ctx, {
        societyId: args.societyId,
        actingUserId: args.actingUserId,
        existingVaultItemId: existing?.secretKeyVaultItemId,
        name: "Stripe secret key",
        service: "Stripe",
        value: secretKey,
        accessUrl: "https://dashboard.stripe.com/apikeys",
      })
      : existing?.secretKeyVaultItemId;
    const webhookSecretVaultItemId = webhookSecret
      ? await writeIntegrationCredentialToVault(ctx, {
        societyId: args.societyId,
        actingUserId: args.actingUserId,
        existingVaultItemId: existing?.webhookSecretVaultItemId,
        name: "Stripe webhook signing secret",
        service: "Stripe",
        value: webhookSecret,
        accessUrl: "https://dashboard.stripe.com/webhooks",
      })
      : modeChanged ? undefined : existing?.webhookSecretVaultItemId;
    const now = new Date().toISOString();
    const fields = {
      status: "connected" as const,
      label: args.label?.trim().slice(0, 80) || existing?.label || "Stripe",
      mode,
      ...(secretKeyVaultItemId ? { secretKeyVaultItemId } : {}),
      ...(webhookSecretVaultItemId ? { webhookSecretVaultItemId } : {}),
      updatedAtISO: now,
    };
    if (existing) {
      await ctx.db.patch(existing._id, { ...fields, webhookSecretVaultItemId, ...(existing.status === "connected" ? {} : { connectedAtISO: now }) });
      return existing._id;
    }
    const userId = user?._id && !String(user._id).startsWith("local-workspace-owner:") ? (user._id as Id<"users">) : undefined;
    return ctx.db.insert("stripeConnections", { societyId: args.societyId, ...fields, ...(userId ? { createdByUserId: userId } : {}), connectedAtISO: now });
  },
});

export const disconnect = authorizedMutation("onlinePayments:disconnect", mutation)({
  args: { societyId: v.id("societies"), actingUserId: v.optional(v.id("users")) },
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: { societyId: Id<"societies">; actingUserId?: Id<"users"> }) => {
    const { user } = await requireRole(ctx, { societyId: args.societyId, actingUserId: args.actingUserId, required: "Admin" });
    const actorName = String(user?.displayName ?? user?.name ?? "Admin");
    for (const row of await ctx.db.query("stripeConnections").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect()) {
      for (const vaultItemId of [row.secretKeyVaultItemId, row.webhookSecretVaultItemId]) {
        if (vaultItemId) await revokeIntegrationCredential(ctx, { societyId: args.societyId, vaultItemId, actorName });
      }
      await ctx.db.patch(row._id, { status: "disconnected", secretKeyVaultItemId: undefined, webhookSecretVaultItemId: undefined, updatedAtISO: new Date().toISOString() });
    }
    return null;
  },
});

/* --------------------------------------------------------------- checkout */

type CheckoutContext = {
  secretKey: string;
  amountCents: number;
  currency: string;
  description: string;
  email?: string;
  societyId: string;
  invoiceId: string;
  payLinkId: string;
  paymentCount: number;
  sessionGeneration: string;
  lastSessionId?: string;
};

/** Everything `startCheckout` needs, checked; null when the link can't take a payment. */
export const _checkoutContext = internalQuery({
  args: { token: v.string() },
  returns: v.any(),
  handler: async (ctx: QueryCtx, { token }: { token: string }): Promise<CheckoutContext | null> => {
    if (!/^[a-f0-9]{48}$/.test(token)) return null;
    const link = await ctx.db.query("invoicePayLinks").withIndex("by_token", (q) => q.eq("token", token)).first();
    if (!link || link.status !== "active") return null;
    const [invoice, society] = await Promise.all([ctx.db.get(link.invoiceId), ctx.db.get(link.societyId)]);
    if (!invoice || !society || invoice.societyId !== link.societyId || isDeletionPending(society)) return null;
    const connection = (await ctx.db.query("stripeConnections").withIndex("by_society", (q) => q.eq("societyId", link.societyId)).collect()).find((row) => row.status === "connected");
    if (!connection?.secretKeyVaultItemId || !connection.webhookSecretVaultItemId || connection.mode !== "live") return null;
    const portable = await toPortableQueryCtx(ctx);
    const currency = await workspaceCurrency(portable, String(link.societyId));
    const doc: PortableDoc = { ...invoice, _id: String(invoice._id) };
    if (payOnlineBlock(doc, currency, true)) return null;
    const vaultItem = await ctx.db.get(connection.secretKeyVaultItemId);
    if (!vaultItem || vaultItem.societyId !== link.societyId || vaultItem.status !== "Active" || !vaultItem.secretEncrypted) return null;
    const totals = computeInvoiceTotals(doc.lines ?? [], doc.discount, doc.money);
    const payments = invoice.payments ?? [];
    const balance = totals.totalCents - paidCents(payments);
    const issuer = (invoice.issuerSnapshot as { name?: string } | undefined)?.name ?? society.name;
    return {
      secretKey: await openVaultValue(vaultItem.secretEncrypted),
      amountCents: balance,
      currency,
      description: `Invoice ${invoice.number} from ${issuer}`,
      ...(invoice.billToEmail ? { email: String(invoice.billToEmail) } : {}),
      societyId: String(link.societyId),
      invoiceId: String(invoice._id),
      payLinkId: String(link._id),
      paymentCount: payments.length,
      sessionGeneration: link.lastCheckoutExpiresAtISO && Date.parse(link.lastCheckoutExpiresAtISO) <= Date.now()
        ? link.lastCheckoutSessionId ?? "initial"
        : link.checkoutGeneration ?? "initial",
      ...(link.lastCheckoutSessionId ? { lastSessionId: link.lastCheckoutSessionId } : {}),
    };
  },
});

export const _noteCheckout = internalMutation({
  args: { payLinkId: v.id("invoicePayLinks"), sessionId: v.string(), expiresAtISO: v.string(), generation: v.string(), lastSessionId: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: { payLinkId: Id<"invoicePayLinks">; sessionId: string; expiresAtISO: string; generation: string; lastSessionId?: string }) => {
    const link = await ctx.db.get(args.payLinkId);
    if (link?.lastCheckoutSessionId === args.lastSessionId && link?.status === "active") {
      await ctx.db.patch(args.payLinkId, { lastCheckoutSessionId: args.sessionId, lastCheckoutAtISO: new Date().toISOString(), lastCheckoutExpiresAtISO: args.expiresAtISO, checkoutGeneration: args.generation });
    }
    return null;
  },
});

/** From the public pay page: a Stripe Checkout address for the balance due. */
export const startCheckout = authorizedAction("onlinePayments:startCheckout", action)({
  args: { token: v.string() },
  returns: v.object({ url: v.string() }),
  handler: async (ctx: ActionCtx, { token }: { token: string }): Promise<{ url: string }> => {
    const context: CheckoutContext | null = await ctx.runQuery(internal.onlinePayments._checkoutContext, { token });
    if (!context) throw new Error("This invoice can't be paid online right now. Contact the organization to pay another way.");
    const session = await createInvoiceCheckoutSession({
      secretKey: context.secretKey,
      amountCents: context.amountCents,
      currency: context.currency,
      description: context.description,
      successUrl: appUrl(`/pay/${token}?paid=1`),
      cancelUrl: appUrl(`/pay/${token}`),
      ...(context.email ? { email: context.email } : {}),
      metadata: { kind: INVOICE_CHECKOUT_KIND, societyId: context.societyId, invoiceId: context.invoiceId, payLinkId: context.payLinkId },
      // The same balance asked for again within Stripe's 24 hours reuses the session.
      idempotencyKey: `societyer-pay:${context.payLinkId}:${context.paymentCount}:${context.amountCents}:${context.sessionGeneration}`,
    });
    await ctx.runMutation(internal.onlinePayments._noteCheckout, {
      payLinkId: context.payLinkId, sessionId: session.id, expiresAtISO: session.expiresAtISO, generation: context.sessionGeneration,
      ...(context.lastSessionId ? { lastSessionId: context.lastSessionId } : {}),
    });
    return { url: session.url };
  },
});

/* --------------------------------------------------------------- webhook */

/** The connection's signing secret and API key, for the webhook (server only). */
export const _webhookSecrets = internalQuery({
  args: { connectionId: v.string() },
  returns: v.any(),
  handler: async (ctx: QueryCtx, { connectionId }: { connectionId: string }): Promise<{ webhookSecret: string; secretKey: string | null } | null> => {
    const id = ctx.db.normalizeId("stripeConnections", connectionId);
    const connection = id ? await ctx.db.get(id) : null;
    if (!connection || connection.status !== "connected" || !connection.webhookSecretVaultItemId) return null;
    const signing = await ctx.db.get(connection.webhookSecretVaultItemId);
    if (!signing || signing.societyId !== connection.societyId || !signing.secretEncrypted) return null;
    const key = connection.secretKeyVaultItemId ? await ctx.db.get(connection.secretKeyVaultItemId) : null;
    return {
      webhookSecret: await openVaultValue(signing.secretEncrypted),
      secretKey: key && key.societyId === connection.societyId && key.secretEncrypted ? await openVaultValue(key.secretEncrypted) : null,
    };
  },
});

/** Apply one verified event. Idempotent: a repeated event id changes nothing. */
export const _applyEvent = internalMutation({
  args: { connectionId: v.id("stripeConnections"), eventJson: v.string(), fee: v.optional(v.object({ feeCents: v.number(), netCents: v.number() })) },
  returns: v.any(),
  handler: async (ctx: MutationCtx, args: { connectionId: Id<"stripeConnections">; eventJson: string; fee?: { feeCents: number; netCents: number } }) => {
    const connection = await ctx.db.get(args.connectionId);
    if (!connection) return { outcome: "ignored", note: "Unknown Stripe connection." };
    let raw: unknown;
    try {
      raw = JSON.parse(args.eventJson);
    } catch {
      return { outcome: "ignored", note: "Unreadable event." };
    }
    if (connection.mode !== "live" || (raw as { livemode?: boolean } | null)?.livemode !== true) return { outcome: "ignored", note: "Stripe test event." };
    const event = parseStripeEvent(raw);
    if (event.kind === "ignored") return { outcome: "ignored", note: event.reason };
    const actorUserId = await serviceActorFor(ctx.db, String(connection.societyId), connection.createdByUserId ? String(connection.createdByUserId) : undefined);
    if (!actorUserId) return { outcome: "ignored", note: "The workspace has no active Owner or Admin to record the payment as." };
    const portable = financeServiceContext(ctx.db, { societyId: String(connection.societyId), actorUserId, subject: "stripe-invoice-webhook" });
    return applyStripeEvent(portable, { connectionId: String(connection._id), event, fee: args.fee ?? null });
  },
});
