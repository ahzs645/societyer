import { useAction, useConvex } from "convex/react";
import { api } from "@/lib/convexApi";
import { useOptionalQuery } from "./useOptionalQuery";
import {
  isPaperlessConnectionActive,
  paperlessConnectionMode,
  type PaperlessConnectionMode,
} from "../../shared/paperless/connection";
import type { PaperlessImportKind } from "../../shared/paperless/importBundles";
import {
  pullSourceFromBrowser,
  refreshSyncFromBrowser,
  runImportSessionFromBrowser,
  syncDocumentFromBrowser,
  useBrowserPaperlessToken,
  type BrowserPaperless,
} from "../lib/paperlessBrowser";

export type PaperlessConnectionRow = {
  _id: string;
  status: string;
  mode?: PaperlessConnectionMode;
  baseUrl?: string;
  credentialVaultItemId?: string;
  apiVersion?: string;
  serverVersion?: string;
  autoCreateTags: boolean;
  autoUpload: boolean;
  tagPrefix?: string;
  connectedAtISO: string;
  lastCheckedAtISO?: string;
  lastSyncAtISO?: string;
  lastError?: string;
  demo: boolean;
};

const IMPORT_ACTIONS: Record<PaperlessImportKind, "createMeetingMinutesImportSession" | "createDiscoveryImportSession" | "createTransposedImportSession" | "createBylawsHistoryImportSession"> = {
  meetingMinutes: "createMeetingMinutesImportSession",
  discovery: "createDiscoveryImportSession",
  transposed: "createTransposedImportSession",
  bylawsHistory: "createBylawsHistoryImportSession",
};

/** Whether this workspace has an active Paperless connection (false while loading). */
export function usePaperlessConnected(societyId: string | undefined, enabled = true): boolean {
  const connection = useOptionalQuery(api.paperless.listConnection, enabled && societyId ? { societyId } : "skip") as PaperlessConnectionRow | null | undefined;
  return isPaperlessConnectionActive(connection);
}

/**
 * This workspace's Paperless connection and the actions that go with it.
 * Paperless is opt-in: `active` is false (and pages show no Paperless
 * features) until an administrator connects it. In browser mode the actions
 * run in this browser with this device's token; otherwise on the server.
 */
export function usePaperless(societyId: string | undefined, options: { enabled?: boolean } = {}) {
  const enabled = options.enabled !== false && Boolean(societyId);
  const connection = useOptionalQuery(api.paperless.listConnection, enabled ? { societyId } : "skip") as PaperlessConnectionRow | null | undefined;
  const active = isPaperlessConnectionActive(connection);
  const mode = paperlessConnectionMode(connection);
  const browserMode = active && mode === "browser";
  const { token, save: saveToken } = useBrowserPaperlessToken(societyId, browserMode ? connection?.baseUrl : undefined);
  const convex = useConvex();
  const syncOnServer = useAction(api.paperless.syncDocument);
  const refreshOnServer = useAction(api.paperless.refreshSync);
  const pullOnServer = useAction(api.paperless.pullSourceDocument);
  const importMeetings = useAction(api.paperless.createMeetingMinutesImportSession);
  const importDiscovery = useAction(api.paperless.createDiscoveryImportSession);
  const importTransposed = useAction(api.paperless.createTransposedImportSession);
  const importBylaws = useAction(api.paperless.createBylawsHistoryImportSession);
  const serverImports = {
    createMeetingMinutesImportSession: importMeetings,
    createDiscoveryImportSession: importDiscovery,
    createTransposedImportSession: importTransposed,
    createBylawsHistoryImportSession: importBylaws,
  };

  const browser: BrowserPaperless | null = browserMode && societyId && connection?.baseUrl
    ? { societyId, baseUrl: connection.baseUrl, token }
    : null;

  return {
    /** undefined while loading (or when the person can't read it). */
    connection,
    loading: enabled && connection === undefined,
    active,
    mode,
    browserMode,
    /** Browser mode: whether this device has a Paperless token saved. */
    hasDeviceToken: Boolean(token),
    saveDeviceToken: saveToken,
    baseUrl: connection?.baseUrl,
    /** Browser mode: this browser's Paperless target (with this device's token, if saved). */
    browserTarget: browser,

    syncDocument(args: { documentId: string; versionId?: string }): Promise<{ status: string }> {
      if (!societyId) return Promise.reject(new Error("Choose a workspace first."));
      if (browser) return syncDocumentFromBrowser(convex, browser, args);
      return syncOnServer({ societyId, ...args });
    },
    refreshSync(sync: { _id: string; paperlessTaskId?: string }) {
      if (browser) return refreshSyncFromBrowser(convex, browser, sync);
      return refreshOnServer({ syncId: sync._id });
    },
    pullSource(args: { documentId: string; externalId: string; original?: boolean }): Promise<{ fileName: string }> {
      if (!societyId) return Promise.reject(new Error("Choose a workspace first."));
      if (browser) return pullSourceFromBrowser(convex, browser, args);
      return pullOnServer({ societyId, ...args });
    },
    runImport(kind: PaperlessImportKind, args: { query?: string; maxDocuments?: number }): Promise<Record<string, unknown> & { sessionId: string }> {
      if (!societyId) return Promise.reject(new Error("Choose a workspace first."));
      if (browser) return runImportSessionFromBrowser(convex, browser, kind, args);
      return serverImports[IMPORT_ACTIONS[kind]]({ societyId, ...args });
    },
  };
}
