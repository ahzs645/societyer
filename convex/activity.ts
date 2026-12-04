import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { query, mutation } from "./_generated/server";
import { v } from "convex/values";
import { exportPagePortable, listPortable, listForRecordPortable, logPortable } from "../shared/functions/activity";
import { toPortableQueryCtx, toPortableMutationCtx } from "./lib/portable";

export const list = authorizedQuery("activity:list", query)({
  args: { societyId: v.id("societies"), limit: v.optional(v.number()) },
  returns: v.any(),
  handler: async (ctx, args) => listPortable(await toPortableQueryCtx(ctx), args),
});

export const listForRecord = authorizedQuery("activity:listForRecord", query)({
  args: {
    societyId: v.id("societies"),
    entityType: v.string(),
    subjectId: v.optional(v.string()),
    entityId: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  returns: v.any(),
  handler: async (ctx, args) => listForRecordPortable(await toPortableQueryCtx(ctx), args),
});

// One page of the whole audit log as CSV (a server-side export, all matching entries).
export const exportPage = authorizedQuery("activity:exportPage", query)({
  args: {
    societyId: v.id("societies"),
    from: v.optional(v.string()),
    to: v.optional(v.string()),
    entityType: v.optional(v.string()),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.object({ csv: v.string(), rowCount: v.number(), nextCursor: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => exportPagePortable(await toPortableQueryCtx(ctx), args),
});

export const log = authorizedMutation("activity:log", mutation)({
  args: {
    societyId: v.id("societies"),
    // Ignored: the entry names the signed-in person (shared/functions/activity.ts).
    actor: v.optional(v.string()),
    entityType: v.string(),
    subjectId: v.optional(v.string()),
    entityId: v.optional(v.string()),
    action: v.string(),
    summary: v.string(),
  },
  returns: v.any(),
  handler: async (ctx, args) => logPortable(await toPortableMutationCtx(ctx), args),
});
