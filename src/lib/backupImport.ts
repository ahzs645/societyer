/**
 * "Start from a backup" in the hosted app: reads an in-app backup ZIP with the
 * shared reader (shared/workspaceTransfer/appBackup.ts) and drives the shared
 * transfer engine against the authorized `workspaceImport:*` functions
 * (convex/workspaceImport.ts). Nothing here is trusted by the server; it only
 * does the work the operator CLI would otherwise do.
 */
import type { FunctionReference } from "convex/server";
import { api } from "./convexApi";
import { openZip, readZipEntryBytes, type ZipReaderEntry } from "./zipStream";
import {
  BACKUP_IMPORT_LIMITS, isAppBackupLayout, planAppBackup, readAppBackup,
  type AppBackup, type AppBackupFile, type AppBackupPlan, type BackupEntryReader,
} from "../../shared/workspaceTransfer/appBackup";
import { applyPlan, pass1Doc, type ApplyProgress, type TransferDestination, type TransferPlan } from "../../shared/workspaceTransfer/engine";
import { tableValidators, type TableValidators } from "../../shared/workspaceTransfer/validators";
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
};

export type BackupImportProgress = ApplyProgress | { phase: "start" | "verify" | "finalize"; done: number; total: number };

export type BackupImportResult = { runId: string; societyId: string; ownerMembership: "imported" | "new"; publicSlugDropped?: string };

const ENGINE_FUNCTIONS: Record<string, string> = {
  "workspaceTransfer:idMapPage": "idMapPage",
  "workspaceTransfer:insertBatch": "insertBatch",
  "workspaceTransfer:recordFile": "recordFile",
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
    async uploadFile(runId, bytes, contentType) {
      const uploadUrl: unknown = await convex.mutation(api.workspaceImport.generateUploadUrl, { runId });
      if (typeof uploadUrl !== "string") throw new Error("The server returned no upload address.");
      const response = await fetch(uploadUrl, { method: "POST", headers: { "Content-Type": contentType || "application/octet-stream" }, body: bytes as BlobPart });
      const body: unknown = await response.json().catch(() => null);
      const storageId = body && typeof body === "object" ? (body as { storageId?: unknown }).storageId : undefined;
      if (!response.ok || typeof storageId !== "string") throw new Error(`A file upload failed (HTTP ${response.status}). Try again to continue where it stopped.`);
      return storageId;
    },
  };
}

/**
 * Creates the new workspace and copies the backup into it. Resumable: starting
 * again with the same backup continues the same run where it stopped.
 */
export async function runBackupImport(
  convex: ImportClient, preview: BackupImportPreview,
  options: { workspaceName?: string; onProgress?: (progress: BackupImportProgress) => void },
): Promise<BackupImportResult> {
  const report = preview.plan.report;
  if (!report.ok) throw new Error("This backup can't be imported; see the problems listed.");
  const plan: TransferPlan<AppBackupFile> = { ...preview.plan, readFile: (file) => preview.reader.read(file.archivePath) };
  const progress = options.onProgress ?? (() => undefined);
  const dest = importDestination(convex);
  const society = plan.rows.get(plan.sourceSocietyId);
  if (!society) throw new Error("The backup has no organization record.");
  progress({ phase: "start", done: 0, total: 1 });
  const { runId } = await applyPlan(plan, dest, {
    onProgress: progress,
    begin: async () => {
      const started = await convex.mutation(api.workspaceImport.start, {
        sourceSocietyId: plan.sourceSocietyId,
        ...(preview.plan.exportId ? { sourceExportId: preview.plan.exportId } : {}),
        sourceName: report.sourceSocietyName || "Workspace",
        ...(options.workspaceName?.trim() ? { workspaceName: options.workspaceName.trim() } : {}),
        planDigest: report.planDigest, exportDigest: report.exportDigest, schemaDigest: report.schemaDigest,
        plannedRows: plan.rows.size, plannedFiles: plan.files.size, plannedFileBytes: report.files.bytes,
        sealedSecrets: preview.sealed?.count ?? 0,
        society: pass1Doc(plan, society, new Map()),
      }) as { runId: string };
      return started.runId;
    },
  });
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
  const finalized = await convex.mutation(api.workspaceImport.finalize, { runId }) as { societyId: string; ownerMembership: "imported" | "new"; publicSlugDropped?: string };
  return { runId, societyId: finalized.societyId, ownerMembership: finalized.ownerMembership, ...(finalized.publicSlugDropped ? { publicSlugDropped: finalized.publicSlugDropped } : {}) };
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
