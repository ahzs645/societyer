import { defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * Workspace deletion bookkeeping (convex/workspaceDeletion.ts).
 *
 * `workspaceDeletions` is the tombstone: one row per deletion request, kept
 * after the purge as proof that the workspace was removed. It names the
 * workspace and who asked, and counts what was deleted; it holds none of the
 * workspace's records. `workspaceId` is a plain string so nothing points at a
 * removed row.
 *
 * `workspaceDeletionFiles` is the purge's queue of files to remove once the
 * rows are gone; each entry is deleted when its file is handled.
 */
export const workspaceDeletionTables = {
  workspaceDeletions: defineTable({
    workspaceId: v.string(),
    workspaceName: v.string(),
    requestedByUserId: v.optional(v.string()),
    requestedByName: v.optional(v.string()),
    requestedAtISO: v.string(),
    purgeAfterISO: v.string(),
    status: v.union(v.literal("scheduled"), v.literal("restored"), v.literal("purging"), v.literal("purged")),
    restoredAtISO: v.optional(v.string()),
    restoredByName: v.optional(v.string()),
    /** "schedule" once the 30 days are over, "owner" for "Delete permanently now". */
    purgeStartedBy: v.optional(v.union(v.literal("schedule"), v.literal("owner"))),
    purgeStartedAtISO: v.optional(v.string()),
    phase: v.optional(v.union(v.literal("rows"), v.literal("files"), v.literal("external"), v.literal("done"))),
    /** Position in the purge's table order (shared/workspaceDeletion.ts). */
    stepIndex: v.optional(v.number()),
    /** Rows deleted per table. */
    counts: v.record(v.string(), v.number()),
    filesDeleted: v.number(),
    /** Files another workspace also uses; left in place. */
    filesKeptShared: v.number(),
    externalObjectsDeleted: v.number(),
    externalObjectsFailed: v.number(),
    /** Rows found under this workspace's records that name another workspace; left in place. */
    foreignRowsSkipped: v.number(),
    lastProgressAtMs: v.optional(v.number()),
    purgedAtISO: v.optional(v.string()),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_status_purge", ["status", "purgeAfterISO"]),

  workspaceDeletionFiles: defineTable({
    deletionId: v.id("workspaceDeletions"),
    /** `convex`: a `_storage` id. `rustfs` / `r2`: an object key Societyer wrote under `societies/<workspace id>/`. */
    kind: v.union(v.literal("convex"), v.literal("rustfs"), v.literal("r2")),
    key: v.string(),
    attempts: v.number(),
  })
    .index("by_deletion_key", ["deletionId", "key"])
    .index("by_deletion_kind", ["deletionId", "kind"]),
};
