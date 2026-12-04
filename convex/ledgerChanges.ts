import { authorizedQuery } from "./lib/authorizedServer";
import { v } from "convex/values";
import { query } from "./lib/untypedServer";
import { afterClosePortable, exportPagePortable, forRecordPortable, logPortable, recentPortable } from "../shared/functions/ledgerChanges";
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

const changeLogFilters = {
  societyId: v.id("societies"),
  from: v.optional(v.string()),
  to: v.optional(v.string()),
  recordTable: v.optional(v.string()),
  actorUserId: v.optional(v.string()),
  afterCloseOnly: v.optional(v.boolean()),
  cursor: v.optional(v.union(v.string(), v.null())),
};

// The books change log page: filtered, paged on the server.
export const log = authorizedQuery("ledgerChanges:log", query)({
  args: { ...changeLogFilters, pageSize: v.optional(v.number()) },
  returns: v.any(),
  handler: async (ctx, args) => logPortable(await toPortableQueryCtx(ctx), args),
});

// One page of the change log as CSV (a server-side export, all matching changes).
export const exportPage = authorizedQuery("ledgerChanges:exportPage", query)({
  args: changeLogFilters,
  returns: v.object({ csv: v.string(), rowCount: v.number(), nextCursor: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => exportPagePortable(await toPortableQueryCtx(ctx), args),
});

export const afterClose = authorizedQuery("ledgerChanges:afterClose", query)({
  args: { societyId: v.id("societies"), from: v.optional(v.string()), to: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => afterClosePortable(await toPortableQueryCtx(ctx), args),
});
