/** Bounded, transactional Zoer grants imports. Staging is never a discovery result. */
import { v } from "convex/values";
import { query, mutation, internalQuery, internalMutation } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { authorizedQuery, authorizedMutation } from "./lib/authorizedServer";
import { hostedPrincipal } from "./lib/authIdentity";
import { toPortableQueryCtx } from "./lib/portable";
import { requireEnabledModule, isSocietyModuleEnabled } from "./lib/moduleSettings";
import { requirePermissionPortable, hasPermission } from "../shared/functions/permissions";
import { isDeletionPending } from "../shared/workspaceDeletionLock";
import { BUILT_IN_GRANT_SOURCES } from "../shared/grantSourceLibrary";
import { GRANT_PROTOCOL, GRANT_LIMITS, HEX_SHA256, object, onlyKeys, publicationId, sourceId, boundedInteger, parseSourceReceipt, parseOpportunity, opportunityKey, opportunityRevision, jsonBytes, stableStringify, sha256, type GrantOpportunity, type GrantSourceReceipt } from "../shared/grantDiscovery/protocol";
import { sourceCandidatePatch } from "../shared/grantDiscovery/merge";

const STAGING_TTL = 24 * 60 * 60 * 1000;
const RECEIPT_TTL = 30 * 24 * 60 * 60 * 1000;
const SOURCES = new Map(BUILT_IN_GRANT_SOURCES.map(source => [source.libraryKey, source]));
type Connection = Doc<"grantPublisherConnections">;
type Publication = Doc<"grantDiscoveryPublications">;
const connectionFor = (ctx: QueryCtx | MutationCtx, societyId: Id<"societies">) => ctx.db.query("grantPublisherConnections").withIndex("by_society", q => q.eq("societyId", societyId)).unique();
const publicationFor = (ctx: QueryCtx | MutationCtx, societyId: Id<"societies">, id: string) => ctx.db.query("grantDiscoveryPublications").withIndex("by_society_publication", q => q.eq("societyId", societyId).eq("publicationId", id)).unique();

async function administrator(ctx: QueryCtx | MutationCtx, societyId: Id<"societies">) {
  if (hostedPrincipal(await ctx.auth.getUserIdentity()).kind !== "user") throw new Error("Sign in to manage grant discovery.");
  await requireEnabledModule(ctx, societyId, "grants");
  return requirePermissionPortable(await toPortableQueryCtx(ctx), societyId, "settings:write");
}
function allowedSources(values: string[]) {
  if (!values.length || values.length > GRANT_LIMITS.sources || new Set(values).size !== values.length) throw new Error("Choose distinct grant sources.");
  return values.map(value => { const id = sourceId(value); if (!SOURCES.has(id)) throw new Error("Unknown grant source."); return id; });
}
async function activeConnection(ctx: QueryCtx | MutationCtx, keyHash: string): Promise<Connection | null> {
  if (!HEX_SHA256.test(keyHash)) return null;
  const connection = await ctx.db.query("grantPublisherConnections").withIndex("by_keyHash", q => q.eq("keyHash", keyHash)).unique();
  if (!connection?.enabled) return null;
  const society = await ctx.db.get(connection.societyId);
  if (!society || isDeletionPending(society) || !isSocietyModuleEnabled(society, "grants")) return null;
  const owner = await ctx.db.get(connection.createdBy);
  if (!owner || owner.societyId !== connection.societyId || (owner.status && owner.status !== "Active") || !hasPermission(String(owner.role), "settings:write")) return null;
  return connection;
}

export const settings = authorizedQuery("grantPublisher:settings", query)({
  args: { societyId: v.id("societies") }, returns: v.any(),
  handler: async (ctx, { societyId }) => {
    await requireEnabledModule(ctx, societyId, "grants");
    const connection = await connectionFor(ctx, societyId);
    if (!connection) return null;
    const health = await Promise.all(connection.sourceIds.map(id => ctx.db.query("grantDiscoverySourceHealth").withIndex("by_society_source", q => q.eq("societyId", societyId).eq("sourceId", id)).unique()));
    const latest = connection.latestPublicationId ? await publicationFor(ctx, societyId, connection.latestPublicationId) : null;
    return { enabled: connection.enabled, sourceIds: connection.sourceIds, createdAt: connection.createdAt, lastUsedAt: connection.lastUsedAt ?? null, latestPublicationId: connection.latestPublicationId ?? null, latestResult: latest?.result ?? null, sourceHealth: health.filter(Boolean).map(row => ({ sourceId: row!.sourceId, updatedAt: row!.updatedAt, receipt: row!.receipt })) };
  },
});

async function discardPending(ctx: MutationCtx, connection: Connection) {
  if (!connection.pendingPublicationId) return;
  const pending = await publicationFor(ctx, connection.societyId, connection.pendingPublicationId);
  if (pending?.state === "staging") await ctx.db.patch(pending._id, { state: "aborted", expiresAt: Date.now() });
}
export const configure = authorizedMutation("grantPublisher:configure", mutation)({
  args: { societyId: v.id("societies"), keyHash: v.optional(v.string()), enabled: v.optional(v.boolean()), sourceIds: v.optional(v.array(v.string())) }, returns: v.null(),
  handler: async (ctx, { societyId, keyHash, enabled, sourceIds }) => {
    const actor = await administrator(ctx, societyId);
    const prior = await connectionFor(ctx, societyId), now = Date.now();
    const ids = sourceIds ? allowedSources(sourceIds) : prior?.sourceIds;
    if (!ids) throw new Error("Choose the grant sources this connection may publish.");
    if (keyHash !== undefined) {
      if (!HEX_SHA256.test(keyHash)) throw new Error("Invalid pairing key hash.");
      const taken = await ctx.db.query("grantPublisherConnections").withIndex("by_keyHash", q => q.eq("keyHash", keyHash)).first();
      if (taken) throw new Error("Create a different pairing key.");
      if (prior) await discardPending(ctx, prior);
      const fresh = { keyHash, sourceIds: ids, createdBy: actor._id as Id<"users">, enabled: enabled ?? true, createdAt: now, updatedAt: now, lastUsedAt: undefined, pendingPublicationId: undefined };
      if (prior) await ctx.db.patch(prior._id, fresh);
      else await ctx.db.insert("grantPublisherConnections", { societyId, ...fresh });
    } else {
      if (!prior) throw new Error("Create a pairing key first.");
      // A changed subscription or disabled connection invalidates an in-flight publication.
      if (sourceIds !== undefined || enabled === false) await discardPending(ctx, prior);
      await ctx.db.patch(prior._id, { sourceIds: ids, enabled: enabled ?? prior.enabled, updatedAt: now, ...(sourceIds !== undefined || enabled === false ? { pendingPublicationId: undefined } : {}) });
    }
    return null;
  },
});
export const revoke = authorizedMutation("grantPublisher:revoke", mutation)({
  args: { societyId: v.id("societies") }, returns: v.null(),
  handler: async (ctx, { societyId }) => {
    await administrator(ctx, societyId);
    const prior = await connectionFor(ctx, societyId);
    if (prior) { await discardPending(ctx, prior); await ctx.db.delete(prior._id); }
    return null;
  },
});
export const authenticate = internalQuery({
  args: { keyHash: v.string() }, returns: v.boolean(),
  handler: async (ctx, { keyHash }) => Boolean(await activeConnection(ctx, keyHash)),
});

function timely(observedAtISO: string) {
  if (Date.parse(observedAtISO) > Date.now() + 5 * 60 * 1000) throw new Error("Source observation is in the future.");
}
function hash(value: unknown): string {
  if (typeof value !== "string" || !HEX_SHA256.test(value)) throw new Error("A SHA-256 digest is required.");
  return value;
}
async function ownedPublication(ctx: MutationCtx, connection: Connection, id: string) {
  const publication = await publicationFor(ctx, connection.societyId, id);
  if (!publication || publication.connectionId !== connection._id || publication.connectionGeneration !== connection.keyHash) throw new Error("Publication does not belong to this connection.");
  if (publication.state === "aborted" || publication.expiresAt <= Date.now()) throw new Error("Publication has expired or was aborted. Prepare a new publication.");
  return publication;
}
async function begin(ctx: MutationCtx, connection: Connection, input: Record<string, unknown>) {
  onlyKeys(input, ["protocol", "publicationId", "sources", "expectedPreviousPublicationId"]);
  if (input.protocol !== GRANT_PROTOCOL) throw new Error("Unsupported grants protocol.");
  const id = publicationId(input.publicationId);
  const previous = input.expectedPreviousPublicationId == null ? null : publicationId(input.expectedPreviousPublicationId);
  if (!Array.isArray(input.sources) || !input.sources.length || input.sources.length > GRANT_LIMITS.sources) throw new Error("Source coverage is required.");
  const sources = input.sources.map(parseSourceReceipt);
  if (new Set(sources.map(row => row.sourceId)).size !== sources.length) throw new Error("Duplicate source receipt.");
  for (const source of sources) { if (!connection.sourceIds.includes(source.sourceId)) throw new Error("Source is outside this connection's subscription."); timely(source.observedAtISO); }
  const beginHash = await sha256(stableStringify({ protocol: GRANT_PROTOCOL, publicationId: id, sources, expectedPreviousPublicationId: previous }));
  const prior = await publicationFor(ctx, connection.societyId, id);
  if (prior) {
    await ownedPublication(ctx, connection, id);
    if (prior.beginHash !== beginHash) throw new Error("Publication ID already has a different manifest.");
    return { publicationId: id, state: prior.state, batchCount: prior.batchCount, recordCount: prior.recordCount };
  }
  if (previous !== (connection.latestPublicationId ?? null) || id === connection.latestPublicationId) throw new Error("A newer publication exists. Prepare again after checking connection status.");
  if (connection.pendingPublicationId) {
    const pending = await publicationFor(ctx, connection.societyId, connection.pendingPublicationId);
    if (pending?.state === "staging" && pending.expiresAt > Date.now()) throw new Error("Finish or abort the pending publication first.");
    if (pending?.state === "staging") await ctx.db.patch(pending._id, { state: "aborted", expiresAt: Date.now() });
  }
  const now = Date.now();
  await ctx.db.insert("grantDiscoveryPublications", { societyId: connection.societyId, connectionId: connection._id, connectionGeneration: connection.keyHash, publicationId: id, beginHash, previousPublicationId: previous, state: "staging", sources, createdAt: now, expiresAt: now + STAGING_TTL, byteCount: 0, recordCount: 0, batchCount: 0 });
  await ctx.db.patch(connection._id, { pendingPublicationId: id });
  return { publicationId: id, state: "staging", batchCount: 0, recordCount: 0 };
}
async function batch(ctx: MutationCtx, connection: Connection, input: Record<string, unknown>) {
  onlyKeys(input, ["publicationId", "batchIndex", "records", "sha256"]);
  const id = publicationId(input.publicationId), index = boundedInteger(input.batchIndex, "batch index", GRANT_LIMITS.batches - 1), digest = hash(input.sha256);
  const publication = await ownedPublication(ctx, connection, id);
  if (!Array.isArray(input.records) || !input.records.length || input.records.length > GRANT_LIMITS.recordsPerBatch) throw new Error("Invalid batch size.");
  const records = input.records.map(parseOpportunity), sourceIds = new Set(publication.sources.map(source => source.sourceId));
  for (const record of records) { if (!sourceIds.has(record.sourceId)) throw new Error("Record has no declared source receipt."); timely(record.observedAtISO); }
  if (await sha256(stableStringify(records)) !== digest) throw new Error("Batch digest mismatch.");
  const existing = await ctx.db.query("grantDiscoveryBatches").withIndex("by_publication_index", q => q.eq("publication", publication._id).eq("batchIndex", index)).unique();
  if (existing) {
    if (existing.sha256 !== digest) throw new Error("Batch index already contains different records.");
    return { publicationId: id, batchIndex: index, state: "received", replay: true };
  }
  if (publication.state !== "staging" || index !== publication.batchCount) throw new Error("Send batches sequentially while the publication is staging.");
  const byteCount = jsonBytes(records);
  if (publication.recordCount + records.length > GRANT_LIMITS.records || publication.byteCount + byteCount > GRANT_LIMITS.publicationBytes) throw new Error("Publication exceeds the import limit. Split the selected sources into separate publications.");
  await ctx.db.insert("grantDiscoveryBatches", { publication: publication._id, batchIndex: index, sha256: digest, byteCount, records });
  await ctx.db.patch(publication._id, { batchCount: publication.batchCount + 1, recordCount: publication.recordCount + records.length, byteCount: publication.byteCount + byteCount });
  return { publicationId: id, batchIndex: index, state: "received", replay: false };
}

async function installedSource(ctx: MutationCtx, connection: Connection, libraryKey: string, now: string) {
  const prior = await ctx.db.query("grantSources").withIndex("by_society_library_key", q => q.eq("societyId", connection.societyId).eq("libraryKey", libraryKey)).first();
  if (prior) return prior._id;
  const source = SOURCES.get(libraryKey)!;
  return ctx.db.insert("grantSources", { societyId: connection.societyId, libraryKey, name: source.name, url: source.url, sourceType: source.sourceType, jurisdiction: source.jurisdiction, funderType: source.funderType, eligibilityTags: source.eligibilityTags, topicTags: source.topicTags, scrapeCadence: source.scrapeCadence, trustLevel: source.trustLevel, status: "active", notes: source.notes, createdByUserId: connection.createdBy, createdAtISO: now, updatedAtISO: now });
}
async function commit(ctx: MutationCtx, connection: Connection, input: Record<string, unknown>) {
  onlyKeys(input, ["publicationId", "batchCount", "recordCount", "sha256"]);
  const id = publicationId(input.publicationId), batchCount = boundedInteger(input.batchCount, "batch count", GRANT_LIMITS.batches), recordCount = boundedInteger(input.recordCount, "record count", GRANT_LIMITS.records), digest = hash(input.sha256);
  const publication = await ownedPublication(ctx, connection, id);
  if (publication.state === "committed") {
    if (publication.sha256 !== digest || publication.batchCount !== batchCount || publication.recordCount !== recordCount) throw new Error("Commit receipt conflicts with the committed publication.");
    return publication.result;
  }
  if (connection.pendingPublicationId !== id || publication.previousPublicationId !== (connection.latestPublicationId ?? null)) throw new Error("Publication was superseded. Prepare again.");
  if (publication.batchCount !== batchCount || publication.recordCount !== recordCount) throw new Error("Publication is incomplete.");
  const batches = await ctx.db.query("grantDiscoveryBatches").withIndex("by_publication_index", q => q.eq("publication", publication._id)).take(GRANT_LIMITS.batches + 1);
  if (batches.length !== batchCount || batches.some((row, index) => row.batchIndex !== index) || await sha256(stableStringify(batches.map(row => row.sha256))) !== digest) throw new Error("Publication digest or batch sequence mismatch.");
  const records = batches.flatMap(row => row.records as GrantOpportunity[]);
  if (records.length !== recordCount || new Set(records.map(opportunityKey)).size !== records.length) throw new Error("Publication contains duplicate or missing opportunity identities.");
  const counts = new Map<string, number>();
  for (const record of records) counts.set(record.sourceId, (counts.get(record.sourceId) ?? 0) + 1);
  for (const receipt of publication.sources as GrantSourceReceipt[]) {
    const count = counts.get(receipt.sourceId) ?? 0;
    if (count > receipt.recordsFound || receipt.status === "complete" && count !== receipt.recordsFound || (receipt.status === "failed" || receipt.status === "unsupported") && count > 0) throw new Error("Source coverage does not match the published records.");
  }
  // Hash and validate everything before the first candidate write. Any later
  // error is allowed to escape this mutation, rolling back the whole commit.
  const revisions = await Promise.all(records.map(opportunityRevision));
  const now = new Date().toISOString(), sourceRows = new Map<string, Id<"grantSources">>();
  const result = { publicationId: id, state: "committed" as const, recordCount, batchCount, inserted: 0, updated: 0, unchanged: 0, stale: 0, sources: publication.sources, committedAtISO: now };
  for (let index = 0; index < records.length; index++) {
    const record = records[index], key = opportunityKey(record), revision = revisions[index];
    const prior = await ctx.db.query("grantOpportunityCandidates").withIndex("by_society_source_key", q => q.eq("societyId", connection.societyId).eq("sourceKey", key)).unique();
    const patch = sourceCandidatePatch(record, revision, id, now, prior);
    if (!patch) { result.stale++; continue; }
    if (!sourceRows.has(record.sourceId)) sourceRows.set(record.sourceId, await installedSource(ctx, connection, record.sourceId, now));
    if (prior) {
      await ctx.db.patch(prior._id, { ...patch, sourceId: sourceRows.get(record.sourceId) });
      if (prior.sourceRevision === revision) result.unchanged++; else result.updated++;
    } else {
      await ctx.db.insert("grantOpportunityCandidates", { ...patch, societyId: connection.societyId, sourceId: sourceRows.get(record.sourceId) } as any);
      result.inserted++;
    }
  }
  for (const receipt of publication.sources as GrantSourceReceipt[]) {
    const prior = await ctx.db.query("grantDiscoverySourceHealth").withIndex("by_society_source", q => q.eq("societyId", connection.societyId).eq("sourceId", receipt.sourceId)).unique();
    // An older frozen publication cannot move source health backwards either.
    if (prior && Date.parse(prior.receipt.observedAtISO) > Date.parse(receipt.observedAtISO)) continue;
    const payload = { publicationId: id, receipt, updatedAt: Date.now() };
    if (prior) await ctx.db.patch(prior._id, payload);
    else await ctx.db.insert("grantDiscoverySourceHealth", { societyId: connection.societyId, sourceId: receipt.sourceId, ...payload });
    if (receipt.status === "complete") {
      const rowId = sourceRows.get(receipt.sourceId) ?? await installedSource(ctx, connection, receipt.sourceId, now);
      await ctx.db.patch(rowId, { lastScrapedAtISO: receipt.observedAtISO });
    }
  }
  await ctx.db.patch(publication._id, { state: "committed", sha256: digest, result, committedAt: Date.now(), expiresAt: Date.now() + RECEIPT_TTL });
  await ctx.db.patch(connection._id, { latestPublicationId: id, pendingPublicationId: undefined });
  return result;
}

/** No catch in the mutation: rejected publication writes roll back atomically. */
export const dispatch = internalMutation({
  args: { keyHash: v.string(), operation: v.string(), data: v.optional(v.any()) }, returns: v.any(),
  handler: async (ctx, { keyHash, operation, data }) => {
    const connection = await activeConnection(ctx, keyHash);
    if (!connection) return { status: "denied" };
    const input = object(data ?? {});
    let result: unknown;
    if (operation === "status") {
      onlyKeys(input, []);
      result = { protocol: GRANT_PROTOCOL, connection: { id: connection._id, societyId: connection.societyId }, sourceIds: connection.sourceIds, latestPublicationId: connection.latestPublicationId ?? null, pendingPublicationId: connection.pendingPublicationId ?? null, limits: GRANT_LIMITS };
    } else if (operation === "begin") result = await begin(ctx, connection, input);
    else if (operation === "batch") result = await batch(ctx, connection, input);
    else if (operation === "commit") result = await commit(ctx, connection, input);
    else if (operation === "abort") {
      onlyKeys(input, ["publicationId"]);
      const id = publicationId(input.publicationId), publication = await ownedPublication(ctx, connection, id);
      if (publication.state !== "staging") throw new Error("Only a staging publication can be aborted.");
      await ctx.db.patch(publication._id, { state: "aborted", expiresAt: Date.now() + STAGING_TTL });
      if (connection.pendingPublicationId === id) await ctx.db.patch(connection._id, { pendingPublicationId: undefined });
      result = { publicationId: id, state: "aborted" };
    } else throw new Error("Unknown grants publisher operation.");
    await ctx.db.patch(connection._id, { lastUsedAt: Date.now() });
    return { status: "ok", result };
  },
});

/** Retains commit receipts for retry, then removes only transport state. */
export const sweep = internalMutation({
  args: {}, returns: v.number(),
  handler: async ctx => {
    const expired = await ctx.db.query("grantDiscoveryPublications").withIndex("by_expiresAt", q => q.lte("expiresAt", Date.now())).take(20);
    for (const publication of expired) {
      const batches = await ctx.db.query("grantDiscoveryBatches").withIndex("by_publication_index", q => q.eq("publication", publication._id)).take(GRANT_LIMITS.batches + 1);
      for (const batch of batches) await ctx.db.delete(batch._id);
      const connection = await ctx.db.get(publication.connectionId);
      if (connection?.pendingPublicationId === publication.publicationId) await ctx.db.patch(connection._id, { pendingPublicationId: undefined });
      await ctx.db.delete(publication._id);
    }
    return expired.length;
  },
});
