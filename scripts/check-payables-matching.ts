// Payables connectors: adapters, matcher and consolidation (shared/payables).
// Run: ./node_modules/.bin/tsx scripts/check-payables-matching.ts
// All names and addresses below are made up.

import assert from "node:assert/strict";
import { payableItemFingerprint, payableItemProblem, type PayableItem } from "../shared/payables/contract";
import { genericFileAdapter } from "../shared/payables/adapters/genericFile";
import { oteManagerAdapter } from "../shared/payables/adapters/oteManager";
import { PAYABLE_SOURCE_ADAPTERS, payableSourceAdapter } from "../shared/payables/registry";
import { exactCombination, matchKey, payeeNameScore, suggestPayableMatches, type MatchItem, type MatchTransaction } from "../shared/payables/matching";
import { consolidatePayables } from "../shared/payables/consolidation";
import { MemoryDb } from "../shared/portable/memoryDb";
import { makeCapabilities } from "../shared/portable/capabilities";
import type { PortableMutationCtx } from "../shared/portable/ctx";
import { createSourcePortable, decideMatchPortable, importItemsPortable, removeMatchPortable, workspacePortable } from "../shared/functions/payables";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

/* ------------------------------------------------------------ registry */

check("registry lists every adapter once with a stable id", () => {
  const ids = PAYABLE_SOURCE_ADAPTERS.map((adapter) => adapter.id);
  assert.deepEqual([...new Set(ids)], ids);
  assert.equal(payableSourceAdapter("ote-manager")?.label, "OTE manager");
  assert.equal(payableSourceAdapter("nope"), null);
});

/* ------------------------------------------------------- OTE adapter */

const oteBatch = {
  kind: "ote-payment-batch",
  schemaVersion: 1,
  batchId: "batch-1",
  createdAt: "2026-03-02T18:00:00.000Z",
  currency: "CAD",
  grouping: "author",
  payments: [
    {
      id: "a1:jane@example.org", authorId: "a1", recipientName: "Jane Example", recipientEmail: "Jane@Example.org", emailSource: "etransfer",
      autoDepositRecorded: true, amountCents: 9000, message: "OTE articles",
      articles: [
        { id: "art-1", title: "Winter on campus", issue: "Vol 31, Issue 4", amountCents: 4000, items: [{ description: "Tier 1", amountCents: 3500 }, { description: "Research bonus", amountCents: 500 }] },
        { id: "art-2", title: "Housing costs", issue: "Vol 31, Issue 4", amountCents: 5000, items: [{ description: "Tier 2", amountCents: 5000 }] },
      ],
      warnings: [],
    },
    {
      id: "art-3", authorId: "a2", recipientName: "Sam Sample", recipientEmail: "sam@example.org", amountCents: 2500, message: "",
      articles: [{ id: "art-3", title: "Review: the north", issue: "Vol 31, Issue 4", amountCents: 3500 }],
    },
  ],
  skipped: [{ articleId: "art-9", title: "Draft piece", reason: "Already paid" }],
};

check("OTE payment batch becomes one item per article, grouped by payment", () => {
  const result = oteManagerAdapter.parseFile(JSON.stringify(oteBatch), "batch.json");
  assert.equal(result.batchExternalId, "batch-1");
  assert.equal(result.items.length, 3);
  const first = result.items[0];
  assert.equal(first.externalId, "article:art-1");
  assert.equal(first.payeeKey, "author:a1");
  assert.equal(first.payeeEmail, "jane@example.org");
  assert.equal(first.status, "owed");
  assert.equal(first.earnedOn, "2026-03-02");
  assert.equal(first.paymentGroupId, "batch-1:a1:jane@example.org");
  assert.deepEqual(first.parts, [{ label: "Tier 1", amountCents: 3500 }, { label: "Research bonus", amountCents: 500 }]);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.warnings.length, 1, "a payment whose articles don't add up is flagged");
  for (const item of result.items) assert.equal(payableItemProblem(item), null);
});

check("OTE article list keeps paid status, paid date and the Vancity reference", () => {
  const articles = [
    {
      id: "art-5", title: "Election night", paymentAmount: 6000, paymentStatus: true, paidAt: "2026-04-10T20:00:00Z", paymentBankReference: "C1AbC2dE3fG4",
      articleTier: "Tier 2", paymentRateSnapshot: JSON.stringify({ tierName: "Tier 2", baseAmount: 5000, bonuses: [{ type: "Multimedia", amount: 1000 }], totalAmount: 6000 }),
      author: { id: "a3", givenName: "Riley", surname: "Placeholder", email: "riley@example.org" },
      issue: { issueNumber: 5, volume: { volumeNumber: 31 } }, createdAt: "2026-03-20T00:00:00Z",
    },
    { id: "art-6", title: "Not priced yet", paymentAmount: null, author: { id: "a3", givenName: "Riley", surname: "Placeholder", email: "riley@example.org" } },
  ];
  const result = oteManagerAdapter.parseFile(JSON.stringify({ articles }), "articles.json");
  assert.equal(result.items.length, 1);
  const item = result.items[0];
  assert.equal(item.status, "paid");
  assert.equal(item.paidOn, "2026-04-10");
  assert.equal(item.paymentReference, "C1AbC2dE3fG4");
  assert.equal(item.group, "Vol 31, Issue 5");
  assert.deepEqual(item.parts, [{ label: "Tier 2", amountCents: 5000 }, { label: "Multimedia bonus", amountCents: 1000 }]);
  assert.match(result.warnings[0], /no payment amount/);
});

check("OTE adapter refuses files that aren't its own", () => {
  assert.equal(oteManagerAdapter.parseFile("not json", "x.json").items.length, 0);
  assert.equal(oteManagerAdapter.parseFile(JSON.stringify({ hello: 1 }), "x.json").warnings.length, 1);
});

/* --------------------------------------------------- generic adapter */

check("generic CSV finds columns by name and reads dollars, dates and status", () => {
  const csv = [
    "Item ID,Contributor,E-transfer email,Amount,Date,Status,Reference,Title",
    "r1,Jane Example,jane@example.org,\"$1,234.50\",2026-03-01,Paid,REF12345,Feature",
    "r2,Sam Sample,,40,2026/03/05,unpaid,,Photo",
    "r3,,x@example.org,10,2026-03-05,,,No name",
    "r4,Ana Test,,abc,2026-03-05,,,Bad amount",
  ].join("\n");
  const result = genericFileAdapter.parseFile(csv, "owed.csv");
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].amountCents, 123450);
  assert.equal(result.items[0].status, "paid");
  assert.equal(result.items[0].paymentReference, "REF12345");
  assert.equal(result.items[1].earnedOn, "2026-03-05");
  assert.equal(result.items[1].status, "owed");
  assert.equal(result.items[1].payeeKey, "name:sam sample");
  assert.deepEqual(result.skipped.map((row) => row.reason), ["No payee name", "No readable amount"]);
});

check("generic CSV without an id column gets stable ids and keeps identical rows apart", () => {
  const csv = "Payee,Amount,Date\nJane Example,40,2026-03-01\nJane Example,40,2026-03-01\n";
  const first = genericFileAdapter.parseFile(csv, "a.csv");
  const again = genericFileAdapter.parseFile(csv, "a.csv");
  assert.equal(first.items.length, 2);
  assert.notEqual(first.items[0].externalId, first.items[1].externalId);
  assert.deepEqual(first.items.map((item) => item.externalId), again.items.map((item) => item.externalId));
  assert.ok(first.warnings.some((warning) => /no id column/.test(warning)));
});

check("generic JSON accepts a list or { items }", () => {
  const rows = [{ id: "j1", name: "Jane Example", amount_cents: 2500, paid: true, paid_on: "2026-02-01" }];
  for (const text of [JSON.stringify(rows), JSON.stringify({ items: rows })]) {
    const result = genericFileAdapter.parseFile(text, "x.json");
    assert.equal(result.items[0].amountCents, 2500);
    assert.equal(result.items[0].status, "paid");
  }
});

check("item validation and fingerprints", () => {
  const good: PayableItem = { externalId: "x", payeeKey: "p", payeeName: "P", amountCents: 100, currency: "CAD", description: "", status: "owed" };
  assert.equal(payableItemProblem(good), null);
  assert.match(payableItemProblem({ ...good, amountCents: 0 }) ?? "", /amount/);
  assert.match(payableItemProblem({ ...good, amountCents: 1.5 }) ?? "", /amount/);
  assert.match(payableItemProblem({ ...good, earnedOn: "March 1" }) ?? "", /YYYY-MM-DD/);
  assert.match(payableItemProblem({ ...good, currency: "cad" }) ?? "", /currency/);
  assert.equal(payableItemFingerprint(good), payableItemFingerprint({ ...good }));
  assert.notEqual(payableItemFingerprint(good), payableItemFingerprint({ ...good, status: "paid" }));
});

/* ------------------------------------------------------------ matching */

const item = (id: string, payee: string, amountCents: number, date: string, extra: Partial<MatchItem> = {}): MatchItem => ({
  id, payeeKey: `k:${payee}`, payeeName: payee, amountCents, date, ...extra,
});
const txn = (id: string, date: string, amountCents: number, description: string, extra: Partial<MatchTransaction> = {}): MatchTransaction => ({
  id, date, amountCents, description, ...extra,
});

check("payee names: full, partial, none", () => {
  const t = txn("t", "2026-03-10", -4000, "e-Transfer debit JANE EXAMPLE 12345678901234567890 OTE");
  assert.equal(payeeNameScore({ payeeName: "Jane Example" }, t), 1);
  assert.equal(payeeNameScore({ payeeName: "Mary Example" }, t), 0.5);
  assert.equal(payeeNameScore({ payeeName: "Sam Sample" }, t), 0);
  assert.equal(payeeNameScore({ payeeName: "José Ñandú" }, txn("t", "2026-03-10", -1, "Send e-Transfer to Jose Nandu")), 1);
});

check("a recorded reference wins, even with the payee unnamed", () => {
  const items = [item("i1", "Riley Placeholder", 6000, "2026-03-20", { paymentReference: "C1AbC2dE3fG4" }), item("i2", "Other Person", 6000, "2026-03-20")];
  const out = suggestPayableMatches(items, [txn("t1", "2026-04-10", -6000, "Interac e-Transfer", { memo: "To ••4417 Ref C1ABC2DE3FG4" })]);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, "reference");
  assert.deepEqual(out[0].itemIds, ["i1"]);
  assert.equal(out[0].confidence, "high");
});

check("one e-transfer paying one OTE payment group", () => {
  const items = [
    item("a", "Jane Example", 4000, "2026-03-02", { paymentGroupId: "g1" }),
    item("b", "Jane Example", 5000, "2026-03-02", { paymentGroupId: "g1" }),
  ];
  const out = suggestPayableMatches(items, [txn("t1", "2026-03-06", -9000, "e-Transfer debit Jane Example 11112222333344445555")]);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, "group");
  assert.deepEqual([...out[0].itemIds].sort(), ["a", "b"]);
  assert.equal(out[0].confidence, "high");
});

check("one item, exact amount and name", () => {
  const out = suggestPayableMatches([item("a", "Sam Sample", 3500, "2026-03-02")], [txn("t1", "2026-03-09", -3500, "Send e-Transfer Sam Sample")]);
  assert.equal(out[0].kind, "single");
  assert.equal(out[0].confidence, "high");
});

check("a combination of a payee's open items that adds up exactly", () => {
  const items = [item("a", "Jane Example", 4000, "2026-01-10"), item("b", "Jane Example", 3500, "2026-02-01"), item("c", "Jane Example", 5500, "2026-02-15")];
  assert.deepEqual(exactCombination(items, 9000)?.map((row) => row.id), ["b", "c"]);
  assert.equal(exactCombination(items, 100), null);
  const out = suggestPayableMatches(items, [txn("t1", "2026-03-01", -9000, "e-Transfer debit Jane Example")]);
  assert.equal(out[0].kind, "combined");
  assert.deepEqual(out[0].itemIds, ["b", "c"]);
});

check("a smaller payment is a part payment, low confidence, with the difference", () => {
  const out = suggestPayableMatches([item("a", "Jane Example", 10000, "2026-03-01")], [txn("t1", "2026-03-10", -6000, "e-Transfer Jane Example")]);
  assert.equal(out[0].kind, "partial");
  assert.equal(out[0].confidence, "low");
  assert.equal(out[0].paidCents, 6000);
  assert.equal(out[0].itemsCents, 10000);
});

check("amount alone: suggested only when one item fits", () => {
  const one = suggestPayableMatches([item("a", "Jane Example", 4200, "2026-03-01")], [txn("t1", "2026-03-10", -4200, "INTERAC E-TRF 123456")]);
  assert.equal(one[0]?.kind, "amount_only");
  assert.equal(one[0]?.confidence, "low");
  const two = suggestPayableMatches([item("a", "Jane Example", 4200, "2026-03-01"), item("b", "Sam Sample", 4200, "2026-03-01")], [txn("t1", "2026-03-10", -4200, "INTERAC E-TRF 123456")]);
  assert.equal(two.length, 0);
});

check("window, money in and rejections", () => {
  const items = [item("a", "Jane Example", 4000, "2026-01-01")];
  assert.equal(suggestPayableMatches(items, [txn("late", "2026-08-01", -4000, "e-Transfer Jane Example")]).length, 0, "past the window");
  assert.equal(suggestPayableMatches(items, [txn("early", "2025-12-20", -4000, "e-Transfer Jane Example")]).length, 0, "before the work");
  assert.equal(suggestPayableMatches(items, [txn("in", "2026-01-10", 4000, "e-Transfer Jane Example")]).length, 0, "money in");
  const rejected = new Set([matchKey("t1", ["a"])]);
  assert.equal(suggestPayableMatches(items, [txn("t1", "2026-01-10", -4000, "e-Transfer Jane Example")], rejected).length, 0);
  const paidOn = [item("p", "Jane Example", 4000, "2025-06-01", { paidOn: "2026-01-05" })];
  assert.equal(suggestPayableMatches(paidOn, [txn("t2", "2026-01-07", -4000, "e-Transfer Jane Example")]).length, 1, "a paid date opens its own window");
});

check("each bank line and item is used once; a contested pairing is not 'sure'", () => {
  const items = [item("a", "Jane Example", 4000, "2026-03-01")];
  const lines = [txn("t1", "2026-03-05", -4000, "e-Transfer Jane Example"), txn("t2", "2026-03-20", -4000, "e-Transfer Jane Example")];
  const out = suggestPayableMatches(items, lines);
  assert.equal(out.length, 1);
  assert.equal(out[0].transactionId, "t1", "the closer date wins");
  assert.equal(out[0].confidence, "medium");
});

/* ------------------------------------------------------- consolidation */

check("consolidation per person and month, with each kind of problem", () => {
  const today = "2026-06-30";
  const items = [
    { id: "a", payeeKey: "k1", payeeName: "Jane Example", amountCents: 4000, earnedOn: "2026-03-02", sourceStatus: "paid" as const, paidOn: "2026-03-10" },
    { id: "b", payeeKey: "k1", payeeName: "Jane Example", amountCents: 5000, earnedOn: "2026-03-02", sourceStatus: "owed" as const },
    { id: "c", payeeKey: "k2", payeeName: "Sam Sample", amountCents: 3500, earnedOn: "2026-03-05", sourceStatus: "paid" as const, paidOn: "2026-03-08" },
    { id: "d", payeeKey: "k2", payeeName: "Sam Sample", amountCents: 2000, earnedOn: "2026-03-05", sourceStatus: "owed" as const },
    { id: "e", payeeKey: "k2", payeeName: "Sam Sample", amountCents: 1000, earnedOn: "2026-06-25", sourceStatus: "void" as const },
  ];
  const matches = [{ id: "m1", transactionId: "t1", transactionDate: "2026-03-12", itemIds: ["a", "b"], paidCents: 8500, itemsCents: 9000 }];
  const { rows, issues, totals } = consolidatePayables(items, matches, today, "OTE manager");
  const kinds = issues.map((issue) => issue.kind).sort();
  assert.deepEqual(kinds, ["amount_differs", "long_unpaid", "paid_in_bank_only", "paid_in_source_only"]);
  const jane = rows.find((row) => row.payeeKey === "k1");
  assert.equal(jane?.period, "2026-03");
  assert.equal(jane?.bankPaidCents, 8500);
  assert.equal(jane?.openCents, 500);
  const sam = rows.find((row) => row.payeeKey === "k2" && row.period === "2026-03");
  assert.equal(sam?.owedCents, 5500);
  assert.equal(sam?.openCents, 5500);
  assert.equal(rows.some((row) => row.payeeKey === "k2" && row.period === "2026-06"), false, "an unpaid void item is left out");
  assert.equal(totals.owedCents, 14500);
  assert.match(issues.find((issue) => issue.kind === "paid_in_source_only")?.message ?? "", /^OTE manager says/);
});

const societyId = "fixture-society";
const db = new MemoryDb({ seed: {
  societies: [{ _id: societyId, name: "Fixture Society" }],
  users: [{ _id: "fixture-owner", societyId, role: "Owner", status: "Active", displayName: "Fixture Owner", authSubject: "fixture", authIssuer: "https://issuer.test" }],
  financialAccounts: [{ _id: "fixture-bank", societyId, name: "Vancity", currency: "CAD" }],
  financialTransactions: [
    { _id: "first-debit", societyId, accountId: "fixture-bank", date: "2026-03-02", description: "Interac Ref FIXTURE12345", amountCents: -6000 },
    { _id: "second-debit", societyId, accountId: "fixture-bank", date: "2026-03-05", description: "Interac Jane Example", amountCents: -4000 },
  ],
} });
const unused = async (): Promise<never> => { throw new Error("Unexpected nested function"); };
const ctx: PortableMutationCtx = {
  db,
  principal: { kind: "user", runtime: "test", assurance: "trusted-workspace", subject: "fixture", issuer: "https://issuer.test", userId: "fixture-owner", societyId },
  capabilities: makeCapabilities({}), runQuery: unused, runMutation: unused,
};
const sourceId = await createSourcePortable(ctx, { societyId, adapterId: "ote-manager", name: "OTE manager" });
const history = {
  kind: "ote-payables", version: 1, currency: "CAD",
  articles: [{ id: "art-1", title: "Fixture article", author: { id: "a1", givenName: "Jane", surname: "Example" },
    volume: 31, issueNumber: 4, earnedOn: "2026-03-01", paymentAmount: 10000, paymentStatus: true,
    paidAt: "2026-03-03T09:00:00Z", paidOn: "2026-03-02", paymentBankReference: "FIXTURE12345" }],
};
const parsed = oteManagerAdapter.parseFile(JSON.stringify(history), "ote-payables.json");
assert.equal(parsed.items[0].paidOn, "2026-03-02");
assert.equal(parsed.items[0].group, "Vol 31, Issue 4");
assert.equal(parsed.items[0].paymentGroupId, "bank:FIXTURE12345");
await importItemsPortable(ctx, { societyId, sourceId, items: parsed.items, skippedCount: 0 });
const prepared = oteManagerAdapter.parseFile(JSON.stringify(oteBatch), "batch.json");
await importItemsPortable(ctx, { societyId, sourceId, batchExternalId: prepared.batchExternalId, items: [prepared.items[0]], skippedCount: 0 });

let workspace = await workspacePortable(ctx, { societyId });
assert.equal(workspace.items[0].sourceStatus, "paid", "an old preparation export preserves the payment history");
assert.equal(workspace.suggestions[0].transactionId, "first-debit");
const decide = { societyId, itemIds: [workspace.items[0]._id], decision: "confirmed" as const };
const first = await decideMatchPortable(ctx, { ...decide, transactionId: "first-debit" });
assert.equal(await decideMatchPortable(ctx, { ...decide, transactionId: "first-debit" }), first, "retry reuses the same allocation");
workspace = await workspacePortable(ctx, { societyId });
assert.deepEqual(workspace.totals, { owedCents: 10000, bankPaidCents: 6000, openCents: 4000 });
assert.equal(workspace.suggestions[0].transactionId, "second-debit");
assert.equal(workspace.suggestions[0].itemsCents, 4000);
await decideMatchPortable(ctx, { ...decide, transactionId: "second-debit" });
workspace = await workspacePortable(ctx, { societyId });
assert.deepEqual(workspace.totals, { owedCents: 10000, bankPaidCents: 10000, openCents: 0 });
assert.equal(workspace.issues.some((issue) => issue.kind === "amount_differs"), false, "later installments clear the shortfall");
await removeMatchPortable(ctx, { id: first });
workspace = await workspacePortable(ctx, { societyId });
assert.deepEqual(workspace.totals, { owedCents: 10000, bankPaidCents: 4000, openCents: 6000 });
console.log("ok - paid article history, Vancity reference, installment allocation, retry and undo through the portable handlers");
passed += 1;

console.log(`\n${passed} payables checks passed`);
