import { localDataClient } from "./localDataClient";
import { archiveDatabaseSnapshot, buildWorkspaceArchive, readWorkspaceArchiveFile, type ArchiveManifest } from "./workspaceArchive";
import { archiveFileRows, collectWorkspaceFiles, type AttachmentDownload } from "./workspaceArchiveFiles";
import { triggerBlobDownload } from "./zip";
import { isLocalDataRuntime } from "./staticRuntime";
import { preferredRestoredSocietyId } from "./restoredSociety";
import {
  CONNECTIONS_MANIFEST_FILE, CONNECTIONS_NOTES, EXTERNAL_FILES_MANIFEST_FILE, createExternalFilesCollector, deploymentCredentialStatus,
  type ConnectionsManifest, type WorkspaceConnections,
} from "../../shared/exportManifests";

type LocalExportCapableClient = {
  exportLocalWorkspaceSnapshotAsync?: () => Promise<unknown>;
  importLocalWorkspaceSnapshot?: (snapshot: any, files?: ReturnType<typeof archiveFileRows>) => Promise<unknown> | unknown;
};

export type WorkspaceBackupSummary = {
  exportedAtISO: string | null;
  tableCount: number;
  rowCount: number;
  attachmentCount: number;
  includedFiles: number;
  unavailableFiles: number;
  externalFiles: number;
  societies: Array<{ _id: string; name: string }>;
  /**
   * Organization to open after the restore: the one that was active when the
   * backup was made, else the first organization that is not the bundled demo.
   */
  preferredSocietyId: string | null;
};

/** Selected-organization key written by `setStoredSocietyId` (hooks/useSociety). */
const SELECTED_SOCIETY_KEY = "societyer.currentSocietyId";

function readSelectedSocietyId(): string | null {
  try { return localStorage.getItem(SELECTED_SOCIETY_KEY); } catch { return null; }
}

export { preferredRestoredSocietyId };

/** Full snapshot of the local workspace, heavy fields included (read back from IndexedDB). */
export async function getLocalWorkspaceSnapshot(): Promise<any> {
  const client = localDataClient as unknown as LocalExportCapableClient;
  const snapshot: any = (await client.exportLocalWorkspaceSnapshotAsync?.()) ?? null;
  // Remember which organization was open so a restore reopens it.
  const activeSocietyId = readSelectedSocietyId();
  if (snapshot && activeSocietyId) snapshot.activeSocietyId = activeSocietyId;
  return snapshot;
}

export function localWorkspaceBackupSupported() {
  const client = localDataClient as unknown as LocalExportCapableClient;
  return isLocalDataRuntime() && typeof client.exportLocalWorkspaceSnapshotAsync === "function";
}

export function localWorkspaceRestoreSupported() {
  const client = localDataClient as unknown as LocalExportCapableClient;
  return isLocalDataRuntime() && typeof client.importLocalWorkspaceSnapshot === "function";
}

export async function downloadLocalWorkspaceSnapshot(filename = defaultBackupFilename()) {
  const snapshot = await getLocalWorkspaceSnapshot();
  if (!snapshot) throw new Error("Local workspace export is unavailable in this runtime.");
  const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  // Safari needs the object URL to survive the click before it is torn down.
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return filename;
}

export function defaultBackupFilename(now = new Date()) {
  const stamp = now.toISOString().slice(0, 19).replace(/[:T]/g, "-");
  return `societyer-backup-${stamp}.json`;
}

/**
 * The rows `collectWorkspaceFiles` needs to find saved files (document and version ids, saved originals of
 * minutes, intake source files), kept while the records stream into the archive instead of the whole workspace.
 */
export function workspaceFileIndex() {
  const tables: Record<string, any[]> = { societies: [], documents: [], documentVersions: [], minutes: [], intakeFiles: [] };
  const observe = (table: string, rows: any[]) => {
    if (table === "societies") for (const row of rows) tables.societies.push({ _id: row._id, name: row.name });
    else if (table === "documents") for (const row of rows) tables.documents.push({ _id: row._id });
    else if (table === "documentVersions") for (const row of rows) tables.documentVersions.push({ _id: row._id });
    else if (table === "minutes") {
      for (const row of rows) {
        const documents = (row.sourceMeetingRecord?.documents ?? []).filter((source: any) => source?.originalDownload?.sha256).map((source: any) => ({ documentId: source.documentId, originalDownload: source.originalDownload }));
        if (documents.length) tables.minutes.push({ _id: row._id, sourceMeetingRecord: { documents } });
      }
    } else if (table === "intakeFiles") {
      for (const row of rows) if (row?.sha256) tables.intakeFiles.push({ _id: row._id, sha256: row.sha256, name: row.name, mimeType: row.mimeType, documentId: row.documentId, sizeBytes: row.sizeBytes, disposition: row.disposition });
    }
  };
  return { tables, observe };
}

type StreamingExportClient = { exportLocalWorkspaceSnapshotSource?: (batchSize?: number) => Promise<{ meta: Record<string, unknown>; tables: Array<{ name: string; rows: () => AsyncIterable<any[]> }> }> };

export async function downloadLocalWorkspaceZip(onProgress?: (message: string) => void) {
  await localDataClient.whenLocalWorkspaceReady?.();
  const streaming = (localDataClient as unknown as StreamingExportClient).exportLocalWorkspaceSnapshotSource;
  // Records stream into the archive a batch at a time; only the rows that locate saved files are kept.
  const source = streaming ? await streaming.call(localDataClient) : null;
  const snapshot: any = source ? null : await getLocalWorkspaceSnapshot();
  if (!source && !snapshot) throw new Error("Local workspace export is unavailable in this runtime.");
  if (source) {
    const activeSocietyId = readSelectedSocietyId();
    if (activeSocietyId) source.meta.activeSocietyId = activeSocietyId;
  }
  const index = workspaceFileIndex();
  const externalFiles = createExternalFilesCollector();
  const meta: any = source ? source.meta : snapshot;
  const result = await buildWorkspaceArchive(source ?? snapshot, async (add) => {
    const tables = source ? index.tables : snapshot.tables;
    const attachments: AttachmentDownload[] = [];
    for (const society of tables.societies ?? []) {
      for (const kind of ["documentVersions", "documents"] as const) {
        let cursor: string | null = null;
        const seen = new Set<string>();
        do {
          const page: any = await localDataClient.query("exports:exportAttachmentPage", { societyId: society._id, source: kind, paginationOpts: { cursor, numItems: 100 } });
          attachments.push(...page.page);
          cursor = page.isDone ? null : page.continueCursor;
          if (cursor && seen.has(cursor)) throw new Error("The file listing did not advance.");
          if (cursor) seen.add(cursor);
        } while (cursor);
      }
    }
    // Physical local backups also retain detached attachment references.
    const keys = new Set(attachments.map(file => JSON.stringify([file.storageProvider, file.storageKey])));
    for (const ref of meta.attachments ?? []) if (!keys.has(JSON.stringify([ref.provider, ref.storageKey]))) attachments.push({ ...ref, storageProvider: ref.provider, id: ref.versionId });
    await collectWorkspaceFiles(tables, attachments, add, (done, total, name) => onProgress?.(`Files ${done} of ${total}: ${name}`));
  }, percent => onProgress?.(`Creating ZIP: ${Math.round(percent)}%`), {
    onRows: (table, rows) => {
      if (source) index.observe(table, rows);
      externalFiles.observe(table, rows);
    },
    onStatus: onProgress,
    // What to reconnect and which files live elsewhere, per organization. Passwords and
    // tokens are never sealed here: a device workspace has no server vault to read them from.
    sidecars: async (files) => {
      const tables = source ? index.tables : snapshot.tables;
      const workspaces: WorkspaceConnections[] = [];
      for (const society of tables.societies ?? []) {
        try {
          const manifest = await localDataClient.query("exports:connectionsManifest", { societyId: society._id }) as ConnectionsManifest;
          workspaces.push(...manifest.workspaces);
        } catch { /* An organization this device's person can't read stays out of the manifest. */ }
      }
      const connections: ConnectionsManifest = {
        kind: "societyer.connectionsManifest", version: 1, generatedAtISO: new Date().toISOString(), sealedSecretsIncluded: false,
        workspaces, deploymentCredentials: deploymentCredentialStatus(null), notes: CONNECTIONS_NOTES,
      };
      return [
        { path: CONNECTIONS_MANIFEST_FILE, kind: connections.kind, value: connections },
        { path: EXTERNAL_FILES_MANIFEST_FILE, kind: "societyer.externalFilesManifest", value: externalFiles.build(files) },
      ];
    },
  });
  const filename = defaultBackupFilename().replace(/\.json$/, result.manifest.completeStoredFiles ? ".zip" : "-incomplete.zip");
  triggerBlobDownload(result.blob, filename);
  return { filename, manifest: result.manifest };
}

/** Parse and validate a backup file without writing anything. */
export async function readWorkspaceBackupFile(file: File) {
  const archive = await readWorkspaceArchiveFile(file);
  const snapshot = restorableSnapshot(archive);
  backupManifests.set(snapshot, archive.manifest);
  return snapshot;
}
function restorableSnapshot(archive: Awaited<ReturnType<typeof readWorkspaceArchiveFile>>) {
  const snapshot = archiveDatabaseSnapshot(archive.database);
  // Organization exports redact legacy storage IDs. Keep their bundled file
  // references separately so the next full device backup still includes them.
  const references = new Set((snapshot.attachments ?? []).map((ref: any) => JSON.stringify([ref.provider, ref.storageKey])));
  for (const saved of archive.manifest?.files ?? []) {
    if (saved.status !== "included" || !saved.provider || !saved.storageKey) continue;
    const key = JSON.stringify([saved.provider, saved.storageKey]);
    if (references.has(key)) continue;
    references.add(key);
    const stamp = archive.manifest!.generatedAtISO;
    (snapshot.attachments ??= []).push({ key: `backup-file:${key}`, provider: saved.provider, storageKey: saved.storageKey, documentId: saved.documentId, versionId: saved.versionId, fileName: saved.fileName, mimeType: saved.mimeType, sha256: saved.sha256, fileSizeBytes: saved.bytes, createdAtISO: stamp, updatedAtISO: stamp });
  }
  return snapshot;
}
const backupManifests = new WeakMap<object, ArchiveManifest | undefined>();

export function summarizeWorkspaceBackup(snapshot: any): WorkspaceBackupSummary {
  const tables = (snapshot?.tables ?? {}) as Record<string, unknown[]>;
  const entries = Object.entries(tables).filter(([, rows]) => Array.isArray(rows));
  const societies = (Array.isArray(tables.societies) ? tables.societies : []) as Array<Record<string, any>>;
  return {
    exportedAtISO: typeof snapshot?.exportedAtISO === "string" ? snapshot.exportedAtISO : null,
    tableCount: entries.filter(([, rows]) => (rows as unknown[]).length > 0).length,
    rowCount: entries.reduce((total, [, rows]) => total + (rows as unknown[]).length, 0),
    attachmentCount: Array.isArray(snapshot?.attachments) ? snapshot.attachments.length : 0,
    includedFiles: backupManifests.get(snapshot)?.includedFiles ?? 0,
    unavailableFiles: backupManifests.get(snapshot)?.unavailableFiles ?? 0,
    externalFiles: backupManifests.get(snapshot)?.externalFiles ?? 0,
    societies: societies
      .filter((row) => typeof row?._id === "string")
      .map((row) => ({ _id: String(row._id), name: String(row.name ?? "Untitled organization") })),
    preferredSocietyId: preferredRestoredSocietyId(snapshot),
  };
}

export async function importLocalWorkspaceSnapshotFile(file: File) {
  const archive = await readWorkspaceArchiveFile(file);
  const snapshot = restorableSnapshot(archive);
  const client = localDataClient as unknown as LocalExportCapableClient;
  if (!client.importLocalWorkspaceSnapshot) {
    throw new Error("Local workspace import is unavailable in this runtime.");
  }
  await client.importLocalWorkspaceSnapshot(snapshot, archiveFileRows(archive.manifest, archive.files));
  backupManifests.set(snapshot, archive.manifest);
  return snapshot;
}

/**
 * Restore a backup over the current local workspace and report what landed, so
 * the caller can select the restored organization instead of stranding the user
 * on an empty dashboard.
 */
export async function restoreLocalWorkspaceBackup(file: File) {
  const snapshot = await importLocalWorkspaceSnapshotFile(file);
  return summarizeWorkspaceBackup(snapshot);
}
