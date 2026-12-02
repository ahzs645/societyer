/**
 * Destination side of the workspace transfer (scripts/workspace-transfer.ts).
 *
 * Internal only: the CLI calls these with the destination's admin key. Every
 * write re-applies the reviewed table policy, refuses rows outside the run's
 * society and records the source→destination id in the same transaction as
 * the write, so a retried batch finds its mapping instead of inserting twice.
 * The society stays quarantined (no bindings, cron jobs skip it) until
 * `finalize`, and `abort` removes exactly what the id map recorded.
 */
import { v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { convexPortableDb } from "./lib/portable";
import { activePersonLinks, membershipsForIdentities, personLinkState } from "../shared/functions/identity";
import { IMPORTED_AUTH_BINDING_FIELDS } from "../shared/workspaceIdentity";
import { applyPolicy, QUARANTINE_FIELD, transferPolicy, type TransferRow } from "../shared/workspaceTransfer/policy";
import { normalizeSha256, schemaDigest, societyField, societyIndexes, visitIds } from "../shared/workspaceTransfer/validators";
import { sealVaultValue } from "./secrets";
import { ensureNewWorkspaceStoragePolicy } from "../shared/workspaceStoragePolicy";
import {
  insertResult, recordedFilesResult, restoreSecretsArgs, restoreSecretsResult, slotArg, TRANSFER_VALIDATORS, transferItem, uploadedFilesArg,
} from "./lib/workspaceTransferValidators";
import { TRANSFER_BATCH, TRANSFER_BATCH_ACCEPT } from "../shared/workspaceTransfer/batchLimits";

const VALIDATORS = TRANSFER_VALIDATORS;
const SOCIETY_INDEXES = societyIndexes(schema);
let cachedSchemaDigest: Promise<string> | null = null;
export const currentSchemaDigest = () => (cachedSchemaDigest ??= schemaDigest(VALIDATORS));

const runArg = { runId: v.id("workspaceTransferRuns") };
export type Run = Doc<"workspaceTransferRuns">;
type Ctx = QueryCtx | MutationCtx;

export async function loadRun(ctx: Ctx, runId: Id<"workspaceTransferRuns">): Promise<Run> {
  const run = await ctx.db.get(runId);
  if (!run) throw new Error("Transfer run not found.");
  return run;
}

export function requireWritable(run: Run): Id<"societies"> | undefined {
  if (run.status !== "applying" && run.status !== "applied" && run.status !== "verified") {
    throw new Error(`Transfer run is ${run.status}; it accepts no more writes.`);
  }
  return run.destSocietyId;
}

export async function mappingBySource(ctx: Ctx, runId: Id<"workspaceTransferRuns">, sourceId: string) {
  return ctx.db.query("workspaceTransferIdMap").withIndex("by_run_source", (q) => q.eq("runId", runId).eq("sourceId", sourceId)).unique();
}

export async function mappingByDest(ctx: Ctx, runId: Id<"workspaceTransferRuns">, destId: string) {
  return ctx.db.query("workspaceTransferIdMap").withIndex("by_run_dest", (q) => q.eq("runId", runId).eq("destId", destId)).unique();
}

export type Mapping = Doc<"workspaceTransferIdMap">;
/**
 * Id-map lookups by destination id, remembered for one transaction: a batch's
 * rows often point at the same few rows (their meeting, their person), and each
 * lookup counts toward the transaction's index-range limit.
 */
export type DestLookup = (destId: string) => Promise<Mapping | null>;
export function destLookup(ctx: Ctx, runId: Id<"workspaceTransferRuns">): DestLookup {
  const seen = new Map<string, Promise<Mapping | null>>();
  return (destId) => {
    let found = seen.get(destId);
    if (!found) {
      found = mappingByDest(ctx, runId, destId);
      seen.set(destId, found);
    }
    return found;
  };
}

// ---------------------------------------------------------------- progress slots

export type RunCounts = { insertedRows: number; rewrittenRows: number; uploadedFiles: number; uploadedFileBytes: number };
type Progress = Doc<"workspaceTransferProgress">;

/** The write slot a batch reports to (see `workspaceTransferProgress`). */
export function checkSlot(slot: number | undefined): number {
  const value = slot ?? 0;
  if (!Number.isInteger(value) || value < 0 || value >= TRANSFER_BATCH.slots) throw new Error(`Write slot must be 0 to ${TRANSFER_BATCH.slots - 1}.`);
  return value;
}

function slotRow(ctx: Ctx, runId: Id<"workspaceTransferRuns">, slot: number): Promise<Progress | null> {
  return ctx.db.query("workspaceTransferProgress").withIndex("by_run_slot", (q) => q.eq("runId", runId).eq("slot", slot)).unique();
}

/** Adds to one slot's counters and returns the slot's new totals (reads and writes only that slot's row). */
export async function bumpSlot(ctx: MutationCtx, runId: Id<"workspaceTransferRuns">, slot: number, delta: Partial<RunCounts>): Promise<RunCounts> {
  const row = await slotRow(ctx, runId, slot);
  const next: RunCounts = {
    insertedRows: (row?.insertedRows ?? 0) + (delta.insertedRows ?? 0),
    rewrittenRows: (row?.rewrittenRows ?? 0) + (delta.rewrittenRows ?? 0),
    uploadedFiles: (row?.uploadedFiles ?? 0) + (delta.uploadedFiles ?? 0),
    uploadedFileBytes: (row?.uploadedFileBytes ?? 0) + (delta.uploadedFileBytes ?? 0),
  };
  if (row) await ctx.db.patch(row._id, next);
  else await ctx.db.insert("workspaceTransferProgress", { runId, slot, ...next });
  return next;
}

/** The run's counters: what is folded into the run row plus every slot's. */
export async function runCounts(ctx: Ctx, run: Run): Promise<RunCounts> {
  const counts: RunCounts = { insertedRows: run.insertedRows, rewrittenRows: run.rewrittenRows, uploadedFiles: run.uploadedFiles, uploadedFileBytes: run.uploadedFileBytes ?? 0 };
  for (const row of await ctx.db.query("workspaceTransferProgress").withIndex("by_run_slot", (q) => q.eq("runId", run._id)).take(TRANSFER_BATCH.slots + 1)) {
    counts.insertedRows += row.insertedRows;
    counts.rewrittenRows += row.rewrittenRows;
    counts.uploadedFiles += row.uploadedFiles;
    counts.uploadedFileBytes += row.uploadedFileBytes;
  }
  return counts;
}

/** The counters before a write in `slot`: the run row's plus that slot's (a bound that holds without reading other slots). */
export async function slotView(ctx: Ctx, run: Run, slot: number): Promise<RunCounts> {
  const own = await slotRow(ctx, run._id, slot);
  return {
    insertedRows: run.insertedRows + (own?.insertedRows ?? 0), rewrittenRows: run.rewrittenRows + (own?.rewrittenRows ?? 0),
    uploadedFiles: run.uploadedFiles + (own?.uploadedFiles ?? 0), uploadedFileBytes: (run.uploadedFileBytes ?? 0) + (own?.uploadedFileBytes ?? 0),
  };
}

/** Moves the slots' counters onto the run row (when no batch is in flight: complete, abort). */
async function foldSlots(ctx: MutationCtx, run: Run): Promise<Run> {
  const rows = await ctx.db.query("workspaceTransferProgress").withIndex("by_run_slot", (q) => q.eq("runId", run._id)).take(TRANSFER_BATCH.slots + 1);
  if (!rows.length) return run;
  const counts = await runCounts(ctx, run);
  await ctx.db.patch(run._id, {
    insertedRows: counts.insertedRows, rewrittenRows: counts.rewrittenRows, uploadedFiles: counts.uploadedFiles,
    ...(run.uploadedFileBytes !== undefined || run.plannedFileBytes !== undefined || counts.uploadedFileBytes ? { uploadedFileBytes: counts.uploadedFileBytes } : {}),
  });
  for (const row of rows) await ctx.db.delete(row._id);
  return loadRun(ctx, run._id);
}

/** The run's id map in source-id order, after `after` (a page cursor that survives deletes). */
function mapRowsAfter(ctx: Ctx, runId: Id<"workspaceTransferRuns">, after: string | undefined | null) {
  return ctx.db.query("workspaceTransferIdMap")
    .withIndex("by_run_source", (q) => after ? q.eq("runId", runId).gt("sourceId", after) : q.eq("runId", runId));
}

/**
 * Bounds a page by rows, by bytes of documents read and by index lookups, so
 * one transaction stays inside its read limits.
 */
function pageBudget(maxRows = 100, maxBytes = 4_000_000, maxLookups = 2_500) {
  let bytes = 0;
  const budget = {
    rows: 0,
    lookups: 0,
    last: undefined as string | undefined,
    full: () => budget.rows >= maxRows || bytes >= maxBytes || budget.lookups >= maxLookups,
    take(sourceId: string, doc: unknown, lookups = 1) {
      budget.rows += 1;
      budget.lookups += lookups;
      budget.last = sourceId;
      bytes += doc ? JSON.stringify(doc).length : 64;
    },
  };
  return budget;
}

/** Any write invalidates an earlier verification. */
const reopened = { status: "applying" as const, verifyCursor: undefined, verifyCheckedRows: undefined, verifyIssues: undefined,
  serverVerifiedAtISO: undefined, clientVerifiedAtISO: undefined, verificationSummary: undefined, verifySlots: undefined };

/**
 * Reopens a run that was applied or verified. A run that is still applying is
 * left alone: concurrent batches then never write the run row (see
 * `workspaceTransferProgress`), so they don't conflict with each other.
 */
async function reopenIfNeeded(ctx: MutationCtx, run: Run) {
  const stale = run.status !== "applying" || run.verifyCursor !== undefined || run.verifyCheckedRows !== undefined || run.verifyIssues !== undefined || run.verifySlots !== undefined
    || run.serverVerifiedAtISO !== undefined || run.clientVerifiedAtISO !== undefined || run.verificationSummary !== undefined;
  if (stale) await ctx.db.patch(run._id, { ...reopened, updatedAtISO: new Date().toISOString() });
}

/**
 * A transferred row may only reference rows this run wrote (or the run's own
 * society). Anything else would point into another workspace on this deployment.
 */
async function refProblems(ctx: Ctx, run: Run, table: string, doc: TransferRow, lookup: DestLookup = destLookup(ctx, run._id)): Promise<string[]> {
  const validator = VALIDATORS.get(table);
  if (!validator) return [`${table} is not in this deployment's schema`];
  const refs: Array<{ target: string; id: string; path: string }> = [];
  visitIds(validator, doc, (target, id, path) => refs.push({ target, id, path }));
  const problems: string[] = [];
  for (const ref of refs) {
    if (ref.target === "societies") {
      if (ref.id !== run.destSocietyId) problems.push(`${table}.${ref.path} references another workspace`);
      continue;
    }
    const mapping = await lookup(ref.id);
    if (!mapping || mapping.sourceTable !== ref.target) problems.push(`${table}.${ref.path} references a ${ref.target} row this transfer did not write`);
  }
  const ownership = societyField(validator);
  if (table !== "societies" && ownership !== "none" && doc.societyId !== run.destSocietyId) problems.push(`${table}.societyId is not the transferred workspace`);
  return problems;
}

/**
 * Extra rules for a run whose input is untrusted (a backup uploaded by a person,
 * convex/workspaceImport.ts). Runs after the table policy and before the
 * reference check; it may adjust the document or refuse it.
 */
export type WriteGuard = (ctx: MutationCtx, run: Run, table: string, doc: TransferRow, lookup: DestLookup) => Promise<void>;

/** Policy, quarantine and ownership rules every destination write goes through. */
async function prepareDoc(ctx: MutationCtx, run: Run, table: string, incoming: TransferRow, existing: TransferRow | null, lookup: DestLookup, guard?: WriteGuard) {
  const policy = transferPolicy(table);
  if (!policy || policy.mode === "skip") throw new Error(`Table ${table} is not copied by a workspace transfer.`);
  const doc = applyPolicy(table, incoming);
  if (guard) await guard(ctx, run, table, doc, lookup);
  let publicSlug: string | undefined;
  if (table === "societies") {
    if (typeof doc.publicSlug === "string") publicSlug = doc.publicSlug;
    delete doc.publicSlug;
    doc[QUARANTINE_FIELD] = typeof existing?.[QUARANTINE_FIELD] === "string" ? existing[QUARANTINE_FIELD] : new Date().toISOString();
  }
  if (table === "users") for (const field of IMPORTED_AUTH_BINDING_FIELDS) delete doc[field];
  const problems = await refProblems(ctx, run, table, doc, lookup);
  if (problems.length) throw new Error(`Refused ${table}: ${problems.slice(0, 3).join("; ")}.`);
  return { doc, publicSlug };
}

/** The run with its counters as they stand (folded plus every write slot's). */
export const status = internalQuery({
  args: { label: v.string() },
  returns: v.any(),
  handler: async (ctx, { label }) => {
    const run = await ctx.db.query("workspaceTransferRuns").withIndex("by_label", (q) => q.eq("label", label)).unique();
    return run ? { ...run, ...await runCounts(ctx, run) } : null;
  },
});

export const begin = internalMutation({
  args: {
    label: v.string(), sourceDeployment: v.string(), sourceSocietyId: v.string(),
    planDigest: v.string(), exportDigest: v.string(), schemaDigest: v.string(),
    plannedRows: v.number(), plannedFiles: v.number(), note: v.optional(v.string()),
  },
  returns: v.id("workspaceTransferRuns"),
  handler: async (ctx, args) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(args.label)) throw new Error("Use a run label of letters, digits, '.', '_' or '-'.");
    if (args.schemaDigest !== await currentSchemaDigest()) {
      throw new Error("The destination runs a different schema than this CLI checkout. Deploy the same release first.");
    }
    const existing = await ctx.db.query("workspaceTransferRuns").withIndex("by_label", (q) => q.eq("label", args.label)).unique();
    if (existing) {
      if (existing.planDigest !== args.planDigest || existing.exportDigest !== args.exportDigest || existing.sourceSocietyId !== args.sourceSocietyId) {
        throw new Error(`Run ${args.label} was started from a different export or plan; use a new label.`);
      }
      if (existing.status === "finalized" || existing.status === "aborting" || existing.status === "aborted") {
        throw new Error(`Run ${args.label} is ${existing.status}.`);
      }
      return existing._id;
    }
    // A second live copy of the same workspace on one deployment is an operator mistake
    // (a person's "Start from a backup" is their own new workspace, not a transfer).
    const duplicate = (await ctx.db.query("workspaceTransferRuns").collect())
      .find((run) => run.sourceSocietyId === args.sourceSocietyId && run.status !== "aborted" && run.origin !== "backup-import");
    if (duplicate) throw new Error(`Run ${duplicate.label} already transfers this workspace; abort it before starting another.`);
    const now = new Date().toISOString();
    return ctx.db.insert("workspaceTransferRuns", {
      label: args.label, sourceDeployment: args.sourceDeployment, sourceSocietyId: args.sourceSocietyId,
      status: "applying", planDigest: args.planDigest, exportDigest: args.exportDigest, schemaDigest: args.schemaDigest,
      plannedRows: args.plannedRows, plannedFiles: args.plannedFiles, insertedRows: 0, rewrittenRows: 0, uploadedFiles: 0, boundMemberships: 0,
      ...(args.note ? { note: args.note } : {}), createdAtISO: now, updatedAtISO: now,
    });
  },
});

export async function idMapPageFor(ctx: Ctx, runId: Id<"workspaceTransferRuns">, cursor: string | null) {
  const page = await ctx.db.query("workspaceTransferIdMap").withIndex("by_run_source", (q) => q.eq("runId", runId))
    .paginate({ cursor, numItems: 1000 });
  return {
    page: page.page.map((row) => ({ sourceTable: row.sourceTable, sourceId: row.sourceId, destId: row.destId, rewritten: Boolean(row.rewrittenAtISO) })),
    isDone: page.isDone, continueCursor: page.continueCursor,
  };
}

export const idMapPage = internalQuery({
  args: { ...runArg, cursor: v.union(v.string(), v.null()) },
  returns: v.any(),
  handler: async (ctx, { runId, cursor }) => idMapPageFor(ctx, runId, cursor),
});

export type TransferItem = { table: string; sourceId: string; doc: unknown; final?: boolean };
export type InsertResult = { sourceId: string; destId: string; inserted: boolean; rewritten?: boolean };

/** Pass 1 rows, recorded in the id map in the same transaction (see `insertBatch`). Returns the slot's counters too. */
export async function insertItems(ctx: MutationCtx, runId: Id<"workspaceTransferRuns">, items: TransferItem[], guard?: WriteGuard, slot?: number): Promise<{ results: InsertResult[]; slotView: RunCounts }> {
  if (items.length > TRANSFER_BATCH_ACCEPT.rows) throw new Error("Batch too large.");
  const slotIndex = checkSlot(slot);
  let run = await loadRun(ctx, runId);
  requireWritable(run);
  const db = convexPortableDb(ctx.db);
  const lookup = destLookup(ctx, runId);
  const results: InsertResult[] = [];
  let inserted = 0;
  let final = 0;
  const now = new Date().toISOString();
  for (const { table, sourceId, doc, final: isFinal } of items) {
    const existing = await mappingBySource(ctx, runId, sourceId);
    if (existing) {
      if (existing.sourceTable !== table) throw new Error(`Source id ${sourceId} was mapped as ${existing.sourceTable}.`);
      results.push({ sourceId, destId: existing.destId, inserted: false, rewritten: Boolean(existing.rewrittenAtISO) });
      continue;
    }
    if (table === "societies") {
      if (run.destSocietyId) throw new Error("This run already created its workspace.");
      if (sourceId !== run.sourceSocietyId) throw new Error("Only the planned source workspace can be created.");
    } else if (!run.destSocietyId) throw new Error("Create the workspace before its rows.");
    const prepared = await prepareDoc(ctx, run, table, doc as TransferRow, null, lookup, guard);
    const destId = await db.insert(table, prepared.doc);
    // The workspace row is always rewritten (its public slug is settled there).
    const settled = isFinal === true && table !== "societies";
    await ctx.db.insert("workspaceTransferIdMap", { runId, sourceTable: table, sourceId, destId, ...(settled ? { rewrittenAtISO: now } : {}) });
    if (table === "societies") {
      await ctx.db.patch(runId, { destSocietyId: destId as Id<"societies">, ...(prepared.publicSlug ? { deferredPublicSlug: prepared.publicSlug } : {}) });
      await ensureNewWorkspaceStoragePolicy(db, destId, process.env);
      run = await loadRun(ctx, runId);
    }
    inserted += 1;
    if (settled) final += 1;
    results.push({ sourceId, destId, inserted: true, rewritten: settled });
  }
  if (inserted) await reopenIfNeeded(ctx, run);
  const own = await bumpSlot(ctx, runId, slotIndex, { insertedRows: inserted, rewrittenRows: final });
  return { results, slotView: { ...own, insertedRows: run.insertedRows + own.insertedRows } };
}


/** Pass 1. Rows arrive with required references already mapped and optional ones omitted. */
export const insertBatch = internalMutation({
  args: { ...runArg, ...slotArg, items: v.array(transferItem) },
  returns: v.array(insertResult),
  handler: async (ctx, { runId, items, slot }) => (await insertItems(ctx, runId, items, undefined, slot)).results,
});

export async function uploadUrlFor(ctx: MutationCtx, runId: Id<"workspaceTransferRuns">) {
  const run = await loadRun(ctx, runId);
  if (!requireWritable(run)) throw new Error("Create the workspace before uploading files.");
  return ctx.storage.generateUploadUrl();
}

export const generateUploadUrl = internalMutation({
  args: runArg,
  returns: v.string(),
  handler: async (ctx, { runId }) => uploadUrlFor(ctx, runId),
});

/** Several upload URLs in one call (the engine uploads a few files at a time). */
export async function uploadUrlsFor(ctx: MutationCtx, runId: Id<"workspaceTransferRuns">, count: number): Promise<string[]> {
  if (!Number.isInteger(count) || count < 1 || count > TRANSFER_BATCH_ACCEPT.files) throw new Error(`Ask for 1 to ${TRANSFER_BATCH_ACCEPT.files} upload URLs.`);
  const run = await loadRun(ctx, runId);
  if (!requireWritable(run)) throw new Error("Create the workspace before uploading files.");
  const urls: string[] = [];
  for (let index = 0; index < count; index++) urls.push(await ctx.storage.generateUploadUrl());
  return urls;
}

export const generateUploadUrls = internalMutation({
  args: { ...runArg, count: v.number() },
  returns: v.array(v.string()),
  handler: async (ctx, { runId, count }) => uploadUrlsFor(ctx, runId, count),
});

export type RecordFileArgs = { runId: Id<"workspaceTransferRuns">; sourceId: string; destStorageId: string; sha256: string; size: number; slot?: number };
export type UploadedFile = { sourceId: string; destStorageId: string; sha256: string; size: number };
/** May refuse a checked file, given the run, the file's size and the counters before it (`slotView`). */
export type AcceptFile = (run: Run, size: number, before: RunCounts) => string | null;

/**
 * Maps an uploaded blob after checking the destination's own checksum, and
 * claims it for the workspace. `accept` may refuse a checked file (size caps);
 * a refused or mismatched upload is deleted.
 */
export async function recordUploadedFile(ctx: MutationCtx, args: RecordFileArgs, accept?: AcceptFile) {
  const slot = checkSlot(args.slot);
  const run = await loadRun(ctx, args.runId);
  const societyId = requireWritable(run);
  if (!societyId) throw new Error("Create the workspace before uploading files.");
  const storageId = ctx.db.system.normalizeId("_storage", args.destStorageId);
  if (!storageId) throw new Error("Not a storage id.");
  const meta = await ctx.db.system.get(storageId);
  if (!meta) throw new Error("The uploaded file was not found.");
  // A claimed blob belongs to a workspace: never delete or re-claim it here.
  const claims = await ctx.db.query("storageOwnership").withIndex("by_storage", (q) => q.eq("storageId", storageId)).collect();
  const existing = await mappingBySource(ctx, args.runId, args.sourceId);
  if (existing) {
    // A retried upload after an ambiguous response: keep the first copy.
    if (existing.destId !== storageId && !claims.length) await ctx.storage.delete(storageId);
    return { destId: existing.destId, recorded: false };
  }
  if (claims.length) throw new Error("The uploaded file is already claimed.");
  if (normalizeSha256(meta.sha256) !== args.sha256.toLowerCase() || meta.size !== args.size) {
    await ctx.storage.delete(storageId);
    throw new Error(`File ${args.sourceId} arrived with a different checksum or size; it was deleted.`);
  }
  const refused = accept?.(run, meta.size, await slotView(ctx, run, slot));
  if (refused) {
    await ctx.storage.delete(storageId);
    throw new Error(refused);
  }
  const now = new Date().toISOString();
  await ctx.db.insert("storageOwnership", { storageId, societyId, createdAtISO: now });
  await ctx.db.insert("workspaceTransferIdMap", { runId: args.runId, sourceTable: "_storage", sourceId: args.sourceId, destId: storageId });
  await reopenIfNeeded(ctx, run);
  await bumpSlot(ctx, args.runId, slot, { uploadedFiles: 1, uploadedFileBytes: meta.size });
  return { destId: storageId, recorded: true };
}

/** Records several uploaded files in one transaction (see `recordUploadedFile`). */
export async function recordUploadedFiles(ctx: MutationCtx, runId: Id<"workspaceTransferRuns">, files: UploadedFile[], slot?: number, accept?: AcceptFile) {
  if (files.length > TRANSFER_BATCH_ACCEPT.files) throw new Error("Batch too large.");
  const results: Array<{ sourceId: string; destId: string; recorded: boolean }> = [];
  for (const file of files) results.push({ sourceId: file.sourceId, ...await recordUploadedFile(ctx, { runId, slot, ...file }, accept) });
  return results;
}


/** Maps an uploaded blob after checking the destination's own checksum, and claims it for the workspace. */
export const recordFile = internalMutation({
  args: { ...runArg, ...slotArg, sourceId: v.string(), destStorageId: v.string(), sha256: v.string(), size: v.number() },
  returns: v.object({ destId: v.string(), recorded: v.boolean() }),
  handler: async (ctx, args) => recordUploadedFile(ctx, args),
});

/** `recordFile` for several uploads in one call. */
export const recordFiles = internalMutation({
  args: { ...runArg, ...slotArg, files: uploadedFilesArg },
  returns: recordedFilesResult,
  handler: async (ctx, { runId, slot, files }) => recordUploadedFiles(ctx, runId, files, slot),
});

/** Pass 2 rows (see `rewriteBatch`). */
export async function rewriteItems(ctx: MutationCtx, runId: Id<"workspaceTransferRuns">, items: TransferItem[], guard?: WriteGuard, slot?: number): Promise<number> {
  if (items.length > TRANSFER_BATCH_ACCEPT.rows) throw new Error("Batch too large.");
  const slotIndex = checkSlot(slot);
  const run = await loadRun(ctx, runId);
  if (!requireWritable(run)) throw new Error("Create the workspace first.");
  const db = convexPortableDb(ctx.db);
  const lookup = destLookup(ctx, runId);
  let rewritten = 0;
  const now = new Date().toISOString();
  for (const { table, sourceId, doc } of items) {
    const mapping = await mappingBySource(ctx, runId, sourceId);
    if (!mapping || mapping.sourceTable !== table) throw new Error(`No ${table} mapping for ${sourceId}.`);
    const current = await db.get(mapping.destId, table);
    if (!current) throw new Error(`The ${table} row for ${sourceId} is missing.`);
    const prepared = await prepareDoc(ctx, run, table, doc as TransferRow, current, lookup, guard);
    await db.replace(mapping.destId, prepared.doc);
    if (table === "societies" && prepared.publicSlug !== run.deferredPublicSlug) await ctx.db.patch(runId, { deferredPublicSlug: prepared.publicSlug });
    if (!mapping.rewrittenAtISO) {
      await ctx.db.patch(mapping._id, { rewrittenAtISO: now });
      rewritten += 1;
    }
  }
  await reopenIfNeeded(ctx, run);
  if (rewritten) await bumpSlot(ctx, runId, slotIndex, { rewrittenRows: rewritten });
  return rewritten;
}

/** Pass 2. Replaces each row with its final document: every typed and string-held reference rewritten. */
export const rewriteBatch = internalMutation({
  args: { ...runArg, ...slotArg, items: v.array(transferItem) },
  returns: v.number(),
  handler: async (ctx, { runId, items, slot }) => rewriteItems(ctx, runId, items, undefined, slot),
});

export async function completeApplyFor(ctx: MutationCtx, runId: Id<"workspaceTransferRuns">) {
  const run = await foldSlots(ctx, await loadRun(ctx, runId));
  requireWritable(run);
  if (run.insertedRows !== run.plannedRows || run.rewrittenRows !== run.plannedRows || run.uploadedFiles !== run.plannedFiles) {
    throw new Error(`Run is incomplete: ${run.insertedRows}/${run.plannedRows} rows inserted, ${run.rewrittenRows} rewritten, ${run.uploadedFiles}/${run.plannedFiles} files.`);
  }
  if (run.status === "applying") await ctx.db.patch(runId, { status: "applied", updatedAtISO: new Date().toISOString() });
  return null;
}

export const completeApply = internalMutation({
  args: runArg,
  returns: v.null(),
  handler: async (ctx, { runId }) => completeApplyFor(ctx, runId),
});

/** Rows one verification page checks (also bounded by bytes read and index lookups). */
const VERIFY_PAGE_ROWS = 500;

export type VerifyPageResult = { checked: number; issues: string[]; isDone: boolean; totalIssues: number };

/**
 * Server-side reference check, one page per call (progress kept on the run):
 * every row and file the run wrote exists, belongs to the workspace, and only
 * references rows this run wrote.
 */
export const verifyPage = internalMutation({
  args: { ...runArg, restart: v.boolean() },
  returns: v.object({ checked: v.number(), issues: v.array(v.string()), isDone: v.boolean(), totalIssues: v.number() }),
  handler: async (ctx, { runId, restart }) => verifyRunPage(ctx, runId, restart),
});

/** The workspace row of a run that is being verified: present and still quarantined. */
async function societyIssues(ctx: MutationCtx, run: Run): Promise<string[]> {
  const society = run.destSocietyId ? await ctx.db.get(run.destSocietyId) : null;
  if (!society) return ["The transferred workspace is missing."];
  return society.transferQuarantinedAtISO ? [] : ["The transferred workspace is no longer quarantined."];
}

/** Checks id-map rows until the page budget is full: each written row and file exists, is the workspace's and references only this run's rows. */
async function checkMappings(ctx: MutationCtx, run: Run, mappings: AsyncIterable<Mapping>, issues: string[]) {
  const db = convexPortableDb(ctx.db);
  // Verification pages are as large as one transaction's reads allow.
  const budget = pageBudget(VERIFY_PAGE_ROWS, 6_000_000, TRANSFER_BATCH.lookups);
  const lookup = destLookup(ctx, run._id);
  for await (const mapping of mappings) {
    if (budget.full()) break;
    if (mapping.sourceTable === "_storage") {
      const storageId = ctx.db.system.normalizeId("_storage", mapping.destId);
      const meta = storageId ? await ctx.db.system.get(storageId) : null;
      const claims = storageId ? await ctx.db.query("storageOwnership").withIndex("by_storage", (q) => q.eq("storageId", storageId)).collect() : [];
      budget.take(mapping.sourceId, meta, 3);
      if (!meta) issues.push(`File ${mapping.sourceId} is missing.`);
      else if (claims.length !== 1 || claims[0].societyId !== run.destSocietyId) issues.push(`File ${mapping.sourceId} is not claimed by the workspace alone.`);
      continue;
    }
    const doc = await db.get(mapping.destId, mapping.sourceTable);
    const validator = VALIDATORS.get(mapping.sourceTable);
    let refs = 0;
    if (doc && validator) visitIds(validator, doc, () => { refs += 1; });
    budget.take(mapping.sourceId, doc, 2 + refs);
    if (!doc) issues.push(`${mapping.sourceTable} ${mapping.sourceId} is missing.`);
    else for (const problem of await refProblems(ctx, run, mapping.sourceTable, doc, lookup)) issues.push(`${problem} (${mapping.sourceId})`);
  }
  return { rows: budget.rows, last: budget.last, isDone: !budget.full() };
}

export async function verifyRunPage(ctx: MutationCtx, runId: Id<"workspaceTransferRuns">, restart: boolean): Promise<VerifyPageResult> {
  let run = await loadRun(ctx, runId);
  if (run.status !== "applied" && run.status !== "verified") throw new Error(`Run is ${run.status}; finish apply first.`);
  if (restart) {
    await ctx.db.patch(runId, { verifyCursor: undefined, verifyCheckedRows: 0, verifyIssues: 0, serverVerifiedAtISO: undefined, clientVerifiedAtISO: undefined, verifySlots: undefined });
    run = await loadRun(ctx, runId);
  }
  const issues = await societyIssues(ctx, run);
  const budget = await checkMappings(ctx, run, mapRowsAfter(ctx, runId, run.verifyCursor), issues);
  const isDone = budget.isDone;
  const totalIssues = (run.verifyIssues ?? 0) + issues.length;
  await ctx.db.patch(runId, {
    verifyCursor: isDone ? undefined : budget.last,
    verifyCheckedRows: (run.verifyCheckedRows ?? 0) + budget.rows,
    verifyIssues: totalIssues,
    ...(isDone && totalIssues === 0 ? { serverVerifiedAtISO: new Date().toISOString() } : {}),
  });
  return { checked: budget.rows, issues: issues.slice(0, 50), isDone, totalIssues };
}

/**
 * A verification split into key ranges that are checked side by side (the
 * server-side import job): `boundaries` cut the id map's source ids into
 * `boundaries.length + 1` ranges, one per progress slot. Any boundaries cover
 * every row (the first range starts at the beginning, the last runs to the
 * end), so a caller can only choose how the work is split, not skip rows.
 */
export async function verifyRangesStart(ctx: MutationCtx, runId: Id<"workspaceTransferRuns">, boundaries: string[]) {
  const run = await loadRun(ctx, runId);
  if (run.status !== "applied" && run.status !== "verified") throw new Error(`Run is ${run.status}; finish apply first.`);
  if (boundaries.length >= TRANSFER_BATCH.slots || boundaries.some((key, index) => index > 0 && key <= boundaries[index - 1])) throw new Error("Invalid verification ranges.");
  const slots = boundaries.length + 1;
  for (let slot = 0; slot < TRANSFER_BATCH.slots; slot++) {
    const row = await slotRow(ctx, runId, slot);
    const range = slot < slots ? {
      verifyFrom: slot > 0 ? boundaries[slot - 1] : undefined, verifyTo: slot < slots - 1 ? boundaries[slot] : undefined,
      verifyAfter: undefined, verifyChecked: 0, verifyIssues: 0, verifyDone: false,
    } : { verifyFrom: undefined, verifyTo: undefined, verifyAfter: undefined, verifyChecked: undefined, verifyIssues: undefined, verifyDone: undefined };
    if (row) await ctx.db.patch(row._id, range);
    else if (slot < slots) await ctx.db.insert("workspaceTransferProgress", { runId, slot, insertedRows: 0, rewrittenRows: 0, uploadedFiles: 0, uploadedFileBytes: 0, ...range });
  }
  await ctx.db.patch(runId, { verifyCursor: undefined, verifyCheckedRows: 0, verifyIssues: 0, serverVerifiedAtISO: undefined, clientVerifiedAtISO: undefined, verifySlots: slots });
  return { slots };
}

/** One page of one range (writes only that slot's row, so ranges don't contend). */
export async function verifyRangePage(ctx: MutationCtx, runId: Id<"workspaceTransferRuns">, slot: number) {
  const run = await loadRun(ctx, runId);
  if (run.status !== "applied" && run.status !== "verified") throw new Error(`Run is ${run.status}; finish apply first.`);
  if (run.verifySlots === undefined || !Number.isInteger(slot) || slot < 0 || slot >= run.verifySlots) throw new Error("No such verification range.");
  const row = await slotRow(ctx, runId, slot);
  if (!row || row.verifyDone === undefined) throw new Error("No such verification range.");
  if (row.verifyDone) return { checked: 0, issues: [] as string[], isDone: true };
  const after = row.verifyAfter ?? row.verifyFrom;
  const to = row.verifyTo;
  const mappings = ctx.db.query("workspaceTransferIdMap").withIndex("by_run_source", (q) => {
    const from = after !== undefined ? q.eq("runId", runId).gt("sourceId", after) : q.eq("runId", runId);
    return to !== undefined ? from.lte("sourceId", to) : from;
  });
  const issues = slot === 0 && row.verifyAfter === undefined ? await societyIssues(ctx, run) : [];
  const budget = await checkMappings(ctx, run, mappings, issues);
  await ctx.db.patch(row._id, {
    verifyAfter: budget.isDone ? row.verifyAfter : budget.last, verifyDone: budget.isDone,
    verifyChecked: (row.verifyChecked ?? 0) + budget.rows, verifyIssues: (row.verifyIssues ?? 0) + issues.length,
  });
  return { checked: budget.rows, issues: issues.slice(0, 50), isDone: budget.isDone };
}

/** Ends a split verification once every range is done: the run is verified when no range found an issue. */
export async function verifyRangesFinish(ctx: MutationCtx, runId: Id<"workspaceTransferRuns">) {
  const run = await loadRun(ctx, runId);
  if (run.status !== "applied" && run.status !== "verified") throw new Error(`Run is ${run.status}; finish apply first.`);
  if (run.verifySlots === undefined) throw new Error("No verification is under way.");
  let checked = 0;
  let issues = 0;
  for (let slot = 0; slot < run.verifySlots; slot++) {
    const row = await slotRow(ctx, runId, slot);
    if (!row?.verifyDone) return { isDone: false, checked, totalIssues: issues };
    checked += row.verifyChecked ?? 0;
    issues += row.verifyIssues ?? 0;
  }
  await ctx.db.patch(runId, {
    verifySlots: undefined, verifyCursor: undefined, verifyCheckedRows: checked, verifyIssues: issues,
    ...(issues === 0 ? { serverVerifiedAtISO: new Date().toISOString() } : {}),
  });
  // The ranges are done with; their rows go (with any counters folded into the run).
  await foldSlots(ctx, await loadRun(ctx, runId));
  return { isDone: true, checked, totalIssues: issues };
}

/** Rows of one table that carry the workspace's id, through a `societyId`-first index. */
export const countSocietyRows = internalQuery({
  args: { ...runArg, table: v.string(), cursor: v.union(v.string(), v.null()) },
  returns: v.object({ indexed: v.boolean(), count: v.number(), isDone: v.boolean(), continueCursor: v.string() }),
  handler: async (ctx, { runId, table, cursor }) => {
    const run = await loadRun(ctx, runId);
    const index = SOCIETY_INDEXES.get(table);
    if (!index || !run.destSocietyId) return { indexed: false, count: 0, isDone: true, continueCursor: "" };
    const societyId = run.destSocietyId;
    const page = await convexPortableDb(ctx.db).query(table).withIndex(index, (q) => q.eq("societyId", societyId))
      .paginate({ cursor, numItems: 1000, maximumBytesRead: 4_000_000 });
    return { indexed: true, count: page.page.length, isDone: page.isDone, continueCursor: page.continueCursor };
  },
});

/** The run's rows as stored, for the CLI's content comparison. `cursor` is the last source id returned. */
export const exportPage = internalQuery({
  args: { ...runArg, cursor: v.union(v.string(), v.null()) },
  returns: v.any(),
  handler: async (ctx, { runId, cursor }) => {
    const db = convexPortableDb(ctx.db);
    const budget = pageBudget(200);
    const rows: Array<Record<string, unknown>> = [];
    for await (const mapping of mapRowsAfter(ctx, runId, cursor)) {
      if (budget.full()) break;
      if (mapping.sourceTable === "_storage") {
        const storageId = ctx.db.system.normalizeId("_storage", mapping.destId);
        const meta = storageId ? await ctx.db.system.get(storageId) : null;
        budget.take(mapping.sourceId, meta);
        rows.push({ sourceTable: mapping.sourceTable, sourceId: mapping.sourceId, destId: mapping.destId,
          file: meta ? { sha256: normalizeSha256(meta.sha256), size: meta.size } : null });
      } else {
        const doc = await db.get(mapping.destId, mapping.sourceTable);
        budget.take(mapping.sourceId, doc);
        rows.push({ sourceTable: mapping.sourceTable, sourceId: mapping.sourceId, destId: mapping.destId, doc });
      }
    }
    return { page: rows, isDone: !budget.full(), continueCursor: budget.last ?? "" };
  },
});

export const recordVerification = internalMutation({
  args: { ...runArg, ok: v.boolean(), summary: v.string() },
  returns: v.string(),
  handler: async (ctx, { runId, ok, summary }) => {
    const run = await loadRun(ctx, runId);
    if (run.status !== "applied" && run.status !== "verified") throw new Error(`Run is ${run.status}.`);
    const passed = ok && Boolean(run.serverVerifiedAtISO);
    await ctx.db.patch(runId, {
      status: passed ? "verified" : "applied", clientVerifiedAtISO: passed ? new Date().toISOString() : undefined,
      verificationSummary: summary.slice(0, 20_000), updatedAtISO: new Date().toISOString(),
    });
    return passed ? "verified" : "applied";
  },
});

/** Opens the workspace: requires a passing verification and an unused public slug. */
export const finalize = internalMutation({
  args: { ...runArg, dropPublicSlug: v.optional(v.boolean()) },
  returns: v.object({ societyId: v.id("societies"), publicSlug: v.optional(v.string()) }),
  handler: async (ctx, { runId, dropPublicSlug }) => {
    const run = await loadRun(ctx, runId);
    if (run.status !== "verified" || !run.serverVerifiedAtISO || !run.clientVerifiedAtISO) throw new Error("Run a passing verify before finalize.");
    const societyId = run.destSocietyId;
    const society = societyId ? await ctx.db.get(societyId) : null;
    if (!societyId || !society?.transferQuarantinedAtISO) throw new Error("The transferred workspace is missing or already open.");
    const slug = dropPublicSlug ? undefined : run.deferredPublicSlug;
    if (slug) {
      const taken = await ctx.db.query("societies").withIndex("by_public_slug", (q) => q.eq("publicSlug", slug)).first();
      if (taken) throw new Error(`Public slug "${slug}" is already used on this deployment; finalize with --drop-public-slug and choose another later.`);
    }
    await ctx.db.patch(societyId, { transferQuarantinedAtISO: undefined, ...(slug ? { publicSlug: slug } : {}) });
    const now = new Date().toISOString();
    await ctx.db.patch(runId, { status: "finalized", finishedAtISO: now, updatedAtISO: now });
    return { societyId, ...(slug ? { publicSlug: slug } : {}) };
  },
});

/**
 * Binds one imported membership to an exact destination identity. Never by
 * email, never a second membership in the workspace, never an already bound
 * row, and only once the run is finalized (so nobody reaches a quarantined
 * workspace). Status is kept: a Disabled membership stays Disabled.
 */
export async function bindTransferredMembership(ctx: MutationCtx, args: {
  runId: Id<"workspaceTransferRuns">; userId: Id<"users">; authIssuer: string; authSubject: string; reason: string; actor: string;
}): Promise<{ userId: Id<"users">; role: string; status: string }> {
  const run = await loadRun(ctx, args.runId);
  if (run.status !== "finalized") throw new Error("Finalize the transfer before binding memberships.");
  const issuer = args.authIssuer.trim();
  const subject = args.authSubject.trim();
  const reason = args.reason.trim();
  if (!reason || reason.length > 500) throw new Error("Give a reason of at most 500 characters (who confirmed this person).");
  if (!process.env.CONVEX_SITE_URL || issuer !== process.env.CONVEX_SITE_URL) throw new Error("Bind only identities issued by this deployment (CONVEX_SITE_URL).");
  if (!subject) throw new Error("Auth subject is required.");
  const mapping = await mappingByDest(ctx, args.runId, args.userId);
  if (!mapping || mapping.sourceTable !== "users") throw new Error("That membership was not imported by this run.");
  const user = await ctx.db.get(args.userId);
  if (!user || user.societyId !== run.destSocietyId) throw new Error("That membership was not imported by this run.");
  if (user.authSubject || user.authIssuer || user.externalIdentityId) throw new Error("That membership is already bound.");
  const own = await ctx.db.query("users").withIndex("by_auth_identity", (q) => q.eq("authIssuer", issuer).eq("authSubject", subject)).take(500);
  if (own.some((row) => row.societyId === user.societyId)) throw new Error("That identity already has a membership in this workspace.");
  const portable = convexPortableDb(ctx.db);
  const link = await personLinkState(portable, { issuer, subject });
  if (link.kind === "blocked") throw new Error("That identity's linked logins are in conflict; resolve them first.");
  if (link.kind === "linked") {
    const linked = await membershipsForIdentities(portable, await activePersonLinks(portable, link.person._id));
    if (linked.some((row) => row.societyId === user.societyId)) throw new Error("That person already has a membership in this workspace through a linked login.");
  }
  const identities = await ctx.db.query("externalIdentities").withIndex("by_issuer_subject", (q) => q.eq("issuer", issuer).eq("subject", subject)).collect();
  if (identities.length > 1 || (identities[0] && identities[0].status !== "Active")) throw new Error("That identity is disabled or ambiguous.");
  const now = new Date().toISOString();
  const externalIdentityId = identities[0]?._id ?? await ctx.db.insert("externalIdentities", { issuer, subject, status: "Active", createdAtISO: now });
  await ctx.db.patch(args.userId, { authIssuer: issuer, authSubject: subject, authProvider: "convex", externalIdentityId });
  await ctx.db.insert("activity", {
    societyId: user.societyId, actor: args.actor, entityType: "user", entityId: args.userId, subjectId: args.userId,
    action: "transfer-membership-bound", summary: `Bound a transferred membership to a login: ${reason}`, createdAtISO: now,
  });
  await ctx.db.patch(args.runId, { boundMemberships: run.boundMemberships + 1, updatedAtISO: now });
  return { userId: args.userId, role: user.role, status: user.status };
}

export const bindMembership = internalMutation({
  args: { ...runArg, userId: v.id("users"), authIssuer: v.string(), authSubject: v.string(), reason: v.string() },
  returns: v.object({ userId: v.id("users"), role: v.string(), status: v.string() }),
  handler: (ctx, args) => bindTransferredMembership(ctx, { ...args, actor: "Deployment operator (workspace transfer)" }),
});

/** Imported membership lookup for the bind CSV: by source id, or by exact imported email when unique. */
export const importedMembership = internalQuery({
  args: { ...runArg, sourceUserId: v.optional(v.string()), email: v.optional(v.string()) },
  returns: v.any(),
  handler: async (ctx, { runId, sourceUserId, email }) => {
    const run = await loadRun(ctx, runId);
    if (sourceUserId) {
      const mapping = await mappingBySource(ctx, runId, sourceUserId);
      if (!mapping || mapping.sourceTable !== "users") return { status: "not-found" };
      const user = await ctx.db.get(mapping.destId as Id<"users">);
      return user ? { status: "found", userId: user._id, email: user.email, role: user.role, bound: Boolean(user.authSubject) } : { status: "not-found" };
    }
    if (!email || !run.destSocietyId) return { status: "not-found" };
    const wanted = email.trim().toLowerCase();
    const societyId = run.destSocietyId;
    const rows = (await ctx.db.query("users").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect())
      .filter((row) => row.email.trim().toLowerCase() === wanted);
    if (rows.length !== 1) return { status: rows.length ? "ambiguous" : "not-found" };
    return { status: "found", userId: rows[0]._id, email: rows[0].email, role: rows[0].role, bound: Boolean(rows[0].authSubject) };
  },
});

/**
 * Restores vault values from a password-sealed backup (`secrets.sealed.json`),
 * which the CLI opened locally. Each value is re-sealed with THIS deployment's
 * vault key onto the vault row the run wrote for it (found through the id map),
 * and the row is set Active. A row someone already gave a value on the
 * destination is kept. AI provider settings whose key is restored get back the
 * status they had when sealed (only while still `needs_validation`). Connection
 * credential fields were already rewritten to the destination's vault ids by
 * the transfer, so restoring the vault row is what reconnects them.
 * Only after `finalize`: verification is done and the workspace is open, so the
 * activity entries recorded here are ordinary history.
 */
export type RestoreSecretsResult = {
  restored: string[]; kept: string[]; unmapped: string[]; settingsRestored: number; connectionsReady: Array<{ table: string; id: string }>;
};

export const restoreSecrets = internalMutation({
  args: { ...runArg, ...restoreSecretsArgs },
  returns: restoreSecretsResult,
  handler: async (ctx, { runId, items, settings }) => restoreSecretItems(ctx, runId, items, settings, "Deployment operator (workspace transfer)"),
});

export async function restoreSecretItems(
  ctx: MutationCtx, runId: Id<"workspaceTransferRuns">,
  items: Array<{ sourceVaultItemId: string; value: string }>, settings: Array<{ sourceId: string; status: string }> | undefined, actor: string,
): Promise<RestoreSecretsResult> {
  if (items.length > 50 || (settings?.length ?? 0) > 200) throw new Error("Batch too large.");
  const run = await loadRun(ctx, runId);
  if (run.status !== "finalized") throw new Error("Finalize the transfer before restoring secrets.");
  const societyId = run.destSocietyId;
  if (!societyId) throw new Error("The run has no workspace.");
  const now = new Date().toISOString();
  const restored: string[] = [];
  const kept: string[] = [];
  const unmapped: string[] = [];
  for (const item of items) {
    const mapping = await mappingBySource(ctx, runId, item.sourceVaultItemId);
    const row = mapping?.sourceTable === "secretVaultItems" ? await ctx.db.get(mapping.destId as Id<"secretVaultItems">) : null;
    if (!mapping || !row || row.societyId !== societyId) { unmapped.push(item.sourceVaultItemId); continue; }
    if (row.secretEncrypted) { kept.push(row._id); continue; }
    if (!item.value) { unmapped.push(item.sourceVaultItemId); continue; }
    await ctx.db.patch(row._id, {
      ...(await sealVaultValue(item.value)),
      storageMode: "stored_encrypted", status: "Active", secretUpdatedAtISO: now, updatedAtISO: now,
    });
    await ctx.db.insert("activity", {
      societyId, actor, entityType: "secretVaultItem", entityId: row._id, subjectId: row._id,
      action: "restored", summary: `Restored the stored access value for "${row.name}" from a password-sealed backup (${run.origin === "backup-import" ? "workspace created from a backup" : `transfer run ${run.label}`}).`, createdAtISO: now,
    });
    restored.push(row._id);
  }
  const hasValue = async (vaultItemId: unknown) => {
    if (typeof vaultItemId !== "string") return false;
    const id = ctx.db.normalizeId("secretVaultItems", vaultItemId);
    const vault = id ? await ctx.db.get(id) : null;
    return Boolean(vault && vault.societyId === societyId && vault.secretEncrypted && vault.status === "Active");
  };
  let settingsRestored = 0;
  for (const setting of settings ?? []) {
    if (setting.status !== "active" && setting.status !== "inactive") continue;
    const mapping = await mappingBySource(ctx, runId, setting.sourceId);
    if (mapping?.sourceTable !== "aiProviderSettings") continue;
    const row = await ctx.db.get(mapping.destId as Id<"aiProviderSettings">);
    if (!row || row.societyId !== societyId || row.status !== "needs_validation" || !await hasValue(row.secretVaultItemId)) continue;
    await ctx.db.patch(row._id, { status: setting.status, updatedAtISO: now });
    settingsRestored += 1;
  }
  // Connections whose credential now resolves (the field is optional and read generically).
  const connectionsReady: Array<{ table: string; id: string }> = [];
  const restoredSet = new Set(restored);
  for (const row of await ctx.db.query("paperlessConnections").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect()) {
    const vaultItemId = (row as Record<string, unknown>).credentialVaultItemId;
    if (typeof vaultItemId === "string" && restoredSet.has(vaultItemId)) connectionsReady.push({ table: "paperlessConnections", id: row._id });
  }
  for (const row of await ctx.db.query("financialConnections").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect()) {
    const vaultItemId = (row as Record<string, unknown>).credentialVaultItemId;
    if (typeof vaultItemId === "string" && restoredSet.has(vaultItemId)) connectionsReady.push({ table: "financialConnections", id: row._id });
  }
  for (const row of await ctx.db.query("aiProviderSettings").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect()) {
    if (row.secretVaultItemId && restoredSet.has(row.secretVaultItemId)) connectionsReady.push({ table: "aiProviderSettings", id: row._id });
  }
  await ctx.db.patch(runId, { updatedAtISO: now });
  return { restored, kept, unmapped, settingsRestored, connectionsReady };
}

/** Deletes one page (up to 100 rows or files) of what the run wrote, never another workspace's, the society last. Call until `done`. */
export const abort = internalMutation({
  args: runArg,
  returns: v.object({ deleted: v.number(), done: v.boolean() }),
  handler: async (ctx, { runId }) => abortRunPage(ctx, runId),
});

export async function abortRunPage(ctx: MutationCtx, runId: Id<"workspaceTransferRuns">): Promise<{ deleted: number; done: boolean }> {
  const run = await loadRun(ctx, runId);
  if (run.status === "aborted") return { deleted: 0, done: true };
  if (run.status === "finalized") throw new Error("The workspace is open; members may have written to it. Abort is only for unfinalized runs.");
  if (run.status !== "aborting") await ctx.db.patch(runId, { status: "aborting", updatedAtISO: new Date().toISOString() });
  const db = convexPortableDb(ctx.db);
  const page = await ctx.db.query("workspaceTransferIdMap").withIndex("by_run_source", (q) => q.eq("runId", runId)).take(101);
  const rows = page.filter((mapping) => mapping.sourceTable !== "societies").slice(0, 100);
  const budget = pageBudget();
  for (const mapping of rows) {
    if (budget.full()) break;
    if (mapping.sourceTable === "_storage") {
      const storageId = ctx.db.system.normalizeId("_storage", mapping.destId);
      budget.take(mapping.sourceId, null);
      if (storageId) {
        const claims = await ctx.db.query("storageOwnership").withIndex("by_storage", (q) => q.eq("storageId", storageId)).collect();
        for (const claim of claims) if (claim.societyId === run.destSocietyId) await ctx.db.delete(claim._id);
        if (await ctx.db.system.get(storageId)) await ctx.storage.delete(storageId);
      }
    } else {
      const doc = await db.get(mapping.destId, mapping.sourceTable);
      budget.take(mapping.sourceId, doc);
      const owner = doc?.societyId;
      if (doc && (owner === undefined || owner === run.destSocietyId)) await db.delete(mapping.destId);
    }
    await ctx.db.delete(mapping._id);
  }
  let deleted = budget.rows;
  if (rows.length === 0) {
    for (const mapping of page) {
      if (await db.get(mapping.destId, "societies")) await db.delete(mapping.destId);
      await ctx.db.delete(mapping._id);
      deleted += 1;
    }
    for (const row of await ctx.db.query("workspaceTransferProgress").withIndex("by_run_slot", (q) => q.eq("runId", runId)).collect()) await ctx.db.delete(row._id);
    const now = new Date().toISOString();
    await ctx.db.patch(runId, { status: "aborted", finishedAtISO: now, updatedAtISO: now });
    return { deleted, done: true };
  }
  return { deleted, done: false };
}
