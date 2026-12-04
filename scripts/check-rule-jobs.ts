// Rules, imports and categorisation at real sizes, end to end on the portable
// engine seeded with the demo workspace:
// - a rule's one outcome is a ledger account (older category-only rules
//   resolve by account name or a saved mapping, or are flagged and still run);
// - rules also set a tag and a spend budget, and Undo puts the old ones back;
// - applying rules and undoing a run go in batches with a job record
//   ("320 of 1,150"), continue step by step, and ignore an overtaken step;
// - learned category suggestions (clear winner only; a rule always wins;
//   accepting records who accepted);
// - Undo import removes nothing while any line is held, then everything;
//   deleting a single line refuses feed, reconciled and matched lines.
import assert from "node:assert/strict";
import { tables } from "../src/lib/staticConvexFixtures";
import { MemoryDb } from "../shared/portable/memoryDb";
import type { PortableDoc, PortableMutationCtx, RuntimeKind } from "../shared/portable/ctx";
import { makeCapabilities } from "../shared/portable/capabilities";
import * as accounts from "../shared/functions/bankAccounts";
import * as bank from "../shared/functions/bankImports";
import * as rules from "../shared/functions/transactionRules";
import * as jobs from "../shared/functions/transactionJobs";
import * as lines from "../shared/functions/bankLines";
import * as hub from "../shared/functions/financialHub";
import { describeActions, resolveRuleAccount, restoreRuleFieldsPatch, ruleActionPatch, snapshotRuleFields } from "../shared/transactionRules";
import { buildPayeeHistory, suggestFromHistory } from "../shared/categorySuggestions";

type Row = PortableDoc & Record<string, unknown>;
const seed: Record<string, Row[]> = JSON.parse(JSON.stringify(tables));
seed.users = seed.users.map((u) => ({ ...u, status: "Active", authIssuer: "https://issuer.test", authSubject: `sub-${u._id}` }));
const db = new MemoryDb({ seed });
const S = String(seed.users[0].societyId);
const nested = async (): Promise<never> => { throw new Error("nested"); };
const ctxFor = (userId: string, runtime: RuntimeKind = "test"): PortableMutationCtx => ({
  db,
  principal: { kind: "user", runtime, assurance: "trusted-workspace", subject: `sub-${userId}`, issuer: "https://issuer.test", userId, societyId: S },
  capabilities: makeCapabilities({}),
  runQuery: nested,
  runMutation: nested,
});
const owner = ctxFor(String(seed.users[0]._id));
const hosted = ctxFor(String(seed.users[0]._id), "convex-hosted");
const rows = async (table: string) => (await db.query(table).collect()).filter((row) => row.societyId === S);

/* ============================================ one outcome: a ledger account */

const chart = (await rows("financialAccounts")).filter((row) => !/^(Bank|Credit)$/.test(String(row.accountType)));
const facilities = chart.find((row) => row.accountType === "Expense")!;
const outcomeAccounts = chart.map((row) => ({ _id: String(row._id), name: String(row.name), code: row.code as string | undefined, accountType: String(row.accountType) }));
assert.deepEqual(resolveRuleAccount({ accountingAccountId: String(facilities._id) }, outcomeAccounts), { kind: "account", accountId: String(facilities._id) });
assert.deepEqual(resolveRuleAccount({ category: ` ${String(facilities.name).toUpperCase()} ` }, outcomeAccounts), { kind: "matched", accountId: String(facilities._id), text: String(facilities.name).toUpperCase(), via: "name" }, "an older rule's category text matches an account name");
assert.equal(resolveRuleAccount({ category: "Coffee for volunteers" }, outcomeAccounts, [{ status: "active", externalCategory: "coffee for volunteers", financialAccountId: String(facilities._id) }]).kind, "matched", "or a saved category mapping");
assert.deepEqual(resolveRuleAccount({ category: "Utilities (old)" }, outcomeAccounts), { kind: "needs_account", text: "Utilities (old)" }, "otherwise it needs an account");
assert.match(describeActions({ category: "Utilities (old)" }), /set category "Utilities \(old\)"/);

// Saving a rule derives the category text from its account, so the two never disagree.
const tagGroups = await rows("financeTagGroups");
const tags = await rows("financeTags");
const tagA = tags.find((tag) => !tag.archivedAtISO)!;
const tagB = tags.find((tag) => !tag.archivedAtISO && tag.groupId === tagA.groupId && tag._id !== tagA._id);
const budgetId = await db.insert("spendBudgets", { societyId: S, name: "Office supplies", limitCents: 500_00, currency: "CAD", cycle: "monthly", startDate: "2026-01-01", memberUserIds: [], createdAtISO: "2026-01-01T00:00:00Z", updatedAtISO: "2026-01-01T00:00:00Z" });
if (tagB) {
  await assert.rejects(rules.upsertPortable(owner, { societyId: S, conditions: [{ field: "payee", operator: "contains", value: "x" }], actions: { tagIds: [String(tagA._id), String(tagB._id)] } }), /one tag from each tag group/);
}
assert.ok(tagGroups.length > 0);

/* ============================================ batched apply and undo */

const { accountId: chequing } = await accounts.createManualAccountPortable(owner, { societyId: S, name: "Batch chequing", kind: "bank", openingBalanceCents: 0, openingDate: "2025-12-31" });
const chequingId = String(chequing);
const bankAccount = await db.get(chequingId, "financialAccounts");
const N = 420;
for (let i = 0; i < N; i++) {
  await db.insert("financialTransactions", {
    societyId: S, connectionId: bankAccount!.connectionId, accountId: chequingId, externalId: `file:${chequingId}:batch-${i}`,
    date: `2026-03-${String((i % 28) + 1).padStart(2, "0")}`, description: `NORTHWIND SUPPLY ${1000 + i}`, counterparty: "Northwind Supply",
    amountCents: i % 10 === 0 ? 25_00 : -(10_00 + i), ...(i === 1 ? { tagIds: [String(tagB?._id ?? tagA._id)] } : {}),
  });
}
const ruleId = String(await rules.upsertPortable(owner, {
  societyId: S,
  conditions: [{ field: "payee", operator: "equals", value: "Northwind Supply" }],
  actions: { accountingAccountId: String(facilities._id), tagIds: [String(tagA._id)], spendBudgetId: String(budgetId) },
}));
const saved = await db.get(ruleId, "transactionRules");
assert.equal(saved?.actions.category, facilities.name, "category text comes from the account");

// The rules page gets a bounded sample, the outcome, tags and budgets.
const ws = await rules.workspacePortable(owner, { societyId: S });
assert.ok(ws.transactions.length <= rules.RULES_PREVIEW_LINES);
assert.ok(ws.sample.lines <= rules.RULES_SAMPLE_LINES);
assert.equal(ws.rules.find((rule) => rule._id === ruleId)?.outcome.kind, "account");
assert.ok(ws.tags.length > 0 && ws.budgets.some((budget) => budget._id === String(budgetId)));

// Hosted: one step per call; the first counts.
const step = await rules.applyToUncategorizedPortable(hosted, { societyId: S, ruleId });
assert.equal(step.done, false);
assert.equal(step.job.step, 1, "hosted: one step per call");
await assert.rejects(rules.applyToUncategorizedPortable(owner, { societyId: S }), /still running/, "one job at a time");
let job = step.job;
let steps = 1;
const progress: number[] = [];
while (job.status === "running") {
  const before = job.step;
  // A scheduled step that a resume overtook does nothing.
  const stale = await jobs.runJobSteps(hosted, job._id, before - 1);
  assert.equal(stale.job.step, before, "an overtaken step changes nothing");
  const next = await jobs.runJobSteps(hosted, job._id, before);
  if (job.phase === "count" && next.job.phase === "write") assert.equal(next.job.total, N, "the job knows the total before it writes");
  job = next.job;
  if (job.phase === "write") progress.push(job.processed);
  steps += 1;
  assert.ok(steps < 60, "the job finishes");
}
assert.equal(job.status, "done");
assert.ok(progress.length >= 3, "the writes went in several batches");
assert.ok(progress.every((count, index) => index === 0 || count - progress[index - 1] <= jobs.JOB_PAGE.write), "at most one page of lines per step");
assert.equal(job.changed, N);
const applied = (await rows("financialTransactions")).filter((row) => row.counterparty === "Northwind Supply");
assert.ok(applied.every((row) => row.category === facilities.name && row.accountingAccountId === String(facilities._id) && row.categorizedBy === "rule"));
assert.ok(applied.every((row) => (row.tagIds as string[]).includes(String(tagA._id))), "the rule's tag is set");
if (tagB) assert.ok(!(applied.find((row) => row.externalId === `file:${chequingId}:batch-1`)!.tagIds as string[]).includes(String(tagB._id)), "and replaces the other tag of its group");
assert.ok(applied.filter((row) => Number(row.amountCents) < 0).every((row) => row.spendBudgetId === String(budgetId)), "money out counts against the budget");
assert.ok(applied.filter((row) => Number(row.amountCents) > 0).every((row) => !row.spendBudgetId), "money in never does");
assert.ok((await db.get(ruleId, "transactionRules"))?.lastAppliedAtISO, "Last applied is set");

// A second run while one is going is refused; the run is undone as a whole, in batches.
const undo = await rules.undoBatchPortable(owner, { societyId: S, jobId: job._id });
assert.equal(undo.done, true, "the local runtime takes several steps per call");
assert.equal(undo.restored, N);
const restored = (await rows("financialTransactions")).filter((row) => row.counterparty === "Northwind Supply");
assert.ok(restored.every((row) => !row.category && !row.spendBudgetId && row.categorizedBy === undefined));
assert.deepEqual(restored.find((row) => row.externalId === `file:${chequingId}:batch-1`)!.tagIds, [String(tagB?._id ?? tagA._id)], "the old tag is back");
await assert.rejects(rules.undoBatchPortable(owner, { societyId: S, jobId: job._id }), /already undone/);

// A snapshot taken before tags and budgets were recorded leaves them alone.
assert.equal("tagIds" in restoreRuleFieldsPatch({ category: "Old" }), false);
assert.equal("tagIds" in restoreRuleFieldsPatch(snapshotRuleFields({ category: "New" })), true);
assert.equal(ruleActionPatch({ _id: "r", name: "r", priority: 1, enabled: true, conditions: [], actions: { spendBudgetId: "b" } }, "2026-01-01", { amountCents: -5, date: "2025-01-01" }, { budgetOf: () => ({ _id: "b", startDate: "2026-01-01" }) }).spendBudgetId, undefined, "outside the budget's dates");

// Bulk edits are capped at a safe size.
assert.equal(hub.BULK_TRANSACTION_LIMIT, 150);

/* ============================================ learned suggestions */

const history = buildPayeeHistory([
  { counterparty: "Paper Co", amountCents: -1, category: "A", accountingAccountId: "acct-a", date: "2026-01-01" },
  { counterparty: "Paper Co", amountCents: -1, category: "A", accountingAccountId: "acct-a", date: "2026-01-02" },
  { counterparty: "Paper Co", amountCents: -1, category: "A", accountingAccountId: "acct-a", date: "2026-01-03" },
  { counterparty: "Split Ltd", amountCents: -1, category: "A", accountingAccountId: "acct-a", date: "2026-01-01" },
  { counterparty: "Split Ltd", amountCents: -1, category: "B", accountingAccountId: "acct-b", date: "2026-01-02" },
  { counterparty: "Split Ltd", amountCents: -1, category: "A", accountingAccountId: "acct-a", date: "2026-01-03" },
  { counterparty: "Split Ltd", amountCents: -1, category: "B", accountingAccountId: "acct-b", date: "2026-01-04" },
]);
assert.deepEqual(suggestFromHistory(history, { counterparty: "PAPER CO" }), { accountingAccountId: "acct-a", uses: 3, of: 3 }, "three codings to one account suggest it");
assert.equal(suggestFromHistory(history, { counterparty: "Split Ltd" }), null, "an even split suggests nothing");

const office = chart.find((row) => row.accountType === "Expense" && row._id !== facilities._id)!;
for (const [i, payee, account] of [[0, "Paper Co", office], [1, "Paper Co", office], [2, "Paper Co", office], [3, "Split Ltd", office], [4, "Split Ltd", facilities]] as const) {
  await db.insert("financialTransactions", { societyId: S, connectionId: bankAccount!.connectionId, accountId: chequingId, externalId: `file:${chequingId}:hist-${i}`, date: `2026-02-0${i + 1}`, description: payee.toUpperCase(), counterparty: payee, amountCents: -20_00, category: account.name, accountingAccountId: String(account._id), categorizedBy: "manual" });
}
await rules.upsertPortable(owner, { societyId: S, conditions: [{ field: "payee", operator: "equals", value: "Ruled Inc" }], actions: { accountingAccountId: String(facilities._id) } });
await db.insert("financialTransactions", { societyId: S, connectionId: bankAccount!.connectionId, accountId: chequingId, externalId: `file:${chequingId}:hist-r1`, date: "2026-02-10", description: "RULED", counterparty: "Ruled Inc", amountCents: -5_00, category: office.name, accountingAccountId: String(office._id), categorizedBy: "manual" });
await db.insert("financialTransactions", { societyId: S, connectionId: bankAccount!.connectionId, accountId: chequingId, externalId: `file:${chequingId}:hist-r2`, date: "2026-02-11", description: "RULED", counterparty: "Ruled Inc", amountCents: -5_00, category: office.name, accountingAccountId: String(office._id), categorizedBy: "manual" });

const imported = await bank.importStatementPortable(owner, {
  societyId: S, accountId: chequingId, format: "csv", fileName: "april.csv",
  lines: [
    { date: "2026-04-02", amountCents: -31_00, description: "PAPER CO 0042", payee: "Paper Co" },
    { date: "2026-04-03", amountCents: -12_00, description: "SPLIT LTD", payee: "Split Ltd" },
    { date: "2026-04-04", amountCents: -7_00, description: "RULED INC", payee: "Ruled Inc" },
    { date: "2026-04-05", amountCents: -9_00, description: "NEW PAYEE" },
  ],
});
assert.deepEqual([imported.inserted, imported.categorized, imported.suggested, imported.uncategorized], [4, 1, 1, 3]);
const aprilLines = (await rows("financialTransactions")).filter((row) => row.importId === String(imported.importId));
assert.equal(aprilLines.length, 4, "every new line carries its import");
const paper = aprilLines.find((row) => row.counterparty === "Paper Co")!;
assert.equal((paper.suggestion as { accountingAccountId: string }).accountingAccountId, String(office._id));
assert.equal(paper.category, undefined, "a suggestion is not a category until accepted");
assert.equal(aprilLines.find((row) => row.counterparty === "Split Ltd")!.suggestion, undefined);
const ruled = aprilLines.find((row) => row.counterparty === "Ruled Inc")!;
assert.equal(ruled.categorizedBy, "rule", "a rule match always wins over a suggestion");
assert.equal(ruled.suggestion, undefined);

const accepted = await lines.acceptSuggestionsPortable(owner, { societyId: S, ids: [String(paper._id), String(ruled._id)] });
assert.deepEqual([accepted.accepted, accepted.skipped], [1, 1]);
const paperNow = await db.get(String(paper._id), "financialTransactions");
assert.equal(paperNow?.category, office.name);
assert.equal(paperNow?.categorizedBy, "suggestion");
assert.ok(paperNow?.suggestionAcceptedByName && paperNow.suggestionAcceptedAtISO, "accepting records who accepted");
assert.equal(paperNow?.suggestion, undefined);

// On demand, in batches: an older uncategorised Paper Co line gets the suggestion.
const olderPaper = await db.insert("financialTransactions", { societyId: S, connectionId: bankAccount!.connectionId, accountId: chequingId, externalId: `file:${chequingId}:old-paper`, date: "2026-01-20", description: "PAPER CO 0007", counterparty: "Paper Co", amountCents: -3_00 });
const suggested = await jobs.startSuggestPortable(owner, { societyId: S });
assert.equal(suggested.job.status, "done");
assert.equal(((await db.get(olderPaper, "financialTransactions"))?.suggestion as { accountingAccountId: string } | undefined)?.accountingAccountId, String(office._id));

/* ============================================ undo import, delete a line */

const second = await bank.importStatementPortable(owner, {
  societyId: S, accountId: chequingId, format: "csv", fileName: "may.csv",
  lines: [
    { date: "2026-05-02", amountCents: -40_00, description: "MAY ONE" },
    { date: "2026-05-03", amountCents: -41_00, description: "MAY TWO" },
  ],
});
const mayLines = (await rows("financialTransactions")).filter((row) => row.importId === String(second.importId));
await db.patch(String(mayLines[0]._id), { reconciledAtISO: "2026-05-31T00:00:00Z" });
const blocked = await bank.undoImportPortable(owner, { importId: String(second.importId) });
assert.equal(blocked.job.status, "blocked");
assert.equal(blocked.job.blockers.length, 1);
assert.match(blocked.job.blockers[0].reason, /reconciled/);
assert.equal((await rows("financialTransactions")).filter((row) => row.importId === String(second.importId)).length, 2, "nothing is removed while a line is held");
await db.patch(String(mayLines[0]._id), { reconciledAtISO: undefined });
const undone = await bank.undoImportPortable(owner, { importId: String(second.importId) });
assert.equal(undone.job.status, "done");
assert.equal(undone.job.changed, 2);
assert.equal((await rows("financialTransactions")).filter((row) => row.importId === String(second.importId)).length, 0);
assert.ok((await db.get(String(second.importId), "bankStatementImports"))?.undoneAtISO);
const deletions = (await rows("ledgerChanges")).filter((row) => row.action === "deleted");
assert.ok(deletions.length >= 2, "each removed line is in the change log");
const history2 = await bank.recentImportsPortable(owner, { societyId: S, accountId: chequingId });
assert.equal(history2.find((row) => String(row._id) === String(second.importId))?.undoJob?.status, "done");

// A single line: hand-entered or imported lines go; feed, reconciled and matched lines stay.
const feedLine = (await rows("financialTransactions")).find((row) => lines.lineSource(row as never) === "feed")!;
await assert.rejects(lines.deleteLinePortable(owner, { id: String(feedLine._id) }), /connected bank feed/);
const newPayee = aprilLines.find((row) => row.description === "NEW PAYEE")!;
await db.patch(String(newPayee._id), { matchedKind: "invoice", matchedId: "x" });
await assert.rejects(lines.deleteLinePortable(owner, { id: String(newPayee._id) }), /invoice payment/);
await db.patch(String(newPayee._id), { matchedKind: undefined, matchedId: undefined });
assert.equal((await lines.lineDeletionPortable(owner, { id: String(newPayee._id) })).canDelete, true);
await lines.deleteLinePortable(owner, { id: String(newPayee._id) });
assert.equal(await db.get(String(newPayee._id), "financialTransactions"), null);

console.log("rule jobs, suggestions, undo import and line delete: ok");
