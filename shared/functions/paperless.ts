/**
 * PORTABLE FUNCTIONS: the Paperless-ngx connector read/record domain.
 *
 * Only the pure `ctx.db` handlers live here. Anything that reads the live
 * runtime status (connectionStatus, upsertConnection — they call
 * `paperlessRuntimeStatus`, which reads env), gates on native file storage
 * (recordPulledSourceDocument), or pulls over the network (pullSourceDocument,
 * disconnect) stays on Convex.
 *
 * Each handler reads/writes exclusively through the portable `ctx.db` contract
 * and runs unchanged on hosted Convex, the local Dexie runtime, and the
 * convex-test oracle.
 */

import type { PaperlessConnectionLike } from "../paperless/connection";
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { requireDocumentAccess, filterDocumentLinkedRows } from "./documents";
import { getOwned, requireRolePortable, requireSocietyMembership } from "./access";
import { requirePermissionPortable } from "./permissions";

export async function tagProfilesPortable() {
  return [
    {
      scope: "Core record",
      tags: ["societyer", "category:<document category>", "local document tags"],
      usage: "Every synced document carries stable app-level context.",
    },
    {
      scope: "Governance",
      tags: ["constitution", "bylaws", "minutes", "election", "auditor"],
      usage: "Organization profile, governing documents, meetings, elections and auditor records.",
    },
    {
      scope: "Compliance",
      tags: ["filing", "filing:<kind>", "records-inspection", "pipa-training"],
      usage: "Filing evidence, retained records, inspections, and privacy training proof.",
    },
    {
      scope: "Finance and programs",
      tags: ["financial-statement", "grant-report", "grant-transaction", "volunteer-screening"],
      usage: "Financials, grants, donation evidence, and volunteer screening files.",
    },
  ];
}

export async function listConnectionPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const rows = await ctx.db
    .query<PortableDoc & PaperlessConnectionLike & { connectedAtISO: string }>("paperlessConnections")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
  return rows.sort((a: any, b: any) => b.connectedAtISO.localeCompare(a.connectedAtISO))[0] ?? null;
}

export async function recentSyncsPortable(
  ctx: PortableQueryCtx,
  { societyId, limit }: { societyId: string; limit?: number },
) {
  await requireSocietyMembership(ctx, societyId);
  const rows = await ctx.db
    .query("paperlessDocumentSyncs")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
  const visible = await filterDocumentLinkedRows(ctx, societyId, rows);
  const sorted = visible
    .sort((a: any, b: any) => b.queuedAtISO.localeCompare(a.queuedAtISO))
    .slice(0, limit ?? 20);
  return await Promise.all(
    sorted.map(async (row: any) => {
      const document = await getOwned(ctx, "documents", String(row.documentId), societyId);
      return {
        ...row,
        documentTitle: document?.title ?? row.title,
        documentCategory: document?.category,
      };
    }),
  );
}

export async function syncForDocumentPortable(ctx: PortableQueryCtx, { documentId }: { documentId: string }) {
  const document = await ctx.db.get(documentId, "documents");
  if (!document || typeof document.societyId !== "string") throw new Error("documents not found.");
  await requireSocietyMembership(ctx, document.societyId);
  await getOwned(ctx, "documents", documentId, document.societyId);
  await requireDocumentAccess(ctx, documentId);
  const rows = await ctx.db
    .query("paperlessDocumentSyncs")
    .withIndex("by_document", (q) => q.eq("documentId", documentId))
    .collect();
  return rows.sort((a: any, b: any) => b.queuedAtISO.localeCompare(a.queuedAtISO))[0] ?? null;
}

export async function sourcePullContextPortable(
  ctx: PortableQueryCtx,
  args: { societyId: string; documentId: string; actingUserId?: string },
) {
  await requireSocietyMembership(ctx, args.societyId);
  await requirePermissionPortable(ctx, args.societyId, "settings:write");
  await requireRolePortable(ctx, {
    actingUserId: args.actingUserId,
    societyId: args.societyId,
    required: "Director",
  });
  const document = await getOwned(ctx, "documents", args.documentId, args.societyId);
  await requireDocumentAccess(ctx, args.documentId, "edit");
  return { document };
}

export async function authorizeMeetingImportPortable(
  ctx: PortableQueryCtx,
  args: { societyId: string; actingUserId: string },
) {
  await requireSocietyMembership(ctx, args.societyId);
  await requirePermissionPortable(ctx, args.societyId, "settings:write");
  await requireRolePortable(ctx, {
    actingUserId: args.actingUserId,
    societyId: args.societyId,
    required: "Director",
  });
  return true;
}

export async function getSyncPortable(ctx: PortableQueryCtx, { id }: { id: string }) {
  const candidate = await ctx.db.get(id, "paperlessDocumentSyncs");
  if (!candidate || typeof candidate.societyId !== "string") throw new Error("paperlessDocumentSyncs not found.");
  await requireSocietyMembership(ctx, candidate.societyId);
  const sync = await getOwned(ctx, "paperlessDocumentSyncs", id, candidate.societyId);
  await requireDocumentAccess(ctx, String(sync.documentId));
  return sync;
}

export async function recordConnectionTestPortable(
  ctx: PortableMutationCtx,
  args: {
    societyId: string;
    ok: boolean;
    baseUrl?: string;
    apiVersion?: string;
    serverVersion?: string;
    error?: string;
    demo: boolean;
  },
) {
  await requireSocietyMembership(ctx, args.societyId);
  const society = await ctx.db.get(args.societyId, "societies");
  if (ctx.principal.kind !== "user" || ctx.principal.assurance !== "trusted-workspace" || args.demo !== true || society?.demoMode !== true) {
    throw new Error("Live Paperless test results can be recorded only by the configured server adapter. Local simulations require an explicit demo workspace.");
  }
  return recordVerifiedConnectionTestPortable(ctx, args);
}

/** Server-only helper: never register this as a public runtime mutation. */
export async function recordVerifiedConnectionTestPortable(
  ctx: PortableMutationCtx,
  args: {
    societyId: string;
    ok: boolean;
    baseUrl?: string;
    apiVersion?: string;
    serverVersion?: string;
    error?: string;
    /** The server didn't answer at all (down, or only on its local network). */
    unreachable?: boolean;
    demo: boolean;
  },
) {
  await requireSocietyMembership(ctx, args.societyId);
  const connection = await ctx.db
    .query("paperlessConnections")
    .withIndex("by_society", (q) => q.eq("societyId", args.societyId))
    .collect()
    .then((rows: any[]) => rows[0] ?? null);
  if (!connection) return null;
  await getOwned(ctx, "paperlessConnections", connection._id, args.societyId);
  await ctx.db.patch(connection._id, {
    // "unreachable" keeps the connection enabled: it works again once the server answers.
    status: args.ok ? "connected" : args.unreachable ? "unreachable" : "error",
    baseUrl: args.baseUrl,
    apiVersion: args.apiVersion,
    serverVersion: args.serverVersion,
    lastCheckedAtISO: new Date().toISOString(),
    lastError: args.error,
    demo: args.demo,
  });
  return connection._id;
}
