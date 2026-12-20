import { defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * Banking tables: money-account details for the Accounts page, the receipt
 * inbox, and committee spend budgets.
 *
 * - `bankAccountProfiles`: at most one row per money account (a
 *   `financialAccounts` row of type Bank or Credit). Holds what the ledger row
 *   doesn't: institution and last four digits, the opening balance of an
 *   account added by hand, a separate ledger account it posts to, and whether
 *   it is archived. No row means a plain synced or imported account.
 * - `receiptInboxItems`: receipt files uploaded in bulk (each a `documents`
 *   row), waiting to be matched to a bank transaction. Matching sets the
 *   transaction's receipt through financialHub.updateTransaction's logic.
 * - `spendBudgets`: spending limits for a committee and/or named people that
 *   reset weekly, monthly or quarterly, or run once. Not the annual line
 *   budgets in `budgets`; expense claims and money-out bank transactions
 *   count against them (expenseReports.spendBudgetId,
 *   financialTransactions.spendBudgetId).
 */
export const bankingTables = {
  bankAccountProfiles: defineTable({
    societyId: v.id("societies"),
    accountId: v.id("financialAccounts"),
    origin: v.optional(v.string()), // manual: added on the Accounts page
    institution: v.optional(v.string()),
    lastFour: v.optional(v.string()),
    openingBalanceCents: v.optional(v.number()),
    openingDate: v.optional(v.string()),
    // The chart-of-accounts account this feed posts to, when it is not its own ledger account.
    ledgerAccountId: v.optional(v.id("financialAccounts")),
    // A named group on the Accounts page, independent of the chart hierarchy.
    groupName: v.optional(v.string()),
    archivedAtISO: v.optional(v.string()),
    archivedByName: v.optional(v.string()),
    // A personal card or account someone used to pay the organization's
    // expenses: whose it is. What it spent is owed back to them.
    paidByName: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_account", ["accountId"]),

  // One row per merge on the Accounts page: `sourceId` (kept as an archived
  // tombstone with financialAccounts.mergedIntoAccountId) folded into
  // `survivorId`. `moves` lists every reference repointed (table, id, field,
  // previous value) so the merge can be undone exactly; the source's bank
  // lines carry financialTransactions.mergedFromAccountId.
  bankAccountMerges: defineTable({
    societyId: v.id("societies"),
    survivorId: v.id("financialAccounts"),
    sourceId: v.id("financialAccounts"),
    survivorName: v.string(),
    sourceName: v.string(),
    sourceBefore: v.any(),
    moves: v.array(v.any()),
    transactionCount: v.number(),
    status: v.string(), // applying | applied | blocked | undoing | undone
    createdAtISO: v.string(),
    createdByName: v.string(),
    undoneAtISO: v.optional(v.string()),
    undoneByName: v.optional(v.string()),
    // A merge or its undo runs in steps (shared/functions/bankAccounts.ts):
    // where it is, and the journal lines and links it moved, kept in
    // bankAccountMergeMoves ("table") rather than in `moves`.
    stage: v.optional(v.string()),
    step: v.optional(v.number()),
    driver: v.optional(v.string()),
    heartbeatAtISO: v.optional(v.string()),
    cursor: v.optional(v.string()),
    movesStored: v.optional(v.string()),
    moveCount: v.optional(v.number()),
    restoredCount: v.optional(v.number()),
    skippedCount: v.optional(v.number()),
    undoTransactionCount: v.optional(v.number()),
    error: v.optional(v.string()),
  })
    .index("by_society", ["societyId"])
    .index("by_survivor", ["survivorId"])
    .index("by_source", ["sourceId"]),

  // One reference a merge moved (a journal line, a statement, a sub-account…)
  // and the account it named before, for Undo.
  bankAccountMergeMoves: defineTable({
    societyId: v.id("societies"),
    mergeId: v.id("bankAccountMerges"),
    table: v.string(),
    recordId: v.string(),
    field: v.string(),
    previous: v.union(v.string(), v.null()),
    createdAtISO: v.string(),
  })
    .index("by_merge", ["mergeId"])
    .index("by_society", ["societyId"]),

  receiptInboxItems: defineTable({
    societyId: v.id("societies"),
    documentId: v.id("documents"),
    fileName: v.string(),
    merchant: v.optional(v.string()),
    amountCents: v.optional(v.number()),
    currency: v.optional(v.string()),
    date: v.optional(v.string()),
    status: v.string(), // unmatched | matched | discarded
    matchedTransactionId: v.optional(v.id("financialTransactions")),
    matchedExpenseReportId: v.optional(v.id("expenseReports")),
    // A bill made from this document ("Make a bill").
    matchedBillId: v.optional(v.id("bills")),
    matchedAtISO: v.optional(v.string()),
    matchedByName: v.optional(v.string()),
    matchScore: v.optional(v.number()),
    uploadedByUserId: v.optional(v.id("users")),
    uploadedByName: v.optional(v.string()),
    // Forwarded by email: the sender's address and whether the provider
    // verified it (DMARC, or SPF/DKIM), for "Do you know this sender?".
    senderEmail: v.optional(v.string()),
    senderVerified: v.optional(v.boolean()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_status", ["societyId", "status"])
    .index("by_document", ["documentId"])
    .index("by_transaction", ["matchedTransactionId"]),

  spendBudgets: defineTable({
    recycleEntryId: v.optional(v.id("recycleEntries")),
    societyId: v.id("societies"),
    name: v.string(),
    limitCents: v.number(),
    currency: v.string(),
    cycle: v.string(), // weekly | monthly | quarterly | yearly | once
    // Warned at 80% and 100% of the limit (shared/functions/spendBudgets.ts scanSpendBudgetAlerts).
    ownerUserId: v.optional(v.id("users")),
    startDate: v.string(),
    endDate: v.optional(v.string()),
    committeeId: v.optional(v.id("committees")),
    memberUserIds: v.array(v.id("users")),
    notes: v.optional(v.string()),
    archivedAtISO: v.optional(v.string()),
    createdByUserId: v.optional(v.id("users")),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_committee", ["committeeId"]),
};
