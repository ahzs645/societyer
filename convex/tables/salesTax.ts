import { defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * Sales tax returns: the workspace's GST/HST and B.C. PST settings, and the
 * returns and rebate claims marked as filed. Worksheets are worked out on
 * read from invoices, bills, expense claims and coded bank lines
 * (shared/functions/salesTax.ts); a filed return keeps the figures it was
 * filed with and locks its period against changes that would alter them.
 */

const returnLineValidator = v.object({
  line: v.string(),
  label: v.string(),
  cents: v.number(),
});

const adjustmentValidator = v.object({
  line: v.string(),
  cents: v.number(),
  note: v.optional(v.string()),
});

export const salesTaxTables = {
  salesTaxSettings: defineTable({
    societyId: v.id("societies"),
    gstRegistered: v.optional(v.boolean()),
    gstFrequency: v.optional(v.string()), // monthly | quarterly | annual
    // regular | charity_net_tax (RC4082: registered charities may use the net tax calculation)
    gstMethod: v.optional(v.string()),
    pstRegistered: v.optional(v.boolean()),
    pstFrequency: v.optional(v.string()), // monthly | quarterly | semiannual | annual
    // charity | qualifying_npo | npo | municipality | university | school_authority | hospital | none
    publicServiceBody: v.optional(v.string()),
    // Government funding and total revenue by fiscal year, for the qualifying
    // non-profit 40% test (ETA s. 259; SOR/91-37 s. 3; Form GST523-1).
    fundingYears: v.optional(v.array(v.object({
      fiscalYearEnd: v.string(),
      governmentFundingCents: v.number(),
      totalRevenueCents: v.number(),
    }))),
    updatedByUserId: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  }).index("by_society", ["societyId"]),

  salesTaxReturns: defineTable({
    societyId: v.id("societies"),
    kind: v.string(), // gst_hst | bc_pst | psb_rebate
    periodStart: v.string(),
    periodEnd: v.string(),
    frequency: v.optional(v.string()),
    status: v.string(), // filed | reopened
    lines: v.array(returnLineValidator),
    adjustments: v.optional(v.array(adjustmentValidator)),
    claimCommission: v.optional(v.boolean()),
    dueDate: v.optional(v.string()),
    excludedRebateKeys: v.optional(v.array(v.string())),
    // The worksheet rows the filed figures came from, as "source:id" keys, so a later change shows up.
    sourceKeys: v.optional(v.array(v.string())),
    settlementBasis: v.optional(v.array(v.object({
      kind: v.union(v.literal("gst"), v.literal("itc"), v.literal("pst"), v.literal("self_pst")),
      accountId: v.optional(v.id("financialAccounts")),
      cents: v.number(),
    }))),
    filedDate: v.string(),
    reference: v.optional(v.string()),
    notes: v.optional(v.string()),
    filedByUserId: v.optional(v.string()),
    filedByName: v.optional(v.string()),
    filedAtISO: v.string(),
    payment: v.optional(v.object({
      direction: v.string(), // payment | refund
      date: v.string(),
      amountCents: v.number(),
      accountId: v.id("financialAccounts"),
      reference: v.optional(v.string()),
      journalEntryId: v.optional(v.id("journalEntries")),
      recordedAtISO: v.string(),
      recordedByName: v.optional(v.string()),
    })),
    // A rebate claim's entry: Dr GST/HST rebate receivable / Cr the costs it recovers.
    claimJournalEntryId: v.optional(v.id("journalEntries")),
    reopenedAtISO: v.optional(v.string()),
    reopenedByName: v.optional(v.string()),
    reopenReason: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_society_kind", ["societyId", "kind"]),
};
