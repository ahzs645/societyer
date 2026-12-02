import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { query, mutation } from "./lib/untypedServer";
import { v } from "convex/values";
import {
  overviewPortable,
  worksheetPortable,
  saveSettingsPortable,
  markFiledPortable,
  reopenPortable,
  recordPaymentPortable,
  removePaymentPortable,
} from "../shared/functions/salesTax";
import { toPortableQueryCtx, toPortableMutationCtx } from "./lib/portable";

// GST/HST and PST returns and the public service bodies' rebate (shared/functions/salesTax.ts).
const returnKind = v.union(v.literal("gst_hst"), v.literal("bc_pst"), v.literal("psb_rebate"));
const adjustmentValidator = v.object({ line: v.string(), cents: v.number(), note: v.optional(v.string()) });

export const overview = authorizedQuery("salesTax:overview", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => overviewPortable(await toPortableQueryCtx(ctx), args),
});

export const worksheet = authorizedQuery("salesTax:worksheet", query)({
  args: {
    societyId: v.id("societies"),
    kind: returnKind,
    periodStart: v.string(),
    periodEnd: v.string(),
    adjustments: v.optional(v.array(adjustmentValidator)),
    claimCommission: v.optional(v.boolean()),
    excludedRebateKeys: v.optional(v.array(v.string())),
  },
  returns: v.any(),
  handler: async (ctx, args) => worksheetPortable(await toPortableQueryCtx(ctx), args),
});

export const saveSettings = authorizedMutation("salesTax:saveSettings", mutation)({
  args: {
    societyId: v.id("societies"),
    gstRegistered: v.optional(v.boolean()),
    gstFrequency: v.optional(v.string()),
    gstMethod: v.optional(v.string()),
    pstRegistered: v.optional(v.boolean()),
    pstFrequency: v.optional(v.string()),
    publicServiceBody: v.optional(v.string()),
    fundingYears: v.optional(v.array(v.object({ fiscalYearEnd: v.string(), governmentFundingCents: v.number(), totalRevenueCents: v.number() }))),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => saveSettingsPortable(await toPortableMutationCtx(ctx), args),
});

export const markFiled = authorizedMutation("salesTax:markFiled", mutation)({
  args: {
    societyId: v.id("societies"),
    kind: returnKind,
    periodStart: v.string(),
    periodEnd: v.string(),
    adjustments: v.optional(v.array(adjustmentValidator)),
    claimCommission: v.optional(v.boolean()),
    excludedRebateKeys: v.optional(v.array(v.string())),
    filedDate: v.string(),
    reference: v.optional(v.string()),
    notes: v.optional(v.string()),
    recordClaim: v.optional(v.boolean()),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => markFiledPortable(await toPortableMutationCtx(ctx), args),
});

export const reopen = authorizedMutation("salesTax:reopen", mutation)({
  args: { id: v.id("salesTaxReturns"), reason: v.string(), actingUserId: v.optional(v.id("users")) },
  returns: v.any(),
  handler: async (ctx, args) => reopenPortable(await toPortableMutationCtx(ctx), args),
});

export const recordPayment = authorizedMutation("salesTax:recordPayment", mutation)({
  args: {
    id: v.id("salesTaxReturns"),
    date: v.string(),
    accountId: v.id("financialAccounts"),
    reference: v.optional(v.string()),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => recordPaymentPortable(await toPortableMutationCtx(ctx), args),
});

export const removePayment = authorizedMutation("salesTax:removePayment", mutation)({
  args: { id: v.id("salesTaxReturns"), actingUserId: v.optional(v.id("users")) },
  returns: v.any(),
  handler: async (ctx, args) => removePaymentPortable(await toPortableMutationCtx(ctx), args),
});
