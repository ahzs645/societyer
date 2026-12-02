import { defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * Budgets, grants and funds in the books (docs/finance/budgets-funds-grants.md).
 *
 * - `grantBudgetLines`: a grant's approved budget, one row per budget line
 *   ("Wages", "Program supplies"…). Spending counts against a line when a
 *   journal line tagged to the grant (or to a fund linked to it) posts to one
 *   of the line's accounts or their sub-accounts.
 * - `grantDeferralSettings`: how a grant's money is recognized. Under the
 *   deferral method (ASNPO, CPA Canada Handbook Part III, Section 4410)
 *   restricted money received sits in deferred contributions (a liability)
 *   and moves into revenue as eligible expenses are incurred.
 * - `grantDeferralReleases`: each reviewed release (or reversal) posted to the
 *   books, with the figures it was based on.
 * - `interfundTransfers`: transfers of net assets between funds, with the
 *   board approval behind them and the journal entry that records them.
 *
 * Budget phasing and budget dimensions live on the existing `budgets` table
 * (convex/tables/accounting.ts); fund kinds on `fundRestrictions.fundClass`.
 */
export const fundAccountingTables = {
  grantBudgetLines: defineTable({
    societyId: v.id("societies"),
    grantId: v.id("grants"),
    label: v.string(),
    budgetCents: v.number(),
    accountIds: v.optional(v.array(v.id("financialAccounts"))),
    // False marks a line the funder doesn't pay for (shown, never released from deferral).
    eligible: v.optional(v.boolean()),
    sortOrder: v.number(),
    notes: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_grant", ["grantId"]),

  grantDeferralSettings: defineTable({
    societyId: v.id("societies"),
    grantId: v.id("grants"),
    method: v.string(), // deferral | on_receipt
    deferredAccountId: v.optional(v.id("financialAccounts")),
    revenueAccountId: v.optional(v.id("financialAccounts")),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_grant", ["grantId"]),

  grantDeferralReleases: defineTable({
    societyId: v.id("societies"),
    grantId: v.id("grants"),
    throughDate: v.string(),
    receivedCents: v.number(),
    eligibleSpentCents: v.number(),
    recognizedBeforeCents: v.number(),
    adjustmentCents: v.number(),
    journalEntryId: v.optional(v.id("journalEntries")),
    status: v.string(), // posted | undone
    note: v.optional(v.string()),
    postedByUserId: v.optional(v.id("users")),
    postedAtISO: v.string(),
    undoneAtISO: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_grant", ["grantId"]),

  interfundTransfers: defineTable({
    societyId: v.id("societies"),
    date: v.string(),
    // Absent: the unrestricted fund.
    fromFundId: v.optional(v.id("fundRestrictions")),
    toFundId: v.optional(v.id("fundRestrictions")),
    amountCents: v.number(),
    reason: v.string(),
    fromAccountId: v.id("financialAccounts"),
    toAccountId: v.id("financialAccounts"),
    status: v.string(), // draft | approved | posted | void
    approvalMotionId: v.optional(v.id("motions")),
    approvalResolutionId: v.optional(v.id("writtenResolutions")),
    approvalNote: v.optional(v.string()),
    approvedAtISO: v.optional(v.string()),
    approvedByUserId: v.optional(v.id("users")),
    journalEntryId: v.optional(v.id("journalEntries")),
    postedAtISO: v.optional(v.string()),
    voidedAtISO: v.optional(v.string()),
    createdByUserId: v.optional(v.id("users")),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_date", ["societyId", "date"]),
};
