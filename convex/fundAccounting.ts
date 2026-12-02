import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { query, mutation } from "./lib/untypedServer";
import { v } from "convex/values";
import {
  approveInterfundTransferPortable,
  grantCsjClaimPortable,
  grantOverviewPortable,
  interfundDefaultsPortable,
  interfundTransfersPortable,
  postGrantDeferralPortable,
  postInterfundTransferPortable,
  saveGrantBudgetLinesPortable,
  saveGrantDeferralSettingsPortable,
  saveInterfundTransferPortable,
  undoGrantDeferralPortable,
  voidInterfundTransferPortable,
} from "../shared/functions/fundAccounting";
import { toPortableMutationCtx, toPortableQueryCtx } from "./lib/portable";

// Grants and funds in the books (docs/finance/budgets-funds-grants.md).

export const grantOverview = authorizedQuery("fundAccounting:grantOverview", query)({
  args: { societyId: v.id("societies"), grantId: v.id("grants"), throughDate: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => grantOverviewPortable(await toPortableQueryCtx(ctx), args),
});

export const grantCsjClaim = authorizedQuery("fundAccounting:grantCsjClaim", query)({
  args: { societyId: v.id("societies"), grantId: v.id("grants") },
  returns: v.any(),
  handler: async (ctx, args) => grantCsjClaimPortable(await toPortableQueryCtx(ctx), args),
});

export const saveGrantBudgetLines = authorizedMutation("fundAccounting:saveGrantBudgetLines", mutation)({
  args: {
    societyId: v.id("societies"),
    grantId: v.id("grants"),
    lines: v.array(v.object({
      label: v.string(),
      budgetCents: v.number(),
      accountIds: v.optional(v.array(v.id("financialAccounts"))),
      eligible: v.optional(v.boolean()),
      notes: v.optional(v.string()),
    })),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => saveGrantBudgetLinesPortable(await toPortableMutationCtx(ctx), args),
});

export const saveGrantDeferralSettings = authorizedMutation("fundAccounting:saveGrantDeferralSettings", mutation)({
  args: {
    societyId: v.id("societies"),
    grantId: v.id("grants"),
    method: v.string(),
    deferredAccountId: v.optional(v.id("financialAccounts")),
    revenueAccountId: v.optional(v.id("financialAccounts")),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => saveGrantDeferralSettingsPortable(await toPortableMutationCtx(ctx), args),
});

export const postGrantDeferral = authorizedMutation("fundAccounting:postGrantDeferral", mutation)({
  args: {
    societyId: v.id("societies"),
    grantId: v.id("grants"),
    throughDate: v.string(),
    expectedAdjustmentCents: v.number(),
    note: v.optional(v.string()),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => postGrantDeferralPortable(await toPortableMutationCtx(ctx), args),
});

export const undoGrantDeferral = authorizedMutation("fundAccounting:undoGrantDeferral", mutation)({
  args: { societyId: v.id("societies"), id: v.id("grantDeferralReleases"), actingUserId: v.optional(v.id("users")) },
  returns: v.any(),
  handler: async (ctx, args) => undoGrantDeferralPortable(await toPortableMutationCtx(ctx), args),
});

export const interfundTransfers = authorizedQuery("fundAccounting:interfundTransfers", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => interfundTransfersPortable(await toPortableQueryCtx(ctx), args),
});

export const interfundDefaults = authorizedQuery("fundAccounting:interfundDefaults", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => interfundDefaultsPortable(await toPortableQueryCtx(ctx), args),
});

export const saveInterfundTransfer = authorizedMutation("fundAccounting:saveInterfundTransfer", mutation)({
  args: {
    societyId: v.id("societies"),
    id: v.optional(v.id("interfundTransfers")),
    date: v.string(),
    fromFundId: v.optional(v.id("fundRestrictions")),
    toFundId: v.optional(v.id("fundRestrictions")),
    amountCents: v.number(),
    reason: v.string(),
    fromAccountId: v.id("financialAccounts"),
    toAccountId: v.id("financialAccounts"),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => saveInterfundTransferPortable(await toPortableMutationCtx(ctx), args),
});

export const approveInterfundTransfer = authorizedMutation("fundAccounting:approveInterfundTransfer", mutation)({
  args: {
    societyId: v.id("societies"),
    id: v.id("interfundTransfers"),
    motionId: v.optional(v.id("motions")),
    resolutionId: v.optional(v.id("writtenResolutions")),
    note: v.optional(v.string()),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => approveInterfundTransferPortable(await toPortableMutationCtx(ctx), args),
});

export const postInterfundTransfer = authorizedMutation("fundAccounting:postInterfundTransfer", mutation)({
  args: { societyId: v.id("societies"), id: v.id("interfundTransfers"), actingUserId: v.optional(v.id("users")) },
  returns: v.any(),
  handler: async (ctx, args) => postInterfundTransferPortable(await toPortableMutationCtx(ctx), args),
});

export const voidInterfundTransfer = authorizedMutation("fundAccounting:voidInterfundTransfer", mutation)({
  args: { societyId: v.id("societies"), id: v.id("interfundTransfers"), actingUserId: v.optional(v.id("users")) },
  returns: v.any(),
  handler: async (ctx, args) => voidInterfundTransferPortable(await toPortableMutationCtx(ctx), args),
});
