/**
 * The two reconnect manifests of a workspace backup ZIP:
 *
 * - `connections.json`: every connection-like row with its non-secret settings,
 *   which vault item holds its credential, and what it takes to reconnect it on
 *   another deployment. Built server-side by `exports:connectionsManifest`
 *   (shared/functions/exportConnections.ts) from an allow-list of fields, so a
 *   token, key hash or ciphertext can't reach it.
 * - `external-files.json`: every file whose bytes are not inside the ZIP
 *   (Paperless copies, SharePoint references, RustFS/R2/external locators,
 *   files that could not be fetched), with the record it belongs to. Built in
 *   the browser from the exported rows and the ZIP's file inventory.
 *
 * Deployment-wide credentials (PAPERLESS_NGX_TOKEN, WAVE_ACCESS_TOKEN, …) are
 * listed by NAME only. They belong to the deployment operator, not the workspace.
 */

export const CONNECTIONS_MANIFEST_FILE = "connections.json";
export const EXTERNAL_FILES_MANIFEST_FILE = "external-files.json";

/** Settings values that may appear in a manifest: plain scalars and lists of them. */
export type ManifestValue = string | number | boolean | null | string[];

export type DeploymentCredentialGroup = { provider: string; label: string; names: readonly string[]; usedFor: string };

/** Credentials that live in the deployment environment, by provider. Names only. */
export const DEPLOYMENT_CREDENTIALS: readonly DeploymentCredentialGroup[] = [
  { provider: "paperless", label: "Paperless-ngx", names: ["PAPERLESS_NGX_URL", "PAPERLESS_NGX_TOKEN"], usedFor: "Paperless document sync in server mode without a workspace token" },
  { provider: "wave", label: "Wave", names: ["WAVE_ACCESS_TOKEN", "WAVE_BUSINESS_ID", "WAVE_CLIENT_ID", "WAVE_CLIENT_SECRET", "WAVE_REFRESH_TOKEN"], usedFor: "Wave public API sync without a workspace token" },
  { provider: "ledgersmb", label: "LedgerSMB", names: ["LEDGERSMB_BASE_URL", "LEDGERSMB_USERNAME", "LEDGERSMB_PASSWORD", "LEDGERSMB_API_KEY"], usedFor: "LedgerSMB accounting adapter" },
  { provider: "sharepoint", label: "SharePoint", names: ["SHAREPOINT_TENANT_ID", "SHAREPOINT_CLIENT_ID", "SHAREPOINT_CLIENT_SECRET", "SHAREPOINT_SITE_ID", "SHAREPOINT_DRIVE_ID"], usedFor: "SharePoint document storage and references" },
  { provider: "rustfs", label: "RustFS", names: ["RUSTFS_ENDPOINT", "RUSTFS_ACCESS_KEY", "RUSTFS_SECRET_KEY"], usedFor: "RustFS document storage" },
  { provider: "r2", label: "Cloudflare R2", names: ["R2_ACCOUNT_ID", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"], usedFor: "R2 document storage" },
  { provider: "ai", label: "AI providers", names: ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY"], usedFor: "AI features without a workspace key" },
  { provider: "email", label: "Email", names: ["RESEND_API_KEY", "MICROSOFT_MAIL_CLIENT_ID", "MICROSOFT_MAIL_CLIENT_SECRET"], usedFor: "Outgoing mail" },
  { provider: "microsoft-meetings", label: "Microsoft meetings", names: ["MICROSOFT_MEETINGS_CLIENT_ID", "MICROSOFT_MEETINGS_PRIVATE_KEY"], usedFor: "Teams meeting import" },
  { provider: "transcription", label: "Transcription", names: ["WHISPER_API_KEY", "MEETING_TRANSCRIPTION_KEY", "MEETING_SOURCE_BROKER_KEY"], usedFor: "Meeting transcription and recording transfer" },
  { provider: "stripe", label: "Stripe", names: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"], usedFor: "Billing" },
  { provider: "twilio", label: "Twilio", names: ["TWILIO_AUTH_TOKEN"], usedFor: "SMS" },
  { provider: "vault", label: "Access vault", names: ["SECRET_VAULT_ENCRYPTION_KEY"], usedFor: "Sealing vault values on this deployment (never moves; sealed backups use a password instead)" },
];

export type DeploymentCredentialStatus = {
  provider: string;
  label: string;
  usedFor: string;
  /** `configured` is null where the runtime can't see a deployment environment (local workspaces). */
  names: Array<{ name: string; configured: boolean | null }>;
};

/** Which deployment credentials are set, by name. Reads presence only; a value never leaves this function. */
export function deploymentCredentialStatus(env: Record<string, string | undefined> | null | undefined): DeploymentCredentialStatus[] {
  return DEPLOYMENT_CREDENTIALS.map((group) => ({
    provider: group.provider,
    label: group.label,
    usedFor: group.usedFor,
    names: group.names.map((name) => ({ name, configured: env ? Boolean(env[name]?.trim()) : null })),
  }));
}

export type ConnectionCredential =
  | { kind: "vault"; vaultItemId: string; vaultItemName?: string; sealed: boolean; storedInVault: boolean }
  | { kind: "deployment-env"; provider: string; envNames: string[] }
  | { kind: "browser-session" }
  | { kind: "key-hash" }
  | { kind: "signing-secret" }
  | { kind: "none" };

export type ConnectionEntry = {
  table: string;
  id: string;
  provider: string;
  label: string;
  status?: string;
  settings: Record<string, ManifestValue>;
  credential: ConnectionCredential;
  /** Plain-language next step on another deployment. */
  reconnect: string;
  /** True when the destination can use it without anyone entering a credential again. */
  needsReentry: boolean;
};

export type WorkspaceConnections = {
  societyId: string;
  societyName: string;
  connections: ConnectionEntry[];
  /** Vault items (names and services only) whose values this export sealed. */
  sealedVaultItems: Array<{ vaultItemId: string; name: string; service: string }>;
  /** Vault items that hold a value but were not sealed into this export. */
  unsealedVaultItems: Array<{ vaultItemId: string; name: string; service: string }>;
};

export type ConnectionsManifest = {
  kind: "societyer.connectionsManifest";
  version: 1;
  generatedAtISO: string;
  sealedSecretsIncluded: boolean;
  workspaces: WorkspaceConnections[];
  deploymentCredentials: DeploymentCredentialStatus[];
  notes: string[];
};

export const CONNECTIONS_NOTES = [
  "Logins never move: people are invited again (or bound by the operator) on the destination.",
  "Deployment credentials are listed by name only; the destination's operator sets them in its own environment.",
  "Values in secrets.sealed.json open only with the backup password chosen at export; it can't be recovered.",
];

export type ExternalFileEntry = {
  kind: "paperless" | "sharepoint-reference" | "external-url" | "provider-locator" | "unavailable";
  documentId?: string;
  versionId?: string;
  title?: string;
  fileName?: string;
  provider?: string;
  /** Provider locator (storage key, SharePoint item ids). Never a credential or signed URL. */
  locator?: Record<string, string | number>;
  url?: string;
  paperlessDocumentId?: number;
  /** Whether a copy of the same document's bytes is inside the ZIP anyway. */
  bytesInArchive: boolean;
  reason?: string;
};

export type ExternalFilesManifest = {
  kind: "societyer.externalFilesManifest";
  version: 1;
  generatedAtISO: string;
  counts: { total: number; paperless: number; sharepoint: number; externalUrl: number; providerLocator: number; unavailable: number };
  files: ExternalFileEntry[];
};

/** File inventory entries as written to the ZIP manifest (src/lib/workspaceArchive.ts `ArchiveFile`). */
export type InventoryFile = {
  status: "included" | "external" | "unavailable";
  fileName: string;
  provider?: string;
  storageKey?: string;
  documentId?: string;
  versionId?: string;
  externalUrl?: string;
  reason?: string;
};

type Row = Record<string, unknown>;
const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);

/**
 * Provider URLs are cut back to origin and path so a signed query can't land in
 * the manifest. `keepQuery` is for links a person typed into a record (already in
 * the exported rows), where the query is often the file's identity.
 */
export function safeLocatorUrl(value: unknown, keepQuery = false): string | undefined {
  const raw = text(value);
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    url.username = "";
    url.password = "";
    if (!keepQuery) {
      url.search = "";
      url.hash = "";
    }
    return url.toString();
  } catch {
    return undefined;
  }
}

/**
 * Collects the few fields the external-files manifest needs while rows stream
 * past, so a device backup doesn't keep whole tables in memory.
 */
export function createExternalFilesCollector() {
  const documents = new Map<string, { title?: string; url?: string; paperlessIds: number[] }>();
  const versions = new Map<string, { documentId?: string; provider?: string; storageKey?: string; fileName?: string }>();
  const references: Array<{ documentId?: string; sourceId?: string; locator: Record<string, string> }> = [];
  const syncs: Array<{ documentId?: string; versionId?: string; paperlessDocumentId?: number; paperlessDocumentUrl?: string; title?: string; fileName?: string; status?: string }> = [];
  const paperlessBaseUrls: string[] = [];
  const observe = (table: string, rows: readonly Row[]) => {
    for (const row of rows) {
      const id = text(row._id);
      if (table === "documents" && id) {
        const paperlessIds = (Array.isArray(row.sourceExternalIds) ? row.sourceExternalIds : [])
          .map((value) => /^paperless:(\d+)$/.exec(String(value))?.[1]).filter((value): value is string => Boolean(value)).map(Number);
        documents.set(id, { title: text(row.title), url: text(row.url), paperlessIds });
      } else if (table === "documentVersions" && id) {
        versions.set(id, { documentId: text(row.documentId), provider: text(row.storageProvider), storageKey: text(row.storageKey), fileName: text(row.fileName) });
      } else if (table === "externalDocumentReferences") {
        const locator = row.locator && typeof row.locator === "object" ? row.locator as Row : {};
        references.push({ documentId: text(row.documentId), sourceId: text(row.sourceId), locator: {
          ...(text(locator.tenantId) ? { tenantId: String(locator.tenantId) } : {}),
          ...(text(locator.siteId) ? { siteId: String(locator.siteId) } : {}),
          ...(text(locator.driveId) ? { driveId: String(locator.driveId) } : {}),
          ...(text(locator.itemId) ? { itemId: String(locator.itemId) } : {}),
        } });
      } else if (table === "paperlessDocumentSyncs") {
        syncs.push({
          documentId: text(row.documentId), versionId: text(row.versionId), title: text(row.title), fileName: text(row.fileName), status: text(row.status),
          ...(typeof row.paperlessDocumentId === "number" ? { paperlessDocumentId: row.paperlessDocumentId } : {}),
          ...(safeLocatorUrl(row.paperlessDocumentUrl) ? { paperlessDocumentUrl: safeLocatorUrl(row.paperlessDocumentUrl) } : {}),
        });
      } else if (table === "paperlessConnections") {
        const base = safeLocatorUrl(row.baseUrl);
        if (base) paperlessBaseUrls.push(base.replace(/\/$/, ""));
      }
    }
  };
  const build = (inventory: readonly InventoryFile[], now: Date = new Date()): ExternalFilesManifest => {
    const includedDocuments = new Set<string>();
    const includedVersions = new Set<string>();
    for (const file of inventory) {
      if (file.status !== "included") continue;
      if (file.documentId) includedDocuments.add(file.documentId);
      if (file.versionId) includedVersions.add(file.versionId);
    }
    const inArchive = (documentId?: string, versionId?: string) =>
      Boolean((versionId && includedVersions.has(versionId)) || (documentId && includedDocuments.has(documentId)));
    const files: ExternalFileEntry[] = [];
    const paperlessBase = paperlessBaseUrls[0];
    const paperlessSeen = new Set<string>();
    for (const sync of syncs) {
      if (sync.paperlessDocumentId === undefined && !sync.paperlessDocumentUrl) continue;
      paperlessSeen.add(`${sync.documentId}|${sync.paperlessDocumentId}`);
      files.push({
        kind: "paperless", documentId: sync.documentId, versionId: sync.versionId, title: sync.title, fileName: sync.fileName, provider: "paperless",
        ...(sync.paperlessDocumentId !== undefined ? { paperlessDocumentId: sync.paperlessDocumentId } : {}),
        ...(sync.paperlessDocumentUrl ?? paperlessUrl(paperlessBase, sync.paperlessDocumentId) ? { url: sync.paperlessDocumentUrl ?? paperlessUrl(paperlessBase, sync.paperlessDocumentId) } : {}),
        bytesInArchive: inArchive(sync.documentId, sync.versionId),
        reason: "Copy kept in Paperless-ngx; reconnect Paperless on the destination to reach it.",
      });
    }
    for (const [documentId, document] of documents) {
      for (const paperlessDocumentId of document.paperlessIds) {
        if (paperlessSeen.has(`${documentId}|${paperlessDocumentId}`)) continue;
        files.push({
          kind: "paperless", documentId, title: document.title, provider: "paperless", paperlessDocumentId,
          ...(paperlessUrl(paperlessBase, paperlessDocumentId) ? { url: paperlessUrl(paperlessBase, paperlessDocumentId) } : {}),
          bytesInArchive: inArchive(documentId),
          reason: "Imported from Paperless-ngx; the original stays there.",
        });
      }
    }
    for (const reference of references) {
      files.push({
        kind: "sharepoint-reference", documentId: reference.documentId, title: reference.documentId ? documents.get(reference.documentId)?.title : undefined,
        provider: "sharepoint", locator: { ...(reference.sourceId ? { sourceId: reference.sourceId } : {}), ...reference.locator },
        bytesInArchive: inArchive(reference.documentId),
        reason: "Linked SharePoint file (always the latest version); its bytes stay in SharePoint.",
      });
    }
    for (const file of inventory) {
      if (file.status === "included") continue;
      const version = file.versionId ? versions.get(file.versionId) : undefined;
      const documentId = file.documentId ?? version?.documentId;
      const provider = file.provider ?? version?.provider;
      const recordUrl = documentId ? documents.get(documentId)?.url : undefined;
      const url = provider === "externalUrl" ? safeLocatorUrl(recordUrl ?? file.externalUrl, true) : safeLocatorUrl(file.externalUrl);
      const storageKey = provider && provider !== "externalUrl" ? version?.storageKey ?? file.storageKey : undefined;
      // Generated inline files carry their content as the key, and signed URLs their credential: neither is a locator.
      const locatorKey = storageKey && storageKey.length <= 512 && !/^(https?|data|blob):/i.test(storageKey) ? storageKey : undefined;
      files.push({
        kind: file.status === "unavailable" ? "unavailable" : provider === "externalUrl" || url ? "external-url" : "provider-locator",
        documentId, versionId: file.versionId, title: documentId ? documents.get(documentId)?.title : undefined, fileName: file.fileName, provider,
        ...(locatorKey ? { locator: { storageKey: locatorKey } } : {}),
        ...(url ? { url } : {}),
        bytesInArchive: false,
        reason: file.reason,
      });
    }
    const count = (kind: ExternalFileEntry["kind"]) => files.filter((file) => file.kind === kind).length;
    return {
      kind: "societyer.externalFilesManifest",
      version: 1,
      generatedAtISO: now.toISOString(),
      counts: { total: files.length, paperless: count("paperless"), sharepoint: count("sharepoint-reference"), externalUrl: count("external-url"), providerLocator: count("provider-locator"), unavailable: count("unavailable") },
      files,
    };
  };
  return { observe, build };
}

function paperlessUrl(base: string | undefined, id: number | undefined) {
  return base && id !== undefined ? `${base}/documents/${id}/details` : undefined;
}

/** Field names a reconnect manifest must never carry (checked by scripts/check-sealed-secrets-export.ts). */
export const FORBIDDEN_MANIFEST_KEYS = [
  "secretEncrypted", "secretValue", "secretPreview", "tokenHash", "keyHash", "clientSecretHash", "secret", "token", "accessToken",
  "refreshToken", "password", "apiKey", "value", "storageId", "configJson", "syncToken", "deltaLink", "browserProfileKey",
] as const;

/** Every object key anywhere in a JSON value (for the no-secret-fields check). */
export function collectKeys(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) collectKeys(item, into);
  else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) { into.add(key); collectKeys(item, into); }
  }
  return into;
}

/** A summary for the import preview, tolerant of manifests from other builds. */
export function summarizeConnectionsManifest(value: unknown): { total: number; needsReentry: number; entries: Array<{ label: string; provider: string; reconnect: string; needsReentry: boolean }>; envNames: string[] } | null {
  if (!value || typeof value !== "object" || (value as Row).kind !== "societyer.connectionsManifest") return null;
  const workspaces = Array.isArray((value as Row).workspaces) ? (value as { workspaces: unknown[] }).workspaces : [];
  const entries: Array<{ label: string; provider: string; reconnect: string; needsReentry: boolean }> = [];
  for (const workspace of workspaces) {
    const connections = workspace && typeof workspace === "object" && Array.isArray((workspace as Row).connections) ? (workspace as { connections: unknown[] }).connections : [];
    for (const connection of connections) {
      if (!connection || typeof connection !== "object") continue;
      const row = connection as Row;
      entries.push({ label: String(row.label ?? row.provider ?? "Connection"), provider: String(row.provider ?? ""), reconnect: String(row.reconnect ?? ""), needsReentry: row.needsReentry !== false });
    }
  }
  const envNames = new Set<string>();
  for (const entry of workspaces.flatMap((workspace) => workspace && typeof workspace === "object" && Array.isArray((workspace as Row).connections) ? (workspace as { connections: unknown[] }).connections : [])) {
    const credential = entry && typeof entry === "object" ? (entry as Row).credential : undefined;
    if (credential && typeof credential === "object" && (credential as Row).kind === "deployment-env" && Array.isArray((credential as Row).envNames)) {
      for (const name of (credential as { envNames: unknown[] }).envNames) if (typeof name === "string") envNames.add(name);
    }
  }
  return { total: entries.length, needsReentry: entries.filter((entry) => entry.needsReentry).length, entries, envNames: [...envNames] };
}

export function summarizeExternalFilesManifest(value: unknown): ExternalFilesManifest["counts"] | null {
  if (!value || typeof value !== "object" || (value as Row).kind !== "societyer.externalFilesManifest") return null;
  const counts = (value as Row).counts;
  if (!counts || typeof counts !== "object") return null;
  const number = (key: string) => Number((counts as Row)[key]) || 0;
  return { total: number("total"), paperless: number("paperless"), sharepoint: number("sharepoint"), externalUrl: number("externalUrl"), providerLocator: number("providerLocator"), unavailable: number("unavailable") };
}

/** A document whose file is a Paperless copy or a link into Paperless. */
function paperlessLink(url: unknown): boolean {
  if (typeof url !== "string" || !url) return false;
  if (/paperless/i.test(url)) return true;
  return /\/(?:api\/)?documents\/\d+\/(?:details|preview|download|thumb)?\/?$/i.test(url);
}

/** Per-document view of external-files.json for an import preview: where the files that aren't in the ZIP live. */
export function summarizeExternalFileLinks(value: unknown): { inPaperless: number; otherLinks: number; unavailable: number } | null {
  if (!value || typeof value !== "object" || (value as Row).kind !== "societyer.externalFilesManifest") return null;
  const files = Array.isArray((value as Row).files) ? (value as { files: unknown[] }).files : [];
  const paperless = new Set<string>(), other = new Set<string>(), unavailable = new Set<string>();
  files.forEach((file, index) => {
    if (!file || typeof file !== "object") return;
    const row = file as Row;
    const key = typeof row.documentId === "string" ? row.documentId : `file-${index}`;
    if (row.kind === "unavailable") unavailable.add(key);
    else if (row.kind === "paperless" || (row.kind === "external-url" && paperlessLink(row.url))) paperless.add(key);
    else other.add(key);
  });
  for (const key of paperless) { other.delete(key); unavailable.delete(key); }
  for (const key of other) unavailable.delete(key);
  return { inPaperless: paperless.size, otherLinks: other.size, unavailable: unavailable.size };
}
