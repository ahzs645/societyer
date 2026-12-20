import { v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { toPortableMutationCtx, toPortableQueryCtx } from "./lib/portable";
import { buildConvexCapabilities } from "./providers/capabilities";
import { recoverySettings } from "./tables/recycleBin";
import * as bin from "../shared/functions/recycleBin";

const scope = { societyId: v.id("societies") };
const selection = { ...scope, ids: v.array(v.id("recycleEntries")) };
const batch = { ...scope, ids: v.array(v.string()), kind: v.union(v.literal("meetings"), v.literal("tasks")) };

export const list = authorizedQuery(
  "recycleBin:list",
  query,
)({
  args: { ...scope, cursor: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, args) => bin.list(await toPortableQueryCtx(ctx), args),
});
export const policy = authorizedQuery(
  "recycleBin:policy",
  query,
)({
  args: scope,
  returns: v.any(),
  handler: async (ctx, args) => bin.policy(await toPortableQueryCtx(ctx), args),
});
export const configure = authorizedMutation(
  "recycleBin:configure",
  mutation,
)({
  args: { ...scope, ...recoverySettings },
  returns: v.null(),
  handler: async (ctx, args) => bin.configure(await toPortableMutationCtx(ctx), args),
});
export const preview = authorizedQuery(
  "recycleBin:preview",
  query,
)({
  args: batch,
  returns: v.any(),
  handler: async (ctx, args) => bin.preview(await toPortableQueryCtx(ctx), args),
});
export const move = authorizedMutation(
  "recycleBin:move",
  mutation,
)({
  args: batch,
  returns: v.array(v.string()),
  handler: async (ctx, args) => bin.move(await toPortableMutationCtx(ctx), args),
});
export const restore = authorizedMutation(
  "recycleBin:restore",
  mutation,
)({
  args: selection,
  returns: v.object({ count: v.number(), skippedLinks: v.number(), review: v.boolean() }),
  handler: async (ctx, args) => bin.restore(await toPortableMutationCtx(ctx), args),
});
export const hold = authorizedMutation(
  "recycleBin:hold",
  mutation,
)({
  args: { ...selection, held: v.boolean(), reason: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => bin.hold(await toPortableMutationCtx(ctx), args),
});
export const purge = authorizedMutation(
  "recycleBin:purge",
  mutation,
)({
  args: {
    ...selection,
    cursor: v.optional(v.string()),
    empty: v.boolean(),
    reason: v.string(),
    confirmName: v.string(),
  },
  returns: v.number(),
  handler: async (ctx, args) => bin.purge(await toPortableMutationCtx(ctx, buildConvexCapabilities(ctx)), args),
});

// One transaction per group. Defer the next attempt before dispatch so a
// failed group cannot starve other workspaces or leave a partial purge.
export const sweep = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const now = Date.now();
    const due = await ctx.db
      .query("recycleEntries")
      .withIndex("by_due", (q) => q.gt("dueAt", 0).lte("dueAt", now))
      .take(50);
    for (const item of due) {
      const retryAt = now + 60 * 60_000;
      await ctx.db.patch(item._id, { dueAt: retryAt });
      await ctx.scheduler.runAfter(0, internal.recycleBin.expire, {
        societyId: item.societyId,
        id: item._id,
        retryAt,
      });
    }
  },
});
export const expire = internalMutation({
  args: { ...scope, id: v.id("recycleEntries"), retryAt: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { id, societyId, retryAt }) =>
    bin.expireEntry(await toPortableMutationCtx(ctx, buildConvexCapabilities(ctx)), id, societyId, retryAt),
});
