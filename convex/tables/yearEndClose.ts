import { defineTable } from "convex/server";
import { v } from "convex/values";

const adjustingLine = v.object({
  accountId: v.id("financialAccounts"),
  side: v.string(), // debit | credit
  amountCents: v.number(),
  description: v.optional(v.string()),
  fundRestrictionId: v.optional(v.id("fundRestrictions")),
});

/**
 * Year-end close (shared/functions/yearEndClose.ts):
 * - adjustingEntries: the accountant's proposed adjusting entries. Proposed,
 *   then approved (or rejected) by someone else with approval authority, then
 *   posted to the ledger as an "adjustment" journal entry.
 * - yearEndCloses: the closing entry that rolls a fiscal year's income and
 *   expense into net assets, one per fund, and how it was reversed if it was.
 */
export const yearEndCloseTables = {
  adjustingEntries: defineTable({
    societyId: v.id("societies"),
    fiscalYear: v.optional(v.string()),
    date: v.string(),
    memo: v.string(),
    reason: v.string(),
    lines: v.array(adjustingLine),
    status: v.string(), // proposed | approved | rejected | withdrawn | posted
    proposedByUserId: v.optional(v.id("users")),
    proposedByName: v.string(),
    proposedAtISO: v.string(),
    decidedByUserId: v.optional(v.id("users")),
    decidedByName: v.optional(v.string()),
    decidedAtISO: v.optional(v.string()),
    decisionNote: v.optional(v.string()),
    postedJournalEntryId: v.optional(v.id("journalEntries")),
    postedByUserId: v.optional(v.id("users")),
    postedAtISO: v.optional(v.string()),
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_status", ["societyId", "status"]),

  yearEndCloses: defineTable({
    societyId: v.id("societies"),
    fiscalYear: v.string(),
    periodStart: v.string(),
    periodEnd: v.string(),
    journalEntryId: v.id("journalEntries"),
    status: v.string(), // posted | reversed
    netIncomeCents: v.number(),
    byFund: v.array(v.object({
      fundRestrictionId: v.optional(v.id("fundRestrictions")),
      label: v.string(),
      netCents: v.number(),
      equityAccountId: v.id("financialAccounts"),
    })),
    postedByUserId: v.optional(v.id("users")),
    postedAtISO: v.string(),
    reversalJournalEntryId: v.optional(v.id("journalEntries")),
    reversedAtISO: v.optional(v.string()),
    reversedByUserId: v.optional(v.id("users")),
    reversalReason: v.optional(v.string()),
  })
    .index("by_society", ["societyId"])
    .index("by_society_fiscal_year", ["societyId", "fiscalYear"]),
};
