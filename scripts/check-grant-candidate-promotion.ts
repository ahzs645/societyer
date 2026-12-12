import assert from "node:assert/strict";
import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import schema from "../convex/schema";
import { grantFundingAmount } from "../shared/grantFundingAmount";
import {
  MemoryDb, LocalStoreDb, MemoryRowStore, PortableRuntime, definePortableMutation,
  definePortableQuery, makeCapabilities, type TransactionalDb,
} from "../shared/portable/index";
import {
  candidatesPortable, promoteCandidatePortable, setCandidateStatusPortable,
} from "../shared/functions/grantSources";

const iso = "2026-12-08T12:00:00.000Z";
const issuer = "https://grant-promotion.test";
const identity = (subject: string) => ({ subject, issuer, tokenIdentifier: `${issuer}|${subject}` });

assert.equal(grantFundingAmount({ amountMinCents: 0, amountMaxCents: 0, currency: "CAD" }), "0.00 CAD");
assert.equal(grantFundingAmount({ amountMinCents: 12500 }), "From 125.00");
assert.equal(grantFundingAmount({ amountMaxCents: 5000000, currency: "CAD" }), "Up to 50,000.00 CAD");
assert.equal(grantFundingAmount({ amountText: "As assessed", amountMaxCents: 5000000 }), "As assessed");
assert.equal(grantFundingAmount({ amountMaxCents: Number.NaN }), undefined);

async function seed(insert: (table: string, row: Record<string, unknown>) => Promise<string>) {
  const workspace = (name: string) => ({ name, isCharity: false, isMemberFunded: false, updatedAt: 0 });
  const societyId = await insert("societies", workspace("Grant workflow fixture"));
  const foreignSocietyId = await insert("societies", workspace("Other workspace"));
  const user = (societyId: string, subject: string, role: string) => insert("users", {
    societyId, email: `${subject}@example.test`, displayName: subject, role, status: "Active",
    authProvider: issuer, authSubject: subject, authIssuer: issuer, createdAtISO: iso,
  });
  const ownerId = await user(societyId, "owner", "Owner");
  const viewerId = await user(societyId, "viewer", "Viewer");
  await user(foreignSocietyId, "foreign", "Owner");
  const source = (societyId: string, name: string) => insert("grantSources", {
    societyId, libraryKey: "fixture-source", name, url: "https://example.test/funding",
    sourceType: "funder_site", eligibilityTags: [], topicTags: [], scrapeCadence: "weekly",
    trustLevel: "official", status: "active", createdAtISO: iso, updatedAtISO: iso,
  });
  const sourceId = await source(societyId, "Fixture funder programs");
  const foreignSourceId = await source(foreignSocietyId, "Foreign source");
  const foreignGrantId = await insert("grants", {
    societyId: foreignSocietyId, title: "Foreign grant", funder: "Foreign funder", status: "Prospecting", createdAtISO: iso,
  });
  const candidate = (changes: Record<string, unknown> = {}) => insert("grantOpportunityCandidates", {
    societyId, sourceId, title: "Community access 2027", funder: "Fixture Foundation", program: "Community access",
    opportunityUrl: "https://example.test/funding/2027", applicationDueDate: "2027-03-31",
    registrationDueDate: "2027-02-15", amountText: "Up to $50,000", amountMaxCents: 5_000_000,
    eligibilityText: "BC nonprofit organizations", description: "Accessible community projects.",
    confidence: "high", status: "New", sourceExternalIds: ["fixture:community-access:2027"],
    sourceKey: "fixture-source/community-access/2027", sourceRevision: "a".repeat(64),
    sourceObservedAtISO: iso, sourcePublicationId: "fixture-publication",
    sourceEvidence: [{ url: "https://example.test/funding/2027", kind: "html", title: "Program guide", quote: "Applications close March 31." }],
    fundingType: "grant", opportunityStatus: "open", currency: "CAD",
    rawSnapshot: { sourceTitle: "Community access 2027", sourceUrl: "https://example.test/funding/2027", applicationDeadlineText: "By 5 pm Pacific on March 31", registrationDeadlineText: "Register before applying" },
    createdAtISO: iso, updatedAtISO: iso, ...changes,
  });
  return {
    societyId, foreignSocietyId, ownerId, viewerId, sourceId,
    candidateId: await candidate(), rejectedId: await candidate({ status: "Rejected" }),
    duplicateId: await candidate({ status: "Duplicate" }),
    unknownDateId: await candidate({ applicationDueDate: "Rolling intake", registrationDueDate: "To be announced", funder: undefined }),
    numericAmountId: await candidate({ amountText: undefined, amountMinCents: 2_500_000 }),
    foreignSourceCandidateId: await candidate({ sourceId: foreignSourceId }),
    foreignLinkedCandidateId: await candidate({ linkedGrantId: foreignGrantId }),
    invalidId: await candidate({ title: " " }), disabledId: await candidate(), atomicId: await candidate(),
  };
}
type Ids = Awaited<ReturnType<typeof seed>>;
type Driver = {
  promote(id: string, actor?: "owner" | "viewer" | "foreign"): Promise<{ grantId: string; created: boolean }>;
  accept(id: string): Promise<unknown>;
  candidates(): Promise<any[]>;
  get(id: string, table: string): Promise<any>;
  patch(id: string, values: Record<string, unknown>): Promise<void>;
  remove(id: string): Promise<void>;
  count(): Promise<number>;
};

async function scenario(label: string, ids: Ids, driver: Driver) {
  await driver.accept(ids.candidateId);
  assert.equal(await driver.count(), 0, "Accept only changes queue status");
  const originalSnapshot = (await driver.get(ids.candidateId, "grantOpportunityCandidates")).rawSnapshot;
  const created = await driver.promote(ids.candidateId);
  assert.equal(created.created, true);
  assert.equal(await driver.count(), 1);
  const grant = await driver.get(created.grantId, "grants");
  assert.equal(grant.status, "Prospecting");
  assert.equal(grant.applicationDueDate, "2027-03-31");
  assert.deepEqual(grant.timelineEvents, [{ label: "Registration deadline", date: "2027-02-15" }]);
  assert.equal(grant.amountRequestedCents, undefined, "funding ceiling is not a request amount");
  assert.equal(grant.amountAwardedCents, undefined, "funding ceiling is not an award");
  assert.equal(grant.opportunityType, "grant");
  assert.ok(grant.sourceExternalIds.includes("fixture:community-access:2027"));
  assert.ok(grant.sourceExternalIds.includes(`grantCandidate:${ids.candidateId}`));
  assert.ok(grant.sourceExternalIds.includes("grantSource:fixture-source"));
  assert.match(grant.sourceNotes, /fixture-publication/);
  assert.match(grant.sourceNotes, /Applications close March 31/);
  assert.ok(grant.keyFacts.includes("Published funding: Up to $50,000"));
  assert.ok(grant.keyFacts.includes("Application deadline wording (source): By 5 pm Pacific on March 31"));
  assert.ok(grant.keyFacts.includes("Registration deadline wording (source): Register before applying"));
  assert.equal((await driver.get(ids.candidateId, "grantOpportunityCandidates")).linkedGrantId, created.grantId);
  assert.deepEqual((await driver.get(ids.candidateId, "grantOpportunityCandidates")).rawSnapshot, originalSnapshot);

  await driver.patch(created.grantId, { title: "Our application", status: "Drafting", amountRequestedCents: 1_200_000 });
  await driver.patch(ids.candidateId, { title: "Source updated title", applicationDueDate: "2027-04-15" });
  assert.deepEqual(await driver.promote(ids.candidateId), { grantId: created.grantId, created: false });
  const unchanged = await driver.get(created.grantId, "grants");
  assert.equal(unchanged.title, "Our application", "replay does not overwrite human edits");
  assert.equal(unchanged.applicationDueDate, "2027-03-31", "source changes do not overwrite the saved grant");
  assert.equal(unchanged.amountRequestedCents, 1_200_000);

  await driver.remove(created.grantId);
  assert.equal((await driver.candidates()).find(row => row._id === ids.candidateId).linkedGrantId, undefined, "deleted links are hidden so the UI can offer promotion again");
  const replacement = await driver.promote(ids.candidateId);
  assert.equal(replacement.created, true);
  assert.notEqual(replacement.grantId, created.grantId);
  assert.equal(await driver.count(), 1);

  const beforeDenials = await driver.count();
  await assert.rejects(driver.promote(ids.rejectedId), /Accept this opportunity/);
  await assert.rejects(driver.promote(ids.duplicateId), /Accept this opportunity/);
  await assert.rejects(driver.promote(ids.invalidId), /grant title/);
  await assert.rejects(driver.promote(ids.foreignSourceCandidateId), /not found/);
  await assert.rejects(driver.promote(ids.foreignLinkedCandidateId), /not found/);
  await assert.rejects(driver.promote(ids.disabledId, "viewer"), /Permission grants:write/);
  assert.equal(await driver.count(), beforeDenials, "denied or invalid promotion has no writes");
  await driver.patch(ids.societyId, { disabledModules: ["grants"] });
  await assert.rejects(driver.promote(ids.disabledId), /disabled/);
  await driver.patch(ids.societyId, { disabledModules: [] });
  assert.equal(await driver.count(), beforeDenials);

  const unknown = await driver.promote(ids.unknownDateId);
  const unresolved = await driver.get(unknown.grantId, "grants");
  assert.equal(unresolved.applicationDueDate, undefined, "unknown date text never becomes a date");
  assert.equal(unresolved.timelineEvents, undefined);
  assert.ok(unresolved.keyFacts.includes("Application deadline (source): Rolling intake"));
  assert.equal(unresolved.funder, "Funder not specified");
  const numeric = await driver.promote(ids.numericAmountId);
  const numericGrant = await driver.get(numeric.grantId, "grants");
  assert.ok(numericGrant.keyFacts.includes("Published funding: 25,000.00 CAD – 50,000.00 CAD"));
  assert.equal(numericGrant.amountRequestedCents, undefined);
  assert.equal(numericGrant.amountAwardedCents, undefined);
  await driver.accept(ids.rejectedId);
  assert.equal((await driver.promote(ids.rejectedId)).created, true, "explicit acceptance restores a rejected opportunity");
  console.log(`PASS ${label}: explicit promotion, retry, source evidence, edits, deleted-link recovery, dates and authority`);
}

for (const [label, db] of [
  ["MemoryDb", new MemoryDb()],
  ["LocalStoreDb", new LocalStoreDb(new MemoryRowStore())],
] as const) {
  const ids = await db.transaction(() => seed((table, row) => db.insert(table, row)));
  let failLink = false;
  const intercepted = new Proxy(db, {
    get(target, key, receiver) {
      if (key === "patch") return async (id: string, values: Record<string, unknown>) => {
        if (failLink && id === ids.atomicId && values.linkedGrantId) throw new Error("Simulated link failure");
        return target.patch(id, values);
      };
      const value = Reflect.get(target, key, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as TransactionalDb;
  const runtime = (actor: "owner" | "viewer" = "owner") => new PortableRuntime({
    db: intercepted, capabilities: makeCapabilities({}),
    principalProvider: () => ({ kind: "user", runtime: "test", assurance: "trusted-workspace", ...identity(actor),
      userId: actor === "owner" ? ids.ownerId : ids.viewerId, societyId: ids.societyId }),
  }).register(definePortableMutation({ name: "grantSources:promoteCandidate", applicationPolicy: true, handler: promoteCandidatePortable }))
    .register(definePortableMutation({ name: "grantSources:setCandidateStatus", applicationPolicy: true, handler: setCandidateStatusPortable }))
    .register(definePortableQuery({ name: "grantSources:candidates", applicationPolicy: true, handler: candidatesPortable }));
  const driver: Driver = {
    promote: (candidateId, actor = "owner") => runtime(actor === "viewer" ? "viewer" : "owner").runMutation("grantSources:promoteCandidate", { candidateId }),
    accept: candidateId => runtime().runMutation("grantSources:setCandidateStatus", { candidateId, status: "Accepted" }),
    candidates: () => runtime().runQuery("grantSources:candidates", { societyId: ids.societyId }),
    get: (id, table) => db.get(id, table),
    patch: (id, values) => db.transaction(() => db.patch(id, values)),
    remove: id => db.transaction(() => db.delete(id)),
    count: async () => (await db.query("grants").withIndex("by_society", q => q.eq("societyId", ids.societyId)).collect()).length,
  };
  await scenario(label, ids, driver);
  const before = await driver.count();
  failLink = true;
  await assert.rejects(driver.promote(ids.atomicId), /Simulated link failure/);
  assert.equal(await driver.count(), before, "failed candidate link rolls back the inserted grant");
  assert.equal((await driver.get(ids.atomicId, "grantOpportunityCandidates")).linkedGrantId, undefined);
  failLink = false;
  assert.equal((await driver.promote(ids.atomicId)).created, true);
  console.log(`PASS ${label}: failed multi-row promotion rolls back atomically`);
}

process.env.AUTH_MODE = "better-auth";
process.env.VITE_AUTH_MODE = "better-auth";
process.env.BETTER_AUTH_BASE_URL = issuer;
const t = convexTest(schema, {
  "./_generated/api.js": () => import("../convex/_generated/api.js"),
  "./_generated/server.js": () => import("../convex/_generated/server.js"),
  "./grantSources.js": () => import("../convex/grantSources"),
} as any);
const ids = await t.run(ctx => seed((table, row) => ctx.db.insert(table as any, row as any)));
const promote = makeFunctionReference<"mutation">("grantSources:promoteCandidate");
const setStatus = makeFunctionReference<"mutation">("grantSources:setCandidateStatus");
const candidates = makeFunctionReference<"query">("grantSources:candidates");
const native: Driver = {
  promote: (candidateId, actor = "owner") => t.withIdentity(identity(actor)).mutation(promote, { candidateId }),
  accept: candidateId => t.withIdentity(identity("owner")).mutation(setStatus, { candidateId, status: "Accepted" }),
  candidates: () => t.withIdentity(identity("owner")).query(candidates, { societyId: ids.societyId }),
  get: id => t.run(ctx => ctx.db.get(id as any)),
  patch: (id, values) => t.run(ctx => ctx.db.patch(id as any, values)),
  remove: id => t.run(ctx => ctx.db.delete(id as any)),
  count: () => t.run(async ctx => (await ctx.db.query("grants").withIndex("by_society", q => q.eq("societyId", ids.societyId as any)).collect()).length),
};
await scenario("native Convex", ids, native);
const before = await native.count();
await assert.rejects(native.promote(ids.disabledId, "foreign"), /not found|membership|authorized|Permission/i);
assert.equal(await native.count(), before, "another workspace cannot promote this candidate");
console.log("PASS native Convex: cross-workspace caller denied with no writes");
