/** Cross-repository fixture: real plugin preparation/publisher → Societyer HTTP → pipeline. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { convexTest } from "convex-test";
import { anyApi } from "convex/server";
import schema from "../convex/schema";
import { sha256 } from "../shared/grantDiscovery/protocol";

const pluginRoot = resolve(process.env.ZOER_GRANTS_PLUGIN_ROOT ?? "../zoer-plugin-grants");
assert.equal(readFileSync(resolve(pluginRoot, "src/protocol.ts"), "utf8"), readFileSync(new URL("../shared/grantDiscovery/protocol.ts", import.meta.url), "utf8"), "The plugin and receiver use the exact same protocol source");
const pluginImport = (path: string) => import(pathToFileURL(resolve(pluginRoot, path)).href);
const [{ MemoryCatalog, fakeContext, grant, collection, definition }, { saveCollection }, { preparePublication }, { startPublication, publishStep }] = await Promise.all([
  pluginImport("tests/helpers.ts"), pluginImport("src/catalog.ts"), pluginImport("src/publication.ts"), pluginImport("src/publisher.ts"),
]);

const issuer = "https://grants-integration.test";
Object.assign(process.env, { AUTH_MODE: "better-auth", VITE_AUTH_MODE: "better-auth", BETTER_AUTH_BASE_URL: issuer, CONVEX_SITE_URL: issuer });
const t = convexTest(schema, {
  "./_generated/api.js": () => import("../convex/_generated/api"), "./_generated/server.js": () => import("../convex/_generated/server"),
  "./authorization.js": () => import("../convex/authorization"), "./http.js": () => import("../convex/http"),
  "./grantPublisher.js": () => import("../convex/grantPublisher"), "./grantSources.js": () => import("../convex/grantSources"),
} as Record<string, () => Promise<unknown>>);
const societyId = await t.run(async ctx => {
  const id = await ctx.db.insert("societies", { name: "Plugin integration fixture", isCharity: false, isMemberFunded: false, updatedAt: Date.now() });
  await ctx.db.insert("users", { societyId: id, email: "owner@example.test", displayName: "Fixture owner", role: "Owner", status: "Active", authProvider: "better-auth", authIssuer: issuer, authSubject: "owner", createdAtISO: new Date().toISOString() });
  return id;
});
const api = anyApi, owner = t.withIdentity({ subject: "owner", issuer }), key = "d4".repeat(32), sourceId = "cihr-researchnet";
await owner.mutation(api.grantPublisher.configure, { societyId, keyHash: await sha256(key), sourceIds: [sourceId] });
const catalog = new MemoryCatalog(), context = fakeContext(catalog), operations: string[] = [];
let loseNextBatchResponse = false;
context.network = {
  grant: { endpoints: [{ alias: "societyer", endpoints: [{ id: "paired-society", origin: issuer, generation: "key-generation-one" }] }] },
  fetch: async (request: any) => {
    assert.equal(request.url, `${issuer}/grant-publisher`);
    assert.deepEqual(request.auth, { type: "endpoint", endpointId: "paired-society", generation: "key-generation-one" });
    assert.equal(JSON.stringify(request).includes(key), false, "Plugin code only sees endpoint authority; the host injects the bearer key");
    operations.push(request.json.operation);
    const response = await t.fetch("/grant-publisher", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify(request.json) });
    const value = await response.json();
    if (request.json.operation === "batch" && loseNextBatchResponse) { loseNextBatchResponse = false; assert.equal(response.status, 200); throw new Error("Simulated lost batch response after server commit"); }
    return { ok: response.ok, status: response.status, json: () => value };
  },
};
const source = { ...definition, id: sourceId }, observed = new Date(Date.now() - 120_000).toISOString();
const rows = Array.from({ length: 51 }, (_, index) => grant({ sourceId, sourceRecordId: `program-${index}`, programId: `program-${index}`, collectedAt: observed }));
const sourceCollection = (records: any[], status = "complete", at = observed) => {
  const result = collection(records, status);
  result.coverage = { ...result.coverage, sourceId, startedAt: at, finishedAt: at };
  return result;
};
await saveCollection(catalog.api, source, "collection-first", sourceCollection(rows));
const first = await preparePublication(catalog.api, [sourceId], "prepare-first");
const input = { publicationId: first.publicationId, endpointId: "paired-society" };
let checkpoint = await startPublication(input, context);
const candidateRows = () => t.run(ctx => ctx.db.query("grantOpportunityCandidates").withIndex("by_society", q => q.eq("societyId", societyId)).collect());
let output: any;
for (let step = 0; step < 10; step++) {
  if (checkpoint.phase === "batch" && checkpoint.nextBatch === 0) {
    loseNextBatchResponse = true;
    await assert.rejects(publishStep(checkpoint, input, context), /Simulated lost/);
    assert.equal((await candidateRows()).length, 0, "A received batch is not yet visible");
  }
  const result = await publishStep(checkpoint, input, context);
  if (result.resumable === "done") { output = result.output; break; }
  assert.equal(result.resumable, "continue");
  assert.equal((await candidateRows()).length, 0, "All batches remain invisible before commit");
  checkpoint = result.checkpoint;
}
assert.equal(output?.state, "committed"); assert.equal(output.receipt.inserted, 51);
assert.equal((await candidateRows()).length, 51);
assert.deepEqual(operations, ["status", "begin", "batch", "batch", "batch", "commit"]);
const repeated = await publishStep(await startPublication(input, context), input, context);
assert.equal(repeated.resumable, "done"); assert.deepEqual(repeated.output.receipt, output.receipt);
assert.equal((await candidateRows()).length, 51);
console.log("PASS actual plugin → Societyer HTTP: two batches, lost-response replay, atomic visibility and idempotent completion");

const candidate = (await candidateRows()).find(row => row.rawSnapshot.programId === "program-0")!;
const promoted = await owner.mutation(api.grantSources.promoteCandidate, { candidateId: candidate._id });
await t.run(ctx => ctx.db.patch(promoted.grantId, { status: "Drafting", notes: "Our application work", amountRequestedCents: 350_000 }));
const later = new Date(Date.now() - 60_000).toISOString();
await saveCollection(catalog.api, source, "collection-second", sourceCollection([
  { ...rows[0], title: "Updated public program title", collectedAt: later, deadline: { kind: "fixed", raw: "March 31, 2027", date: "2027-03-31", precision: "date", timezone: null } },
], "partial", later));
const second = await preparePublication(catalog.api, [sourceId], "prepare-second");
async function completePublication(publicationId: string) {
  const request = { publicationId, endpointId: "paired-society" };
  let next = await startPublication(request, context);
  for (let step = 0; step < 15; step++) {
    const result = await publishStep(next, request, context);
    if (result.resumable === "done") return result.output;
    assert.equal(result.resumable, "continue"); next = result.checkpoint;
  }
  throw new Error("Publisher did not finish within its bounded steps");
}
const changed = await completePublication(second.publicationId);
assert.equal(changed.receipt.updated, 1);
const after = await candidateRows(); assert.equal(after.length, 51, "Unseen records survive partial collection");
const updated = after.find(row => row._id === candidate._id)!;
assert.equal(updated.status, "Accepted"); assert.equal(updated.linkedGrantId, promoted.grantId);
assert.equal(updated.applicationDueDate, "2027-03-31"); assert.ok(updated.sourceChangeFields?.includes("applicationDueDate"));
const pipeline = await t.run(ctx => ctx.db.get(promoted.grantId));
assert.equal(pipeline!.status, "Drafting"); assert.equal(pipeline!.notes, "Our application work"); assert.equal(pipeline!.amountRequestedCents, 350_000);
const again = await owner.mutation(api.grantSources.promoteCandidate, { candidateId: candidate._id });
assert.equal(again.created, false); assert.equal(again.grantId, promoted.grantId);
console.log("PASS source refresh → candidate → pipeline: updated deadline, retained partial records and preserved application edits");

await saveCollection(catalog.api, source, "collection-failed", sourceCollection([], "failed", new Date(Date.now() - 1000).toISOString()));
const failed = await preparePublication(catalog.api, [sourceId], "prepare-failed");
const failedResult = await completePublication(failed.publicationId);
assert.equal(failedResult.recordCount, 0); assert.equal(failedResult.receipt.sources[0].status, "failed");
assert.equal((await candidateRows()).length, 51);
console.log("PASS failed-source publication: zero batches report failure without deleting prior opportunities");
