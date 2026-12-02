/**
 * The uploaded backup ZIP of a server-side import (convex/workspaceImportJob.ts)
 * and the job's state, shared by the authorized import functions
 * (convex/workspaceImport.ts) and the job's internal ones
 * (convex/workspaceImportJobs.ts).
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

export type ImportJob = Doc<"workspaceImportJobs">;

/** One step (action run) of the server-side copy; well inside a Node action's 10 minutes. */
export const STEP_BUDGET_MS = 5 * 60 * 1000;
type RunId = Id<"workspaceTransferRuns">;

export function jobFor(ctx: QueryCtx | MutationCtx, runId: RunId): Promise<ImportJob | null> {
  return ctx.db.query("workspaceImportJobs").withIndex("by_run", (q) => q.eq("runId", runId)).unique();
}

/** A job that is copying (or about to): its upload must stay, and a second start is refused. */
export const jobActive = (job: ImportJob | null) => job?.state === "queued" || job?.state === "running";

/** What the import page shows of the server-side copy. */
export function jobSummary(job: ImportJob | null) {
  if (!job) return null;
  return {
    state: job.state, phase: job.phase ?? null, done: job.done ?? 0, total: job.total ?? 0,
    error: job.error ?? null, attempts: job.attempts, updatedAtISO: job.updatedAtISO,
  };
}
export type ImportJobSummary = NonNullable<ReturnType<typeof jobSummary>>;

/** Deletes the run's uploaded pieces (rows and stored bytes); never a file some workspace claims. */
export async function deleteChunks(ctx: MutationCtx, runId: RunId): Promise<number> {
  const rows = await ctx.db.query("workspaceImportChunks").withIndex("by_run_index", (q) => q.eq("runId", runId)).collect();
  for (const row of rows) await deleteChunk(ctx, row);
  return rows.length;
}

export async function deleteChunk(ctx: MutationCtx, row: Doc<"workspaceImportChunks">) {
  const claimed = await ctx.db.query("storageOwnership").withIndex("by_storage", (q) => q.eq("storageId", row.storageId)).first();
  if (!claimed && await ctx.db.system.get(row.storageId)) await ctx.storage.delete(row.storageId);
  await ctx.db.delete(row._id);
}

/** Ends the job (cancelled, finalized) and removes its upload. */
export async function closeJob(ctx: MutationCtx, runId: RunId, state: "cancelled" | "ready") {
  const job = await jobFor(ctx, runId);
  if (job && job.state !== state && job.state !== "failed") await ctx.db.patch(job._id, { state, updatedAtISO: new Date().toISOString() });
  await deleteChunks(ctx, runId);
}
