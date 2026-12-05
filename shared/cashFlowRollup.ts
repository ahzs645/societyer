/**
 * Stored monthly cash movements (the cash-flow roll-up): the pure part.
 *
 * The cash flow statement (shared/booksReports.ts buildCashFlow) counts, for
 * every posted entry that has a line on a cash or bank account, the cash
 * lines (cash at the start, the change in cash) and the entry's other lines
 * (the operating, investing and financing activities, by account). Whether an
 * entry touches cash is a fact about the whole entry, which a per-account
 * monthly balance (shared/ledgerRollup.ts) does not record. So each line of
 * such an entry also adds to one `ledgerCashFlows` row keyed by:
 *
 * - the line's account (its activity and statement line are worked out when
 *   a report is read, so changing an account's cash-flow class, subtype or
 *   parent never makes a stored row wrong);
 * - the month, the entry's basis and whether it is an opening-balance entry;
 * - `cashKey`: the cash accounts the entry has lines on, sorted and joined.
 *   A report gives each stored row's stand-in entry a zero line on each of
 *   them, so the entry counts as cash in a report's currency exactly when the
 *   real entry does (the currency check reads the accounts as they are now);
 * - the line's fund and program, which the report filters by.
 *
 * Which accounts are cash accounts is fixed when the roll-up is built
 * (`cashAccountIds` on the build's state row) and every write is attributed
 * with that set. An account created later with no lines joins the set as it
 * is created; an account that has lines and becomes (or stops being) a cash
 * or bank account changes which past entries touch cash, so the cash
 * movements are marked stale and the statement reads the journal lines until
 * they are built again. A report also compares the set with the accounts it
 * reads and refuses the stored rows when they differ, so a change made some
 * other way cannot be served either.
 *
 * One pure function (`entryCashFlows`) attributes an entry: the ledger writer
 * calls it for an entry before and after each change and stores the
 * difference; the build and the check call it for every line.
 */
import {
  OPENING_SOURCES,
  YEAR_END_CLOSE_SOURCE,
  cashFlowReport,
  isCashAccount,
  isIsoDate,
  journalBasisOf,
  ledgerSet,
  type AccountingBasis,
  type BooksAccount,
  type BooksEntry,
  type BooksLine,
  type BooksReport,
  type JournalBasis,
  type ReportLineFilter,
  type ReportPeriod,
} from "./booksReports";
import { INVALID_MONTH, monthOf, partialMonths, reportBoundaries, rollupReportInput, type BalanceRow, type DatedLine } from "./ledgerRollup";

/** Bump when the attribution changes: a workspace built with another version reads the lines until it is built again. */
export const CASH_FLOW_VERSION = 1;

export type CashFlowKey = {
  accountId: string;
  month: string;
  basis: JournalBasis;
  /** "opening" for an opening-balance entry, else "". */
  opening: "opening" | "";
  /** The entry's cash accounts, sorted and joined with ",". */
  cashKey: string;
  fundKey: string;
  programKey: string;
};

export type CashFlowAmounts = { debitCents: number; creditCents: number; lineCount: number };

export type CashFlowRow = CashFlowKey & CashFlowAmounts;

export const ZERO_CASH_AMOUNTS: CashFlowAmounts = { debitCents: 0, creditCents: 0, lineCount: 0 };

type LineLike = Readonly<Record<string, unknown>>;
type EntryLike = Readonly<Record<string, unknown>>;

export function cashFlowKeyString(key: CashFlowKey) {
  return [key.accountId, key.month, key.basis, key.opening, key.cashKey, key.fundKey, key.programKey].join("\u0001");
}

export function addCashAmounts(a: CashFlowAmounts, b: CashFlowAmounts): CashFlowAmounts {
  return { debitCents: a.debitCents + b.debitCents, creditCents: a.creditCents + b.creditCents, lineCount: a.lineCount + b.lineCount };
}

export function scaledCashAmounts(a: CashFlowAmounts, factor: 1 | -1): CashFlowAmounts {
  return { debitCents: a.debitCents * factor, creditCents: a.creditCents * factor, lineCount: a.lineCount * factor };
}

export function sameCashAmounts(a: CashFlowAmounts, b: CashFlowAmounts) {
  return a.debitCents === b.debitCents && a.creditCents === b.creditCents && a.lineCount === b.lineCount;
}

export function isZeroCashAmounts(a: CashFlowAmounts) {
  return sameCashAmounts(a, ZERO_CASH_AMOUNTS);
}

export function cashAmountsOf(row: Partial<CashFlowAmounts>): CashFlowAmounts {
  return { debitCents: Number(row.debitCents ?? 0), creditCents: Number(row.creditCents ?? 0), lineCount: Number(row.lineCount ?? 0) };
}

export function keyOfCashRow(row: CashFlowKey): CashFlowKey {
  return { accountId: row.accountId, month: row.month, basis: row.basis, opening: row.opening, cashKey: row.cashKey, fundKey: row.fundKey, programKey: row.programKey };
}

/** The ids of the cash and bank accounts (shared/booksReports.ts isCashAccount), sorted. */
export function cashAccountIdsOf(accounts: ReadonlyArray<Pick<BooksAccount, "_id" | "accountType" | "subtype" | "statementSubtype">>) {
  return accounts.filter((account) => isCashAccount(account)).map((account) => String(account._id)).sort();
}

export function sameIdSet(a: readonly string[], b: readonly string[]) {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((id) => set.has(id));
}

/** Whether a line is counted at all: a whole, non-negative number of cents on a debit or credit side (as ledgerSet keeps them). */
function validLine(line: LineLike) {
  const amount = line.amountCents;
  return typeof amount === "number" && Number.isSafeInteger(amount) && amount >= 0 && (line.side === "debit" || line.side === "credit");
}

/**
 * What an entry adds to the cash movements: nothing unless it is posted, has
 * a valid date, counts on the accrual or the cash basis (not the year-end
 * closing entry) and has a valid line on a cash account; then each valid line
 * of it, except the non-cash lines of an opening-balance entry (which the
 * statement leaves out). `counted` picks the lines the stored rows include
 * (the build's generation); the others are left out of the sums but still
 * decide whether the entry touches cash.
 */
export function entryCashFlows(
  entry: EntryLike | null | undefined,
  lines: readonly LineLike[],
  cashAccountIds: ReadonlySet<string>,
  counted: (line: LineLike) => boolean = () => true,
): Array<{ key: CashFlowKey; amounts: CashFlowAmounts }> {
  if (!entry || entry.status !== "posted" || !isIsoDate(entry.date) || entry.source === YEAR_END_CLOSE_SOURCE) return [];
  const valid = lines.filter(validLine);
  const cashIds = [...new Set(valid.map((line) => String(line.accountId ?? "")).filter((id) => cashAccountIds.has(id)))].sort();
  if (!cashIds.length) return [];
  const basis = journalBasisOf({ basis: entry.basis as string | undefined, source: entry.source as string | undefined });
  const opening = OPENING_SOURCES.has(String(entry.source ?? ""));
  const out = new Map<string, { key: CashFlowKey; amounts: CashFlowAmounts }>();
  for (const line of valid) {
    if (!counted(line)) continue;
    const accountId = String(line.accountId ?? "");
    if (opening && !cashAccountIds.has(accountId)) continue;
    const key: CashFlowKey = {
      accountId,
      month: monthOf(entry.date as string),
      basis,
      opening: opening ? "opening" : "",
      cashKey: cashIds.join(","),
      fundKey: line.fundRestrictionId ? String(line.fundRestrictionId) : "",
      programKey: typeof line.programCode === "string" ? line.programCode : "",
    };
    const amount = line.amountCents as number;
    const amounts: CashFlowAmounts = { debitCents: line.side === "debit" ? amount : 0, creditCents: line.side === "credit" ? amount : 0, lineCount: 1 };
    const id = cashFlowKeyString(key);
    const current = out.get(id);
    out.set(id, { key, amounts: current ? addCashAmounts(current.amounts, amounts) : amounts });
  }
  return [...out.values()];
}

/** Contributions keyed by row, for taking one attribution from another. */
export function cashFlowMap(contributions: ReadonlyArray<{ key: CashFlowKey; amounts: CashFlowAmounts }>) {
  return new Map(contributions.map((item) => [cashFlowKeyString(item.key), item]));
}

/** The signed changes that turn `before` into `after`, by row (zero changes left out). */
export function cashFlowDelta(before: ReadonlyMap<string, { key: CashFlowKey; amounts: CashFlowAmounts }>, after: ReadonlyMap<string, { key: CashFlowKey; amounts: CashFlowAmounts }>) {
  const out: Array<{ key: CashFlowKey; amounts: CashFlowAmounts }> = [];
  for (const [id, item] of after) {
    const old = before.get(id);
    const amounts = old ? addCashAmounts(item.amounts, scaledCashAmounts(old.amounts, -1)) : item.amounts;
    if (!isZeroCashAmounts(amounts)) out.push({ key: item.key, amounts });
  }
  for (const [id, item] of before) {
    if (after.has(id)) continue;
    if (!isZeroCashAmounts(item.amounts)) out.push({ key: item.key, amounts: scaledCashAmounts(item.amounts, -1) });
  }
  return out;
}

/* -------------------------------------------------- reports from the roll-up */

/** A month's line read for a report cut through it, with its entry's facts. */
export type CashEdgeLine = DatedLine;

/** The months a report's columns cover: from the first column's month through the last one's. */
export function reportMonths(periods: ReadonlyArray<{ start: string; end: string }>) {
  return { first: periods[0]?.start.slice(0, 7) ?? "", last: periods[periods.length - 1]?.end.slice(0, 7) ?? "" };
}

/**
 * The cash entries a report reads, for the months its columns cover: stored
 * rows for whole months, as one stand-in entry per month, basis, opening flag
 * and set of cash accounts (with a zero line on each of those cash accounts,
 * then each row's debit and credit), and the real lines of the months the
 * report's dates cut through, on stand-in entries made from each line's copy
 * of its entry (one per real entry, so which entries touch cash is decided
 * line by line as the statement decides it).
 *
 * Before the first column the statement counts only the cash accounts' own
 * lines (the cash carried in), which the stored balances of those accounts
 * give: so only the covered months' cash rows are read.
 */
export function cashFlowLedgerInput(
  accounts: readonly BooksAccount[],
  rows: readonly CashFlowRow[],
  edge: { lines: readonly CashEdgeLine[]; openingEntryIds: ReadonlySet<string> },
  partial: ReadonlySet<string>,
  before: { months: { first: string; last: string }; balanceRows: readonly BalanceRow[]; cashAccountIds: ReadonlySet<string> },
) {
  const known = new Set(accounts.map((account) => String(account._id)));
  const entries = new Map<string, BooksEntry>();
  const lines: BooksLine[] = [];
  const { first, last } = before.months;
  before.balanceRows.forEach((row, index) => {
    if (row.month === INVALID_MONTH || row.month >= first || row.status !== "posted" || row.lineCount <= row.invalidLineCount || !before.cashAccountIds.has(row.accountId)) return;
    const entryId = `cashbefore:${row.month}:${row.basis}`;
    if (!entries.has(entryId)) entries.set(entryId, { _id: entryId, date: `${row.month}-01`, status: "posted", basis: row.basis === "closing" ? "both" : row.basis, source: row.basis === "closing" ? YEAR_END_CLOSE_SOURCE : "rollup" });
    lines.push({ _id: `cashbefore:${index}:d`, journalEntryId: entryId, accountId: row.accountId, side: "debit", amountCents: row.debitCents });
    lines.push({ _id: `cashbefore:${index}:c`, journalEntryId: entryId, accountId: row.accountId, side: "credit", amountCents: row.creditCents });
  });
  rows.forEach((row, index) => {
    if (row.month < first || row.month > last) return;
    if (partial.has(row.month) || row.lineCount <= 0 || !isIsoDate(`${row.month}-01`)) return;
    const entryId = `cashflow:${row.month}:${row.basis}:${row.opening}:${row.cashKey}`;
    if (!entries.has(entryId)) {
      entries.set(entryId, { _id: entryId, date: `${row.month}-01`, status: "posted", basis: row.basis, source: row.opening ? "opening_balance" : "rollup" });
      for (const cashId of row.cashKey.split(",")) {
        if (known.has(cashId)) lines.push({ _id: `${entryId}:cash:${cashId}`, journalEntryId: entryId, accountId: cashId, side: "debit", amountCents: 0 });
      }
    }
    const common = { journalEntryId: entryId, accountId: row.accountId, fundRestrictionId: row.fundKey || undefined, programCode: row.programKey || undefined };
    lines.push({ _id: `cashflow:${index}:d`, ...common, side: "debit", amountCents: row.debitCents });
    if (row.creditCents !== 0) lines.push({ _id: `cashflow:${index}:c`, ...common, side: "credit", amountCents: row.creditCents });
  });
  for (const line of edge.lines) {
    if (!partial.has(monthOf(line.entryDate))) continue;
    const entryId = String(line.journalEntryId);
    if (!entries.has(entryId)) {
      const closing = line.entryBasis === "closing";
      entries.set(entryId, {
        _id: entryId,
        date: String(line.entryDate),
        status: String(line.entryStatus ?? ""),
        basis: closing ? "both" : String(line.entryBasis ?? "both"),
        source: closing ? YEAR_END_CLOSE_SOURCE : edge.openingEntryIds.has(entryId) ? "opening_balance" : "rollup",
      });
    }
    lines.push(line);
  }
  return { entries: [...entries.values()], lines };
}

/**
 * The cash flow statement from stored rows: the cash movements for the
 * activities and the cash balances, the stored balances for what the report
 * says about the whole ledger (currency, warnings, line count, programs).
 * Identical to buildCashFlow over every line (scripts/check-ledger-rollup.ts).
 */
export function rollupCashFlowReport(
  base: { accounts: BooksAccount[]; basis: AccountingBasis; currency?: string | null; filter?: ReportLineFilter | null; periods: ReportPeriod[] },
  balanceRows: readonly BalanceRow[],
  cashRows: readonly CashFlowRow[],
  edge: { lines: readonly CashEdgeLine[]; openingEntryIds: ReadonlySet<string> },
  cashAccountIds: ReadonlySet<string>,
): BooksReport {
  const boundaries = reportBoundaries(base.periods);
  const { input: balanceInput, postedLineCount } = rollupReportInput(base, balanceRows, edge.lines, boundaries);
  const facts = ledgerSet(balanceInput);
  const partial = new Set(partialMonths(boundaries));
  const cash = cashFlowLedgerInput(base.accounts, cashRows, edge, partial, { months: reportMonths(base.periods), balanceRows, cashAccountIds });
  const cashInput = { accounts: base.accounts, entries: cash.entries, lines: cash.lines, basis: base.basis, currency: balanceInput.currency, filter: base.filter ?? null, periods: base.periods };
  return cashFlowReport(cashInput, ledgerSet(cashInput), { currency: facts.currency, warnings: facts.warnings, postedLineCount: postedLineCount(balanceInput), dimensionValues: facts.dimensionValues });
}
