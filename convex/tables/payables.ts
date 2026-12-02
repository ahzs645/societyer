import { defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * Payables connectors: amounts owed in another app (articles, shifts,
 * stipends) imported through an adapter (shared/payables/registry.ts) and
 * matched to the money-out bank lines that paid them. Additive: nothing here
 * changes bank lines, bills or the books. docs/payables-connectors/design.md.
 */

const payableItemPartValidator = v.object({ label: v.string(), amountCents: v.number() });

export const payableTables = {
  // One connected service per row (OTE manager, a spreadsheet export...).
  payableSources: defineTable({
    societyId: v.id("societies"),
    adapterId: v.string(), // shared/payables/registry.ts ids: ote-manager | generic-file
    name: v.string(),
    status: v.string(), // active | paused
    // Pull adapters only: where the service lives and its token in the access vault.
    baseUrl: v.optional(v.string()),
    credentialVaultItemId: v.optional(v.id("secretVaultItems")),
    lastImportAtISO: v.optional(v.string()),
    lastError: v.optional(v.string()),
    createdByUserId: v.optional(v.id("users")),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  }).index("by_society", ["societyId"]),

  // Each file or pull that delivered items, for the history and to spot a repeat file.
  payableImports: defineTable({
    societyId: v.id("societies"),
    sourceId: v.id("payableSources"),
    fileName: v.optional(v.string()),
    // A digest of the file's text, computed in the browser, so the same file twice is recognised.
    contentHash: v.optional(v.string()),
    batchExternalId: v.optional(v.string()),
    itemCount: v.number(),
    addedCount: v.number(),
    updatedCount: v.number(),
    unchangedCount: v.number(),
    skippedCount: v.number(),
    importedAtISO: v.string(),
    importedByName: v.optional(v.string()),
  })
    .index("by_source", ["sourceId"])
    .index("by_society", ["societyId"]),

  // One thing owed to one payee, as the service last described it.
  payableItems: defineTable({
    societyId: v.id("societies"),
    sourceId: v.id("payableSources"),
    externalId: v.string(),
    payeeKey: v.string(),
    payeeName: v.string(),
    payeeEmail: v.optional(v.string()),
    amountCents: v.number(),
    currency: v.string(),
    description: v.string(),
    group: v.optional(v.string()),
    earnedOn: v.optional(v.string()),
    sourceStatus: v.string(), // owed | paid | void
    paidOn: v.optional(v.string()),
    paymentReference: v.optional(v.string()),
    paymentGroupId: v.optional(v.string()),
    parts: v.optional(v.array(payableItemPartValidator)),
    // payableItemFingerprint(): an unchanged re-import leaves the row alone.
    fingerprint: v.string(),
    firstImportId: v.optional(v.id("payableImports")),
    lastImportId: v.optional(v.id("payableImports")),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_source_external", ["sourceId", "externalId"]),

  // A person's decision about a bank line and the items it paid. Suggestions
  // are computed on read; only confirmations and rejections are stored.
  payableMatches: defineTable({
    societyId: v.id("societies"),
    transactionId: v.id("financialTransactions"),
    itemIds: v.array(v.id("payableItems")),
    decision: v.string(), // confirmed | rejected
    // shared/payables/matching.ts matchKey(): the bank line + sorted item ids.
    matchKey: v.string(),
    kind: v.optional(v.string()), // reference | group | single | combined | partial | amount_only | manual
    paidCents: v.number(),
    itemsCents: v.number(),
    allocations: v.optional(v.array(v.object({ itemId: v.id("payableItems"), amountCents: v.number() }))),
    note: v.optional(v.string()),
    decidedByUserId: v.optional(v.id("users")),
    decidedByName: v.optional(v.string()),
    decidedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_transaction", ["transactionId"])
    .index("by_society_key", ["societyId", "matchKey"]),
};
