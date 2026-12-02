import { authorizedQuery } from "./lib/authorizedServer";
import { v } from "convex/values";
import { query } from "./lib/untypedServer";
import { afterClosePortable, forRecordPortable, recentPortable } from "../shared/functions/ledgerChanges";
import { toPortableQueryCtx } from "./lib/portable";

export const forRecord = authorizedQuery("ledgerChanges:forRecord", query)({
  args: { societyId: v.id("societies"), recordTable: v.string(), recordId: v.string() },
  returns: v.any(),
  handler: async (ctx, args) => forRecordPortable(await toPortableQueryCtx(ctx), args),
});

export const recent = authorizedQuery("ledgerChanges:recent", query)({
  args: { societyId: v.id("societies"), limit: v.optional(v.number()) },
  returns: v.any(),
  handler: async (ctx, args) => recentPortable(await toPortableQueryCtx(ctx), args),
});

export const afterClose = authorizedQuery("ledgerChanges:afterClose", query)({
  args: { societyId: v.id("societies"), from: v.optional(v.string()), to: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => afterClosePortable(await toPortableQueryCtx(ctx), args),
});
