/**
 * "Start from a backup" in the hosted app: reads an in-app backup ZIP with the
 * shared reader (shared/workspaceTransfer/appBackup.ts) and drives the shared
 * transfer engine against the authorized `workspaceImport:*` functions
 * (convex/workspaceImport.ts). Nothing here is trusted by the server; it only
 * does the work the operator CLI would otherwise do.
 *
 * The copy normally runs on the server (`runServerBackupImport`): the browser
 * reads, checks and previews the ZIP, keeps the backup password to itself, and
 * uploads the ZIP in pieces; the server copies it and the page only follows
 * along, so it can be closed. `runBackupImport` (the copy driven from the
 * browser) remains for a backup whose records are too large for one server
 * step, and for tests.
 */
import type { FunctionReference } from "convex/server";
import { api } from "./convexApi";
import { openZip, readZipEntryBytes, type ZipReaderEntry } from "./zipStream";
import {
  BACKUP_IMPORT_LIMITS, isAppBackupLayout, planAppBackup, readAppBackup,
  type AppBackup, type AppBackupFile, type AppBackupPlan, type BackupEntryReader,
} from "../../shared/workspaceTransfer/appBackup";
import { applyPlan, inPool, pass1Doc, postUploads, type ApplyProgress, type TransferDestination, type TransferPlan } from "../../shared/workspaceTransfer/engine";
import { sha256Hex, tableValidators, type TableValidators } from "../../shared/workspaceTransfer/validators";
import { summarizeConnectionsManifest, summarizeExternalFileLinks, summarizeExternalFilesManifest } from "../../shared/exportManifests";
import { parseSealedSecretsFile, type SealedSecretsFile } from "../../shared/sealedSecrets";

let validatorsPromise: Promise<TableValidators> | null = null;
/** This release's table validators; the schema is loaded only when someone imports a backup. */
function schemaValidators(): Promise<TableValidators> {
  return (validatorsPromise ??= import("../../convex/schema").then((module) => tableValidators(module.default)));
}

function fileReader(file: File, entries: Map<string, ZipReaderEntry>): BackupEntryReader {
  return {
    names: () => [...entries.values()].filter((entry) => !entry.dir).map((entry) => entry.name),
    size: (name) => {
      const entry = entries.get(name);
      return entry && !entry.dir ? entry.size : undefined;
    },
    read: async (name) => {
      const entry = entries.get(name);
      if (!entry || entry.dir) throw new Error(`The backup has no ${name}.`);
      return readZipEntryBytes(file, entry);
    },
  };
}

/** What the import needs of a Convex client (`useConvex()` in the app; convex-test in scripts/check-workspace-import.ts). */
export type ImportClient = {
  query(reference: FunctionReference<"query">, args: Record<string, unknown>): Promise<unknown>;
  mutation(reference: FunctionReference<"mutation">, args: Record<string, unknown>): Promise<unknown>;
  action(reference: FunctionReference<"action">, args: Record<string, unknown>): Promise<unknown>;
};

export type BackupImportPreview = {
  fileName: string;
  backup: AppBackup;
  plan: AppBackupPlan;
  reader: BackupEntryReader;
  connections: ReturnType<typeof summarizeConnectionsManifest>;
  externalFiles: ReturnType<typeof summarizeExternalFilesManifest>;
  fileLinks: ReturnType<typeof summarizeExternalFileLinks>;
  sealed?: SealedSecretsFile;
  sealedError?: string;
};

/** Reads, checks and plans a backup ZIP in the browser. Throws plain-language errors. */
export async function readBackupForImport(file: File, options: { sourceSocietyId?: string } = {}): Promise<BackupImportPreview> {
  if (file.size === 0) throw new Error(`"${file.name}" is empty.`);
  if (file.size > BACKUP_IMPORT_LIMITS.zipBytes) throw new Error(`Choose a backup smaller than ${Math.round(BACKUP_IMPORT_LIMITS.zipBytes / 1024 ** 3)} GB.`);
  let entries: Map<string, ZipReaderEntry>;
  try {
    entries = await openZip(file);
  } catch {
    throw new Error(`"${file.name}" is not a readable ZIP. It may be damaged or only partly downloaded.`);
  }
  const reader = fileReader(file, entries);
  if (!isAppBackupLayout(reader.names())) throw new Error("This ZIP isn't a Societyer backup. Use the ZIP from Data export → Export ZIP.");
  const backup = await readAppBackup(reader);
  const plan = await planAppBackup(backup, await schemaValidators(), options.sourceSocietyId ? { sourceSocietyId: options.sourceSocietyId } : {});
  const preview: BackupImportPreview = {
    fileName: file.name, backup, plan, reader,
    connections: summarizeConnectionsManifest(backup.sidecars.connections),
    externalFiles: summarizeExternalFilesManifest(backup.sidecars.externalFiles),
    fileLinks: summarizeExternalFileLinks(backup.sidecars.externalFiles),
  };
  if (backup.sidecars.sealed !== undefined) {
    try {
      preview.sealed = parseSealedSecretsFile(backup.sidecars.sealed);
      if (preview.sealed.binding.sourceSocietyId !== plan.sourceSocietyId || (plan.exportId && preview.sealed.binding.exportId !== plan.exportId)) {
        preview.sealedError = "The passwords and tokens in this ZIP were sealed for a different export, so they can't be restored from it.";
        delete preview.sealed;
      } else if (!plan.exportId) {
        preview.sealedError = "This backup doesn't record which export sealed its passwords and tokens, so they can't be restored from it.";
        delete preview.sealed;
      }
    } catch (error) {
      preview.sealedError = error instanceof Error ? error.message : "The sealed passwords and tokens can't be read.";
    }
  }
  return preview;
}

export type BackupImportRun = {
  runId: string;
  status: string;
  sourceName: string;
  workspaceName: string;
  societyId: string | null;
  planDigest: string;
  plannedRows: number;
  plannedFiles: number;
  insertedRows: number;
  rewrittenRows: number;
  uploadedFiles: number;
  sealedSecrets: number;
  ownerMembership: "imported" | "new" | null;
  secretsOutcome: string | null;
  createdAtISO: string;
  verifyCheckedRows: number;
  /** The server-side copy, once started (convex/workspaceImportJobs.ts). */
  job: ServerImportJob | null;
};

export type ServerImportJob = {
  state: "queued" | "running" | "ready" | "failed" | "cancelled";
  phase: string | null;
  done: number;
  total: number;
  error: string | null;
  attempts: number;
  updatedAtISO: string;
};

export type BackupImportProgress = ApplyProgress | { phase: "start" | "upload" | "queued" | "read" | "verify" | "finalize"; done: number; total: number };

export type BackupImportResult = { runId: string; societyId: string; ownerMembership: "imported" | "new"; publicSlugDropped?: string };

const ENGINE_FUNCTIONS: Record<string, string> = {
  "workspaceTransfer:idMapPage": "idMapPage",
  "workspaceTransfer:insertBatch": "insertBatch",
  "workspaceTransfer:recordFiles": "recordFiles",
  "workspaceTransfer:rewriteBatch": "rewriteBatch",
  "workspaceTransfer:completeApply": "completeApply",
};

function importFunction(name: string) {
  const short = ENGINE_FUNCTIONS[name];
  if (!short) throw new Error(`The backup import can't call ${name}.`);
  return api.workspaceImport[short];
}

/** The engine's destination, through the caller's own authorized import functions. */
function importDestination(convex: ImportClient): TransferDestination {
  return {
    query: (name, args) => convex.query(importFunction(name), args),
    mutation: (name, args) => convex.mutation(importFunction(name), args),
    async uploadFiles(runId, files) {
      const urls: unknown = await convex.mutation(api.workspaceImport.generateUploadUrls, { runId, count: files.length });
      if (!Array.isArray(urls) || !urls.every((url) => typeof url === "string")) throw new Error("The server returned no upload address.");
      return postUploads(urls, files);
    },
  };
}

type ImportOptions = { workspaceName?: string; onProgress?: (progress: BackupImportProgress) => void };

/** Creates the new workspace (quarantined) and its run, or finds the run this backup already started. */
async function startImport(convex: ImportClient, preview: BackupImportPreview, options: ImportOptions): Promise<string> {
  const report = preview.plan.report;
  if (!report.ok) throw new Error("This backup can't be imported; see the problems listed.");
  const plan = preview.plan;
  const society = plan.rows.get(plan.sourceSocietyId);
  if (!society) throw new Error("The backup has no organization record.");
  const started = await convex.mutation(api.workspaceImport.start, {
    sourceSocietyId: plan.sourceSocietyId,
    ...(plan.exportId ? { sourceExportId: plan.exportId } : {}),
    sourceName: report.sourceSocietyName || "Workspace",
    ...(options.workspaceName?.trim() ? { workspaceName: options.workspaceName.trim() } : {}),
    planDigest: report.planDigest, exportDigest: report.exportDigest, schemaDigest: report.schemaDigest,
    plannedRows: plan.rows.size, plannedFiles: plan.files.size, plannedFileBytes: report.files.bytes,
    sealedSecrets: preview.sealed?.count ?? 0,
    society: pass1Doc({ ...plan, readFile: () => Promise.reject(new Error("unused")) }, society, new Map()),
  }) as { runId: string };
  return started.runId;
}

async function finalizeImport(convex: ImportClient, runId: string): Promise<BackupImportResult> {
  const finalized = await convex.mutation(api.workspaceImport.finalize, { runId }) as { societyId: string; ownerMembership: "imported" | "new"; publicSlugDropped?: string };
  return { runId, societyId: finalized.societyId, ownerMembership: finalized.ownerMembership, ...(finalized.publicSlugDropped ? { publicSlugDropped: finalized.publicSlugDropped } : {}) };
}

/** Opens a workspace the server finished copying (no file needed). */
export function openCopiedImport(convex: ImportClient, runId: string): Promise<BackupImportResult> {
  return finalizeImport(convex, runId);
}

/** Bytes the server parses for this backup: everything but the saved files. */
function recordBytes(preview: BackupImportPreview): number {
  let total = 0;
  for (const name of preview.reader.names()) if (!name.startsWith("files/")) total += preview.reader.size(name) ?? 0;
  return total;
}

/** Whether the server can copy this backup in its steps (its records fit one server action's memory). */
export function serverCopyFits(preview: BackupImportPreview): boolean {
  return recordBytes(preview) <= BACKUP_IMPORT_LIMITS.serverRecordBytes;
}

/**
 * Uploads the ZIP in fixed-size pieces, a few at a time, skipping pieces the
 * server already holds with the same checksum (after a reload or a dropped
 * connection only the rest goes up).
 */
export async function uploadBackupPieces(convex: ImportClient, runId: string, file: Blob, onProgress?: (done: number, total: number) => void): Promise<void> {
  const chunkBytes = BACKUP_IMPORT_LIMITS.chunkBytes;
  const count = Math.ceil(file.size / chunkBytes);
  const have = new Map((await convex.query(api.workspaceImport.chunks, { runId }) as Array<{ index: number; size: number; sha256: string }>).map((piece) => [piece.index, piece]));
  let done = 0;
  onProgress?.(0, file.size);
  await inPool(Array.from({ length: count }, (_, index) => index), 4, async (index) => {
    const bytes = new Uint8Array(await file.slice(index * chunkBytes, Math.min(file.size, (index + 1) * chunkBytes)).arrayBuffer());
    const sha256 = await sha256Hex(bytes);
    const held = have.get(index);
    if (!held || held.sha256 !== sha256 || held.size !== bytes.length) {
      const urls: unknown = await convex.mutation(api.workspaceImport.uploadChunkUrls, { runId, count: 1 });
      if (!Array.isArray(urls) || typeof urls[0] !== "string") throw new Error("The server returned no upload address.");
      const [storageId] = await postUploads([urls[0]], [{ bytes, contentType: "application/octet-stream" }]);
      const result = await convex.mutation(api.workspaceImport.registerChunks, { runId, chunks: [{ index, storageId, sha256 }] }) as { refused: Array<{ reason: string }> };
      if (result.refused.length) throw new Error(result.refused[0].reason);
    }
    done += bytes.length;
    onProgress?.(done, file.size);
  });
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The server copy's progress in the page's terms (counts come from the run). */
export function serverProgress(run: BackupImportRun): BackupImportProgress {
  const job = run.job;
  const total = run.plannedRows;
  switch (job?.phase) {
    case "files": return { phase: "files", done: run.uploadedFiles, total: run.plannedFiles };
    case "insert": return { phase: "insert", done: run.insertedRows, total };
    case "rewrite": return { phase: "rewrite", done: run.rewrittenRows, total };
    case "verify": return { phase: "verify", done: job.done, total: job.total || total + run.plannedFiles };
    case "ready": return { phase: "verify", done: total + run.plannedFiles, total: total + run.plannedFiles };
    case "read": return { phase: "read", done: 0, total: 1 };
    default: return { phase: "queued", done: 0, total: 1 };
  }
}

/** Follows the server copy until it is ready (or stops); `signal` stops following, not the copy. */
export async function waitForServerCopy(convex: ImportClient, runId: string, onProgress?: (progress: BackupImportProgress) => void, signal?: AbortSignal): Promise<void> {
  for (;;) {
    if (signal?.aborted) throw new Error("Stopped following the copy; it continues on the server.");
    const run = await convex.query(api.workspaceImport.status, { runId }) as BackupImportRun;
    const job = run.job;
    if (run.status === "finalized" || job?.state === "ready") return;
    if (!job || job.state === "cancelled") throw new Error("The copy isn't running. Choose the backup file again to continue.");
    if (job.state === "failed") throw new Error(job.error || "The copy stopped.");
    onProgress?.(serverProgress(run));
    await pause(1000);
  }
}

/**
 * Creates the new workspace and has the server copy the backup into it: the ZIP
 * is uploaded (only the missing pieces when resuming), the server-side copy
 * starts, and this follows it to the end and opens the workspace. Closing the
 * page after the upload doesn't stop the copy; choosing the same file again (or
 * "Open the workspace" once it's copied) picks it up. A backup too large for
 * the server's steps is copied from the browser instead.
 */
export async function runServerBackupImport(
  convex: ImportClient, preview: BackupImportPreview, options: ImportOptions & { file: Blob; signal?: AbortSignal },
): Promise<BackupImportResult> {
  if (!serverCopyFits(preview)) return runBackupImport(convex, preview, options);
  const progress = options.onProgress ?? (() => undefined);
  progress({ phase: "start", done: 0, total: 1 });
  const runId = await startImport(convex, preview, options);
  const run = await convex.query(api.workspaceImport.status, { runId }) as BackupImportRun;
  const job = run.job;
  if (run.status !== "finalized" && job?.state !== "ready" && job?.state !== "queued" && job?.state !== "running") {
    await uploadBackupPieces(convex, runId, options.file, (done, total) => progress({ phase: "upload", done, total }));
    await convex.mutation(api.workspaceImport.startJob, { runId, zipBytes: options.file.size });
  }
  await waitForServerCopy(convex, runId, progress, options.signal);
  progress({ phase: "finalize", done: 0, total: 1 });
  return finalizeImport(convex, runId);
}

/**
 * Creates the new workspace and copies the backup into it from this browser.
 * Resumable: starting again with the same backup continues the same run where
 * it stopped.
 */
export async function runBackupImport(convex: ImportClient, preview: BackupImportPreview, options: ImportOptions): Promise<BackupImportResult> {
  const report = preview.plan.report;
  if (!report.ok) throw new Error("This backup can't be imported; see the problems listed.");
  const plan: TransferPlan<AppBackupFile> = { ...preview.plan, readFile: (file) => preview.reader.read(file.archivePath) };
  const progress = options.onProgress ?? (() => undefined);
  const dest = importDestination(convex);
  progress({ phase: "start", done: 0, total: 1 });
  const { runId } = await applyPlan(plan, dest, { onProgress: progress, begin: () => startImport(convex, preview, options) });
  for (let restart = true, checked = 0; ; restart = false) {
    progress({ phase: "verify", done: checked, total: plan.rows.size + plan.files.size });
    const page = await convex.mutation(api.workspaceImport.verifyPage, { runId, restart }) as { checked: number; issues: string[]; isDone: boolean; totalIssues: number };
    checked += page.checked;
    if (page.issues.length) throw new Error(`The imported records didn't pass their check: ${page.issues.slice(0, 3).join("; ")}`);
    if (page.isDone) {
      if (page.totalIssues) throw new Error("The imported records didn't pass their check. Cancel this import and try again.");
      break;
    }
  }
  progress({ phase: "finalize", done: 0, total: 1 });
  return finalizeImport(convex, runId);
}

/** Removes everything an unfinished import wrote, the workspace last. */
export async function abortBackupImport(convex: ImportClient, runId: string, onProgress?: (deleted: number) => void): Promise<void> {
  let deleted = 0;
  for (;;) {
    const page = await convex.mutation(api.workspaceImport.abort, { runId }) as { deleted: number; done: boolean };
    deleted += page.deleted;
    onProgress?.(deleted);
    if (page.done) return;
  }
}

export type RestoreSecretsOutcome =
  | { status: "restored"; sealed: number; restored: number; kept: number; unmapped: number; settingsRestored: number; connectionsReady: number }
  | { status: "vault-unavailable"; sealed: number };

/** Sends the sealed file and the (already checked) password to the server once; no value comes back. */
export async function restoreBackupSecrets(convex: ImportClient, runId: string, sealed: SealedSecretsFile, password: string): Promise<RestoreSecretsOutcome> {
  return await convex.action(api.workspaceImportActions.restoreSecrets, { runId, sealed, password }) as RestoreSecretsOutcome;
}

/** Reconnect checklist from connections.json: each connection and whether it still needs a credential. */
export function connectionChecklist(raw: unknown, secretsRestored: boolean) {
  const entries: Array<{ label: string; reconnect: string; needsCredential: boolean; optional: boolean }> = [];
  const unsealed = new Set<string>();
  if (!raw || typeof raw !== "object" || (raw as { kind?: unknown }).kind !== "societyer.connectionsManifest") return { entries, credentials: [] as string[] };
  const workspaces = (raw as { workspaces?: unknown }).workspaces;
  for (const workspace of Array.isArray(workspaces) ? workspaces : []) {
    if (!workspace || typeof workspace !== "object") continue;
    const record = workspace as { connections?: unknown; unsealedVaultItems?: unknown; sealedVaultItems?: unknown };
    for (const connection of Array.isArray(record.connections) ? record.connections : []) {
      if (!connection || typeof connection !== "object") continue;
      const row = connection as { label?: unknown; provider?: unknown; reconnect?: unknown; needsReentry?: unknown; credential?: { kind?: unknown } };
      const sealedVault = row.credential?.kind === "vault" && row.needsReentry === false;
      const needsCredential = row.needsReentry !== false || (sealedVault && !secretsRestored);
      const label = String(row.label ?? row.provider ?? "Connection");
      // Plain wording for the person who just imported, instead of the manifest's operator notes.
      const reconnect = row.provider === "plugin"
        ? "Optional add-on: install it again from Integrations if you use it."
        : !needsCredential && sealedVault
          ? "Ready: its token came across in the backup."
          : row.credential?.kind === "browser-session"
            ? "Sign in again when you want new data from it; everything it already brought in is here."
            : String(row.reconnect ?? "");
      entries.push({ label: label.charAt(0).toUpperCase() + label.slice(1), reconnect, needsCredential, optional: row.provider === "plugin" });
    }
    const names = (list: unknown) => (Array.isArray(list) ? list : []).flatMap((item) => item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string" ? [(item as { name: string }).name] : []);
    for (const name of names(record.unsealedVaultItems)) unsealed.add(name);
    if (!secretsRestored) for (const name of names(record.sealedVaultItems)) unsealed.add(name);
  }
  return { entries, credentials: [...unsealed].sort((a, b) => a.localeCompare(b)) };
}
