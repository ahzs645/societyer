// Accounts page: truthful source and status, the account side panel's
// transactions, grouping, and merging a duplicate account (the same real
// account imported from Wave and from a bank download), including that a
// later import lands on the survivor and that Undo puts everything back.
// Runs on the portable engine seeded with the demo workspace.
import assert from "node:assert/strict";
import { tables } from "../src/lib/staticConvexFixtures";
import { MemoryDb } from "../shared/portable/memoryDb";
import type { PortableMutationCtx } from "../shared/portable/ctx";
import { makeCapabilities } from "../shared/portable/capabilities";
import * as accounts from "../shared/functions/bankAccounts";
import { refreshFinancialProviderDataPortable, type ProviderAccountInput, type ProviderTransactionInput } from "../shared/functions/financialProviderRefresh";

type SeedRow = Record<string, unknown> & { _id: string };
const seed: Record<string, SeedRow[]> = JSON.parse(JSON.stringify(tables));
seed.users = seed.users.map((u) => ({ ...u, status: "Active", authIssuer: "https://issuer.test", authSubject: `sub-${u._id}` }));
const db = new MemoryDb({ seed });
const S = String(seed.users[0].societyId);
const nested = async (): Promise<never> => { throw new Error("nested"); };
const ctxFor = (userId: string): PortableMutationCtx => ({
  db,
  principal: { kind: "user", runtime: "test", assurance: "trusted-workspace", subject: `sub-${userId}`, issuer: "https://issuer.test", userId, societyId: S },
  capabilities: makeCapabilities({}),
  runQuery: nested,
  runMutation: nested,
});
const mina = ctxFor(seed.users[0]._id);
const jordan = ctxFor("static_user_treasurer");

// Two one-time imports, like Over the Edge: a browser-backed Wave pull and a Vancity download.
const now = new Date().toISOString();
const waveId = await db.insert("financialConnections", { societyId: S, provider: "wave", status: "connected", syncMode: "browser", accountLabel: "Wave browser profile test", connectedAtISO: now, lastSyncAtISO: "2026-04-21T15:56:18.786Z", demo: false });
const vancityId = await db.insert("financialConnections", { societyId: S, provider: "vancity", status: "connected", syncMode: "browser", accountLabel: "Vancity", connectedAtISO: now, lastSyncAtISO: "2026-11-30T07:04:56.002Z", demo: false });

const waveAccounts: ProviderAccountInput[] = [
  { externalId: "wave-vancity", name: "Vancity Account", currency: "CAD", accountType: "Bank", balanceCents: 500_00, isRestricted: false },
  { externalId: "wave-td-cpp", name: "TD Bank CPP", currency: "CAD", accountType: "Bank", balanceCents: 200_00, isRestricted: false },
  { externalId: "wave-td-bia", name: "TD Bank BIA", currency: "CAD", accountType: "Bank", balanceCents: 3_000_00, isRestricted: false },
  { externalId: "wave-td-visa", name: "TD Credit Card", currency: "CAD", accountType: "Credit", balanceCents: 300_00, isRestricted: false },
];
const waveLines: ProviderTransactionInput[] = [
  { externalId: "w1", accountExternalId: "wave-vancity", date: "2025-01-13", description: "Vancity Transfer", amountCents: 450_00 },
  { externalId: "w2", accountExternalId: "wave-vancity", date: "2025-02-14", description: "Bill payment", amountCents: -90_00 },
  { externalId: "w3", accountExternalId: "wave-td-bia", date: "2025-03-31", description: "Interest credit", amountCents: 1_25 },
];
await refreshFinancialProviderDataPortable(mina, { societyId: S, connectionId: waveId, accounts: waveAccounts, transactions: waveLines });
const vancityAccounts: ProviderAccountInput[] = [{ externalId: "account-3", name: "Vancity E-Transfers ••8874", currency: "CAD", accountType: "Bank", balanceCents: 21_002_75, isRestricted: false }];
const vancityLines: ProviderTransactionInput[] = [
  { externalId: "v1", accountExternalId: "account-3", date: "2025-02-14", description: "e-Transfer debit", amountCents: -90_00 },
  { externalId: "v2", accountExternalId: "account-3", date: "2025-03-08", description: "Mobile deposit", amountCents: 20_000_00 },
  { externalId: "v3", accountExternalId: "account-3", date: "2025-03-09", description: "Service charge", amountCents: -5_00 },
];
await refreshFinancialProviderDataPortable(mina, { societyId: S, connectionId: vancityId, accounts: vancityAccounts, transactions: vancityLines });

const byName = async (name: string) => {
  const rows = (await db.query("financialAccounts").collect()).filter((row) => row.societyId === S && row.name === name);
  assert.equal(rows.length, 1, `one ${name}`);
  return String(rows[0]._id);
};
const vancityWave = await byName("Vancity Account");
const vancityBank = await byName("Vancity E-Transfers ••8874");
const tdCpp = await byName("TD Bank CPP");
const tdBia = await byName("TD Bank BIA");
const tdVisa = await byName("TD Credit Card");

/* ------------------------------------------------ truthful status */

let overview = await accounts.overviewPortable(mina, { societyId: S });
const row = (id: string) => overview.rows.find((entry) => entry._id === id)!;
assert.deepEqual([row(tdCpp).sourceLabel, row(tdCpp).status, row(tdCpp).feed, row(tdCpp).canSync], ["Wave", "imported", "snapshot", false], "a browser Wave pull is an import: not Synced, no Sync now");
assert.equal(row(tdCpp).importedAtISO, "2026-04-21T15:56:18.786Z");
assert.equal(row(tdCpp).lastSyncAtISO, undefined, "never says Synced");
assert.deepEqual([row(vancityBank).source, row(vancityBank).sourceLabel, row(vancityBank).status], ["import", "Vancity", "imported"], "a Vancity download is not a manual account");
assert.equal(Object.keys(overview.counts).includes("manual"), false, "no Manual tab");

/* ------------------------------------------------ side panel transactions */

const panel = await accounts.accountTransactionsPortable(mina, { id: vancityBank, limit: 2 });
assert.deepEqual(panel.rows.map((line) => line.date), ["2025-03-09", "2025-03-08"], "newest first");
assert.deepEqual([panel.total, panel.nextOffset, panel.moneyInCents, panel.moneyOutCents], [3, 2, 20_000_00, -95_00]);
const panel2 = await accounts.accountTransactionsPortable(mina, { id: vancityBank, offset: panel.nextOffset!, limit: 2 });
assert.deepEqual([panel2.rows.map((line) => line.date), panel2.nextOffset], [["2025-02-14"], null]);

/* ------------------------------------------------ group (two real accounts at one bank) */

await accounts.setParentPortable(mina, { id: tdBia, parentAccountId: tdCpp });
overview = await accounts.overviewPortable(mina, { societyId: S });
assert.equal(row(tdBia).parentName, "TD Bank CPP");
assert.equal(overview.rows.findIndex((entry) => entry._id === tdBia), overview.rows.findIndex((entry) => entry._id === tdCpp) + 1, "the sub-account lists right under its parent");
await assert.rejects(accounts.setParentPortable(mina, { id: tdVisa, parentAccountId: tdCpp }), /liability account/, "a credit card can't sit under a bank account");
await assert.rejects(accounts.setParentPortable(jordan, { id: tdBia }), /financials:write/);

/* ------------------------------------------------ named account groups */

const tdAccounts = [tdBia, tdCpp, tdVisa];
const groupTd = { societyId: S, accountIds: tdAccounts, groupName: "  TD  " };
const originalBalances = tdAccounts.map((id) => row(id).balanceCents);
await assert.rejects(accounts.setGroupPortable(jordan, groupTd), /financials:write/);
const foreignId = await db.insert("financialAccounts", { societyId: "other-workspace", name: "Foreign account", accountType: "Bank" });
await assert.rejects(accounts.setGroupPortable(mina, { ...groupTd, accountIds: [tdBia, foreignId] }), /not found/i);
overview = await accounts.overviewPortable(mina, { societyId: S });
assert.equal(row(tdBia).groupName, undefined, "a rejected batch doesn't change the other accounts");
await accounts.setGroupPortable(mina, groupTd);
overview = await accounts.overviewPortable(mina, { societyId: S });
assert.deepEqual(tdAccounts.map((id) => row(id).groupName), ["TD", "TD", "TD"]);
assert.deepEqual(tdAccounts.map((id) => row(id).balanceCents), originalBalances);
assert.equal(row(tdBia).parentAccountId, tdCpp, "a named group preserves existing statement hierarchy");
assert.equal(row(tdVisa).parentAccountId, undefined, "the card stays in its own statement section");

await accounts.setArchivedPortable(mina, { id: tdBia, archived: true });
overview = await accounts.overviewPortable(mina, { societyId: S });
assert.equal(row(tdBia).archived, true);
assert.equal(row(tdBia).groupName, "TD");
assert.equal((await accounts.accountTransactionsPortable(mina, { id: tdBia })).total, 1);
await assert.rejects(accounts.setGroupPortable(mina, { ...groupTd, groupName: "Different group" }), /archived or merged/);
await accounts.setArchivedPortable(mina, { id: tdBia, archived: false });
await accounts.setGroupPortable(mina, { ...groupTd, accountIds: [tdVisa], groupName: null });
overview = await accounts.overviewPortable(mina, { societyId: S });
assert.deepEqual(tdAccounts.map((id) => row(id).groupName), ["TD", "TD", undefined]);
assert.equal(row(tdBia).archived, false);

/* ------------------------------------------------ merge refusals */

await assert.rejects(accounts.mergeAccountsPortable(mina, { sourceId: tdVisa, targetId: tdCpp }), /same kind/, "a credit card never merges into a bank account");
await assert.rejects(accounts.mergeAccountsPortable(jordan, { sourceId: vancityBank, targetId: vancityWave }), /financials:write/, "read-only finance access can't merge");
await assert.rejects(accounts.mergeAccountsPortable(mina, { sourceId: tdCpp, targetId: tdBia }), /sits under/, "merging a parent into its own sub-account is refused");

/* ------------------------------------------------ merge the duplicate */

// A posted journal line on the duplicate moves with it, and can come back.
const entryId = await db.insert("journalEntries", { societyId: S, date: "2025-03-08", memo: "Deposit", status: "posted", source: "test", createdAtISO: now, updatedAtISO: now });
const journalLineId = await db.insert("journalLines", { societyId: S, journalEntryId: entryId, accountId: vancityBank, lineOrder: 0, amountCents: 20_000_00, side: "debit", createdAtISO: now, updatedAtISO: now });

const preview = await accounts.mergePreviewPortable(mina, { sourceId: vancityBank, targetId: vancityWave });
assert.deepEqual([preview.error, preview.transactionCount, preview.journalLineCount, preview.likelyDuplicates], [null, 3, 1, 1], "one line has the same date and amount in both");
const merged = await accounts.mergeAccountsPortable(mina, { sourceId: vancityBank, targetId: vancityWave });
assert.equal(merged.transactionCount, 3);
overview = await accounts.overviewPortable(mina, { societyId: S });
assert.equal(row(vancityBank).archived, true, "the duplicate leaves the list");
assert.equal(row(vancityBank).mergedInto?.name, "Vancity Account");
assert.equal(row(vancityBank).balanceCents, 0, "its balance isn't counted twice");
assert.equal(row(vancityWave).transactionCount, 5);
assert.equal(row(vancityWave).mergedFrom[0]?.name, "Vancity E-Transfers ••8874");
assert.equal((await db.get(journalLineId))?.accountId, vancityWave, "posted lines move too");
assert.equal(await accounts.cashLedgerAccountId(mina, S, vancityBank), vancityWave, "anything still naming the old account posts to the survivor");
assert.equal((await accounts.cashLedgerAccounts(mina, S)).get(vancityBank), vancityWave);
const survivorPanel = await accounts.accountTransactionsPortable(mina, { id: vancityWave });
assert.equal(survivorPanel.rows.filter((line) => line.mergedFromName === "Vancity E-Transfers ••8874").length, 3, "moved lines say where they came from");
await assert.rejects(accounts.setArchivedPortable(mina, { id: vancityBank, archived: false }), /Undo the merge/);
await assert.rejects(accounts.mergeAccountsPortable(mina, { sourceId: vancityWave, targetId: tdCpp }), /already merged into Vancity Account/, "no merge chains");

/* ------------------------------------------------ re-importing doesn't bring the duplicate back */

await refreshFinancialProviderDataPortable(mina, {
  societyId: S,
  connectionId: vancityId,
  accounts: vancityAccounts,
  transactions: [...vancityLines, { externalId: "v4", accountExternalId: "account-3", date: "2025-04-01", description: "e-Transfer credit", amountCents: 75_00 }],
});
await refreshFinancialProviderDataPortable(mina, { societyId: S, connectionId: waveId, accounts: waveAccounts, transactions: waveLines });
const vancityNamed = (await db.query("financialAccounts").collect()).filter((entry) => entry.societyId === S && entry.name === "Vancity E-Transfers ••8874");
assert.equal(vancityNamed.length, 1, "no new account");
assert.equal((await db.get(vancityBank))?.balanceCents, 0, "the tombstone stays empty");
const allLines = (await db.query("financialTransactions").collect()).filter((line) => line.societyId === S && ["v1", "v2", "v3", "v4"].includes(String(line.externalId)));
assert.equal(allLines.length, 4, "no line imported twice");
assert.ok(allLines.every((line) => line.accountId === vancityWave && line.mergedFromAccountId === vancityBank), "the new line lands on the survivor too");
overview = await accounts.overviewPortable(mina, { societyId: S });
assert.equal(row(vancityWave).transactionCount, 6);
assert.equal(row(vancityWave).balanceCents, 500_00, "the survivor keeps its own balance");

/* ------------------------------------------------ undo */

const undone = await accounts.undoMergePortable(mina, { mergeId: merged.mergeId });
assert.equal(undone.transactionCount, 4, "including the line a later import routed");
overview = await accounts.overviewPortable(mina, { societyId: S });
assert.deepEqual([row(vancityBank).archived, row(vancityBank).mergedInto, row(vancityBank).transactionCount, row(vancityBank).balanceCents], [false, undefined, 4, 21_002_75]);
assert.equal(row(vancityWave).transactionCount, 2);
assert.equal(row(vancityWave).mergedFrom.length, 0);
assert.equal((await db.get(journalLineId))?.accountId, vancityBank, "the posted line goes back");
assert.equal((await db.get(vancityBank))?.mergedFromAccountId, undefined);
await assert.rejects(accounts.undoMergePortable(mina, { mergeId: merged.mergeId }), /already undone/);
// And a refresh after undo keeps them apart.
await refreshFinancialProviderDataPortable(mina, { societyId: S, connectionId: vancityId, accounts: vancityAccounts, transactions: vancityLines });
overview = await accounts.overviewPortable(mina, { societyId: S });
assert.equal(row(vancityBank).transactionCount, 4);

/* ------------------------------------------------ personal card */

await accounts.updateAccountPortable(mina, { id: tdCpp, paidByName: "Ahmad" });
overview = await accounts.overviewPortable(mina, { societyId: S });
assert.equal(row(tdCpp).paidByName, "Ahmad");
await accounts.updateAccountPortable(mina, { id: tdCpp, paidByName: "" });
overview = await accounts.overviewPortable(mina, { societyId: S });
assert.equal(row(tdCpp).paidByName, undefined);

/* ------------------------------------------------ a busy account merges in bounded steps */

{
  // The account that arrived twice with years of history: 1,300 bank lines and 1,300 posted journal lines.
  const big = await accounts.createManualAccountPortable(mina, { societyId: S, name: "Busy chequing (bank download)", kind: "bank", currency: "CAD", openingBalanceCents: 0, openingDate: "2025-01-01" });
  const keep = await accounts.createManualAccountPortable(mina, { societyId: S, name: "Busy chequing", kind: "bank", currency: "CAD", openingBalanceCents: 0, openingDate: "2025-01-01" });
  const bigId = String(big.accountId), keepId = String(keep.accountId);
  const connection = (await db.get(bigId))?.connectionId;
  const busyEntry = await db.insert("journalEntries", { societyId: S, date: "2025-06-01", memo: "History", status: "posted", source: "test", createdAtISO: now, updatedAtISO: now });
  for (let index = 0; index < 1300; index++) {
    await db.insert("financialTransactions", { societyId: S, connectionId: connection, accountId: bigId, externalId: `busy-${index}`, date: `2025-${String(1 + (index % 12)).padStart(2, "0")}-15`, description: "History", amountCents: 100 + index });
    await db.insert("journalLines", { societyId: S, journalEntryId: busyEntry, accountId: bigId, lineOrder: index, amountCents: 100 + index, side: "debit", createdAtISO: now, updatedAtISO: now });
  }
  // Each step's reads, counted on a hosted-style call (one step per call).
  let gets = 0, ranges = 0, rows = 0;
  const counting = new Proxy(db, {
    get(target, property, receiver) {
      if (property === "get") return async (...args: Parameters<typeof db.get>) => { gets += 1; return target.get(...args); };
      if (property === "query") return (table: string) => {
        const query = target.query(table);
        const wrap = (inner: typeof query): typeof query => new Proxy(inner, {
          get(q, key, r) {
            const value = Reflect.get(q, key, r);
            if (typeof value !== "function") return value;
            if (["collect", "take", "first", "unique", "paginate"].includes(String(key))) {
              return async (...args: unknown[]) => {
                ranges += 1;
                const result = await (value as (...a: unknown[]) => Promise<unknown>).apply(q, args);
                rows += Array.isArray(result) ? result.length : result && typeof result === "object" && Array.isArray((result as { page?: unknown[] }).page) ? (result as { page: unknown[] }).page.length : result ? 1 : 0;
                return result;
              };
            }
            return (...args: unknown[]) => wrap((value as (...a: unknown[]) => typeof query).apply(q, args));
          },
        });
        return wrap(query);
      };
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const hosted: PortableMutationCtx = { ...mina, db: counting, principal: { ...mina.principal, runtime: "convex-hosted" } as PortableMutationCtx["principal"] };
  let step = await accounts.mergeAccountsPortable(hosted, { sourceId: bigId, targetId: keepId });
  let worst = { gets: 0, ranges: 0, rows: 0 };
  let steps = 1;
  while (step.more) {
    gets = 0; ranges = 0; rows = 0;
    step = await accounts.runMergeSteps(hosted, step.mergeId, step.step);
    worst = { gets: Math.max(worst.gets, gets), ranges: Math.max(worst.ranges, ranges), rows: Math.max(worst.rows, rows) };
    assert.ok((steps += 1) < 100, "the merge finishes");
  }
  assert.equal(step.status, "applied");
  assert.ok(steps > 10, `the merge ran in steps (${steps})`);
  // A step reads at most one page of lines plus one read per line moved: far inside 4,096 index ranges.
  assert.ok(worst.ranges + worst.gets < 1200, `each step stays bounded (${JSON.stringify(worst)})`);
  assert.ok(worst.rows <= 2 * accounts.MERGE_PAGE + 50, `each step reads about a page of rows (${JSON.stringify(worst)})`);
  const mergeRow = await db.get(step.mergeId);
  assert.deepEqual([mergeRow?.moves.length, mergeRow?.movesStored, mergeRow?.transactionCount], [0, "table", 1300], "the merge document stays small; moves are kept one per row");
  const moveRows = (await db.query("bankAccountMergeMoves").collect()).filter((move) => move.mergeId === step.mergeId);
  assert.equal(moveRows.filter((move) => move.table === "journalLines").length, 1300, "every moved journal line is recorded for Undo");
  assert.ok((await db.query("journalLines").collect()).filter((line) => line.journalEntryId === busyEntry).every((line) => line.accountId === keepId));
  let undo = await accounts.undoMergePortable(hosted, { mergeId: step.mergeId });
  while (undo.more) undo = await accounts.runMergeSteps(hosted, undo.mergeId, undo.step);
  assert.deepEqual([undo.status, undo.transactionCount, undo.restored], ["undone", 1300, 1300], "undo moves every line back");
  assert.ok((await db.query("journalLines").collect()).filter((line) => line.journalEntryId === busyEntry).every((line) => line.accountId === bigId));
  assert.ok((await db.query("financialTransactions").collect()).filter((line) => String(line.externalId ?? "").startsWith("busy-")).every((line) => line.accountId === bigId && line.mergedFromAccountId === undefined));
}

console.log("Bank account merge checks passed: truthful status, side panel paging, grouping, merge refusals, merge, re-import routing and undo, and a busy account merged and undone in bounded steps.");
