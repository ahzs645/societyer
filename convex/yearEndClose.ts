import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { v } from "convex/values";
import { mutation, query } from "./lib/untypedServer";
import {
  adjustmentsPortable,
  decideAdjustmentPortable,
  handoffPackPortable,
  overviewPortable,
  postAdjustmentPortable,
  postClosingEntryPortable,
  proposeAdjustmentPortable,
  reverseClosingEntryPortable,
  setCraCodesPortable,
  withdrawAdjustmentPortable,
  worksheetsPortable,
} from "../shared/functions/yearEndClose";
import { toPortableMutationCtx, toPortableQueryCtx } from "./lib/portable";

const adjustingLine = v.object({
  accountId: v.id("financialAccounts"),
  side: v.string(),
  amountCents: v.number(),
  description: v.optional(v.string()),
  fundRestrictionId: v.optional(v.id("fundRestrictions")),
});

export const overview = authorizedQuery("yearEndClose:overview", query)({
  args: {
    societyId: v.id("societies"),
    fiscalYear: v.optional(v.string()),
    unrestrictedEquityAccountId: v.optional(v.id("financialAccounts")),
    restrictedEquityAccountId: v.optional(v.id("financialAccounts")),
  },
  returns: v.any(),
  handler: async (ctx, args) => overviewPortable(await toPortableQueryCtx(ctx), args),
});

export const adjustments = authorizedQuery("yearEndClose:adjustments", query)({
  args: { societyId: v.id("societies"), status: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => adjustmentsPortable(await toPortableQueryCtx(ctx), args),
});

export const worksheets = authorizedQuery("yearEndClose:worksheets", query)({
  args: { societyId: v.id("societies"), fiscalYear: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => worksheetsPortable(await toPortableQueryCtx(ctx), args),
});

export const handoffPack = authorizedQuery("yearEndClose:handoffPack", query)({
  args: { societyId: v.id("societies"), fiscalYear: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => handoffPackPortable(await toPortableQueryCtx(ctx), args),
});

export const proposeAdjustment = authorizedMutation("yearEndClose:proposeAdjustment", mutation)({
  args: {
    societyId: v.id("societies"),
    date: v.string(),
    memo: v.string(),
    reason: v.string(),
    lines: v.array(adjustingLine),
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => proposeAdjustmentPortable(await toPortableMutationCtx(ctx), args),
});

export const withdrawAdjustment = authorizedMutation("yearEndClose:withdrawAdjustment", mutation)({
  args: { id: v.id("adjustingEntries"), actingUserId: v.optional(v.id("users")) },
  returns: v.any(),
  handler: async (ctx, args) => withdrawAdjustmentPortable(await toPortableMutationCtx(ctx), args),
});

export const decideAdjustment = authorizedMutation("yearEndClose:decideAdjustment", mutation)({
  args: { id: v.id("adjustingEntries"), decision: v.string(), note: v.optional(v.string()), actingUserId: v.optional(v.id("users")) },
  returns: v.any(),
  handler: async (ctx, args) => decideAdjustmentPortable(await toPortableMutationCtx(ctx), args),
});

export const postAdjustment = authorizedMutation("yearEndClose:postAdjustment", mutation)({
  args: { id: v.id("adjustingEntries"), actingUserId: v.optional(v.id("users")) },
  returns: v.any(),
  handler: async (ctx, args) => postAdjustmentPortable(await toPortableMutationCtx(ctx), args),
});

export const postClosingEntry = authorizedMutation("yearEndClose:postClosingEntry", mutation)({
  args: {
    societyId: v.id("societies"),
    fiscalYear: v.string(),
    unrestrictedEquityAccountId: v.optional(v.id("financialAccounts")),
    restrictedEquityAccountId: v.optional(v.id("financialAccounts")),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => postClosingEntryPortable(await toPortableMutationCtx(ctx), args),
});

export const reverseClosingEntry = authorizedMutation("yearEndClose:reverseClosingEntry", mutation)({
  args: { id: v.id("yearEndCloses"), reason: v.string(), actingUserId: v.optional(v.id("users")) },
  returns: v.any(),
  handler: async (ctx, args) => reverseClosingEntryPortable(await toPortableMutationCtx(ctx), args),
});

export const setCraCodes = authorizedMutation("yearEndClose:setCraCodes", mutation)({
  args: {
    accountId: v.id("financialAccounts"),
    gifiCode: v.optional(v.union(v.string(), v.null())),
    t3010Line: v.optional(v.union(v.string(), v.null())),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => setCraCodesPortable(await toPortableMutationCtx(ctx), args),
});
