import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { convexTest } from "convex-test";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";
import { parseValetRates } from "../shared/exchangeRates";

const test = convexTest(schema, {
  "./_generated/api.js": () => import("../convex/_generated/api"),
  "./_generated/server.js": () => import("../convex/_generated/server"),
  "./bankAccounts.js": () => import("../convex/bankAccounts"),
  "./bankImports.js": () => import("../convex/bankImports"),
  "./booksImport.js": () => import("../convex/booksImport"),
  "./recordLinks.js": () => import("../convex/recordLinks"),
  "./exchangeRates.js": () => import("../convex/exchangeRates"),
  "./exchangeRatesActions.js": () => import("../convex/exchangeRatesActions"),
});

const issuer = "https://finance-imports.test";
process.env.AUTH_MODE = "better-auth";
process.env.VITE_AUTH_MODE = "better-auth";
process.env.BETTER_AUTH_BASE_URL = issuer;
const createdAtISO = "2026-01-01T00:00:00Z";
const ids = await test.run(async ({ db }) => {
  const societyId = await db.insert("societies", { name: "Test finance imports", isCharity: false, isMemberFunded: false, updatedAt: 0 });
  const foreignSocietyId = await db.insert("societies", { name: "Test foreign workspace", isCharity: false, isMemberFunded: false, updatedAt: 0 });
  const ownerId = await db.insert("users", { societyId, role: "Owner", status: "Active", displayName: "Owner", email: "owner@example.test", authIssuer: issuer, authSubject: "owner", createdAtISO });
  await db.insert("users", { societyId, role: "Director", status: "Active", displayName: "Director", email: "director@example.test", authIssuer: issuer, authSubject: "director", createdAtISO });
  return { societyId, ownerId, foreignSocietyId };
});
const owner = test.withIdentity({ issuer, subject: "owner" });
const director = test.withIdentity({ issuer, subject: "director" });
const { societyId, foreignSocietyId } = ids;
const { accountId } = await owner.mutation(api.bankAccounts.createManualAccount, {
  societyId, name: "Example chequing", kind: "bank", openingBalanceCents: 0, openingDate: "2026-01-01",
});

const sourceIds = await test.run(async ({ db }) => {
  const account = await db.get(accountId);
  assert(account);
  const { _id, _creationTime, ...fields } = account;
  const removed = await db.insert("financialAccounts", { ...fields, externalId: "removed-account" });
  await db.delete(removed);
  const evidence = {
    societyId, externalSystem: "fixture", evidenceKind: "provenance", targetTable: "financialAccounts",
    sensitivity: "standard", accessLevel: "internal", summary: "Account imported", status: "Linked", createdAtISO,
  };
  const valid = await db.insert("sourceEvidence", { ...evidence, sourceTitle: "Existing account", targetId: accountId });
  const missing = await db.insert("sourceEvidence", { ...evidence, sourceTitle: "Removed account", targetId: removed, notes: "Original provenance" });
  return { valid, missing, removed };
});
const importedEvidence = (await owner.query(api.recordLinks.importedLines, { societyId })).rows;
assert.equal(importedEvidence.find((row) => row._id === sourceIds.valid)?.targetId, accountId);
const missingEvidence = importedEvidence.find((row) => row._id === sourceIds.missing);
assert.equal(missingEvidence?.status, "NeedsReview");
assert.equal(missingEvidence?.targetId, undefined);
assert.match(missingEvidence?.notes ?? "", /missing from this workspace[\s\S]*Original provenance/);
const [importedSource] = (await owner.query(api.recordLinks.importedSources, { societyId })).sources;
assert.deepEqual([importedSource.linked, importedSource.needsReview], [1, 1]);
assert.equal((await test.run(({ db }) => db.get(sourceIds.missing)))?.targetId, sourceIds.removed);

const bankArgs = { societyId, accountId, currency: "CAD", lines: [{ date: "2026-01-12", amountCents: 3200, description: "Example deposit", fitId: "example-one" }] };
assert.equal((await owner.query(api.bankImports.previewStatement, bankArgs)).counts.new, 1);
await assert.rejects(owner.query(api.bankImports.previewStatement, { ...bankArgs, societyId: foreignSocietyId }), /Record not found/);
await assert.rejects(director.mutation(api.bankImports.importStatement, { ...bankArgs, format: "ofx", fileName: "test.ofx" }), /financials:write/);
assert.equal((await owner.mutation(api.bankImports.importStatement, { ...bankArgs, format: "ofx", fileName: "test.ofx" })).inserted, 1);
assert.equal((await owner.query(api.bankImports.previewStatement, bankArgs)).counts.duplicate, 1);

const rates = parseValetRates(JSON.parse(readFileSync(new URL("../fixtures/finance-import/boc-valet-sample.json", import.meta.url), "utf8")));
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => Response.json({ observations: [{ d: "2026-01-12", FXUSDCAD: { v: "1.4000" } }] });
try {
  assert.deepEqual(await owner.mutation(api.exchangeRates.saveBankOfCanadaRates, { societyId, rates }), { inserted: 9, updated: 0, received: 9 });
  assert.deepEqual(await test.action(internal.exchangeRatesActions.refreshDaily, {}), { workspaces: 1, rates: 1 });
} finally {
  globalThis.fetch = originalFetch;
}
assert.equal((await director.query(api.exchangeRates.quote, { societyId, from: "USD", to: "CAD", date: "2026-01-12" })).rate, "1.4000");

const importArgs = {
  societyId, system: "xero", fileName: "test-journal.csv", kind: "ledger", dates: ["2026-01-12"],
  mappings: [{ sourceKey: "Compte épargne", accountId }, { sourceKey: "$Dons", create: { name: "Dons", section: "Income" } }],
};
await assert.rejects(director.mutation(api.booksImport.start, importArgs), /financials:write|Admin/);
const started = await owner.mutation(api.booksImport.start, importArgs);
assert.deepEqual(started.accountMappings.map((mapping: { sourceKey: string }) => mapping.sourceKey), ["Compte épargne", "$Dons"]);
const runArgs = { societyId, importId: started.importId };
const entry = {
  key: "example-one", date: "2026-01-12", memo: "Synthetic USD donation",
  lines: [
    { accountId, side: "debit", amountCents: 1000, currency: "USD" },
    { accountId: started.accountMappings[1].accountId, side: "credit", amountCents: 1000, currency: "USD" },
  ],
};
assert.equal((await owner.mutation(api.booksImport.postEntries, { ...runArgs, entries: [entry] })).converted, 2);
assert.equal((await owner.mutation(api.booksImport.postEntries, { ...runArgs, entries: [entry] })).skipped, 1);
assert.equal((await owner.mutation(api.booksImport.finish, runArgs)).entriesPosted, 1);
assert.equal((await owner.mutation(api.booksImport.finish, runArgs)).entriesPosted, 1);
const importedLines = await test.run(({ db }) => db.query("journalLines").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect());
assert.deepEqual(importedLines.map((line) => line.amountCents), [1400, 1400]);
assert.deepEqual(await owner.mutation(api.booksImport.undo, runArgs), { voided: 1, remaining: 0 });
assert.deepEqual(await owner.query(api.booksImport.existingKeys, { societyId, system: "xero", keys: [entry.key] }), []);

console.log("finance import Convex functions: authorization, validation, accented account mapping, posting, conversion, undo and daily refresh OK");
