import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { convexTest } from "convex-test";
import { anyApi } from "convex/server";
import schema from "../convex/schema";
import { defaultIntegrationSettings } from "../shared/integrationSettings";
import { betterAuthIssuer } from "../convex/lib/authIdentity";
import { grantVerifier } from "../server/procurement-catalog/grants";

for (const key of ["TENANT_ID", "CLIENT_ID", "CLIENT_SECRET", "SITE_ID", "DRIVE_ID", "TRANSFER_HOSTS"]) process.env[`PROCUREMENT_SHAREPOINT_${key}`] = "synthetic";
const t = convexTest(schema, {
  "./_generated/api.js": () => import("../convex/_generated/api.js"), "./_generated/server.js": () => import("../convex/_generated/server.js"),
  "./authorization.js": () => import("../convex/authorization"), "./procurementCatalog.js": () => import("../convex/procurementCatalog"),
  "./procurementCatalogActions.js": () => import("../convex/procurementCatalogActions"), "./procurementCatalogOperator.js": () => import("../convex/procurementCatalogOperator"),
  "./procurementStatus.js": () => import("../convex/procurementStatus"), "./procurementReview.js": () => import("../convex/procurementReview"),
  "./http.js": () => import("../convex/http"),
  "./procurementFeeds.js": () => import("../convex/procurementFeeds"),
  "./procurementImport.js": () => import("../convex/procurementImport"),
} as any), api: any = anyApi;
const issuer = betterAuthIssuer(), pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" }), now = Date.now();
process.env.PROCUREMENT_CATALOG_SIGNING_KEY = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
process.env.PROCUREMENT_CATALOG_SIGNING_KEY_ID = "fixture"; process.env.CONVEX_SITE_URL = "https://fixture.convex.site"; process.env.PROCUREMENT_CATALOG_URL = "https://catalog.fixture.test";
const fixture = await t.run(async ctx => {
  const societyId = await ctx.db.insert("societies", { name: "Fixture DDC", isCharity: false, isMemberFunded: false, disabledModules: ["+procurementReview"], updatedAt: now });
  const other = await ctx.db.insert("societies", { name: "No catalog", isCharity: false, isMemberFunded: false, updatedAt: now });
  const folder = "Zoer/bc-bid-monitor/" + societyId;
  await ctx.db.patch(societyId, { integrationSettings: { ...defaultIntegrationSettings(), procurementReviewFolder: folder } });
  for (const [subject, role] of [["reader", "Viewer"], ["owner", "Owner"]]) await ctx.db.insert("users", { societyId, email: subject + "@example.invalid", displayName: subject, role, status: "Active", authSubject: subject, authIssuer: issuer, authProvider: "better-auth", createdAtISO: "2026-11-10" });
  const catalogId = await ctx.db.insert("procurementCatalogs", { societyId, folder, generation: "before", publishedAt: new Date(now).toISOString(), counts: { opportunity: 1 } });
  return { societyId, folder, other, catalogId };
});
process.env.PROCUREMENT_CATALOG_ALLOWED_WORKSPACES = fixture.societyId;
const reader = t.withIdentity({ subject: "reader", issuer }), owner = t.withIdentity({ subject: "owner", issuer }), args = { societyId: fixture.societyId };
assert.deepEqual(await reader.query(api.procurementCatalog.configuration, args), { source: "convex", baseUrl: null });
await assert.rejects(reader.query(api.procurementCatalog.configuration, { ...args, preview: true }), /permission|settings|access/i);
await assert.rejects(reader.query(api.procurementCatalog.configuration, { ...args, controls: true }), /permission|settings|access/i);
assert.equal((await owner.query(api.procurementCatalog.configuration, { ...args, controls: true })).qualifiedPublications, 0);
assert.equal((await owner.query(api.procurementCatalog.configuration, { ...args, preview: true })).baseUrl, "https://catalog.fixture.test");
await assert.rejects(t.action(api.procurementCatalogActions.grant, args), /auth|sign|identity/i);
await assert.rejects(t.withIdentity({ subject: "foreign", issuer }).action(api.procurementCatalogActions.grant, args), /auth|access|bound|membership/i);
await assert.rejects(owner.action(api.procurementCatalogActions.grant, { societyId: fixture.other }), /auth|access|membership|enabled|bound/i);
const issued = await reader.action(api.procurementCatalogActions.grant, args);
const verify = grantVerifier(process.env.CONVEX_SITE_URL!, { fixture: pair.publicKey.export({ type: "spki", format: "pem" }).toString() }, [{ societyId: fixture.societyId, folder: fixture.folder }]);
assert.equal(verify("Bearer " + issued.token, fixture.societyId).folder, fixture.folder);
await assert.rejects(owner.mutation(api.procurementCatalog.setSource, { ...args, source: "service" }), /Three distinct/);
await assert.rejects(reader.mutation(api.procurementCatalog.setSource, { ...args, source: "convex" }), /permission|settings|access/i);
for (let n = 1; n <= 3; n++) {
  const publicationId = "publication-" + n, generation = publicationId + "-reader-v2", inventoryHash = String(n).repeat(64), publishedAt = new Date(now - 10_000 + n * 1000).toISOString();
  const receiptJson = JSON.stringify({ schemaVersion: 1, societyId: fixture.societyId, folder: fixture.folder, publicationId, generation, inventoryHash, contentHash: "a".repeat(64), sourceSnapshotId: publicationId, publishedAt, activatedAt: new Date(now).toISOString(), counts: { opportunity: 1, award: 0 } });
  await t.mutation(api.procurementCatalog.recordPublication, { ...args, receiptJson });
  assert.equal((await owner.query(api.procurementCatalog.configuration, { ...args, controls: true })).qualifiedPublications, 0, "A new unverified publication breaks the consecutive qualification count");
  await t.mutation(api.procurementCatalog.recordPublication, { ...args, receiptJson });
  await assert.rejects(t.mutation(api.procurementCatalog.recordPublication, { ...args, receiptJson: receiptJson.replace('"opportunity":1', '"opportunity":2') }), /immutable/);
  const parity = { ...args, folder: fixture.folder, publicationId, inventoryHash, reportHash: "f".repeat(64) };
  await assert.rejects(t.mutation(api.procurementCatalogOperator.verifyParity, parity), /currently serving/);
  await t.run(ctx => ctx.db.patch(fixture.catalogId, { generation, publicationId, publishedAt, inventoryHash }));
  await t.mutation(api.procurementCatalogOperator.verifyParity, parity);
  assert.equal((await owner.query(api.procurementCatalog.configuration, { ...args, controls: true })).qualifiedPublications, n);
}
await owner.mutation(api.procurementCatalog.setSource, { ...args, source: "service" });
assert.equal((await reader.query(api.procurementCatalog.configuration, args)).source, "service");
const rollout = await t.run(ctx => ctx.db.query("procurementServiceRollouts").withIndex("by_society", q => q.eq("societyId", fixture.societyId)).unique());
assert(rollout && rollout.fallbackUntil - rollout.cutoverAt >= 14 * 86400_000);
assert.equal((await t.query(api.procurementCatalogOperator.publicationPolicy, args)).serviceOnlyAllowed, false, "Parallel publication remains required during fallback");
await t.run(ctx => ctx.db.patch(rollout!._id, { fallbackUntil: Date.now() - 1 }));
assert.equal((await t.query(api.procurementCatalogOperator.publicationPolicy, args)).serviceOnlyAllowed, true);
assert.equal((await reader.query(api.procurementStatus.get, args)).lastSuccessful.generation, "publication-3-reader-v2");
await owner.mutation(api.procurementCatalog.setSource, { ...args, source: "convex" });
assert.equal((await reader.query(api.procurementCatalog.configuration, args)).source, "convex");
await owner.mutation(api.procurementCatalog.setSource, { ...args, source: "service" });
const retirement = { ...args, backupSha256: "b".repeat(64), generation: "publication-3-reader-v2", inventoryHash: "3".repeat(64) };
const detach = { ...args, backupSha256: retirement.backupSha256, servicePublicationId: "publication-3" };
const retirePage = { ...args, backupSha256: retirement.backupSha256, table: "procurementTaxonomyTerms", cursor: null };
await assert.rejects(t.mutation(api.procurementCatalogOperator.approveRetirement, { ...retirement, inventoryHash: "4".repeat(64) }), /must match exactly/);
await assert.rejects(t.mutation(api.procurementCatalogOperator.retirePage, retirePage), /detached catalog/);
await t.mutation(api.procurementCatalogOperator.approveRetirement, retirement);
await t.mutation(api.procurementCatalogOperator.approveRetirement, retirement);
assert.equal((await t.query(api.procurementCatalogOperator.publicationPolicy, args)).serviceOnlyAllowed, true);
assert.equal((await owner.query(api.procurementCatalog.configuration, { ...args, controls: true })).convexFallbackAvailable, false);
await assert.rejects(owner.mutation(api.procurementCatalog.setSource, { ...args, source: "convex" }), /fallback was retired/);
await assert.rejects(t.mutation(api.procurementImport.beginJob, {
  ...args, folder: fixture.folder, generation: "publication-4-reader-v2", inventoryHash: "4".repeat(64), contentHash: "a".repeat(64),
  publishedAt: new Date(now).toISOString(), complete: true,
}), /publishes to the catalog service only/);
await assert.rejects(t.mutation(api.procurementCatalogOperator.detachRetiredCatalog, { ...detach, servicePublicationId: "stale" }), /live service receipt/);
await t.mutation(api.procurementCatalogOperator.detachRetiredCatalog, detach);
const otherTerm = await t.run(async ctx => {
  const term = { releaseId: "fixture", key: "fixture:1", scheme: "fixture", version: "1", code: "1", title: "Fixture term", parentKey: null };
  for (let i = 0; i < 202; i++) {
    await ctx.db.insert("procurementTaxonomyTerms", { societyId: fixture.societyId, ...term, key: `fixture:${i}` });
  }
  return ctx.db.insert("procurementTaxonomyTerms", { societyId: fixture.other, ...term });
});
await assert.rejects(t.mutation(api.procurementCatalogOperator.retirePage, { ...retirePage, table: "procurementServicePublications" }), /mirrored data table/);
const first = await t.mutation(api.procurementCatalogOperator.retirePage, retirePage);
assert.equal(first.removed, 200);
assert.equal(first.done, false);
const second = await t.mutation(api.procurementCatalogOperator.retirePage, { ...retirePage, cursor: first.cursor });
assert.equal(second.removed, 2);
assert.equal(second.done, true);
assert.equal((await t.query(api.procurementCatalogOperator.retirementStatus, args)).verified, false);
await t.mutation(api.procurementCatalogOperator.confirmRetirement, { ...args, backupSha256: retirement.backupSha256, snapshotSha256: "c".repeat(64) });
assert.equal((await t.query(api.procurementCatalogOperator.retirementStatus, args)).verified, true);
await assert.rejects(t.mutation(api.procurementCatalogOperator.retirePage, retirePage), /already been verified/);
assert(await t.run(ctx => ctx.db.get(otherTerm)));
assert.equal((await reader.query(api.procurementStatus.get, args)).lastSuccessful.generation, "publication-3-reader-v2");
await owner.mutation(api.procurementReview.setFolder, { ...args, folder: "" });
await owner.mutation(api.procurementReview.setFolder, { ...args, folder: fixture.folder });
assert.equal((await reader.query(api.procurementCatalog.configuration, args)).source, "service");
// An existing, retired source shares a publication without provisioning another service or publisher.
const buyer = t.withIdentity({ subject: "recipient-owner", issuer });
const recipient = { societyId: fixture.other };
await t.run(async ctx => {
  await ctx.db.patch(fixture.other, { disabledModules: ["+procurementReview"] });
  await ctx.db.insert("users", { societyId: fixture.other, email: "recipient@example.invalid", displayName: "Recipient", role: "Owner", status: "Active", authSubject: "recipient-owner", authIssuer: issuer, authProvider: "better-auth", createdAtISO: "2026-11-26" });
});
const selectFeed = { ...recipient, feedOwner: fixture.societyId };
const share = { ...args, recipient: fixture.other, enabled: true };
process.env.PROCUREMENT_READER_PROFILES = JSON.stringify([{ id: "BUYER", label: "Recipient reader", workspaces: [fixture.other] }]);
for (const key of ["TENANT_ID", "CLIENT_ID", "CLIENT_SECRET", "SITE_ID", "DRIVE_ID", "TRANSFER_HOSTS"]) process.env["PROCUREMENT_READER_BUYER_" + key] = "synthetic";
await assert.rejects(buyer.mutation(api.procurementFeeds.select, selectFeed), /unavailable/);
await assert.rejects(owner.mutation(api.procurementFeeds.select, { ...args, reader: "BUYER", feedOwner: null }), /connection/);
await assert.rejects(reader.mutation(api.procurementFeeds.share, share), /permission|settings/i);
const publisherId = await t.run(async ctx => {
  const actor = await ctx.db.query("users").withIndex("by_society", q => q.eq("societyId", fixture.societyId)).first();
  return ctx.db.insert("procurementPublisherConnections", { societyId: fixture.societyId, keyHash: "8".repeat(64), createdBy: actor!._id, createdAt: now, updatedAt: now, enabled: true });
});
const publisherBefore = await t.run(ctx => ctx.db.get(publisherId));
const before = await t.run(ctx => ctx.db.get(fixture.societyId));
await buyer.mutation(api.procurementFeeds.select, { ...recipient, reader: "BUYER", feedOwner: null });
await owner.mutation(api.procurementFeeds.share, share);
await buyer.mutation(api.procurementFeeds.select, selectFeed);
const selected = await buyer.query(api.procurementCatalog.configuration, recipient);
assert.equal(selected.sharedFeedId, fixture.societyId);
assert.equal(selected.publicationId, "publication-3");
const sharedGrant = await buyer.action(api.procurementCatalogActions.grant, recipient);
assert.equal(sharedGrant.sharedFeed.reader, "default");
assert.equal(verify("Bearer " + sharedGrant.token, fixture.other).aud, "procurement-shared-feed");
assert.throws(() => verify("Bearer " + sharedGrant.token, fixture.societyId));
// The broker authenticates the consumer, verifies a file against its publication,
// and reads it with the source's saved connection. No other source path is reachable.
process.env.PROCUREMENT_SHAREPOINT_CLIENT_ID = "22222222-2222-2222-2222-222222222222";
process.env.PROCUREMENT_SHAREPOINT_TENANT_ID = "11111111-1111-1111-1111-111111111111";
process.env.PROCUREMENT_SHAREPOINT_TRANSFER_HOSTS = "files.example.test";
const blob = (path: string) => buyer.fetch("/procurement-review/blob?" + new URLSearchParams({ ...recipient, path, publication: "publication-3", document: "spec" }));
const fileHash = "e".repeat(64);
const originalFetch = globalThis.fetch;
const graph: string[] = [];
globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url.startsWith("https://catalog.fixture.test/")) {
    assert.equal(new URL(url).pathname, "/v1/" + fixture.other + "/p/publication-3/document");
    assert.equal(verify(new Headers(init?.headers).get("Authorization")!, fixture.other).feedOwner, fixture.societyId);
    return Response.json({ sha256: fileHash, parts: 2 });
  }
  if (url.startsWith("https://login.microsoftonline.com/")) return Response.json({ access_token: "fixture", token_type: "Bearer", expires_in: 3600 });
  graph.push(url);
  return new Response("fixture bytes");
};
try {
  for (const path of ["manifest.json", "snapshots/20261018T150000Z-56ff28d1550f/catalog.part-000", "files/" + fileHash, "files/" + fileHash + ".part-002", "files/" + "f".repeat(64) + ".part-000"]) {
    assert.equal((await blob(path)).status, 403);
  }
  assert.deepEqual(graph, []);
  const download = await blob("files/" + fileHash + ".part-001");
  assert.equal(download.status, 200, await download.text());
  assert.equal(graph[0], "https://graph.microsoft.com/v1.0/drives/synthetic/root:/" + fixture.folder + "/files/" + fileHash + ".part-001:/content");
} finally {
  globalThis.fetch = originalFetch;
}
await t.run(ctx => ctx.db.patch(fixture.other, { disabledModules: [] }));
await assert.rejects(buyer.action(api.procurementCatalogActions.grant, recipient), /disabled/);
await t.run(ctx => ctx.db.patch(fixture.other, { disabledModules: ["+procurementReview"] }));
assert.equal((await buyer.query(api.procurementFeeds.settings, recipient)).feedOwner, fixture.societyId);
await owner.mutation(api.procurementFeeds.share, { ...share, enabled: false });
assert.equal((await buyer.query(api.procurementCatalog.configuration, recipient)).baseUrl, null);
await assert.rejects(buyer.action(api.procurementCatalogActions.grant, recipient), /unavailable/);
await buyer.mutation(api.procurementFeeds.select, { ...recipient, feedOwner: null });
const restored = await buyer.query(api.procurementFeeds.settings, recipient);
assert.equal(restored.reader, "BUYER");
assert.deepEqual(restored.feeds, []);
assert.deepEqual(await buyer.query(api.procurementCatalog.configuration, recipient), { source: "convex", baseUrl: null });
assert.deepEqual(await t.run(ctx => ctx.db.get(fixture.societyId)), before);
assert.deepEqual(await t.run(ctx => ctx.db.get(publisherId)), publisherBefore);
const ownFolder = "Zoer/bc-bid-monitor/" + fixture.other;
await buyer.mutation(api.procurementReview.setFolder, { ...recipient, folder: ownFolder });
for (const key of ["TENANT_ID", "CLIENT_ID", "TRANSFER_HOSTS"]) process.env["PROCUREMENT_READER_BUYER_" + key] = process.env["PROCUREMENT_SHAREPOINT_" + key];
process.env.PROCUREMENT_READER_BUYER_DRIVE_ID = "recipient-drive";
const ownRequests: string[] = [];
globalThis.fetch = async input => {
  const url = String(input);
  if (url.startsWith("https://login.microsoftonline.com/")) return Response.json({ access_token: "fixture", token_type: "Bearer", expires_in: 3600 });
  ownRequests.push(url);
  return new Response("own file");
};
try {
  const ownFile = await blob("files/" + fileHash);
  assert.equal(ownFile.status, 200, await ownFile.text());
  assert.deepEqual(ownRequests, ["https://graph.microsoft.com/v1.0/drives/recipient-drive/root:/" + ownFolder + "/files/" + fileHash + ":/content"]);
} finally {
  globalThis.fetch = originalFetch;
}
await t.run(ctx => ctx.db.patch(fixture.societyId, { disabledModules: [] }));
await assert.rejects(reader.action(api.procurementCatalogActions.grant, args), /disabled/);
console.log("Catalog authority checks passed: scoped grants, settings permissions, immutable receipts, parity qualification, fallback and workspace-scoped retirement.");
