/**
 * Depreciation of register assets (shared/functions/depreciation.ts). The
 * daily run for schedules set to post themselves is in
 * convex/recurringSchedules.ts.
 */
import { v } from "convex/values";
import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { mutation, query } from "./lib/untypedServer";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { toPortableMutationCtx, toPortableQueryCtx } from "./lib/portable";
import {
  disposePortable,
  postThroughPortable,
  removeSchedulePortable,
  saveSchedulePortable,
  workspacePortable,
  type SaveDepreciationArgs,
} from "../shared/functions/depreciation";

export const workspace = authorizedQuery("depreciation:workspace", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx: QueryCtx, args: { societyId: string }) => workspacePortable(await toPortableQueryCtx(ctx), args),
});

export const saveSchedule = authorizedMutation("depreciation:saveSchedule", mutation)({
  args: {
    societyId: v.id("societies"),
    id: v.optional(v.id("assetDepreciationSchedules")),
    assetId: v.id("assets"),
    method: v.string(),
    frequency: v.string(),
    costCents: v.number(),
    residualCents: v.number(),
    inServiceDate: v.string(),
    usefulLifeMonths: v.optional(v.number()),
    ratePercent: v.optional(v.number()),
    halfYearRule: v.boolean(),
    assetAccountId: v.id("financialAccounts"),
    accumulatedAccountId: v.optional(v.id("financialAccounts")),
    expenseAccountId: v.optional(v.id("financialAccounts")),
    gainLossAccountId: v.optional(v.id("financialAccounts")),
    autoPost: v.boolean(),
  },
  returns: v.any(),
  handler: async (ctx: MutationCtx, args: SaveDepreciationArgs) => saveSchedulePortable(await toPortableMutationCtx(ctx), args),
});

export const removeSchedule = authorizedMutation("depreciation:removeSchedule", mutation)({
  args: { id: v.id("assetDepreciationSchedules") },
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: { id: string }) => removeSchedulePortable(await toPortableMutationCtx(ctx), args),
});

export const postThrough = authorizedMutation("depreciation:postThrough", mutation)({
  args: { id: v.id("assetDepreciationSchedules"), throughDate: v.optional(v.string()), catchUpDate: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx: MutationCtx, args: { id: string; throughDate?: string; catchUpDate?: string }) => postThroughPortable(await toPortableMutationCtx(ctx), args),
});

export const dispose = authorizedMutation("depreciation:dispose", mutation)({
  args: {
    id: v.id("assetDepreciationSchedules"),
    disposalDate: v.string(),
    proceedsCents: v.number(),
    proceedsAccountId: v.optional(v.id("financialAccounts")),
    gainLossAccountId: v.optional(v.id("financialAccounts")),
    catchUpDate: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx: MutationCtx, args: Parameters<typeof disposePortable>[1]) => disposePortable(await toPortableMutationCtx(ctx), args),
});
