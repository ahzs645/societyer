/**
 * Reader for the in-app backup ZIP (Data export → "Export ZIP",
 * src/lib/workspaceArchive.ts), shared by the browser's "Start from a backup"
 * and the operator CLI (scripts/workspace-transfer.ts). It turns the backup
 * into the transfer engine's input (shared/workspaceTransfer/engine.ts): source
 * rows of one workspace, and the files they reference.
 *
 * The backup is untrusted. Every checksum in `manifest.json` is checked, table
 * and row counts are capped, only tables the in-app export writes AND the
 * transfer policy copies are read (the rest are reported and dropped), and rows
 * of any other workspace are ignored. Then the in-app export's differences from
 * a Convex export are bridged:
 *
 * - Layout: `workspace.json` (v1) or `database/` chunks (v2) instead of
 *   `<table>/documents.jsonl`; files under `files/<sha256>/` instead of `_storage/<id>`.
 * - Fields the export redacted (`"[redacted]"`) are removed. A document's
 *   `storageId` and a version's `storageKey` point at the file the manifest's
 *   inventory lists for that document or version (by document/version id, and
 *   the original storage id when the inventory kept it); a version whose bytes
 *   are not in the backup is kept as "unavailable" instead of pointing at a
 *   store this deployment would sign for anyone.
 * - Rows were filtered to what the exporting person could read, so a row whose
 *   required reference is missing is dropped (with a warning) instead of
 *   blocking, as are rows that don't match this release's schema and runs that
 *   were still in progress at export.
 *
 * Browser-safe: WebCrypto only, no Node modules.
 */
import { EXPORTABLE_TABLES } from "../functions/exports";
import { applyPolicy, isCopied, QUARANTINE_FIELD, transferPolicy, type TransferRow } from "./policy";
import { idTokens, isPlainObject, schemaDigest, sha256Hex, societyField, transformValue, validateDocument, visitIds, visitStrings, type TableValidators } from "./validators";
import { computeTotals, Findings, selectionDigest, type PlanFile, type SourceRow, type TransferPlanReport } from "./engine";
import { BACKUP_IMPORT_LIMITS, type BackupImportLimits } from "./importLimits";
import { DELETION_FIELDS } from "../workspaceDeletionLock";

export { BACKUP_IMPORT_LIMITS, type BackupImportLimits } from "./importLimits";


const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
const MAX_V1_RECORD_BYTES = 256 * 1024 * 1024;
const MAX_V2_RECORD_BYTES = 1024 ** 3;
const MAX_INVENTORY = 50_000;
const MAX_SIDECAR_BYTES = 32 * 1024 * 1024;
const SIDECARS = ["connections.json", "external-files.json", "secrets.sealed.json"] as const;
const REDACTED = "[redacted]";

/** Tables an in-app backup may bring into a new workspace. */
const NOT_IMPORTED: Readonly<Record<string, string>> = {
  externalDocumentReferences: "SharePoint links use this deployment's SharePoint access; link the files again after connecting SharePoint.",
  documentSources: "SharePoint sources use this deployment's SharePoint access; connect them again in the new workspace.",
};
export const BACKUP_IMPORT_TABLES: ReadonlySet<string> = new Set(
  (EXPORTABLE_TABLES as readonly string[]).filter((table) => isCopied(table) && !(table in NOT_IMPORTED)),
);

/** Why a table in a backup is not brought into the new workspace. */
export function backupImportExclusion(table: string): string | null {
  if (BACKUP_IMPORT_TABLES.has(table)) return null;
  if (NOT_IMPORTED[table]) return NOT_IMPORTED[table];
  const policy = transferPolicy(table);
  if (policy?.mode === "skip") return policy.reason;
  return "Not part of a backup import.";
}

/** Entries of a ZIP: the browser wraps a File (src/lib/zipStream.ts), the CLI a ZIP on disk. */
export type BackupEntryReader = {
  names(): Iterable<string>;
  size(name: string): number | undefined;
  read(name: string): Promise<Uint8Array>;
};

/** True for the in-app backup layout (a `manifest.json`, no Convex `documents.jsonl`). */
export function isAppBackupLayout(names: Iterable<string>): boolean {
  let manifest = false;
  for (const name of names) {
    if (name === "manifest.json") manifest = true;
    else if (/(^|\/)documents\.jsonl$/.test(name)) return false;
  }
  return manifest;
}

export type BackupInventoryFile = {
  status: "included" | "external" | "unavailable";
  fileName: string;
  archivePath?: string;
  sha256?: string;
  bytes?: number;
  mimeType?: string;
  provider?: string;
  storageKey?: string;
  documentId?: string;
  versionId?: string;
  reason?: string;
};

export type AppBackup = {
  version: 1 | 2;
  /** SHA-256 of `manifest.json`, which checksums everything else: the backup's identity. */
  digest: string;
  /** Everything beside `tables` in the records file (kind, manifest, society, …). */
  meta: Record<string, unknown>;
  tables: Map<string, TransferRow[]>;
  rowCount: number;
  inventory: BackupInventoryFile[];
  sidecars: { connections?: unknown; externalFiles?: unknown; sealed?: unknown };
};

export class BackupFormatError extends Error {}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);
const decoder = () => new TextDecoder("utf-8", { fatal: true });

function parseJson(bytes: Uint8Array, what: string): unknown {
  try {
    return JSON.parse(decoder().decode(bytes));
  } catch {
    throw new BackupFormatError(`The backup's ${what} is not readable JSON.`);
  }
}

async function readChecked(reader: BackupEntryReader, name: string, expected: { bytes?: unknown; sha256?: unknown }, max: number, what: string): Promise<Uint8Array> {
  const size = reader.size(name);
  if (size === undefined) throw new BackupFormatError(`The backup's ${what} is missing.`);
  if (size > max) throw new BackupFormatError(`The backup's ${what} is too large.`);
  if (expected.bytes !== undefined && size !== expected.bytes) throw new BackupFormatError(`The backup's ${what} is damaged (size mismatch).`);
  const bytes = await reader.read(name);
  if (bytes.length !== size) throw new BackupFormatError(`The backup's ${what} is damaged (size mismatch).`);
  if (typeof expected.sha256 !== "string" || await sha256Hex(bytes) !== expected.sha256.toLowerCase()) throw new BackupFormatError(`The backup's ${what} failed its checksum check.`);
  return bytes;
}

function checkRows(table: string, rows: unknown, seen: { count: number }, limits: BackupImportLimits): TransferRow[] {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) throw new BackupFormatError("The backup contains an invalid table name.");
  if (!Array.isArray(rows)) throw new BackupFormatError(`The backup's ${table} records are not a list.`);
  const out: TransferRow[] = [];
  for (const row of rows) {
    if (!isPlainObject(row) || typeof row._id !== "string" || !row._id) throw new BackupFormatError(`A ${table} record in the backup has no id.`);
    out.push(row);
    if (++seen.count > limits.rows) throw new BackupFormatError(`The backup has more than ${limits.rows.toLocaleString("en-CA")} records, more than an import accepts.`);
  }
  return out;
}

/**
 * Reads and checks an in-app backup ZIP: manifest, records (v1 or v2), the file
 * inventory and the sidecars. File bytes are not read here; the engine hashes
 * each one again before it uploads it, and the server checks its own hash.
 */
export async function readAppBackup(reader: BackupEntryReader, limitOverrides: Partial<BackupImportLimits> = {}): Promise<AppBackup> {
  const limits: BackupImportLimits = { ...BACKUP_IMPORT_LIMITS, ...limitOverrides };
  let expanded = 0;
  let entries = 0;
  for (const name of reader.names()) {
    if (!name || name.startsWith("/") || name.includes("\\") || name.split("/").includes("..")) throw new BackupFormatError("The backup contains an invalid file path.");
    expanded += reader.size(name) ?? 0;
    if (++entries > MAX_INVENTORY * 2) throw new BackupFormatError("The backup contains too many files.");
  }
  if (expanded > limits.expandedBytes) throw new BackupFormatError("The backup expands beyond what an import accepts.");
  const manifestSize = reader.size("manifest.json");
  if (manifestSize === undefined) throw new BackupFormatError("This ZIP has no Societyer manifest.json.");
  if (manifestSize > MAX_MANIFEST_BYTES) throw new BackupFormatError("The backup's manifest is too large.");
  const manifestBytes = await reader.read("manifest.json");
  const digest = await sha256Hex(manifestBytes);
  const manifest = parseJson(manifestBytes, "manifest");
  if (!isPlainObject(manifest) || manifest.kind !== "societyer.workspaceArchive") throw new BackupFormatError("This is not a Societyer backup ZIP.");
  if (manifest.version !== 1 && manifest.version !== 2) throw new BackupFormatError("This backup was written by a newer version of Societyer.");
  const database = isPlainObject(manifest.database) ? manifest.database : null;
  if (!database) throw new BackupFormatError("The backup's manifest has no records entry.");

  const tables = new Map<string, TransferRow[]>();
  const seen = { count: 0 };
  let meta: Record<string, unknown>;
  if (manifest.version === 1) {
    if (database.path !== "workspace.json") throw new BackupFormatError("The backup's manifest has no records entry.");
    const bytes = await readChecked(reader, "workspace.json", database, MAX_V1_RECORD_BYTES, "records file");
    const value = parseJson(bytes, "records file");
    if (!isPlainObject(value)) throw new BackupFormatError("The backup's records file is not an object.");
    const { tables: rawTables, ...rest } = value;
    meta = rest;
    if (!isPlainObject(rawTables)) throw new BackupFormatError("The backup's records file has no tables.");
    for (const [table, rows] of Object.entries(rawTables)) tables.set(table, checkRows(table, rows, seen, limits));
  } else {
    const metaSpec = isPlainObject(database.meta) ? database.meta : null;
    const chunks = Array.isArray(database.chunks) ? database.chunks : null;
    if (database.format !== "chunked" || !metaSpec || typeof metaSpec.path !== "string" || !chunks) throw new BackupFormatError("The backup's manifest has no records entry.");
    if (chunks.length > 20_000) throw new BackupFormatError("The backup has too many record chunks.");
    const total = chunks.reduce((sum: number, chunk: unknown) => sum + (isPlainObject(chunk) && typeof chunk.bytes === "number" ? chunk.bytes : 0), 0);
    if (total > MAX_V2_RECORD_BYTES) throw new BackupFormatError("The backup's records exceed 1 GB.");
    const metaValue = parseJson(await readChecked(reader, metaSpec.path, metaSpec, 64 * 1024 * 1024, "records index"), "records index");
    if (!isPlainObject(metaValue) || !Array.isArray(metaValue.tableNames)) throw new BackupFormatError("The backup's records index is invalid.");
    const { tableNames, ...rest } = metaValue;
    meta = rest;
    for (const name of tableNames) {
      if (typeof name !== "string") throw new BackupFormatError("The backup contains an invalid table name.");
      tables.set(name, checkRows(name, [], seen, limits));
    }
    for (const chunk of chunks) {
      if (!isPlainObject(chunk) || typeof chunk.path !== "string" || !chunk.path.startsWith("database/") || typeof chunk.table !== "string" || !tables.has(chunk.table)) {
        throw new BackupFormatError("The backup's records index is invalid.");
      }
      const rows = parseJson(await readChecked(reader, chunk.path, chunk, 64 * 1024 * 1024, "records chunk"), "records chunk");
      if (!Array.isArray(rows) || rows.length !== chunk.rows) throw new BackupFormatError("The backup's records failed their checksum check.");
      tables.get(chunk.table)!.push(...checkRows(chunk.table, rows, seen, limits));
    }
  }
  if (meta.kind !== "societyer.workspaceExport" && meta.kind !== "societyer.localWorkspaceSnapshot") throw new BackupFormatError("The backup's records are not a Societyer workspace.");

  const rawFiles = Array.isArray(manifest.files) ? manifest.files : null;
  if (!rawFiles || rawFiles.length > MAX_INVENTORY) throw new BackupFormatError("The backup's file inventory is invalid.");
  const inventory: BackupInventoryFile[] = [];
  for (const raw of rawFiles) {
    if (!isPlainObject(raw) || !["included", "external", "unavailable"].includes(String(raw.status)) || typeof raw.fileName !== "string") {
      throw new BackupFormatError("The backup's file inventory is invalid.");
    }
    const entry: BackupInventoryFile = {
      status: raw.status as BackupInventoryFile["status"], fileName: raw.fileName.slice(0, 300),
      ...(text(raw.mimeType) ? { mimeType: String(raw.mimeType).slice(0, 200) } : {}),
      ...(text(raw.provider) ? { provider: String(raw.provider) } : {}),
      ...(text(raw.storageKey) ? { storageKey: String(raw.storageKey) } : {}),
      ...(text(raw.documentId) ? { documentId: String(raw.documentId) } : {}),
      ...(text(raw.versionId) ? { versionId: String(raw.versionId) } : {}),
      ...(text(raw.reason) ? { reason: String(raw.reason).slice(0, 500) } : {}),
    };
    if (entry.status === "included") {
      const sha = typeof raw.sha256 === "string" ? raw.sha256.toLowerCase() : "";
      const path = typeof raw.archivePath === "string" ? raw.archivePath : "";
      if (!path.startsWith("files/") || !/^[a-f0-9]{64}$/.test(sha) || typeof raw.bytes !== "number" || !Number.isSafeInteger(raw.bytes) || raw.bytes < 0) {
        throw new BackupFormatError("The backup's file inventory is invalid.");
      }
      if (reader.size(path) !== raw.bytes) throw new BackupFormatError(`The saved file "${entry.fileName}" is missing from the backup or damaged.`);
      Object.assign(entry, { archivePath: path, sha256: sha, bytes: raw.bytes });
    }
    inventory.push(entry);
  }

  const sidecars: AppBackup["sidecars"] = {};
  if (manifest.sidecars !== undefined) {
    if (!Array.isArray(manifest.sidecars) || manifest.sidecars.length > SIDECARS.length) throw new BackupFormatError("The backup's manifest is invalid.");
    const done = new Set<string>();
    for (const sidecar of manifest.sidecars) {
      const path = SIDECARS.find((allowed) => isPlainObject(sidecar) && allowed === sidecar.path);
      if (!path || done.has(path) || !isPlainObject(sidecar)) throw new BackupFormatError("The backup's manifest is invalid.");
      done.add(path);
      const value = parseJson(await readChecked(reader, path, sidecar, MAX_SIDECAR_BYTES, path), path);
      if (path === "connections.json") sidecars.connections = value;
      else if (path === "external-files.json") sidecars.externalFiles = value;
      else sidecars.sealed = value;
    }
  }
  return { version: manifest.version, digest, meta, tables, rowCount: seen.count, inventory, sidecars };
}

/** The workspaces a backup holds (a device backup can hold several). */
export function backupWorkspaces(backup: AppBackup): Array<{ id: string; name: string }> {
  const rows = backup.tables.get("societies") ?? [];
  const named = rows.map((row) => ({ id: String(row._id), name: typeof row.name === "string" && row.name.trim() ? row.name : "Unnamed workspace" }));
  const manifest = isPlainObject(backup.meta.manifest) ? backup.meta.manifest : null;
  const society = isPlainObject(backup.meta.society) ? backup.meta.society : null;
  const id = text(manifest?.societyId) ?? text(society?._id);
  if (id && !named.some((row) => row.id === id)) named.unshift({ id, name: text(manifest?.societyName) ?? text(society?.name) ?? "Unnamed workspace" });
  return named;
}

export class BackupWorkspaceChoiceError extends Error {
  constructor(readonly choices: Array<{ id: string; name: string }>) {
    super(`This backup holds ${choices.length} organizations; choose the one to start from.`);
  }
}

export type AppBackupFile = PlanFile & { sha256: string; archivePath: string; fileName: string };

export type AppBackupPlan = {
  report: TransferPlanReport;
  validators: TableValidators;
  rows: Map<string, SourceRow>;
  files: Map<string, AppBackupFile>;
  sourceSocietyId: string;
  /** The export id `secrets.sealed.json` is bound to (export manifest), when the backup records one. */
  exportId?: string;
  /** Files the backup lists but whose bytes are not inside it (external, unavailable, too large). */
  missingFiles: Array<{ fileName: string; reason: string }>;
  /** Imported memberships (no logins). */
  people: Array<{ sourceId: string; email: string; displayName: string; role: string; status: string }>;
};

const FILE_ID = /^(?!backupfile_)[A-Za-z0-9_]{16,64}$/;

function fileIdFor(entry: BackupInventoryFile): string {
  // The original Convex storage id is kept when the inventory has it, so string-held
  // references to it (documentVersions.storageKey, ids inside text) are rewritten too.
  return entry.provider === "convex" && entry.storageKey && FILE_ID.test(entry.storageKey) ? entry.storageKey : `backupfile_${entry.sha256}`;
}

export type PlanAppBackupOptions = {
  sourceSocietyId?: string;
  exportPath?: string;
  limits?: Partial<BackupImportLimits>;
};

/** Normalizes a backup into the engine's plan for one workspace. */
export async function planAppBackup(backup: AppBackup, validators: TableValidators, options: PlanAppBackupOptions = {}): Promise<AppBackupPlan> {
  const limits: BackupImportLimits = { ...BACKUP_IMPORT_LIMITS, ...options.limits };
  const findings = new Findings();
  const workspaces = backupWorkspaces(backup);
  const manifest = isPlainObject(backup.meta.manifest) ? backup.meta.manifest : null;
  let sourceSocietyId = options.sourceSocietyId ?? text(manifest?.societyId);
  if (!sourceSocietyId) {
    if (workspaces.length === 1) sourceSocietyId = workspaces[0].id;
    else if (workspaces.length > 1) throw new BackupWorkspaceChoiceError(workspaces);
    else throw new BackupFormatError("The backup holds no organization.");
  }
  if (!workspaces.some((workspace) => workspace.id === sourceSocietyId)) throw new BackupFormatError("The backup has no organization with that id.");
  const exportId = text(manifest?.exportId);

  // Files: one upload per source file id, found by document and version id.
  const files = new Map<string, AppBackupFile>();
  const byDocument = new Map<string, string>();
  const byVersion = new Map<string, string>();
  const missingFiles: AppBackupPlan["missingFiles"] = [];
  let totalFileBytes = 0;
  for (const entry of backup.inventory) {
    if (entry.status !== "included" || !entry.sha256 || !entry.archivePath || entry.bytes === undefined) {
      missingFiles.push({ fileName: entry.fileName, reason: entry.reason ?? (entry.status === "external" ? "Kept on an external service." : "Unavailable when the backup was made.") });
      continue;
    }
    if (entry.bytes > limits.fileBytes) {
      findings.add("warning", "FILE_TOO_LARGE", `A file is larger than the ${Math.round(limits.fileBytes / 1024 ** 2)} MB an import accepts; it is left out.`, { table: "_storage", sample: entry.fileName });
      missingFiles.push({ fileName: entry.fileName, reason: "Too large to import." });
      continue;
    }
    let id = fileIdFor(entry);
    const existing = files.get(id);
    if (existing && existing.sha256 !== entry.sha256) id = `backupfile_${entry.sha256}`;
    if (!files.has(id)) {
      files.set(id, { id, sha256: entry.sha256, size: entry.bytes, archivePath: entry.archivePath, fileName: entry.fileName, ...(entry.mimeType ? { contentType: entry.mimeType } : {}) });
      totalFileBytes += entry.bytes;
    }
    if (entry.versionId && entry.versionId !== entry.documentId) byVersion.set(entry.versionId, id);
    else if (entry.documentId && (!byDocument.has(entry.documentId) || entry.versionId === entry.documentId)) byDocument.set(entry.documentId, id);
  }
  if (files.size > limits.files) findings.add("blocking", "TOO_MANY_FILES", `The backup has more than ${limits.files.toLocaleString("en-CA")} files, more than an import accepts.`);
  if (totalFileBytes > limits.totalFileBytes) findings.add("blocking", "FILES_TOO_LARGE", `The backup's files add up to more than ${Math.round(limits.totalFileBytes / 1024 ** 3)} GB, more than an import accepts.`);

  // Rows of the workspace, normalized.
  type IndexEntry = { table: string; societyId?: string };
  const index = new Map<string, IndexEntry>();
  const candidates = new Map<string, SourceRow>();
  const excludedCounts = new Map<string, number>();
  for (const id of files.keys()) index.set(id, { table: "_storage" });
  let unavailableVersions = 0;
  for (const [table, rows] of backup.tables) {
    if (!rows.length) continue;
    const exclusion = validators.has(table) ? backupImportExclusion(table) : "The table is not part of this release.";
    if (exclusion) {
      excludedCounts.set(table, rows.length);
      findings.add("info", "TABLE_NOT_IMPORTED", exclusion, { table, sample: `${rows.length} rows` });
      continue;
    }
    for (const raw of rows) {
      const id = String(raw._id);
      const owner = typeof raw.societyId === "string" ? raw.societyId : undefined;
      if (table === "societies" ? id !== sourceSocietyId : owner !== undefined && owner !== sourceSocietyId) continue; // another organization in a device backup
      if (index.has(id)) { findings.add("blocking", "DUPLICATE_ID", "The same record id appears twice in the backup.", { table, sample: id }); continue; }
      const doc: TransferRow = {};
      for (const [key, value] of Object.entries(raw)) if (value !== REDACTED && value !== undefined) doc[key] = value;
      if (table === "societies") {
        delete doc.removedAtISO;
        delete doc.archivedAtISO;
        delete doc[QUARANTINE_FIELD];
        // A backup taken while deletion was pending must not bring the schedule with it.
        for (const field of DELETION_FIELDS) delete doc[field];
      } else if (table === "documents") {
        const fileId = byDocument.get(id);
        if (fileId) doc.storageId = fileId;
        else delete doc.storageId;
      } else if (table === "documentVersions") {
        const fileId = byVersion.get(id) ?? (doc.storageProvider === "convex" && typeof doc.storageKey === "string" && files.has(doc.storageKey) ? doc.storageKey : undefined);
        if (fileId) {
          doc.storageProvider = "convex";
          doc.storageKey = fileId;
        } else if (!(doc.storageProvider === "generated-inline" && typeof doc.storageKey === "string" && doc.storageKey.startsWith("data:"))) {
          // Never keep a locator into a store this deployment signs for: the new workspace would read it.
          doc.storageProvider = "unavailable";
          doc.storageKey = "";
          unavailableVersions += 1;
        }
      }
      index.set(id, { table, ...(owner ? { societyId: owner } : {}) });
      candidates.set(id, { table, id, doc });
    }
  }
  if (unavailableVersions) findings.add("warning", "FILE_NOT_IN_BACKUP", "Document versions whose bytes are not in the backup are kept as records; their files are unavailable.", { table: "documentVersions", sample: `${unavailableVersions} versions` });

  const society = candidates.get(sourceSocietyId);
  if (!society) findings.add("blocking", "SOURCE_WORKSPACE_NOT_FOUND", "The backup has no record of its organization.");

  // Selection: the workspace's rows, rows without a workspace they reference, and child rows that point in.
  const selected = new Map<string, SourceRow>();
  const adopted = new Set<string>();
  const pending: SourceRow[] = [];
  const select = (row: SourceRow) => {
    if (selected.has(row.id)) return;
    selected.set(row.id, row);
    if (row.doc.societyId === undefined && row.table !== "societies" && societyField(validators.get(row.table)!) !== "none") adopted.add(row.id);
    pending.push(row);
  };
  for (const row of candidates.values()) if (row.table === "societies" || row.doc.societyId === sourceSocietyId) select(row);
  const childRows = [...candidates.values()].filter((row) => row.doc.societyId === undefined && row.table !== "societies");
  for (;;) {
    while (pending.length) {
      const row = pending.pop()!;
      visitIds(validators.get(row.table)!, applyPolicy(row.table, row.doc), (target, ref) => {
        const candidate = candidates.get(ref);
        if (candidate && candidate.table === target) select(candidate);
      });
    }
    let grew = false;
    for (const row of childRows) {
      if (selected.has(row.id)) continue;
      let pointsIn = false;
      visitIds(validators.get(row.table)!, applyPolicy(row.table, row.doc), (_target, ref) => { if (ref === sourceSocietyId || selected.has(ref)) pointsIn = true; });
      if (pointsIn) { select(row); grew = true; }
    }
    if (!grew) break;
  }
  for (const row of childRows) if (!selected.has(row.id)) findings.add("info", "UNUSED_SHARED_ROW", "A record without an organization that nothing in the workspace uses is left out.", { table: row.table, sample: row.id });

  const sourceRowDoc = (row: SourceRow): TransferRow => adopted.has(row.id) ? { ...row.doc, societyId: sourceSocietyId } : row.doc;
  const drop = (row: SourceRow, code: string, message: string, detail: string) => {
    selected.delete(row.id);
    findings.add("warning", code, message, { table: row.table, sample: `${row.id}: ${detail}`.slice(0, 300) });
  };
  // A reference resolves when it points at a selected row of the right table, the workspace itself, or a file in the backup.
  const resolves = (target: string, ref: string) =>
    target === "societies" ? ref === sourceSocietyId
      : target === "_storage" ? files.has(ref)
        : selected.get(ref)?.table === target;

  // Rows that can't be written as they are: dropped, repeatedly, until the rest is consistent.
  for (const row of [...selected.values()]) {
    const blocked = transferPolicy(row.table)?.blockIf?.(row.doc);
    if (blocked && row.table !== "societies") drop(row, "IN_PROGRESS_DROPPED", "Work that was still running when the backup was made is left out.", blocked);
  }
  for (const row of [...selected.values()]) {
    const errors = validateDocument(validators.get(row.table)!, applyPolicy(row.table, sourceRowDoc(row)));
    if (!errors.length) continue;
    if (row.table === "societies") findings.add("blocking", "SCHEMA_MISMATCH", "The organization record doesn't match this release; export it again from an up-to-date Societyer.", { table: row.table, sample: errors[0] });
    else drop(row, "SCHEMA_MISMATCH_DROPPED", "Records that don't match this release are left out.", errors[0]);
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const row of [...selected.values()]) {
      if (row.table === "societies") continue;
      const result = transformValue(validators.get(row.table)!, applyPolicy(row.table, sourceRowDoc(row)), (target, ref) => resolves(target, ref) ? ref : null, (s) => s);
      if (!result.ok) {
        drop(row, "MISSING_REFERENCE_DROPPED", "Records whose required link points at a record not in the backup (not visible to the person who exported it, or left out above) are left out.", result.path);
        changed = true;
      }
    }
  }

  // Dependency layers: the society and files first, then rows whose required references resolve.
  const inserted = new Set<string>([sourceSocietyId, ...files.keys()]);
  let remaining = [...selected.values()].filter((row) => row.id !== sourceSocietyId);
  let layers = selected.has(sourceSocietyId) ? 1 : 0;
  while (remaining.length) {
    const ready = remaining.filter((row) => transformValue(validators.get(row.table)!, applyPolicy(row.table, sourceRowDoc(row)), (_t, ref) => inserted.has(ref) ? ref : null, (s) => s).ok);
    if (!ready.length) {
      for (const row of remaining) drop(row, "CYCLE_DROPPED", "Records whose required links form a cycle are left out.", row.table);
      break;
    }
    for (const row of ready) inserted.add(row.id);
    const readyIds = new Set(ready.map((row) => row.id));
    remaining = remaining.filter((row) => !readyIds.has(row.id));
    layers += 1;
  }
  if (selected.size > limits.rows) findings.add("blocking", "TOO_MANY_ROWS", `The backup has more than ${limits.rows.toLocaleString("en-CA")} records, more than an import accepts.`);

  // Files no selected row uses are not uploaded.
  const usedFiles = new Set<string>();
  const stringRewrites: Record<string, number> = {};
  for (const row of selected.values()) {
    const doc = applyPolicy(row.table, sourceRowDoc(row));
    visitIds(validators.get(row.table)!, doc, (target, ref) => { if (target === "_storage" && files.has(ref)) usedFiles.add(ref); });
    visitStrings(validators.get(row.table)!, doc, (value, path) => {
      for (const token of idTokens(value, (candidate) => selected.has(candidate) || files.has(candidate))) {
        if (files.has(token)) usedFiles.add(token);
        stringRewrites[`${row.table}.${path}`] = (stringRewrites[`${row.table}.${path}`] ?? 0) + 1;
      }
      if (value.startsWith("backupfile_") && files.has(value)) usedFiles.add(value);
    });
  }
  for (const id of [...files.keys()]) if (!usedFiles.has(id)) files.delete(id);

  const tables: TransferPlanReport["tables"] = {};
  const tableEntry = (table: string) => (tables[table] ??= { policy: transferPolicy(table)?.mode ?? "unknown", copied: 0, excluded: 0, adopted: 0 });
  for (const row of selected.values()) tableEntry(row.table).copied += 1;
  for (const id of adopted) { const row = selected.get(id); if (row) tableEntry(row.table).adopted += 1; }
  for (const [table, count] of excludedCounts) tableEntry(table).excluded = count;

  const finalFindings = findings.list();
  const digestOfSchema = await schemaDigest(validators);
  const selection = await selectionDigest([...selected.keys(), ...files.keys()]);
  const planDigest = await sha256Hex(JSON.stringify({ layout: "app-backup", exportDigest: backup.digest, schemaDigest: digestOfSchema, sourceSocietyId, selection, adopted: [...adopted].filter((id) => selected.has(id)).sort() }));
  const fileBytes = [...files.values()].reduce((sum, file) => sum + file.size, 0);
  const rows = new Map<string, SourceRow>();
  for (const row of selected.values()) rows.set(row.id, { ...row, doc: sourceRowDoc(row) });
  const societyName = typeof society?.doc.name === "string" ? society.doc.name : text(manifest?.societyName) ?? "";
  const report: TransferPlanReport = {
    kind: "societyer.workspaceTransferPlan", version: 1, sourceLayout: "app-backup", exportPath: options.exportPath ?? "",
    exportDigest: backup.digest, schemaDigest: digestOfSchema, planDigest, sourceSocietyId, sourceSocietyName: societyName,
    ok: !finalFindings.some((finding) => finding.severity === "blocking"),
    rows: rows.size, files: { count: files.size, bytes: fileBytes }, layers, tables, stringRewrites, externalFiles: {},
    totals: computeTotals([...rows.values()].map((row) => ({ table: row.table, doc: row.doc }))),
    components: [], findings: finalFindings,
  };
  const people = [...rows.values()].filter((row) => row.table === "users").map((row) => ({
    sourceId: row.id, email: String(row.doc.email ?? ""), displayName: String(row.doc.displayName ?? ""), role: String(row.doc.role ?? ""), status: String(row.doc.status ?? ""),
  }));
  return { report, validators, rows, files, sourceSocietyId, ...(exportId ? { exportId } : {}), missingFiles, people };
}
