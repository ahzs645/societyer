"use node";

/**
 * The server-side copy of "Start from a backup" (state and writes in
 * convex/workspaceImportJobs.ts; started by `workspaceImport:startJob`).
 *
 * One step reads the uploaded ZIP from its pieces in storage, checks it exactly
 * as the browser does (shared/workspaceTransfer/appBackup.ts: paths, entry
 * count, unpacked size, every checksum in the manifest, row and file caps) plus
 * the ZIP itself (no ZIP64, entries inside the file, deflate bounded by each
 * entry's recorded size, CRC-32), plans it, and refuses to go on unless the plan
 * is the one the person previewed (`planDigest`). Then it runs the shared engine
 * (shared/workspaceTransfer/engine.ts) against the import's internal writes, a
 * few batches at a time, and verifies the copy. It stops between batches after
 * `STEP_BUDGET_MS` and the next step continues from the id map.
 *
 * Files go from the ZIP's pieces into storage without being copied (stored
 * entries are Blob slices); storage's own SHA-256 is checked against the
 * manifest's when each file is recorded.
 */
import { webcrypto } from "node:crypto";
import { v } from "convex/values";
import { internalAction, type ActionCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { openZip, ZipFormatError } from "../src/lib/zipStream";
import { entryReader } from "../shared/workspaceTransfer/storedZipReader";
import { ChunkedZipSource } from "../shared/workspaceTransfer/chunkedZip";
import {
  BACKUP_IMPORT_LIMITS, BackupFormatError, isAppBackupLayout, planAppBackup, readAppBackup,
  type AppBackupFile,
} from "../shared/workspaceTransfer/appBackup";
import { applyPlan, ApplyPaused, inPool, loadIdMap, type ApplyProgress, type TransferDestination, type TransferPlan } from "../shared/workspaceTransfer/engine";
import { TRANSFER_BATCH } from "../shared/workspaceTransfer/batchLimits";
import { TRANSFER_VALIDATORS } from "./lib/workspaceTransferValidators";
import { STEP_BUDGET_MS } from "./lib/workspaceImportChunks";

// The shared code hashes with WebCrypto's global `crypto` (present from Node 19).
if (!(globalThis as { crypto?: Crypto }).crypto) Object.assign(globalThis, { crypto: webcrypto });

type RunId = Id<"workspaceTransferRuns">;
type Chunk = { index: number; size: number; storageId: Id<"_storage"> };
type Begin = {
  step: number; zipBytes: number; chunkBytes: number; sourceSocietyId: string; planDigest: string; chunks: Chunk[];
  applied: boolean; verifying: boolean; verified: boolean; verifyChecked: number; planned: number;
};

/** A problem with the backup or a record in it: retrying won't help. */
class Permanent extends Error {}

function engineDestination(ctx: ActionCtx, runId: RunId): TransferDestination {
  const mutations: Record<string, (args: Record<string, unknown>) => Promise<unknown>> = {
    "workspaceTransfer:insertBatch": (args) => ctx.runMutation(internal.workspaceImportJobs.insertBatch, args),
    "workspaceTransfer:rewriteBatch": (args) => ctx.runMutation(internal.workspaceImportJobs.rewriteBatch, args),
    "workspaceTransfer:recordFiles": (args) => ctx.runMutation(internal.workspaceImportJobs.recordFiles, args),
    "workspaceTransfer:completeApply": (args) => ctx.runMutation(internal.workspaceImportJobs.completeApply, args),
  };
  return {
    query: async (name, args) => {
      if (name !== "workspaceTransfer:idMapPage" || args.runId !== runId) throw new Error(`The server copy can't read ${name}.`);
      return ctx.runQuery(internal.workspaceTransfer.idMapPage, { runId, cursor: (args.cursor as string | null) ?? null });
    },
    mutation: async (name, args) => {
      const call = mutations[name];
      if (!call || args.runId !== runId) throw new Error(`The server copy can't call ${name}.`);
      return call(args);
    },
    uploadFiles: () => Promise.reject(new Error("The server copy stores files directly.")),
  };
}

const message = (error: unknown) => error instanceof Error && error.message ? error.message : String(error);
/** Refusals of the backup or of a record in it (the engine's and the import guard's wording). */
const permanentError = (error: unknown) => error instanceof Permanent || error instanceof BackupFormatError || error instanceof ZipFormatError
  || /^(Refused |A backup import doesn't|The import sent more|The import's files|A file is larger|.* rows can't be inserted|This backup)/.test(message(error))
  || /doesn't match its checksum|arrived with a different checksum|required reference/.test(message(error));

export const step = internalAction({
  args: { runId: v.id("workspaceTransferRuns") },
  returns: v.null(),
  handler: async (ctx, { runId }) => {
    const startedAt = Date.now();
    const deadline = startedAt + STEP_BUDGET_MS;
    const job: Begin | null = await ctx.runMutation(internal.workspaceImportJobs.beginStep, { runId });
    if (!job) return null;
    const stepNo = job.step;
    let lastReport = 0;
    let lastPhase = "";
    const report = async (phase: string, done: number, total: number, force = false) => {
      const now = Date.now();
      if (!force && phase === lastPhase && now - lastReport < 1500) return;
      lastReport = now;
      lastPhase = phase;
      await ctx.runMutation(internal.workspaceImportJobs.report, { runId, step: stepNo, phase, done, total });
    };
    try {
      if (!job.applied) await copy(ctx, runId, job, deadline, report);
      if (!job.verified) await verify(ctx, runId, job, deadline, report);
      await ctx.runMutation(internal.workspaceImportJobs.ready, { runId, step: stepNo });
    } catch (error) {
      if (error instanceof ApplyPaused) {
        await ctx.runMutation(internal.workspaceImportJobs.pause, { runId, step: stepNo });
        return null;
      }
      console.error(`backup import ${runId} step ${stepNo}: ${message(error)}`);
      await ctx.runMutation(internal.workspaceImportJobs.fail, { runId, step: stepNo, error: message(error), permanent: permanentError(error) });
    }
    return null;
  },
});

/**
 * The server's check of everything the run wrote, in key ranges side by side
 * (continues a check an earlier step began).
 */
async function verify(ctx: ActionCtx, runId: RunId, job: Begin, deadline: number, report: (phase: string, done: number, total: number, force?: boolean) => Promise<void>) {
  let checked = job.applied && job.verifying ? job.verifyChecked : 0;
  await report("verify", checked, job.planned, true);
  if (!(job.applied && job.verifying)) {
    // Even ranges of the id map's source ids (any cut covers every row; this one splits the work evenly).
    const ids = [...(await loadIdMap(engineDestination(ctx, runId), runId)).keys()].sort();
    const slots = Math.max(1, Math.min(TRANSFER_BATCH.slots, Math.ceil(ids.length / 2000)));
    const boundaries = Array.from({ length: slots - 1 }, (_, index) => ids[Math.floor(((index + 1) * ids.length) / slots) - 1]);
    await ctx.runMutation(internal.workspaceImportJobs.verifyStart, { runId, boundaries: [...new Set(boundaries)] });
  }
  const issues: string[] = [];
  await inPool(Array.from({ length: TRANSFER_BATCH.slots }, (_, slot) => slot), TRANSFER_BATCH.slots, async (slot) => {
    for (;;) {
      if (Date.now() > deadline) throw new ApplyPaused();
      let page: { checked: number; issues: string[]; isDone: boolean };
      try {
        page = await ctx.runMutation(internal.workspaceImportJobs.verifyRange, { runId, slot });
      } catch (error) {
        if (/No such verification range/.test(message(error))) return;
        throw error;
      }
      checked += page.checked;
      issues.push(...page.issues);
      await report("verify", checked, job.planned);
      if (page.isDone) return;
    }
  });
  const finished = await ctx.runMutation(internal.workspaceImportJobs.verifyFinish, { runId });
  if (issues.length || finished.totalIssues || !finished.isDone) {
    throw new Permanent(`The copied records didn't pass their check: ${issues.slice(0, 3).join("; ") || `${finished.totalIssues} problems`}`);
  }
}

async function copy(ctx: ActionCtx, runId: RunId, job: Begin, deadline: number, report: (phase: string, done: number, total: number, force?: boolean) => Promise<void>) {
  await report("read", 0, 1, true);
  const source = new ChunkedZipSource(job.chunks, job.zipBytes, job.chunkBytes, async (chunk) => {
    const blob = await ctx.storage.get(chunk.storageId);
    if (!blob) throw new Error("A piece of the uploaded backup is missing; choose the file again.");
    return blob;
  });
  if (job.zipBytes > BACKUP_IMPORT_LIMITS.zipBytes) throw new Permanent("The backup is larger than an import accepts.");
  const entries = await openZip(source);
  const reader = entryReader(source, entries);
  if (!isAppBackupLayout(reader.names())) throw new Permanent("This ZIP isn't a Societyer backup.");
  let recordBytes = 0;
  for (const name of reader.names()) if (!name.startsWith("files/")) recordBytes += reader.size(name) ?? 0;
  if (recordBytes > BACKUP_IMPORT_LIMITS.serverRecordBytes) throw new Permanent("This backup's records are too large to copy on the server.");
  const backup = await readAppBackup(reader);
  const planned = await planAppBackup(backup, TRANSFER_VALIDATORS, { sourceSocietyId: job.sourceSocietyId });
  if (planned.report.planDigest !== job.planDigest) throw new Permanent("The uploaded file isn't the backup that was checked. Choose the same file again.");
  if (!planned.report.ok) throw new Permanent("This backup can't be imported; see the problems listed when you choose it.");
  const plan: TransferPlan<AppBackupFile> = { ...planned, readFile: (file) => reader.read(file.archivePath) };
  const stored: string[] = [];
  try {
    await applyPlan(plan, engineDestination(ctx, runId), {
      begin: async () => runId,
      deadline,
      onProgress: (progress: ApplyProgress) => { void report(progress.phase, progress.done, progress.total).catch(() => undefined); },
      storeFiles: async (files) => {
        const ids = await Promise.all(files.map(async (file) => String(await ctx.storage.store(await reader.blob(file.archivePath, file.contentType)))));
        stored.push(...ids);
        return ids;
      },
    });
  } catch (error) {
    // Files stored by a group that never got recorded would otherwise stay behind.
    if (stored.length) await ctx.runMutation(internal.workspaceImportJobs.discardStored, { storageIds: stored.slice(-20) }).catch(() => undefined);
    throw error;
  }
}
