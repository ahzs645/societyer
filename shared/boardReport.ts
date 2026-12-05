/**
 * The board report's own figures: the parts of a treasurer's report that the
 * financial statements do not already give. Everything else on the report
 * (statement of operations, balance sheet, budget against actual, fund
 * movement, aging) comes from the shared report builders the Reports page
 * uses (shared/booksReports.ts, shared/budgetVsActual.ts,
 * shared/fundStatements.ts, shared/agingReport.ts).
 *
 * - Cash position by account: each cash account's balance at the start of
 *   the period, money in, money out and the balance at the end, from posted
 *   journal lines (the same lines and basis as the balance sheet, so the
 *   closing total equals the balance sheet's cash).
 * - Notable entries: the largest posted entries of the period, when they
 *   stand out from the period's usual entry.
 * - Claims by person: what each person has waiting for approval, approved
 *   and not yet paid, and paid in the period.
 *
 * Pure TypeScript; scripts/check-board-report.ts covers it.
 */
import { isCashAccount, ledgerSet, type LedgerSetInput } from "./booksReports";
import { accountSection } from "./accountHierarchy";
import type { BudgetReport, BudgetReportRow } from "./budgetVsActual";
import { isClosingEntry, netAssetsByFund, UNRESTRICTED_FUND, type FundInfo } from "./fundStatements";

/* ------------------------------------------------ the overview's year figures */

export type LedgerYearTotals = {
  revenueCents: number;
  expenseCents: number;
  netCents: number;
  /** Posted lines counted in the window (none: the ledger has nothing for that year). */
  lineCount: number;
  currency: string;
};

/**
 * Revenue, expenses and their net from posted journal lines dated inside the
 * window, on the books' basis (an invoice counts once) and in one currency;
 * the year-end closing entry is left out as the statements do. A stand-in
 * line of the stored totals counts as the journal lines it stands for.
 */
export function ledgerTotalsForWindow(input: Omit<LedgerSetInput, "filter">, window: { start: string; end: string }): LedgerYearTotals {
  const set = ledgerSet(input);
  let revenueCents = 0;
  let expenseCents = 0;
  let lineCount = 0;
  for (const row of set.all) {
    const date = String(row.entry.date);
    if (date < window.start || date > window.end) continue;
    const section = accountSection(row.account.accountType);
    if (section === "income") revenueCents -= row.signed;
    else if (section === "expenses") expenseCents += row.signed;
    else continue;
    lineCount += row.line.standsFor ?? 1;
  }
  return { revenueCents, expenseCents, netCents: revenueCents - expenseCents, lineCount, currency: set.currency };
}

/** Asset, bank and credit balances from every posted line to date (a balance has no period). */
export function ledgerAssetsToDate(input: Omit<LedgerSetInput, "filter">, today: string): number {
  const set = ledgerSet(input);
  let cents = 0;
  for (const row of set.all) {
    if (String(row.entry.date) > today) continue;
    if (["Asset", "Bank", "Credit"].includes(String(row.account.accountType))) cents += row.signed;
  }
  return cents;
}

/* ------------------------------------------------- budget: largest differences */

export type BudgetDifference = {
  id: string;
  label: string;
  section: "revenue" | "expense";
  actualCents: number;
  budgetCents: number;
  /** Positive is favourable (revenue above budget, spending under it). */
  differenceCents: number;
};

/**
 * The budget lines furthest from their budget in one range of a budget
 * report (shared/budgetVsActual.ts), largest first by size of the
 * difference. Only lines with a budget count: a line with nothing budgeted
 * has no variance to speak of.
 */
export function largestBudgetDifferences(report: Pick<BudgetReport, "rows">, rangeId: string, limit = 4): BudgetDifference[] {
  const out: BudgetDifference[] = [];
  const walk = (rows: readonly BudgetReportRow[] | undefined, section: "revenue" | "expense") => {
    for (const row of rows ?? []) {
      if (row.children?.length) {
        walk(row.children, section);
        continue;
      }
      if (row.kind !== "row" || !row.values) continue;
      const budgetCents = row.values[`${rangeId}:budget`] ?? 0;
      if (!budgetCents) continue;
      out.push({
        id: row.id,
        label: String(row.title ?? row.label ?? ""),
        section,
        actualCents: row.values[`${rangeId}:actual`] ?? 0,
        budgetCents,
        differenceCents: row.values[`${rangeId}:diff`] ?? 0,
      });
    }
  };
  for (const row of report.rows) {
    if (row.id === "section:revenue") walk(row.children, "revenue");
    if (row.id === "section:expense") walk(row.children, "expense");
  }
  return out
    .sort((a, b) => Math.abs(b.differenceCents) - Math.abs(a.differenceCents) || a.label.localeCompare(b.label))
    .slice(0, limit);
}

/* ------------------------------------------------ restricted fund net assets */

export type RestrictedFundBalance = { fundId: string; name: string; netAssetsCents: number };

/**
 * Net assets held in restricted funds as at `asOf`, from posted journal lines
 * tagged to each fund (equity balances plus revenue less expenses not yet
 * closed: shared/fundStatements.ts netAssetsByFund, the figure the statements
 * by fund show). Every fund record is restricted (fundClassOf); lines with no
 * fund are the unrestricted fund and are left out.
 */
export function restrictedFundNetAssets(input: LedgerSetInput & { asOf: string; funds: readonly FundInfo[] }): { totalCents: number; rows: RestrictedFundBalance[] } {
  const byFund = netAssetsByFund(input);
  const names = new Map(input.funds.map((fund) => [String(fund._id), fund.name]));
  const rows: RestrictedFundBalance[] = [];
  for (const [key, value] of byFund) {
    if (key === UNRESTRICTED_FUND || value.netAssetsCents === 0) continue;
    rows.push({ fundId: key, name: names.get(key) ?? "Removed fund", netAssetsCents: value.netAssetsCents });
  }
  rows.sort((a, b) => Math.abs(b.netAssetsCents) - Math.abs(a.netAssetsCents) || a.name.localeCompare(b.name));
  return { totalCents: rows.reduce((sum, row) => sum + row.netAssetsCents, 0), rows };
}

/* ------------------------------------------------------------ cash position */

export type CashPositionRow = {
  accountId: string;
  code?: string | null;
  name: string;
  openingCents: number;
  inCents: number;
  outCents: number;
  closingCents: number;
};

export type CashPosition = {
  currency: string;
  rows: CashPositionRow[];
  totals: Omit<CashPositionRow, "accountId" | "code" | "name">;
  warnings: string[];
};

/**
 * Each cash account's opening balance (everything posted before `from`),
 * money in (debits) and out (credits) from `from` to `to`, and its closing
 * balance. Accounts with no balance and no movement are left out. Transfers
 * between two cash accounts count as money out of one and into the other.
 */
export function cashPositionByAccount(input: LedgerSetInput, from: string, to: string): CashPosition {
  const set = ledgerSet({ ...input, filter: null });
  const byAccount = new Map<string, CashPositionRow>();
  for (const row of set.all) {
    if (!isCashAccount(row.account) || row.entry.date > to) continue;
    const id = String(row.account._id);
    const current = byAccount.get(id) ?? { accountId: id, code: row.account.code ?? null, name: row.account.name, openingCents: 0, inCents: 0, outCents: 0, closingCents: 0 };
    if (row.entry.date < from) current.openingCents += row.signed;
    else if (row.signed >= 0) current.inCents += row.signed;
    else current.outCents += -row.signed;
    current.closingCents = current.openingCents + current.inCents - current.outCents;
    byAccount.set(id, current);
  }
  const rows = [...byAccount.values()]
    .filter((row) => row.openingCents !== 0 || row.inCents !== 0 || row.outCents !== 0)
    .sort((a, b) => String(a.code ?? "").localeCompare(String(b.code ?? "")) || a.name.localeCompare(b.name));
  const totals = rows.reduce(
    (sum, row) => ({
      openingCents: sum.openingCents + row.openingCents,
      inCents: sum.inCents + row.inCents,
      outCents: sum.outCents + row.outCents,
      closingCents: sum.closingCents + row.closingCents,
    }),
    { openingCents: 0, inCents: 0, outCents: 0, closingCents: 0 },
  );
  return { currency: set.currency, rows, totals, warnings: [...set.warnings] };
}

/* ------------------------------------------------------------ fund movement */

export type FundMovementRow = { key: string; name: string; restricted: boolean; openingCents: number; changeCents: number; closingCents: number };

/**
 * Net assets of each fund at the start of the period, the change over it and
 * at the end, from the same net-asset figures the statements by fund use
 * (shared/fundStatements.ts netAssetsByFund): restricted funds first, then the
 * unrestricted fund, with totals. Funds with nothing at either end and no
 * change are left out.
 */
export function fundMovement(input: LedgerSetInput & { funds: readonly FundInfo[]; from: string; to: string }): { rows: FundMovementRow[]; totals: { openingCents: number; changeCents: number; closingCents: number } } {
  const dayBefore = new Date(Date.parse(`${input.from}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const opening = netAssetsByFund({ ...input, asOf: dayBefore });
  const closing = netAssetsByFund({ ...input, asOf: input.to });
  const names = new Map(input.funds.map((fund) => [String(fund._id), fund.name]));
  const keys = new Set([...opening.keys(), ...closing.keys()]);
  const rows: FundMovementRow[] = [];
  for (const key of keys) {
    const openingCents = opening.get(key)?.netAssetsCents ?? 0;
    const closingCents = closing.get(key)?.netAssetsCents ?? 0;
    if (!openingCents && !closingCents) continue;
    const restricted = key !== UNRESTRICTED_FUND;
    rows.push({ key, name: restricted ? names.get(key) ?? "Removed fund" : "Unrestricted", restricted, openingCents, changeCents: closingCents - openingCents, closingCents });
  }
  rows.sort((a, b) => Number(b.restricted) - Number(a.restricted) || a.name.localeCompare(b.name));
  const totals = rows.reduce((sum, row) => ({ openingCents: sum.openingCents + row.openingCents, changeCents: sum.changeCents + row.changeCents, closingCents: sum.closingCents + row.closingCents }), { openingCents: 0, changeCents: 0, closingCents: 0 });
  return { rows, totals };
}

/* --------------------------------------------------------- notable entries */

export type NotableEntry = {
  entryId: string;
  date: string;
  memo: string;
  entryNumber?: string | null;
  source?: string | null;
  amountCents: number;
  /** How many times the period's median entry it is (rounded to one decimal). */
  timesMedian: number;
};

/** An entry is notable when it is at least this many times the period's median entry. */
export const NOTABLE_MULTIPLE = 3;
/** At most this many entries are listed. */
export const NOTABLE_LIMIT = 5;
/** Below this many entries in a period there is no "usual" size to stand out from. */
export const NOTABLE_MIN_ENTRIES = 4;

/** Sources whose size says nothing unusual: opening balances and year-end closing entries. */
const ROUTINE_SOURCES = new Set(["opening_balance"]);

/**
 * The largest posted entries dated in the period that are at least
 * NOTABLE_MULTIPLE times the period's median entry (an entry's size is the
 * sum of its debit lines in the report currency). Opening balances and
 * closing entries are left out; with fewer than NOTABLE_MIN_ENTRIES entries
 * nothing is flagged.
 */
export function notableEntries(input: LedgerSetInput, from: string, to: string, options: { multiple?: number; limit?: number } = {}): NotableEntry[] {
  const multiple = options.multiple ?? NOTABLE_MULTIPLE;
  const limit = options.limit ?? NOTABLE_LIMIT;
  const set = ledgerSet({ ...input, filter: null });
  const sizes = new Map<string, { entry: (typeof set.all)[number]["entry"]; cents: number }>();
  for (const row of set.all) {
    const { entry } = row;
    if (entry.date < from || entry.date > to || isClosingEntry(entry) || ROUTINE_SOURCES.has(String(entry.source ?? ""))) continue;
    const id = String(entry._id);
    const current = sizes.get(id) ?? { entry, cents: 0 };
    if (row.signed > 0) current.cents += row.signed;
    sizes.set(id, current);
  }
  const all = [...sizes.values()].filter((item) => item.cents > 0);
  if (all.length < NOTABLE_MIN_ENTRIES) return [];
  const sorted = all.map((item) => item.cents).sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
  if (median <= 0) return [];
  return all
    .filter((item) => item.cents >= median * multiple)
    .sort((a, b) => b.cents - a.cents || a.entry.date.localeCompare(b.entry.date))
    .slice(0, limit)
    .map(({ entry, cents }) => ({
      entryId: String(entry._id),
      date: entry.date,
      memo: String(entry.memo ?? "").trim(),
      entryNumber: entry.entryNumber ?? null,
      source: entry.source ?? null,
      amountCents: cents,
      timesMedian: Math.round((cents / median) * 10) / 10,
    }));
}

/* ----------------------------------------------------------- claims by person */

export type ClaimForReport = {
  claimantName: string;
  claimantUserId?: string | null;
  currency?: string | null;
  amountCents?: number | null;
  status: string;
  paidAtISO?: string | null;
};

export type ClaimsByPersonRow = {
  key: string;
  name: string;
  currency: string;
  /** Submitted, waiting for approval. */
  awaitingCents: number;
  awaitingCount: number;
  /** Approved, not yet paid back. */
  toPayCents: number;
  toPayCount: number;
  /** Paid back with a payment date in the period. */
  paidInPeriodCents: number;
};

/**
 * Expense claims outstanding by person and currency: waiting for approval,
 * approved and not yet paid, and paid in the period. Drafts, declined and
 * recalled claims are not owed to anyone and are left out. People with
 * nothing in any column are left out.
 */
export function claimsByPerson(claims: readonly ClaimForReport[], from: string, to: string): { rows: ClaimsByPersonRow[]; currencies: string[] } {
  const byKey = new Map<string, ClaimsByPersonRow>();
  for (const claim of claims) {
    const cents = Number(claim.amountCents ?? 0);
    if (!Number.isFinite(cents) || cents <= 0) continue;
    const paidDate = claim.paidAtISO ? String(claim.paidAtISO).slice(0, 10) : "";
    const inPeriodPayment = claim.status === "Paid" && paidDate >= from && paidDate <= to;
    if (claim.status !== "Submitted" && claim.status !== "Approved" && !inPeriodPayment) continue;
    const currency = claim.currency || "CAD";
    const name = claim.claimantName?.trim() || "Unnamed";
    const person = claim.claimantUserId ? `user:${claim.claimantUserId}` : `name:${name.toLowerCase()}`;
    const key = `${person}:${currency}`;
    const row = byKey.get(key) ?? { key, name, currency, awaitingCents: 0, awaitingCount: 0, toPayCents: 0, toPayCount: 0, paidInPeriodCents: 0 };
    if (claim.status === "Submitted") {
      row.awaitingCents += cents;
      row.awaitingCount += 1;
    } else if (claim.status === "Approved") {
      row.toPayCents += cents;
      row.toPayCount += 1;
    } else {
      row.paidInPeriodCents += cents;
    }
    byKey.set(key, row);
  }
  const rows = [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name) || a.currency.localeCompare(b.currency));
  return { rows, currencies: [...new Set(rows.map((row) => row.currency))].sort() };
}
