/**
 * Journal entry numbers (shared/journalNumbers.ts, shared/functions/journalNumbering.ts,
 * shared/functions/journalNumberReports.ts).
 *
 * 1. Numbers come from the ledger writer: every new entry gets the next one,
 *    unique and increasing in insertion order; a bulk insert takes a block
 *    with one counter write; posting a draft, editing, voiding and reversing
 *    never change a number (the reversal gets its own); deleting a draft
 *    records the gap; a number can't be set or changed by hand.
 * 2. Every write path that creates an entry yields a number: each portable
 *    function that posts is driven on the demo workspace (listed in
 *    `POSTING_PATHS`), and every `insert("journalEntries")` in the code is
 *    accounted for, so a new one is noticed.
 * 3. The backfill numbers existing entries by date and creation order after
 *    the highest number present, keeps older numbers, reports duplicates, is
 *    idempotent, and leaves the stored balances (check-ledger-rollup.ts)
 *    identical.
 * 4. Lookups: go-to by number finds an entry in its own workspace only, the
 *    search text matches typed numbers, and the gaps report lists missing
 *    numbers with their reason.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalStoreDb, MemoryDb, MemoryRowStore, PortableRuntime, definePortableMutation, definePortableQuery, makeCapabilities } from "../shared/portable/index";
import type { PortableDoc, PortableMutationCtx, PortablePrincipal, PortableQueryCtx, TransactionalDb } from "../shared/portable/index";
import type { RowStoreOp } from "../shared/portable/localRowStore";
import { PORTABLE_FUNCTIONS } from "../shared/functions/registry";
import { formatJournalNumber, journalEntryLabel, journalNumberSearchText, looksLikeJournalNumber, missingNumbers, parseJournalNumber } from "../shared/journalNumbers";
import { NUMBER_CHANGE_REFUSED, highestJournalSequence } from "../shared/functions/journalNumbering";
import { startBuildPortable, startVerifyPortable } from "../shared/functions/ledgerRollup";
import { parseSearchTerms, recordMatchesSearch } from "../src/platform/record-engine/record-table/utils/filterRecords";
import { PORTABLE_TEST_AUTH_SUBJECT, PORTABLE_TEST_IDENTITY, portableTestPrincipal, seedPortableTestMembership } from "./portable-test-fixture";

/* ------------------------------------------------------------ helpers */

const ROOT = join(import.meta.dirname, "..");
type Entry = PortableDoc & { societyId: string; entryNumber?: string; entrySequence?: number; date: string; status: string; source: string; memo: string };

function runtimeFor(db: TransactionalDb, principal: () => PortablePrincipal) {
  return new PortableRuntime({ db, capabilities: makeCapabilities({}), principalProvider: principal }).registerAll(PORTABLE_FUNCTIONS);
}

function harness(db: TransactionalDb, principal: () => PortablePrincipal) {
  let counter = 0;
  const bare = () => new PortableRuntime({ db, capabilities: makeCapabilities({}), principalProvider: principal });
  return {
    mutate<R>(handler: (ctx: PortableMutationCtx) => Promise<R>): Promise<R> {
      const name = `numbers:m${(counter += 1)}`;
      return bare().register(definePortableMutation({ name, handler: (ctx: PortableMutationCtx) => handler(ctx) })).runMutation<R>(name, {});
    },
    read<R>(handler: (ctx: PortableQueryCtx) => Promise<R>): Promise<R> {
      const name = `numbers:q${(counter += 1)}`;
      return bare().register(definePortableQuery({ name, handler: (ctx: PortableQueryCtx) => handler(ctx) })).runQuery<R>(name, {});
    },
  };
}

async function entriesOf(db: TransactionalDb, societyId: string): Promise<Entry[]> {
  return (await db.query<Entry>("journalEntries").collect()).filter((row) => row.societyId === societyId);
}

/** Every entry has a number in the run, no two share one, and the numbers match their places. */
async function assertAllNumbered(db: TransactionalDb, societyId: string, label: string) {
  const entries = await entriesOf(db, societyId);
  const seen = new Map<number, string>();
  for (const entry of entries) {
    assert.equal(typeof entry.entrySequence, "number", `${label}: ${entry.memo} (${entry.source}) has a place in the run`);
    assert.equal(entry.entryNumber, formatJournalNumber(entry.entrySequence!), `${label}: ${entry.memo} shows its own number`);
    assert.ok(!seen.has(entry.entrySequence!), `${label}: ${entry.entryNumber} is used once (also by ${seen.get(entry.entrySequence!)})`);
    seen.set(entry.entrySequence!, entry.memo);
  }
  return entries;
}

const refuses = async (label: string, pattern: RegExp, run: () => Promise<unknown>) => {
  await assert.rejects(run, (error: unknown) => {
    assert.match(error instanceof Error ? error.message : String(error), pattern, label);
    return true;
  }, label);
};

/* ------------------------------------------------------------ 0. the number itself */

{
  assert.equal(formatJournalNumber(1), "JE-000001");
  assert.equal(formatJournalNumber(123), "JE-000123");
  assert.equal(formatJournalNumber(1_234_567), "JE-1234567");
  for (const typed of ["JE-000123", "JE-123", "je 123", "JE123", "je-0123", "#123", "# 123"]) assert.equal(parseJournalNumber(typed), 123, typed);
  for (const typed of ["123", "12.50", "JE-", "rent 123", "JE-0", "", "OB-2025"]) assert.equal(parseJournalNumber(typed), null, typed);
  assert.equal(parseJournalNumber("123", { allowBareDigits: true }), 123);
  assert.equal(looksLikeJournalNumber("JE-7"), true);
  assert.equal(looksLikeJournalNumber("Rent"), false);
  assert.equal(journalEntryLabel({ entryNumber: "JE-000007", memo: "Accrue audit fee" }), "JE-000007 Accrue audit fee");
  assert.equal(journalEntryLabel({ memo: "Accrue audit fee" }), "Accrue audit fee");
  assert.match(journalNumberSearchText({ entryNumber: "JE-000007", entrySequence: 7 }), /JE-7\b/);
  assert.deepEqual(missingNumbers([1, 2, 4, 7], 1, 8), [3, 5, 6, 8]);
  // The journal entries table's quick search finds an entry by its number as people type it.
  const fields = [{ name: "memo", label: "Description", fieldType: "TEXT" }, { name: "entryNumber", label: "Number", fieldType: "TEXT" }] as unknown as Parameters<typeof recordMatchesSearch>[1];
  const row = { memo: "Accrue audit fee", entryNumber: "JE-000123", _searchText: journalNumberSearchText({ entryNumber: "JE-000123", entrySequence: 123 }) };
  for (const typed of ["JE-000123", "JE-123", "je-123", "#123", "000123", "je 123"]) assert.ok(recordMatchesSearch(row, fields, parseSearchTerms(typed)), `the quick search finds ${typed}`);
  assert.ok(!recordMatchesSearch(row, fields, parseSearchTerms("JE-124")), "another number does not match");
  console.log("✓ the number: JE-000123, read back from what people type");
}

/* ------------------------------------------------------------ the demo workspace */

{
  const { tables } = await import("../src/lib/staticConvexFixtures");
  const entries = (tables as Record<string, Entry[]>).journalEntries;
  const sequences = entries.map((entry) => Number(entry.entrySequence)).sort((a, b) => a - b);
  const gapRows = ((tables as Record<string, PortableDoc[]>).ledgerChanges ?? []).filter((row) => typeof row.entrySequence === "number");
  assert.equal(gapRows.length, 1, "the demo has one deleted draft in its change log");
  const gap = Number(gapRows[0].entrySequence);
  assert.deepEqual(missingNumbers(sequences, 1, entries.length + 1), [gap], "the demo journal is numbered 1 to N with only the deleted draft's number missing");
  assert.match(String(gapRows[0].recordLabel), new RegExp(`^${formatJournalNumber(gap)} `));
  for (const entry of entries) assert.equal(entry.entryNumber, formatJournalNumber(Number(entry.entrySequence)));
  const ordered = [...entries].sort((a, b) => Number(a.entrySequence) - Number(b.entrySequence));
  assert.equal(ordered[0].source, "opening_balance", "JE-000001 is the opening balances");
  for (let index = 1; index < ordered.length; index++) assert.ok(ordered[index - 1].date <= ordered[index].date, "the demo is numbered in date order");
  assert.ok(entries.every((entry) => !String(entry.memo).includes(String(entry.entryNumber))), "no description repeats its number");
  console.log(`✓ demo: ${entries.length} entries numbered JE-000001 to ${formatJournalNumber(entries.length + 1)} in date order, ${formatJournalNumber(gap)} a deleted draft`);
}

/* ------------------------------------------------------------ 1. the writer */

{
  const db = new MemoryDb({ seed: {} });
  const h = harness(db, portableTestPrincipal);
  const { S, other, accounts } = await h.mutate(async (ctx) => {
    const S = await ctx.db.insert("societies", { name: "Numbers Co", fiscalYearEnd: "03-31" });
    await seedPortableTestMembership(ctx, S);
    const other = await ctx.db.insert("societies", { name: "Other Co" });
    const account = (societyId: string, code: string, name: string, accountType: string) =>
      ctx.db.insert("financialAccounts", { societyId, externalId: `societyer:${code}`, code, name, currency: "CAD", accountType, balanceCents: 0, isRestricted: false });
    const accounts = [await account(S, "1000", "Chequing", "Bank"), await account(S, "5000", "Supplies", "Expense"), await account(other, "1000", "Chequing", "Bank")];
    return { S, other, accounts };
  });
  // A signed-in member of Numbers Co only (not the local file's owner, who may open any workspace in it).
  const member = (): PortablePrincipal => ({ kind: "user", runtime: "test", assurance: "verified-jwt", subject: PORTABLE_TEST_AUTH_SUBJECT, issuer: PORTABLE_TEST_IDENTITY.issuer });
  const rt = runtimeFor(db, member);
  const lines = (cents: number) => [{ accountId: accounts[1], amountCents: cents, side: "debit" }, { accountId: accounts[0], amountCents: cents, side: "credit" }];
  const manual = (fields: Record<string, unknown>) => rt.runMutation<string>("accounting:upsertJournalEntry", { societyId: S, date: "2026-05-10", memo: "Supplies", source: "manual", status: "posted", lines: lines(1_000), ...fields });

  // New entries: the next number, in insertion order, whatever the date.
  const first = await manual({ memo: "First", date: "2026-06-30" });
  const second = await manual({ memo: "Second", date: "2026-04-02", status: "draft" });
  const third = await manual({ memo: "Third", date: "2026-05-15" });
  const number = async (id: string) => (await db.get<Entry>(id, "journalEntries"))!.entryNumber;
  assert.deepEqual([await number(first), await number(second), await number(third)], ["JE-000001", "JE-000002", "JE-000003"], "numbers follow insertion order, not dates");

  // Another workspace has its own run.
  const otherEntry = await h.mutate((ctx) => ctx.db.insert("journalEntries", { societyId: other, date: "2026-05-01", memo: "Theirs", source: "manual", status: "posted", createdAtISO: "2026-05-01T00:00:00.000Z", updatedAtISO: "2026-05-01T00:00:00.000Z" }));
  assert.equal(await number(otherEntry), "JE-000001", "another workspace starts its own run");

  // Posting a draft, editing, voiding and reversing keep the number; the reversal gets its own.
  await manual({ id: second, memo: "Second, posted", date: "2026-04-03", status: "posted", lines: lines(2_500) });
  assert.equal(await number(second), "JE-000002", "a posted draft keeps its number");
  await manual({ id: third, memo: "Third, edited", lines: lines(3_300) });
  assert.equal(await number(third), "JE-000003", "an edited entry keeps its number");
  const reversal = await rt.runMutation<string>("accounting:reverseJournalEntry", { id: third, date: "2026-06-01", reason: "Accrual reverses" });
  assert.equal(await number(third), "JE-000003", "a reversed entry keeps its number");
  assert.equal(await number(reversal), "JE-000004", "the reversal gets the next number");
  await rt.runMutation("accounting:voidJournalEntry", { id: first, reason: "Entered twice" });
  assert.equal(await number(first), "JE-000001", "a voided entry keeps its number");

  // A number can't be set or changed by hand, or by any write.
  await refuses("the journal form refuses a number", /number can't be set or changed/, () => manual({ entryNumber: "JE-000099" }));
  await refuses("the journal form refuses a number on an edit", /number can't be set or changed/, () => manual({ id: second, entryNumber: "JE-000099" }));
  await refuses("a patch can't change a number", /number can't be set or changed/, () => h.mutate((ctx) => ctx.db.patch(second, { entryNumber: "JE-000099" })));
  await refuses("a patch can't move a number in the run", /number can't be set or changed/, () => h.mutate((ctx) => ctx.db.patch(second, { entrySequence: 99 })));
  await refuses("a patch can't remove a number", /number can't be set or changed/, () => h.mutate((ctx) => ctx.db.patch(second, { entryNumber: undefined })));
  await refuses("a replace can't change a number", /number can't be set or changed/, () => h.mutate(async (ctx) => {
    const row = (await ctx.db.get<Entry>(second, "journalEntries"))!;
    const { _id, _creationTime, ...rest } = row;
    void _id; void _creationTime;
    await ctx.db.replace(second, { ...rest, entryNumber: "JE-000077", entrySequence: 77 });
  }));
  await h.mutate(async (ctx) => {
    const row = (await ctx.db.get<Entry>(second, "journalEntries"))!;
    const { _id, _creationTime, entryNumber, entrySequence, ...rest } = row;
    void _id; void _creationTime; void entryNumber; void entrySequence;
    await ctx.db.replace(second, { ...rest, memo: "Second, replaced" });
  });
  assert.equal(await number(second), "JE-000002", "a replace that leaves the number out keeps it");
  assert.equal(NUMBER_CHANGE_REFUSED.length > 0, true);
  // A number a caller puts on a new entry is not used: the writer gives the next one.
  const supplied = await h.mutate((ctx) => ctx.db.insert("journalEntries", { societyId: S, entryNumber: "JE-000002", entrySequence: 2, date: "2026-05-01", memo: "Supplied", source: "manual", status: "draft", createdAtISO: "2026-05-01T00:00:00.000Z", updatedAtISO: "2026-05-01T00:00:00.000Z" }));
  assert.equal(await number(supplied), "JE-000005", "a supplied number is replaced by the next one");

  // Deleting a draft leaves a gap, recorded with who and when; the number is not used again.
  await h.mutate((ctx) => ctx.db.delete(supplied));
  const gapRows = (await db.query("ledgerChanges").collect()).filter((row) => row.societyId === S && row.entrySequence === 5);
  assert.equal(gapRows.length, 1, "the deleted draft's number is recorded in the books change log");
  assert.equal(gapRows[0].action, "deleted");
  assert.equal(gapRows[0].actorName, "Portable fixture owner", "who deleted it");
  assert.ok(String(gapRows[0].atISO).length > 0, "when");
  assert.match(String(gapRows[0].recordLabel), /^JE-000005 Supplied/);
  const next = await manual({ memo: "After the gap" });
  assert.equal(await number(next), "JE-000006", "a deleted number is not used again");
  const gaps = await rt.runQuery<{ missing: Array<{ entryNumber: string; explained: boolean; deletedByName: string | null }>; highest: string }>("accounting:journalNumberGaps", { societyId: S });
  assert.equal(gaps.highest, "JE-000006");
  assert.deepEqual(gaps.missing.map((row) => [row.entryNumber, row.explained, row.deletedByName]), [["JE-000005", true, "Portable fixture owner"]], "the gaps report explains the gap");

  // A bulk insert takes consecutive numbers.
  const bulk = await h.mutate(async (ctx) => {
    const ids: string[] = [];
    for (let index = 0; index < 30; index++) ids.push(await ctx.db.insert("journalEntries", { societyId: S, date: `2026-07-${String(1 + (index % 28)).padStart(2, "0")}`, memo: `Bulk ${index}`, source: "import", status: "posted", createdAtISO: "2026-07-01T00:00:00.000Z", updatedAtISO: "2026-07-01T00:00:00.000Z" }));
    return ids;
  });
  const bulkNumbers = await Promise.all(bulk.map(async (id) => (await db.get<Entry>(id, "journalEntries"))!.entrySequence));
  assert.deepEqual(bulkNumbers, Array.from({ length: 30 }, (_, index) => 7 + index), "a bulk insert takes a consecutive block");
  await assertAllNumbered(db, S, "writer");
  const counter = (await db.query("financeRevisions").collect()).find((row) => row.societyId === S);
  assert.equal(counter?.journalNumberLast, 36, "the counter holds the last number given");

  // Go-to by number: this workspace only, from what people type.
  const find = (societyId: string, text: string) => rt.runQuery<{ entryId: string } | null>("accounting:findJournalEntryByNumber", { societyId, number: text });
  for (const typed of ["JE-000003", "JE-3", "#3", "3", "je 000003"]) assert.equal((await find(S, typed))?.entryId, third, `finds ${typed}`);
  assert.equal(await find(S, "JE-000005"), null, "a deleted number finds nothing");
  assert.equal(await find(S, "Supplies"), null, "a word is not a number");
  await refuses("another workspace's entries can't be searched", /permission|member|access/i, () => find(other, "JE-000001"));
  const labels = await rt.runQuery<Array<{ entryId: string; entryNumber: string }>>("accounting:journalEntryNumbers", { societyId: S, ids: [third, otherEntry, "journalEntries_missing"] });
  assert.deepEqual(labels, [{ entryId: third, entryNumber: "JE-000003" }], "link labels name only this workspace's entries, and echo nothing else");

  // A workspace whose counter was not copied (another deployment) continues after the highest number present.
  await db.delete(String(counter!._id));
  assert.equal(await h.read((ctx) => highestJournalSequence(ctx.db, S)), 36);
  const afterCopy = await manual({ memo: "After a copy" });
  assert.equal(await number(afterCopy), "JE-000037", "without the counter, numbering continues after the highest present");
  console.log("✓ writer: next number on insert, never changed, gaps recorded, refused by hand, found by number in its own workspace");
}

/* ------------------------------------------------------------ 1b. one counter write per mutation (the local store) */

{
  const store = new MemoryRowStore({});
  const commits: RowStoreOp[][] = [];
  const commit = store.commitBatch.bind(store);
  store.commitBatch = (ops: RowStoreOp[]) => { commits.push(ops); return commit(ops); };
  const db = new LocalStoreDb(store);
  const h = harness(db, portableTestPrincipal);
  const S = await h.mutate(async (ctx) => {
    const id = await ctx.db.insert("societies", { name: "Block Co" });
    await seedPortableTestMembership(ctx, id);
    return id;
  });
  commits.length = 0;
  await h.mutate(async (ctx) => {
    for (let index = 0; index < 40; index++) await ctx.db.insert("journalEntries", { societyId: S, date: "2026-03-01", memo: `Import ${index}`, source: "import", status: "posted", createdAtISO: "2026-03-01T00:00:00.000Z", updatedAtISO: "2026-03-01T00:00:00.000Z" });
  });
  assert.equal(commits.length, 1, "one transaction");
  const counterWrites = commits[0].filter((op) => op.kind === "upsert" && op.table === "financeRevisions");
  assert.equal(counterWrites.length, 1, "forty entries take their block with one counter write");
  assert.equal((counterWrites[0] as { row: PortableDoc }).row.journalNumberLast, 40);
  const sequences = (await entriesOf(db, S)).map((row) => row.entrySequence).sort((a, b) => Number(a) - Number(b));
  assert.deepEqual(sequences, Array.from({ length: 40 }, (_, index) => index + 1));
  // Two mutations started together are run one after the other by the local runtime: no shared number.
  await Promise.all([0, 1, 2].map((batch) => h.mutate(async (ctx) => {
    for (let index = 0; index < 5; index++) await ctx.db.insert("journalEntries", { societyId: S, date: "2026-03-02", memo: `Concurrent ${batch}.${index}`, source: "manual", status: "draft", createdAtISO: "2026-03-02T00:00:00.000Z", updatedAtISO: "2026-03-02T00:00:00.000Z" });
  })));
  await assertAllNumbered(db, S, "concurrent local mutations");
  assert.equal((await entriesOf(db, S)).length, 55);
  console.log("✓ block: a bulk insert writes the counter once; concurrent local mutations queue and never share a number");
}

/* ------------------------------------------------------------ 3. the backfill */

{
  const db = new MemoryDb({ seed: {} });
  const h = harness(db, portableTestPrincipal);
  const { S, accounts } = await h.mutate(async (ctx) => {
    const S = await ctx.db.insert("societies", { name: "Backfill Co", fiscalYearEnd: "12-31" });
    await seedPortableTestMembership(ctx, S);
    const account = (code: string, name: string, accountType: string) => ctx.db.insert("financialAccounts", { societyId: S, externalId: `societyer:${code}`, code, name, currency: "CAD", accountType, balanceCents: 0, isRestricted: false });
    return { S, accounts: [await account("1000", "Chequing", "Bank"), await account("4000", "Donations", "Income")] };
  });
  // Entries from before numbering: written straight to the store (no writer), in no particular order.
  const dates = ["2025-03-04", "2024-11-30", "2025-03-04", "2024-01-15", "2025-12-31", "2024-06-01", "2025-07-19", "2024-01-15"];
  const raw: string[] = [];
  for (const [index, date] of dates.entries()) {
    const id = await db.insert("journalEntries", { societyId: S, date, memo: `Old ${index}`, source: "manual", status: index === 6 ? "void" : "posted", createdAtISO: `${date}T00:00:00.000Z`, updatedAtISO: `${date}T00:00:00.000Z` });
    raw.push(id);
    await db.insert("journalLines", { societyId: S, journalEntryId: id, accountId: accounts[0], amountCents: 1_000 * (index + 1), side: "debit", lineOrder: 0, createdAtISO: "x", updatedAtISO: "x" });
    await db.insert("journalLines", { societyId: S, journalEntryId: id, accountId: accounts[1], amountCents: 1_000 * (index + 1), side: "credit", lineOrder: 1, createdAtISO: "x", updatedAtISO: "x" });
  }
  // Numbered before the run existed: one names a free place, one repeats it, one is not in the run.
  const legacy = await db.insert("journalEntries", { societyId: S, entryNumber: "JE-12", date: "2024-02-01", memo: "Legacy twelve", source: "manual", status: "posted", createdAtISO: "2024-02-01T00:00:00.000Z", updatedAtISO: "2024-02-01T00:00:00.000Z" });
  const repeat = await db.insert("journalEntries", { societyId: S, entryNumber: "JE-0012", date: "2024-02-02", memo: "Legacy twelve again", source: "manual", status: "posted", createdAtISO: "2024-02-02T00:00:00.000Z", updatedAtISO: "2024-02-02T00:00:00.000Z" });
  const opening = await db.insert("journalEntries", { societyId: S, entryNumber: "OB-2024", date: "2024-01-01", memo: "Opening balances", source: "opening_balance", status: "posted", createdAtISO: "2024-01-01T00:00:00.000Z", updatedAtISO: "2024-01-01T00:00:00.000Z" });
  const rt = runtimeFor(db, portableTestPrincipal);

  // Until the backfill runs, those entries show no number (none is made up) and the status says so.
  let status = await rt.runQuery<{ highest: string | null; unnumbered: number; outside: number }>("accounting:journalNumberStatus", { societyId: S });
  assert.deepEqual([status.highest, status.unnumbered, status.outside], [null, 8, 3]);

  // The stored balances exist before the backfill, and must not move.
  const build = await h.mutate((ctx) => startBuildPortable(ctx, { societyId: S }));
  assert.equal(build.state.phase, "ready");
  const balances = async () => JSON.stringify((await db.query("ledgerBalances").collect()).map(({ _id, _creationTime, updatedAtISO, ...row }) => { void _id; void _creationTime; void updatedAtISO; return row; }).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
  const untouched = async () => JSON.stringify((await entriesOf(db, S)).map(({ entryNumber, entrySequence, ...row }) => { void entryNumber; void entrySequence; return row; }).sort((a, b) => String(a._id).localeCompare(String(b._id))));

  // A new entry posted before the backfill takes the first free number.
  const early = await rt.runMutation<string>("accounting:upsertJournalEntry", { societyId: S, date: "2026-01-05", memo: "Posted before the backfill", source: "manual", status: "posted", lines: [{ accountId: accounts[0], amountCents: 500, side: "debit" }, { accountId: accounts[1], amountCents: 500, side: "credit" }] });
  assert.equal((await db.get<Entry>(early, "journalEntries"))!.entryNumber, "JE-000001");
  const before = await balances();
  const otherFields = await untouched();

  const job = await rt.runMutation<{ job: { status: string; kind: string; changed: number; total: number; skippedLocked: number } }>("transactionRules:startJournalNumberBackfill", { societyId: S });
  assert.equal(job.job.kind, "number_entries");
  assert.equal(job.job.status, "done", "the local runtime finishes the backfill in one call");
  assert.equal(job.job.total, 8, "eight entries had no number");
  assert.equal(job.job.skippedLocked, 2, "two older numbers stay outside the run");
  const entry = async (id: string) => (await db.get<Entry>(id, "journalEntries"))!;
  assert.equal((await entry(legacy)).entrySequence, 12, "an older number takes the place it names");
  assert.equal((await entry(legacy)).entryNumber, "JE-12", "and keeps showing as it did");
  assert.equal((await entry(repeat)).entrySequence, undefined, "a repeat of a number already placed stays outside the run");
  assert.equal((await entry(repeat)).entryNumber, "JE-0012");
  assert.equal((await entry(opening)).entryNumber, "OB-2024", "a number the run does not use is kept");
  // The rest: by date, then creation, after the highest number present (JE-12).
  const order = raw.map((id, index) => ({ id, date: dates[index], index })).sort((a, b) => a.date.localeCompare(b.date) || a.index - b.index);
  for (const [position, row] of order.entries()) {
    assert.equal((await entry(row.id)).entryNumber, formatJournalNumber(13 + position), `${row.date} #${row.index} is numbered in date order`);
  }
  assert.ok(await balances() === before, "the stored balances are identical after the backfill");
  const verify = await h.mutate((ctx) => startVerifyPortable(ctx, { societyId: S }));
  assert.equal(verify.state.phase, "ready", "the stored balances still check out");
  assert.ok(await untouched() === otherFields, "nothing but the number fields changed");

  // Run twice: nothing changes.
  const numbersAfter = JSON.stringify((await entriesOf(db, S)).map((row) => [row._id, row.entryNumber, row.entrySequence]));
  const again = await rt.runMutation<{ job: { status: string; changed: number } }>("transactionRules:startJournalNumberBackfill", { societyId: S });
  assert.equal(again.job.status, "done");
  assert.equal(again.job.changed, 0, "a second run changes nothing");
  assert.equal(JSON.stringify((await entriesOf(db, S)).map((row) => [row._id, row.entryNumber, row.entrySequence])), numbersAfter);

  // The next new entry continues after the backfill.
  const later = await rt.runMutation<string>("accounting:upsertJournalEntry", { societyId: S, date: "2026-02-01", memo: "After the backfill", source: "manual", status: "posted", lines: [{ accountId: accounts[0], amountCents: 500, side: "debit" }, { accountId: accounts[1], amountCents: 500, side: "credit" }] });
  assert.equal((await entry(later)).entryNumber, "JE-000021");

  status = await rt.runQuery("accounting:journalNumberStatus", { societyId: S });
  assert.deepEqual([status.highest, status.unnumbered, status.outside], ["JE-000021", 0, 2]);
  // The gaps report: 2 to 11 were never used (entries numbered before the run started at 12), unexplained; the outside numbers are listed.
  const gaps = await rt.runQuery<{ missing: Array<{ sequence: number; explained: boolean }>; outside: Array<{ entryNumber: string; kind: string; sameAs: string | null }> }>("accounting:journalNumberGaps", { societyId: S });
  assert.deepEqual(gaps.missing.map((row) => row.sequence), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.ok(gaps.missing.every((row) => !row.explained));
  assert.deepEqual(gaps.outside.map((row) => [row.entryNumber, row.kind, row.sameAs]), [["JE-0012", "duplicate", "JE-12"], ["OB-2024", "outside", null]], "duplicates are reported, not changed");
  console.log("✓ backfill: date order after the highest number, older numbers kept, duplicates reported, idempotent, balances identical");
}

/* ------------------------------------------------------------ 2. every write path */

/**
 * Every place the code inserts a journal entry, and the portable functions
 * that reach it. A new insert site fails this check until it is listed here
 * (and driven below when it is a new way of posting).
 */
const INSERT_SITES: Record<string, string> = {
  "shared/functions/accounting.ts:upsertJournalEntryPortable": "manual entry (accounting:upsertJournalEntry)",
  "shared/functions/accounting.ts:postTransactionCandidatePortable": "bank-line posting (accounting:postTransactionCandidate)",
  "shared/functions/accounting.ts:postTransactionCandidateAllocationPortable": "bank-line split posting (accounting:postTransactionCandidateAllocation)",
  "shared/functions/accounting.ts:backfillFinancialTransactionsToJournalPortable": "bank lines to the journal (accounting:backfillFinancialTransactionsToJournal, categorizing, rule runs)",
  "shared/functions/accounting.ts:postOpeningBalancesPortable": "opening balances (accounting:postOpeningBalances)",
  "shared/functions/accounting.ts:reverseJournalEntryPortable": "reversal (accounting:reverseJournalEntry)",
  "shared/functions/bills.ts:postEntry": "bills, bill payments, adjustments and their reversals (bills:*)",
  "shared/functions/booksImport.ts:postEntriesPortable": "books import (booksImport:postEntries)",
  "shared/functions/expenseReports.ts:setStatusPortable": "expense claim reimbursement (expenseReports:setStatus)",
  "shared/functions/invoiceLedger.ts:postLedgerEntry": "invoices, payments, refunds, revaluations (invoices:*)",
  "shared/functions/ledgerOps.ts:postJournalOnce": "depreciation, online payments, payment batches, recurring schedules",
  "shared/functions/payrollCalculationLedger.ts:payrollPost": "payroll accrual, payment and remittance (payrollCalculation:*, payrollRemittance:*)",
  "shared/functions/salesTax.ts:postEntry": "sales tax payments and rebates (salesTax:*)",
  "shared/functions/seed.ts:seedDemoLedger": "the demo seed (books)",
  "shared/functions/seed.ts:seedInvoiceLedger": "the demo seed (invoices)",
  "shared/functions/seed.ts:seedFinanceDemo": "the demo seed (bills)",
  "shared/functions/yearEndClose.ts:postAdjustmentPortable": "year-end adjustments (yearEndClose:postAdjustment)",
  "shared/functions/yearEndClose.ts:postClosingEntryPortable": "year-end closing entry (yearEndClose:postClosingEntry)",
  "shared/functions/yearEndClose.ts:reverseClosingEntryPortable": "reopening a closed year (yearEndClose:reverseClosingEntry)",
};

{
  const found = new Set<string>();
  const walk = (dir: string): string[] => readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((item) => item.isDirectory() ? walk(join(dir, item.name)) : item.name.endsWith(".ts") ? [join(dir, item.name)] : []);
  for (const file of [...walk("shared"), ...walk("convex").filter((path) => !path.includes("_generated"))]) {
    const text = readFileSync(join(ROOT, file), "utf8");
    const pattern = /insert(?:<[^>]*>)?\(\s*"journalEntries"/g;
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      const before = text.slice(0, match.index);
      const fn = [...before.matchAll(/(?:^|\n)(?:export )?(?:async )?function (\w+)/g)].at(-1)?.[1] ?? "(top level)";
      found.add(`${file}:${fn}`);
    }
  }
  const listed = new Set(Object.keys(INSERT_SITES));
  const unlisted = [...found].filter((site) => !listed.has(site));
  const gone = [...listed].filter((site) => !found.has(site));
  assert.deepEqual(unlisted, [], `journal entry inserts not listed in INSERT_SITES: ${unlisted.join(", ")}`);
  assert.deepEqual(gone, [], `INSERT_SITES lists inserts that no longer exist: ${gone.join(", ")}`);
  // None of them reaches past the writer (only the balance build and the number backfill unwrap it, and they insert no entries).
  for (const file of new Set([...found].map((site) => site.split(":")[0]))) {
    assert.doesNotMatch(readFileSync(join(ROOT, file), "utf8"), /unwrappedLedgerDb\(|withoutLedgerRollup\(\)/, `${file} inserts journal entries through the writer only`);
  }
  // Every one of them writes through a portable mutation's ctx.db, which is the ledger writer with numbering.
  for (const wiring of ["convex/lib/portable.ts", "shared/portable/define.ts"]) assert.match(readFileSync(join(ROOT, wiring), "utf8"), /ledgerAwareDb\(/, `${wiring} wraps mutations in the ledger writer`);
  assert.match(readFileSync(join(ROOT, "shared/functions/ledgerWriter.ts"), "utf8"), /return withJournalNumbers\(/, "the ledger writer applies numbering");
  console.log(`✓ ${found.size} journal entry insert sites, all through the ledger writer`);
}

/**
 * Drive every posting path: the domain checks that post (each runs its flows
 * through the real portable functions) are run here, with every journal entry
 * insert watched. An entry inserted by application code (shared/functions)
 * without a number fails; each insert site above must be reached.
 */
const POSTING_PATHS: Array<{ script: string; paths: string }> = [
  { script: "check-accounting-core.ts", paths: "bank-line posting and splits, manual entries" },
  { script: "check-accounting-program-tracking.ts", paths: "bank-line split posting with programs" },
  { script: "check-books-reports.ts", paths: "opening balances, bank lines to the journal, manual entries" },
  { script: "check-report-extensions.ts", paths: "manual entries and reversals" },
  { script: "check-banking-workflows.ts", paths: "expense claim reimbursement, bank lines to the journal" },
  { script: "check-finance-security.ts", paths: "expense claim reimbursement, payment batches" },
  { script: "check-payroll-remittance.ts", paths: "payroll remittance" },
  { script: "check-invoice-lifecycle.ts", paths: "invoice issue and payment" },
  { script: "check-invoice-corrections.ts", paths: "invoice credits, refunds and reversals" },
  { script: "check-bills.ts", paths: "bill and bill payment" },
  { script: "check-bill-adjustments.ts", paths: "bill adjustments and their reversals" },
  { script: "check-payroll-controls.ts", paths: "payroll accrual and payment" },
  { script: "check-finance-close.ts", paths: "year-end adjustments, closing entry, reopening" },
  { script: "check-finance-automation.ts", paths: "depreciation, recurring schedules, payment batches, online payment payouts" },
  { script: "check-sales-tax.ts", paths: "sales tax payment and rebate" },
  { script: "check-finance-imports.ts", paths: "books import" },
  // An account merge moves journal lines between accounts and a rule run re-codes bank lines;
  // neither makes an entry of its own, and the entries they touch keep their numbers.
  { script: "check-bank-account-merge.ts", paths: "account merge (moves lines)" },
  { script: "check-rule-jobs.ts", paths: "rule runs and categorizing" },
  // The fourth wave's postings.
  { script: "check-customer-credit.ts", paths: "customer credit received (deposit remainder), given by hand, applied, refunded and reversed" },
  { script: "check-cheque-register.ts", paths: "cheque payments, hand-entered cheques, voids and reissues" },
  { script: "check-statement-pdf.ts", paths: "bank lines added from a statement PDF" },
  { script: "check-payroll-recurring.ts", paths: "pay runs with recurring earnings and deductions, and their reversal" },
];

{
  const results = new Map<string, number>();
  const unnumbered: string[] = [];
  const failed: string[] = [];
  const dir = mkdtempSync(join(tmpdir(), "journal-numbers-"));
  try {
    for (const { script } of POSTING_PATHS) {
      const output = join(dir, `${script}.json`);
      const run = spawnSync(process.execPath, ["--import", "tsx", "--import", "./scripts/journal-number-watch.ts", `scripts/${script}`], {
        cwd: ROOT,
        env: { ...process.env, JOURNAL_NUMBER_WATCH_OUT: output, JOURNAL_NUMBER_WATCH_WRITER: "1" },
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
      if (run.status !== 0) {
        failed.push(`${script}: ${(run.stderr || run.stdout).trim().split("\n").slice(-6).join(" | ")}`);
        continue;
      }
      const watched = JSON.parse(readFileSync(output, "utf8")) as { reached: Record<string, number>; unnumbered: string[] };
      for (const [site, count] of Object.entries(watched.reached)) results.set(site, (results.get(site) ?? 0) + count);
      unnumbered.push(...watched.unnumbered.map((row) => `${script}: ${row}`));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // Paths no passing domain check posts through end to end: driven here, through the runtime.
  {
    const db = new MemoryDb({ seed: {} });
    const h = harness(db, portableTestPrincipal);
    const { S, bank, expense, equity } = await h.mutate(async (ctx) => {
      const S = await ctx.db.insert("societies", { name: "Paths Co" });
      await seedPortableTestMembership(ctx, S);
      const account = (code: string, name: string, accountType: string) => ctx.db.insert("financialAccounts", { societyId: S, externalId: `societyer:${code}`, code, name, currency: "CAD", accountType, balanceCents: 0, isRestricted: false });
      return { S, bank: await account("1000", "Chequing", "Bank"), expense: await account("5000", "Supplies", "Expense"), equity: await account("3000", "Net assets", "Equity") };
    });
    const rt = runtimeFor(db, portableTestPrincipal);
    const opening = await rt.runMutation<string>("accounting:postOpeningBalances", { societyId: S, date: "2026-01-01", lines: [{ accountId: bank, amountCents: 50_000, side: "debit" }, { accountId: equity, amountCents: 50_000, side: "credit" }] });
    assert.equal((await db.get<Entry>(opening, "journalEntries"))?.entryNumber, "JE-000001", "opening balances are numbered");
    results.set("shared/functions/accounting.ts:postOpeningBalancesPortable", 1);
    const claim = await db.insert("expenseReports", { societyId: S, title: "Snacks for the open house", claimantName: "Sam", amountCents: 2_500, currency: "CAD", status: "Approved", lines: [], createdAtISO: "2026-02-01T00:00:00.000Z", updatedAtISO: "2026-02-01T00:00:00.000Z" });
    await rt.runMutation("expenseReports:setStatus", { id: claim, status: "Paid", expenseAccountId: expense, bankAccountId: bank, paymentReference: "e-Transfer 42" });
    const paid = await db.get<PortableDoc & { journalEntryId?: string }>(claim, "expenseReports");
    assert.equal((await db.get<Entry>(String(paid?.journalEntryId), "journalEntries"))?.entryNumber, "JE-000002", "a claim reimbursement is numbered");
    results.set("shared/functions/expenseReports.ts:setStatusPortable", 1);
    await assertAllNumbered(db, S, "paths driven here");
  }
  assert.deepEqual(failed, [], "the domain checks that post ran to the end");
  assert.deepEqual(unnumbered, [], "every entry a posting path inserts has a number");
  const notReached = Object.keys(INSERT_SITES).filter((site) => !site.startsWith("shared/functions/seed.ts") && !results.has(site));
  assert.deepEqual(notReached, [], "every insert site is reached by a posting path");
  const total = [...results.values()].reduce((sum, count) => sum + count, 0);
  console.log(`✓ posting paths: ${total} entries posted through ${results.size} insert sites by ${POSTING_PATHS.length} domain checks, every one numbered`);
}

console.log("journal number checks passed.");
