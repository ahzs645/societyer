import { assertValid, validateAccessCustodyInput } from "../shared/recordValidation";
import { authorizedMutation, authorizedQuery } from "./lib/authorizedServer";
import { internalMutation, internalQuery, query, mutation } from "./lib/untypedServer";
import type { MutationCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { v, ConvexError } from "convex/values";
import { requireRole, canActAs } from "./users";
import { toPortableQueryCtx, toPortableMutationCtx } from "./lib/portable";
import { listPortable, removePortable } from "../shared/functions/secrets";
import { getOwned, requireOwnedRow, requireSocietyMembership } from "../shared/functions/access";
import { validExportId, type SealedSecretItem, type SealedSecretUse } from "../shared/sealedSecrets";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function env(name: string): string | undefined {
  try {
    return (globalThis as any)?.process?.env?.[name];
  } catch {
    return undefined;
  }
}

/** A hosted deployment's URL is not a loopback address; only local backends may use the development key. */
function isLocalDeployment() {
  const url = env("CONVEX_CLOUD_URL") ?? env("CONVEX_SITE_URL");
  if (!url) return true; // convex-test and other in-process runtimes
  try {
    const host = new URL(url).hostname;
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

function localDevKey() {
  if (env("NODE_ENV") === "production" || !isLocalDeployment()) {
    throw new ConvexError({
      code: "VAULT_KEY_MISSING",
      message: "SECRET_VAULT_ENCRYPTION_KEY is required before storing secrets in production.",
    });
  }
  return "societyer-local-dev-vault-key";
}

function bytesToBase64Url(bytes: Uint8Array) {
  const binary = String.fromCharCode(...bytes);
  const base64 = btoa(binary);
  return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value: string) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(base64);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function vaultKey() {
  const configured = env("SECRET_VAULT_ENCRYPTION_KEY") ?? env("API_SECRET_ENCRYPTION_KEY") ?? localDevKey();
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(configured));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function encryptSecret(value: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await vaultKey(),
    textEncoder.encode(value),
  );
  return `v1.${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(encrypted))}`;
}

async function decryptSecret(value: string) {
  const [version, ivText, encryptedText] = value.split(".");
  if (version !== "v1" || !ivText || !encryptedText) {
    throw new ConvexError({ code: "SECRET_DECRYPT_FAILED", message: "Unsupported encrypted secret format." });
  }
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64UrlToBytes(ivText) },
    await vaultKey(),
    base64UrlToBytes(encryptedText),
  );
  return textDecoder.decode(decrypted);
}

/** Seals a value with this deployment's vault key (workspace transfer restore). */
export async function sealVaultValue(value: string): Promise<{ secretEncrypted: string; secretPreview: string | undefined }> {
  return { secretEncrypted: await encryptSecret(value), secretPreview: previewFor(value) };
}

/** Opens a value sealed with this deployment's vault key. Server-side only; never returned to a client. */
export async function openVaultValue(secretEncrypted: string): Promise<string> {
  return decryptSecret(secretEncrypted);
}

function previewFor(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const suffix = trimmed.length <= 4 ? trimmed : trimmed.slice(-4);
  return `•••• ${suffix}`;
}

async function assertVaultWrite(ctx: any, societyId: any, actingUserId?: any) {
  return requireRole(ctx, { societyId, actingUserId, required: "Admin" });
}

async function assertCanReveal(ctx: any, row: any, actingUserId?: any) {
  if (!actingUserId) {
    throw new ConvexError({ code: "FORBIDDEN", message: "Admin role required to reveal stored access values." });
  }
  const user = await getOwned(
    await toPortableQueryCtx(ctx),
    "users",
    String(actingUserId),
    String(row.societyId),
  );
  if (canActAs(user.role, "Owner")) return user;

  const policy = row.revealPolicy ?? "owner_admin_custodian";
  const authorizedUserIds = row.authorizedUserIds ?? [];
  const explicitlyAuthorized = authorizedUserIds.includes(actingUserId);
  const isCustodian = row.custodianUserId === actingUserId;

  if (policy === "owner_only") {
    throw new ConvexError({ code: "FORBIDDEN", message: "Owner role required to reveal this value." });
  }
  if (policy === "owner_admin" && canActAs(user.role, "Admin")) return user;
  if (policy === "owner_admin_custodian" && (canActAs(user.role, "Admin") || isCustodian || explicitlyAuthorized)) {
    return user;
  }
  throw new ConvexError({ code: "FORBIDDEN", message: "You are not authorized to reveal this stored access value." });
}

async function logActivity(ctx: any, row: any, actorName: string, action: string, summary: string) {
  // Through the portable writer, so reveals and changes of vaulted values carry the acting user and channel.
  await (await toPortableMutationCtx(ctx)).db.insert("activity", {
    societyId: row.societyId,
    actor: actorName,
    entityType: "secretVaultItem",
    subjectId: String(row._id),
    // TODO(H0-flip): drop the legacy semantic mirror once all readers use subjectId indexes.
    entityId: String(row._id),
    action,
    summary,
    createdAtISO: new Date().toISOString(),
  });
}

/**
 * Encrypts a corporation key read from registry documents into the vault, for
 * `organizationDetails:applyRegistryImport`. An existing linked record holding
 * the same value is left alone. The value never reaches a log or activity text.
 */
export async function writeCorporationKeyToVault(ctx: MutationCtx, input: {
  societyId: string;
  value: string;
  label: string;
  existingVaultItemId?: string;
  sourceDocumentIds: string[];
}): Promise<{ vaultItemId: string; outcome: "created" | "updated" | "unchanged" }> {
  const societyId = input.societyId as Id<"societies">;
  const { user } = await assertVaultWrite(ctx, societyId);
  const now = new Date().toISOString();
  const existing = input.existingVaultItemId
    ? await ctx.db.get(input.existingVaultItemId as Id<"secretVaultItems">)
    : null;
  if (existing && existing.societyId === societyId) {
    const current = existing.secretEncrypted ? await decryptSecret(existing.secretEncrypted).catch(() => undefined) : undefined;
    const sourceDocumentIds = Array.from(new Set([...(existing.sourceDocumentIds ?? []), ...input.sourceDocumentIds])) as Id<"documents">[];
    const sourcesChanged = sourceDocumentIds.length !== (existing.sourceDocumentIds ?? []).length;
    if (current === input.value) {
      if (sourcesChanged) await ctx.db.patch(existing._id, { sourceDocumentIds, updatedAtISO: now });
      return { vaultItemId: existing._id, outcome: "unchanged" };
    }
    if (existing.revealPolicy === "owner_only" && !canActAs(user?.role, "Owner")) {
      throw new ConvexError({ code: "FORBIDDEN", message: "Owner role required to change the value of an Owner-only record." });
    }
    await ctx.db.patch(existing._id, {
      secretEncrypted: await encryptSecret(input.value),
      secretPreview: previewFor(input.value),
      secretUpdatedAtISO: now,
      secretUpdatedByUserId: user?._id,
      storageMode: "stored_encrypted",
      ...(sourcesChanged ? { sourceDocumentIds } : {}),
      updatedAtISO: now,
    });
    await logActivity(ctx, existing, user?.displayName ?? "You", "updated", `Updated access vault record "${existing.name}".`);
    return { vaultItemId: existing._id, outcome: "updated" };
  }
  const row = {
    societyId,
    name: input.label,
    service: "Corporate registry",
    credentialType: "registry_key",
    storageMode: "stored_encrypted",
    secretEncrypted: await encryptSecret(input.value),
    secretPreview: previewFor(input.value),
    secretUpdatedAtISO: now,
    secretUpdatedByUserId: user?._id,
    revealPolicy: "owner_admin_custodian",
    status: "Active",
    sensitivity: "high",
    accessLevel: "restricted",
    ...(input.sourceDocumentIds.length ? { sourceDocumentIds: input.sourceDocumentIds as Id<"documents">[] } : {}),
    createdAtISO: now,
    updatedAtISO: now,
  };
  const id = await ctx.db.insert("secretVaultItems", row);
  await logActivity(ctx, { societyId, _id: id }, user?.displayName ?? "You", "created", `Created access vault record "${input.label}".`);
  return { vaultItemId: id, outcome: "created" };
}

/**
 * Stores an integration's API token (Paperless-ngx, Wave) in the access vault
 * for server-side use, replacing the value of the record already linked to the
 * connection. Requires Admin, like changing the connection. The value never
 * reaches a log, activity text or a client; servers read it with
 * `_revealForServer`.
 */
export async function writeIntegrationCredentialToVault(ctx: MutationCtx, input: {
  societyId: Id<"societies">;
  actingUserId?: Id<"users">;
  existingVaultItemId?: Id<"secretVaultItems">;
  name: string;
  service: string;
  value: string;
  accessUrl?: string;
  /** Shown instead of the last four characters (bank details show a masked account). */
  preview?: string;
  credentialType?: string;
}): Promise<Id<"secretVaultItems">> {
  const value = input.value.trim();
  if (!value) throw new ConvexError({ code: "NO_SECRET_VALUE", message: "Enter the API token." });
  if (value.length > 4096) throw new ConvexError({ code: "SECRET_TOO_LONG", message: "That API token is too long." });
  const { user } = await assertVaultWrite(ctx, input.societyId, input.actingUserId);
  const now = new Date().toISOString();
  const secretPatch = {
    secretEncrypted: await encryptSecret(value),
    secretPreview: input.preview ?? previewFor(value),
    secretUpdatedAtISO: now,
    secretUpdatedByUserId: user?._id,
    storageMode: "stored_encrypted",
  };
  const existing = input.existingVaultItemId ? await ctx.db.get(input.existingVaultItemId) : null;
  if (existing && existing.societyId === input.societyId) {
    if (existing.revealPolicy === "owner_only" && !canActAs(user?.role, "Owner")) {
      throw new ConvexError({ code: "FORBIDDEN", message: "Owner role required to change the value of an Owner-only record." });
    }
    await ctx.db.patch(existing._id, {
      ...secretPatch,
      status: "Active",
      ...(input.accessUrl ? { accessUrl: input.accessUrl } : {}),
      updatedAtISO: now,
    });
    await logActivity(ctx, existing, user?.displayName ?? "You", "updated", `Updated access vault record "${existing.name}".`);
    return existing._id;
  }
  const id = await ctx.db.insert("secretVaultItems", {
    societyId: input.societyId,
    name: input.name,
    service: input.service,
    credentialType: input.credentialType ?? "api_key",
    ...secretPatch,
    ...(input.accessUrl ? { accessUrl: input.accessUrl } : {}),
    revealPolicy: "owner_admin",
    status: "Active",
    sensitivity: "high",
    accessLevel: "restricted",
    createdAtISO: now,
    updatedAtISO: now,
  });
  await logActivity(ctx, { societyId: input.societyId, _id: id }, user?.displayName ?? "You", "created", `Created access vault record "${input.name}".`);
  return id;
}

/** An integration stopped using its stored token: drop the value and mark the record revoked. */
export async function revokeIntegrationCredential(ctx: MutationCtx, input: {
  societyId: Id<"societies">;
  vaultItemId: Id<"secretVaultItems">;
  actorName: string;
}): Promise<void> {
  const existing = await ctx.db.get(input.vaultItemId);
  if (!existing || existing.societyId !== input.societyId) return;
  const now = new Date().toISOString();
  await ctx.db.patch(existing._id, { secretEncrypted: undefined, status: "Revoked", updatedAtISO: now });
  await logActivity(ctx, existing, input.actorName, "revoked", `Revoked access vault record "${existing.name}".`);
}

export const list = authorizedQuery("secrets:list", query)({
  args: { societyId: v.id("societies") },
  returns: v.any(),
  handler: async (ctx, args) => listPortable(await toPortableQueryCtx(ctx), args),
});

export const create = authorizedMutation("secrets:create", mutation)({
  args: {
    societyId: v.id("societies"),
    actingUserId: v.optional(v.id("users")),
    name: v.string(),
    service: v.string(),
    credentialType: v.string(),
    ownerRole: v.optional(v.string()),
    custodianUserId: v.optional(v.id("users")),
    custodianPersonName: v.optional(v.string()),
    custodianEmail: v.optional(v.string()),
    backupCustodianName: v.optional(v.string()),
    backupCustodianEmail: v.optional(v.string()),
    username: v.optional(v.string()),
    accessUrl: v.optional(v.string()),
    storageMode: v.optional(v.string()),
    externalLocation: v.optional(v.string()),
    secretValue: v.optional(v.string()),
    revealPolicy: v.optional(v.string()),
    authorizedUserIds: v.optional(v.array(v.id("users"))),
    lastVerifiedAtISO: v.optional(v.string()),
    rotationDueAtISO: v.optional(v.string()),
    status: v.optional(v.string()),
    sensitivity: v.optional(v.string()),
    accessLevel: v.optional(v.string()),
    sourceDocumentIds: v.optional(v.array(v.id("documents"))),
    sourceExternalIds: v.optional(v.array(v.string())),
    notes: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    const { user } = await assertVaultWrite(ctx, args.societyId, args.actingUserId);
    assertValid(validateAccessCustodyInput(args));
    await Promise.all([
      args.custodianUserId
        ? getOwned(portableCtx, "users", args.custodianUserId, args.societyId)
        : Promise.resolve(),
      ...(args.authorizedUserIds ?? []).map((userId) =>
        getOwned(portableCtx, "users", userId, args.societyId)),
      ...(args.sourceDocumentIds ?? []).map((documentId) =>
        getOwned(portableCtx, "documents", documentId, args.societyId)),
    ]);
    const now = new Date().toISOString();
    const { secretValue, actingUserId, ...rest } = args;
    const secretPatch = secretValue
      ? {
          secretEncrypted: await encryptSecret(secretValue),
          secretPreview: previewFor(secretValue),
          secretUpdatedAtISO: now,
          secretUpdatedByUserId: user?._id,
        }
      : {};
    const id = await ctx.db.insert("secretVaultItems", {
      ...rest,
      ...secretPatch,
      storageMode: rest.storageMode ?? (secretValue ? "stored_encrypted" : "external_reference"),
      revealPolicy: rest.revealPolicy ?? "owner_admin_custodian",
      status: rest.status ?? "NeedsReview",
      sensitivity: rest.sensitivity ?? "high",
      accessLevel: rest.accessLevel ?? "restricted",
      createdAtISO: now,
      updatedAtISO: now,
    });
    await logActivity(ctx, { ...rest, _id: id }, user.displayName, "created", `Created access vault record "${rest.name}".`);
    return id;
  },
});

export const update = authorizedMutation("secrets:update", mutation)({
  args: {
    id: v.id("secretVaultItems"),
    actingUserId: v.optional(v.id("users")),
    patch: v.object({
      name: v.optional(v.string()),
      service: v.optional(v.string()),
      credentialType: v.optional(v.string()),
      ownerRole: v.optional(v.string()),
      custodianUserId: v.optional(v.id("users")),
      custodianPersonName: v.optional(v.string()),
      custodianEmail: v.optional(v.string()),
      backupCustodianName: v.optional(v.string()),
      backupCustodianEmail: v.optional(v.string()),
      username: v.optional(v.string()),
      accessUrl: v.optional(v.string()),
      storageMode: v.optional(v.string()),
      externalLocation: v.optional(v.string()),
      secretValue: v.optional(v.string()),
      revealPolicy: v.optional(v.string()),
      authorizedUserIds: v.optional(v.array(v.id("users"))),
      lastVerifiedAtISO: v.optional(v.string()),
      rotationDueAtISO: v.optional(v.string()),
      status: v.optional(v.string()),
      sensitivity: v.optional(v.string()),
      accessLevel: v.optional(v.string()),
      sourceDocumentIds: v.optional(v.array(v.id("documents"))),
      sourceExternalIds: v.optional(v.array(v.string())),
      notes: v.optional(v.string()),
    }),
  },
  returns: v.any(),
  handler: async (ctx, { id, actingUserId, patch }) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    const existing = await requireOwnedRow(portableCtx, "secretVaultItems", id);
    const societyId = existing.societyId;
    const { user } = await assertVaultWrite(ctx, societyId, actingUserId);
    assertValid(validateAccessCustodyInput(patch, { partial: true }));
    // Administrative custody edits must not turn an Owner-only value into
    // one the administrator can decrypt, or replace its protected value.
    const changesProtectedAccess =
      (patch.revealPolicy !== undefined && patch.revealPolicy !== existing.revealPolicy) ||
      (patch.custodianUserId !== undefined && patch.custodianUserId !== existing.custodianUserId) ||
      (patch.authorizedUserIds !== undefined && JSON.stringify(patch.authorizedUserIds) !== JSON.stringify(existing.authorizedUserIds ?? [])) ||
      Boolean(patch.secretValue);
    if (existing.revealPolicy === "owner_only" && changesProtectedAccess && !canActAs(user.role, "Owner")) {
      throw new ConvexError({ code: "FORBIDDEN", message: "Owner role required to change access or the value of an Owner-only record." });
    }
    await Promise.all([
      patch.custodianUserId
        ? getOwned(portableCtx, "users", patch.custodianUserId, societyId)
        : Promise.resolve(),
      ...(patch.authorizedUserIds ?? []).map((userId) =>
        getOwned(portableCtx, "users", userId, societyId)),
      ...(patch.sourceDocumentIds ?? []).map((documentId) =>
        getOwned(portableCtx, "documents", documentId, societyId)),
    ]);
    const now = new Date().toISOString();
    const { secretValue, ...rest } = patch;
    const secretPatch = secretValue
      ? {
          secretEncrypted: await encryptSecret(secretValue),
          secretPreview: previewFor(secretValue),
          secretUpdatedAtISO: now,
          secretUpdatedByUserId: user?._id,
          storageMode: rest.storageMode ?? "stored_encrypted",
        }
      : {};
    await ctx.db.patch(id, { ...rest, ...secretPatch, updatedAtISO: now });
    await logActivity(ctx, existing, user.displayName, "updated", `Updated access vault record "${existing.name}".`);
  },
});

export const revealSecret = authorizedMutation("secrets:revealSecret", mutation)({
  args: {
    id: v.id("secretVaultItems"),
    actingUserId: v.id("users"),
  },
  returns: v.any(),
  handler: async (ctx, { id, actingUserId }) => {
    const portableCtx = await toPortableMutationCtx(ctx);
    const row = await requireOwnedRow(portableCtx, "secretVaultItems", id);
    const principalUser = await requireSocietyMembership(portableCtx, row.societyId);
    if (actingUserId !== principalUser._id) {
      throw new ConvexError({ code: "FORBIDDEN", message: "Authenticated actor does not match the current principal." });
    }
    const user = await assertCanReveal(ctx, row, principalUser._id);
    if (!row.secretEncrypted) {
      throw new ConvexError({ code: "NO_SECRET_VALUE", message: "No encrypted value is stored for this record." });
    }
    const now = new Date().toISOString();
    await ctx.db.patch(id, {
      secretLastRevealedAtISO: now,
      secretLastRevealedByUserId: principalUser._id,
      updatedAtISO: now,
    });
    await logActivity(ctx, row, user.displayName, "revealed", `Revealed stored access value for "${row.name}".`);
    return { value: await decryptSecret(row.secretEncrypted), revealedAtISO: now };
  },
});

// Server-side use of a stored key (AI provider calls). Never returned to a client.
// A human principal carries no society scope, so the calling action names the
// workspace it already authorized; the caller must be an active member of it
// and the vault row must belong to it. A scoped principal cannot name another.
export const _revealForServer = internalQuery({
  args: { id: v.id("secretVaultItems"), societyId: v.optional(v.id("societies")) },
  returns: v.any(),
  handler: async (ctx, { id, societyId: requestedSocietyId }) => {
    const portableCtx = await toPortableQueryCtx(ctx);
    const scopedSocietyId = portableCtx.principal.kind === "anonymous"
      ? undefined
      : portableCtx.principal.societyId;
    if (scopedSocietyId && requestedSocietyId && scopedSocietyId !== requestedSocietyId) throw new Error("Society membership not found.");
    const societyId = scopedSocietyId ?? requestedSocietyId;
    if (!societyId) throw new Error("Society membership not found.");
    if (!scopedSocietyId) await requireSocietyMembership(portableCtx, societyId);
    const row = await getOwned(portableCtx, "secretVaultItems", id, societyId);
    if (!row.secretEncrypted) return null;
    return {
      value: await decryptSecret(row.secretEncrypted),
      preview: row.secretPreview,
      service: row.service,
      credentialType: row.credentialType,
    };
  },
});

export const remove = authorizedMutation("secrets:remove", mutation)({
  args: { id: v.id("secretVaultItems"), actingUserId: v.optional(v.id("users")) },
  returns: v.any(),
  handler: async (ctx, args) => removePortable(await toPortableMutationCtx(ctx), args),
});

/**
 * Server half of "Include passwords and tokens" in a backup export
 * (exportsActions:sealSecrets). Decrypts every stored value of the workspace for
 * the calling action, which re-seals them under the backup password; the
 * plaintext never goes back to a client. Signed-in Owners only (an Owner may
 * reveal any vault value, owner_only included). Each value is recorded as
 * revealed, with an activity entry naming the export, as revealSecret does.
 */
export const _unsealForExport = internalMutation({
  args: { societyId: v.id("societies"), exportId: v.string(), withoutPassword: v.optional(v.boolean()) },
  returns: v.any(),
  handler: async (ctx: MutationCtx, { societyId, exportId, withoutPassword }: { societyId: Id<"societies">; exportId: string; withoutPassword?: boolean }) => {
    if (!validExportId(exportId)) throw new ConvexError({ code: "INVALID_EXPORT", message: "Invalid export id." });
    const portableCtx = await toPortableMutationCtx(ctx);
    // A person in a live session: never an API token, AI connector or gateway service.
    if (portableCtx.principal.kind !== "user" || portableCtx.principal.gatewayService || portableCtx.principal.sessionChecksDeferred) {
      throw new ConvexError({ code: "FORBIDDEN", message: "Sign in as a workspace Owner to export passwords and tokens." });
    }
    const user = await requireSocietyMembership(portableCtx, societyId);
    if (user.role !== "Owner") {
      throw new ConvexError({ code: "FORBIDDEN", message: "Owner role required to export passwords and tokens." });
    }
    // Connection rows that use each vault item, with their status when sealed (a restore puts it back).
    const usedBy = new Map<string, SealedSecretUse[]>();
    const use = (vaultItemId: unknown, entry: SealedSecretUse) => {
      if (typeof vaultItemId !== "string") return;
      usedBy.set(vaultItemId, [...(usedBy.get(vaultItemId) ?? []), entry]);
    };
    for (const row of await ctx.db.query("aiProviderSettings").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect()) {
      use(row.secretVaultItemId, { table: "aiProviderSettings", id: row._id, status: row.status });
    }
    // `credentialVaultItemId` is optional and newer than some schemas: read it generically.
    for (const row of await ctx.db.query("paperlessConnections").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect()) {
      use((row as Record<string, unknown>).credentialVaultItemId, { table: "paperlessConnections", id: row._id, status: row.status });
    }
    for (const row of await ctx.db.query("financialConnections").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect()) {
      use((row as Record<string, unknown>).credentialVaultItemId, { table: "financialConnections", id: row._id, status: row.status });
    }
    // Online card payments and payment batches (Stripe keys, payee and return bank details).
    for (const row of await ctx.db.query("stripeConnections").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect()) {
      use(row.secretKeyVaultItemId, { table: "stripeConnections", id: row._id, status: row.status });
      use(row.webhookSecretVaultItemId, { table: "stripeConnections", id: row._id, status: row.status });
    }
    for (const row of await ctx.db.query("paymentPayees").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect()) {
      use(row.bankingVaultItemId, { table: "paymentPayees", id: row._id, status: row.status });
    }
    for (const row of await ctx.db.query("paymentBatchSettings").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect()) {
      use(row.returnBankingVaultItemId, { table: "paymentBatchSettings", id: row._id });
    }
    const rows = await ctx.db.query("secretVaultItems").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
    const items: SealedSecretItem[] = [];
    const failed: Array<{ vaultItemId: string; name: string }> = [];
    const now = new Date().toISOString();
    for (const row of rows) {
      if (row.storageMode !== "stored_encrypted" || !row.secretEncrypted) continue;
      let value: string;
      try {
        value = await decryptSecret(row.secretEncrypted);
      } catch {
        failed.push({ vaultItemId: row._id, name: row.name });
        continue;
      }
      items.push({ vaultItemId: row._id, name: row.name, service: row.service, credentialType: row.credentialType, value, usedBy: usedBy.get(row._id) ?? [] });
      await ctx.db.patch(row._id, { secretLastRevealedAtISO: now, secretLastRevealedByUserId: user._id as Id<"users">, updatedAtISO: now });
      await logActivity(ctx, row, String(user.displayName ?? "Owner"), "exported", withoutPassword
        ? `Included stored access value for "${row.name}" as readable text in a backup without a password (export ${exportId}).`
        : `Included stored access value for "${row.name}" in a password-sealed backup (export ${exportId}).`);
    }
    return { items, failed, sealedAtISO: now };
  },
});
