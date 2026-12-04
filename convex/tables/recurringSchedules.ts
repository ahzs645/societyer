import { defineTable } from "convex/server";
import { v } from "convex/values";
import { reimbursementScheduleTemplate } from "../validators/reimbursements";

/**
 * Recurring entries and depreciation (shared/functions/recurringSchedules.ts,
 * shared/functions/depreciation.ts).
 *
 * - `recurringSchedules`: a journal entry, bill, invoice (from an invoice
 *   series) or prepaid / accrual spread made on a schedule, either as a draft
 *   for review or posted automatically. The daily scan makes what is due.
 * - `recurringScheduleRuns`: one row per occurrence made (or refused), so a
 *   retried scan never makes the same occurrence twice.
 * - `assetDepreciationSchedules`: how one asset of the register depreciates
 *   and the accounts it posts to.
 * - `assetDepreciationPostings`: each depreciation or disposal entry posted.
 */
const templateLine = v.object({
  accountId: v.id("financialAccounts"),
  side: v.union(v.literal("debit"), v.literal("credit")),
  amountCents: v.number(),
  description: v.optional(v.string()),
});

export const recurringScheduleTables = {
  recurringSchedules: defineTable({
    societyId: v.id("societies"),
    name: v.string(),
    kind: v.union(v.literal("journal"), v.literal("bill"), v.literal("invoice"), v.literal("prepaid"), v.literal("accrual"), v.literal("reimbursement")),
    // draft: made for review · post: posted (journal / spread), approved-ready (bill) or issued (invoice).
    mode: v.union(v.literal("draft"), v.literal("post")),
    status: v.union(v.literal("active"), v.literal("paused"), v.literal("ended")),
    frequency: v.union(v.literal("monthly"), v.literal("quarterly"), v.literal("annually"), v.literal("weekly"), v.literal("biweekly")),
    startDate: v.string(),
    // next_business_day: an occurrence on a weekend or bank holiday moves to the next business day.
    businessDay: v.optional(v.string()),
    endKind: v.union(v.literal("never"), v.literal("after_count"), v.literal("on_date")),
    endAfterCount: v.optional(v.number()),
    endDate: v.optional(v.string()),
    madeCount: v.number(),
    nextDate: v.optional(v.string()),
    memo: v.optional(v.string()),
    lines: v.optional(v.array(templateLine)),
    bill: v.optional(v.object({
      vendorId: v.optional(v.id("accountingCounterparties")),
      terms: v.string(),
      currency: v.string(),
      lines: v.array(v.object({ accountId: v.id("financialAccounts"), amountCents: v.number(), memo: v.optional(v.string()) })),
    })),
    reimbursement: v.optional(reimbursementScheduleTemplate),
    invoiceSeriesId: v.optional(v.id("invoiceSeries")),
    // Prepaid: Dr `toAccountId` (expense) / Cr `fromAccountId` (prepaid asset) each period.
    // Accrual: Dr `toAccountId` (expense) / Cr `fromAccountId` (accrued liability) each period.
    spread: v.optional(v.object({ totalCents: v.number(), fromAccountId: v.id("financialAccounts"), toAccountId: v.id("financialAccounts") })),
    lastRunAtISO: v.optional(v.string()),
    lastError: v.optional(v.string()),
    createdByUserId: v.optional(v.id("users")),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_status_next", ["status", "nextDate"])
    .index("by_invoiceSeriesId_status", ["invoiceSeriesId", "status"]),

  recurringScheduleRuns: defineTable({
    societyId: v.id("societies"),
    scheduleId: v.id("recurringSchedules"),
    occurrenceIndex: v.number(),
    occurrenceDate: v.string(),
    status: v.union(v.literal("made"), v.literal("failed")),
    journalEntryId: v.optional(v.id("journalEntries")),
    billId: v.optional(v.id("bills")),
    invoiceId: v.optional(v.id("invoices")),
    expenseReportId: v.optional(v.id("expenseReports")),
    error: v.optional(v.string()),
    createdAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_schedule", ["scheduleId", "occurrenceIndex"]),

  assetDepreciationSchedules: defineTable({
    societyId: v.id("societies"),
    assetId: v.id("assets"),
    method: v.union(v.literal("straight_line"), v.literal("declining_balance")),
    frequency: v.union(v.literal("monthly"), v.literal("annual")),
    costCents: v.number(),
    residualCents: v.number(),
    inServiceDate: v.string(),
    usefulLifeMonths: v.optional(v.number()),
    ratePercent: v.optional(v.number()),
    halfYearRule: v.boolean(),
    fiscalYearEnd: v.optional(v.string()),
    assetAccountId: v.id("financialAccounts"),
    accumulatedAccountId: v.id("financialAccounts"),
    expenseAccountId: v.id("financialAccounts"),
    gainLossAccountId: v.optional(v.id("financialAccounts")),
    // The daily scan posts periods that have ended.
    autoPost: v.boolean(),
    status: v.union(v.literal("active"), v.literal("disposed")),
    disposalDate: v.optional(v.string()),
    disposalJournalEntryId: v.optional(v.id("journalEntries")),
    proceedsCents: v.optional(v.number()),
    // What the last run could not post (a closed period), in plain words.
    lastRunNote: v.optional(v.string()),
    lastRunAtISO: v.optional(v.string()),
    createdByUserId: v.optional(v.id("users")),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_asset", ["assetId"])
    .index("by_auto_post", ["autoPost", "status"]),

  assetDepreciationPostings: defineTable({
    societyId: v.id("societies"),
    scheduleId: v.id("assetDepreciationSchedules"),
    assetId: v.id("assets"),
    kind: v.union(v.literal("depreciation"), v.literal("disposal")),
    periodKey: v.string(),
    postingDate: v.string(),
    amountCents: v.number(),
    journalEntryId: v.id("journalEntries"),
    createdAtISO: v.string(),
  })
    .index("by_society", ["societyId"])
    .index("by_schedule", ["scheduleId"]),
};
