import { defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * Card payments for invoices through the workspace's own Stripe account
 * (shared/functions/onlinePayments.ts).
 *
 * - `stripeConnections`: one per workspace. The secret key and webhook signing
 *   secret live in the access vault (`secretVaultItems`); this row holds only
 *   their vault ids and the books accounts payments post to.
 * - `invoicePayLinks`: the public "Pay online" link of an invoice. The token
 *   is a bearer secret, so a transfer never copies it.
 * - `stripeInvoicePayments`: one per Stripe payment, keyed by payment intent,
 *   so a webhook retried or delivered twice records the payment once.
 * - `stripePayouts`: Stripe's transfers to the bank, matched to the bank
 *   deposit (Dr bank / Cr Stripe clearing).
 */
export const onlinePaymentTables = {
  stripeConnections: defineTable({
    societyId: v.id("societies"),
    status: v.union(v.literal("connected"), v.literal("disconnected")),
    label: v.string(),
    mode: v.union(v.literal("live"), v.literal("test")),
    secretKeyVaultItemId: v.optional(v.id("secretVaultItems")),
    webhookSecretVaultItemId: v.optional(v.id("secretVaultItems")),
    // Books accounts; created on first use when unset (Stripe clearing, Payment processing fees).
    clearingAccountId: v.optional(v.id("financialAccounts")),
    feeAccountId: v.optional(v.id("financialAccounts")),
    lastEventAtISO: v.optional(v.string()),
    createdByUserId: v.optional(v.id("users")),
    connectedAtISO: v.string(),
    updatedAtISO: v.string(),
  }).index("by_society", ["societyId"]),

  invoicePayLinks: defineTable({
    societyId: v.id("societies"),
    invoiceId: v.id("invoices"),
    token: v.string(),
    status: v.union(v.literal("active"), v.literal("revoked")),
    createdByUserId: v.optional(v.id("users")),
    createdAtISO: v.string(),
    revokedAtISO: v.optional(v.string()),
    lastCheckoutSessionId: v.optional(v.string()),
    lastCheckoutAtISO: v.optional(v.string()),
    lastCheckoutExpiresAtISO: v.optional(v.string()),
    checkoutGeneration: v.optional(v.string()),
  })
    .index("by_society", ["societyId"])
    .index("by_invoice", ["invoiceId"])
    .index("by_token", ["token"]),

  stripeInvoicePayments: defineTable({
    societyId: v.id("societies"),
    invoiceId: v.id("invoices"),
    payLinkId: v.optional(v.id("invoicePayLinks")),
    checkoutSessionId: v.string(),
    paymentIntentId: v.string(),
    amountCents: v.number(),
    currency: v.string(),
    feeCents: v.optional(v.number()),
    netCents: v.optional(v.number()),
    paymentDate: v.string(),
    // recorded: on the invoice and in the books · needs_review: Stripe took the money but it couldn't be applied.
    status: v.union(v.literal("recorded"), v.literal("needs_review")),
    reviewNote: v.optional(v.string()),
    // The settlement's key inside invoices.payments.
    invoicePaymentKey: v.optional(v.string()),
    feeJournalEntryId: v.optional(v.id("journalEntries")),
    payoutId: v.optional(v.id("stripePayouts")),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_intent", ["societyId", "paymentIntentId"])
    .index("by_invoice", ["invoiceId"]),

  stripePayouts: defineTable({
    societyId: v.id("societies"),
    stripePayoutId: v.string(),
    amountCents: v.number(),
    currency: v.string(),
    arrivalDate: v.string(),
    status: v.string(), // paid | failed | canceled
    financialTransactionId: v.optional(v.id("financialTransactions")),
    journalEntryId: v.optional(v.id("journalEntries")),
    // The deposit's own "Backfill imports" entry, voided while the payout holds it.
    voidedTransactionEntryId: v.optional(v.id("journalEntries")),
    matchedAtISO: v.optional(v.string()),
    matchedByName: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_payout", ["societyId", "stripePayoutId"]),
};
