import { resolveWaveAccess } from "./lib/waveAccess";
// @ts-nocheck
import { authorizedAction, authorizedQuery } from "./lib/authorizedServer";
import { v } from "convex/values";
import { action, internalMutation, internalQuery, query } from "./_generated/server";
import { api, internal } from "./_generated/api";
import { waveFetchSnapshot, waveHealthCheck, waveInvoicePaymentProbe } from "./providers/waveData";
import { redactWaveDiagnostic, waveEnvironmentStatus } from "./providers/waveDiagnostics";
import { toPortableMutationCtx, toPortableQueryCtx } from "./lib/portable";
import { getOwned, requireSocietyMembership } from "../shared/functions/access";
import {
  summaryPortable,
  resourcesPortable,
  resourcePortable,
  resourceByExternalIdPortable,
  structuresPortable,
} from "../shared/functions/waveCache";

const resourceValidator = v.object({
  resourceType: v.string(),
  externalId: v.optional(v.string()),
  label: v.string(),
  secondaryLabel: v.optional(v.string()),
  typeValue: v.optional(v.string()),
  subtypeValue: v.optional(v.string()),
  status: v.optional(v.string()),
  currencyCode: v.optional(v.string()),
  amountValue: v.optional(v.string()),
  dateValue: v.optional(v.string()),
  searchText: v.string(),
  rawJson: v.string(),
});

const structureValidator = v.object({
  typeName: v.string(),
  kind: v.string(),
  fieldCount: v.number(),
  fieldsJson: v.string(),
  rawJson: v.string(),
});

export const summary = authorizedQuery("waveCache:summary", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => summaryPortable(await toPortableQueryCtx(ctx), args),
});

export const resources = authorizedQuery("waveCache:resources", query)({
  args: {
    societyId: v.id("societies"),
    resourceType: v.optional(v.string()),
    search: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  returns: v.any(),
  handler: async (ctx, args) => resourcesPortable(await toPortableQueryCtx(ctx), args),
});

export const resource = authorizedQuery("waveCache:resource", query)({
  args: { id: v.id("waveCacheResources") },
  returns: v.any(),
  handler: async (ctx, args) => resourcePortable(await toPortableQueryCtx(ctx), args),
});

export const resourceByExternalId = authorizedQuery("waveCache:resourceByExternalId", query)({
  args: {
    societyId: v.id("societies"),
    externalId: v.string(),
    resourceType: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => resourceByExternalIdPortable(await toPortableQueryCtx(ctx), args),
});

export const structures = authorizedQuery("waveCache:structures", query)({
  args: {
    societyId: v.id("societies"),
    search: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  returns: v.any(),
  handler: async (ctx, args) => structuresPortable(await toPortableQueryCtx(ctx), args),
});

export const sync = authorizedAction("waveCache:sync", action)({
  args: {
    societyId: v.id("societies"),
    connectionId: v.optional(v.id("financialConnections")),
    businessId: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, { societyId, connectionId, businessId }) => {
    await ctx.runQuery(api.users.list, { societyId });
    const connection = connectionId
      ? await ctx.runQuery(api.financialHub.getConnection, { id: connectionId })
      : await findWaveConnection(ctx, societyId);
    const society = await ctx.runQuery(api.society.getById, { id: societyId });
    const allowDemo = connection?.demo === true && society?.demoMode === true;
    // Wave is per workspace: without a connection there is nothing to sync.
    if (!connection) throw new Error("Connect Wave for this workspace first.");
    const access = allowDemo ? null : await resolveWaveAccess(ctx, { societyId, connection, requestedBusinessId: businessId ?? connection?.externalBusinessId });
    try {
      const snapshot = await waveFetchSnapshot({
        businessId: allowDemo ? connection?.externalBusinessId : access?.businessId,
        allowDemo,
        restrictToBusiness: !allowDemo,
        accessToken: access?.accessToken,
      });
      const snapshotId = await ctx.runMutation(internal.waveCache._replaceSnapshot, {
        societyId,
        connectionId: connection?._id,
        ...snapshot,
      });
      await ctx.runMutation(api.notifications.create, {
        societyId,
        kind: "general",
        severity: "success",
        title: `Cached Wave data for ${snapshot.businessName}`,
        body: `${snapshot.resources.length} resources and ${snapshot.structures.length} schema structures stored locally.`,
        linkHref: "/financials",
      });
      return {
        snapshotId,
        businessName: snapshot.businessName,
        resourceCounts: snapshot.resourceCounts,
        resourceCount: snapshot.resources.length,
        structureCount: snapshot.structures.length,
        fetchedAtISO: snapshot.fetchedAtISO,
      };
    } catch (err: any) {
      throw new Error(redactWaveDiagnostic(err?.message ?? "Wave cache refresh failed.", [
        businessId,
        connection?.externalBusinessId,
        access?.accessToken,
      ]));
    }
  },
});

export const healthCheck = authorizedAction("waveCache:healthCheck", action)({
  args: {
    societyId: v.id("societies"),
    businessId: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, { societyId, businessId }) => {
    const connection = await ctx.runQuery(internal.waveCache._waveConnection, { societyId });
    const access = await resolveWaveAccess(ctx, { societyId, connection, requestedBusinessId: businessId });
    try {
      return await waveHealthCheck({ businessId: access.businessId, restrictToBusiness: true, accessToken: access.accessToken });
    } catch (err: any) {
      const env = waveEnvironmentStatus();
      const live = access.source === "workspace" || env.some((row) => row.name === "WAVE_ACCESS_TOKEN" && row.present);
      return {
        provider: "wave",
        mode: live ? "live" : "not_configured",
        credentialSource: access.source,
        ok: false,
        status: "fail",
        checkedAtISO: new Date().toISOString(),
        env,
        steps: [
          {
            id: "health-check",
            label: "Health check",
            status: "fail",
            message: redactWaveDiagnostic(err?.message ?? "Wave health check failed.", [businessId, access.accessToken]),
          },
        ],
      };
    }
  },
});

export const invoicePaymentProbe = authorizedAction("waveCache:invoicePaymentProbe", action)({
  args: {
    societyId: v.id("societies"),
    businessId: v.optional(v.string()),
    allAccessibleBusinesses: v.optional(v.boolean()),
    maxInvoices: v.optional(v.number()),
    maxPayments: v.optional(v.number()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    if (args.allAccessibleBusinesses) throw new Error("Workspace Wave probes cannot enumerate other businesses.");
    const connection = await ctx.runQuery(internal.waveCache._waveConnection, { societyId: args.societyId });
    const access = await resolveWaveAccess(ctx, { societyId: args.societyId, connection, requestedBusinessId: args.businessId });
    try {
      return await waveInvoicePaymentProbe({ ...args, businessId: access.businessId, allAccessibleBusinesses: false, restrictToBusiness: true, accessToken: access.accessToken });
    } catch (err: any) {
      return {
        provider: "wave",
        ok: false,
        error: redactWaveDiagnostic(err?.message ?? "Wave invoice payment probe failed.", [args.businessId, access.accessToken]),
      };
    }
  },
});

export const _replaceSnapshot = internalMutation({
  args: {
    societyId: v.id("societies"),
    connectionId: v.optional(v.id("financialConnections")),
    provider: v.string(),
    businessId: v.string(),
    businessName: v.string(),
    currencyCode: v.optional(v.string()),
    fetchedAtISO: v.string(),
    resourceCounts: v.record(v.string(), v.number()),
    resources: v.array(resourceValidator),
    structures: v.array(structureValidator),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    await requireSocietyMembership(portableCtx, args.societyId);
    if (args.connectionId) {
      await getOwned(portableCtx, "financialConnections", args.connectionId, args.societyId);
    }
    const previous = await ctx.db
      .query("waveCacheSnapshots")
      .withIndex("by_society_provider", (q) => q.eq("societyId", args.societyId).eq("provider", args.provider))
      .collect();
    for (const snapshot of previous) {
      const resources = await ctx.db
        .query("waveCacheResources")
        .withIndex("by_snapshot", (q) => q.eq("snapshotId", snapshot._id))
        .collect();
      for (const row of resources) await ctx.db.delete(row._id);
      const structures = await ctx.db
        .query("waveCacheStructures")
        .withIndex("by_snapshot", (q) => q.eq("snapshotId", snapshot._id))
        .collect();
      for (const row of structures) await ctx.db.delete(row._id);
      await ctx.db.delete(snapshot._id);
    }

    const resourceTypes = Object.keys(args.resourceCounts).sort();
    const structureTypes = args.structures.map((row) => row.typeName).sort();
    const snapshotId = await ctx.db.insert("waveCacheSnapshots", {
      societyId: args.societyId,
      connectionId: args.connectionId,
      provider: args.provider,
      businessId: args.businessId,
      businessName: args.businessName,
      currencyCode: args.currencyCode,
      fetchedAtISO: args.fetchedAtISO,
      resourceCountsJson: JSON.stringify(args.resourceCounts),
      resourceTypes,
      structureTypes,
      status: "complete",
    });

    for (const row of args.resources) {
      await ctx.db.insert("waveCacheResources", {
        societyId: args.societyId,
        snapshotId,
        connectionId: args.connectionId,
        provider: args.provider,
        businessId: args.businessId,
        ...row,
        fetchedAtISO: args.fetchedAtISO,
      });
    }

    for (const row of args.structures) {
      await ctx.db.insert("waveCacheStructures", {
        societyId: args.societyId,
        snapshotId,
        connectionId: args.connectionId,
        provider: args.provider,
        businessId: args.businessId,
        ...row,
        fetchedAtISO: args.fetchedAtISO,
      });
    }

    return snapshotId;
  },
});

/**
 * The workspace's Wave connection for server-side credential lookup. Called
 * only from this module's authorized actions, after their workspace check.
 */
export const _waveConnection = internalQuery({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, { societyId }) => {
    await requireSocietyMembership(await toPortableQueryCtx(ctx), societyId);
    const rows = await ctx.db
      .query("financialConnections")
      .withIndex("by_society_provider", (q) => q.eq("societyId", societyId).eq("provider", "wave"))
      .collect();
    // A workspace's own credential first, then the connected (legacy) row.
    const row = rows.find((candidate) => candidate.credentialVaultItemId && candidate.status === "connected")
      ?? rows.find((candidate) => candidate.status === "connected")
      ?? rows[0]
      ?? null;
    return row ? { _id: row._id, externalBusinessId: row.externalBusinessId, credentialVaultItemId: row.credentialVaultItemId } : null;
  },
});

async function findWaveConnection(ctx: any, societyId: string) {
  const connections = await ctx.runQuery(api.financialHub.connections, { societyId });
  return (
    connections.find((row: any) => row.provider === "wave" && row.status === "connected") ??
    connections.find((row: any) => row.provider === "wave") ??
    null
  );
}
