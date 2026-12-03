import { v } from "convex/values";

export const expenseReportLineValidator = v.object({
  description: v.string(),
  merchant: v.optional(v.string()),
  category: v.string(),
  incurredAtISO: v.string(),
  amountCents: v.number(),
  receiptDocumentId: v.optional(v.id("documents")),
});

export const reimbursementHistoryState = v.union(v.literal("review"), v.literal("dismissed"), v.literal("linked"));

export const reimbursementScheduleTemplate = v.object({
  claimantName: v.string(),
  claimantUserId: v.optional(v.id("users")),
  merchant: v.optional(v.string()),
  category: v.string(),
  currency: v.string(),
  amountCents: v.number(),
});
