/**
 * Year-end close, pure: the trial balance for a fiscal year, the closing entry
 * that rolls income and expense into net assets (one line pair per fund), the
 * CRA worksheets pre-filled from the ledger, and the accountant hand-off pack.
 *
 * CRA sources are cited in shared/craCodes.ts and docs/finance/year-end-close.md.
 * Everything here is money in integer cents.
 */
import { accountSection } from "./accountHierarchy";
import { buildBooksReport, entryCountsForBasis, journalBasisOf, singlePeriod, YEAR_END_CLOSE_SOURCE, type AccountingBasis, type BooksAccount, type BooksEntry, type BooksLine, type BooksReportKind, type BooksReportRow } from "./booksReports";
import {
  effectiveGifiCode,
  effectiveT3010Line,
  gifiLabel,
  GIFI_TOTALS,
  T1044_LINES,
  t1044LineFor,
  T3010_LINES,
  T3010_TOTALS,
  t3010Label,
} from "./craCodes";

export type CloseAccount = BooksAccount & { gifiCode?: string | null; t3010Line?: string | null; isRestricted?: boolean | null };
export type CloseLedger = { accounts: CloseAccount[]; entries: BooksEntry[]; lines: BooksLine[]; basis: AccountingBasis };
export type FundRef = { _id: string; name: string };

const INCOME_STATEMENT = new Set(["income", "expenses"]);
const UNRESTRICTED = "unrestricted";

export function isIncomeStatementAccount(account: Pick<BooksAccount, "accountType">): boolean {
  return INCOME_STATEMENT.has(accountSection(account.accountType));
}

/** Whether a posted entry counts: the books' basis, and the closing entry only when asked. */
function counts(entry: BooksEntry, basis: AccountingBasis, includeClosing: boolean): boolean {
  if (entry.status !== "posted") return false;
  if (entry.source === YEAR_END_CLOSE_SOURCE) {
    // A closing entry is posted for one basis (the books' basis when it was posted).
    const kind = journalBasisOf({ basis: entry.basis });
    return includeClosing && (kind === "both" || kind === (basis === "cash" ? "cash-only" : "accrual-only"));
  }
  return entryCountsForBasis(entry, basis);
}

/** The basis a closing entry is posted for, so it never closes the other basis's figures. */
export function closingEntryBasis(basis: AccountingBasis): "accrual-only" | "cash-only" {
  return basis === "cash" ? "cash-only" : "accrual-only";
}

/**
 * The fiscal year label (the calendar year it ends in) for a date, given the
 * society's year end as "MM-DD" (December 31 when unset).
 */
export function fiscalYearLabelFor(date: string, fiscalYearEnd?: string | null): string {
  const match = /^(\d{2})-(\d{2})$/.exec(String(fiscalYearEnd ?? "").trim());
  const monthDay = match ? `${match[1]}-${match[2]}` : "12-31";
  const year = Number(date.slice(0, 4));
  return String(date.slice(5, 10) <= monthDay ? year : year + 1);
}

export type TrialBalanceRow = {
  accountId: string;
  code: string | null;
  name: string;
  accountType: string;
  section: string;
  /** Debit minus credit, in cents. */
  balanceCents: number;
  debitCents: number;
  creditCents: number;
  gifiCode: string | null;
  t3010Line: string | null;
  t1044Line: string | null;
  /** Balance per fund ("unrestricted" for lines without a fund). */
  byFund: Record<string, number>;
};

/**
 * Balances for a fiscal year: balance-sheet accounts as at `end`, income and
 * expense accounts for `start`..`end`. Without `includeClosing` the year's own
 * closing entry is left out (the pre-closing trial balance).
 */
export function trialBalance(ledger: CloseLedger, range: { start: string; end: string }, options: { includeClosing?: boolean } = {}): TrialBalanceRow[] {
  const includeClosing = options.includeClosing === true;
  // Earlier years' closing entries are part of the books; this year's only when asked.
  const entries = new Map(ledger.entries.filter((entry) => counts(entry, ledger.basis, includeClosing || entry.date < range.start)).map((entry) => [String(entry._id), entry]));
  const accountById = new Map(ledger.accounts.map((account) => [String(account._id), account]));
  const totals = new Map<string, Map<string, number>>();
  const prior = new Map<string, number>();
  for (const line of ledger.lines) {
    const entry = entries.get(String(line.journalEntryId));
    const account = accountById.get(String(line.accountId));
    if (!entry || !account || !Number.isSafeInteger(line.amountCents)) continue;
    if (entry.date > range.end) continue;
    const signed = line.side === "debit" ? line.amountCents : -line.amountCents;
    const fund = line.fundRestrictionId ? String(line.fundRestrictionId) : UNRESTRICTED;
    if (isIncomeStatementAccount(account) && entry.date < range.start) {
      // Income and expense of earlier years that were never closed belong in net assets.
      prior.set(fund, (prior.get(fund) ?? 0) + signed);
      continue;
    }
    const byFund = totals.get(String(account._id)) ?? new Map<string, number>();
    byFund.set(fund, (byFund.get(fund) ?? 0) + signed);
    totals.set(String(account._id), byFund);
  }
  const rows: TrialBalanceRow[] = [];
  for (const account of ledger.accounts) {
    const byFund = totals.get(String(account._id));
    if (!byFund) continue;
    const balanceCents = [...byFund.values()].reduce((sum, value) => sum + value, 0);
    const funds = Object.fromEntries([...byFund.entries()].filter(([, value]) => value !== 0));
    if (balanceCents === 0 && Object.keys(funds).length === 0) continue;
    rows.push({
      accountId: String(account._id),
      code: account.code ?? null,
      name: account.name,
      accountType: account.accountType,
      section: accountSection(account.accountType),
      balanceCents,
      debitCents: balanceCents > 0 ? balanceCents : 0,
      creditCents: balanceCents < 0 ? -balanceCents : 0,
      gifiCode: effectiveGifiCode(account),
      t3010Line: effectiveT3010Line(account),
      t1044Line: t1044LineFor(account),
      byFund: funds,
    });
  }
  const priorFunds = Object.fromEntries([...prior.entries()].filter(([, value]) => value !== 0));
  const priorCents = Object.values(priorFunds).reduce((total, value) => total + value, 0);
  if (Object.keys(priorFunds).length) {
    rows.push({
      accountId: PRIOR_SURPLUS_ROW,
      code: null,
      name: "Earlier years' surplus not yet closed",
      accountType: "Equity",
      section: "equity",
      balanceCents: priorCents,
      debitCents: priorCents > 0 ? priorCents : 0,
      creditCents: priorCents < 0 ? -priorCents : 0,
      gifiCode: "3600",
      t3010Line: null,
      t1044Line: null,
      byFund: priorFunds,
    });
  }
  return rows.sort((a, b) => String(a.code ?? "~").localeCompare(String(b.code ?? "~")) || a.name.localeCompare(b.name));
}

/** The trial-balance row that carries earlier years' unclosed surplus (no account of its own). */
export const PRIOR_SURPLUS_ROW = "prior-years-surplus";

export type ClosingLine = { accountId: string; side: "debit" | "credit"; amountCents: number; fundRestrictionId?: string; description: string };
export type ClosingFund = { fundRestrictionId?: string; label: string; netCents: number; equityAccountId: string };
export type ClosingPlan = {
  lines: ClosingLine[];
  byFund: ClosingFund[];
  revenueCents: number;
  expenseCents: number;
  /** Revenue less expenses: positive is a surplus, negative a deficit. */
  netIncomeCents: number;
};

/**
 * The closing entry for one fiscal year. Every income and expense balance is
 * zeroed fund by fund, and each fund's surplus or deficit goes to net assets
 * with the same fund tag: unrestricted lines to `unrestrictedEquityAccountId`,
 * fund-tagged lines to `restrictedEquityAccountId` when there is one (else the
 * unrestricted account, still carrying the fund). Debits always equal credits.
 */
export function closingPlan(
  ledger: CloseLedger,
  range: { start: string; end: string },
  equity: { unrestrictedEquityAccountId: string; restrictedEquityAccountId?: string | null },
  funds: readonly FundRef[] = [],
): ClosingPlan {
  const fundName = new Map(funds.map((fund) => [String(fund._id), fund.name]));
  const rows = trialBalance(ledger, range).filter((row) => INCOME_STATEMENT.has(row.section));
  const lines: ClosingLine[] = [];
  const netByFund = new Map<string, number>();
  let revenueCents = 0;
  let expenseCents = 0;
  for (const row of rows) {
    for (const [fund, balance] of Object.entries(row.byFund).sort(([a], [b]) => a.localeCompare(b))) {
      if (balance === 0) continue;
      if (row.section === "income") revenueCents -= balance;
      else expenseCents += balance;
      lines.push({
        accountId: row.accountId,
        side: balance > 0 ? "credit" : "debit",
        amountCents: Math.abs(balance),
        ...(fund === UNRESTRICTED ? {} : { fundRestrictionId: fund }),
        description: `Close ${row.name}`,
      });
      // A credit balance (revenue) adds to the surplus; a debit balance (expense) takes from it.
      netByFund.set(fund, (netByFund.get(fund) ?? 0) - balance);
    }
  }
  const byFund: ClosingFund[] = [];
  for (const [fund, net] of [...netByFund.entries()].sort(([a], [b]) => (a === UNRESTRICTED ? -1 : b === UNRESTRICTED ? 1 : a.localeCompare(b)))) {
    const restricted = fund !== UNRESTRICTED;
    const equityAccountId = restricted && equity.restrictedEquityAccountId ? equity.restrictedEquityAccountId : equity.unrestrictedEquityAccountId;
    const label = restricted ? fundName.get(fund) ?? "Restricted fund" : "Unrestricted";
    byFund.push({ ...(restricted ? { fundRestrictionId: fund } : {}), label, netCents: net, equityAccountId });
    if (net === 0) continue;
    lines.push({
      accountId: equityAccountId,
      side: net > 0 ? "credit" : "debit",
      amountCents: Math.abs(net),
      ...(restricted ? { fundRestrictionId: fund } : {}),
      description: `${net > 0 ? "Surplus" : "Deficit"} to net assets: ${label}`,
    });
  }
  return { lines, byFund, revenueCents, expenseCents, netIncomeCents: revenueCents - expenseCents };
}

/** Debits minus credits of a set of lines; zero for a balanced entry. */
export function lineImbalance(lines: ReadonlyArray<{ side: string; amountCents: number }>): number {
  return lines.reduce((sum, line) => sum + (line.side === "debit" ? line.amountCents : -line.amountCents), 0);
}

/** The lines that undo an entry: same accounts, funds and amounts, sides swapped. */
export function reversingLines<T extends { side: string }>(lines: readonly T[]): Array<T & { side: "debit" | "credit" }> {
  return lines.map((line) => ({ ...line, side: line.side === "debit" ? "credit" : "debit" }));
}

/* -------------------------------------------------------------- worksheets */

export type WorksheetLine = { code: string; label: string; amountCents: number; accounts: string[] };
export type WorksheetTotal = { code: string; label: string; amountCents: number };
export type Worksheet = { lines: WorksheetLine[]; totals: WorksheetTotal[]; notes: string[]; unmapped: string[] };

/** Natural sign: assets and expenses as debits, liabilities, equity and revenue as credits. */
function natural(row: TrialBalanceRow): number {
  return row.section === "assets" || row.section === "expenses" ? row.balanceCents : -row.balanceCents;
}

function group(rows: readonly TrialBalanceRow[], keyOf: (row: TrialBalanceRow) => string | null, labelOf: (code: string) => string, amountOf: (row: TrialBalanceRow) => number = natural) {
  const byCode = new Map<string, WorksheetLine>();
  const unmapped: string[] = [];
  for (const row of rows) {
    const code = keyOf(row);
    if (!code) {
      unmapped.push(row.code ? `${row.code} ${row.name}` : row.name);
      continue;
    }
    const current = byCode.get(code) ?? { code, label: labelOf(code), amountCents: 0, accounts: [] };
    current.amountCents += amountOf(row);
    current.accounts.push(row.code ? `${row.code} ${row.name}` : row.name);
    byCode.set(code, current);
  }
  return { lines: [...byCode.values()].sort((a, b) => a.code.localeCompare(b.code)), unmapped };
}

const sum = (lines: readonly WorksheetLine[], predicate: (line: WorksheetLine) => boolean = () => true) =>
  lines.filter(predicate).reduce((total, line) => total + line.amountCents, 0);

/**
 * GIFI Schedules 100 (balance sheet) and 125 (income statement) from the
 * pre-closing trial balance. The year's surplus is added to retained
 * earnings/deficit (3600), as RC4088 Appendix C maps an NPO's general surplus.
 */
export function gifiWorksheet(rows: readonly TrialBalanceRow[]): { schedule100: Worksheet; schedule125: Worksheet; balanced: boolean } {
  const balanceRows = rows.filter((row) => !INCOME_STATEMENT.has(row.section));
  const incomeRows = rows.filter((row) => INCOME_STATEMENT.has(row.section));
  const income = group(incomeRows, (row) => row.gifiCode, (code) => gifiLabel(code) ?? `GIFI ${code}`);
  // Totals follow each account's statement section, so an unusual code never flips a sign.
  const sectionTotal = (section: string) => rows.filter((row) => row.section === section && row.gifiCode).reduce((total, row) => total + natural(row), 0);
  const revenue = sectionTotal("income");
  const expenses = sectionTotal("expenses");
  const net = revenue - expenses;
  const balance = group(balanceRows, (row) => row.gifiCode, (code) => gifiLabel(code) ?? `GIFI ${code}`);
  if (net !== 0) {
    const retained = balance.lines.find((line) => line.code === "3600");
    if (retained) {
      retained.amountCents += net;
      retained.accounts.push("This year's surplus or deficit");
    } else {
      balance.lines.push({ code: "3600", label: gifiLabel("3600") ?? "Retained earnings/deficit", amountCents: net, accounts: ["This year's surplus or deficit"] });
      balance.lines.sort((a, b) => a.code.localeCompare(b.code));
    }
  }
  const assets = sectionTotal("assets");
  const liabilities = sectionTotal("liabilities");
  const equity = sectionTotal("equity") + net;
  return {
    schedule100: {
      lines: balance.lines,
      totals: [
        { ...GIFI_TOTALS.totalAssets, amountCents: assets },
        { ...GIFI_TOTALS.totalLiabilities, amountCents: liabilities },
        { ...GIFI_TOTALS.totalEquity, amountCents: equity },
        { ...GIFI_TOTALS.totalLiabilitiesAndEquity, amountCents: liabilities + equity },
      ],
      notes: ["Members' equity, fund balances and net assets are reported as shareholder equity (RC4088, Appendix C)."],
      unmapped: balance.unmapped,
    },
    schedule125: {
      lines: income.lines,
      totals: [
        { ...GIFI_TOTALS.totalRevenue, amountCents: revenue },
        { ...GIFI_TOTALS.totalExpenses, amountCents: expenses },
        { ...GIFI_TOTALS.netIncome, amountCents: net },
        { ...GIFI_TOTALS.netIncomeAfterTax, amountCents: net },
      ],
      notes: ["An exempt non-profit pays no income tax, so 9999 equals 9369 unless there are extraordinary items or taxes."],
      unmapped: income.unmapped,
    },
    balanced: assets === liabilities + equity,
  };
}

/** T1044 Parts 2, 3 and 4 (T4117) from the pre-closing trial balance. */
export function t1044Worksheet(rows: readonly TrialBalanceRow[]): Worksheet {
  const labels = new Map(T1044_LINES.map((line) => [line.code, line.label]));
  const mapped = group(rows.filter((row) => row.t1044Line), (row) => row.t1044Line, (code) => labels.get(code) ?? `Line ${code}`);
  const lines = mapped.lines.sort((a, b) => Number(a.code) - Number(b.code));
  const received = sum(lines, (line) => Number(line.code) <= 106);
  const assets = sum(lines, (line) => Number(line.code) >= 108 && Number(line.code) <= 115);
  const liabilities = sum(lines, (line) => line.code === "117" || line.code === "118");
  return {
    lines,
    totals: [
      { code: "100–106", label: "Total amounts received", amountCents: received },
      { code: "108–115", label: "Total assets", amountCents: assets },
      { code: "117–118", label: "Total liabilities", amountCents: liabilities },
    ],
    notes: [
      "Amounts come from the books on their accounting basis; T4117 allows accrual amounts when the statements are prepared on accrual.",
      "Use sale records for the gross proceeds on line 103. Add those proceeds to the receipt subtotal when completing the return.",
      "Verify remuneration paid, member remuneration and other payments to members from payroll and payment records for lines 120 to 122.",
      "Check T4117 for filing requirements, including the taxable investment income and prior-year asset thresholds and prior filing obligations.",
    ],
    unmapped: [],
  };
}

/** T3010 Schedule 6 (T4033) from the pre-closing trial balance. */
export function t3010Worksheet(rows: readonly TrialBalanceRow[]): Worksheet {
  const mapped = group(rows, (row) => row.t3010Line, (code) => t3010Label(code) ?? `Line ${code}`);
  const lines = mapped.lines.sort((a, b) => Number(a.code) - Number(b.code));
  const between = (low: number, high: number) => sum(lines, (line) => Number(line.code) >= low && Number(line.code) <= high);
  const totalAssets = between(4100, 4170);
  const totalLiabilities = between(4300, 4330);
  const totalRevenue = between(4500, 4650);
  const beforeGifts = between(4800, 4920);
  const giftsAndGrants = between(5045, 5050);
  const unmapped = rows
    .filter((row) => !row.t3010Line && row.section !== "equity")
    .map((row) => (row.code ? `${row.code} ${row.name}` : row.name));
  return {
    lines,
    totals: [
      { ...T3010_TOTALS.totalAssets, amountCents: totalAssets },
      { ...T3010_TOTALS.totalLiabilities, amountCents: totalLiabilities },
      { ...T3010_TOTALS.totalRevenue, amountCents: totalRevenue },
      { ...T3010_TOTALS.totalExpendituresBeforeGifts, amountCents: beforeGifts },
      { ...T3010_TOTALS.totalExpenditures, amountCents: beforeGifts + giftsAndGrants },
    ],
    notes: [
      "Split line 4950 across charitable activities (5000), management and administration (5010), fundraising (5020) and other (5040) yourself; the ledger doesn't hold that allocation.",
      "Confirm the source of gifts and grant revenue, the receipt status of donations and the recipient status of gifts or grants paid before assigning their lines.",
      "Use Schedule 6 if revenue is over $100,000, property not used in charitable work is over $25,000, or the charity may accumulate property; otherwise Section D (T4033). Due six months after the fiscal period ends.",
    ],
    unmapped,
  };
}

/* --------------------------------------------------------- hand-off pack */

/** A spreadsheet-safe CSV cell (formula guard as in shared/functions/accounting.ts). */
export function csvCell(value: unknown): string {
  let text = String(value ?? "");
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = String.fromCharCode(0x200c) + text;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csv(rows: ReadonlyArray<ReadonlyArray<unknown>>): string {
  return rows.map((row) => row.map(csvCell).join(",")).join("\n") + "\n";
}

export const dollars = (cents: number) => (cents / 100).toFixed(2);

export type HandoffInput = {
  organizationName: string;
  fiscalYear: string;
  range: { start: string; end: string };
  basis: AccountingBasis;
  preClosing: TrialBalanceRow[];
  postClosing: TrialBalanceRow[] | null;
  ledger: CloseLedger;
  adjustments: Array<{ date: string; memo: string; reason: string; status: string; proposedByName: string; decidedByName?: string | null; lines: Array<{ accountId: string; side: string; amountCents: number; fundRestrictionId?: string | null }> }>;
  documents: Array<{ title: string; date?: string | null; linkedTo: string; documentId: string }>;
  changesAfterClose: Array<{ atISO: string; actorName: string; summary: string; reason?: string | null; closedContext: string }>;
  funds: readonly FundRef[];
  generatedAtISO: string;
};

const STATEMENT_COLUMN = "year";

/** One statement for the fiscal year as CSV rows: each line indented under its section, with its amount. */
export function statementCsvRows(kind: BooksReportKind, ledger: CloseLedger, range: { start: string; end: string }, fiscalYear: string): unknown[][] {
  const report = buildBooksReport(kind, {
    accounts: ledger.accounts,
    entries: ledger.entries,
    lines: ledger.lines,
    basis: ledger.basis,
    periods: [singlePeriod(STATEMENT_COLUMN, fiscalYear, range.start, range.end)],
  });
  const out: unknown[][] = [["line", "account_code", "amount", "currency"]];
  const walk = (rows: BooksReportRow[], depth: number) => {
    for (const row of rows) {
      if (row.kind === "note") continue;
      const cents = row.values?.[STATEMENT_COLUMN];
      out.push([`${"  ".repeat(depth)}${row.title ?? row.label}`, row.code ?? "", typeof cents === "number" && row.kind !== "section" ? dollars(cents) : "", report.currency]);
      if (row.children) walk(row.children, depth + 1);
    }
  };
  walk(report.rows, 0);
  return out;
}

/** The files of the accountant's hand-off pack, as CSV text. */
export function handoffPackFiles(input: HandoffInput): Array<{ path: string; content: string }> {
  const accountById = new Map(input.ledger.accounts.map((account) => [String(account._id), account]));
  const fundName = new Map(input.funds.map((fund) => [String(fund._id), fund.name]));
  const accountLabel = (id: string) => {
    const account = accountById.get(id);
    return account ? `${account.code ? `${account.code} ` : ""}${account.name}` : id;
  };
  const tbRows = (rows: TrialBalanceRow[]) => [
    ["account_code", "account_name", "type", "debit", "credit"],
    ...rows.map((row) => [row.code ?? "", row.name, row.accountType, dollars(row.debitCents), dollars(row.creditCents)]),
    ["", "Total", "", dollars(rows.reduce((total, row) => total + row.debitCents, 0)), dollars(rows.reduce((total, row) => total + row.creditCents, 0))],
  ];
  const entries = new Map(input.ledger.entries.filter((entry) => entry.status === "posted" && (entry.source === YEAR_END_CLOSE_SOURCE || entryCountsForBasis(entry, input.basis))).map((entry) => [String(entry._id), entry]));
  const glLines = input.ledger.lines
    .map((line) => ({ line, entry: entries.get(String(line.journalEntryId)) }))
    .filter((item): item is { line: BooksLine; entry: BooksEntry } => Boolean(item.entry) && item.entry!.date >= input.range.start && item.entry!.date <= input.range.end)
    .sort((a, b) => accountLabel(String(a.line.accountId)).localeCompare(accountLabel(String(b.line.accountId))) || a.entry.date.localeCompare(b.entry.date) || (a.line.lineOrder ?? 0) - (b.line.lineOrder ?? 0));
  const gifi = gifiWorksheet(input.preClosing);
  const files = [
    {
      path: "README.txt",
      content: [
        `Year-end hand-off pack: ${input.organizationName}`,
        `Fiscal year ${input.fiscalYear}: ${input.range.start} to ${input.range.end} (${input.basis} basis)`,
        `Prepared ${input.generatedAtISO.slice(0, 10)} from the books in Societyer.`,
        "",
        "statement-of-financial-position.csv  Balance sheet at the year end",
        "statement-of-operations.csv    Revenue and expenses for the year",
        "trial-balance.csv              Trial balance before the closing entry",
        "post-closing-trial-balance.csv Trial balance after the closing entry (when it is posted)",
        "general-ledger.csv             Every posted line in the year",
        "adjustments.csv                Adjusting entries proposed, approved, posted or rejected",
        "gifi-trial-balance.csv         Trial balance with GIFI codes (RC4088), T3010 lines (T4033) and T1044 lines (T4117)",
        "gifi-schedules.csv             GIFI Schedule 100 and 125 totals by code",
        "supporting-documents.csv       Receipts, bills and other documents attached to the year's entries",
        "changes-after-close.csv        Edits that touched a period already closed, locked or reported",
        "change-log.csv                 Every change to the books from the start of the year until the pack was made: who, when, what, why, before and after",
        "",
        "Codes are suggestions until the treasurer or accountant confirms them on the chart of accounts.",
      ].join("\n") + "\n",
    },
    { path: "statement-of-financial-position.csv", content: csv(statementCsvRows("balance_sheet", input.ledger, input.range, input.fiscalYear)) },
    { path: "statement-of-operations.csv", content: csv(statementCsvRows("operations", input.ledger, input.range, input.fiscalYear)) },
    { path: "trial-balance.csv", content: csv(tbRows(input.preClosing)) },
    ...(input.postClosing ? [{ path: "post-closing-trial-balance.csv", content: csv(tbRows(input.postClosing)) }] : []),
    {
      path: "general-ledger.csv",
      content: csv([
        ["account_code", "account_name", "date", "entry_number", "memo", "description", "fund", "debit", "credit", "source"],
        ...glLines.map(({ line, entry }) => {
          const account = accountById.get(String(line.accountId));
          return [
            account?.code ?? "", account?.name ?? "", entry.date, entry.entryNumber ?? "", entry.memo ?? "", line.description ?? "",
            line.fundRestrictionId ? fundName.get(String(line.fundRestrictionId)) ?? "Restricted fund" : "",
            line.side === "debit" ? dollars(line.amountCents) : "", line.side === "credit" ? dollars(line.amountCents) : "", entry.source ?? "",
          ];
        }),
      ]),
    },
    {
      path: "adjustments.csv",
      content: csv([
        ["date", "memo", "reason", "status", "proposed_by", "decided_by", "account", "fund", "debit", "credit"],
        ...input.adjustments.flatMap((adjustment) => adjustment.lines.map((line) => [
          adjustment.date, adjustment.memo, adjustment.reason, adjustment.status, adjustment.proposedByName, adjustment.decidedByName ?? "",
          accountLabel(String(line.accountId)), line.fundRestrictionId ? fundName.get(String(line.fundRestrictionId)) ?? "Restricted fund" : "",
          line.side === "debit" ? dollars(line.amountCents) : "", line.side === "credit" ? dollars(line.amountCents) : "",
        ])),
      ]),
    },
    {
      path: "gifi-trial-balance.csv",
      content: csv([
        ["account_code", "account_name", "type", "debit", "credit", "gifi_code", "gifi_label", "t3010_line", "t1044_line"],
        ...input.preClosing.map((row) => [row.code ?? "", row.name, row.accountType, dollars(row.debitCents), dollars(row.creditCents), row.gifiCode ?? "", gifiLabel(row.gifiCode) ?? "", row.t3010Line ?? "", row.t1044Line ?? ""]),
      ]),
    },
    {
      path: "gifi-schedules.csv",
      content: csv([
        ["schedule", "gifi_code", "label", "amount"],
        ...gifi.schedule100.lines.map((line) => ["100", line.code, line.label, dollars(line.amountCents)]),
        ...gifi.schedule100.totals.map((line) => ["100", line.code, line.label, dollars(line.amountCents)]),
        ...gifi.schedule125.lines.map((line) => ["125", line.code, line.label, dollars(line.amountCents)]),
        ...gifi.schedule125.totals.map((line) => ["125", line.code, line.label, dollars(line.amountCents)]),
      ]),
    },
    {
      path: "supporting-documents.csv",
      content: csv([["title", "date", "attached_to", "document_id"], ...input.documents.map((doc) => [doc.title, doc.date ?? "", doc.linkedTo, doc.documentId])]),
    },
    {
      path: "changes-after-close.csv",
      content: csv([["changed_at", "changed_by", "what", "why", "closed_or_reported"], ...input.changesAfterClose.map((row) => [row.atISO, row.actorName, row.summary, row.reason ?? "", row.closedContext])]),
    },
  ];
  return files;
}

/** The fiscal year's dates: from its fiscal periods when there are any, else from the year end ("MM-DD"). */
export function fiscalYearRangeFor(fiscalYear: string, periods: ReadonlyArray<{ fiscalYear?: string | null; startDate: string; endDate: string }>, fiscalYearEnd?: string | null): { start: string; end: string } {
  const matching = periods.filter((period) => String(period.fiscalYear ?? "") === fiscalYear);
  if (matching.length) {
    return {
      start: matching.map((period) => period.startDate).sort()[0],
      end: matching.map((period) => period.endDate).sort().at(-1)!,
    };
  }
  const match = /^(\d{2})-(\d{2})$/.exec(String(fiscalYearEnd ?? "").trim());
  const year = Number(/\d{4}/.exec(fiscalYear)?.[0] ?? fiscalYear);
  const month = match ? Number(match[1]) : 12;
  const day = match ? Number(match[2]) : 31;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const end = new Date(Date.UTC(year, month - 1, Math.min(day, lastDay)));
  const start = new Date(Date.UTC(year - 1, month - 1, Math.min(day, new Date(Date.UTC(year - 1, month, 0)).getUTCDate()) + 1));
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}
