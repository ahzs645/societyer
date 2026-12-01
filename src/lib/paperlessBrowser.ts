import { useCallback, useSyncExternalStore } from "react";
import type { ConvexReactClient } from "convex/react";
import { api } from "@/lib/convexApi";
import {
  createPaperlessFetchTransport,
  downloadPaperlessDocumentWith,
  listPaperlessDocumentsWith,
  paperlessTaskWith,
  probePaperless,
  uploadToPaperlessWith,
  type PaperlessProbe,
  type PaperlessTransport,
} from "../../shared/paperless/client";
import type { PaperlessImportKind } from "../../shared/paperless/importBundles";
import { checkSourceReachable, SourceUnavailableError } from "./sourceReachability";
import { fetchDocumentDownload } from "./documentDownload";

/**
 * Browser mode for Paperless-ngx: this browser talks to a Paperless that only
 * answers on the organization's own network. Each person's Paperless API token
 * stays on their device (localStorage, per workspace and Paperless address)
 * and is never sent to Societyer. Results are recorded with ordinary mutations.
 */

const TOKEN_KEY_PREFIX = "societyer.paperless.browserToken";
const tokenListeners = new Set<() => void>();

function tokenKey(societyId: string, baseUrl: string): string | null {
  try {
    return `${TOKEN_KEY_PREFIX}:${societyId}:${new URL(baseUrl).origin}`;
  } catch {
    return null;
  }
}

export function readBrowserPaperlessToken(societyId: string | undefined, baseUrl: string | undefined): string | null {
  if (!societyId || !baseUrl) return null;
  const key = tokenKey(societyId, baseUrl);
  if (!key) return null;
  try {
    return window.localStorage.getItem(key) || null;
  } catch {
    return null;
  }
}

/** Saves (or, with an empty value, forgets) this device's token. Returns false when the browser blocks storage. */
export function saveBrowserPaperlessToken(societyId: string, baseUrl: string, token: string): boolean {
  const key = tokenKey(societyId, baseUrl);
  if (!key) return false;
  try {
    if (token.trim()) window.localStorage.setItem(key, token.trim());
    else window.localStorage.removeItem(key);
  } catch {
    return false;
  }
  for (const listener of tokenListeners) listener();
  return true;
}

function subscribeTokens(listener: () => void) {
  tokenListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (!event.key || event.key.startsWith(TOKEN_KEY_PREFIX)) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    tokenListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** This device's Paperless token for the workspace, kept in step across tabs. */
export function useBrowserPaperlessToken(societyId: string | undefined, baseUrl: string | undefined) {
  const token = useSyncExternalStore(
    subscribeTokens,
    () => readBrowserPaperlessToken(societyId, baseUrl),
    () => null,
  );
  const save = useCallback(
    (value: string) => (societyId && baseUrl ? saveBrowserPaperlessToken(societyId, baseUrl, value) : false),
    [societyId, baseUrl],
  );
  return { token, save };
}

export class PaperlessTokenNeededError extends Error {
  constructor() {
    super("Add your Paperless API token on this device first. You'll find it on the Paperless-ngx page.");
    this.name = "PaperlessTokenNeededError";
  }
}

/** Paperless answered, but the browser blocked the response (CORS, or local network access was denied). */
export class PaperlessBlockedError extends Error {
  constructor(portalOrigin: string) {
    super(
      `Paperless answered, but your browser blocked the response. Ask your Paperless administrator to add ${portalOrigin} to PAPERLESS_CORS_ALLOWED_HOSTS. If Chrome asked to allow local network access for this site, allow it, then try again.`,
    );
    this.name = "PaperlessBlockedError";
  }
}

/** Device conditions, not Paperless refusing the work: nothing is recorded as a failed sync for these. */
export function isPaperlessDeviceError(error: unknown): boolean {
  return error instanceof SourceUnavailableError || error instanceof PaperlessBlockedError || error instanceof PaperlessTokenNeededError;
}

export type BrowserPaperless = { societyId: string; baseUrl: string; token: string | null };

export function browserPaperlessTransport(target: BrowserPaperless): PaperlessTransport {
  if (!target.token) throw new PaperlessTokenNeededError();
  const origin = new URL(target.baseUrl).origin;
  return createPaperlessFetchTransport({
    baseUrl: target.baseUrl,
    token: target.token,
    timeoutMs: 20_000,
    unreachable: async (detail, cause) => {
      if (cause === null) return new Error(`Paperless isn't answering right now (${detail}). Try again shortly.`);
      // A failed fetch looks the same whether the server is off this network or the
      // browser blocked the answer. The no-cors probe tells the two apart.
      const reachable = await checkSourceReachable(origin, { force: true });
      return reachable ? new PaperlessBlockedError(window.location.origin) : new SourceUnavailableError();
    },
  });
}

type ConvexCalls = Pick<ConvexReactClient, "query" | "mutation" | "action">;

export async function testPaperlessFromBrowser(convex: ConvexCalls, target: BrowserPaperless): Promise<PaperlessProbe> {
  try {
    const probe = await probePaperless(browserPaperlessTransport(target));
    await convex.mutation(api.paperless.recordBrowserConnectionTest, {
      societyId: target.societyId,
      ok: true,
      apiVersion: probe.apiVersion,
      serverVersion: probe.serverVersion,
    });
    return probe;
  } catch (error) {
    // A missing token on this device says nothing about the connection itself.
    if (!(error instanceof PaperlessTokenNeededError)) {
      await convex.mutation(api.paperless.recordBrowserConnectionTest, {
        societyId: target.societyId,
        ok: false,
        unreachable: error instanceof SourceUnavailableError,
        error: error instanceof Error ? error.message : "Paperless-ngx connection failed.",
      });
    }
    throw error;
  }
}

type BrowserSyncContext = {
  document: { title: string; fileName?: string; createdAtISO?: string };
  version?: { _id: string } | null;
  connection: { autoCreateTags: boolean };
  tags: string[];
  source:
    | { kind: "version"; provider: string; fileName?: string; mimeType?: string }
    | { kind: "convex"; storageId: string; fileName?: string; mimeType?: string }
    | null;
};

const STORED_VERSION_PROVIDERS = new Set(["rustfs", "r2", "sharepoint"]);

/** Reads the document's stored file through Societyer, then sends it to Paperless from this browser. */
export async function syncDocumentFromBrowser(
  convex: ConvexCalls,
  target: BrowserPaperless,
  args: { documentId: string; versionId?: string },
): Promise<{ taskId: string; status: "queued" }> {
  const transport = browserPaperlessTransport(target);
  const syncCtx: BrowserSyncContext = await convex.query(api.paperless.syncContext, {
    societyId: target.societyId,
    documentId: args.documentId,
    versionId: args.versionId,
  });
  const source = syncCtx.source;
  if (!source) throw new Error("This document has no stored file or version to send to Paperless-ngx.");
  let fileUrl: string | null = null;
  if (source.kind === "version") {
    if (!STORED_VERSION_PROVIDERS.has(source.provider) || !syncCtx.version) {
      throw new Error(`Paperless-ngx sync does not support ${source.provider} document versions.`);
    }
    fileUrl = await convex.action(api.documentVersions.getDownloadUrl, { versionId: syncCtx.version._id });
  } else {
    fileUrl = await convex.query(api.files.getUrl, { storageId: source.storageId });
  }
  if (!fileUrl) throw new Error("The stored file is no longer available.");
  const fileResponse = await fetchDocumentDownload(fileUrl);
  if (!fileResponse.ok) throw new Error(`Could not read stored file (${fileResponse.status}).`);
  const blob = await fileResponse.blob();
  const fileName = source.fileName ?? syncCtx.document.fileName ?? `${syncCtx.document.title}.pdf`;
  const record = (fields: { status: "queued" | "failed"; paperlessTaskId?: string; lastError?: string }) =>
    convex.mutation(api.paperless.recordBrowserSyncResult, {
      societyId: target.societyId,
      documentId: args.documentId,
      versionId: syncCtx.version?._id,
      ...fields,
    });
  try {
    const { taskId } = await uploadToPaperlessWith(transport, {
      blob,
      fileName,
      title: syncCtx.document.title,
      createdISO: syncCtx.document.createdAtISO,
      tags: syncCtx.tags,
      autoCreateTags: syncCtx.connection.autoCreateTags,
    });
    await record({ status: "queued", paperlessTaskId: taskId });
    return { taskId, status: "queued" };
  } catch (error) {
    if (!isPaperlessDeviceError(error)) {
      await record({ status: "failed", lastError: error instanceof Error ? error.message : "Paperless-ngx sync failed." });
    }
    throw error;
  }
}

const RECORDABLE_TASK_STATUSES = new Set(["queued", "processing", "complete", "failed"]);

/** Reads a sent document's Paperless task from this browser and records what it says. */
export async function refreshSyncFromBrowser(
  convex: ConvexCalls,
  target: BrowserPaperless,
  sync: { _id: string; paperlessTaskId?: string },
) {
  if (!sync.paperlessTaskId) return null;
  const task = await paperlessTaskWith(browserPaperlessTransport(target), sync.paperlessTaskId);
  const status = RECORDABLE_TASK_STATUSES.has(task.status) ? task.status : "processing";
  await convex.mutation(api.paperless.recordBrowserSyncRefresh, {
    syncId: sync._id,
    status,
    paperlessDocumentId: task.documentId,
    lastError: status === "failed" ? "Paperless-ngx reported a failed consumer task." : undefined,
  });
  return { ...task, status };
}

/** Downloads a Paperless document in this browser and stores it on the Societyer record. */
export async function pullSourceFromBrowser(
  convex: ConvexCalls,
  target: BrowserPaperless,
  args: { documentId: string; externalId: string; original?: boolean },
) {
  const paperlessId = Number(args.externalId.match(/^paperless:(\d+)$/i)?.[1]);
  if (!Number.isFinite(paperlessId) || paperlessId <= 0) throw new Error("This source document is not linked to a Paperless document id.");
  const transport = browserPaperlessTransport(target);
  // Check permission before downloading anything.
  await convex.query(api.paperless.sourcePullContext, { societyId: target.societyId, documentId: args.documentId });
  const pulled = await downloadPaperlessDocumentWith(transport, paperlessId, args.original ?? false);
  const uploadUrl: string = await convex.mutation(api.files.generateUploadUrl, { societyId: target.societyId, purpose: "document" });
  const response = await fetch(uploadUrl, {
    method: "POST",
    headers: { "Content-Type": pulled.mimeType || "application/octet-stream" },
    body: pulled.blob,
  });
  if (!response.ok) throw new Error(`Saving the file in Societyer failed (${response.status}).`);
  const { storageId } = (await response.json()) as { storageId: string };
  await convex.mutation(api.paperless.recordPulledSourceDocument, {
    societyId: target.societyId,
    documentId: args.documentId,
    storageId,
    externalId: `paperless:${paperlessId}`,
    paperlessDocumentUrl: pulled.documentUrl,
    fileName: pulled.fileName,
    mimeType: pulled.mimeType,
    fileSizeBytes: pulled.sizeBytes,
    metadata: pulled.metadata ?? undefined,
  });
  return { paperlessId, fileName: pulled.fileName, mimeType: pulled.mimeType, fileSizeBytes: pulled.sizeBytes };
}

/** Scans Paperless from this browser and stages the same review session the server builds. */
export async function runImportSessionFromBrowser(
  convex: ConvexCalls,
  target: BrowserPaperless,
  kind: PaperlessImportKind,
  args: { query?: string; maxDocuments?: number },
): Promise<Record<string, unknown> & { sessionId: string }> {
  const transport = browserPaperlessTransport(target);
  const bundles = await import("../../shared/paperless/importBundles");
  const query = bundles.paperlessImportQuery(kind, args.query);
  const docs = await listPaperlessDocumentsWith(transport, {
    query,
    maxDocuments: args.maxDocuments ?? bundles.PAPERLESS_IMPORT_DEFAULT_MAX[kind],
  });
  const draft = bundles.buildPaperlessImportSession(kind, docs, query);
  const sessionId: string = await convex.mutation(api.importSessions.createFromBundle, {
    societyId: target.societyId,
    name: draft.name,
    bundle: draft.bundle,
  });
  return { sessionId, ...draft.summary };
}
