/**
 * "New workspace → Start from a backup" (src/features/backupImport).
 *
 * The signed-in person's browser reads an in-app backup ZIP
 * (shared/workspaceTransfer/appBackup.ts) and drives the same engine as the
 * operator's workspace transfer (shared/workspaceTransfer/engine.ts) through
 * these wrappers instead of the internal `workspaceTransfer:*` functions:
 *
 * - `start` creates the new workspace (the same creator check as
 *   `society:createWorkspace`) quarantined, and a run bound to the caller's
 *   login and to that workspace. Nobody has a membership in it until `finalize`,
 *   so it is in nobody's workspace list and every cron skips it.
 * - Every other call loads the run by id and refuses it unless the caller
 *   started it; writes reach only the run's own workspace (the engine refuses a
 *   reference to anything the run didn't write), and a finalized run accepts
 *   nothing more.
 * - The backup is untrusted: only tables an in-app backup may bring in are
 *   accepted, `societyId` is forced to the new workspace, login bindings and
 *   credentials are stripped by the table policy, document versions may only
 *   point at files this run uploaded, file ids held in text that name another
 *   workspace's file are removed, and every size is capped (BACKUP_IMPORT_LIMITS).
 * - `finalize` opens the workspace after the server-side verification: the
 *   caller becomes its Owner (bound to the imported membership with their
 *   verified email, or a new one), and the other imported people stay without
 *   logins until they're invited.
 * - `abort` removes everything the run wrote, the workspace last.
 *
 * Sealed secrets are restored by workspaceImportActions:restoreSecrets.
 *
 * The copy itself runs on the server (convex/workspaceImportJob.ts): after
 * `start`, the browser uploads the ZIP in pieces (`uploadChunkUrls`,
 * `registerChunks`) and `startJob` schedules the copy, which reads the ZIP from
 * storage, checks it as the browser did, and must arrive at the same plan the
 * person previewed. Its progress is on `status`/`mine`; the tab may close.
 * The pieces are deleted when the copy is done or fails for good, on `abort`,
 * and by a daily sweep when an upload is abandoned.
 */
import { v } from "convex/values";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { closeJob, deleteChunk, jobActive, jobFor, jobSummary } from "./lib/workspaceImportChunks";
import { normalizeSha256 } from "../shared/workspaceTransfer/validators";
import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { toPortableMutationCtx, toPortableQueryCtx } from "./lib/portable";
import {
  abortRunPage, completeApplyFor, currentSchemaDigest, idMapPageFor, insertItems, loadRun, mappingByDest, recordUploadedFile,
  recordUploadedFiles, requireWritable, restoreSecretItems, rewriteItems, runCounts, uploadUrlFor, uploadUrlsFor, verifyRunPage,
  type AcceptFile, type Run, type TransferItem, type WriteGuard,
} from "./workspaceTransfer";
import {
  insertResult, recordedFilesResult, restoreSecretsArgs, restoreSecretsResult, slotArg, TRANSFER_VALIDATORS as VALIDATORS, transferItem, uploadedFilesArg,
} from "./lib/workspaceTransferValidators";
import { seedSociety } from "./seedRecordTableMetadata";
import { assertWorkspaceCreator, seedNewSocietyOwnerPortable } from "../shared/functions/society";
import { ensureExternalIdentityPortable } from "../shared/functions/identity";
import { BACKUP_IMPORT_LIMITS, BACKUP_IMPORT_TABLES } from "../shared/workspaceTransfer/appBackup";
import { QUARANTINE_FIELD } from "../shared/workspaceTransfer/policy";
import { DELETION_FIELDS } from "../shared/workspaceDeletionLock";
import { idTokens, rewriteIdTokens, societyField, transformValue } from "../shared/workspaceTransfer/validators";
import { validExportId } from "../shared/sealedSecrets";

const runArg = { runId: v.id("workspaceTransferRuns") };
type Ctx = QueryCtx | MutationCtx;
type Caller = { issuer: string; subject: string; email?: string; emailVerified: boolean; name?: string; authProvider?: string };

const MAX_ROW_CHARS = 900_000;
const REMOVED_FILE = "removed-file-reference";

/** The signed-in person (a verified hosted login); service and gateway callers can't import. */
async function caller(ctx: Ctx): Promise<Caller> {
  const { principal } = await toPortableQueryCtx(ctx);
  if (principal.kind !== "user" || principal.assurance !== "verified-jwt" || !principal.issuer || !principal.subject || principal.gatewayService) {
    throw new Error("Sign in to start a workspace from a backup.");
  }
  return {
    issuer: principal.issuer, subject: principal.subject, emailVerified: principal.emailVerified === true,
    ...(principal.email ? { email: principal.email } : {}), ...(principal.name ? { name: principal.name } : {}),
    ...(principal.authProvider ? { authProvider: principal.authProvider } : {}),
  };
}

const ownsRun = (run: Run | null, who: { issuer: string; subject: string }): run is Run =>
  Boolean(run && run.origin === "backup-import" && run.ownerIssuer === who.issuer && run.ownerSubject === who.subject);

/** The caller's own import run; any other run (another person's, or an operator transfer) is "not found". */
async function ownRun(ctx: Ctx, runId: Id<"workspaceTransferRuns">, who: Caller): Promise<Run> {
  const run = await ctx.db.get(runId);
  if (!ownsRun(run, who)) throw new Error("That backup import was not found.");
  return run;
}

/** An import that may still be written to. */
export function requireOpen(run: Run) {
  if (run.status === "finalized") throw new Error("This workspace is already open; the import can't change it any more.");
  if (run.status === "aborting" || run.status === "aborted") throw new Error("This import was cancelled.");
  requireWritable(run);
}

function checkBatch(items: TransferItem[]) {
  if (items.length > BACKUP_IMPORT_LIMITS.batchRows) throw new Error(`Send at most ${BACKUP_IMPORT_LIMITS.batchRows} records at a time.`);
  if (JSON.stringify(items).length > BACKUP_IMPORT_LIMITS.batchChars) throw new Error("This batch of records is too large; send fewer at a time.");
}

/**
 * The untrusted-input rules every row of an import passes before the engine's
 * own reference check (convex/workspaceTransfer.ts `prepareDoc`).
 */
export const importGuard: WriteGuard = async (ctx, run, table, doc, lookup) => {
  if (!BACKUP_IMPORT_TABLES.has(table)) throw new Error(`A backup import doesn't bring in ${table} records.`);
  if (JSON.stringify(doc).length > MAX_ROW_CHARS) throw new Error(`A ${table} record is too large to import.`);
  const validator = VALIDATORS.get(table);
  if (!validator) throw new Error(`A backup import doesn't bring in ${table} records.`);
  if (table === "societies") {
    // A backup can't schedule its own removal or come in archived.
    delete doc.removedAtISO;
    delete doc.archivedAtISO;
    delete doc[QUARANTINE_FIELD];
    for (const field of DELETION_FIELDS) delete doc[field];
    if (run.workspaceName) doc.name = run.workspaceName;
  } else if (societyField(validator) !== "none") {
    // Whatever the backup says, its rows belong to the new workspace.
    if (!run.destSocietyId) throw new Error("Create the workspace before its records.");
    doc.societyId = run.destSocietyId;
  }
  if (table === "documentVersions") {
    // A version may only point at a file this run uploaded, or carry its own inline content.
    const key = typeof doc.storageKey === "string" ? doc.storageKey : "";
    const mapped = doc.storageProvider === "convex" && key ? await lookup(key) : null;
    const inline = doc.storageProvider === "generated-inline" && key.startsWith("data:");
    if (mapped?.sourceTable !== "_storage" && !inline) {
      doc.storageProvider = "unavailable";
      doc.storageKey = "";
    }
  }
  // File ids held in text: one that names a file on this deployment this run didn't upload is removed.
  const tokens = new Set<string>();
  transformValue(validator, doc, (_target, id) => id, (value) => {
    for (const token of idTokens(value, (candidate) => ctx.db.system.normalizeId("_storage", candidate) !== null)) tokens.add(token);
    return value;
  });
  const foreign = new Set<string>();
  for (const token of tokens) {
    const mapping = await lookup(token);
    if (mapping?.sourceTable === "_storage") continue;
    const storageId = ctx.db.system.normalizeId("_storage", token);
    if (storageId && await ctx.db.system.get(storageId)) foreign.add(token);
  }
  if (foreign.size) {
    const cleaned = transformValue(validator, doc, (_target, id) => id, (value) => rewriteIdTokens(value, (token) => foreign.has(token) ? REMOVED_FILE : undefined).value);
    if (cleaned.ok && cleaned.value && typeof cleaned.value === "object") {
      for (const key of Object.keys(doc)) delete doc[key];
      Object.assign(doc, cleaned.value);
    }
  }
};

async function runSummary(ctx: Ctx, run: Run) {
  const counts = await runCounts(ctx, run);
  return {
    job: jobSummary(await jobFor(ctx, run._id)), verifyCheckedRows: run.verifyCheckedRows ?? 0,
    runId: run._id, status: run.status, sourceName: run.sourceName ?? "", workspaceName: run.workspaceName ?? run.sourceName ?? "",
    societyId: run.destSocietyId ?? null, planDigest: run.planDigest, exportDigest: run.exportDigest,
    plannedRows: run.plannedRows, plannedFiles: run.plannedFiles, insertedRows: counts.insertedRows, rewrittenRows: counts.rewrittenRows, uploadedFiles: counts.uploadedFiles,
    sealedSecrets: run.sealedSecrets ?? 0, verified: Boolean(run.serverVerifiedAtISO), verifyIssues: run.verifyIssues ?? 0,
    ownerMembership: run.ownerMembership ?? null, secretsOutcome: run.secretsOutcome ?? null,
    createdAtISO: run.createdAtISO, updatedAtISO: run.updatedAtISO, finishedAtISO: run.finishedAtISO ?? null,
  };
}
export type BackupImportRunSummary = Awaited<ReturnType<typeof runSummary>>;

const hex64 = /^[a-f0-9]{64}$/;

export const start = authorizedMutation("workspaceImport:start", mutation)({
  args: {
    sourceSocietyId: v.string(),
    sourceExportId: v.optional(v.string()),
    sourceName: v.string(),
    workspaceName: v.optional(v.string()),
    planDigest: v.string(), exportDigest: v.string(), schemaDigest: v.string(),
    plannedRows: v.number(), plannedFiles: v.number(), plannedFileBytes: v.number(), sealedSecrets: v.number(),
    society: v.any(),
  },
  returns: v.object({ runId: v.id("workspaceTransferRuns"), societyId: v.id("societies"), resumed: v.boolean() }),
  handler: async (ctx, args) => {
    const who = await caller(ctx);
    await assertWorkspaceCreator(await toPortableQueryCtx(ctx));
    if (!hex64.test(args.planDigest) || !hex64.test(args.exportDigest)) throw new Error("This backup's plan is invalid; choose the file again.");
    if (args.schemaDigest !== await currentSchemaDigest()) throw new Error("Societyer was updated while this page was open. Reload the page and choose the backup again.");
    if (!validExportId(args.sourceSocietyId) || (args.sourceExportId !== undefined && !validExportId(args.sourceExportId))) throw new Error("This backup's organization id is invalid.");
    const count = (value: number, max: number, what: string) => {
      if (!Number.isSafeInteger(value) || value < 0) throw new Error(`The number of ${what} is invalid.`);
      if (value > max) throw new Error(`This backup has more ${what} than an import accepts (at most ${max.toLocaleString("en-CA")}).`);
    };
    count(args.plannedRows, BACKUP_IMPORT_LIMITS.rows, "records");
    count(args.plannedFiles, BACKUP_IMPORT_LIMITS.files, "files");
    count(args.plannedFileBytes, BACKUP_IMPORT_LIMITS.totalFileBytes, "file bytes");
    count(args.sealedSecrets, 10_000, "sealed passwords and tokens");
    if (args.plannedRows < 1) throw new Error("This backup has no records to import.");
    const workspaceName = args.workspaceName?.trim().slice(0, 200) || undefined;
    const sourceName = args.sourceName.trim().slice(0, 200) || "Workspace";

    const mine = await ctx.db.query("workspaceTransferRuns").withIndex("by_owner", (q) => q.eq("ownerIssuer", who.issuer).eq("ownerSubject", who.subject)).collect();
    const open = mine.filter((run) => run.origin === "backup-import" && run.status !== "finalized" && run.status !== "aborted");
    const same = open.find((run) => run.planDigest === args.planDigest && run.status !== "aborting");
    if (same?.destSocietyId) return { runId: same._id, societyId: same.destSocietyId, resumed: true };
    if (open.length >= BACKUP_IMPORT_LIMITS.openImportsPerPerson) {
      throw new Error(`Finish or cancel your other backup imports first (at most ${BACKUP_IMPORT_LIMITS.openImportsPerPerson} at a time).`);
    }
    const now = new Date().toISOString();
    const runId = await ctx.db.insert("workspaceTransferRuns", {
      label: `import-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
      sourceDeployment: "backup-import", sourceSocietyId: args.sourceSocietyId, status: "applying",
      planDigest: args.planDigest, exportDigest: args.exportDigest, schemaDigest: args.schemaDigest,
      plannedRows: args.plannedRows, plannedFiles: args.plannedFiles, insertedRows: 0, rewrittenRows: 0, uploadedFiles: 0, boundMemberships: 0,
      origin: "backup-import", ownerIssuer: who.issuer, ownerSubject: who.subject, sourceName,
      ...(workspaceName ? { workspaceName } : {}), ...(args.sourceExportId ? { sourceExportId: args.sourceExportId } : {}),
      plannedFileBytes: args.plannedFileBytes, uploadedFileBytes: 0, sealedSecrets: args.sealedSecrets,
      createdAtISO: now, updatedAtISO: now,
    });
    if (typeof args.society !== "object" || args.society === null || Array.isArray(args.society)) throw new Error("This backup has no organization record.");
    const { results: [created] } = await insertItems(ctx, runId, [{ table: "societies", sourceId: args.sourceSocietyId, doc: args.society }], importGuard);
    const run = await loadRun(ctx, runId);
    if (!run.destSocietyId || run.destSocietyId !== created.destId) throw new Error("The workspace could not be created.");
    return { runId, societyId: run.destSocietyId, resumed: false };
  },
});

/** The caller's backup imports, newest first (unfinished ones to resume or cancel, and recently opened ones). */
export const mine = authorizedQuery("workspaceImport:mine", query)({
  args: {},
  returns: v.any(),
  handler: async (ctx) => {
    const who = await caller(ctx).catch(() => null);
    if (!who) return [];
    const runs = await ctx.db.query("workspaceTransferRuns").withIndex("by_owner", (q) => q.eq("ownerIssuer", who.issuer).eq("ownerSubject", who.subject)).collect();
    const shown = runs.filter((run) => run.origin === "backup-import" && run.status !== "aborted")
      .sort((a, b) => b.createdAtISO.localeCompare(a.createdAtISO)).slice(0, 20);
    return Promise.all(shown.map((run) => runSummary(ctx, run)));
  },
});

export const status = authorizedQuery("workspaceImport:status", query)({
  args: runArg,
  returns: v.any(),
  handler: async (ctx, { runId }) => runSummary(ctx, await ownRun(ctx, runId, await caller(ctx))),
});

export const idMapPage = authorizedQuery("workspaceImport:idMapPage", query)({
  args: { ...runArg, cursor: v.union(v.string(), v.null()) },
  returns: v.any(),
  handler: async (ctx, { runId, cursor }) => {
    await ownRun(ctx, runId, await caller(ctx));
    return idMapPageFor(ctx, runId, cursor);
  },
});

/**
 * Rows of an untrusted import, capped at the backup's planned count. Batches run
 * a few at a time in separate write slots; each checks the run's folded count
 * plus its own slot's, so the cap holds per slot without the slots contending
 * (at worst `TRANSFER_BATCH.slots` times the planned rows, and `completeApply`
 * then refuses the run).
 */
export async function importInsert(ctx: MutationCtx, runId: Id<"workspaceTransferRuns">, items: TransferItem[], slot: number | undefined) {
  checkBatch(items);
  const { results, slotView } = await insertItems(ctx, runId, items, importGuard, slot);
  const run = await loadRun(ctx, runId);
  if (slotView.insertedRows > run.plannedRows) throw new Error("The import sent more records than its backup holds.");
  return results;
}

export async function importRewrite(ctx: MutationCtx, runId: Id<"workspaceTransferRuns">, items: TransferItem[], slot: number | undefined) {
  checkBatch(items);
  return rewriteItems(ctx, runId, items, importGuard, slot);
}

/** Size caps for a file of an untrusted import (see `importInsert` for how the counts are bounded). */
export const acceptImportFile: AcceptFile = (run, size, before) => {
  if (size > BACKUP_IMPORT_LIMITS.fileBytes) return `A file is larger than the ${Math.round(BACKUP_IMPORT_LIMITS.fileBytes / 1024 ** 2)} MB an import accepts; it was deleted.`;
  if (before.uploadedFiles + 1 > run.plannedFiles) return "The import sent more files than its backup holds; the extra file was deleted.";
  if (before.uploadedFileBytes + size > (run.plannedFileBytes ?? 0)) return "The import's files are larger than its backup said; the extra file was deleted.";
  return null;
};

export const insertBatch = authorizedMutation("workspaceImport:insertBatch", mutation)({
  args: { ...runArg, ...slotArg, items: v.array(transferItem) },
  returns: v.array(insertResult),
  handler: async (ctx, { runId, items, slot }) => {
    requireOpen(await ownRun(ctx, runId, await caller(ctx)));
    return importInsert(ctx, runId, items, slot);
  },
});

async function openForUpload(ctx: MutationCtx, runId: Id<"workspaceTransferRuns">) {
  const run = await ownRun(ctx, runId, await caller(ctx));
  requireOpen(run);
  if ((await runCounts(ctx, run)).uploadedFiles >= run.plannedFiles) throw new Error("Every file of this backup is already uploaded.");
}

export const generateUploadUrl = authorizedMutation("workspaceImport:generateUploadUrl", mutation)({
  args: runArg,
  returns: v.string(),
  handler: async (ctx, { runId }) => {
    await openForUpload(ctx, runId);
    return uploadUrlFor(ctx, runId);
  },
});

export const generateUploadUrls = authorizedMutation("workspaceImport:generateUploadUrls", mutation)({
  args: { ...runArg, count: v.number() },
  returns: v.array(v.string()),
  handler: async (ctx, { runId, count }) => {
    await openForUpload(ctx, runId);
    return uploadUrlsFor(ctx, runId, count);
  },
});

export const recordFile = authorizedMutation("workspaceImport:recordFile", mutation)({
  args: { ...runArg, ...slotArg, sourceId: v.string(), destStorageId: v.string(), sha256: v.string(), size: v.number() },
  returns: v.object({ destId: v.string(), recorded: v.boolean() }),
  handler: async (ctx, args) => {
    requireOpen(await ownRun(ctx, args.runId, await caller(ctx)));
    if (args.sourceId.length > 200) throw new Error("Invalid file id.");
    return recordUploadedFile(ctx, args, acceptImportFile);
  },
});

export const recordFiles = authorizedMutation("workspaceImport:recordFiles", mutation)({
  args: { ...runArg, ...slotArg, files: uploadedFilesArg },
  returns: recordedFilesResult,
  handler: async (ctx, { runId, slot, files }) => {
    requireOpen(await ownRun(ctx, runId, await caller(ctx)));
    if (files.some((file) => file.sourceId.length > 200)) throw new Error("Invalid file id.");
    return recordUploadedFiles(ctx, runId, files, slot, acceptImportFile);
  },
});

export const rewriteBatch = authorizedMutation("workspaceImport:rewriteBatch", mutation)({
  args: { ...runArg, ...slotArg, items: v.array(transferItem) },
  returns: v.number(),
  handler: async (ctx, { runId, items, slot }) => {
    requireOpen(await ownRun(ctx, runId, await caller(ctx)));
    return importRewrite(ctx, runId, items, slot);
  },
});

export const completeApply = authorizedMutation("workspaceImport:completeApply", mutation)({
  args: runArg,
  returns: v.null(),
  handler: async (ctx, { runId }) => {
    requireOpen(await ownRun(ctx, runId, await caller(ctx)));
    return completeApplyFor(ctx, runId);
  },
});

export const verifyPage = authorizedMutation("workspaceImport:verifyPage", mutation)({
  args: { ...runArg, restart: v.boolean() },
  returns: v.object({ checked: v.number(), issues: v.array(v.string()), isDone: v.boolean(), totalIssues: v.number() }),
  handler: async (ctx, { runId, restart }) => {
    requireOpen(await ownRun(ctx, runId, await caller(ctx)));
    return verifyRunPage(ctx, runId, restart);
  },
});

/** Imported memberships with the caller's verified email (bound to them at finalize). */
async function importedMembershipFor(ctx: MutationCtx, run: Run, email: string) {
  const societyId = run.destSocietyId!;
  const wanted = email.trim().toLowerCase();
  const rows = (await ctx.db.query("users").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect())
    .filter((row) => row.email.trim().toLowerCase() === wanted && !row.authSubject && !row.authIssuer && !row.externalIdentityId);
  const imported: typeof rows = [];
  for (const row of rows) if ((await mappingByDest(ctx, run._id, row._id))?.sourceTable === "users") imported.push(row);
  return imported.length === 1 ? imported[0] : null;
}

/**
 * Opens the workspace after a passing server verification: clears the
 * quarantine, restores the public slug when it is free, seeds record-table
 * metadata, and makes the caller its Owner. Calling it again returns the result.
 */
export const finalize = authorizedMutation("workspaceImport:finalize", mutation)({
  args: runArg,
  returns: v.object({
    societyId: v.id("societies"), ownerMembership: v.union(v.literal("imported"), v.literal("new")),
    publicSlug: v.optional(v.string()), publicSlugDropped: v.optional(v.string()),
  }),
  handler: async (ctx, { runId }) => {
    const who = await caller(ctx);
    const run = await ownRun(ctx, runId, who);
    if (run.status === "finalized" && run.destSocietyId && run.ownerMembership) return { societyId: run.destSocietyId, ownerMembership: run.ownerMembership };
    requireOpen(run);
    if ((run.status !== "applied" && run.status !== "verified") || !run.serverVerifiedAtISO || run.verifyIssues) {
      throw new Error("Upload and check the whole backup before opening the workspace.");
    }
    const portable = await toPortableMutationCtx(ctx);
    await assertWorkspaceCreator(portable);
    const societyId = run.destSocietyId;
    const society = societyId ? await ctx.db.get(societyId) : null;
    if (!societyId || !society?.transferQuarantinedAtISO) throw new Error("The imported workspace is missing.");
    const now = new Date().toISOString();
    let publicSlug: string | undefined;
    let publicSlugDropped: string | undefined;
    if (run.deferredPublicSlug) {
      const slug = run.deferredPublicSlug;
      const taken = await ctx.db.query("societies").withIndex("by_public_slug", (q) => q.eq("publicSlug", slug)).first();
      if (taken) publicSlugDropped = slug;
      else publicSlug = slug;
    }
    await ctx.db.patch(societyId, { transferQuarantinedAtISO: undefined, ...(publicSlug ? { publicSlug } : {}) });
    await seedSociety(ctx, societyId);

    // The uploader becomes the Owner: their imported membership when their verified email matches one, else a new one.
    let ownerUserId: Id<"users">;
    let ownerMembership: "imported" | "new";
    const match = who.email && who.emailVerified ? await importedMembershipFor(ctx, run, who.email) : null;
    if (match) {
      const externalIdentityId = await ensureExternalIdentityPortable(portable, who.issuer, who.subject) as Id<"externalIdentities">;
      await ctx.db.patch(match._id, {
        authIssuer: who.issuer, authSubject: who.subject, authProvider: who.authProvider || who.issuer, externalIdentityId,
        role: "Owner", status: "Active", emailVerifiedAtISO: now, lastLoginAtISO: now,
      });
      ownerUserId = match._id;
      ownerMembership = "imported";
    } else {
      ownerUserId = await seedNewSocietyOwnerPortable(portable, {
        societyId, placeholderEmail: who.email ?? "owner@workspace.local", placeholderDisplayName: who.name ?? "Owner", createdAtISO: now,
      }) as Id<"users">;
      ownerMembership = "new";
    }
    await ctx.db.insert("activity", {
      societyId, actor: who.name ?? who.email ?? "Owner", entityType: "society", entityId: societyId, subjectId: societyId, action: "created-from-backup",
      summary: `Created this workspace from a backup of ${run.sourceName ?? "another workspace"}. ${ownerMembership === "imported" ? "The backup's membership with the same email became the Owner." : "A new Owner membership was added."} Other people from the backup have no login until they're invited.`,
      createdAtISO: now,
    });
    await ctx.db.patch(runId, {
      status: "finalized", finishedAtISO: now, updatedAtISO: now, clientVerifiedAtISO: now,
      ownerUserId, ownerMembership, boundMemberships: ownerMembership === "imported" ? 1 : 0,
    });
    await closeJob(ctx, runId, "ready");
    return { societyId, ownerMembership, ...(publicSlug ? { publicSlug } : {}), ...(publicSlugDropped ? { publicSlugDropped } : {}) };
  },
});

/** Removes one page of what the run wrote (the workspace last). Call until `done`. */
export const abort = authorizedMutation("workspaceImport:abort", mutation)({
  args: runArg,
  returns: v.object({ deleted: v.number(), done: v.boolean() }),
  handler: async (ctx, { runId }) => {
    const run = await ownRun(ctx, runId, await caller(ctx));
    if (run.status === "finalized") throw new Error("This workspace is already open. Remove it from its settings instead.");
    // A server-side copy stops at its next batch (the run is no longer open) and its upload goes.
    await closeJob(ctx, runId, "cancelled");
    return abortRunPage(ctx, runId);
  },
});

// ---------------------------------------------------------------- server-side copy (convex/workspaceImportJob.ts)

const MAX_CHUNKS = Math.ceil(BACKUP_IMPORT_LIMITS.zipBytes / BACKUP_IMPORT_LIMITS.chunkBytes);
const hexSha = /^[a-f0-9]{64}$/;

/** A run whose ZIP may be uploaded: open, and not being copied or already copied on the server. */
async function uploadableRun(ctx: MutationCtx, runId: Id<"workspaceTransferRuns">) {
  const run = await ownRun(ctx, runId, await caller(ctx));
  requireOpen(run);
  const job = await jobFor(ctx, runId);
  if (jobActive(job)) throw new Error("This backup is already being copied on the server.");
  if (job?.state === "ready") throw new Error("This backup is already copied; open the workspace.");
  return run;
}

/** Upload URLs for pieces of the backup ZIP. */
export const uploadChunkUrls = authorizedMutation("workspaceImport:uploadChunkUrls", mutation)({
  args: { ...runArg, count: v.number() },
  returns: v.array(v.string()),
  handler: async (ctx, { runId, count }) => {
    await uploadableRun(ctx, runId);
    if (!Number.isInteger(count) || count < 1 || count > 10) throw new Error("Ask for 1 to 10 upload URLs.");
    const urls: string[] = [];
    for (let index = 0; index < count; index++) urls.push(await ctx.storage.generateUploadUrl());
    return urls;
  },
});

/** The pieces uploaded so far (after a reload, the browser sends only the missing ones). */
export const chunks = authorizedQuery("workspaceImport:chunks", query)({
  args: runArg,
  returns: v.array(v.object({ index: v.number(), size: v.number(), sha256: v.string() })),
  handler: async (ctx, { runId }) => {
    await ownRun(ctx, runId, await caller(ctx));
    const rows = await ctx.db.query("workspaceImportChunks").withIndex("by_run_index", (q) => q.eq("runId", runId)).take(MAX_CHUNKS + 1);
    return rows.map((row) => ({ index: row.index, size: row.size, sha256: row.sha256 }));
  },
});

/**
 * Records uploaded pieces after checking storage's own SHA-256 and size. A
 * piece already recorded with the same bytes keeps the first copy; one with
 * different bytes replaces it. A refused upload is deleted.
 */
export const registerChunks = authorizedMutation("workspaceImport:registerChunks", mutation)({
  args: { ...runArg, chunks: v.array(v.object({ index: v.number(), storageId: v.string(), sha256: v.string() })) },
  // Refused pieces are deleted and reported (not thrown, which would undo the delete).
  returns: v.object({ refused: v.array(v.object({ index: v.number(), reason: v.string() })) }),
  handler: async (ctx, args) => {
    await uploadableRun(ctx, args.runId);
    if (args.chunks.length > 10) throw new Error("Record at most 10 pieces at a time.");
    const now = new Date().toISOString();
    const refused: Array<{ index: number; reason: string }> = [];
    for (const chunk of args.chunks) {
      const storageId = ctx.db.system.normalizeId("_storage", chunk.storageId);
      if (!storageId) throw new Error("Not a storage id.");
      const meta = await ctx.db.system.get(storageId);
      if (!meta) throw new Error("An uploaded piece of the backup was not found.");
      const claimed = await ctx.db.query("storageOwnership").withIndex("by_storage", (q) => q.eq("storageId", storageId)).first();
      const used = await ctx.db.query("workspaceImportChunks").withIndex("by_storage", (q) => q.eq("storageId", storageId)).first();
      if (claimed || used) throw new Error("That upload is already in use.");
      const sha256 = chunk.sha256.toLowerCase();
      const reason = !Number.isInteger(chunk.index) || chunk.index < 0 || chunk.index >= MAX_CHUNKS ? "Invalid piece number."
        : !hexSha.test(sha256) || normalizeSha256(meta.sha256) !== sha256 ? "A piece of the backup arrived damaged; it was deleted. Try again."
          : meta.size < 1 || meta.size > BACKUP_IMPORT_LIMITS.chunkBytes ? "A piece of the backup has the wrong size; it was deleted." : null;
      if (reason) {
        await ctx.storage.delete(storageId);
        refused.push({ index: chunk.index, reason });
        continue;
      }
      const existing = await ctx.db.query("workspaceImportChunks").withIndex("by_run_index", (q) => q.eq("runId", args.runId).eq("index", chunk.index)).unique();
      if (existing?.sha256 === sha256 && existing.size === meta.size) {
        await ctx.storage.delete(storageId);
        continue;
      }
      if (existing) await deleteChunk(ctx, existing);
      await ctx.db.insert("workspaceImportChunks", { runId: args.runId, index: chunk.index, storageId, size: meta.size, sha256, createdAtISO: now });
    }
    return { refused };
  },
});

/**
 * Starts the server-side copy once every piece of a `zipBytes` ZIP is uploaded.
 * Calling it again while the copy runs (or after it is done) changes nothing;
 * after a failure it starts over from where the run stands.
 */
export const startJob = authorizedMutation("workspaceImport:startJob", mutation)({
  args: { ...runArg, zipBytes: v.number() },
  returns: v.null(),
  handler: async (ctx, { runId, zipBytes }) => {
    const run = await ownRun(ctx, runId, await caller(ctx));
    requireOpen(run);
    const job = await jobFor(ctx, runId);
    if (jobActive(job) || job?.state === "ready") return null;
    const chunkBytes = BACKUP_IMPORT_LIMITS.chunkBytes;
    if (!Number.isSafeInteger(zipBytes) || zipBytes < 22 || zipBytes > BACKUP_IMPORT_LIMITS.zipBytes) throw new Error("The backup's size is invalid.");
    const chunkCount = Math.ceil(zipBytes / chunkBytes);
    const rows = await ctx.db.query("workspaceImportChunks").withIndex("by_run_index", (q) => q.eq("runId", runId)).take(MAX_CHUNKS + 1);
    const complete = rows.length === chunkCount && rows.every((row, index) =>
      row.index === index && row.size === (index === chunkCount - 1 ? zipBytes - chunkBytes * (chunkCount - 1) : chunkBytes));
    if (!complete) throw new Error("The backup isn't fully uploaded yet; choose the file again to continue.");
    const now = new Date().toISOString();
    const fields = { state: "queued" as const, phase: "queued", done: 0, total: 0, error: undefined, attempts: 0, zipBytes, chunkBytes, chunkCount, updatedAtISO: now };
    if (job) await ctx.db.patch(job._id, fields);
    else await ctx.db.insert("workspaceImportJobs", { runId, step: 0, createdAtISO: now, ...fields });
    await ctx.scheduler.runAfter(0, internal.workspaceImportJob.step, { runId });
    return null;
  },
});

/** After finalize: the imported people who have no login yet, for the invite checklist. */
export const people = authorizedQuery("workspaceImport:people", query)({
  args: runArg,
  returns: v.any(),
  handler: async (ctx, { runId }) => {
    const run = await ownRun(ctx, runId, await caller(ctx));
    if (run.status !== "finalized" || !run.destSocietyId) return [];
    const societyId = run.destSocietyId;
    const rows = await ctx.db.query("users").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
    const pending = await ctx.db.query("invitations").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
    const invited = new Set(pending.filter((row) => !row.acceptedAtISO && !row.revokedAtISO).map((row) => String(row.targetUserId ?? "")));
    return rows.filter((row) => !row.authSubject && row._id !== run.ownerUserId).map((row) => ({
      userId: row._id, email: row.email, displayName: row.displayName, role: row.role, status: row.status, invited: invited.has(row._id),
    }));
  },
});

// ---------------------------------------------------------------- sealed secrets (workspaceImportActions)

/** The run, when the given login started it (the Node action passes its own verified identity). */
export const runForOwner = internalQuery({
  args: { ...runArg, issuer: v.string(), subject: v.string() },
  returns: v.any(),
  handler: async (ctx, { runId, issuer, subject }) => {
    const run = await ctx.db.get(runId);
    return ownsRun(run, { issuer, subject })
      ? { status: run.status, sourceSocietyId: run.sourceSocietyId, sourceExportId: run.sourceExportId ?? null, societyId: run.destSocietyId ?? null }
      : null;
  },
});

export const restoreSecretBatch = internalMutation({
  args: { ...runArg, issuer: v.string(), subject: v.string(), actor: v.string(), ...restoreSecretsArgs },
  returns: restoreSecretsResult,
  handler: async (ctx, { runId, issuer, subject, actor, items, settings }) => {
    const run = await ctx.db.get(runId);
    if (!ownsRun(run, { issuer, subject })) throw new Error("That backup import was not found.");
    return restoreSecretItems(ctx, runId, items, settings, actor);
  },
});

export const recordSecretsOutcome = internalMutation({
  args: { ...runArg, issuer: v.string(), subject: v.string(), outcome: v.string() },
  returns: v.null(),
  handler: async (ctx, { runId, issuer, subject, outcome }) => {
    const run = await ctx.db.get(runId);
    if (!ownsRun(run, { issuer, subject })) throw new Error("That backup import was not found.");
    await ctx.db.patch(runId, { secretsOutcome: outcome.slice(0, 500), updatedAtISO: new Date().toISOString() });
    return null;
  },
});
