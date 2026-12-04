import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { assertApiPlatformServiceToken, serviceTokenValidator } from "./lib/serviceAuth";
import { requireRole } from "./users";
import { toPortableQueryCtx, toPortableMutationCtx } from "./lib/portable";
import {
  listClientsPortable,
  createClientPortable,
  updateClientPortable,
  listTokensPortable,
  listPluginInstallationsPortable,
  listIntegrationCatalogPortable,
  installIntegrationPortable,
  updateIntegrationHealthPortable,
  upsertPluginInstallationPortable,
  listIntegrationSyncStatesPortable,
} from "../shared/functions/apiPlatform";
import { hasPermission, listPermissionsForRole, requirePermissionPortable } from "../shared/functions/permissions";
import { isActiveMembership } from "../shared/functions/access";
import { bootstrapUserIdentityPortable, migrateUserToClerkPortable } from "../shared/functions/users";
import { assertConvexOutboundUrl } from "./lib/outboundUrlPolicy";
import { betterAuthIssuer } from "./lib/authIdentity";
import { matchesAuthBinding, normalizeAuthIssuer } from "../shared/functions/identity";
import {
  getOwned,
  requireSocietyMembership,
} from "../shared/functions/access";
import { isDeletionPending } from "../shared/workspaceDeletionLock";
import { financeAccessEnded } from "../shared/financeAccessWindow";

const idString = v.string();

const apiClientReturn = v.object({
  _id: v.id("apiClients"),
  _creationTime: v.number(),
  societyId: v.id("societies"),
  name: v.string(),
  description: v.optional(v.string()),
  kind: v.string(),
  status: v.string(),
  createdByUserId: v.optional(v.id("users")),
  createdAtISO: v.string(),
  updatedAtISO: v.string(),
});

const apiTokenPublicReturn = v.object({
  _id: v.id("apiTokens"),
  _creationTime: v.number(),
  societyId: v.id("societies"),
  clientId: v.id("apiClients"),
  name: v.string(),
  tokenStart: v.string(),
  scopes: v.array(v.string()),
  status: v.string(),
  expiresAtISO: v.optional(v.string()),
  createdByUserId: v.optional(v.id("users")),
  createdAtISO: v.string(),
  lastUsedAtISO: v.optional(v.string()),
  revokedAtISO: v.optional(v.string()),
});

const pluginInstallationReturn = v.object({
  _id: v.id("pluginInstallations"),
  _creationTime: v.number(),
  societyId: v.id("societies"),
  clientId: v.optional(v.id("apiClients")),
  name: v.string(),
  slug: v.string(),
  status: v.string(),
  capabilities: v.array(v.string()),
  configJson: v.optional(v.string()),
  installedByUserId: v.optional(v.id("users")),
  createdAtISO: v.string(),
  updatedAtISO: v.string(),
});

const webhookSubscriptionReturn = v.object({
  _id: v.id("webhookSubscriptions"),
  _creationTime: v.number(),
  societyId: v.id("societies"),
  clientId: v.optional(v.id("apiClients")),
  pluginInstallationId: v.optional(v.id("pluginInstallations")),
  name: v.string(),
  targetUrl: v.string(),
  eventTypes: v.array(v.string()),
  hasSecret: v.boolean(),
  status: v.string(),
  createdByUserId: v.optional(v.id("users")),
  createdAtISO: v.string(),
  updatedAtISO: v.string(),
});

const webhookSubscriptionPrivateReturn = webhookSubscriptionReturn.extend({
  secretEncrypted: v.string(),
});

const webhookDeliveryReturn = v.object({
  _id: v.id("webhookDeliveries"),
  _creationTime: v.number(),
  societyId: v.id("societies"),
  subscriptionId: v.id("webhookSubscriptions"),
  eventId: v.string(),
  eventType: v.string(),
  payloadJson: v.string(),
  status: v.string(),
  attempts: v.number(),
  attemptHistoryJson: v.optional(v.string()),
  nextAttemptAtISO: v.optional(v.string()),
  lastAttemptAtISO: v.optional(v.string()),
  lastStatusCode: v.optional(v.number()),
  lastError: v.optional(v.string()),
  createdAtISO: v.string(),
  deliveredAtISO: v.optional(v.string()),
});

const integrationSyncStateReturn = v.object({
  _id: v.id("integrationSyncStates"),
  _creationTime: v.number(),
  societyId: v.id("societies"),
  pluginInstallationId: v.optional(v.id("pluginInstallations")),
  provider: v.string(),
  resourceType: v.string(),
  resourceId: v.optional(v.string()),
  externalResourceId: v.optional(v.string()),
  syncToken: v.optional(v.string()),
  deltaLink: v.optional(v.string()),
  webhookChannelId: v.optional(v.string()),
  webhookSubscriptionId: v.optional(v.string()),
  webhookResourceId: v.optional(v.string()),
  webhookExpiresAtISO: v.optional(v.string()),
  lastFullSyncAtISO: v.optional(v.string()),
  lastIncrementalSyncAtISO: v.optional(v.string()),
  lastWebhookAtISO: v.optional(v.string()),
  status: v.string(),
  lastError: v.optional(v.string()),
  metadataJson: v.optional(v.string()),
  createdAtISO: v.string(),
  updatedAtISO: v.string(),
});

const integrationManifestReturn = v.object({
  slug: v.string(),
  name: v.string(),
  kind: v.string(),
  category: v.string(),
  summary: v.string(),
  description: v.string(),
  status: v.string(),
  capabilities: v.array(v.string()),
  requiredSecrets: v.array(v.string()),
  dataMappings: v.array(v.string()),
  auditEvents: v.array(v.string()),
  healthChecks: v.array(v.string()),
  actions: v.array(v.object({
    id: v.string(),
    label: v.string(),
    description: v.string(),
    kind: v.string(),
    scope: v.string(),
  })),
});

const integrationCatalogItemReturn = integrationManifestReturn.extend({
  installation: v.optional(pluginInstallationReturn),
  installed: v.boolean(),
  health: v.object({
    status: v.string(),
    checkedAtISO: v.optional(v.string()),
    messages: v.array(v.string()),
  }),
});

function nowISO() {
  return new Date().toISOString();
}

function redactToken(row: any) {
  const { tokenHash: _tokenHash, ...rest } = row;
  return rest;
}

function redactWebhookSubscription(row: any) {
  const { secretEncrypted, ...rest } = row;
  return {
    ...rest,
    hasSecret: Boolean(secretEncrypted),
  };
}

function privateWebhookSubscription(row: any) {
  return {
    ...redactWebhookSubscription(row),
    secretEncrypted: row.secretEncrypted,
  };
}

async function assertCanManageApiPlatform(
  ctx: any,
  societyId: any,
  actingUserId?: any,
  serviceToken?: string,
) {
  if (serviceToken) {
    await assertApiPlatformServiceToken(serviceToken);
    return;
  }
  await requireRole(ctx, { societyId, actingUserId, required: "Admin" });
}

function scopeAllows(scopes: string[], requiredScope?: string) {
  if (!requiredScope) return true;
  if (scopes.includes("*") || scopes.includes(requiredScope)) return true;
  const [resource] = requiredScope.split(":");
  return scopes.includes(`${resource}:*`);
}

function invalidToken(reason: string) {
  return { valid: false as const, reason };
}

export const listClients = authorizedQuery("apiPlatform:listClients", query)({
  args: { societyId: v.id("societies") },
  returns: v.array(apiClientReturn),
  handler: async (ctx, args) => listClientsPortable(await toPortableQueryCtx(ctx), args),
});

export const createClient = authorizedMutation("apiPlatform:createClient", mutation)({
  args: {
    societyId: v.id("societies"),
    name: v.string(),
    description: v.optional(v.string()),
    kind: v.optional(v.string()),
    createdByUserId: v.optional(v.id("users")),
  },
  returns: v.id("apiClients"),
  handler: async (ctx, args) => createClientPortable(await toPortableMutationCtx(ctx), args),
});

export const updateClient = authorizedMutation("apiPlatform:updateClient", mutation)({
  args: {
    id: v.id("apiClients"),
    patch: v.object({
      name: v.optional(v.string()),
      description: v.optional(v.string()),
      kind: v.optional(v.string()),
      status: v.optional(v.string()),
    }),
  },
  returns: v.null(),
  handler: async (ctx, args) => updateClientPortable(await toPortableMutationCtx(ctx), args),
});

export const listTokens = authorizedQuery("apiPlatform:listTokens", query)({
  args: {
    societyId: v.id("societies"),
    clientId: v.optional(v.id("apiClients")),
  },
  returns: v.array(apiTokenPublicReturn),
  handler: async (ctx, args) => listTokensPortable(await toPortableQueryCtx(ctx), args),
});

export const createToken = authorizedMutation("apiPlatform:createToken", mutation)({
  args: {
    societyId: v.id("societies"),
    clientId: v.id("apiClients"),
    name: v.string(),
    tokenHash: v.string(),
    tokenStart: v.string(),
    scopes: v.array(v.string()),
    expiresAtISO: v.optional(v.string()),
    createdByUserId: v.optional(v.id("users")),
    serviceToken: serviceTokenValidator,
  },
  returns: v.id("apiTokens"),
  handler: async (ctx, args) => {
    await assertCanManageApiPlatform(
      ctx,
      args.societyId,
      args.createdByUserId,
      args.serviceToken,
    );
    const portable = await toPortableMutationCtx(ctx);
    await getOwned(portable, "apiClients", args.clientId, args.societyId);
    let actor;
    if (args.serviceToken) {
      // The trusted gateway supplies its verified actor after authenticating
      // the service credential. Recheck current issuance authority here rather
      // than losing that binding or accepting a client-selected creator.
      actor = args.createdByUserId ? await ctx.db.get(args.createdByUserId) : null;
      if (!actor || actor.societyId !== args.societyId || !isActiveMembership(actor) || !hasPermission(actor.role, "settings:manage")) throw new Error("A current authorized API-key creator is required.");
      if (!actor.authSubject || !actor.authIssuer) throw new Error("The API-key creator must have a verified identity binding.");
      if (actor.externalIdentityId) {
        const identity = await ctx.db.get(actor.externalIdentityId as Id<"externalIdentities">);
        if (!identity || identity.status !== "Active" || identity.issuer !== actor.authIssuer || identity.subject !== actor.authSubject) throw new Error("The API-key creator identity is disabled or invalid.");
      }
    } else actor = await requirePermissionPortable(portable, args.societyId, "settings:manage");
    const createdByUserId = actor._id as Id<"users">;
    const { serviceToken: _serviceToken, ...rest } = args;
    return await ctx.db.insert("apiTokens", {
      ...rest,
      createdByUserId,
      status: "active",
      createdAtISO: nowISO(),
    });
  },
});

export const verifyToken = authorizedMutation("apiPlatform:verifyToken", mutation)({
  args: {
    tokenHash: v.string(),
    requiredScope: v.optional(v.string()),
    serviceToken: serviceTokenValidator,
  },
  returns: v.union(
    v.object({
      valid: v.literal(false),
      reason: v.string(),
    }),
    v.object({
      valid: v.literal(true),
      token: apiTokenPublicReturn,
      client: apiClientReturn,
      societyId: v.id("societies"),
      scopes: v.array(v.string()),
      userId: v.optional(v.id("users")),
    }),
  ),
  handler: async (ctx, { tokenHash, requiredScope, serviceToken }) => {
    await assertApiPlatformServiceToken(serviceToken);
    const rows = await ctx.db
      .query("apiTokens")
      .withIndex("by_token_hash", (q) => q.eq("tokenHash", tokenHash))
      .collect();
    const token = rows[0];
    if (!token) return invalidToken("unknown_token");
    if (token.status !== "active") return invalidToken("token_revoked");
    if (token.expiresAtISO && token.expiresAtISO <= nowISO()) {
      return invalidToken("token_expired");
    }
    if (isDeletionPending(await ctx.db.get(token.societyId))) return invalidToken("workspace_scheduled_for_deletion");
    const portable = await toPortableMutationCtx(ctx);
    const client = await getOwned<Doc<"apiClients">>(
      portable,
      "apiClients",
      token.clientId,
      token.societyId,
    );
    if (client.status !== "active") {
      return invalidToken("client_disabled");
    }
    if (!scopeAllows(token.scopes, requiredScope)) {
      return invalidToken("insufficient_scope");
    }
    const owner = token.createdByUserId ? await ctx.db.get(token.createdByUserId) : null;
    if (!owner || owner.societyId !== token.societyId || !isActiveMembership(owner)) {
      return invalidToken("principal_disabled_or_removed");
    }
    if (!owner.authSubject || !owner.authIssuer) return invalidToken("principal_unbound");
    // A finance seat's "access ends on" date stops its API tokens too, from the next day in the organization's time zone.
    if (financeAccessEnded(owner, await ctx.db.get(token.societyId))) return invalidToken("principal_access_ended");
    if (owner.externalIdentityId) {
      const identity = await ctx.db.get(owner.externalIdentityId);
      if (!identity || identity.status !== "Active" || identity.issuer !== owner.authIssuer || identity.subject !== owner.authSubject) return invalidToken("principal_disabled_or_removed");
    }
    if (requiredScope && !hasPermission(owner.role, requiredScope as any)) {
      return invalidToken("insufficient_scope");
    }
    const effectiveScopes = listPermissionsForRole(owner.role).filter((scope) => scopeAllows(token.scopes, scope));
    await ctx.db.patch(token._id, { lastUsedAtISO: nowISO() });
    return {
      valid: true as const,
      token: redactToken(token),
      client,
      societyId: token.societyId,
      scopes: [...effectiveScopes],
      userId: token.createdByUserId,
    };
  },
});

export const resourceTenantStatus = authorizedQuery("apiPlatform:resourceTenantStatus", query)({
  args: {
    id: v.string(),
    societyId: v.id("societies"),
    serviceToken: serviceTokenValidator,
  },
  returns: v.union(
    v.literal("allowed"),
    v.literal("forbidden"),
    v.literal("missing"),
  ),
  handler: async (ctx, { id, societyId, serviceToken }) => {
    await assertApiPlatformServiceToken(serviceToken);
    const record = await ctx.db.get(id as Id<"users">);
    if (!record) return "missing" as const;
    return String(record._id) === String(societyId) || record.societyId === societyId
      ? "allowed" as const
      : "forbidden" as const;
  },
});

export const revokeToken = authorizedMutation("apiPlatform:revokeToken", mutation)({
  args: { id: v.id("apiTokens") },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const portable = await toPortableMutationCtx(ctx);
    const societyId = portable.principal.kind === "anonymous"
      ? undefined
      : portable.principal.societyId;
    if (!societyId) throw new Error("Society membership not found.");
    await requireSocietyMembership(portable, societyId);
    await getOwned(portable, "apiTokens", id, societyId);
    await ctx.db.patch(id, { status: "revoked", revokedAtISO: nowISO() });
    return null;
  },
});

export const listPluginInstallations = authorizedQuery("apiPlatform:listPluginInstallations", query)({
  args: { societyId: v.id("societies") },
  returns: v.array(pluginInstallationReturn),
  handler: async (ctx, args) => listPluginInstallationsPortable(await toPortableQueryCtx(ctx), args),
});

export const listIntegrationCatalog = authorizedQuery("apiPlatform:listIntegrationCatalog", query)({
  args: { societyId: v.optional(v.id("societies")) },
  returns: v.array(integrationCatalogItemReturn),
  handler: async (ctx, args) => listIntegrationCatalogPortable(await toPortableQueryCtx(ctx), args),
});

export const installIntegration = authorizedMutation("apiPlatform:installIntegration", mutation)({
  args: {
    societyId: v.id("societies"),
    slug: v.string(),
    status: v.optional(v.string()),
    installedByUserId: v.optional(v.id("users")),
  },
  returns: v.id("pluginInstallations"),
  handler: async (ctx, args) => installIntegrationPortable(await toPortableMutationCtx(ctx), args),
});

export const updateIntegrationHealth = authorizedMutation("apiPlatform:updateIntegrationHealth", mutation)({
  args: {
    id: v.id("pluginInstallations"),
    secretStatus: v.optional(v.record(v.string(), v.boolean())),
    envStatus: v.optional(v.record(v.string(), v.boolean())),
    healthMessages: v.optional(v.array(v.string())),
    status: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => updateIntegrationHealthPortable(await toPortableMutationCtx(ctx), args),
});

export const upsertPluginInstallation = authorizedMutation("apiPlatform:upsertPluginInstallation", mutation)({
  args: {
    id: v.optional(v.id("pluginInstallations")),
    societyId: v.id("societies"),
    clientId: v.optional(v.id("apiClients")),
    name: v.string(),
    slug: v.string(),
    status: v.optional(v.string()),
    capabilities: v.array(v.string()),
    configJson: v.optional(v.string()),
    installedByUserId: v.optional(v.id("users")),
  },
  returns: v.id("pluginInstallations"),
  handler: async (ctx, args) => upsertPluginInstallationPortable(await toPortableMutationCtx(ctx), args),
});

export const listWebhookSubscriptions = authorizedQuery("apiPlatform:listWebhookSubscriptions", query)({
  args: { societyId: v.id("societies") },
  returns: v.array(webhookSubscriptionReturn),
  handler: async (ctx, { societyId }) =>
    (await (async () => {
      await requireSocietyMembership(await toPortableQueryCtx(ctx), societyId);
      return ctx.db
      .query("webhookSubscriptions")
      .withIndex("by_society", (q) => q.eq("societyId", societyId))
      .collect();
    })()).map(redactWebhookSubscription),
});

export const listWebhookSubscriptionsForEvent = authorizedQuery("apiPlatform:listWebhookSubscriptionsForEvent", query)({
  args: {
    societyId: v.id("societies"),
    eventType: v.string(),
    serviceToken: serviceTokenValidator,
  },
  returns: v.array(webhookSubscriptionPrivateReturn),
  handler: async (ctx, { societyId, eventType, serviceToken }) => {
    await assertApiPlatformServiceToken(serviceToken);
    // A workspace scheduled for deletion sends nothing.
    if (isDeletionPending(await ctx.db.get(societyId))) return [];
    const rows = await ctx.db
      .query("webhookSubscriptions")
      .withIndex("by_society_status", (q) =>
        q.eq("societyId", societyId).eq("status", "active"),
      )
      .collect();
    const subscriptions: ReturnType<typeof privateWebhookSubscription>[] = [];
    for (const row of rows) {
      if (!row.eventTypes.includes("*") && !row.eventTypes.includes(eventType)) continue;
      try {
        assertConvexOutboundUrl(row.targetUrl, {
          source: "tenant",
          operation: "webhook_delivery",
        });
        subscriptions.push(privateWebhookSubscription(row));
      } catch {
        // Rejection is audited by the shared Convex policy wrapper.
      }
    }
    return subscriptions;
  },
});

export const upsertWebhookSubscription = authorizedMutation("apiPlatform:upsertWebhookSubscription", mutation)({
  args: {
    id: v.optional(v.id("webhookSubscriptions")),
    societyId: v.id("societies"),
    clientId: v.optional(v.id("apiClients")),
    pluginInstallationId: v.optional(v.id("pluginInstallations")),
    name: v.string(),
    targetUrl: v.string(),
    eventTypes: v.array(v.string()),
    secretEncrypted: v.string(),
    status: v.optional(v.string()),
    createdByUserId: v.optional(v.id("users")),
    serviceToken: serviceTokenValidator,
  },
  returns: v.id("webhookSubscriptions"),
  handler: async (ctx, args) => {
    await assertCanManageApiPlatform(
      ctx,
      args.societyId,
      args.createdByUserId,
      args.serviceToken,
    );
    const portable = await toPortableMutationCtx(ctx);
    if (args.id) {
      await getOwned(portable, "webhookSubscriptions", args.id, args.societyId);
    }
    if (args.clientId) {
      await getOwned(portable, "apiClients", args.clientId, args.societyId);
    }
    if (args.pluginInstallationId) {
      await getOwned(
        portable,
        "pluginInstallations",
        args.pluginInstallationId,
        args.societyId,
      );
    }
    let actor;
    if (args.serviceToken) {
      actor = args.createdByUserId ? await ctx.db.get(args.createdByUserId) : null;
      if (!actor || actor.societyId !== args.societyId || !isActiveMembership(actor) || !hasPermission(actor.role, "settings:manage")) throw new Error("A current authorized webhook creator is required.");
      if (!actor.authSubject || !actor.authIssuer) throw new Error("The webhook creator must have a verified identity binding.");
      if (actor.externalIdentityId) {
        const identity = await ctx.db.get(actor.externalIdentityId as Id<"externalIdentities">);
        if (!identity || identity.status !== "Active" || identity.issuer !== actor.authIssuer || identity.subject !== actor.authSubject) throw new Error("The webhook creator identity is disabled or invalid.");
      }
    } else actor = await requireSocietyMembership(portable, args.societyId);
    const createdByUserId = actor._id as Id<"users">;
    assertConvexOutboundUrl(args.targetUrl, {
      source: "tenant",
      operation: "webhook_subscription_save",
    });
    const at = nowISO();
    const {
      id,
      serviceToken: _serviceToken,
      createdByUserId: _clientCreatedByUserId,
      ...rest
    } = args;
    if (id) {
      await ctx.db.patch(id, {
        ...rest,
        status: rest.status ?? "active",
        updatedAtISO: at,
      });
      return id;
    }
    return await ctx.db.insert("webhookSubscriptions", {
      ...rest,
      createdByUserId,
      status: rest.status ?? "active",
      createdAtISO: at,
      updatedAtISO: at,
    });
  },
});

export const setWebhookSubscriptionStatus = authorizedMutation("apiPlatform:setWebhookSubscriptionStatus", mutation)({
  args: {
    id: v.id("webhookSubscriptions"),
    societyId: v.id("societies"),
    status: v.string(), // active | disabled
    actingUserId: v.optional(v.id("users")),
    serviceToken: serviceTokenValidator,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await assertCanManageApiPlatform(ctx, args.societyId, args.actingUserId, args.serviceToken);
    await getOwned(
      await toPortableMutationCtx(ctx),
      "webhookSubscriptions",
      args.id,
      args.societyId,
    );
    await ctx.db.patch(args.id, { status: args.status, updatedAtISO: nowISO() });
    return null;
  },
});

export const createWebhookDelivery = authorizedMutation("apiPlatform:createWebhookDelivery", mutation)({
  args: {
    societyId: v.id("societies"),
    subscriptionId: v.id("webhookSubscriptions"),
    eventId: v.string(),
    eventType: v.string(),
    payloadJson: v.string(),
    status: v.optional(v.string()),
    attempts: v.optional(v.number()),
    attemptHistoryJson: v.optional(v.string()),
    nextAttemptAtISO: v.optional(v.string()),
    lastError: v.optional(v.string()),
    serviceToken: serviceTokenValidator,
  },
  returns: v.id("webhookDeliveries"),
  handler: async (ctx, args) => {
    await assertApiPlatformServiceToken(args.serviceToken);
    if (isDeletionPending(await ctx.db.get(args.societyId))) throw new Error("This workspace is scheduled for deletion; webhooks are off.");
    await getOwned(
      await toPortableMutationCtx(ctx),
      "webhookSubscriptions",
      args.subscriptionId,
      args.societyId,
    );
    return await ctx.db.insert("webhookDeliveries", {
      societyId: args.societyId,
      subscriptionId: args.subscriptionId,
      eventId: args.eventId,
      eventType: args.eventType,
      payloadJson: args.payloadJson,
      status: args.status ?? "pending",
      attempts: args.attempts ?? 0,
      attemptHistoryJson: args.attemptHistoryJson ?? "[]",
      nextAttemptAtISO: args.nextAttemptAtISO,
      lastError: args.lastError,
      createdAtISO: nowISO(),
    });
  },
});

export const updateWebhookDelivery = authorizedMutation("apiPlatform:updateWebhookDelivery", mutation)({
  args: {
    id: v.id("webhookDeliveries"),
    status: v.string(),
    attempts: v.number(),
    nextAttemptAtISO: v.optional(v.string()),
    lastStatusCode: v.optional(v.number()),
    lastError: v.optional(v.string()),
    deliveredAtISO: v.optional(v.string()),
    serviceToken: serviceTokenValidator,
  },
  returns: v.null(),
  handler: async (ctx, { id, serviceToken, ...patch }) => {
    await assertApiPlatformServiceToken(serviceToken);
    const existing = await ctx.db.get(id);
    if (!existing) throw new Error("webhookDeliveries not found.");
    await getOwned(
      await toPortableMutationCtx(ctx),
      "webhookDeliveries",
      id,
      existing.societyId,
    );
    const at = nowISO();
    const history = existing?.attemptHistoryJson
      ? JSON.parse(existing.attemptHistoryJson)
      : [];
    history.push({
      attempt: patch.attempts,
      status: patch.status,
      atISO: at,
      statusCode: patch.lastStatusCode,
      error: patch.lastError,
      nextAttemptAtISO: patch.nextAttemptAtISO,
    });
    await ctx.db.patch(id, {
      ...patch,
      attemptHistoryJson: JSON.stringify(history),
      lastAttemptAtISO: at,
    });
    return null;
  },
});

export const listWebhookDeliveries = authorizedQuery("apiPlatform:listWebhookDeliveries", query)({
  args: { societyId: v.id("societies"), subscriptionId: v.optional(v.id("webhookSubscriptions")) },
  returns: v.array(webhookDeliveryReturn),
  handler: async (ctx, { societyId, subscriptionId }) => {
    const portable = await toPortableQueryCtx(ctx);
    await requireSocietyMembership(portable, societyId);
    if (subscriptionId) {
      await getOwned(portable, "webhookSubscriptions", subscriptionId, societyId);
    }
    const rows = subscriptionId
      ? await ctx.db
          .query("webhookDeliveries")
          .withIndex("by_subscription", (q) => q.eq("subscriptionId", subscriptionId))
          .order("desc")
          .take(100)
      : await ctx.db
          .query("webhookDeliveries")
          .withIndex("by_society", (q) => q.eq("societyId", societyId))
          .order("desc")
          .take(100);
    return rows.filter((row) => row.societyId === societyId);
  },
});

export const listIntegrationSyncStates = authorizedQuery("apiPlatform:listIntegrationSyncStates", query)({
  args: {
    societyId: v.id("societies"),
    provider: v.optional(v.string()),
    resourceType: v.optional(v.string()),
  },
  returns: v.array(integrationSyncStateReturn),
  handler: async (ctx, args) => listIntegrationSyncStatesPortable(await toPortableQueryCtx(ctx), args),
});

export const upsertIntegrationSyncState = authorizedMutation("apiPlatform:upsertIntegrationSyncState", mutation)({
  args: {
    id: v.optional(v.id("integrationSyncStates")),
    societyId: v.id("societies"),
    pluginInstallationId: v.optional(v.id("pluginInstallations")),
    provider: v.string(),
    resourceType: v.string(),
    resourceId: v.optional(v.string()),
    externalResourceId: v.optional(v.string()),
    syncToken: v.optional(v.string()),
    deltaLink: v.optional(v.string()),
    webhookChannelId: v.optional(v.string()),
    webhookSubscriptionId: v.optional(v.string()),
    webhookResourceId: v.optional(v.string()),
    webhookExpiresAtISO: v.optional(v.string()),
    lastFullSyncAtISO: v.optional(v.string()),
    lastIncrementalSyncAtISO: v.optional(v.string()),
    lastWebhookAtISO: v.optional(v.string()),
    status: v.optional(v.string()),
    lastError: v.optional(v.string()),
    metadataJson: v.optional(v.string()),
    actingUserId: v.optional(v.id("users")),
    serviceToken: serviceTokenValidator,
  },
  returns: v.id("integrationSyncStates"),
  handler: async (ctx, { id, actingUserId, serviceToken, ...args }) => {
    await assertCanManageApiPlatform(ctx, args.societyId, actingUserId, serviceToken);
    const portable = await toPortableMutationCtx(ctx);
    if (id) await getOwned(portable, "integrationSyncStates", id, args.societyId);
    if (args.pluginInstallationId) {
      await getOwned(
        portable,
        "pluginInstallations",
        args.pluginInstallationId,
        args.societyId,
      );
    }
    const now = nowISO();
    const payload = {
      ...args,
      status: args.status ?? "active",
      updatedAtISO: now,
    };
    if (id) {
      await ctx.db.patch(id, payload);
      return id;
    }
    const existing = (await ctx.db
      .query("integrationSyncStates")
      .withIndex("by_society_provider_resource", (q) =>
        q.eq("societyId", args.societyId).eq("provider", args.provider).eq("resourceType", args.resourceType),
      )
      .collect()).find((row) =>
        (row.resourceId ?? "") === (args.resourceId ?? "") &&
        (row.externalResourceId ?? "") === (args.externalResourceId ?? ""),
      );
    if (existing) {
      await ctx.db.patch(existing._id, payload);
      return existing._id;
    }
    return await ctx.db.insert("integrationSyncStates", {
      ...payload,
      createdAtISO: now,
    });
  },
});

export const actorForBetterAuthSubject = authorizedQuery("apiPlatform:actorForBetterAuthSubject", query)({
  args: { societyId: v.id("societies"), authSubject: idString },
  returns: v.union(
    v.null(),
    v.object({
      userId: v.id("users"),
      role: v.string(),
      societyId: v.id("societies"),
    }),
  ),
  handler: async (ctx, { societyId, authSubject }) => {
    const rows = await ctx.db
      .query("users")
      .withIndex("by_auth_subject", (q) => q.eq("authSubject", authSubject))
      .collect();
    const principal = (await toPortableQueryCtx(ctx)).principal;
    const user = rows.find((row) => row.societyId === societyId && row.status === "Active" && matchesAuthBinding(row, principal));
    return user ? { userId: user._id, role: user.role, societyId: user.societyId } : null;
  },
});

/** Operator-only recovery for Owner placeholders created before creator binding. */
export const bootstrapUserIdentity = authorizedMutation("apiPlatform:bootstrapUserIdentity", mutation)({
  args: {
    userId: v.id("users"),
    authSubject: v.string(),
    authIssuer: v.optional(v.string()),
    authProvider: v.optional(v.union(v.literal("better-auth"), v.literal("clerk"))),
    serviceToken: serviceTokenValidator,
  },
  returns: v.id("users"),
  handler: async (ctx, { userId, authSubject, authIssuer, authProvider, serviceToken }) => {
    await assertApiPlatformServiceToken(serviceToken);
    if (authProvider === "clerk" && (!process.env.CLERK_JWT_ISSUER_DOMAIN ||
      (authIssuer && normalizeAuthIssuer(authIssuer) !== normalizeAuthIssuer(process.env.CLERK_JWT_ISSUER_DOMAIN)))) {
      throw new Error("Clerk binding requires the configured CLERK_JWT_ISSUER_DOMAIN.");
    }
    const boundUserId = await bootstrapUserIdentityPortable(await toPortableMutationCtx(ctx), {
      userId,
      authSubject,
      authProvider: authProvider ?? "better-auth",
      authIssuer: authIssuer ?? (authProvider === "clerk" ? process.env.CLERK_JWT_ISSUER_DOMAIN! : betterAuthIssuer()),
    });
    return boundUserId as Id<"users">;
  },
});

/** Explicit operator migration, preserving society roles and historical IDs. */
export const migrateUserToClerk = authorizedMutation("apiPlatform:migrateUserToClerk", mutation)({
  args: {
    userId: v.id("users"),
    expectedAuthSubject: v.string(),
    expectedAuthProvider: v.optional(v.string()),
    expectedAuthIssuer: v.optional(v.string()),
    authSubject: v.string(),
    mappingEvidenceRef: v.string(),
    identityPolicyEvidenceRef: v.string(),
    serviceToken: serviceTokenValidator,
  },
  returns: v.id("users"),
  handler: async (ctx, { serviceToken, ...args }) => {
    await assertApiPlatformServiceToken(serviceToken);
    const authIssuer = process.env.CLERK_JWT_ISSUER_DOMAIN?.trim();
    if (!authIssuer) throw new Error("CLERK_JWT_ISSUER_DOMAIN is required for migration.");
    return await migrateUserToClerkPortable(await toPortableMutationCtx(ctx), { ...args, authIssuer }) as Id<"users">;
  },
});

export const devActorForSociety = authorizedQuery("apiPlatform:devActorForSociety", query)({
  args: { societyId: v.optional(v.id("societies")) },
  returns: v.union(
    v.null(),
    v.object({
      societyId: v.id("societies"),
      userId: v.optional(v.id("users")),
      role: v.string(),
    }),
  ),
  handler: async (ctx, { societyId }) => {
    if (process.env.CLERK_JWT_ISSUER_DOMAIN?.trim()) return null;
    const society = societyId
      ? await ctx.db.get(societyId)
      : await ctx.db.query("societies").first();
    if (!society) return null;
    const users = await ctx.db
      .query("users")
      .withIndex("by_society", (q) => q.eq("societyId", society._id))
      .collect();
    const actor =
      users.find((user) => user.role === "Owner") ??
      users.find((user) => user.role === "Admin") ??
      users[0];
    return {
      societyId: society._id,
      userId: actor?._id,
      role: actor?.role ?? "Owner",
    };
  },
});
