import { getRestoredFile } from "./workspaceArchiveFiles";
import { openDocumentDownloadTarget, type DocumentDownloadTarget } from "./documentStorage";
import { triggerBlobDownload } from "./zip";
import { checkSourceReachable, paperlessOriginOf, SourceUnavailableError } from "./sourceReachability";
import type { ExternalDocumentReference } from "../features/externalDocuments/types";

/**
 * Opening a document's file, in order of trust (finding D-02):
 *   1. a saved original restored from a backup (by version, document or SHA), or an AI
 *      intake source file still cached on this device (by SHA),
 *   2. the latest uploaded version,
 *   3. a legacy Convex storage file,
 *   4. the external link (Drive, Paperless, …) as a last resort; a Paperless link
 *      that this device can't reach throws `SourceUnavailableError` instead.
 * Lookups happen on demand, never per rendered row (finding D-21).
 */
export type OpenableDocument = {
  _id: string;
  title?: string;
  fileName?: string;
  mimeType?: string;
  url?: string;
  storageId?: string;
  sha256?: string;
  latestVersionId?: string;
  /** An external reference is resolved with the current reader's source permissions. */
  externalReference?: ExternalDocumentReference;
  /** File-history actions must never substitute the parent document's original. */
  versionOnly?: boolean;
};

export async function restoredDocumentFile(doc: Pick<OpenableDocument, "_id" | "latestVersionId" | "sha256" | "externalReference">): Promise<Blob | undefined> {
  // Linked documents never substitute cached bytes for their current source.
  if (doc.externalReference) return undefined;
  try {
    if (doc.latestVersionId) {
      const byVersion = await getRestoredFile({ versionId: doc.latestVersionId }).catch(() => undefined);
      if (byVersion) return byVersion;
    }
    const byDocument = await getRestoredFile({ documentId: doc._id });
    if (byDocument) return byDocument;
    if (doc.sha256) {
      const bySha = await getRestoredFile({ sha256: doc.sha256 });
      if (bySha) return bySha;
    }
  } catch {
    // No local workspace (hosted runtime): fall through to remote targets.
  }
  // A source file of an AI intake run, still in this device's intake cache (the browser-only
  // runtime has no file store; promotion links the document to the file by SHA-256).
  if (doc.sha256) {
    try {
      const { getCachedOriginal } = await import("../features/intake/originalsCache");
      const cached = await getCachedOriginal(doc.sha256);
      if (cached) return cached.blob;
    } catch {
      // No IndexedDB (private mode): nothing cached.
    }
  }
  return undefined;
}

export type OpenDocumentResult = "restored" | "version" | "legacy" | "external" | "simulated" | "none";

export async function openDocumentFile(
  doc: OpenableDocument,
  deps: {
    getDownloadTarget: (args: { versionId: string }) => Promise<DocumentDownloadTarget | null>;
    getLegacyUrl?: (storageId: string) => Promise<string | null | undefined>;
    getExternalTarget?: (document: OpenableDocument) => Promise<{ url: string }>;
  },
): Promise<OpenDocumentResult> {
  if (doc.externalReference) {
    if (doc.versionOnly) throw new Error("Linked documents do not have stored file versions. Open the document's review page to access its source.");
    if (!deps.getExternalTarget) throw new Error("Open this document's review page to sign in and open its external source.");
    const target = await deps.getExternalTarget(doc);
    const url = new URL(target.url);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("The source returned an unsupported document link.");
    window.open(url.href, "_blank", "noopener,noreferrer");
    return "external";
  }
  const restored = doc.versionOnly && doc.latestVersionId
    ? await getRestoredFile({ versionId: doc.latestVersionId }).catch(() => undefined)
    : await restoredDocumentFile(doc);
  if (restored) {
    triggerBlobDownload(restored, doc.fileName ?? doc.title ?? "document");
    return "restored";
  }
  if (doc.latestVersionId) {
    const target = await deps.getDownloadTarget({ versionId: doc.latestVersionId });
    if (target?.kind === "url" && target.url?.startsWith("demo://")) return "simulated";
    if (target && (await openDocumentDownloadTarget(target))) return "version";
  }
  if (doc.versionOnly) return "none";
  if (doc.storageId && deps.getLegacyUrl) {
    const url = await deps.getLegacyUrl(doc.storageId);
    if (url) {
      await openDocumentDownloadTarget({ kind: "url", provider: "convex", key: doc.storageId, url, fileName: doc.fileName });
      return "legacy";
    }
  }
  if (doc.url && /^https?:\/\//i.test(doc.url)) {
    // A Paperless server may only be reachable on its local network: say so
    // instead of opening a tab that can't load.
    const paperlessOrigin = paperlessOriginOf(doc.url);
    if (paperlessOrigin && !(await checkSourceReachable(paperlessOrigin))) throw new SourceUnavailableError();
    window.open(doc.url, "_blank", "noopener,noreferrer");
    return "external";
  }
  return "none";
}

export function documentHasFile(doc: OpenableDocument) {
  return Boolean(doc.externalReference || doc.latestVersionId || doc.storageId || doc.url || doc.sha256 || doc.fileName);
}

export function formatBytes(bytes: number | undefined) {
  if (!bytes || !Number.isFinite(bytes)) return undefined;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
