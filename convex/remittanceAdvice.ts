import { v } from "convex/values";
import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { mutation, query } from "./lib/untypedServer";
import { toPortableMutationCtx, toPortableQueryCtx } from "./lib/portable";
import {
  forRecordPortable,
  getPortable,
  sendPortable,
  setDefaultPortable,
  setVendorSettingPortable,
  settingsPortable,
  skipPortable,
} from "../shared/functions/remittanceAdvice";

// Remittance advice to payees (shared/functions/remittanceAdvice.ts).

export const forRecord = authorizedQuery("remittanceAdvice:forRecord", query)({
  args: { billId: v.optional(v.id("bills")), expenseReportId: v.optional(v.id("expenseReports")), batchId: v.optional(v.id("paymentBatches")) },
  returns: v.any(),
  handler: async (ctx, args) => forRecordPortable(await toPortableQueryCtx(ctx), args),
});

export const get = authorizedQuery("remittanceAdvice:get", query)({
  args: { ids: v.array(v.id("remittanceAdvices")) },
  returns: v.any(),
  handler: async (ctx, args) => getPortable(await toPortableQueryCtx(ctx), args),
});

export const settings = authorizedQuery("remittanceAdvice:settings", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => settingsPortable(await toPortableQueryCtx(ctx), args),
});

export const send = authorizedMutation("remittanceAdvice:send", mutation)({
  args: { id: v.id("remittanceAdvices"), to: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => sendPortable(await toPortableMutationCtx(ctx), args),
});

export const skip = authorizedMutation("remittanceAdvice:skip", mutation)({
  args: { id: v.id("remittanceAdvices") },
  returns: v.null(),
  handler: async (ctx, args) => skipPortable(await toPortableMutationCtx(ctx), args),
});

export const setDefault = authorizedMutation("remittanceAdvice:setDefault", mutation)({
  args: { societyId: v.id("societies"), setting: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => setDefaultPortable(await toPortableMutationCtx(ctx), args),
});

export const setVendorSetting = authorizedMutation("remittanceAdvice:setVendorSetting", mutation)({
  args: { vendorId: v.id("accountingCounterparties"), setting: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => setVendorSettingPortable(await toPortableMutationCtx(ctx), args),
});
