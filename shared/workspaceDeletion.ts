/**
 * Workspace deletion: the lock, and how a purge finds every row of one workspace.
 *
 * An Owner's request locks the workspace at once (`deletionRequestedAtISO`
 * on its `societies` row): it leaves everyone's workspace list and every
 * authorized read and write refuses it (shared/functions/access.ts). After
 * `DELETION_GRACE_DAYS` (or "Delete permanently now") convex/workspaceDeletion.ts
 * purges it, using the plan below.
 *
 * The plan is derived from the same schema walk the workspace transfer uses
 * (shared/workspaceTransfer/validators.ts):
 *
 * - `root`: a table with a workspace field and an index that starts with it.
 *   The purge pages `index = workspace id` until nothing is left.
 * - `child`: rows that reach the workspace only through a parent row
 *   (`inventoryCountLines` through `inventoryCounts`, `workspaceTransferIdMap`
 *   through its run). They are deleted with their parent, before it, through
 *   an index on the parent reference. A child that names another workspace is
 *   never deleted.
 * - `keep`: rows that aren't the workspace's (sign-in identities shared by
 *   every workspace a person belongs to, deployment caches, reference data,
 *   the deletion tombstones themselves).
 *
 * Every table resolves to at least one of these; `deletionPlan` throws for a
 * table that doesn't, and scripts/check-workspace-deletion.ts runs it against
 * the schema, so a new table can't be left behind silently.
 */
import type { ValidatorJSON } from "convex/values";
import { transferPolicy } from "./workspaceTransfer/policy";
import { idPaths, societyField, tableValidators } from "./workspaceTransfer/validators";

export * from "./workspaceDeletionLock";

export type DeletionRoot = { table: string; field: string; index: string };
export type DeletionChild = { table: string; parent: string; field: string; index: string };
export type DeletionPlan = {
  /** Root tables in purge order (alphabetical, memberships last; `societies` is deleted last, on its own). */
  roots: DeletionRoot[];
  /** Child relations, keyed by parent table. */
  children: Map<string, DeletionChild[]>;
  keep: Map<string, string>;
  /** Tables with a workspace field: their rows must hold this workspace's id to be deleted. */
  guarded: Set<string>;
};

const IDENTITY = "A person's sign-in identity or account link; people keep it for their other workspaces.";
const DEPLOYMENT = "Deployment-wide state, not one workspace's.";

/** Tables that hold no workspace's records. */
export const DELETION_KEEP: Readonly<Record<string, string>> = {
  accountLinkEvents: IDENTITY,
  accountLinkRequests: IDENTITY,
  personAccounts: IDENTITY,
  personIdentityLinks: IDENTITY,
  externalIdentities: IDENTITY,
  clerkMfaSessions: IDENTITY,
  authRateLimits: DEPLOYMENT,
  authEmailOutbox: "Sign-in mail queue of the deployment.",
  developmentAuthEmails: "Development sign-in mail capture.",
  aiModelCatalogCache: DEPLOYMENT,
  jurisdictionMetadata: "Shared reference data.",
  mcpOAuthClients: "AI connector apps registered with the deployment; a workspace's grants and tokens are deleted.",
  mcpOAuthEvents: "Deployment security log of the AI connector sign-in; it names no workspace.",
  powersync_checkpoints: DEPLOYMENT,
  workspaceDeletions: "The deletion tombstone: proof of deletion, with no workspace records.",
  workspaceDeletionFiles: "The purge's own file queue; emptied as files are handled.",
};

/** Roots whose workspace field isn't `societyId`. */
export const DELETION_ROOT_FIELDS: Readonly<Record<string, { field: string; index: string }>> = {
  offlineMeetingDownloads: { field: "society_id", index: "by_society" },
  workspaceTransferRuns: { field: "destSocietyId", index: "by_dest_society" },
};

/** Rows reached through a parent row (deleted before it). */
export const DELETION_CHILDREN: readonly DeletionChild[] = [
  { table: "documentUploadHandles", parent: "documents", field: "documentId", index: "by_document" },
  { table: "inventoryCountLines", parent: "inventoryCounts", field: "inventoryCountId", index: "by_count" },
  { table: "meetingPersonalNotes", parent: "meetings", field: "meetingId", index: "by_meeting" },
  { table: "meetingSources", parent: "meetings", field: "meetingId", index: "by_meeting" },
  { table: "meetingSourceText", parent: "meetingSources", field: "sourceId", index: "by_source_index" },
  { table: "meetingTranscriptionJobs", parent: "meetings", field: "meetingId", index: "by_meeting" },
  { table: "meetingTranscriptPages", parent: "meetingTranscriptionJobs", field: "jobId", index: "by_job_attempt_page" },
  { table: "notificationPrefs", parent: "users", field: "userId", index: "by_user" },
  { table: "procurementSyncBatches", parent: "procurementSyncRuns", field: "runId", index: "by_run_batch" },
  { table: "grantDiscoveryBatches", parent: "grantDiscoveryPublications", field: "publication", index: "by_publication_index" },
  { table: "workspaceTransferIdMap", parent: "workspaceTransferRuns", field: "runId", index: "by_run_source" },
  { table: "workspaceTransferProgress", parent: "workspaceTransferRuns", field: "runId", index: "by_run_slot" },
  { table: "workspaceImportChunks", parent: "workspaceTransferRuns", field: "runId", index: "by_run_index" },
  { table: "workspaceImportJobs", parent: "workspaceTransferRuns", field: "runId", index: "by_run" },
  { table: "mcpOAuthFamilies", parent: "agentGrants", field: "grantId", index: "by_grant" },
  { table: "mcpOAuthTokens", parent: "agentGrants", field: "grantId", index: "by_grant" },
  // Library profiles may be stored without a workspace under a workspace's own source.
  { table: "grantSourceProfiles", parent: "grantSources", field: "sourceId", index: "by_source" },
];

/** Columns of one index, from Convex's experimental `" indexes"()` accessor. */
export type TableIndexes = Map<string, Map<string, string[]>>;
type SchemaLike = { tables: Record<string, unknown> };

export function tableIndexes(schema: SchemaLike): TableIndexes {
  const result: TableIndexes = new Map();
  for (const [name, table] of Object.entries(schema.tables)) {
    const byName = new Map<string, string[]>();
    const read = (table as { " indexes"?: () => unknown })[" indexes"];
    const indexes = typeof read === "function" ? read.call(table) : [];
    if (Array.isArray(indexes)) {
      for (const index of indexes) {
        const descriptor = (index as { indexDescriptor?: unknown }).indexDescriptor;
        const fields = (index as { fields?: unknown }).fields;
        if (typeof descriptor === "string" && Array.isArray(fields)) byName.set(descriptor, fields.map(String));
      }
    }
    result.set(name, byName);
  }
  return result;
}

/** Index starting with `field` (a single-field index preferred). */
function indexOn(indexes: Map<string, string[]> | undefined, field: string): string | null {
  let found: string | null = null;
  for (const [name, fields] of indexes ?? []) {
    if (fields[0] !== field) continue;
    if (fields.length === 1) return name;
    found ??= name;
  }
  return found;
}

/**
 * The purge plan for this schema. Throws, naming the tables, when one isn't
 * classified or an entry no longer matches the schema.
 */
export function deletionPlan(schema: SchemaLike): DeletionPlan {
  const validators = tableValidators(schema);
  const indexes = tableIndexes(schema);
  const problems: string[] = [];
  const roots: DeletionRoot[] = [];
  const children = new Map<string, DeletionChild[]>();
  const keep = new Map<string, string>();
  const guarded = new Set<string>();
  const childTables = new Set(DELETION_CHILDREN.map((child) => child.table));

  for (const table of [...Object.keys(DELETION_KEEP), ...Object.keys(DELETION_ROOT_FIELDS), ...childTables]) {
    if (!validators.has(table)) problems.push(`${table}: named by the deletion plan but not in the schema`);
  }
  for (const child of DELETION_CHILDREN) {
    const validator = validators.get(child.table);
    if (!validator) continue;
    const ref = idPaths(validator).find((path) => path.path === child.field);
    if (ref?.target !== child.parent) problems.push(`${child.table}.${child.field}: not a reference to ${child.parent}`);
    if (indexes.get(child.table)?.get(child.index)?.[0] !== child.field) problems.push(`${child.table}: index ${child.index} doesn't start with ${child.field}`);
    (children.get(child.parent) ?? children.set(child.parent, []).get(child.parent)!).push(child);
  }

  for (const [table, validator] of validators) {
    if (table === "societies") continue;
    const hasSociety = societyField(validator) !== "none";
    if (hasSociety) guarded.add(table);
    if (Object.prototype.hasOwnProperty.call(DELETION_KEEP, table)) {
      if (hasSociety) problems.push(`${table}: kept by deletion, but it has a workspace field`);
      keep.set(table, DELETION_KEEP[table]);
      continue;
    }
    const custom = Object.prototype.hasOwnProperty.call(DELETION_ROOT_FIELDS, table) ? DELETION_ROOT_FIELDS[table] : null;
    if (custom) {
      if (indexes.get(table)?.get(custom.index)?.[0] !== custom.field) problems.push(`${table}: index ${custom.index} doesn't start with ${custom.field}`);
      roots.push({ table, ...custom });
      continue;
    }
    const index = hasSociety ? indexOn(indexes.get(table), "societyId") : null;
    if (index) roots.push({ table, field: "societyId", index });
    else if (!childTables.has(table)) problems.push(`${table}: not classified for workspace deletion (shared/workspaceDeletion.ts)`);
  }

  // Whatever a workspace transfer copies is the workspace's, so a purge must reach it.
  for (const table of validators.keys()) {
    const policy = transferPolicy(table);
    if (policy && policy.mode !== "skip" && keep.has(table)) problems.push(`${table}: a transfer copies it as workspace data, but deletion keeps it`);
  }

  if (problems.length) throw new Error(`Workspace deletion plan:\n${problems.join("\n")}`);
  // Memberships go last (before the workspace itself): until then the Owners
  // still see the workspace as "Deleting now" in their deleted-workspaces list.
  roots.sort((a, b) => Number(a.table === "users") - Number(b.table === "users") || a.table.localeCompare(b.table));
  return { roots, children, keep, guarded };
}

/**
 * Typed `_storage` references of one row, plus the string fields known to
 * hold a `_storage` id (`isStorageId` decides). Free text is never scanned.
 */
export const STRING_STORAGE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  documentVersions: ["storageKey"],
  meetingRecordings: ["storageKey"],
  transcripts: ["storageKey"],
};

/** Object keys in storage Societyer runs itself, with the field naming the provider. */
export const EXTERNAL_OBJECT_FIELDS: Readonly<Record<string, { provider: string; keys: readonly string[] }>> = {
  documentVersions: { provider: "storageProvider", keys: ["storageKey"] },
  documentUploadHandles: { provider: "provider", keys: ["stagingKey", "storageKey"] },
};

/** Societyer writes a workspace's objects only under this prefix (convex/providers/storage.ts). */
export function workspaceObjectPrefix(workspaceId: string): string {
  return `societies/${workspaceId}/`;
}

export type FileRef = { kind: "convex" | "rustfs" | "r2"; key: string };

export function filesOfRow(table: string, validator: ValidatorJSON, doc: Record<string, unknown>, workspaceId: string,
  isStorageId: (value: string) => boolean, visit: (validator: ValidatorJSON, doc: Record<string, unknown>, onId: (target: string, id: string) => void) => void): FileRef[] {
  const files: FileRef[] = [];
  visit(validator, doc, (target, id) => { if (target === "_storage") files.push({ kind: "convex", key: id }); });
  for (const field of STRING_STORAGE_FIELDS[table] ?? []) {
    const value = doc[field];
    if (typeof value === "string" && isStorageId(value)) files.push({ kind: "convex", key: value });
  }
  const external = EXTERNAL_OBJECT_FIELDS[table];
  if (external) {
    const provider = doc[external.provider];
    if (provider === "rustfs" || provider === "r2") {
      for (const field of external.keys) {
        const key = doc[field];
        // Only keys Societyer wrote for this workspace: an imported row may name another deployment's object.
        if (typeof key === "string" && key.startsWith(workspaceObjectPrefix(workspaceId))) files.push({ kind: provider, key });
      }
    }
  }
  return files;
}
