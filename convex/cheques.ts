import { v } from "convex/values";
import { makeFunctionReference } from "convex/server";
import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { internalMutation, mutation, query } from "./lib/untypedServer";
import { toPortableMutationCtx, toPortableQueryCtx } from "./lib/portable";
import {
  backfillPortable,
  backfillStep,
  clearManyPortable,
  clearPortable,
  createPortable,
  forTransactionPortable,
  nextNumberPortable,
  outstandingForAccountPortable,
  payOptionsPortable,
  registerPortable,
  stopPortable,
  unclearPortable,
  updatePortable,
  voidPortable,
} from "../shared/functions/cheques";

// The cheque register (shared/functions/cheques.ts).

const signer = v.object({ name: v.string(), userId: v.optional(v.id("users")), title: v.optional(v.string()) });
type SchedulerCtx = { scheduler: { runAfter: (delayMs: number, fn: unknown, args: Record<string, unknown>) => Promise<unknown> } };
const backfillStepRef = makeFunctionReference<"mutation">("cheques:backfillStepInternal");

export const register = authorizedQuery("cheques:register", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => registerPortable(await toPortableQueryCtx(ctx), args),
});

export const nextNumber = authorizedQuery("cheques:nextNumber", query)({
  args: { societyId: v.id("societies"), bankAccountId: v.id("financialAccounts"), number: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => nextNumberPortable(await toPortableQueryCtx(ctx), args),
});

export const forTransaction = authorizedQuery("cheques:forTransaction", query)({
  args: { id: v.id("financialTransactions") },
  returns: v.any(),
  handler: async (ctx, args) => forTransactionPortable(await toPortableQueryCtx(ctx), args),
});

export const outstandingForAccount = authorizedQuery("cheques:outstandingForAccount", query)({
  args: { societyId: v.id("societies"), bankAccountId: v.id("financialAccounts") },
  returns: v.any(),
  handler: async (ctx, args) => outstandingForAccountPortable(await toPortableQueryCtx(ctx), args),
});

export const payOptions = authorizedQuery("cheques:payOptions", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => payOptionsPortable(await toPortableQueryCtx(ctx), args),
});

export const create = authorizedMutation("cheques:create", mutation)({
  args: {
    societyId: v.id("societies"),
    bankAccountId: v.id("financialAccounts"),
    number: v.string(),
    date: v.string(),
    pays: v.string(),
    billIds: v.optional(v.array(v.id("bills"))),
    expenseReportId: v.optional(v.id("expenseReports")),
    expenseAccountId: v.optional(v.id("financialAccounts")),
    accountId: v.optional(v.id("financialAccounts")),
    payableItemId: v.optional(v.id("payableItems")),
    vendorId: v.optional(v.id("accountingCounterparties")),
    payeeName: v.optional(v.string()),
    amountCents: v.optional(v.number()),
    memo: v.optional(v.string()),
    signers: v.optional(v.array(signer)),
  },
  returns: v.any(),
  handler: async (ctx, args) => createPortable(await toPortableMutationCtx(ctx), args),
});

export const update = authorizedMutation("cheques:update", mutation)({
  args: { id: v.id("cheques"), signers: v.optional(v.array(signer)), memo: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => updatePortable(await toPortableMutationCtx(ctx), args),
});

export const voidCheque = authorizedMutation("cheques:voidCheque", mutation)({
  args: { id: v.id("cheques"), reason: v.string(), date: v.optional(v.string()), reissueNumber: v.optional(v.string()), reissueDate: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => voidPortable(await toPortableMutationCtx(ctx), args),
});

export const stop = authorizedMutation("cheques:stop", mutation)({
  args: { id: v.id("cheques"), reason: v.string(), date: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => stopPortable(await toPortableMutationCtx(ctx), args),
});

export const clear = authorizedMutation("cheques:clear", mutation)({
  args: { id: v.id("cheques"), financialTransactionId: v.id("financialTransactions") },
  returns: v.null(),
  handler: async (ctx, args) => clearPortable(await toPortableMutationCtx(ctx), args),
});

export const clearMany = authorizedMutation("cheques:clearMany", mutation)({
  args: { societyId: v.id("societies"), pairs: v.array(v.object({ chequeId: v.id("cheques"), financialTransactionId: v.id("financialTransactions") })) },
  returns: v.any(),
  handler: async (ctx, args) => clearManyPortable(await toPortableMutationCtx(ctx), args),
});

export const unclear = authorizedMutation("cheques:unclear", mutation)({
  args: { id: v.id("cheques") },
  returns: v.null(),
  handler: async (ctx, args) => unclearPortable(await toPortableMutationCtx(ctx), args),
});

/** One step from the screen; on hosted Convex the rest continues on the scheduler. */
export const backfill = authorizedMutation("cheques:backfill", mutation)({
  args: { societyId: v.id("societies"), restart: v.optional(v.boolean()) },
  returns: v.any(),
  handler: async (ctx: SchedulerCtx & Parameters<typeof toPortableMutationCtx>[0], args: { societyId: string; restart?: boolean }) => {
    const result = await backfillPortable(await toPortableMutationCtx(ctx), args);
    if (!result.done) await ctx.scheduler.runAfter(0, backfillStepRef, { societyId: args.societyId });
    return result;
  },
});

/** A scheduled step of the bring-in; it stops once the register's state says done. */
export const backfillStepInternal = internalMutation({
  args: { societyId: v.id("societies") },
  returns: v.null(),
  handler: async (ctx: SchedulerCtx & Parameters<typeof toPortableMutationCtx>[0], args: { societyId: string }) => {
    const result = await backfillStep(await toPortableMutationCtx(ctx), args.societyId);
    if (!result.done) await ctx.scheduler.runAfter(0, backfillStepRef, { societyId: args.societyId });
    return null;
  },
});

/**
 * After a deploy: start the bring-in for every workspace, a page of
 * workspaces at a time (`npx convex run --prod cheques:backfillAllInternal`).
 */
export const backfillAllInternal = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  returns: v.null(),
  handler: async (ctx: SchedulerCtx & { db: { query: (table: string) => { paginate: (opts: { numItems: number; cursor: string | null }) => Promise<{ page: Array<{ _id: string }>; isDone: boolean; continueCursor: string }> } } }, args: { cursor?: string | null }) => {
    const page = await ctx.db.query("societies").paginate({ numItems: 25, cursor: args.cursor ?? null });
    for (const society of page.page) await ctx.scheduler.runAfter(0, backfillStepRef, { societyId: society._id });
    if (!page.isDone) await ctx.scheduler.runAfter(0, makeFunctionReference<"mutation">("cheques:backfillAllInternal"), { cursor: page.continueCursor });
    return null;
  },
});
