import { defineTable } from "convex/server";
import { v } from "convex/values";

export const grantDiscoveryTables = {
  grantPublisherConnections: defineTable({
    societyId: v.id("societies"), keyHash: v.string(), createdBy: v.id("users"), enabled: v.boolean(),
    sourceIds: v.array(v.string()), createdAt: v.number(), updatedAt: v.number(),
    lastUsedAt: v.optional(v.number()), latestPublicationId: v.optional(v.string()), pendingPublicationId: v.optional(v.string()),
  }).index("by_society", ["societyId"]).index("by_keyHash", ["keyHash"]),
  grantDiscoveryPublications: defineTable({
    societyId: v.id("societies"), connectionId: v.id("grantPublisherConnections"), connectionGeneration: v.string(),
    publicationId: v.string(), beginHash: v.string(), previousPublicationId: v.union(v.string(), v.null()),
    state: v.union(v.literal("staging"), v.literal("committed"), v.literal("aborted")),
    sources: v.array(v.any()), createdAt: v.number(), expiresAt: v.number(),
    byteCount: v.number(), recordCount: v.number(), batchCount: v.number(),
    sha256: v.optional(v.string()), committedAt: v.optional(v.number()), result: v.optional(v.any()),
  }).index("by_society_publication", ["societyId", "publicationId"]).index("by_expiresAt", ["expiresAt"]),
  grantDiscoveryBatches: defineTable({
    publication: v.id("grantDiscoveryPublications"), batchIndex: v.number(), sha256: v.string(), byteCount: v.number(),
    records: v.array(v.any()),
  }).index("by_publication_index", ["publication", "batchIndex"]),
  grantDiscoverySourceHealth: defineTable({
    societyId: v.id("societies"), sourceId: v.string(), publicationId: v.string(), receipt: v.any(), updatedAt: v.number(),
  }).index("by_society_source", ["societyId", "sourceId"]),
};
