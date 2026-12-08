/** Real Convex transactions and HTTP for the bounded grants publication bridge. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { anyApi } from "convex/server";
import { convexTest } from "convex-test";
import schema from "../convex/schema";
import type { Id } from "../convex/_generated/dataModel";
import { BUILT_IN_GRANT_SOURCES } from "../shared/grantSourceLibrary";
import {
  GRANT_LIMITS, jsonBytes, opportunityKey, opportunityRevision, parseOpportunity, parseSourceReceipt,
  sha256, stableStringify, type GrantOpportunity, type GrantSourceReceipt,
} from "../shared/grantDiscovery/protocol";
import { sourceCandidatePatch } from "../shared/grantDiscovery/merge";

const iso = (offset = 0) => new Date(Date.now() - 120_000 + offset).toISOString();
const sourceA = BUILT_IN_GRANT_SOURCES[0].libraryKey, sourceB = BUILT_IN_GRANT_SOURCES[1].libraryKey;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const digest = (value: unknown) => hash(stableStringify(value));
const opportunity = (programId = "community-access", changes: Partial<GrantOpportunity> = {}): GrantOpportunity => ({
  sourceId: sourceA, programId, intakeId: "2027", title: "Community access grant", funder: "Fixture foundation",
  opportunityUrl: "https://funding.example.test/community-access", fundingType: "grant", opportunityStatus: "open",
  observedAtISO: iso(), applicationDueDate: "2027-03-31", registrationDueDate: "2027-02-15",
  applicationDeadlineText: "Submit by 5 pm Pacific on March 31.", amountText: "Up to $50,000", amountMaxCents: 5_000_000,
  currency: "CAD", evidence: [{ url: "https://funding.example.test/community-access", kind: "page", quote: "Applications close March 31." }],
  ...changes,
});
const receipt = (recordsFound: number, changes: Partial<GrantSourceReceipt> = {}): GrantSourceReceipt => ({
  sourceId: sourceA, runId: "fixture-run", status: "complete", observedAtISO: iso(), recordsFound,
  detailsProcessed: recordsFound, documentsProcessed: 0, warnings: [], ...changes,
});

// The digest is canonical, and source revision intentionally excludes polling time.
assert.equal(stableStringify({ b: 2, a: [true, null, { z: 1, x: "é" }] }), '{"a":[true,null,{"x":"é","z":1}],"b":2}');
assert.equal(await sha256("grants\n🧭"), hash("grants\n🧭"));
const sample = opportunity();
assert.deepEqual(parseOpportunity(sample), sample);
assert.equal(await opportunityRevision(sample), await opportunityRevision({ ...sample, observedAtISO: iso(5000) }));
assert.notEqual(await opportunityRevision(sample), await opportunityRevision({ ...sample, opportunityStatus: "closed" }));
const firstCapture = { ...sample, evidence: [{ ...sample.evidence[0], sha256: "a".repeat(64) }] };
const laterCapture = { ...firstCapture, observedAtISO: iso(5000), evidence: [{ ...sample.evidence[0], sha256: "b".repeat(64) }] };
assert.equal(await opportunityRevision(firstCapture), await opportunityRevision(laterCapture), "dynamic capture bytes do not change extracted facts");
assert.notEqual(await opportunityRevision(firstCapture), await opportunityRevision({ ...firstCapture, evidence: [{ ...firstCapture.evidence[0], quote: "A revised funding rule." }] }));
const capturedCandidate = sourceCandidatePatch(firstCapture, await opportunityRevision(firstCapture), "capture-1", iso())!;
const captureRefresh = sourceCandidatePatch(laterCapture, await opportunityRevision(laterCapture), "capture-2", iso(5000), capturedCandidate)!;
assert.deepEqual(captureRefresh.sourceEvidence, laterCapture.evidence, "the latest capture provenance is retained");
assert.deepEqual(captureRefresh.rawSnapshot, laterCapture);
assert.equal(captureRefresh.sourceChangedAtISO, undefined); assert.equal(captureRefresh.sourceChangeFields, undefined);
assert.notEqual(opportunityKey(sample), opportunityKey({ ...sample, intakeId: "2028" }));
assert.notEqual(opportunityKey({ ...sample, programId: "a:b", intakeId: "c" }), opportunityKey({ ...sample, programId: "a", intakeId: "b:c" }));
for (const date of ["2027-02-29", "2026-02-31T12:00:00Z", "2026-04-31T12:00-07:00", "2026-12-01T24:00Z", "2026-12-01T12:61Z", "2026-12-01T12:00:60Z", "2026-12-01T12:00+24:00", "Spring 2027"]) {
  assert.throws(() => parseOpportunity({ ...sample, applicationDueDate: date }), Error, `invalid date ${date}`);
}
for (const date of ["2028-02-29", "2028-02-29T17:00-08:00", "2028-02-29T17:00:30.125Z"]) {
  assert.equal(parseOpportunity({ ...sample, applicationDueDate: date }).applicationDueDate, date);
}
for (const observedAtISO of ["2026-02-31T12:00:00Z", "2026-12-01T24:00:00Z", "2026-12-01T12:00:00-08:00"]) {
  assert.throws(() => parseOpportunity({ ...sample, observedAtISO }), /UTC/);
  assert.throws(() => parseSourceReceipt({ ...receipt(1), observedAtISO }), /UTC/);
}
for (const opportunityUrl of ["http://funding.example.test", "https://127.0.0.1/", "https://[::1]/", "https://a.localhost/", "https://u:p@example.test/", "javascript:alert(1)"]) {
  assert.throws(() => parseOpportunity({ ...sample, opportunityUrl }), Error, opportunityUrl);
}
for (const bad of [
  { ...sample, extra: true }, { ...sample, fundingType: "donation" }, { ...sample, opportunityStatus: "guaranteed" },
  { ...sample, evidence: [] }, { ...sample, evidence: Array.from({ length: 9 }, () => sample.evidence[0]) },
  { ...sample, amountMinCents: 600, amountMaxCents: 500 }, { ...sample, amountMaxCents: 0.5 },
  { ...sample, amountMaxCents: Number.MAX_SAFE_INTEGER + 1 }, { ...sample, currency: "cad" },
]) assert.throws(() => parseOpportunity(bad), Error);
assert.throws(() => parseOpportunity({ ...sample, title: "🧭".repeat(200), description: "é".repeat(1400), eligibilityText: "é".repeat(1400) }), /compact publication/);
const previous = { ...sourceCandidatePatch(sample, await opportunityRevision(sample), "p1", iso()), linkedGrantId: "grant-1", status: "Rejected", riskFlags: ["Human review"] };
const evidenceChange = { ...sample, applicationDeadlineText: "Deadline to be announced.", evidence: [{ ...sample.evidence[0], quote: "Intake is paused." }] };
const changed = sourceCandidatePatch(evidenceChange, await opportunityRevision(evidenceChange), "p2", iso(5000), previous)!;
assert.deepEqual(changed.sourceChangeFields, ["applicationDeadlineText", "sourceEvidence"]);
assert.equal(changed.linkedGrantId, undefined); assert.equal(changed.status, undefined); assert.equal(changed.riskFlags, undefined);
assert.equal(sourceCandidatePatch({ ...sample, observedAtISO: iso(-60_000) }, "revision", "old", iso(), previous), null);
console.log("PASS grants protocol: canonical hashes, stable identities, strict dates, evidence, UTF-8 size bounds and source-only patches");

const issuer = "https://grant-publisher.test";
Object.assign(process.env, { AUTH_MODE: "better-auth", VITE_AUTH_MODE: "better-auth", BETTER_AUTH_BASE_URL: issuer, CONVEX_SITE_URL: issuer });
const t = convexTest(schema, {
  "./_generated/api.js": () => import("../convex/_generated/api"), "./_generated/server.js": () => import("../convex/_generated/server"),
  "./authorization.js": () => import("../convex/authorization"), "./http.js": () => import("../convex/http"),
  "./grantPublisher.js": () => import("../convex/grantPublisher"), "./grantSources.js": () => import("../convex/grantSources"),
} as Record<string, () => Promise<unknown>>);
const api = anyApi;
const fixture = await t.run(async ctx => {
  const make = (name: string) => ctx.db.insert("societies", { name, isCharity: false, isMemberFunded: false, updatedAt: Date.now() });
  const societyId = await make("Grant discovery fixture"), other = await make("Other workspace");
  const users: Record<string, Id<"users">> = {};
  for (const [subject, role, scope] of [["owner", "Owner", societyId], ["viewer", "Viewer", societyId], ["other", "Owner", other]] as const) {
    users[subject] = await ctx.db.insert("users", { societyId: scope, email: `${subject}@example.test`, displayName: subject, role, status: "Active", authProvider: "better-auth", authIssuer: issuer, authSubject: subject, createdAtISO: iso() });
  }
  return { societyId, other, users };
});
const owner = t.withIdentity({ subject: "owner", issuer }), viewer = t.withIdentity({ subject: "viewer", issuer }), outsider = t.withIdentity({ subject: "other", issuer });
const scope = { societyId: fixture.societyId }, key1 = "a1".repeat(32), key2 = "b2".repeat(32), otherKey = "c3".repeat(32);
let key = key1;
const settings = () => owner.query(api.grantPublisher.settings, scope);
const dispatch = (operation: string, data?: unknown, bearer = key) => t.mutation(api.grantPublisher.dispatch, { keyHash: hash(bearer), operation, ...(data === undefined ? {} : { data }) });
const call = async (operation: string, data?: unknown, bearer = key) => {
  const response = await dispatch(operation, data, bearer); assert.equal(response.status, "ok"); return response.result;
};
const http = (bearer: string | null, body: unknown, raw?: string) => t.fetch("/grant-publisher", {
  method: "POST", headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: raw ?? JSON.stringify(body),
});
const httpCall = async (operation: string, data: unknown, bearer = key) => {
  const response = await http(bearer, { operation, data });
  assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
  return response.json();
};
const candidates = () => t.run(ctx => ctx.db.query("grantOpportunityCandidates").withIndex("by_society", q => q.eq("societyId", fixture.societyId)).collect());
const publication = (id: string) => t.run(ctx => ctx.db.query("grantDiscoveryPublications").withIndex("by_society_publication", q => q.eq("societyId", fixture.societyId).eq("publicationId", id)).unique());
const sourceHealth = () => t.run(ctx => ctx.db.query("grantDiscoverySourceHealth").withIndex("by_society_source", q => q.eq("societyId", fixture.societyId).eq("sourceId", sourceA)).unique());
const batchData = (publicationId: string, batchIndex: number, records: GrantOpportunity[]) => ({ publicationId, batchIndex, records, sha256: digest(records) });
const commitData = (publicationId: string, batches: GrantOpportunity[][]) => ({ publicationId, batchCount: batches.length, recordCount: batches.flat().length, sha256: digest(batches.map(digest)) });
const beginData = async (publicationId: string, sources: GrantSourceReceipt[]) => ({ protocol: 1, publicationId, sources, expectedPreviousPublicationId: (await call("status")).latestPublicationId });
async function stage(id: string, batches: GrantOpportunity[][], sources = [receipt(batches.flat().length)]) {
  const begin = await beginData(id, sources); await call("begin", begin);
  for (let i = 0; i < batches.length; i++) await call("batch", batchData(id, i, batches[i]));
  return commitData(id, batches);
}

assert.equal(await settings(), null);
await assert.rejects(t.mutation(api.grantPublisher.configure, { ...scope, keyHash: hash(key1), sourceIds: [sourceA] }), /sign|auth|identity/i);
await assert.rejects(viewer.mutation(api.grantPublisher.configure, { ...scope, keyHash: hash(key1), sourceIds: [sourceA] }), /permission|access|settings/i);
await assert.rejects(outsider.mutation(api.grantPublisher.configure, { ...scope, keyHash: hash(key1), sourceIds: [sourceA] }), /access|membership|workspace|bound|permission/i);
await assert.rejects(owner.mutation(api.grantPublisher.configure, { ...scope, keyHash: hash(key1) }), /Choose.*sources/);
await assert.rejects(owner.mutation(api.grantPublisher.configure, { ...scope, sourceIds: [sourceA] }), /key first/);
for (const fields of [{ keyHash: "A".repeat(64), sourceIds: [sourceA] }, { keyHash: hash(key1), sourceIds: [] }, { keyHash: hash(key1), sourceIds: [sourceA, sourceA] }, { keyHash: hash(key1), sourceIds: ["not-in-library"] }]) {
  await assert.rejects(owner.mutation(api.grantPublisher.configure, { ...scope, ...fields }));
}
await owner.mutation(api.grantPublisher.configure, { ...scope, keyHash: hash(key1), sourceIds: [sourceA, sourceB] });
await assert.rejects(outsider.mutation(api.grantPublisher.configure, { societyId: fixture.other, keyHash: hash(key1), sourceIds: [sourceA] }), /different.*key/);
assert.equal((await settings()).lastUsedAt, null);
assert.equal(JSON.stringify(await settings()).includes(hash(key1)), false, "Settings never returns the key hash");
for (const denied of [null, key1.toUpperCase(), "f".repeat(64), "a".repeat(63)]) assert.equal((await http(denied, { operation: "status" })).status, 403);
const deniedMalformed = await http("f".repeat(64), null, "{not json");
assert.equal(deniedMalformed.status, 403); assert.deepEqual(await deniedMalformed.json(), { error: "Access denied." });
const statusResponse = await http(key1, { operation: "status" });
assert.equal(statusResponse.status, 200); assert.equal(statusResponse.headers.get("cache-control"), "no-store");
assert.equal(statusResponse.headers.get("access-control-allow-origin"), null);
const status = await statusResponse.json() as any;
assert.equal(status.connection.societyId, fixture.societyId); assert.deepEqual(status.sourceIds, [sourceA, sourceB]); assert.deepEqual(status.limits, GRANT_LIMITS);
assert.equal((await http(key1, null, "{not json")).status, 400);
assert.equal((await http(key1, { operation: "status", extra: true })).status, 400);
assert.equal((await http(key1, { operation: "status", data: { padding: "x".repeat(GRANT_LIMITS.requestBytes) } })).status, 400);
assert.equal((await http(key1, { operation: "unknown" })).status, 409);
assert.equal((await http(key1, { operation: "status", data: [] })).status, 409);
assert.deepEqual(await dispatch("status", undefined, "f".repeat(64)), { status: "denied" });
console.log("PASS publisher authority: scoped hashed keys, settings permissions, authenticated HTTP, no-store errors and request bounds");

const r1 = opportunity(), r2 = opportunity("youth-access"), batches = [[r1], [r2]];
const begin = await beginData("first", [receipt(2)]);
await assert.rejects(call("begin", { ...begin, societyId: fixture.other }), /Unexpected/);
await assert.rejects(call("begin", { ...begin, sources: [receipt(2, { sourceId: "not-in-library" })] }), /subscription/);
await assert.rejects(call("begin", { ...begin, sources: [receipt(2), receipt(2)] }), /Duplicate/);
await assert.rejects(call("begin", { ...begin, sources: [receipt(2, { observedAtISO: new Date(Date.now() + 600_000).toISOString() })] }), /future/);
await call("begin", begin); assert.equal((await candidates()).length, 0);
await assert.rejects(call("begin", { ...begin, sources: [receipt(3)] }), /different manifest/);
await assert.rejects(call("begin", { ...begin, publicationId: "competing" }), /pending publication/);
await assert.rejects(call("batch", batchData("first", 1, [r1])), /sequentially/);
await assert.rejects(call("batch", { ...batchData("first", 0, [r1]), sha256: "0".repeat(64) }), /digest mismatch/);
await assert.rejects(call("batch", batchData("first", 0, [{ ...r1, sourceId: sourceB }])), /declared source/);
await assert.rejects(call("batch", batchData("first", 0, Array.from({ length: GRANT_LIMITS.recordsPerBatch + 1 }, () => r1))), /batch size/);
await assert.rejects(call("batch", batchData("first", GRANT_LIMITS.batches, [r1])), /batch index/);
await call("batch", batchData("first", 0, [r1]));
assert.equal((await call("batch", batchData("first", 0, [r1]))).replay, true);
await assert.rejects(call("batch", batchData("first", 0, [{ ...r1, title: "Changed" }])), /different records/);
assert.equal((await publication("first"))!.recordCount, 1); assert.equal((await candidates()).length, 0, "staged records remain invisible");
await assert.rejects(call("commit", commitData("first", batches)), /incomplete/);
await assert.rejects(call("commit", { ...commitData("first", batches), recordCount: GRANT_LIMITS.records + 1 }), /record count/);
await call("batch", batchData("first", 1, [r2]));
await assert.rejects(call("commit", { ...commitData("first", batches), sha256: "0".repeat(64) }), /digest/);
assert.equal((await candidates()).length, 0, "rejected commits publish nothing");
const committed = await call("commit", commitData("first", batches));
assert.equal(committed.inserted, 2); assert.equal(committed.updated, 0);
assert.deepEqual(await call("commit", commitData("first", batches)), committed, "commit retry replays the receipt");
assert.equal((await call("begin", begin)).state, "committed", "begin retry after commit is idempotent");
assert.equal((await call("batch", batchData("first", 0, [r1]))).replay, true);
await assert.rejects(call("commit", { ...commitData("first", batches), recordCount: 1 }), /conflicts/);
assert.equal((await candidates()).length, 2);
assert.equal((await t.run(ctx => ctx.db.query("grants").collect())).length, 0, "publisher never creates pipeline grants");
console.log("PASS publication protocol: frozen manifests, sequential batches, digest checks, invisible staging, atomic commit and exact retries");

const firstCandidates = await candidates(), c1 = firstCandidates.find(row => row.sourceKey === opportunityKey(r1))!, c2 = firstCandidates.find(row => row.sourceKey === opportunityKey(r2))!;
const promoted = await owner.mutation(api.grantSources.promoteCandidate, { candidateId: c1._id });
await t.run(async ctx => {
  await ctx.db.patch(promoted.grantId, { title: "Our application title", notes: "Board approved our next step" });
  await ctx.db.patch(c1._id, { status: "Reviewing", riskFlags: ["Human follow-up"], sourceExternalIds: [...c1.sourceExternalIds, "manual:reference"] });
  await ctx.db.patch(c2._id, { status: "Rejected" });
});
const savedGrant = await t.run(ctx => ctx.db.get(promoted.grantId));
const newer = { ...r1, title: "Published title changed", observedAtISO: iso(30_000), applicationDeadlineText: "Revised deadline to be announced." };
delete (newer as Partial<GrantOpportunity>).applicationDueDate;
const sameFacts = { ...r2, observedAtISO: iso(30_000) }, nextIntake = { ...r1, intakeId: "2028", observedAtISO: iso(30_000) };
const secondCommit = await stage("second", [[newer, sameFacts, nextIntake]], [receipt(3, { observedAtISO: newer.observedAtISO })]);
const updated = await call("commit", secondCommit);
assert.deepEqual([updated.inserted, updated.updated, updated.unchanged, updated.stale], [1, 1, 1, 0]);
const factChangeAt = (await t.run(ctx => ctx.db.get(c1._id)))!.sourceChangedAtISO;
const captureOnly = { ...newer, observedAtISO: iso(35_000), evidence: newer.evidence.map(item => ({ ...item, sha256: "c".repeat(64) })) };
const recaptured = await call("commit", await stage("capture-refresh", [[captureOnly]], [receipt(1, { observedAtISO: captureOnly.observedAtISO })]));
assert.deepEqual([recaptured.updated, recaptured.unchanged], [0, 1], "recaptured page bytes alone do not create a factual change");
const after = await candidates(), fresh = after.find(row => row._id === c1._id)!;
assert.equal(fresh.title, newer.title); assert.equal(fresh.applicationDueDate, undefined, "removed source facts are cleared");
assert.equal(fresh.sourceChangedAtISO, factChangeAt); assert.equal(fresh.sourceEvidence![0].sha256, "c".repeat(64));
assert.equal(fresh.rawSnapshot.evidence[0].sha256, "c".repeat(64));
assert.equal(fresh.status, "Reviewing"); assert.equal(fresh.linkedGrantId, promoted.grantId);
assert.deepEqual(fresh.riskFlags, ["Human follow-up"]); assert.ok(fresh.sourceExternalIds.includes("manual:reference"));
assert.ok(fresh.sourceChangeFields?.includes("applicationDueDate")); assert.ok(fresh.sourceChangeFields?.includes("applicationDeadlineText"));
assert.equal(after.find(row => row._id === c2._id)!.status, "Rejected");
assert.deepEqual(await t.run(ctx => ctx.db.get(promoted.grantId)), savedGrant, "source refresh never edits a pipeline grant");
assert.equal((await owner.mutation(api.grantSources.promoteCandidate, { candidateId: c1._id })).grantId, promoted.grantId);
const healthBefore = await sourceHealth(), candidateBefore = fresh;
const stale = await stage("stale", [[{ ...r1, title: "Old cached title", observedAtISO: iso(-60_000) }]], [receipt(1, { observedAtISO: iso(-60_000) })]);
assert.equal((await call("commit", stale)).stale, 1);
assert.deepEqual(await t.run(ctx => ctx.db.get(c1._id)), candidateBefore); assert.deepEqual(await sourceHealth(), healthBefore);
await call("commit", await stage("failed-source", [], [receipt(0, { status: "failed", observedAtISO: iso(40_000), warnings: ["Source unavailable"] })]));
assert.equal((await sourceHealth())!.receipt.status, "failed"); assert.equal((await candidates()).length, 3);
console.log("PASS refresh semantics: stable source identity, distinct intakes, stale rejection, source health, human decisions and linked grants preserved");

const duplicate = await stage("duplicate-record", [[r1, r1]]);
await assert.rejects(call("commit", duplicate), /duplicate/);
await call("abort", { publicationId: "duplicate-record" });
const wrongCoverage = await stage("wrong-coverage", [[r1]], [receipt(2)]);
await assert.rejects(call("commit", wrongCoverage), /coverage/);
await call("abort", { publicationId: "wrong-coverage" });

// Make a late commit operation fail after the first new candidate was inserted.
// The native transaction must roll back that insert and leave staging retryable.
const colliding = opportunity("collision"), newRecord = opportunity("atomic-first");
const collisionIds = await t.run(async ctx => Promise.all([1, 2].map(index => ctx.db.insert("grantOpportunityCandidates", {
  societyId: fixture.societyId, sourceKey: opportunityKey(colliding), title: `Colliding ${index}`, confidence: "low", status: "New", sourceExternalIds: [], createdAtISO: iso(), updatedAtISO: iso(),
}))));
const atomic = await stage("atomic", [[newRecord, colliding]]), beforeAtomic = await candidates(), latestBeforeAtomic = (await call("status")).latestPublicationId;
await assert.rejects(call("commit", atomic), /unique|more than one|multiple/i);
assert.deepEqual(await candidates(), beforeAtomic, "a late failure rolls back earlier candidate writes");
assert.equal((await publication("atomic"))!.state, "staging"); assert.equal((await call("status")).latestPublicationId, latestBeforeAtomic);
await t.run(async ctx => { for (const id of collisionIds) await ctx.db.delete(id); });
assert.equal((await call("commit", atomic)).inserted, 2, "the same staged publication can retry after the conflict is resolved");

// Individually valid, maximum-sized records still respect the cumulative cap.
const padded: GrantOpportunity = { sourceId: sourceA, programId: "cap-000", intakeId: "2027", title: "x", opportunityUrl: "https://funding.example.test/cap",
  fundingType: "grant", opportunityStatus: "open", observedAtISO: iso(), description: "x", eligibilityText: "x", amountText: "x",
  evidence: [{ url: "https://funding.example.test/cap", kind: "page", quote: "x" }] };
for (const [field, max] of [["description", 1400], ["eligibilityText", 1400], ["title", 400], ["amountText", 400]] as const) {
  const current = padded[field]!.length;
  padded[field] = "x".repeat(current + Math.min(max - current, GRANT_LIMITS.recordBytes - jsonBytes(padded)));
}
const quoteLength = padded.evidence[0].quote!.length;
padded.evidence[0].quote = "x".repeat(quoteLength + Math.min(512 - quoteLength, GRANT_LIMITS.recordBytes - jsonBytes(padded)));
assert.equal(jsonBytes(parseOpportunity(padded)), GRANT_LIMITS.recordBytes);
await call("begin", await beginData("byte-cap", [receipt(GRANT_LIMITS.records)]));
const capBatch = (index: number) => Array.from({ length: GRANT_LIMITS.recordsPerBatch }, (_, offset) => ({ ...padded, programId: `cap-${String(index * GRANT_LIMITS.recordsPerBatch + offset).padStart(3, "0")}` }));
for (let index = 0; index < GRANT_LIMITS.batches - 1; index++) await call("batch", batchData("byte-cap", index, capBatch(index)));
const capped = await publication("byte-cap");
await assert.rejects(call("batch", batchData("byte-cap", GRANT_LIMITS.batches - 1, capBatch(GRANT_LIMITS.batches - 1))), /import limit/);
assert.deepEqual(await publication("byte-cap"), capped, "an oversized cumulative batch writes nothing");
await call("abort", { publicationId: "byte-cap" });

const expired = await stage("expires", [[opportunity("expired")]]);
await t.run(async ctx => { const row = await ctx.db.query("grantDiscoveryPublications").withIndex("by_society_publication", q => q.eq("societyId", fixture.societyId).eq("publicationId", "expires")).unique(); await ctx.db.patch(row!._id, { expiresAt: 1 }); });
await assert.rejects(call("commit", expired), /expired/);
const candidatesBeforeSweep = await candidates();
await t.mutation(api.grantPublisher.sweep, {});
assert.equal(await publication("expires"), null); assert.equal((await call("status")).pendingPublicationId, null);
assert.deepEqual(await candidates(), candidatesBeforeSweep, "transport cleanup leaves discovered opportunities intact");
console.log("PASS failure recovery: duplicate identities, truthful coverage, late-transaction rollback and expired staging cleanup");

await call("begin", await beginData("subscription-change", [receipt(0)]));
await owner.mutation(api.grantPublisher.configure, { ...scope, sourceIds: [sourceB] });
assert.equal((await publication("subscription-change"))!.state, "aborted");
await assert.rejects(call("begin", { ...await beginData("outside-subscription", [receipt(0)]) }), /subscription/);
await owner.mutation(api.grantPublisher.configure, { ...scope, sourceIds: [sourceA] });
await call("begin", await beginData("rotation", [receipt(0)]));
await owner.mutation(api.grantPublisher.configure, { ...scope, keyHash: hash(key2) }); key = key2;
assert.equal((await publication("rotation"))!.state, "aborted");
assert.equal((await http(key1, { operation: "status" })).status, 403);
assert.equal((await settings()).lastUsedAt, null);
await assert.rejects(call("commit", commitData("rotation", [])), /belong|aborted/);
await owner.mutation(api.grantPublisher.configure, { ...scope, enabled: false }); assert.equal((await http(key2, { operation: "status" })).status, 403);
await owner.mutation(api.grantPublisher.configure, { ...scope, enabled: true }); assert.equal((await http(key2, { operation: "status" })).status, 200);
for (const patch of [{ role: "Viewer" }, { status: "Inactive" }, { societyId: fixture.other }]) {
  await t.run(ctx => ctx.db.patch(fixture.users.owner, patch)); assert.equal((await http(key2, { operation: "status" })).status, 403);
  await t.run(ctx => ctx.db.patch(fixture.users.owner, { role: "Owner", status: "Active", societyId: fixture.societyId }));
}
for (const patch of [{ disabledModules: ["grants"] }, { deletionRequestedAtISO: iso() }]) {
  await t.run(ctx => ctx.db.patch(fixture.societyId, patch)); assert.equal((await http(key2, { operation: "status" })).status, 403);
  await t.run(ctx => ctx.db.patch(fixture.societyId, { disabledModules: [], deletionRequestedAtISO: undefined }));
}
await outsider.mutation(api.grantPublisher.configure, { societyId: fixture.other, keyHash: hash(otherKey), sourceIds: [sourceA] });
const otherBegin = { protocol: 1, publicationId: "first", sources: [receipt(1)], expectedPreviousPublicationId: null };
await httpCall("begin", otherBegin, otherKey); await httpCall("batch", batchData("first", 0, [r1]), otherKey); await httpCall("commit", commitData("first", [[r1]]), otherKey);
assert.equal((await t.run(ctx => ctx.db.query("grantOpportunityCandidates").withIndex("by_society", q => q.eq("societyId", fixture.other)).collect())).length, 1);
assert.deepEqual(await candidates(), candidatesBeforeSweep, "a separate connection cannot edit this workspace");
await assert.rejects(viewer.mutation(api.grantPublisher.revoke, scope), /permission|settings|access/i);
await owner.mutation(api.grantPublisher.revoke, scope); assert.equal(await settings(), null);
assert.equal((await http(key2, { operation: "status" })).status, 403);
assert.equal((await http(otherKey, { operation: "status" })).status, 200);
assert.ok(jsonBytes(sample) < GRANT_LIMITS.recordBytes);
console.log("PASS key lifecycle: changed subscriptions, rotation, revocation, creator membership, disabled/deleted workspaces and cross-workspace isolation");
