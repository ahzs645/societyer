import { defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * Workspace transfer bookkeeping (operator-only, see convex/workspaceTransfer.ts).
 * One run moves one source society into this deployment; the id map is the
 * source of truth for resume, rewrite, verification and abort.
 */
export const workspaceTransferTables = {
  workspaceTransferRuns: defineTable({
    label: v.string(),
    sourceDeployment: v.string(),
    sourceSocietyId: v.string(),
    destSocietyId: v.optional(v.id("societies")),
    status: v.union(
      v.literal("applying"), v.literal("applied"), v.literal("verified"),
      v.literal("finalized"), v.literal("aborting"), v.literal("aborted"),
    ),
    planDigest: v.string(),
    exportDigest: v.string(),
    schemaDigest: v.string(),
    plannedRows: v.number(),
    plannedFiles: v.number(),
    insertedRows: v.number(),
    rewrittenRows: v.number(),
    uploadedFiles: v.number(),
    boundMemberships: v.number(),
    // Held back from the quarantined society so its public pages stay dark.
    deferredPublicSlug: v.optional(v.string()),
    verifyCursor: v.optional(v.string()),
    verifyCheckedRows: v.optional(v.number()),
    verifyIssues: v.optional(v.number()),
    serverVerifiedAtISO: v.optional(v.string()),
    clientVerifiedAtISO: v.optional(v.string()),
    verificationSummary: v.optional(v.string()),
    note: v.optional(v.string()),
    createdAtISO: v.string(),
    updatedAtISO: v.string(),
    finishedAtISO: v.optional(v.string()),
    // "Start from a backup" (convex/workspaceImport.ts): a signed-in person's own
    // run from an in-app backup ZIP, bound to their login and the workspace it created.
    origin: v.optional(v.literal("backup-import")),
    ownerIssuer: v.optional(v.string()),
    ownerSubject: v.optional(v.string()),
    sourceName: v.optional(v.string()),
    workspaceName: v.optional(v.string()),
    sourceExportId: v.optional(v.string()),
    plannedFileBytes: v.optional(v.number()),
    uploadedFileBytes: v.optional(v.number()),
    sealedSecrets: v.optional(v.number()),
    ownerUserId: v.optional(v.id("users")),
    ownerMembership: v.optional(v.union(v.literal("imported"), v.literal("new"))),
    secretsOutcome: v.optional(v.string()),
  })
    .index("by_label", ["label"])
    .index("by_owner", ["ownerIssuer", "ownerSubject"])
    // Workspace deletion removes the runs that wrote a deleted workspace.
    .index("by_dest_society", ["destSocietyId"]),

  workspaceTransferIdMap: defineTable({
    runId: v.id("workspaceTransferRuns"),
    sourceTable: v.string(),
    sourceId: v.string(),
    // Polymorphic, so a string rather than v.id(); `_storage` rows hold storage ids.
    destId: v.string(),
    rewrittenAtISO: v.optional(v.string()),
  })
    .index("by_run_source", ["runId", "sourceId"])
    .index("by_run_dest", ["runId", "destId"]),

  // Progress counters of a run, one row per write slot. Batches run several at
  // a time; each writes only its own slot, so concurrent batches don't contend
  // on the run row. `completeApply` folds them into the run's own counters.
  workspaceTransferProgress: defineTable({
    runId: v.id("workspaceTransferRuns"),
    slot: v.number(),
    insertedRows: v.number(),
    rewrittenRows: v.number(),
    uploadedFiles: v.number(),
    uploadedFileBytes: v.number(),
  })
    .index("by_run_slot", ["runId", "slot"]),
};
