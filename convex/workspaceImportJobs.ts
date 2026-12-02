/**
 * State of a backup import's server-side copy (the action is
 * convex/workspaceImportJob.ts), and the writes it makes.
 *
 * - A job runs as a chain of steps: each step is one action run of at most
 *   `STEP_BUDGET_MS`; it pauses between batches and the next step continues
 *   from the run's id map, so nothing is written twice.
 * - `beginStep` numbers each step and arms a watchdog: a step that dies (the
 *   action limit, a crash) is retried a few times, then the job fails.
 * - The copy writes through the same untrusted-import rules as the browser
 *   did (`importInsert`, `importRewrite`, `acceptImportFile`), and stops as
 *   soon as the person cancels the import (the run is no longer open).
 * - The uploaded ZIP is deleted when the copy is done, when it fails for good,
 *   when the import is cancelled or opened, and by `sweep` when an upload is
 *   abandoned.
 */
import { v } from "convex/values";
import { internalMutation, type MutationCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { completeApplyFor, loadRun, recordUploadedFiles, verifyRangePage, verifyRangesFinish, verifyRangesStart, type Run } from "./workspaceTransfer";
import { TRANSFER_BATCH } from "../shared/workspaceTransfer/batchLimits";
import { acceptImportFile, importInsert, importRewrite, requireOpen } from "./workspaceImport";
import { deleteChunk, deleteChunks, jobFor, type ImportJob } from "./lib/workspaceImportChunks";
import { insertResult, recordedFilesResult, slotArg, transferItem, uploadedFilesArg } from "./lib/workspaceTransferValidators";

const runArg = { runId: v.id("workspaceTransferRuns") };
const stepArg = { ...runArg, step: v.number() };

/** A step not heard from by then is presumed dead (the action limit plus a margin). */
const WATCHDOG_MS = 12 * 60 * 1000;
const MAX_ATTEMPTS = 3;
/** Uploads older than this whose copy isn't running are removed by `sweep`. */
const ABANDONED_MS = 24 * 60 * 60 * 1000;

async function importRun(ctx: MutationCtx, runId: Id<"workspaceTransferRuns">): Promise<Run> {
  const run = await loadRun(ctx, runId);
  if (run.origin !== "backup-import") throw new Error("Not a backup import.");
  requireOpen(run);
  return run;
}

/**
 * Starts the next step of a queued or running job: returns what the action needs
 * (the upload's pieces, the plan it must arrive at), or null when the job has
 * nothing to do (cancelled, done, failed, or the import was cancelled or opened).
 */
export const beginStep = internalMutation({
  args: runArg,
  returns: v.union(v.null(), v.object({
    step: v.number(), zipBytes: v.number(), chunkBytes: v.number(), sourceSocietyId: v.string(), planDigest: v.string(),
    applied: v.boolean(), verifying: v.boolean(), verifyChecked: v.number(), verified: v.boolean(), planned: v.number(),
    chunks: v.array(v.object({ index: v.number(), size: v.number(), storageId: v.id("_storage") })),
  })),
  handler: async (ctx, { runId }) => {
    const job = await jobFor(ctx, runId);
    if (!job || (job.state !== "queued" && job.state !== "running")) return null;
    const run = await ctx.db.get(runId);
    if (!run || run.origin !== "backup-import" || run.status === "finalized" || run.status === "aborting" || run.status === "aborted") {
      await ctx.db.patch(job._id, { state: "cancelled", updatedAtISO: new Date().toISOString() });
      await deleteChunks(ctx, runId);
      return null;
    }
    const now = new Date().toISOString();
    const step = job.step + 1;
    await ctx.db.patch(job._id, { state: "running", step, heartbeatAtISO: now, updatedAtISO: now });
    await ctx.scheduler.runAfter(WATCHDOG_MS, internal.workspaceImportJobs.watchdog, { runId, step });
    const chunks = await ctx.db.query("workspaceImportChunks").withIndex("by_run_index", (q) => q.eq("runId", runId)).collect();
    let verifyChecked = 0;
    for (const row of await ctx.db.query("workspaceTransferProgress").withIndex("by_run_slot", (q) => q.eq("runId", runId)).take(TRANSFER_BATCH.slots)) verifyChecked += row.verifyChecked ?? 0;
    return {
      step, zipBytes: job.zipBytes, chunkBytes: job.chunkBytes, sourceSocietyId: run.sourceSocietyId, planDigest: run.planDigest,
      // Already copied as far as the id map goes: the step only verifies (or continues a verification).
      applied: run.status === "applied" || run.status === "verified",
      verifying: run.verifySlots !== undefined, verifyChecked,
      verified: Boolean(run.serverVerifiedAtISO) && !run.verifyIssues,
      planned: run.plannedRows + run.plannedFiles,
      chunks: chunks.map((chunk) => ({ index: chunk.index, size: chunk.size, storageId: chunk.storageId })),
    };
  },
});

/** The current step's phase and counts, for the import page. */
export const report = internalMutation({
  args: { ...stepArg, phase: v.string(), done: v.number(), total: v.number() },
  returns: v.null(),
  handler: async (ctx, { runId, step, phase, done, total }) => {
    const job = await jobFor(ctx, runId);
    if (!job || job.step !== step || job.state !== "running") return null;
    const now = new Date().toISOString();
    await ctx.db.patch(job._id, { phase, done, total, heartbeatAtISO: now, updatedAtISO: now });
    return null;
  },
});

/** The step used its time: the next one continues. */
export const pause = internalMutation({
  args: stepArg,
  returns: v.null(),
  handler: async (ctx, { runId, step }) => {
    const job = await jobFor(ctx, runId);
    if (!job || job.step !== step || job.state !== "running") return null;
    await ctx.scheduler.runAfter(0, internal.workspaceImportJob.step, { runId });
    return null;
  },
});

async function failStep(ctx: MutationCtx, job: ImportJob, error: string, permanent: boolean) {
  const now = new Date().toISOString();
  const attempts = job.attempts + 1;
  if (!permanent && attempts < MAX_ATTEMPTS) {
    await ctx.db.patch(job._id, { attempts, error, updatedAtISO: now });
    await ctx.scheduler.runAfter(attempts * 15_000, internal.workspaceImportJob.step, { runId: job.runId });
    return;
  }
  await ctx.db.patch(job._id, { state: "failed", attempts, error, updatedAtISO: now });
  // Choosing the file again uploads it again; nothing written so far is lost.
  await deleteChunks(ctx, job.runId);
}

/** The step stopped with an error: retried unless it is permanent (a damaged or different backup, a refused record). */
export const fail = internalMutation({
  args: { ...stepArg, error: v.string(), permanent: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { runId, step, error, permanent }) => {
    const job = await jobFor(ctx, runId);
    if (!job || job.step !== step || job.state !== "running") return null;
    const run = await ctx.db.get(runId);
    if (!run || run.status === "aborting" || run.status === "aborted" || run.status === "finalized") {
      await ctx.db.patch(job._id, { state: "cancelled", updatedAtISO: new Date().toISOString() });
      await deleteChunks(ctx, runId);
      return null;
    }
    await failStep(ctx, job, error.slice(0, 1000), permanent);
    return null;
  },
});

/** Copied and verified: the workspace waits for its owner to open it (`workspaceImport:finalize`). */
export const ready = internalMutation({
  args: stepArg,
  returns: v.null(),
  handler: async (ctx, { runId, step }) => {
    const job = await jobFor(ctx, runId);
    if (!job || job.step !== step || job.state !== "running") return null;
    const now = new Date().toISOString();
    await ctx.db.patch(job._id, { state: "ready", phase: "ready", error: undefined, updatedAtISO: now });
    await deleteChunks(ctx, runId);
    return null;
  },
});

/** A step that never reported back (the action died): counts as a failed attempt. */
export const watchdog = internalMutation({
  args: stepArg,
  returns: v.null(),
  handler: async (ctx, { runId, step }) => {
    const job = await jobFor(ctx, runId);
    if (!job || job.step !== step || job.state !== "running") return null;
    await failStep(ctx, job, "The copy stopped unexpectedly (it may have run out of memory or time).", false);
    return null;
  },
});

/** Removes uploads nobody is copying any more (abandoned uploads, cancelled or failed imports). Daily cron. */
export const sweep = internalMutation({
  args: {},
  returns: v.object({ deleted: v.number() }),
  handler: async (ctx) => {
    const cutoff = new Date(Date.now() - ABANDONED_MS).toISOString();
    let deleted = 0;
    for (const chunk of await ctx.db.query("workspaceImportChunks").order("asc").take(200)) {
      if (chunk.createdAtISO > cutoff) break;
      const job = await jobFor(ctx, chunk.runId);
      if (job?.state === "queued" || job?.state === "running") continue;
      await deleteChunk(ctx, chunk);
      deleted += 1;
    }
    if (deleted === 200) await ctx.scheduler.runAfter(0, internal.workspaceImportJobs.sweep, {});
    return { deleted };
  },
});

// ---------------------------------------------------------------- the copy's writes (the engine's destination)

export const insertBatch = internalMutation({
  args: { ...runArg, ...slotArg, items: v.array(transferItem) },
  returns: v.array(insertResult),
  handler: async (ctx, { runId, items, slot }) => {
    await importRun(ctx, runId);
    return importInsert(ctx, runId, items, slot);
  },
});

export const rewriteBatch = internalMutation({
  args: { ...runArg, ...slotArg, items: v.array(transferItem) },
  returns: v.number(),
  handler: async (ctx, { runId, items, slot }) => {
    await importRun(ctx, runId);
    return importRewrite(ctx, runId, items, slot);
  },
});

export const recordFiles = internalMutation({
  args: { ...runArg, ...slotArg, files: uploadedFilesArg },
  returns: recordedFilesResult,
  handler: async (ctx, { runId, slot, files }) => {
    await importRun(ctx, runId);
    return recordUploadedFiles(ctx, runId, files, slot, acceptImportFile);
  },
});

/** Deletes stored files of a step that failed before recording them (their ids are not in the id map). */
export const discardStored = internalMutation({
  args: { storageIds: v.array(v.string()) },
  returns: v.null(),
  handler: async (ctx, { storageIds }) => {
    for (const raw of storageIds.slice(0, 20)) {
      const storageId = ctx.db.system.normalizeId("_storage", raw);
      if (!storageId) continue;
      const claimed = await ctx.db.query("storageOwnership").withIndex("by_storage", (q) => q.eq("storageId", storageId)).first();
      const chunk = await ctx.db.query("workspaceImportChunks").withIndex("by_storage", (q) => q.eq("storageId", storageId)).first();
      if (!claimed && !chunk && await ctx.db.system.get(storageId)) await ctx.storage.delete(storageId);
    }
    return null;
  },
});

export const completeApply = internalMutation({
  args: runArg,
  returns: v.null(),
  handler: async (ctx, { runId }) => {
    await importRun(ctx, runId);
    return completeApplyFor(ctx, runId);
  },
});

/** Verification in key ranges checked side by side (convex/workspaceTransfer.ts `verifyRangesStart`). */
export const verifyStart = internalMutation({
  args: { ...runArg, boundaries: v.array(v.string()) },
  returns: v.object({ slots: v.number() }),
  handler: async (ctx, { runId, boundaries }) => {
    await importRun(ctx, runId);
    return verifyRangesStart(ctx, runId, boundaries);
  },
});

export const verifyRange = internalMutation({
  args: { ...runArg, slot: v.number() },
  returns: v.object({ checked: v.number(), issues: v.array(v.string()), isDone: v.boolean() }),
  handler: async (ctx, { runId, slot }) => {
    await importRun(ctx, runId);
    return verifyRangePage(ctx, runId, slot);
  },
});

export const verifyFinish = internalMutation({
  args: runArg,
  returns: v.object({ isDone: v.boolean(), checked: v.number(), totalIssues: v.number() }),
  handler: async (ctx, { runId }) => {
    await importRun(ctx, runId);
    return verifyRangesFinish(ctx, runId);
  },
});
