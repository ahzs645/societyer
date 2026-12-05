// @ts-nocheck
import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { query, mutation } from "./_generated/server";
import { v } from "convex/values";
import { statementReadInputValidator } from "./tables/financeWorkflows";
import {
  overviewPortable,
  matchPortable,
  markManualPortable,
  addManualTransactionPortable,
  unmatchPortable,
  periodsPortable,
  startPeriodPortable,
  updatePeriodPortable,
  completePeriodPortable,
  reopenPeriodPortable,
  removePeriodPortable,
  accountMonthsPortable,
  autoReconcilePeriodPortable,
  statementPortable,
  moveTransactionPortable,
  matchBookEntryPortable,
  unmatchBookEntryPortable,
  setBookLineClearedPortable,
  closeReadinessPortable,
} from "../shared/functions/reconciliation";
import { toPortableQueryCtx, toPortableMutationCtx } from "./lib/portable";

/**
 * Returns every bank transaction with reconciliation status, plus a candidate
 * list of internal records (filings, donation receipts, employee payroll) that
 * could match each unreconciled line. Matching is heuristic — exact amount
 * within ±7 days for cash records, then string-similarity on counterparty.
 */
export const overview = authorizedQuery("reconciliation:overview", query)({
  // A chosen statement's lines by id; without them, the newest 1,000 lines.
  args: { societyId: v.id("societies"), transactionIds: v.optional(v.array(v.id("financialTransactions"))) },
  returns: v.any(),
  handler: async (ctx, args) => overviewPortable(await toPortableQueryCtx(ctx), args),
});

export const match = authorizedMutation("reconciliation:match", mutation)({
  args: {
    txnId: v.id("financialTransactions"),
    matchedKind: v.string(),
    matchedId: v.string(),
    note: v.optional(v.string()),
    actor: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => matchPortable(await toPortableMutationCtx(ctx), args),
});

export const markManual = authorizedMutation("reconciliation:markManual", mutation)({
  args: {
    txnId: v.id("financialTransactions"),
    note: v.string(),
    actor: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => markManualPortable(await toPortableMutationCtx(ctx), args),
});

// Manually add a bank transaction so reconciliation is usable without a Wave/
// browser-connector sync. Ensures a "manual" connection + bank account exist
// (created once) so the financialTransactions row has the required references.
export const addManualTransaction = authorizedMutation("reconciliation:addManualTransaction", mutation)({
  args: {
    societyId: v.id("societies"),
    date: v.string(),
    description: v.string(),
    amountCents: v.number(),
    counterparty: v.optional(v.string()),
    category: v.optional(v.string()),
    accountId: v.optional(v.id("financialAccounts")),
    currency: v.optional(v.string()),
    conversion: v.optional(v.object({ currency: v.string(), rate: v.string() })),
    receiptInboxItemId: v.optional(v.id("receiptInboxItems")),
    corporateCardId: v.optional(v.id("corporateCards")),
    memo: v.optional(v.string()),
  },
  returns: v.id("financialTransactions"),
  handler: async (ctx, args) => addManualTransactionPortable(await toPortableMutationCtx(ctx), args),
});

export const unmatch = authorizedMutation("reconciliation:unmatch", mutation)({
  args: { txnId: v.id("financialTransactions"), acknowledgeCompletedStatement: v.optional(v.boolean()) },
  returns: v.any(),
  handler: async (ctx, args) => unmatchPortable(await toPortableMutationCtx(ctx), args),
});

// Statement reconciliation periods: per bank account, statement start/end
// dates, beginning/ending balances and an in_progress → completed lifecycle.
// Closed periods whose lines later change read "out_of_balance".
export const periods = authorizedQuery("reconciliation:periods", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => periodsPortable(await toPortableQueryCtx(ctx), args),
});

export const startPeriod = authorizedMutation("reconciliation:startPeriod", mutation)({
  args: {
    societyId: v.id("societies"),
    accountId: v.id("financialAccounts"),
    startDate: v.optional(v.string()),
    endDate: v.string(),
    endingBalanceCents: v.number(),
    openingBalanceCents: v.optional(v.number()),
    statementDocumentId: v.optional(v.id("documents")),
    notes: v.optional(v.string()),
    // Figures and lines read from the statement PDF, as confirmed (shared/statementPdf).
    statementRead: v.optional(statementReadInputValidator),
  },
  returns: v.any(),
  handler: async (ctx, args) => startPeriodPortable(await toPortableMutationCtx(ctx), args),
});

export const updatePeriod = authorizedMutation("reconciliation:updatePeriod", mutation)({
  args: {
    id: v.id("reconciliationPeriods"),
    endingBalanceCents: v.optional(v.number()),
    openingBalanceCents: v.optional(v.number()),
    statementDocumentId: v.optional(v.id("documents")),
    clearStatementDocument: v.optional(v.boolean()),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => updatePeriodPortable(await toPortableMutationCtx(ctx), args),
});

export const completePeriod = authorizedMutation("reconciliation:completePeriod", mutation)({
  args: { id: v.id("reconciliationPeriods") },
  returns: v.any(),
  handler: async (ctx, args) => completePeriodPortable(await toPortableMutationCtx(ctx), args),
});

export const reopenPeriod = authorizedMutation("reconciliation:reopenPeriod", mutation)({
  args: { id: v.id("reconciliationPeriods") },
  returns: v.any(),
  handler: async (ctx, args) => reopenPeriodPortable(await toPortableMutationCtx(ctx), args),
});

export const removePeriod = authorizedMutation("reconciliation:removePeriod", mutation)({
  args: { id: v.id("reconciliationPeriods") },
  returns: v.any(),
  handler: async (ctx, args) => removePeriodPortable(await toPortableMutationCtx(ctx), args),
});

// Reconciliation by account and month: the year's month strip and, for one
// month, its lines with a running balance and the statement covering it.
export const accountMonths = authorizedQuery("reconciliation:accountMonths", query)({
  args: {
    societyId: v.id("societies"),
    accountId: v.id("financialAccounts"),
    year: v.number(),
    month: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => accountMonthsPortable(await toPortableQueryCtx(ctx), args),
});

// Complete an open statement whose lines are all matched or categorised and balance.
export const autoReconcilePeriod = authorizedMutation("reconciliation:autoReconcilePeriod", mutation)({
  args: { id: v.id("reconciliationPeriods") },
  returns: v.any(),
  handler: async (ctx, args) => autoReconcilePeriodPortable(await toPortableMutationCtx(ctx), args),
});

// One statement against the books: its bank lines, outstanding items, lines
// not recorded in the books, and the report kept at completion.
export const statement = authorizedQuery("reconciliation:statement", query)({
  args: { id: v.id("reconciliationPeriods") },
  returns: v.any(),
  handler: async (ctx, args) => statementPortable(await toPortableQueryCtx(ctx), args),
});

// Move a bank line to the previous or next statement.
export const moveTransaction = authorizedMutation("reconciliation:moveTransaction", mutation)({
  args: { txnId: v.id("financialTransactions"), direction: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => moveTransactionPortable(await toPortableMutationCtx(ctx), args),
});

// Link a bank line to the outstanding book entry it clears.
export const matchBookEntry = authorizedMutation("reconciliation:matchBookEntry", mutation)({
  args: { txnId: v.id("financialTransactions"), journalLineId: v.id("journalLines") },
  returns: v.any(),
  handler: async (ctx, args) => matchBookEntryPortable(await toPortableMutationCtx(ctx), args),
});

export const unmatchBookEntry = authorizedMutation("reconciliation:unmatchBookEntry", mutation)({
  args: { txnId: v.id("financialTransactions") },
  returns: v.any(),
  handler: async (ctx, args) => unmatchBookEntryPortable(await toPortableMutationCtx(ctx), args),
});

// Mark a book entry cleared on a statement when the bank feed doesn't carry it.
export const setBookLineCleared = authorizedMutation("reconciliation:setBookLineCleared", mutation)({
  args: { id: v.id("reconciliationPeriods"), journalLineId: v.id("journalLines"), cleared: v.boolean() },
  returns: v.any(),
  handler: async (ctx, args) => setBookLineClearedPortable(await toPortableMutationCtx(ctx), args),
});

// What to look at before closing a period or locking the books through a date.
export const closeReadiness = authorizedQuery("reconciliation:closeReadiness", query)({
  args: { societyId: v.id("societies"), startDate: v.optional(v.string()), endDate: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => closeReadinessPortable(await toPortableQueryCtx(ctx), args),
});
