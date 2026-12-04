import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { query, mutation, internalMutation } from "./lib/untypedServer";
import { v } from "convex/values";
import {
  overviewPortable,
  createManualAccountPortable,
  updateAccountPortable,
  linkLedgerAccountPortable,
  setArchivedPortable,
  accountTransactionsPortable,
  setGroupPortable,
  setParentPortable,
  mergePreviewPortable,
  mergeAccountsPortable,
  undoMergePortable,
  continueMergePortable,
  runMergeSteps,
} from "../shared/functions/bankAccounts";
import { toPortableQueryCtx, toPortableMutationCtx } from "./lib/portable";
import { internal } from "./_generated/api";
import type { SchedulerCtx } from "./lib/transactionJobScheduling";

/** A merge or undo with more to move continues in a scheduled step that expects the step it was given. */
async function scheduleNextMergeStep<T extends { more: boolean; mergeId: string; step: number }>(ctx: SchedulerCtx, result: T): Promise<T> {
  if (result.more) await ctx.scheduler.runAfter(0, internal.bankAccounts.runMergeStep, { mergeId: result.mergeId, step: result.step });
  return result;
}

// The Accounts page: money accounts with their source, feed health, balance
// and linked ledger account.
export const overview = authorizedQuery("bankAccounts:overview", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => overviewPortable(await toPortableQueryCtx(ctx), args),
});

// One account's bank lines for its side panel, newest first, a page at a time.
export const transactions = authorizedQuery("bankAccounts:transactions", query)({
  args: { id: v.id("financialAccounts"), offset: v.optional(v.number()), limit: v.optional(v.number()) },
  returns: v.any(),
  handler: async (ctx, args) => accountTransactionsPortable(await toPortableQueryCtx(ctx), args),
});

// Add a manual account; it becomes its own ledger account under the next free chart code.
export const createManualAccount = authorizedMutation("bankAccounts:createManualAccount", mutation)({
  args: {
    societyId: v.id("societies"),
    name: v.string(),
    kind: v.union(v.literal("bank"), v.literal("credit"), v.literal("payments"), v.literal("cash")),
    openingBalanceCents: v.number(),
    openingDate: v.string(),
    institution: v.optional(v.string()),
    lastFour: v.optional(v.string()),
    currency: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => createManualAccountPortable(await toPortableMutationCtx(ctx), args),
});

export const updateAccount = authorizedMutation("bankAccounts:updateAccount", mutation)({
  args: {
    id: v.id("financialAccounts"),
    name: v.optional(v.string()),
    institution: v.optional(v.string()),
    lastFour: v.optional(v.string()),
    // A personal card or account used to pay the organization's expenses: whose it is ("" clears).
    paidByName: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => updateAccountPortable(await toPortableMutationCtx(ctx), args),
});

export const linkLedgerAccount = authorizedMutation("bankAccounts:linkLedgerAccount", mutation)({
  args: {
    id: v.id("financialAccounts"),
    ledgerAccountId: v.optional(v.id("financialAccounts")),
    createLedgerAccount: v.optional(v.boolean()),
    unlink: v.optional(v.boolean()),
  },
  returns: v.any(),
  handler: async (ctx, args) => linkLedgerAccountPortable(await toPortableMutationCtx(ctx), args),
});

export const setArchived = authorizedMutation("bankAccounts:setArchived", mutation)({
  args: { id: v.id("financialAccounts"), archived: v.boolean() },
  returns: v.any(),
  handler: async (ctx, args) => setArchivedPortable(await toPortableMutationCtx(ctx), args),
});

export const setGroup = authorizedMutation("bankAccounts:setGroup", mutation)({
  args: { societyId: v.id("societies"), accountIds: v.array(v.id("financialAccounts")), groupName: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => setGroupPortable(await toPortableMutationCtx(ctx), args),
});

// Group an account under another (a sub-account), or back to the top level.
export const setParent = authorizedMutation("bankAccounts:setParent", mutation)({
  args: { id: v.id("financialAccounts"), parentAccountId: v.optional(v.id("financialAccounts")) },
  returns: v.any(),
  handler: async (ctx, args) => setParentPortable(await toPortableMutationCtx(ctx), args),
});

// What merging one account into another would move, or why it can't.
export const mergePreview = authorizedQuery("bankAccounts:mergePreview", query)({
  args: { sourceId: v.id("financialAccounts"), targetId: v.id("financialAccounts") },
  returns: v.any(),
  handler: async (ctx, args) => mergePreviewPortable(await toPortableQueryCtx(ctx), args),
});

// Merge a duplicate account into the one to keep. Undoable with undoMerge.
export const mergeAccounts = authorizedMutation("bankAccounts:mergeAccounts", mutation)({
  args: { sourceId: v.id("financialAccounts"), targetId: v.id("financialAccounts") },
  returns: v.any(),
  handler: async (ctx, args) => scheduleNextMergeStep(ctx, await mergeAccountsPortable(await toPortableMutationCtx(ctx), args)),
});

export const undoMerge = authorizedMutation("bankAccounts:undoMerge", mutation)({
  args: { mergeId: v.id("bankAccountMerges") },
  returns: v.any(),
  handler: async (ctx, args) => scheduleNextMergeStep(ctx, await undoMergePortable(await toPortableMutationCtx(ctx), args)),
});

// Resume a merge or undo that stopped (and, on the local runtimes, take its next steps).
export const continueMerge = authorizedMutation("bankAccounts:continueMerge", mutation)({
  args: { mergeId: v.id("bankAccountMerges") },
  returns: v.any(),
  handler: async (ctx, args) => scheduleNextMergeStep(ctx, await continueMergePortable(await toPortableMutationCtx(ctx), args)),
});

/** One scheduled step of a merge or undo; a step a resume has overtaken does nothing. */
export const runMergeStep = internalMutation({
  args: { mergeId: v.id("bankAccountMerges"), step: v.number() },
  returns: v.null(),
  handler: async (ctx: SchedulerCtx & Parameters<typeof toPortableMutationCtx>[0], args: { mergeId: string; step: number }) => {
    await scheduleNextMergeStep(ctx, await runMergeSteps(await toPortableMutationCtx(ctx), args.mergeId, args.step));
    return null;
  },
});
