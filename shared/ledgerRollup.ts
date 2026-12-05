/**
 * Stored monthly balances (the ledger roll-up): the pure part.
 *
 * Every journal line carries a copy of its entry's date, status and basis
 * (`entryDate`, `entryStatus`, `entryBasis`), kept in step by the one ledger
 * writer (shared/functions/ledgerWriter.ts), so a report can read a period's
 * lines by date without reading every entry. Each line also adds its amount
 * to one `ledgerBalances` row: the workspace, account, month ("YYYY-MM"),
 * basis, posted or not, fund and program. A report that covers whole months
 * reads those rows instead of every line; months a report's dates cut
 * through come from the dated lines.
 *
 * The roll-up repeats exactly what the line-by-line reports count:
 *
 * - amounts of valid lines (a whole, non-negative number of cents, debit or
 *   credit) go to `debitCents` / `creditCents`, as shared/booksReports.ts
 *   ledgerSet counts them; `invalidLineCount` keeps the others, so the same
 *   warning shows, and `rawDebitCents` / `rawCreditCents` add every finite
 *   amount by side, as the trial balance in shared/functions/accounting.ts
 *   adds them;
 * - `lineCount` counts every line, posted or not, because the report
 *   currency defaults to the one most lines use;
 * - the basis is the entry's (shared/booksReports.ts journalBasisOf), or
 *   "closing" for the year-end closing entry, which statements leave out.
 *
 * Statements built from the roll-up go through the same pure report functions
 * (`buildBalanceSheet`, `buildStatementOfOperations`,
 * `buildTrialBalanceReport`) with each balance row turned into one debit and
 * one credit line dated the first of its month (`rollupLedgerInput`). The
 * cash flow statement depends on which entries touch a cash account, which a
 * balance row does not record: it reads the stored cash movements kept beside
 * the balances (shared/cashFlowRollup.ts).
 */
import {
  OPENING_SOURCES,
  YEAR_END_CLOSE_SOURCE,
  buildBooksReport,
  buildTrialBalanceReport,
  chartTotals,
  type ChartTotals,
  entryCountsForBasis,
  isIsoDate,
  journalBasisOf,
  ledgerSet,
  lineCountOf,
  type AccountingBasis,
  type BooksAccount,
  type BooksEntry,
  type BooksLine,
  type BooksReport,
  type BooksReportKind,
  type LedgerSetInput,
  type ReportLineFilter,
  type ReportPeriod,
  type TrialBalanceReport,
} from "./booksReports";

export const ROLLUP_BASES = ["both", "accrual-only", "cash-only", "closing"] as const;
export type RollupBasis = (typeof ROLLUP_BASES)[number];

/** What a line copies from its entry. An orphan line (entry deleted) reads as not posted. */
export type LineStamp = { entryDate?: string; entryStatus: string; entryBasis: RollupBasis };

export const ORPHAN_STATUS = "orphan";
export const INVALID_MONTH = "invalid";

export function stampOf(entry: Readonly<Record<string, unknown>> | null | undefined): LineStamp {
  if (!entry) return { entryStatus: ORPHAN_STATUS, entryBasis: "both" };
  const basis: RollupBasis = entry.source === YEAR_END_CLOSE_SOURCE ? "closing" : journalBasisOf({ basis: entry.basis as string | undefined, source: entry.source as string | undefined });
  return { entryDate: typeof entry.date === "string" ? entry.date : undefined, entryStatus: String(entry.status ?? ""), entryBasis: basis };
}

/** The stamp a line carries now, or null when it has none yet (written before the roll-up existed). */
export function storedStampOf(line: Readonly<Record<string, unknown>>): LineStamp | null {
  if (typeof line.entryStatus !== "string" || typeof line.entryBasis !== "string") return null;
  return { entryDate: typeof line.entryDate === "string" ? line.entryDate : undefined, entryStatus: line.entryStatus, entryBasis: line.entryBasis as RollupBasis };
}

export function sameStamp(a: LineStamp | null, b: LineStamp | null) {
  return Boolean(a && b && a.entryDate === b.entryDate && a.entryStatus === b.entryStatus && a.entryBasis === b.entryBasis);
}

/** The fields a stamp writes onto a line (unset fields cleared). */
export function stampFields(stamp: LineStamp) {
  return { entryDate: stamp.entryDate, entryStatus: stamp.entryStatus, entryBasis: stamp.entryBasis };
}

export type BalanceKey = {
  accountId: string;
  month: string;
  basis: RollupBasis;
  status: "posted" | "other";
  /** Fund restriction id, or "" for none. */
  fundKey: string;
  /** Program code as stored, or "" for none. */
  programKey: string;
};

export type BalanceAmounts = {
  debitCents: number;
  creditCents: number;
  rawDebitCents: number;
  rawCreditCents: number;
  lineCount: number;
  invalidLineCount: number;
};

export const ZERO_AMOUNTS: BalanceAmounts = { debitCents: 0, creditCents: 0, rawDebitCents: 0, rawCreditCents: 0, lineCount: 0, invalidLineCount: 0 };

export function monthOf(date: string | undefined) {
  return isIsoDate(date) ? date.slice(0, 7) : INVALID_MONTH;
}

type LineLike = Readonly<Record<string, unknown>>;

/** The balance row a line adds to under a stamp, and what it adds. */
export function contributionOf(line: LineLike, stamp: LineStamp): { key: BalanceKey; amounts: BalanceAmounts } {
  const amount = line.amountCents;
  const side = line.side;
  const valid = typeof amount === "number" && Number.isSafeInteger(amount) && amount >= 0 && (side === "debit" || side === "credit");
  const finite = typeof amount === "number" && Number.isFinite(amount);
  return {
    key: {
      accountId: String(line.accountId ?? ""),
      month: monthOf(stamp.entryDate),
      basis: stamp.entryBasis,
      status: stamp.entryStatus === "posted" ? "posted" : "other",
      fundKey: line.fundRestrictionId ? String(line.fundRestrictionId) : "",
      programKey: typeof line.programCode === "string" ? line.programCode : "",
    },
    amounts: {
      debitCents: valid && side === "debit" ? (amount as number) : 0,
      creditCents: valid && side === "credit" ? (amount as number) : 0,
      rawDebitCents: finite && side === "debit" ? (amount as number) : 0,
      rawCreditCents: finite && side === "credit" ? (amount as number) : 0,
      lineCount: 1,
      invalidLineCount: valid ? 0 : 1,
    },
  };
}

export function keyString(key: BalanceKey) {
  return [key.accountId, key.month, key.basis, key.status, key.fundKey, key.programKey].join("\u0001");
}

export function scaledAmounts(amounts: BalanceAmounts, factor: 1 | -1): BalanceAmounts {
  return {
    debitCents: amounts.debitCents * factor,
    creditCents: amounts.creditCents * factor,
    rawDebitCents: amounts.rawDebitCents * factor,
    rawCreditCents: amounts.rawCreditCents * factor,
    lineCount: amounts.lineCount * factor,
    invalidLineCount: amounts.invalidLineCount * factor,
  };
}

export function addAmounts(a: BalanceAmounts, b: BalanceAmounts): BalanceAmounts {
  return {
    debitCents: a.debitCents + b.debitCents,
    creditCents: a.creditCents + b.creditCents,
    rawDebitCents: a.rawDebitCents + b.rawDebitCents,
    rawCreditCents: a.rawCreditCents + b.rawCreditCents,
    lineCount: a.lineCount + b.lineCount,
    invalidLineCount: a.invalidLineCount + b.invalidLineCount,
  };
}

export function amountsOf(row: Partial<BalanceAmounts>): BalanceAmounts {
  return {
    debitCents: Number(row.debitCents ?? 0),
    creditCents: Number(row.creditCents ?? 0),
    rawDebitCents: Number(row.rawDebitCents ?? 0),
    rawCreditCents: Number(row.rawCreditCents ?? 0),
    lineCount: Number(row.lineCount ?? 0),
    invalidLineCount: Number(row.invalidLineCount ?? 0),
  };
}

export function sameAmounts(a: BalanceAmounts, b: BalanceAmounts) {
  return a.debitCents === b.debitCents && a.creditCents === b.creditCents && a.rawDebitCents === b.rawDebitCents && a.rawCreditCents === b.rawCreditCents && a.lineCount === b.lineCount && a.invalidLineCount === b.invalidLineCount;
}

export function isZeroAmounts(a: BalanceAmounts) {
  return sameAmounts(a, ZERO_AMOUNTS);
}

/** Sum contributions into balance rows by key. */
export function accumulate(target: Map<string, { key: BalanceKey; amounts: BalanceAmounts }>, key: BalanceKey, amounts: BalanceAmounts) {
  const id = keyString(key);
  const current = target.get(id);
  target.set(id, { key, amounts: current ? addAmounts(current.amounts, amounts) : amounts });
}

/** A stored balance row, as reports read it. */
export type BalanceRow = BalanceKey & BalanceAmounts;

/* -------------------------------------------------- reports from the roll-up */

/** Year-month of an ISO date, and its first and last day. */
function monthBounds(month: string) {
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7));
  const last = new Date(Date.UTC(year, index, 0)).getUTCDate();
  return { start: `${month}-01`, end: `${month}-${String(last).padStart(2, "0")}` };
}

/**
 * Whether a month lies wholly inside one report column, or wholly before or
 * after all of them, so its balance rows can stand in for its lines.
 * `boundaries` are the columns' first days and the day after the last one.
 */
export function monthIsWhole(month: string, boundaries: readonly string[]) {
  if (month === INVALID_MONTH) return true;
  const { start, end } = monthBounds(month);
  return !boundaries.some((day) => day > start && day <= end);
}

/** Column edges of a report: each column's first day and the day after the last column. */
export function reportBoundaries(periods: ReadonlyArray<{ start: string; end: string }>) {
  const out = new Set<string>();
  for (const period of periods) out.add(period.start);
  const last = periods[periods.length - 1];
  if (last) {
    const next = new Date(`${last.end}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    out.add(next.toISOString().slice(0, 10));
  }
  return [...out];
}

/** Months some boundary falls inside (not on the first): their lines are read instead of their balances. */
export function partialMonths(boundaries: readonly string[]) {
  const out = new Set<string>();
  for (const day of boundaries) if (isIsoDate(day) && !day.endsWith("-01")) out.add(day.slice(0, 7));
  return [...out].sort();
}

/** A dated line (with its stamp) as reports read it. */
export type DatedLine = BooksLine & { entryDate?: string; entryStatus?: string; entryBasis?: string };

/**
 * Entries whose source a report reads (closing entries under their older
 * names, transfers between funds), with their lines: the stored balances do
 * not record an entry's source, so these are read from the journal (a handful
 * of entries) and put back under their own entry (`carved` below).
 */
export type CarvedEntries = { entries: ReadonlyMap<string, BooksEntry>; lines: readonly DatedLine[] };

/**
 * The ledger a report reads, made from balance rows for whole months and the
 * dated lines of the months in `partial`. Each balance row becomes one debit
 * line and one credit line on a stand-in entry dated the first of its month
 * (on the row's basis); each dated line keeps its own amounts on a stand-in
 * entry with its stamp. A stand-in line says how many journal lines it stands
 * for (`standsFor`), so the reports' line counts are those of the journal.
 *
 * The lines of `carved` entries are taken out of their balance rows and put
 * back under their real entry, so a report that reads the entry's source
 * sees it (and a row left with no lines stands for nothing at all).
 */
export function rollupLedgerInput(rows: readonly BalanceRow[], partialLines: readonly DatedLine[], partial: ReadonlySet<string>, carved?: CarvedEntries) {
  const entries = new Map<string, BooksEntry>();
  const lines: BooksLine[] = [];
  const standIn = (date: string, status: string, basis: RollupBasis) => {
    const id = `rollup:${date}:${status}:${basis}`;
    if (!entries.has(id)) entries.set(id, { _id: id, date, status, basis: basis === "closing" ? "both" : basis, source: basis === "closing" ? YEAR_END_CLOSE_SOURCE : "rollup" });
    return id;
  };
  // Carved lines of whole months, out of their rows; carved lines of the months cut through, by id.
  const carvedOut = new Map<string, BalanceAmounts>();
  const carvedEdge = new Map<string, string>();
  const carvedLines: BooksLine[] = [];
  for (const line of carved?.lines ?? []) {
    const entry = carved?.entries.get(String(line.journalEntryId));
    const stamp = storedStampOf(line);
    if (!entry || !stamp || stamp.entryStatus !== "posted") continue;
    if (!entries.has(String(entry._id))) entries.set(String(entry._id), entry);
    if (partial.has(monthOf(stamp.entryDate))) {
      carvedEdge.set(String(line._id), String(entry._id));
      continue;
    }
    const { key, amounts } = contributionOf(line, stamp);
    const id = keyString(key);
    carvedOut.set(id, addAmounts(carvedOut.get(id) ?? ZERO_AMOUNTS, amounts));
    carvedLines.push({ ...line, journalEntryId: String(entry._id) });
  }
  rows.forEach((stored, index) => {
    if (partial.has(stored.month)) return;
    const out = carvedOut.get(keyString(stored));
    const row = out ? { ...stored, ...addAmounts(amountsOf(stored), scaledAmounts(out, -1)) } : stored;
    if (row.lineCount <= 0) return;
    const date = row.month === INVALID_MONTH ? INVALID_MONTH : `${row.month}-01`;
    const entryId = standIn(date, row.status === "posted" ? "posted" : "draft", row.basis);
    const common = { journalEntryId: entryId, accountId: row.accountId, fundRestrictionId: row.fundKey || undefined, programCode: row.programKey || undefined };
    const valid = row.lineCount - row.invalidLineCount;
    if (valid > 0) {
      lines.push({ _id: `rollup:${index}:d`, ...common, side: "debit", amountCents: row.debitCents, standsFor: valid });
      lines.push({ _id: `rollup:${index}:c`, ...common, side: "credit", amountCents: row.creditCents, standsFor: 0 });
    }
    // Lines whose amount or side is not valid still show the report's warning.
    if (row.invalidLineCount > 0) lines.push({ _id: `rollup:${index}:x`, ...common, side: "invalid", amountCents: -1, standsFor: row.invalidLineCount });
  });
  partialLines.forEach((line) => {
    const own = carvedEdge.get(String(line._id));
    if (own) {
      lines.push({ ...line, journalEntryId: own });
      return;
    }
    const stamp = storedStampOf(line) ?? { entryStatus: ORPHAN_STATUS, entryBasis: "both" as RollupBasis };
    const entryId = standIn(stamp.entryDate ?? INVALID_MONTH, stamp.entryStatus === "posted" ? "posted" : "draft", stamp.entryBasis);
    lines.push({ ...line, journalEntryId: entryId });
  });
  lines.push(...carvedLines);
  return { entries: [...entries.values()], lines };
}

/** Lines per account (all lines, posted or not), as the report's default currency counts them. */
export function lineCountsByAccount(rows: readonly BalanceRow[]) {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.accountId, (counts.get(row.accountId) ?? 0) + row.lineCount);
  return counts;
}

/**
 * The currency a report defaults to, from balance rows: the one most lines
 * use (every line, posted or not, as shared/booksReports.ts
 * defaultReportCurrency counts them), else the first account's, else CAD.
 */
export function defaultCurrencyFromRows(accounts: readonly BooksAccount[], rows: readonly BalanceRow[]) {
  const byId = new Map(accounts.map((account) => [String(account._id), account]));
  const counts = new Map<string, number>();
  for (const [accountId, lines] of lineCountsByAccount(rows)) {
    const currency = byId.get(accountId)?.currency;
    if (currency) counts.set(currency, (counts.get(currency) ?? 0) + lines);
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return ranked[0]?.[0] ?? accounts.find((account) => account.currency)?.currency ?? "CAD";
}

/** A report's input made from balance rows (whole months) and dated lines (the months its dates cut through). */
export function rollupReportInput(
  base: { accounts: BooksAccount[]; basis: AccountingBasis; currency?: string | null; filter?: ReportLineFilter | null },
  rows: readonly BalanceRow[],
  partialLines: readonly DatedLine[],
  boundaries: readonly string[],
  carved?: CarvedEntries,
): { input: LedgerSetInput; postedLineCount: (input: LedgerSetInput) => number } {
  const partial = new Set(partialMonths(boundaries));
  const { entries, lines } = rollupLedgerInput(rows, partialLines.filter((line) => partial.has(monthOf(line.entryDate))), partial, carved);
  const input: LedgerSetInput = {
    accounts: base.accounts,
    entries,
    lines,
    basis: base.basis,
    currency: base.currency ?? defaultCurrencyFromRows(base.accounts, rows),
    filter: base.filter ?? null,
  };
  const postedLineCount = (report: LedgerSetInput) => lineCountOf(ledgerSet(report).filtered);
  return { input, postedLineCount };
}

/** Whether a report filter can be served from balance rows (fund and program only; tags, counterparties and grants need the lines). */
export function rollupServesFilter(filter: ReportLineFilter | null | undefined) {
  return !(filter?.dimensions ?? []).some((dimension) => dimension.values.length > 0 && dimension.kind !== "programCode");
}

/** Balance sheet or statement of operations from balance rows; identical to the line-by-line report (cash flow: shared/cashFlowRollup.ts). */
export function rollupBooksReport(
  kind: Exclude<BooksReportKind, "cash_flow">,
  base: { accounts: BooksAccount[]; basis: AccountingBasis; currency?: string | null; filter?: ReportLineFilter | null; periods: ReportPeriod[] },
  rows: readonly BalanceRow[],
  partialLines: readonly DatedLine[],
): BooksReport {
  const { input, postedLineCount } = rollupReportInput(base, rows, partialLines, reportBoundaries(base.periods));
  const report = buildBooksReport(kind, { ...input, periods: base.periods });
  return { ...report, postedLineCount: postedLineCount(input) };
}

/** The trial balance for [from, to] from balance rows; identical to the line-by-line one. */
export function rollupTrialBalanceReport(
  base: { accounts: BooksAccount[]; basis: AccountingBasis; currency?: string | null; filter?: ReportLineFilter | null; from: string; to: string },
  rows: readonly BalanceRow[],
  partialLines: readonly DatedLine[],
): TrialBalanceReport {
  const { input, postedLineCount } = rollupReportInput(base, rows, partialLines, reportBoundaries([{ start: base.from, end: base.to }]));
  const report = buildTrialBalanceReport({ ...input, from: base.from, to: base.to });
  return { ...report, postedLineCount: postedLineCount(input) };
}

/**
 * Totals of posted lines on the books' basis by account (or by fund),
 * optionally inside a fiscal-year window, with every amount by side, as the
 * legacy trial balance and fund balances in shared/functions/accounting.ts
 * add them. Whole months come from balance rows, the window's edge months
 * from dated lines.
 */
export function rollupAccountTotals(rows: readonly BalanceRow[], partialLines: readonly DatedLine[], basis: AccountingBasis, window: { startDate: string; endDate: string } | null, key: "account" | "fund" = "account") {
  const boundaries = window ? reportBoundaries([{ start: window.startDate, end: window.endDate }]) : [];
  const partial = new Set(partialMonths(boundaries));
  const totals = new Map<string, { debitCents: number; creditCents: number }>();
  const counts = (entryBasis: RollupBasis) => entryCountsForBasis({ basis: entryBasis === "closing" ? "both" : entryBasis, source: entryBasis === "closing" ? YEAR_END_CLOSE_SOURCE : undefined }, basis);
  const add = (id: string, debit: number, credit: number) => {
    const current = totals.get(id) ?? { debitCents: 0, creditCents: 0 };
    totals.set(id, { debitCents: current.debitCents + debit, creditCents: current.creditCents + credit });
  };
  for (const row of rows) {
    if (row.status !== "posted" || row.lineCount <= 0 || partial.has(row.month) || !counts(row.basis)) continue;
    if (window) {
      if (row.month === INVALID_MONTH) continue;
      const { start, end } = monthBounds(row.month);
      if (end < window.startDate || start > window.endDate) continue;
    }
    const id = key === "account" ? row.accountId : row.fundKey;
    if (!id) continue;
    add(id, row.rawDebitCents, row.rawCreditCents);
  }
  for (const line of partialLines) {
    const stamp = storedStampOf(line);
    if (!stamp || stamp.entryStatus !== "posted" || !partial.has(monthOf(stamp.entryDate)) || !counts(stamp.entryBasis)) continue;
    if (window && !(isIsoDate(stamp.entryDate) && stamp.entryDate >= window.startDate && stamp.entryDate <= window.endDate)) continue;
    const id = key === "account" ? String(line.accountId) : String(line.fundRestrictionId ?? "");
    if (!id) continue;
    const amount = typeof line.amountCents === "number" && Number.isFinite(line.amountCents) ? line.amountCents : 0;
    add(id, line.side === "debit" ? amount : 0, line.side === "credit" ? amount : 0);
  }
  return totals;
}

/**
 * The chart register's totals (shared/booksReports.ts chartTotals) from
 * balance rows: each account's posted balance and line count on the basis,
 * and the opening amounts from the opening-balance entries (read from the
 * journal: a workspace has one or a few). Null when a counted row holds a
 * line whose amount or side is not valid, which the register adds in its own
 * way: the caller then reads the lines.
 */
export function rollupChartTotals(rows: readonly BalanceRow[], basis: AccountingBasis, opening: { entries: BooksEntry[]; lines: BooksLine[] }): ChartTotals | null {
  const counts = (entryBasis: RollupBasis) => entryCountsForBasis({ basis: entryBasis === "closing" ? "both" : entryBasis, source: entryBasis === "closing" ? YEAR_END_CLOSE_SOURCE : undefined }, basis);
  const totals: ChartTotals = new Map();
  for (const row of rows) {
    if (row.status !== "posted" || row.lineCount <= 0 || !counts(row.basis)) continue;
    if (row.invalidLineCount > 0) return null;
    const current = totals.get(row.accountId) ?? { opening: 0, balance: 0, count: 0 };
    current.balance += row.debitCents - row.creditCents;
    current.count += row.lineCount;
    totals.set(row.accountId, current);
  }
  for (const [accountId, own] of chartTotals({ entries: opening.entries.filter((entry) => OPENING_SOURCES.has(String(entry.source ?? ""))), lines: opening.lines, basis })) {
    const current = totals.get(accountId);
    if (current) current.opening = own.opening;
  }
  return totals;
}
