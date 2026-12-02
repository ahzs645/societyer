// Getting bank data and old books in, end to end on the portable engine
// seeded with the demo workspace:
// - OFX / QFX / QBO and CSV statements land on the chosen money account (or
//   the account it was merged into), skip what is already there by bank id
//   and by date + amount + description, leave closed books alone, run payee
//   renames and categorisation rules, and flag a completed reconciliation
//   they fall inside.
// - Saved CSV layouts per bank.
// - QuickBooks / Xero / Wave books: mapping, opening balances, idempotent
//   re-import, refusal in closed periods, Undo, and conversion of USD lines
//   with stored Bank of Canada rates.
// Offline: rates come from fixtures/finance-import/boc-valet-sample.json.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tables } from "../src/lib/staticConvexFixtures";
import { MemoryDb } from "../shared/portable/memoryDb";
import type { PortableMutationCtx } from "../shared/portable/ctx";
import { makeCapabilities } from "../shared/portable/capabilities";
import * as accounts from "../shared/functions/bankAccounts";
import * as bank from "../shared/functions/bankImports";
import * as books from "../shared/functions/booksImport";
import * as fx from "../shared/functions/exchangeRates";
import { parseOfx } from "../shared/financeImport/ofx";
import { applyBankCsvMapping, detectBankCsv } from "../shared/financeImport/bankCsv";
import { parseCsv } from "../shared/financeImport/tabular";
import { parseLedgerRows, resolveLedger, type LedgerFileParse } from "../shared/financeImport/ledgerFile";
import { mappedSections, suggestAccountMappings, type AccountMappingRow } from "../shared/financeImport/booksMapping";
import { parseValetRates } from "../shared/exchangeRates";

const fixture = (name: string) => readFileSync(new URL(`../fixtures/finance-import/${name}`, import.meta.url), "utf8");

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
const owner = ctxFor(seed.users[0]._id);
const director = ctxFor("static_user_treasurer");

const rows = async (table: string) => (await db.query(table).collect()).filter((row) => row.societyId === S);
const linesOf = async (accountId: string) => (await rows("financialTransactions")).filter((row) => row.accountId === accountId);

/* ================================================ bank statements */

const { accountId: chequing } = await accounts.createManualAccountPortable(owner, { societyId: S, name: "Example CU chequing", kind: "bank", openingBalanceCents: 1_000_00, openingDate: "2026-01-31" });
const chequingId = String(chequing);
// A categorisation rule and a payee rename, run on each new line.
await db.insert("transactionRules", { societyId: S, name: "Coffee", priority: 0, enabled: true, conditions: [{ field: "description", operator: "contains", value: "COFFEE ROASTERS" }], actions: { category: "Meals" }, createdAtISO: "2026-01-01T00:00:00Z", updatedAtISO: "2026-01-01T00:00:00Z" });
await db.insert("payeeAliases", { societyId: S, match: "corner cafe", matchType: "contains", displayName: "Corner Café", createdAtISO: "2026-01-01T00:00:00Z", updatedAtISO: "2026-01-01T00:00:00Z" });

const ofx = parseOfx(fixture("chequing-v1.ofx")).statements[0];
const ofxLines = ofx.transactions.map((t) => ({ date: t.date, amountCents: t.amountCents, description: t.description, ...(t.fitId ? { fitId: t.fitId } : {}), ...(t.name ? { payee: t.name } : {}), ...(t.checkNumber ? { checkNumber: t.checkNumber } : {}) }));

let preview = await bank.previewStatementPortable(owner, { societyId: S, accountId: chequingId, lines: ofxLines, currency: "CAD", fileHash: "hash-v1" });
assert.deepEqual([preview.counts.new, preview.routed, preview.currencyError, preview.previousImport], [6, false, null, null]);

let result = await bank.importStatementPortable(owner, { societyId: S, accountId: chequingId, format: "ofx", fileName: "chequing-v1.ofx", fileHash: "hash-v1", currency: "CAD", lines: ofxLines, statementBalanceCents: ofx.ledgerBalanceCents, statementBalanceDate: ofx.ledgerBalanceDate });
assert.deepEqual([result.inserted, result.duplicates, result.categorized], [6, 0, 1]);
let lines = await linesOf(chequingId);
assert.equal(lines.length, 6);
assert.equal(lines.find((line) => String(line.description).startsWith("COFFEE"))?.category, "Meals", "rules run on new lines");
assert.equal(lines.filter((line) => line.counterparty === "Corner Café").length, 2, "payee renames run on new lines");
assert.equal(lines.find((line) => line.amountCents === -300_00)?.method, "Cheque 1042");
assert.ok(lines.every((line) => String(line.externalId).startsWith(`ofx:${chequingId}:`)));
const [record] = await bank.recentImportsPortable(owner, { societyId: S, accountId: chequingId });
assert.deepEqual([record.fileName, record.inserted, record.statementBalanceCents, record.statementBalanceDate], ["chequing-v1.ofx", 6, 2394_85, "2026-02-28"]);
let overview = await accounts.overviewPortable(owner, { societyId: S });
assert.equal(overview.rows.find((row) => row._id === chequingId)?.balanceCents, 1_000_00 + 6 * 0 + (-4520 - 500 - 500 + 125000 - 30000 - 495), "balance from opening plus imported lines");

// The same file again adds nothing, and the preview says it was imported before.
preview = await bank.previewStatementPortable(owner, { societyId: S, accountId: chequingId, lines: ofxLines, fileHash: "hash-v1" });
assert.equal(preview.previousImport?.fileName, "chequing-v1.ofx");
result = await bank.importStatementPortable(owner, { societyId: S, accountId: chequingId, format: "ofx", fileName: "chequing-v1.ofx", lines: ofxLines });
assert.deepEqual([result.inserted, result.duplicates], [0, 6]);

// The bank's CSV download of the same days: matched by date, amount and description.
const vancity = detectBankCsv(fixture("vancity.csv"));
const csvLines = applyBankCsvMapping(vancity.rows, vancity.mapping!).rows.map(({ sourceRow: _row, ...line }) => line);
preview = await bank.previewStatementPortable(owner, { societyId: S, accountId: chequingId, lines: csvLines });
assert.deepEqual(preview.lines.map((line) => line.status), ["duplicate", "possible_duplicate", "possible_duplicate", "new"]);
result = await bank.importStatementPortable(owner, { societyId: S, accountId: chequingId, format: "csv", fileName: "vancity.csv", layout: "vancity", lines: csvLines });
assert.deepEqual([result.inserted, result.duplicates, result.possibleDuplicates], [1, 1, 2], "possible duplicates stay out unless chosen");
assert.equal((await linesOf(chequingId)).length, 7);

// A file in another currency is refused.
await assert.rejects(bank.importStatementPortable(owner, { societyId: S, accountId: chequingId, format: "ofx", fileName: "usd.ofx", currency: "USD", lines: ofxLines }), /is in USD/);
// Read-only finance access can't import.
await assert.rejects(bank.importStatementPortable(director, { societyId: S, accountId: chequingId, format: "ofx", fileName: "x.ofx", lines: ofxLines }), /financials:write/);
// Only money accounts take statements.
const income = (await rows("financialAccounts")).find((row) => row.accountType === "Income")!;
await assert.rejects(bank.importStatementPortable(owner, { societyId: S, accountId: String(income._id), format: "csv", fileName: "x.csv", lines: csvLines }), /bank, credit card or cash/);

// Merge routing: the same real account imported twice, merged; a later import of the old one lands on the survivor.
const { accountId: duplicateAccount } = await accounts.createManualAccountPortable(owner, { societyId: S, name: "Example CU chequing (download)", kind: "bank", openingBalanceCents: 0, openingDate: "2026-01-31" });
const duplicateId = String(duplicateAccount);
await accounts.mergeAccountsPortable(owner, { sourceId: duplicateId, targetId: chequingId });
const qbo = parseOfx(fixture("chequing.qbo")).statements[0];
const qboLines = qbo.transactions.map((t) => ({ date: t.date, amountCents: t.amountCents, description: t.description, fitId: t.fitId }));
preview = await bank.previewStatementPortable(owner, { societyId: S, accountId: duplicateId, lines: qboLines });
assert.deepEqual([preview.routed, preview.account._id, preview.requestedAccount._id], [true, chequingId, duplicateId]);
result = await bank.importStatementPortable(owner, { societyId: S, accountId: duplicateId, format: "qbo", fileName: "chequing.qbo", lines: qboLines });
assert.deepEqual([result.routed, result.accountId, result.inserted], [true, chequingId, 2]);
const routed = (await linesOf(chequingId)).filter((line) => String(line.externalId).includes("QB-"));
assert.equal(routed.length, 2);
assert.ok(routed.every((line) => line.mergedFromAccountId === duplicateId), "routed lines remember their account so Undo merge moves them back");
assert.equal((await linesOf(duplicateId)).length, 0);

// A completed reconciliation the new lines fall inside is flagged; closed books are left alone.
const periodId = await db.insert("reconciliationPeriods", { societyId: S, accountId: chequingId, startDate: "2026-02-01", endDate: "2026-02-28", openingBalanceCents: 1_000_00, endingBalanceCents: 2394_85, status: "completed", clearedFingerprint: "snapshot-at-completion", createdAtISO: "2026-03-01T00:00:00Z", updatedAtISO: "2026-03-01T00:00:00Z" });
result = await bank.importStatementPortable(owner, { societyId: S, accountId: chequingId, format: "csv", fileName: "late.csv", lines: [{ date: "2026-02-20", amountCents: -1_00, description: "Missing fee" }] });
assert.equal(result.inserted, 1);
assert.equal((await db.get(periodId, "reconciliationPeriods"))?.status, "out_of_balance");
const settings = (await rows("booksSettings"))[0];
await db.patch(settings._id, { closeDate: "2026-02-28" });
result = await bank.importStatementPortable(owner, { societyId: S, accountId: chequingId, format: "csv", fileName: "closed.csv", lines: [{ date: "2026-02-27", amountCents: -2_00, description: "Old fee" }, { date: "2026-03-02", amountCents: -3_00, description: "New fee" }] });
assert.deepEqual([result.inserted, result.closedBooks], [1, 1]);
await db.patch(settings._id, { closeDate: undefined });

/* ================================================ saved CSV layouts */

const other = detectBankCsv(fixture("other-bank.csv"));
const mappingId = await bank.saveCsvMappingPortable(owner, { societyId: S, name: "Credit union chequing", institution: "Example CU", signature: other.signature, mapping: other.mapping!, accountId: chequingId, columnCount: other.columnCount });
assert.equal(await bank.saveCsvMappingPortable(owner, { societyId: S, name: "Credit union chequing (renamed)", signature: other.signature, mapping: other.mapping! }), mappingId, "one layout per file signature");
let saved = await bank.csvMappingsPortable(owner, { societyId: S });
assert.deepEqual(saved.map((row) => row.name), ["Credit union chequing (renamed)"]);
assert.equal(detectBankCsv(fixture("other-bank.csv"), saved).source, "saved");
await assert.rejects(bank.saveCsvMappingPortable(owner, { societyId: S, name: "Bad", signature: "nonsense", mapping: other.mapping! }), /can't be saved/);
await assert.rejects(bank.saveCsvMappingPortable(owner, { societyId: S, name: "Bad", signature: other.signature, mapping: { ...other.mapping!, dateColumn: 99 } }), /date column/);
await bank.removeCsvMappingPortable(owner, { id: String(mappingId) });
saved = await bank.csvMappingsPortable(owner, { societyId: S });
assert.equal(saved.length, 0);

/* ================================================ books import */

// Start from books without opening balances, so the import posts them.
for (const entry of (await rows("journalEntries")).filter((row) => row.source === "opening_balance")) {
  for (const line of (await rows("journalLines")).filter((row) => row.journalEntryId === entry._id)) await db.delete(line._id);
  await db.delete(entry._id);
}

type Prepared = { mappings: books.BooksMappingInput[]; rows: AccountMappingRow[] };
async function prepare(parse: LedgerFileParse, system: "quickbooks" | "xero" | "wave"): Promise<Prepared> {
  const context = await books.contextPortable(owner, { societyId: S, system });
  const mappingRows = suggestAccountMappings(parse.accounts, context.chart, context.savedMappings);
  return {
    rows: mappingRows,
    mappings: mappingRows.map((row) => ({
      sourceKey: row.source.key,
      ...(row.source.code ? { sourceCode: row.source.code } : {}),
      ...(row.choice.kind === "existing" ? { accountId: row.choice.accountId } : { create: { name: row.choice.name, ...(row.choice.code ? { code: row.choice.code } : {}), section: row.choice.section ?? "Expense" } }),
    })),
  };
}

async function runImport(parse: LedgerFileParse, system: "quickbooks" | "xero" | "wave", fileName: string, options: { opening?: boolean } = {}) {
  const prepared = await prepare(parse, system);
  const dates = parse.entries.map((entry) => entry.date);
  const openingDate = "2025-12-31";
  const started = await books.startPortable(owner, { societyId: S, system, fileName, kind: "ledger", dates: options.opening ? [...dates, openingDate] : dates, mappings: prepared.mappings });
  const context = await books.contextPortable(owner, { societyId: S, system });
  const accountIds = Object.fromEntries(started.accountMappings.map(({ sourceKey, accountId }) => [sourceKey, accountId]));
  const sections = mappedSections(prepared.rows.map((row) => ({ ...row, choice: { kind: "existing" as const, accountId: accountIds[row.source.key], reason: "chosen" as const } })), context.chart);
  const resolved = resolveLedger(parse, (key) => sections.get(key));
  const toAccount = (key: string) => accountIds[key];
  const entries: books.BooksEntryInput[] = resolved.entries.map((entry) => ({
    key: entry.key,
    date: entry.date,
    memo: entry.memo,
    ...(entry.reference ? { reference: entry.reference } : {}),
    lines: entry.lines.map((line) => ({ accountId: toAccount(line.accountKey), side: line.side, amountCents: line.amountCents, ...(line.currency ? { currency: line.currency } : {}) })),
  }));
  if (options.opening && resolved.openingBalances.length) {
    entries.unshift({ key: "opening", date: openingDate, memo: "Opening balances", opening: true, lines: resolved.openingBalances.map((line) => ({ accountId: toAccount(line.accountKey), side: line.side, amountCents: line.amountCents })) });
  }
  const posted = await books.postEntriesPortable(owner, { societyId: S, importId: String(started.importId), entries });
  await books.finishPortable(owner, { societyId: S, importId: String(started.importId) });
  return { ...posted, importId: String(started.importId), accountIds, resolved };
}

const balanceOf = async (accountId: string) => {
  const posted = new Set((await rows("journalEntries")).filter((entry) => entry.status === "posted").map((entry) => entry._id));
  return (await rows("journalLines"))
    .filter((line) => posted.has(line.journalEntryId) && line.accountId === accountId)
    .reduce((sum, line) => sum + (line.side === "debit" ? Number(line.amountCents) : -Number(line.amountCents)), 0);
};

const qboGl = parseLedgerRows(parseCsv(fixture("qbo-general-ledger.csv")));
// Read-only finance access can't import books.
await assert.rejects(books.startPortable(director, { societyId: S, system: "quickbooks", fileName: "gl.csv", kind: "ledger", dates: ["2026-01-05"], mappings: [] }), /Admin|permission|role/i);
let imported = await runImport(qboGl, "quickbooks", "qbo-general-ledger.csv", { opening: true });
assert.deepEqual([imported.posted, imported.skipped, imported.openingPosted], [5, 0, true], "four entries and the opening balances");
const chequingLedger = imported.accountIds["Chequing"];
assert.equal(await balanceOf(chequingLedger), 1_300_00, "opening 1,000 + 500 - 120 - 80");
assert.equal(await balanceOf(imported.accountIds["Donations"]), -500_00, "donations credited");
assert.equal(await balanceOf(imported.accountIds["Utilities"]), 80_00);
assert.equal(await balanceOf(imported.accountIds["Accounts Payable (A/P)"]), -80_00, "opening A/P 80 credit, bill 80 credit, payment 80 debit");
const created = (await rows("financialAccounts")).find((row) => row._id === imported.accountIds["Opening Balance Equity"]);
assert.deepEqual([created?.name, created?.accountType], ["Opening Balance Equity", "Equity"], "new chart accounts created from the mapping");
const mappingsSaved = (await rows("accountingAccountMappings")).filter((row) => row.provider === "quickbooks");
assert.equal(mappingsSaved.length, qboGl.accounts.length, "the mapping is remembered for the next import");
const importedEntries = (await rows("journalEntries")).filter((row) => row.source === "books_import");
assert.equal(importedEntries.length, 4);
assert.ok(importedEntries.every((entry) => String(entry.sourceExternalId).startsWith("quickbooks:")));

// Importing the same file again adds nothing; the next import uses the saved mapping.
const keys = await books.existingKeysPortable(owner, { societyId: S, system: "quickbooks", keys: qboGl.entries.map((entry) => entry.key) });
assert.equal(keys.length, 4);
const again = await prepare(qboGl, "quickbooks");
assert.ok(again.rows.every((row) => row.choice.kind === "existing" && row.choice.reason === "saved"));
imported = await runImport(qboGl, "quickbooks", "qbo-general-ledger.csv", { opening: true });
assert.deepEqual([imported.posted, imported.skipped, imported.openingSkipped], [0, 5, true], "idempotent: entries and opening balances skipped");
assert.equal((await rows("journalEntries")).filter((row) => row.source === "books_import").length, 4);

// Closed periods and closed books refuse the import.
const periodRow = await db.insert("accountingFiscalPeriods", { societyId: S, fiscalYear: "FY2025-26 test", periodLabel: "January 2026", startDate: "2026-01-01", endDate: "2026-01-31", status: "closed", createdAtISO: "2026-02-01T00:00:00Z", updatedAtISO: "2026-02-01T00:00:00Z" });
const waveParse = parseLedgerRows(parseCsv(fixture("wave-account-transactions.csv")));
await assert.rejects(runImport(waveParse, "wave", "wave.csv"), /January 2026.*closed/);
await db.patch(periodRow, { status: "open" });
await db.patch(settings._id, { closeDate: "2026-01-10" });
await assert.rejects(runImport(waveParse, "wave", "wave.csv"), /books are closed through 2026-01-10/);
await db.patch(settings._id, { closeDate: undefined });

// Wave: transaction ids are the keys.
const waveImport = await runImport(waveParse, "wave", "wave.csv");
assert.deepEqual([waveImport.posted, waveImport.skipped], [3, 0]);
assert.ok((await rows("journalEntries")).some((row) => row.sourceExternalId === "wave:tx:W-1003"));

// Undo voids what the import posted.
const undone = await books.undoPortable(owner, { societyId: S, importId: waveImport.importId });
assert.deepEqual(undone, { voided: 3, remaining: 0 });
assert.ok((await rows("journalEntries")).filter((row) => String(row.sourceExternalId).startsWith("wave:")).every((row) => row.status === "void"));
assert.equal((await rows("booksImports")).find((row) => row._id === waveImport.importId)?.status, "undone");
// After Undo the same file can be imported again.
assert.equal((await runImport(waveParse, "wave", "wave.csv")).posted, 3);

/* ================================================ Bank of Canada rates */

const usdParse = parseLedgerRows(parseCsv(fixture("xero-journal-usd.csv")));
await assert.rejects(runImport(usdParse, "xero", "usd.csv"), /No Bank of Canada rate for USD/);
const valet = parseValetRates(JSON.parse(fixture("boc-valet-sample.json")));
await assert.rejects(fx.saveBankOfCanadaRatesPortable(director, { societyId: S, rates: valet }), /financials:write/);
let stored = await fx.saveBankOfCanadaRatesPortable(owner, { societyId: S, rates: valet });
assert.deepEqual(stored, { inserted: 9, updated: 0, received: 9 });
stored = await fx.saveBankOfCanadaRatesPortable(owner, { societyId: S, rates: valet });
assert.deepEqual([stored.inserted, stored.updated], [0, 0], "saving the same rates again changes nothing");
const summary = await fx.ratesPortable(owner, { societyId: S });
assert.equal(summary.currencies[0].currency, "USD");
assert.deepEqual([summary.currencies[0].rate, summary.currencies[0].previousRate, summary.lastDate], ["1.4000", "1.3950", "2026-01-13"]);
assert.equal((await fx.quotePortable(director, { societyId: S, from: "usd", to: "cad", date: "2026-01-11" }))?.rate, "1.3950", "read access can look up a rate; weekends use Friday's");
assert.equal(await fx.quotePortable(owner, { societyId: S, from: "USD", to: "CAD", date: "2026-03-01" }), null);

const usdImport = await runImport(usdParse, "xero", "usd.csv");
assert.deepEqual([usdImport.posted, usdImport.converted], [2, 2]);
const usdEntry = (await rows("journalEntries")).find((row) => row.sourceExternalId === `xero:${usdParse.entries[0].key}`)!;
const usdLines = (await rows("journalLines")).filter((line) => line.journalEntryId === usdEntry._id);
assert.deepEqual(usdLines.map((line) => line.amountCents), [350_00, 350_00], "USD 250.00 at 1.4000 on 2026-01-12");
assert.match(String(usdEntry.rawJson), /"rate":"1.4000"/, "the rate used is kept with the entry");

console.log("finance imports: statements (OFX, QBO, CSV) with dedup, rules, merge routing, reconciliation flags and closed books; saved CSV layouts; QuickBooks/Wave/Xero books with mapping, opening balances, idempotent re-import, closed-period refusal, Undo and Bank of Canada conversion OK");
