/**
 * PORTABLE FUNCTIONS: small reads that keep the finance screens' shared
 * snapshot fresh, and the dashboard's finance card.
 *
 * - `revision`: the workspace's change counters (shared/functions/ledgerWriter.ts)
 *   with the entries and bank lines recently changed. One document; an open
 *   screen subscribes to it and re-reads only what changed.
 * - `ledgerEntries`: entries by id with their lines, projected as the report
 *   source pages project them, for that re-read.
 * - `dashboard`: the dashboard card's numbers from the stored balances and
 *   twelve months of bank lines, instead of the whole ledger and every line.
 *   Until a workspace's stored balances are built and checked it says
 *   `available: false` and the card reads the shared snapshot instead.
 */
import type { PortableDoc, PortableQueryCtx } from "../portable/ctx";
import { requireSocietyMembership } from "./access";
import { requirePermissionPortable } from "./permissions";
import { projectCommerceSourceRow } from "./commerceReports";
import { balanceRows, readyGeneration } from "./ledgerRollup";
import { takeInIndexOrder } from "./indexOrder";

/** Entries one `ledgerEntries` read returns (each with its lines). */
export const LEDGER_ENTRIES_LIMIT = 100;
/** Bank lines per account the dashboard card reads (twelve months). */
const DASHBOARD_LINE_LIMIT = 5000;
const BANK_TYPES = new Set(["Bank", "Credit"]);

export async function revisionPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const row = await ctx.db.query("financeRevisions").withIndex("by_society", (q) => q.eq("societyId", societyId)).first();
  return {
    ledgerRevision: Number(row?.ledgerRevision ?? 0),
    transactionRevision: Number(row?.transactionRevision ?? 0),
    structureRevision: Number(row?.structureRevision ?? 0),
    ledgerChanges: (row?.ledgerChanges ?? []) as Array<{ revision: number; ids: string[]; all?: boolean }>,
    transactionChanges: (row?.transactionChanges ?? []) as Array<{ revision: number; ids: string[]; all?: boolean }>,
  };
}
export type FinanceRevision = Awaited<ReturnType<typeof revisionPortable>>;

/**
 * Entries by id, with their lines, as the report source pages project them. An id that is not found, or
 * belongs to another workspace, is simply absent: the caller drops every id it asked for and keeps what
 * comes back. Nothing the caller sent is echoed, so an id from another workspace never appears in a result.
 */
export async function ledgerEntriesPortable(ctx: PortableQueryCtx, { societyId, ids }: { societyId: string; ids: string[] }) {
  await requireSocietyMembership(ctx, societyId);
  const unique = [...new Set(ids.map(String))].slice(0, LEDGER_ENTRIES_LIMIT);
  const entries = await Promise.all(unique.map((id) => ctx.db.get(id, "journalEntries", { omitFields: ["rawJson"] })));
  const found = entries.filter((row): row is PortableDoc => Boolean(row && String(row.societyId) === societyId));
  const lines = (await Promise.all(found.map((entry) => ctx.db.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", String(entry._id))).omitFields("rawJson").collect()))).flat();
  return {
    entries: found.map((row) => projectCommerceSourceRow("journalEntries", row)),
    lines: lines.filter((line) => String(line.societyId) === societyId).map((row) => projectCommerceSourceRow("journalLines", row)),
  };
}

function monthsBefore(monthStart: string, count: number) {
  const year = Number(monthStart.slice(0, 4));
  const month = Number(monthStart.slice(5, 7));
  const index = year * 12 + (month - 1) - count;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}-01`;
}

/**
 * The dashboard card's data: the report currency (CAD when an account uses
 * it, else the first in order, as the Financials page picks it), the bank and
 * card balance (each account's posted ledger balance, or its stored balance
 * when nothing is posted to it, as shared/financeSourceSummary.ts adds them),
 * and the bank lines of the last twelve months. A line dated on the earliest
 * bank line's date with no amount stands in for older history, so the card's
 * month-end balances start where they did.
 */
export async function dashboardPortable(ctx: PortableQueryCtx, { societyId, today }: { societyId: string; today: string }) {
  await requirePermissionPortable(ctx, societyId, "financials:read");
  const generation = await readyGeneration(ctx, societyId);
  if (generation === null) return { available: false as const };
  const accounts = await ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  const currencies = [...new Set(accounts.map((account) => account.currency).filter((code): code is string => Boolean(code)))].sort();
  const currency = currencies.includes("CAD") ? "CAD" : currencies[0] ?? "CAD";
  const inCurrency = accounts.filter((account) => account.currency === currency);
  const bank = inCurrency.filter((account) => BANK_TYPES.has(String(account.accountType)));
  const monthStart = `${today.slice(0, 7)}-01`;
  const windowStart = monthsBefore(monthStart, 11);
  const rows = await balanceRows(ctx, societyId, generation);
  const posted = new Map<string, { debit: number; credit: number; lines: number }>();
  for (const row of rows) {
    if (row.status !== "posted") continue;
    const current = posted.get(row.accountId) ?? { debit: 0, credit: 0, lines: 0 };
    posted.set(row.accountId, { debit: current.debit + row.rawDebitCents, credit: current.credit + row.rawCreditCents, lines: current.lines + row.lineCount });
  }
  let currentBalance = 0;
  for (const account of bank) {
    const totals = posted.get(String(account._id));
    if (!totals || totals.lines === 0) {
      currentBalance += Number(account.balanceCents ?? 0);
      continue;
    }
    const normal = account.normalBalance ?? (["Bank", "Asset", "Expense"].includes(String(account.accountType)) ? "debit" : "credit");
    currentBalance += normal === "debit" ? totals.debit - totals.credit : totals.credit - totals.debit;
  }
  const perAccount = await Promise.all(bank.map(async (account) => {
    const accountId = String(account._id);
    const [recent, earliest] = await Promise.all([
      ctx.db.query("financialTransactions").withIndex("by_account_date", (q) => q.eq("accountId", accountId).gte("date", windowStart)).take(DASHBOARD_LINE_LIMIT),
      takeInIndexOrder(ctx, () => ctx.db.query("financialTransactions").withIndex("by_account_date", (q) => q.eq("accountId", accountId)), ["date"], "asc", 1),
    ]);
    return { recent, earliest: earliest[0] ? String(earliest[0].date).slice(0, 10) : null };
  }));
  const txns = perAccount
    .flatMap((entry) => entry.recent)
    .filter((row) => typeof row.date === "string" && /^\d{4}-\d{2}-\d{2}/.test(row.date) && Number.isFinite(row.amountCents))
    .map((row) => ({ _id: String(row._id), date: String(row.date).slice(0, 10), amountCents: Number(row.amountCents), accountId: String(row.accountId) }));
  const earliest = perAccount.map((entry) => entry.earliest).filter((date): date is string => Boolean(date)).sort()[0] ?? null;
  if (earliest && earliest < windowStart) txns.push({ _id: "history", date: earliest, amountCents: 0, accountId: String(bank[0]?._id ?? "") });
  txns.sort((a, b) => a.date.localeCompare(b.date));
  return { available: true as const, currency, currentBalance, bankAccountCount: bank.length, txns };
}
export type DashboardSnapshot = Awaited<ReturnType<typeof dashboardPortable>>;
