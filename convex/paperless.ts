import { authorizedAction, authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { action, internalMutation, internalQuery, mutation, query } from "./lib/untypedServer";
import type { ActionCtx, MutationCtx } from "./_generated/server";
import { v } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireRole } from "./users";
import {
  deploymentPaperlessCredential,
  downloadPaperlessDocument,
  getPaperlessTask,
  listPaperlessDocuments,
  paperlessDocumentUrl,
  paperlessGateway,
  isPaperlessUnreachableMessage,
  paperlessRuntimeStatus,
  testPaperlessConnection,
  uploadDocumentToPaperless,
  type PaperlessServerCredential,
} from "./providers/paperless";
import { createDownloadUrl } from "./providers/storage";
import { assertWorkspaceNativeUploads, NATIVE_FILE_STORAGE_DISABLED_MESSAGE } from "./providers/env";
import { assertConvexOutboundUrl } from "./lib/outboundUrlPolicy";
import { toPortableQueryCtx, toPortableMutationCtx } from "./lib/portable";
import {
  tagProfilesPortable,
  listConnectionPortable,
  recentSyncsPortable,
  syncForDocumentPortable,
  sourcePullContextPortable,
  authorizeMeetingImportPortable,
  getSyncPortable,
  recordVerifiedConnectionTestPortable,
} from "../shared/functions/paperless";
import { createPortable, requireDocumentAccess } from "../shared/functions/documents";
import { assertReceiptEvidenceContentUnchanged } from "../shared/functions/receiptRetention";
import { requirePermissionPortable } from "../shared/functions/permissions";
import { requireOperatorPaperlessWorkspace, providerDeploymentEnv } from "../shared/providerWorkspaceBindings";
import { requireFunctionAction } from "../shared/functions/actionPolicy";
import { requireEnabledModule } from "./lib/moduleSettings";
import { claimStorageId, getOwned, getOwnedChild, requireSocietyMembership } from "../shared/functions/access";
import { normalizePaperlessBaseUrl, paperlessDocumentDetailsUrl } from "../shared/paperless/client";
import {
  assertBrowserPaperlessUrl,
  isPaperlessConnectionActive,
  paperlessConnectionMode,
  PAPERLESS_BROWSER_MODE_SERVER_MESSAGE,
  PAPERLESS_NOT_CONNECTED_MESSAGE,
} from "../shared/paperless/connection";
import { revokeIntegrationCredential, writeIntegrationCredentialToVault } from "./secrets";
import {
  latestVersion,
  fetchBlob,
  buildPaperlessTags,
  inferUsageTags,
  normalizeTagPrefix,
  externalIdFromDocument,
  buildPaperlessImportSession,
  paperlessImportQuery,
  PAPERLESS_IMPORT_DEFAULT_MAX,
  paperlessIdFromExternalId,
  parseJsonObject,
  tagValue,
  unique,
  type PaperlessImportKind,
} from "./paperlessHelpers";

type PaperlessConnection = Doc<"paperlessConnections">;

/** What the Societyer server may use to reach this workspace's Paperless. */
type PaperlessServerAccess =
  | { demo: true; credential?: undefined }
  | { demo: false; credential: PaperlessServerCredential };

async function enabledPaperlessSociety(ctx: ActionCtx, societyId: Id<"societies">) {
  const societies: Array<{ _id: string; demoMode?: boolean; disabledModules?: string[] }> = await ctx.runQuery(api.society.list, {});
  const society = societies.find((row) => row._id === societyId);
  if (!society || society.disabledModules?.includes("paperless")) throw new Error("Paperless is disabled for this workspace.");
  return society;
}

/**
 * Resolves the Paperless server for one workspace. Paperless is opt-in: a
 * workspace without an active connection gets nothing, and the deployment's
 * PAPERLESS_NGX_* settings apply only to a legacy server-mode row in the
 * operator-assigned workspace. A browser-mode workspace is never called from here.
 */
export async function paperlessServerAccess(ctx: ActionCtx, societyId: Id<"societies">, expectedConnectionDate?: string): Promise<PaperlessServerAccess> {
  const society = await enabledPaperlessSociety(ctx, societyId);
  if (society.demoMode === true) return { demo: true };
  const connection: PaperlessConnection | null = await ctx.runQuery(api.paperless.listConnection, { societyId });
  if (!connection || !isPaperlessConnectionActive(connection)) throw new Error(PAPERLESS_NOT_CONNECTED_MESSAGE);
  if (expectedConnectionDate !== undefined && connection.connectedAtISO !== expectedConnectionDate) throw new Error("The Paperless connection changed. Choose the document again.");
  if (paperlessConnectionMode(connection) === "browser") throw new Error(PAPERLESS_BROWSER_MODE_SERVER_MESSAGE);
  if (connection.credentialVaultItemId) {
    if (!connection.baseUrl) throw new Error("This workspace's Paperless connection has no address. Connect Paperless again.");
    const secret: { value?: string } | null = await ctx.runQuery(internal.secrets._revealForServer, {
      id: connection.credentialVaultItemId,
      societyId,
    });
    if (!secret?.value) throw new Error("This workspace's Paperless API token is missing from the access vault. Connect Paperless again.");
    return { demo: false, credential: { societyId, baseUrl: connection.baseUrl, token: secret.value, source: "workspace" } };
  }
  requireOperatorPaperlessWorkspace(societyId, providerDeploymentEnv("PAPERLESS_SOCIETY_ID"));
  return { demo: false, credential: deploymentPaperlessCredential() };
}

/** The link to a Paperless document for the workspace's own connection. */
function documentUrlForConnection(connection: PaperlessConnection | null, documentId: number): string | undefined {
  if (connection?.demo) return `demo://paperless/${documentId}`;
  if (connection && (connection.credentialVaultItemId || paperlessConnectionMode(connection) === "browser")) {
    return connection.baseUrl ? paperlessDocumentDetailsUrl(connection.baseUrl, documentId) : undefined;
  }
  try {
    return paperlessDocumentUrl(documentId);
  } catch {
    return undefined;
  }
}

async function activeConnection(ctx: MutationCtx, societyId: Id<"societies">): Promise<PaperlessConnection | null> {
  const rows = await ctx.db
    .query("paperlessConnections")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
  return rows
    .filter((row) => row.status !== "disconnected")
    .sort((a, b) => b.connectedAtISO.localeCompare(a.connectedAtISO))[0] ?? null;
}

async function requireBrowserConnection(ctx: MutationCtx, societyId: Id<"societies">): Promise<PaperlessConnection> {
  const connection = await activeConnection(ctx, societyId);
  if (!connection) throw new Error(PAPERLESS_NOT_CONNECTED_MESSAGE);
  if (paperlessConnectionMode(connection) !== "browser") {
    throw new Error("This workspace's Paperless is reached through the Societyer server.");
  }
  return connection;
}

async function authorizePaperlessAction(
  ctx: ActionCtx,
  societyId: string,
  actingUserId?: string,
) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity?.subject) throw new Error("Authentication required.");
  const actor = await ctx.runQuery(api.users.getByAuthSubject, { authSubject: identity.subject });
  if (!actor || String(actor.societyId) !== societyId) throw new Error("Society membership not found.");
  if (actingUserId && String(actor._id) !== actingUserId) {
    throw new Error("Authenticated actor does not match the current principal.");
  }
  await ctx.runQuery(api.paperless.authorizeMeetingImport, {
    societyId,
    actingUserId: actor._id,
  });
}

export const tagProfiles = authorizedQuery("paperless:tagProfiles", query)({
  args: {},
  returns: v.any(),
  handler: () => tagProfilesPortable(),
});


export const listConnection = authorizedQuery("paperless:listConnection", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => listConnectionPortable(await toPortableQueryCtx(ctx), args),
});

/** The shared archive token may upload only for someone who can create the linked record. */
export const authorizeOriginalUpload = internalQuery({
  args: { societyId: v.id("societies"), actingUserId: v.id("users") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const portable = await toPortableQueryCtx(ctx);
    await authorizeMeetingImportPortable(portable, args);
    await requirePermissionPortable(portable, args.societyId, "documents:write");
    return true;
  },
});


export const connectionStatus = authorizedQuery("paperless:connectionStatus", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, { societyId }) => {
    await requireSocietyMembership(await toPortableQueryCtx(ctx), societyId);
    const connection = await ctx.db
      .query("paperlessConnections")
      .withIndex("by_society", (q) => q.eq("societyId", societyId))
      .collect()
      .then((rows) => rows.sort((a, b) => b.connectedAtISO.localeCompare(a.connectedAtISO))[0] ?? null);
    // The deployment archive is described only to the workspace the operator assigned it to.
    const assigned = providerDeploymentEnv("PAPERLESS_SOCIETY_ID")?.trim() === String(societyId);
    const runtime = paperlessRuntimeStatus();
    return {
      connection,
      runtime: assigned
        ? { ...runtime, deploymentAssigned: true }
        : { provider: "workspace", live: false, configured: false, deploymentAssigned: false },
    };
  },
});


export const recentSyncs = authorizedQuery("paperless:recentSyncs", query)({
  args: { societyId: v.id("societies"), limit: v.optional(v.number()) },
  returns: v.any(),
  handler: async (ctx, args) => recentSyncsPortable(await toPortableQueryCtx(ctx), args),
});


export const syncForDocument = authorizedQuery("paperless:syncForDocument", query)({
  args: { documentId: v.id("documents") },
  returns: v.any(),
  handler: async (ctx, args) => syncForDocumentPortable(await toPortableQueryCtx(ctx), args),
});


export const sourcePullContext = authorizedQuery("paperless:sourcePullContext", query)({
  args: {
    societyId: v.id("societies"),
    documentId: v.id("documents"),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => sourcePullContextPortable(await toPortableQueryCtx(ctx), args),
});


export const pullSourceDocument = authorizedAction("paperless:pullSourceDocument", action)({
  args: {
    societyId: v.id("societies"),
    documentId: v.id("documents"),
    externalId: v.optional(v.string()),
    original: v.optional(v.boolean()),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    // Pulling copies the Paperless file into Convex's native storage, which the
    // "no native file storage" mode forbids. The connector still works as a
    // read-only source (list/link/open at Paperless) — it just won't cache here.
    // recordPulledSourceDocument re-checks inside its transaction.
    const storage = await ctx.runQuery(internal.workspaceStoragePolicies.effective, { societyId: args.societyId });
    if (!storage.nativeUploads) throw new Error(NATIVE_FILE_STORAGE_DISABLED_MESSAGE);
    const { document } = await ctx.runQuery(api.paperless.sourcePullContext, {
      societyId: args.societyId,
      documentId: args.documentId,
      actingUserId: args.actingUserId,
    });
    const externalId = args.externalId ?? externalIdFromDocument(document);
    const paperlessId = paperlessIdFromExternalId(externalId);
    if (!paperlessId) {
      throw new Error("This source document is not linked to a Paperless document id.");
    }

    const access = await paperlessServerAccess(ctx, args.societyId);
    const pulled = await downloadPaperlessDocument(paperlessId, args.original ?? false, access);
    const storageId = await ctx.storage.store(pulled.blob);
    await ctx.runMutation(api.paperless.recordPulledSourceDocument, {
      societyId: args.societyId,
      documentId: args.documentId,
      storageId,
      externalId: `paperless:${paperlessId}`,
      paperlessDocumentUrl: pulled.documentUrl,
      fileName: pulled.fileName,
      mimeType: pulled.mimeType,
      fileSizeBytes: pulled.sizeBytes,
      metadata: pulled.metadata,
    });

    return {
      documentId: args.documentId,
      paperlessId,
      fileName: pulled.fileName,
      mimeType: pulled.mimeType,
      fileSizeBytes: pulled.sizeBytes,
      demo: pulled.demo,
    };
  },
});


export const recordPulledSourceDocument = authorizedMutation("paperless:recordPulledSourceDocument", mutation)({
  args: {
    societyId: v.id("societies"),
    documentId: v.id("documents"),
    storageId: v.id("_storage"),
    externalId: v.string(),
    paperlessDocumentUrl: v.optional(v.string()),
    fileName: v.string(),
    mimeType: v.optional(v.string()),
    fileSizeBytes: v.optional(v.number()),
    metadata: v.optional(v.any()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    await assertWorkspaceNativeUploads(ctx.db, args.societyId);
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    const document = await getOwned(portableCtx, "documents", args.documentId, args.societyId);
    await requirePermissionPortable(portableCtx, args.societyId, "settings:write");
    await requireDocumentAccess(portableCtx, String(args.documentId), "edit");
    const existingContent = parseJsonObject(document.content);
    const content = JSON.stringify({
      ...existingContent,
      externalSystem: existingContent.externalSystem ?? "paperless",
      externalId: existingContent.externalId ?? args.externalId,
      paperlessDocumentUrl: args.paperlessDocumentUrl,
      paperlessPulledAtISO: new Date().toISOString(),
      paperlessMetadata: args.metadata,
    });
    await assertReceiptEvidenceContentUnchanged(portableCtx, document, { ...args, content });
    await claimStorageId(portableCtx, args.storageId, args.societyId);
    await ctx.db.patch(args.documentId, {
      storageId: args.storageId,
      fileName: args.fileName,
      mimeType: args.mimeType,
      fileSizeBytes: args.fileSizeBytes,
      content,
      tags: unique([
        ...(document.tags ?? []),
        "paperless-import",
        "paperless-pulled",
        tagValue(args.externalId),
      ]),
    });
  },
});


async function runServerImportSession(
  ctx: ActionCtx,
  kind: PaperlessImportKind,
  args: { societyId: Id<"societies">; query?: string; maxDocuments?: number; actingUserId?: Id<"users"> },
) {
  await authorizePaperlessAction(ctx, args.societyId, args.actingUserId);
  const access = await paperlessServerAccess(ctx, args.societyId);
  const query = paperlessImportQuery(kind, args.query);
  const docs = await listPaperlessDocuments({
    ...access,
    query,
    maxDocuments: args.maxDocuments ?? PAPERLESS_IMPORT_DEFAULT_MAX[kind],
  });
  const draft = buildPaperlessImportSession(kind, docs, query);
  const sessionId = await ctx.runMutation(api.importSessions.createFromBundle, {
    societyId: args.societyId,
    name: draft.name,
    bundle: draft.bundle,
  });
  return { sessionId, ...draft.summary };
}

const importSessionArgs = {
  societyId: v.id("societies"),
  query: v.optional(v.string()),
  maxDocuments: v.optional(v.number()),
  actingUserId: v.optional(v.id("users")),
};

type ImportSessionArgs = { societyId: Id<"societies">; query?: string; maxDocuments?: number; actingUserId?: Id<"users"> };

export const createMeetingMinutesImportSession = authorizedAction("paperless:createMeetingMinutesImportSession", action)({
  args: importSessionArgs,
  returns: v.any(),
  handler: (ctx: ActionCtx, args: ImportSessionArgs) => runServerImportSession(ctx, "meetingMinutes", args),
});


export const createDiscoveryImportSession = authorizedAction("paperless:createDiscoveryImportSession", action)({
  args: importSessionArgs,
  returns: v.any(),
  handler: (ctx: ActionCtx, args: ImportSessionArgs) => runServerImportSession(ctx, "discovery", args),
});


export const createTransposedImportSession = authorizedAction("paperless:createTransposedImportSession", action)({
  args: importSessionArgs,
  returns: v.any(),
  handler: (ctx: ActionCtx, args: ImportSessionArgs) => runServerImportSession(ctx, "transposed", args),
});


export const createBylawsHistoryImportSession = authorizedAction("paperless:createBylawsHistoryImportSession", action)({
  args: importSessionArgs,
  returns: v.any(),
  handler: (ctx: ActionCtx, args: ImportSessionArgs) => runServerImportSession(ctx, "bylawsHistory", args),
});


export const authorizeMeetingImport = authorizedQuery("paperless:authorizeMeetingImport", query)({
  args: {
    societyId: v.id("societies"),
    actingUserId: v.id("users"),
  },
  returns: v.any(),
  handler: async (ctx, args) => authorizeMeetingImportPortable(await toPortableQueryCtx(ctx), args),
});


export const getSync = authorizedQuery("paperless:getSync", query)({
  args: { id: v.id("paperlessDocumentSyncs") },
  returns: v.any(),
  handler: async (ctx, args) => getSyncPortable(await toPortableQueryCtx(ctx), args),
});


/**
 * Saves tagging settings. On a workspace with no connection yet it enables the
 * deployment's archive, which works only in the operator-assigned workspace
 * (PAPERLESS_SOCIETY_ID); `connect` sets up a workspace's own Paperless.
 */
export const upsertConnection = authorizedMutation("paperless:upsertConnection", mutation)({
  args: {
    societyId: v.id("societies"),
    autoCreateTags: v.boolean(),
    autoUpload: v.boolean(),
    tagPrefix: v.optional(v.string()),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    await requireSocietyMembership(await toPortableMutationCtx(ctx), args.societyId);
    await requireRole(ctx, {
      actingUserId: args.actingUserId,
      societyId: args.societyId,
      required: "Admin",
    });

    const existing = await ctx.db
      .query("paperlessConnections")
      .withIndex("by_society", (q) => q.eq("societyId", args.societyId))
      .collect()
      .then((rows) => rows[0] ?? null);
    const society = await ctx.db.get(args.societyId);
    if (!society || society.disabledModules?.includes("paperless")) throw new Error("Paperless is disabled for this workspace.");
    if (args.autoUpload) throw new Error("Automatic Paperless uploads are not available. Save the connection and sync document versions manually.");
    // A workspace's own connection keeps its address, mode and token; only tagging changes here.
    if (existing && (existing.credentialVaultItemId || paperlessConnectionMode(existing) === "browser")) {
      await ctx.db.patch(existing._id, {
        autoCreateTags: args.autoCreateTags,
        autoUpload: false,
        tagPrefix: normalizeTagPrefix(args.tagPrefix),
      });
      return existing._id;
    }
    const runtime = paperlessRuntimeStatus();
    const demo = society.demoMode === true;
    if (!demo) requireOperatorPaperlessWorkspace(args.societyId, providerDeploymentEnv("PAPERLESS_SOCIETY_ID"));
    if (!runtime.live && !demo) throw new Error("Paperless connection requires PAPERLESS_NGX_URL and PAPERLESS_NGX_TOKEN.");
    const patch = {
      status: demo ? "connected" : "configured",
      baseUrl: runtime.baseUrl,
      autoCreateTags: args.autoCreateTags,
      autoUpload: args.autoUpload,
      tagPrefix: normalizeTagPrefix(args.tagPrefix),
      connectedAtISO: new Date().toISOString(),
      lastError: undefined,
      demo,
    };

    if (existing) {
      await ctx.db.patch(existing._id, patch);
      return existing._id;
    }

    return await ctx.db.insert("paperlessConnections", {
      societyId: args.societyId,
      ...patch,
    });
  },
});


type ConnectArgs = {
  societyId: Id<"societies">;
  mode: "server" | "browser";
  baseUrl: string;
  token?: string;
  autoCreateTags: boolean;
  tagPrefix?: string;
  actingUserId?: Id<"users">;
};

/**
 * Connects this workspace's own Paperless. Server mode stores the API token in
 * the access vault (never on the connection row, never returned). Browser mode
 * stores no token: each person keeps their own on their device.
 */
export const connect = authorizedMutation("paperless:connect", mutation)({
  args: {
    societyId: v.id("societies"),
    mode: v.union(v.literal("server"), v.literal("browser")),
    baseUrl: v.string(),
    token: v.optional(v.string()),
    autoCreateTags: v.boolean(),
    tagPrefix: v.optional(v.string()),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.id("paperlessConnections"),
  handler: async (ctx: MutationCtx, args: ConnectArgs): Promise<Id<"paperlessConnections">> => {
    await requireSocietyMembership(await toPortableMutationCtx(ctx), args.societyId);
    const { user } = await requireRole(ctx, { actingUserId: args.actingUserId, societyId: args.societyId, required: "Admin" });
    const society = await ctx.db.get(args.societyId);
    if (!society || society.disabledModules?.includes("paperless")) throw new Error("Paperless is disabled for this workspace.");
    const baseUrl = normalizePaperlessBaseUrl(args.baseUrl);
    if (args.mode === "server") {
      try {
        assertConvexOutboundUrl(baseUrl, { source: "tenant", operation: "paperless" });
      } catch {
        throw new Error("The Societyer server can only reach Paperless at a public HTTPS address. If Paperless is only on your own network, choose “From staff browsers”.");
      }
    } else {
      assertBrowserPaperlessUrl(baseUrl);
      if (args.token?.trim()) throw new Error("In browser mode each person keeps their own Paperless token on their device. It isn't sent to Societyer.");
    }

    const existing = await ctx.db
      .query("paperlessConnections")
      .withIndex("by_society", (q) => q.eq("societyId", args.societyId))
      .collect()
      .then((rows) => rows[0] ?? null);

    let credentialVaultItemId: Id<"secretVaultItems"> | undefined;
    if (args.mode === "server") {
      const token = args.token?.trim();
      // A saved token is only reused for the same address; it is never sent to a new host.
      const keepsToken = !token && existing?.credentialVaultItemId && existing.baseUrl === baseUrl && paperlessConnectionMode(existing) === "server";
      if (keepsToken) {
        credentialVaultItemId = existing.credentialVaultItemId;
      } else {
        // An operator may stage the initial token for an admin to claim into this workspace's vault.
        const vaultToken = token || paperlessGateway(args.societyId, baseUrl)?.setupToken;
        if (!vaultToken) throw new Error("Enter the Paperless API token.");
        credentialVaultItemId = await writeIntegrationCredentialToVault(ctx, {
          societyId: args.societyId,
          actingUserId: args.actingUserId,
          existingVaultItemId: existing?.credentialVaultItemId,
          name: "Paperless-ngx API token",
          service: "Paperless-ngx",
          value: vaultToken,
          accessUrl: baseUrl,
        });
      }
    } else if (existing?.credentialVaultItemId) {
      await revokeIntegrationCredential(ctx, {
        societyId: args.societyId,
        vaultItemId: existing.credentialVaultItemId,
        actorName: user?.displayName ?? "You",
      });
    }

    const patch = {
      mode: args.mode,
      baseUrl,
      credentialVaultItemId,
      status: "configured",
      apiVersion: undefined,
      serverVersion: undefined,
      autoCreateTags: args.autoCreateTags,
      autoUpload: false,
      tagPrefix: normalizeTagPrefix(args.tagPrefix),
      connectedAtISO: new Date().toISOString(),
      lastCheckedAtISO: undefined,
      lastError: undefined,
      demo: society.demoMode === true,
    };
    if (existing) {
      await ctx.db.patch(existing._id, patch);
      return existing._id;
    }
    return await ctx.db.insert("paperlessConnections", { societyId: args.societyId, ...patch });
  },
});


export const disconnect = authorizedMutation("paperless:disconnect", mutation)({
  args: {
    societyId: v.id("societies"),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    await requireSocietyMembership(await toPortableMutationCtx(ctx), args.societyId);
    await requireRole(ctx, {
      actingUserId: args.actingUserId,
      societyId: args.societyId,
      required: "Admin",
    });
    const rows = await ctx.db
      .query("paperlessConnections")
      .withIndex("by_society", (q) => q.eq("societyId", args.societyId))
      .collect();
    await Promise.all(rows.map((row) => ctx.db.patch(row._id, { status: "disconnected" })));
  },
});


export const testConnection = authorizedAction("paperless:testConnection", action)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, { societyId }) => {
    await ctx.runQuery(api.paperless.listConnection, { societyId });
    const result = await testPaperlessConnection(await paperlessServerAccess(ctx, societyId));
    await ctx.runMutation(internal.paperless.recordConnectionTest, {
      societyId,
      ok: result.ok,
      baseUrl: result.baseUrl,
      apiVersion: result.apiVersion,
      serverVersion: result.serverVersion,
      error: result.error,
      unreachable: !result.ok && isPaperlessUnreachableMessage(result.error),
      demo: result.demo,
    });
    return result;
  },
});


export const recordConnectionTest = internalMutation({
  args: {
    societyId: v.id("societies"),
    ok: v.boolean(),
    baseUrl: v.optional(v.string()),
    apiVersion: v.optional(v.string()),
    serverVersion: v.optional(v.string()),
    error: v.optional(v.string()),
    unreachable: v.optional(v.boolean()),
    demo: v.boolean(),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireFunctionAction(portableCtx, "paperless:testConnection", "action", { societyId: args.societyId });
    return recordVerifiedConnectionTestPortable(portableCtx, args);
  },
});


type BrowserConnectionTestArgs = {
  societyId: Id<"societies">;
  ok: boolean;
  apiVersion?: string;
  serverVersion?: string;
  error?: string;
  unreachable?: boolean;
};

/**
 * Browser mode: a staff browser on the office network reports its own check.
 * It only describes the connection (status, version); it grants nothing.
 */
export const recordBrowserConnectionTest = authorizedMutation("paperless:recordBrowserConnectionTest", mutation)({
  args: {
    societyId: v.id("societies"),
    ok: v.boolean(),
    apiVersion: v.optional(v.string()),
    serverVersion: v.optional(v.string()),
    error: v.optional(v.string()),
    unreachable: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: BrowserConnectionTestArgs): Promise<null> => {
    await requireSocietyMembership(await toPortableMutationCtx(ctx), args.societyId);
    await requireEnabledModule(ctx, args.societyId, "paperless");
    const connection = await requireBrowserConnection(ctx, args.societyId);
    await ctx.db.patch(connection._id, {
      // "unreachable" keeps the connection enabled: it works again from the office network.
      status: args.ok ? "connected" : args.unreachable ? "unreachable" : "error",
      apiVersion: args.apiVersion?.slice(0, 40),
      serverVersion: args.serverVersion?.slice(0, 40),
      lastCheckedAtISO: new Date().toISOString(),
      lastError: args.ok ? undefined : (args.error ?? "Paperless-ngx connection failed.").slice(0, 500),
    });
    return null;
  },
});


export const syncContext = authorizedQuery("paperless:syncContext", query)({
  args: {
    societyId: v.id("societies"),
    documentId: v.id("documents"),
    versionId: v.optional(v.id("documentVersions")),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableQueryCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    await requireRole(ctx, {
      actingUserId: args.actingUserId,
      societyId: args.societyId,
      required: "Director",
    });
    const document = await getOwned(portableCtx, "documents", args.documentId, args.societyId);
    await requireDocumentAccess(portableCtx, String(args.documentId), "edit");
    await requireDocumentAccess(portableCtx, String(args.documentId), "download");
    const connection = await ctx.db
      .query("paperlessConnections")
      .withIndex("by_society", (q) => q.eq("societyId", args.societyId))
      .collect()
      .then((rows) =>
        rows
          .filter((row) => row.status !== "disconnected")
          .sort((a, b) => b.connectedAtISO.localeCompare(a.connectedAtISO))[0] ?? null,
      );
    if (!connection) {
      throw new Error("Connect Paperless-ngx before syncing documents.");
    }

    const version = args.versionId
      ? await getOwnedChild(portableCtx, "documentVersions", args.versionId, "documents", "documentId", args.societyId)
      : await latestVersion(ctx, args.documentId);
    if (version && version.documentId !== args.documentId) {
      throw new Error("Version does not belong to this document.");
    }

    const usageTags = await inferUsageTags(ctx, document);
    const tags = buildPaperlessTags({
      document,
      connection,
      usageTags,
    });

    return {
      connection,
      document,
      version,
      tags,
      source: version
        ? {
            kind: "version",
            provider: version.storageProvider,
            key: version.storageKey,
            fileName: version.fileName,
            mimeType: version.mimeType,
          }
        : document.storageId
          ? {
              kind: "convex",
              storageId: document.storageId,
              fileName: document.fileName ?? `${document.title}.pdf`,
              mimeType: document.mimeType,
            }
          : null,
    };
  },
});


export const syncDocument = authorizedAction("paperless:syncDocument", action)({
  args: {
    societyId: v.id("societies"),
    documentId: v.id("documents"),
    versionId: v.optional(v.id("documentVersions")),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const access = await paperlessServerAccess(ctx, args.societyId);
    const demo = access.demo;
    const syncCtx = await ctx.runQuery(api.paperless.syncContext, args);
    if (!syncCtx.source) {
      throw new Error("This document has no stored file or version to send to Paperless-ngx.");
    }

    const fileName = syncCtx.source.fileName ?? syncCtx.document.fileName ?? `${syncCtx.document.title}.pdf`;
    const title = syncCtx.document.title;
    let blob: Blob | null = null;

    if (syncCtx.source.kind === "version") {
      if (syncCtx.source.provider === "demo") {
        if (!demo) throw new Error("Simulated document versions cannot be uploaded to a live Paperless archive.");
        blob = new Blob([`Demo Paperless document for ${title}`], {
          type: syncCtx.source.mimeType ?? "text/plain",
        });
      } else if (syncCtx.source.provider === "local-filesystem") {
        throw new Error("Paperless-ngx sync is unavailable for Electron local filesystem documents.");
      } else if (syncCtx.source.provider === "local") {
        throw new Error("Paperless-ngx sync is unavailable for API-local generated documents.");
      } else if (syncCtx.source.provider !== "rustfs" && syncCtx.source.provider !== "r2") {
        throw new Error(`Paperless-ngx sync does not support ${syncCtx.source.provider} document versions.`);
      } else {
        const url = await createDownloadUrl({
          provider: syncCtx.source.provider,
          key: syncCtx.source.key,
        });
        blob = await fetchBlob(url);
      }
    } else if (syncCtx.source.kind === "convex") {
      const url = await ctx.runQuery(api.files.getUrl, {
        storageId: syncCtx.source.storageId as Id<"_storage">,
      });
      if (!url) throw new Error("The stored file is no longer available.");
      blob = await fetchBlob(url);
    }

    if (!blob) throw new Error("The stored file could not be prepared for Paperless-ngx.");

    try {
      const result = await uploadDocumentToPaperless({
        ...access,
        blob,
        fileName,
        title,
        createdISO: syncCtx.document.createdAtISO,
        tags: syncCtx.tags,
        autoCreateTags: syncCtx.connection.autoCreateTags,
      });
      const status = result.documentId ? "complete" : "queued";
      await ctx.runMutation(internal.paperless.recordSyncResult, {
        societyId: args.societyId,
        documentId: args.documentId,
        versionId: args.versionId ?? syncCtx.version?._id,
        connectionId: syncCtx.connection._id,
        status,
        paperlessTaskId: result.taskId,
        paperlessDocumentId: result.documentId,
        paperlessDocumentUrl: result.documentUrl,
        title,
        fileName,
        tags: syncCtx.tags,
      });
      return { ...result, status, tags: syncCtx.tags };
    } catch (error: any) {
      await ctx.runMutation(internal.paperless.recordSyncResult, {
        societyId: args.societyId,
        documentId: args.documentId,
        versionId: args.versionId ?? syncCtx.version?._id,
        connectionId: syncCtx.connection._id,
        status: "failed",
        title,
        fileName,
        tags: syncCtx.tags,
        lastError: error?.message ?? "Paperless-ngx sync failed.",
      });
      throw error;
    }
  },
});


export const refreshSync = authorizedAction("paperless:refreshSync", action)({
  args: { syncId: v.id("paperlessDocumentSyncs") },
  returns: v.any(),
  handler: async (ctx, { syncId }) => {
    const sync = await ctx.runQuery(api.paperless.getSync, { id: syncId });
    if (!sync?.paperlessTaskId) return null;
    const task = await getPaperlessTask(sync.paperlessTaskId, await paperlessServerAccess(ctx, sync.societyId));
    await ctx.runMutation(internal.paperless.recordSyncRefresh, {
      syncId,
      status: task.status,
      paperlessDocumentId: task.documentId,
      paperlessDocumentUrl: task.documentUrl,
      lastError: task.status === "failed" ? "Paperless-ngx reported a failed consumer task." : undefined,
    });
    return task;
  },
});


type SyncRecordArgs = {
  societyId: Id<"societies">;
  documentId: Id<"documents">;
  versionId?: Id<"documentVersions">;
  connectionId?: Id<"paperlessConnections">;
  status: string;
  paperlessTaskId?: string;
  paperlessDocumentId?: number;
  paperlessDocumentUrl?: string;
  title: string;
  fileName?: string;
  tags: string[];
  lastError?: string;
};

/** Upserts a document's sync row after its policy checks have run. */
async function writeSyncResult(ctx: MutationCtx, args: SyncRecordArgs, connection: PaperlessConnection | null) {
  const portableCtx = await toPortableMutationCtx(ctx);
  await requireEnabledModule(ctx, args.societyId, "paperless");
  await requireSocietyMembership(portableCtx, args.societyId);
  await getOwned(portableCtx, "documents", args.documentId, args.societyId);
  await requireDocumentAccess(portableCtx, String(args.documentId), "edit");
  if (args.versionId) {
    await getOwnedChild(portableCtx, "documentVersions", args.versionId, "documents", "documentId", args.societyId);
  }
  if (args.connectionId) await getOwned(portableCtx, "paperlessConnections", args.connectionId, args.societyId);
  const existingRows = await ctx.db
    .query("paperlessDocumentSyncs")
    .withIndex("by_document", (q) => q.eq("documentId", args.documentId))
    .collect();
  const existing =
    existingRows.find((row) => row.versionId === args.versionId) ??
    (args.versionId ? null : existingRows[0]);
  const now = new Date().toISOString();
  const payload = {
    societyId: args.societyId,
    documentId: args.documentId,
    versionId: args.versionId,
    connectionId: args.connectionId,
    status: args.status,
    paperlessTaskId: args.paperlessTaskId,
    paperlessDocumentId: args.paperlessDocumentId,
    paperlessDocumentUrl:
      args.paperlessDocumentUrl ??
      (args.paperlessDocumentId ? documentUrlForConnection(connection, args.paperlessDocumentId) : undefined),
    title: args.title,
    fileName: args.fileName,
    tags: args.tags,
    queuedAtISO: now,
    completedAtISO: args.status === "complete" ? now : undefined,
    lastCheckedAtISO: args.status === "failed" ? now : undefined,
    lastError: args.lastError,
  };

  if (existing) {
    await ctx.db.patch(existing._id, payload);
  } else {
    await ctx.db.insert("paperlessDocumentSyncs", payload);
  }

  if (args.connectionId) {
    await ctx.db.patch(args.connectionId, {
      lastSyncAtISO: now,
      lastError: args.lastError,
    });
  }
}

export const recordSyncResult = internalMutation({
  args: {
    societyId: v.id("societies"),
    documentId: v.id("documents"),
    versionId: v.optional(v.id("documentVersions")),
    connectionId: v.optional(v.id("paperlessConnections")),
    status: v.string(),
    paperlessTaskId: v.optional(v.string()),
    paperlessDocumentId: v.optional(v.number()),
    paperlessDocumentUrl: v.optional(v.string()),
    title: v.string(),
    fileName: v.optional(v.string()),
    tags: v.array(v.string()),
    lastError: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx: MutationCtx, args: SyncRecordArgs) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireFunctionAction(portableCtx, "paperless:syncDocument", "action", { societyId: args.societyId, documentId: args.documentId, versionId: args.versionId });
    const connection = args.connectionId ? await ctx.db.get(args.connectionId) : null;
    await writeSyncResult(ctx, args, connection);
  },
});


const BROWSER_SYNC_STATUSES = ["queued", "processing", "complete", "failed"] as const;
const browserSyncStatus = v.union(v.literal("queued"), v.literal("processing"), v.literal("complete"), v.literal("failed"));

type BrowserSyncResultArgs = {
  societyId: Id<"societies">;
  documentId: Id<"documents">;
  versionId?: Id<"documentVersions">;
  status: (typeof BROWSER_SYNC_STATUSES)[number];
  paperlessTaskId?: string;
  paperlessDocumentId?: number;
  lastError?: string;
  actingUserId?: Id<"users">;
};

/**
 * Browser mode: records a document the browser sent to Paperless. Tags, title
 * and file name come from the server's own sync context, and the Paperless
 * link from the connection's address, never from the request.
 */
export const recordBrowserSyncResult = authorizedMutation("paperless:recordBrowserSyncResult", mutation)({
  args: {
    societyId: v.id("societies"),
    documentId: v.id("documents"),
    versionId: v.optional(v.id("documentVersions")),
    status: browserSyncStatus,
    paperlessTaskId: v.optional(v.string()),
    paperlessDocumentId: v.optional(v.number()),
    lastError: v.optional(v.string()),
    actingUserId: v.optional(v.id("users")),
  },
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: BrowserSyncResultArgs): Promise<null> => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    await requireRole(ctx, { actingUserId: args.actingUserId, societyId: args.societyId, required: "Director" });
    const connection = await requireBrowserConnection(ctx, args.societyId);
    const document = await getOwned(portableCtx, "documents", args.documentId, args.societyId);
    await requireDocumentAccess(portableCtx, String(args.documentId), "download");
    const version = args.versionId
      ? await getOwnedChild(portableCtx, "documentVersions", args.versionId, "documents", "documentId", args.societyId)
      : await latestVersion(ctx, args.documentId);
    const tags = buildPaperlessTags({ document, connection, usageTags: await inferUsageTags(ctx, document) });
    const fileName = version?.fileName ?? document.fileName ?? `${document.title}.pdf`;
    await writeSyncResult(ctx, {
      societyId: args.societyId,
      documentId: args.documentId,
      versionId: version?._id as Id<"documentVersions"> | undefined,
      connectionId: connection._id,
      status: args.status,
      paperlessTaskId: args.paperlessTaskId?.slice(0, 200),
      paperlessDocumentId: args.paperlessDocumentId,
      title: document.title,
      fileName,
      tags,
      lastError: args.lastError?.slice(0, 500),
    }, connection);
    return null;
  },
});


type SyncRefreshArgs = {
  syncId: Id<"paperlessDocumentSyncs">;
  status: string;
  paperlessDocumentId?: number;
  paperlessDocumentUrl?: string;
  lastError?: string;
};

async function writeSyncRefresh(ctx: MutationCtx, args: SyncRefreshArgs, connection: PaperlessConnection | null) {
  const portableCtx = await toPortableMutationCtx(ctx);
  const candidate = await ctx.db.get(args.syncId);
  if (!candidate || typeof candidate.societyId !== "string") throw new Error("paperlessDocumentSyncs not found.");
  await requireEnabledModule(ctx, candidate.societyId, "paperless");
  await requireDocumentAccess(portableCtx, String(candidate.documentId), "edit");
  await requireSocietyMembership(portableCtx, candidate.societyId);
  await getOwned(portableCtx, "paperlessDocumentSyncs", args.syncId, candidate.societyId);
  const now = new Date().toISOString();
  await ctx.db.patch(args.syncId, {
    status: args.status,
    paperlessDocumentId: args.paperlessDocumentId,
    paperlessDocumentUrl:
      args.paperlessDocumentUrl ??
      (args.paperlessDocumentId ? documentUrlForConnection(connection, args.paperlessDocumentId) : undefined),
    completedAtISO: args.status === "complete" ? now : undefined,
    lastCheckedAtISO: now,
    lastError: args.lastError,
  });
}

export const recordSyncRefresh = internalMutation({
  args: {
    syncId: v.id("paperlessDocumentSyncs"),
    status: v.string(),
    paperlessDocumentId: v.optional(v.number()),
    paperlessDocumentUrl: v.optional(v.string()),
    lastError: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx: MutationCtx, args: SyncRefreshArgs) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    const candidate = await ctx.db.get(args.syncId);
    if (!candidate || typeof candidate.societyId !== "string") throw new Error("paperlessDocumentSyncs not found.");
    await requireFunctionAction(portableCtx, "paperless:refreshSync", "action", { syncId: args.syncId });
    const connection = candidate.connectionId ? await ctx.db.get(candidate.connectionId) : null;
    await writeSyncRefresh(ctx, args, connection);
  },
});


type BrowserSyncRefreshArgs = {
  syncId: Id<"paperlessDocumentSyncs">;
  status: (typeof BROWSER_SYNC_STATUSES)[number];
  paperlessDocumentId?: number;
  lastError?: string;
};

/** Browser mode: records the Paperless task status the browser read. The link comes from the connection. */
export const recordBrowserSyncRefresh = authorizedMutation("paperless:recordBrowserSyncRefresh", mutation)({
  args: {
    syncId: v.id("paperlessDocumentSyncs"),
    status: browserSyncStatus,
    paperlessDocumentId: v.optional(v.number()),
    lastError: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx: MutationCtx, args: BrowserSyncRefreshArgs): Promise<null> => {
    const sync = await ctx.db.get(args.syncId);
    if (!sync) throw new Error("paperlessDocumentSyncs not found.");
    const connection = await requireBrowserConnection(ctx, sync.societyId);
    await writeSyncRefresh(ctx, {
      syncId: args.syncId,
      status: args.status,
      paperlessDocumentId: args.paperlessDocumentId,
      lastError: args.lastError?.slice(0, 500),
    }, connection);
    return null;
  },
});

/** Only the server picker can attest to metadata fetched with the workspace token. */
export const recordPickerLink = internalMutation({
  args: {
    societyId: v.id("societies"), actingUserId: v.id("users"), connectionDate: v.string(),
    id: v.number(), title: v.string(), fileName: v.string(), mimeType: v.optional(v.string()), url: v.string(),
    fields: v.object({
      category: v.string(), title: v.optional(v.string()), tags: v.array(v.string()),
      retentionYears: v.optional(v.number()), committeeId: v.optional(v.id("committees")), librarySection: v.optional(v.string()),
      meetingId: v.optional(v.id("meetings")), agendaItemId: v.optional(v.id("agendaItems")),
    }),
  },
  handler: async (ctx: MutationCtx, args: {
    societyId: Id<"societies">; actingUserId: Id<"users">; connectionDate: string;
    id: number; title: string; fileName: string; mimeType?: string; url: string;
    fields: { category: string; title?: string; tags: string[]; retentionYears?: number; committeeId?: Id<"committees">; librarySection?: string; meetingId?: Id<"meetings">; agendaItemId?: Id<"agendaItems"> };
  }) => {
    const portable = await toPortableMutationCtx(ctx);
    await authorizeMeetingImportPortable(portable, args);
    return createPortable(portable, {
      ...args.fields, societyId: args.societyId, title: args.fields.title || args.title, url: args.url,
      fileName: args.fileName, mimeType: args.mimeType, paperlessSelection: { id: args.id, connectionDate: args.connectionDate },
    }, true);
  },
});
