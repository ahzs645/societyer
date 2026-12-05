/**
 * Stored totals around a domain check's postings: build them before the
 * check posts, then confirm afterwards that the ledger writer kept them equal
 * to the journal (the built-in check finds no difference), that the general
 * ledger served from them equals the one built from every line on both
 * bases, and that every entry posted carries a journal number.
 *
 * Used by the checks of posting paths added after the stored totals
 * (customer credit, cheques, statement PDFs, recurring payroll items), so a
 * new way of posting is proven against check-ledger-rollup.ts's identity.
 */
import assert from "node:assert/strict";
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../shared/portable/ctx";
import { buildGroupedGeneralLedger, type AccountingBasis, type BooksAccount, type BooksEntry, type BooksLine } from "../shared/booksReports";
import { projectCommerceSourceRow } from "../shared/functions/commerceReports";
import { startBuildPortable, startVerifyPortable } from "../shared/functions/ledgerRollup";
import { generalLedgerPortable } from "../shared/functions/storedReports";
import { ledgerAwareDb } from "../shared/functions/ledgerWriter";

/** A check's hand-built context with the ledger writer around its store, as both runtimes put it. */
export function withLedgerWriter<C extends PortableMutationCtx>(ctx: C): C {
  return { ...ctx, db: ledgerAwareDb(ctx.db) };
}

/** Build the stored totals now, so every later posting is kept in them by the writer. Returns the entries already there. */
export async function buildStoredTotals(ctx: PortableMutationCtx, societyId: string): Promise<Set<string>> {
  const step = await startBuildPortable(ctx, { societyId });
  assert.equal(step.state.phase, "ready", `the stored totals build: ${JSON.stringify(step.state)}`);
  const entries = (await ctx.db.query("journalEntries").collect()) as PortableDoc[];
  return new Set(entries.filter((row) => String(row.societyId) === societyId).map((row) => String(row._id)));
}

/**
 * After the postings: the stored totals check out, the general ledger served
 * from them is the one built from every line, and every entry is numbered.
 * Returns how many entries were compared.
 */
export async function assertStoredTotalsIntact(ctx: PortableMutationCtx, societyId: string, label: string, before: ReadonlySet<string>): Promise<number> {
  const verify = await startVerifyPortable(ctx, { societyId });
  assert.equal(verify.state.phase, "ready", `${label}: the stored balances equal the journal after these postings`);
  assert.equal(verify.state.cashFlow, "ready", `${label}: so do the stored cash movements`);
  const read = ctx as PortableQueryCtx;
  const own = async (table: "financialAccounts" | "journalEntries" | "journalLines" | "accountingCounterparties") =>
    ((await read.db.query(table).collect()) as PortableDoc[]).filter((row) => String(row.societyId) === societyId);
  const [accountRows, entryRows, lineRows, counterparties] = await Promise.all([own("financialAccounts"), own("journalEntries"), own("journalLines"), own("accountingCounterparties")]);
  const posted = entryRows.filter((entry) => !before.has(String(entry._id)));
  assert.ok(posted.length > 0, `${label}: the check posted entries`);
  for (const entry of posted) assert.match(String(entry.entryNumber ?? ""), /^JE-\d{6,}$/, `${label}: ${String(entry.memo ?? entry.source)} has a journal number`);
  const accounts = accountRows.map((row) => projectCommerceSourceRow("financialAccounts", row) as unknown as BooksAccount);
  const entries = entryRows.map((row) => projectCommerceSourceRow("journalEntries", row) as unknown as BooksEntry);
  const lines = lineRows.map((row) => projectCommerceSourceRow("journalLines", row) as unknown as BooksLine);
  const dates = entries.map((entry) => String(entry.date)).filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)).sort();
  if (!dates.length) return 0;
  const from = `${dates[0].slice(0, 7)}-01`;
  const to = dates[dates.length - 1];
  const counterpartyNames = new Map(counterparties.map((row) => [String(row._id), String(row.name)]));
  const archivedAccountIds = new Set(accounts.filter((account) => account.archivedAtISO).map((account) => String(account._id)));
  for (const basis of ["accrual", "cash"] as AccountingBasis[]) {
    const served = await generalLedgerPortable(read, { societyId, from, to, basis });
    assert.ok(served.available, `${label}: the general ledger is served from the stored totals`);
    const expected = buildGroupedGeneralLedger({ accounts, entries, lines, basis, filter: null, from, to, counterpartyNames, archivedAccountIds });
    assert.deepEqual(served.report, expected, `${label}: the general ledger from the stored totals is the one from every line (${basis} basis)`);
  }
  return posted.length;
}
