/**
 * Statements by fund (ASNPO, CPA Canada Handbook Part III, Sections 4400 and
 * 4410; see docs/finance/budgets-funds-grants.md):
 *  - the statement of operations with a column per fund (or kind of fund) and a total;
 *  - the statement of financial position (balance sheet) by fund;
 *  - the statement of changes in net assets;
 *  - expenses by function (program, administration, fundraising).
 *
 * A journal line belongs to the fund on its `fundRestrictionId`; a line
 * without one is unrestricted. Funds report in the column of their kind
 * (`fundRestrictions.fundClass`): internally restricted (the board's own
 * restriction), externally restricted (a donor's or funder's), or endowment.
 *
 * `netAssetsByFund` is the one fund-balance helper: the year-end close reuses
 * it so closing entries keep each fund's net assets in that fund. Closing
 * entries (CLOSING_ENTRY_SOURCES) are left out of revenue and expenses for the
 * period, since they only move the year's result into net assets.
 *
 * Pure TypeScript computed from the same ledger snapshot as the other books
 * reports (shared/booksReports.ts), so no query reads the whole ledger at once.
 */
import { accountSection } from "./accountHierarchy";
import {
  accountTree,
  addIsoDays,
  balanceSheetGroup,
  isZero,
  ledgerSet,
  lineCountOf,
  minus,
  plus,
  reportCurrencies,
  sectionBlock,
  toValues,
  treeRows,
  zeros,
  type BooksAccount,
  type BooksEntry,
  type BooksReportRow,
  type LedgerSetInput,
  type Posted,
  type ReportPeriod,
  type Vector,
} from "./booksReports";

export const FUND_CLASSES = ["unrestricted", "internally_restricted", "externally_restricted", "endowment"] as const;
export type FundClass = (typeof FUND_CLASSES)[number];
/** Kinds a fund restriction can be (a fund without a restriction is unrestricted). */
export const RESTRICTED_FUND_CLASSES = ["internally_restricted", "externally_restricted", "endowment"] as const;

export const FUND_CLASS_LABELS: Record<FundClass, string> = {
  unrestricted: "Unrestricted",
  internally_restricted: "Internally restricted",
  externally_restricted: "Externally restricted",
  endowment: "Endowment",
};

export const UNRESTRICTED_FUND = "unrestricted";
/** Journal sources of year-end closing entries (posted by the year-end close). */
export const CLOSING_ENTRY_SOURCES: readonly string[] = ["closing", "year_end_close", "year_end_closing", "closing_entry"];
/** Journal source of a transfer between funds (convex/tables/fundAccounting.ts). */
export const INTERFUND_TRANSFER_SOURCE = "interfund_transfer";
/** Journal source of a deferred-contribution release (shared/grantFinance.ts). */
export const GRANT_DEFERRAL_SOURCE = "grant_deferral";

export type FundInfo = { _id: string; name: string; fundClass?: string | null; status?: string | null; linkedGrantId?: string | null };

export function isFundClass(value: unknown): value is FundClass {
  return typeof value === "string" && (FUND_CLASSES as readonly string[]).includes(value);
}

/** The kind of a fund; no fund is unrestricted, and a restriction without a kind is externally restricted. */
export function fundClassOf(fund: FundInfo | null | undefined): FundClass {
  if (!fund) return "unrestricted";
  const value = fund.fundClass;
  return isFundClass(value) && value !== "unrestricted" ? value : "externally_restricted";
}

/** "unrestricted" or the fund restriction id a line is tagged with. */
export function fundKeyOf(line: { fundRestrictionId?: string | null }) {
  return line.fundRestrictionId ? String(line.fundRestrictionId) : UNRESTRICTED_FUND;
}

export function isClosingEntry(entry: Pick<BooksEntry, "source">) {
  return CLOSING_ENTRY_SOURCES.includes(String(entry.source ?? ""));
}

/* ------------------------------------------------------------ net assets */

export type FundNetAssets = {
  /** Balances of net-asset (equity) accounts in the fund, credit positive. */
  equityCents: number;
  /** Revenue less expenses not yet closed to net assets. */
  unclosedCents: number;
  netAssetsCents: number;
};

/**
 * Net assets of every fund as at `asOf` (inclusive): equity balances plus
 * revenue less expenses not yet closed, keyed by "unrestricted" or the fund
 * id. Keys appear only for funds with posted lines. Shared with the year-end
 * close so it closes each fund into its own net assets.
 */
export function netAssetsByFund(input: LedgerSetInput & { asOf: string }): Map<string, FundNetAssets> {
  const set = ledgerSet({ ...input, filter: null });
  return netAssetsFromRows(set.all, (key) => key, input.asOf);
}

function netAssetsFromRows<K>(rows: Posted[], keyOf: (fundKey: string) => K, asOf: string) {
  const out = new Map<K, FundNetAssets>();
  for (const row of rows) {
    if (row.entry.date > asOf) continue;
    const section = accountSection(row.account.accountType);
    if (section !== "equity" && section !== "income" && section !== "expenses") continue;
    const key = keyOf(fundKeyOf(row.line));
    const current = out.get(key) ?? { equityCents: 0, unclosedCents: 0, netAssetsCents: 0 };
    if (section === "equity") current.equityCents -= row.signed;
    else current.unclosedCents -= row.signed;
    current.netAssetsCents = current.equityCents + current.unclosedCents;
    out.set(key, current);
  }
  return out;
}

/* --------------------------------------------------------------- columns */

export type FundColumnMode = "class" | "fund";

export type FundColumn = { id: string; label: string; title: string; fundClass: FundClass };

export type FundStatementKind = "operations" | "position" | "changes" | "functional";

export type FundStatement = {
  kind: FundStatementKind;
  currency: string;
  currencies: string[];
  columns: FundColumn[];
  /** Column id of the Total column. */
  totalColumn: string;
  rows: BooksReportRow[];
  warnings: string[];
  postedLineCount: number;
};

export const FUND_TOTAL_COLUMN = "total";

type FundStatementInput = LedgerSetInput & {
  funds: FundInfo[];
  mode?: FundColumnMode;
  from: string;
  to: string;
};

/** Columns: the four kinds of fund, or Unrestricted plus each fund that has posted lines or is active. */
export function fundColumns(funds: FundInfo[], mode: FundColumnMode, usedKeys: Set<string> = new Set()): FundColumn[] {
  if (mode === "class") {
    return FUND_CLASSES.map((fundClass) => ({ id: `class:${fundClass}`, label: FUND_CLASS_LABELS[fundClass], title: `${FUND_CLASS_LABELS[fundClass]} funds`, fundClass }));
  }
  const order = (fund: FundInfo) => RESTRICTED_FUND_CLASSES.indexOf(fundClassOf(fund) as (typeof RESTRICTED_FUND_CLASSES)[number]);
  const shown = funds
    .filter((fund) => usedKeys.has(String(fund._id)) || (fund.status ?? "active") === "active")
    .sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
  return [
    { id: "fund:unrestricted", label: "Unrestricted", title: "Unrestricted fund", fundClass: "unrestricted" },
    ...shown.map((fund) => ({ id: `fund:${fund._id}`, label: fund.name, title: `${fund.name} (${FUND_CLASS_LABELS[fundClassOf(fund)].toLowerCase()})`, fundClass: fundClassOf(fund) })),
  ];
}

/** Which column index a fund key reports in. */
function columnIndexer(columns: FundColumn[], funds: FundInfo[], mode: FundColumnMode) {
  const fundById = new Map(funds.map((fund) => [String(fund._id), fund]));
  const index = new Map(columns.map((column, position) => [column.id, position]));
  return (fundKey: string) => {
    if (mode === "class") {
      const fund = fundKey === UNRESTRICTED_FUND ? null : fundById.get(fundKey) ?? { _id: fundKey, name: "Removed fund" };
      return index.get(`class:${fundClassOf(fund)}`) ?? 0;
    }
    return index.get(`fund:${fundKey}`) ?? -1;
  };
}

/** Columns as report periods, so the shared row builders key values by column id. */
function asPeriods(columns: Array<{ id: string; label: string }>, from: string, to: string): ReportPeriod[] {
  return columns.map((column) => ({ id: column.id, label: column.label, start: from, end: to, toDate: null, clipped: false }));
}

function prepare(input: FundStatementInput) {
  const mode = input.mode ?? "class";
  const set = ledgerSet({ ...input, filter: input.filter ?? null });
  const rows = set.filtered;
  const used = new Set(rows.map((row) => fundKeyOf(row.line)));
  let columns = fundColumns(input.funds, mode, used);
  // A line tagged to a fund no longer in the list gets its own column in "each fund" mode.
  if (mode === "fund") {
    const known = new Set(columns.map((column) => column.id));
    for (const key of used) {
      if (!known.has(`fund:${key}`)) columns = [...columns, { id: `fund:${key}`, label: "Removed fund", title: "A fund that is no longer in the fund list", fundClass: "externally_restricted" }];
    }
  }
  const columnOf = columnIndexer(columns, input.funds, mode);
  return { set, rows, columns, columnOf, periods: asPeriods(columns, input.from, input.to), size: columns.length };
}

function statement(kind: FundStatementKind, input: FundStatementInput, prepared: ReturnType<typeof prepare>, rows: BooksReportRow[], warnings: string[] = []): FundStatement {
  return {
    kind,
    currency: prepared.set.currency,
    currencies: reportCurrencies(input.accounts),
    columns: prepared.columns,
    totalColumn: FUND_TOTAL_COLUMN,
    rows,
    warnings: [...prepared.set.warnings, ...warnings],
    postedLineCount: lineCountOf(prepared.rows),
  };
}

const sameSection = (child: BooksAccount, parent: BooksAccount) => accountSection(child.accountType) === accountSection(parent.accountType);
const sum = (map: Map<string, Vector>, size: number) => [...map.values()].reduce(plus, zeros(size));
const total = (vector: Vector) => vector.reduce((acc, value) => acc + value, 0);

/** Revenue and expense movements per account and column between from and to, closing entries left out. */
function operatingMovements(prepared: ReturnType<typeof prepare>, from: string, to: string) {
  const revenue = new Map<string, Vector>();
  const expenses = new Map<string, Vector>();
  for (const row of prepared.rows) {
    if (row.entry.date < from || row.entry.date > to || isClosingEntry(row.entry)) continue;
    const section = accountSection(row.account.accountType);
    if (section !== "income" && section !== "expenses") continue;
    const column = prepared.columnOf(fundKeyOf(row.line));
    if (column < 0) continue;
    const map = section === "income" ? revenue : expenses;
    const id = String(row.account._id);
    const vector = map.get(id) ?? zeros(prepared.size);
    vector[column] += section === "income" ? -row.signed : row.signed;
    map.set(id, vector);
  }
  for (const map of [revenue, expenses]) for (const [id, vector] of map) if (isZero(vector)) map.delete(id);
  return { revenue, expenses };
}

/** Statement of operations with a column per fund (or kind of fund) and a Total column. */
export function buildOperationsByFund(input: FundStatementInput): FundStatement {
  const prepared = prepare(input);
  const { revenue, expenses } = operatingMovements(prepared, input.from, input.to);
  const { size, periods, set } = prepared;
  const totalRevenue = sum(revenue, size);
  const totalExpenses = sum(expenses, size);
  const net = minus(totalRevenue, totalExpenses);
  const options = { scope: "period" as const, withTotal: true };
  const rows: BooksReportRow[] = [
    ...sectionBlock("revenue", "Revenue", accountTree(revenue, set.accountById, size, sameSection), totalRevenue, periods, { ...options, favourable: "increase", emptyLabel: "No revenue posted" }),
    ...sectionBlock("expenses", "Expenses", accountTree(expenses, set.accountById, size, sameSection), totalExpenses, periods, { ...options, favourable: "decrease", emptyLabel: "No expenses posted" }),
    { id: "total:net", kind: "total", label: "Excess (deficiency) of revenues over expenses", calculated: true, favourable: "increase", note: "Total revenue less total expenses of each fund.", values: toValues(periods, net, total(net)), drilldown: false },
  ];
  return statement("operations", input, prepared, rows);
}

/**
 * Statement of financial position by fund as at `to`. Bank and other
 * balance-sheet lines usually carry no fund, so each fund's column is kept in
 * balance by a calculated "owed between funds" line: what the fund's net
 * assets and liabilities hold beyond the assets tagged to it. Across all
 * funds those lines add up to nothing.
 */
export function buildFinancialPositionByFund(input: FundStatementInput): FundStatement {
  const prepared = prepare(input);
  const { size, periods, set } = prepared;
  const groups = { current_assets: new Map<string, Vector>(), capital_assets: new Map<string, Vector>(), current_liabilities: new Map<string, Vector>(), long_term_liabilities: new Map<string, Vector>(), net_assets: new Map<string, Vector>() };
  let unclosed = zeros(size);
  for (const row of prepared.rows) {
    if (row.entry.date > input.to) continue;
    const column = prepared.columnOf(fundKeyOf(row.line));
    if (column < 0) continue;
    const group = balanceSheetGroup(row.account);
    if (!group) {
      unclosed[column] -= row.signed;
      continue;
    }
    const natural = group === "current_assets" || group === "capital_assets" ? row.signed : -row.signed;
    const id = String(row.account._id);
    const vector = groups[group].get(id) ?? zeros(size);
    vector[column] += natural;
    groups[group].set(id, vector);
  }
  for (const map of Object.values(groups)) for (const [id, vector] of map) if (isZero(vector)) map.delete(id);
  const sameGroup = (child: BooksAccount, parent: BooksAccount) => balanceSheetGroup(child) === balanceSheetGroup(parent);
  const tree = (map: Map<string, Vector>) => accountTree(map, set.accountById, size, sameGroup);
  const assets = plus(sum(groups.current_assets, size), sum(groups.capital_assets, size));
  const liabilities = plus(sum(groups.current_liabilities, size), sum(groups.long_term_liabilities, size));
  const netAssets = plus(sum(groups.net_assets, size), unclosed);
  const interfund = minus(plus(liabilities, netAssets), assets);
  const totalAssets = plus(assets, interfund);
  const balance = { scope: "balance" as const, withTotal: true };
  const assetRows: BooksReportRow[] = [
    ...treeRows("current_assets", tree(groups.current_assets), periods, { ...balance, favourable: "increase" }),
    ...treeRows("capital_assets", tree(groups.capital_assets), periods, { ...balance, favourable: "increase" }),
    {
      id: "assets:interfund",
      kind: "row",
      label: "Owed between funds",
      calculated: true,
      drilldown: false,
      note: "What each fund is owed by (or owes to) the other funds: its liabilities and net assets less the assets tagged to it. Across all funds this is zero.",
      values: toValues(periods, interfund, total(interfund)),
    },
  ];
  const liabilityRows = [
    ...treeRows("current_liabilities", tree(groups.current_liabilities), periods, { ...balance, favourable: "decrease" }),
    ...treeRows("long_term_liabilities", tree(groups.long_term_liabilities), periods, { ...balance, favourable: "decrease" }),
  ];
  const netAssetRows: BooksReportRow[] = [
    ...treeRows("net_assets", tree(groups.net_assets), periods, balance),
    { id: "net_assets:unclosed", kind: "row", label: "Excess of revenues over expenses, not yet closed", calculated: true, drilldown: false, note: "Revenue less expenses not yet closed to net assets.", values: toValues(periods, unclosed, total(unclosed)) },
  ];
  const rows: BooksReportRow[] = [
    { id: "section:assets", kind: "section", label: "Assets", children: assetRows },
    { id: "subtotal:assets", kind: "subtotal", label: "Total assets", favourable: "increase", values: toValues(periods, totalAssets, total(totalAssets)), drilldown: false },
    { id: "section:liabilities", kind: "section", label: "Liabilities", children: liabilityRows.length ? liabilityRows : [{ id: "liabilities:none", kind: "note", label: "No liabilities with posted lines" }] },
    { id: "subtotal:liabilities", kind: "subtotal", label: "Total liabilities", favourable: "decrease", values: toValues(periods, liabilities, total(liabilities)), drilldown: false },
    { id: "section:net_assets", kind: "section", label: "Net assets", children: netAssetRows },
    { id: "subtotal:net_assets", kind: "subtotal", label: "Total net assets", values: toValues(periods, netAssets, total(netAssets)), drilldown: false },
    { id: "total:liabilities_net_assets", kind: "total", label: "Total liabilities and net assets", values: toValues(periods, plus(liabilities, netAssets), total(plus(liabilities, netAssets))), drilldown: false },
  ];
  const warnings: string[] = [];
  if (total(interfund) !== 0) warnings.push("Assets do not equal liabilities and net assets across all funds. Review account types, opening balances and journal completeness.");
  return statement("position", input, prepared, rows, warnings);
}

/**
 * Statement of changes in net assets for from..to, per fund (or kind):
 * balance at the start, the excess of revenues over expenses, transfers
 * between funds, anything else posted straight to net assets, and the balance
 * at the end. Each column adds up by construction.
 */
export function buildChangesInNetAssets(input: FundStatementInput): FundStatement {
  const prepared = prepare(input);
  const { size, periods } = prepared;
  const before = addIsoDays(input.from, -1);
  const beginning = zeros(size);
  const ending = zeros(size);
  const excess = zeros(size);
  const transfers = zeros(size);
  for (const row of prepared.rows) {
    const column = prepared.columnOf(fundKeyOf(row.line));
    if (column < 0 || row.entry.date > input.to) continue;
    const section = accountSection(row.account.accountType);
    if (section !== "equity" && section !== "income" && section !== "expenses") continue;
    const natural = -row.signed;
    ending[column] += natural;
    if (row.entry.date <= before) {
      beginning[column] += natural;
      continue;
    }
    if (section === "equity") {
      if (String(row.entry.source ?? "") === INTERFUND_TRANSFER_SOURCE) transfers[column] += natural;
    } else if (!isClosingEntry(row.entry)) {
      excess[column] += natural;
    }
  }
  const other = minus(minus(minus(ending, beginning), excess), transfers);
  const values = (vector: Vector) => toValues(periods, vector, total(vector));
  const rows: BooksReportRow[] = [
    { id: "changes:beginning", kind: "subtotal", label: "Balance, beginning of period", values: values(beginning), drilldown: false },
    { id: "changes:excess", kind: "row", label: "Excess (deficiency) of revenues over expenses", favourable: "increase", values: values(excess), drilldown: false },
    { id: "changes:transfers", kind: "row", label: "Transfers between funds", note: "Approved transfers between funds. Across all funds they add up to zero.", values: values(transfers), drilldown: false },
    ...(isZero(other) ? [] : [{ id: "changes:other", kind: "row" as const, label: "Other changes posted directly to net assets", calculated: true, note: "Opening balances, corrections and other entries posted straight to net-asset accounts.", values: values(other), drilldown: false }]),
    { id: "changes:ending", kind: "total", label: "Balance, end of period", values: values(ending), drilldown: false },
  ];
  const warnings: string[] = [];
  if (total(transfers) !== 0) warnings.push("Transfers between funds don't add up to zero. Check entries posted as transfers outside the transfer register.");
  return statement("changes", input, prepared, rows, warnings);
}

/* ------------------------------------------------------- functional view */

export type ExpenseFunction = "program" | "administration" | "fundraising" | "unassigned";

export const EXPENSE_FUNCTION_LABELS: Record<ExpenseFunction, string> = {
  program: "Programs",
  administration: "Administration",
  fundraising: "Fundraising",
  unassigned: "Not assigned",
};

/** Which function a program code reads as: administration and fundraising by name, else a program. */
export function expenseFunctionOf(programCode: string | null | undefined): ExpenseFunction {
  const code = String(programCode ?? "").trim();
  if (!code || /^unallocated$/i.test(code)) return "unassigned";
  if (/fund[\s-]?rais/i.test(code)) return "fundraising";
  if (/^(admin|administration|administrative|management|management (and|&) general|general (and|&) admin(istration)?|g\s*&\s*a|governance|overhead)\b/i.test(code)) return "administration";
  return "program";
}

/**
 * Expenses by function for from..to: a column per program, then
 * administration, fundraising and expenses with no program, and a total.
 * Programs are the `programCode` on each expense line.
 */
export function buildFunctionalExpenses(input: LedgerSetInput & { from: string; to: string }): FundStatement {
  const set = ledgerSet({ ...input, filter: input.filter ?? null });
  const rows = set.filtered.filter((row) => accountSection(row.account.accountType) === "expenses" && row.entry.date >= input.from && row.entry.date <= input.to && !isClosingEntry(row.entry));
  const programs = [...new Set(rows.map((row) => String(row.line.programCode ?? "").trim()).filter((code) => expenseFunctionOf(code) === "program"))].sort((a, b) => a.localeCompare(b));
  const columns: FundColumn[] = [
    ...programs.map((code) => ({ id: `program:${code}`, label: code, title: `Program: ${code}`, fundClass: "unrestricted" as const })),
    { id: "function:administration", label: EXPENSE_FUNCTION_LABELS.administration, title: "Administration and general", fundClass: "unrestricted" },
    { id: "function:fundraising", label: EXPENSE_FUNCTION_LABELS.fundraising, title: "Fundraising", fundClass: "unrestricted" },
    { id: "function:unassigned", label: EXPENSE_FUNCTION_LABELS.unassigned, title: "Expenses with no program", fundClass: "unrestricted" },
  ];
  const index = new Map(columns.map((column, position) => [column.id, position]));
  const size = columns.length;
  const byAccount = new Map<string, Vector>();
  for (const row of rows) {
    const code = String(row.line.programCode ?? "").trim();
    const fn = expenseFunctionOf(code);
    const column = index.get(fn === "program" ? `program:${code}` : `function:${fn}`) ?? size - 1;
    const id = String(row.account._id);
    const vector = byAccount.get(id) ?? zeros(size);
    vector[column] += row.signed;
    byAccount.set(id, vector);
  }
  for (const [id, vector] of byAccount) if (isZero(vector)) byAccount.delete(id);
  const periods = asPeriods(columns, input.from, input.to);
  const totals = sum(byAccount, size);
  const tableRows: BooksReportRow[] = [
    ...sectionBlock("expenses", "Expenses", accountTree(byAccount, set.accountById, size, sameSection), totals, periods, { scope: "period", withTotal: true, favourable: "decrease", emptyLabel: "No expenses posted" }),
  ];
  const warnings: string[] = [];
  const unassigned = totals[size - 1] ?? 0;
  if (unassigned !== 0) warnings.push("Some expenses have no program, so they are not assigned to a function. Tag them with a program, or with a program named Administration or Fundraising.");
  return {
    kind: "functional",
    currency: set.currency,
    currencies: reportCurrencies(input.accounts),
    columns,
    totalColumn: FUND_TOTAL_COLUMN,
    rows: tableRows,
    warnings: [...set.warnings, ...warnings],
    postedLineCount: lineCountOf(rows),
  };
}

export function buildFundStatement(kind: FundStatementKind, input: FundStatementInput): FundStatement {
  if (kind === "operations") return buildOperationsByFund(input);
  if (kind === "position") return buildFinancialPositionByFund(input);
  if (kind === "changes") return buildChangesInNetAssets(input);
  return buildFunctionalExpenses(input);
}
