/**
 * Budget against actual: what was budgeted for a month, the year to date or
 * any range (from each line's monthly phasing, shared/budgetPhasing.ts), what
 * was posted to the books, and the difference in dollars and percent.
 *
 * Difference follows the app's convention: positive is favourable. Revenue
 * above budget and expenses under budget are positive; the percent is the
 * difference over the budget (blank when nothing was budgeted).
 *
 * A budget line compares with the ledger through its account: its own
 * `accountId`, else the chart account with the same name as its category.
 * Lines that match no account still show their budget, flagged. Budget lines
 * can be by program, fund or grant, and the report can be grouped by any of
 * them; the line filter (fund, program, grant) applies to budgets and actuals
 * alike. Pure TypeScript over the complete ledger snapshot.
 */
import { accountSection } from "./accountHierarchy";
import {
  UNALLOCATED_PROGRAM,
  accountTree,
  isFilterActive,
  ledgerSet,
  plus,
  reportCurrencies,
  treeRows,
  zeros,
  type BooksAccount,
  type BooksReportRow,
  type LedgerSetInput,
  type ReportLineFilter,
  type ReportPeriod,
  type Vector,
} from "./booksReports";
import { budgetFiscalYear, budgetForRange, type PhasedBudgetLine } from "./budgetPhasing";
import { isClosingEntry, UNRESTRICTED_FUND } from "./fundStatements";

export type BudgetLineRow = PhasedBudgetLine & {
  _id: string;
  fiscalYear: string;
  category: string;
  programCode?: string | null;
  accountId?: string | null;
  currency?: string | null;
  fundRestrictionId?: string | null;
  grantId?: string | null;
};

export type BudgetRange = { id: string; label: string; start: string; end: string };
export type BudgetGroupBy = "none" | "program" | "fund" | "grant";

export type BudgetCompareInput = LedgerSetInput & {
  budgets: BudgetLineRow[];
  fiscalYearEnd?: string | null;
  ranges: BudgetRange[];
  /** The fiscal year whose full budget and remaining amount are shown, if any. */
  annual?: { start: string; end: string; label: string } | null;
  groupBy?: BudgetGroupBy;
  /** Names for group headings (fund and grant ids). */
  names?: { funds?: Map<string, string>; grants?: Map<string, string> };
};

export type BudgetReportRow = BooksReportRow & {
  /** Difference over budget, by `${range}:pct` column id; null when nothing was budgeted. */
  ratios?: Record<string, number | null>;
  children?: BudgetReportRow[];
};

export type BudgetColumn = { id: string; label: string; title: string; range: string; measure: "actual" | "budget" | "diff" | "pct" | "annual" | "remaining" };

export type BudgetReport = {
  currency: string;
  currencies: string[];
  columns: BudgetColumn[];
  rows: BudgetReportRow[];
  warnings: string[];
  postedLineCount: number;
  budgetLineCount: number;
};

export const ANNUAL_RANGE = "annual";

/** Difference with positive meaning favourable. */
export function budgetDifference(kind: "revenue" | "expense", actualCents: number, budgetCents: number) {
  return kind === "revenue" ? actualCents - budgetCents : budgetCents - actualCents;
}

/** Difference as a share of the budget (0.1 = 10%), or null when nothing was budgeted. */
export function differenceRatio(differenceCents: number, budgetCents: number) {
  if (!budgetCents) return null;
  return differenceCents / Math.abs(budgetCents);
}

/** Whether a budget line belongs in a report narrowed by `filter`. Tags and counterparties don't apply to budgets. */
export function budgetMatchesFilter(line: BudgetLineRow, filter: ReportLineFilter | null | undefined) {
  const fund = filter?.fund;
  if (fund && fund !== "all") {
    if (fund === UNRESTRICTED_FUND ? Boolean(line.fundRestrictionId) : String(line.fundRestrictionId ?? "") !== fund) return false;
  }
  for (const dimension of filter?.dimensions ?? []) {
    if (!dimension.values.length) continue;
    if (dimension.kind === "programCode" && !dimension.values.includes(String(line.programCode ?? "").trim() || UNALLOCATED_PROGRAM)) return false;
    if (dimension.kind === "grant" && !(line.grantId && dimension.values.includes(String(line.grantId)))) return false;
  }
  return true;
}

function groupKey(groupBy: BudgetGroupBy, item: { programCode?: string | null; fundRestrictionId?: string | null; grantId?: string | null }) {
  if (groupBy === "program") return String(item.programCode ?? "").trim() || UNALLOCATED_PROGRAM;
  if (groupBy === "fund") return item.fundRestrictionId ? String(item.fundRestrictionId) : UNRESTRICTED_FUND;
  if (groupBy === "grant") return item.grantId ? String(item.grantId) : "";
  return "";
}

function groupLabel(groupBy: BudgetGroupBy, key: string, names: BudgetCompareInput["names"]) {
  if (groupBy === "program") return key === UNALLOCATED_PROGRAM ? "No program" : key;
  if (groupBy === "fund") return key === UNRESTRICTED_FUND ? "Unrestricted" : names?.funds?.get(key) ?? "Removed fund";
  if (groupBy === "grant") return key ? names?.grants?.get(key) ?? "Removed grant" : "No grant";
  return "";
}

/**
 * The columns: for each range Actual, Budget, Difference and Difference %,
 * then (with an annual year) the year's full budget and what is left of it
 * after the last range.
 */
export function budgetColumns(ranges: BudgetRange[], annual?: BudgetCompareInput["annual"]): BudgetColumn[] {
  const columns: BudgetColumn[] = [];
  for (const range of ranges) {
    const suffix = ranges.length > 1 ? ` (${range.label})` : "";
    columns.push(
      { id: `${range.id}:actual`, label: `Actual${suffix}`, title: `Actual, ${range.label}`, range: range.id, measure: "actual" },
      { id: `${range.id}:budget`, label: `Budget${suffix}`, title: `Budget, ${range.label}`, range: range.id, measure: "budget" },
      { id: `${range.id}:diff`, label: `Difference${suffix}`, title: `Difference, ${range.label} (positive is favourable)`, range: range.id, measure: "diff" },
      { id: `${range.id}:pct`, label: `Difference %${suffix}`, title: `Difference as a share of the budget, ${range.label}`, range: range.id, measure: "pct" },
    );
  }
  if (annual) {
    columns.push(
      { id: `${ANNUAL_RANGE}:budget`, label: `Budget ${annual.label}`, title: `Full-year budget, ${annual.label}`, range: ANNUAL_RANGE, measure: "annual" },
      { id: `${ANNUAL_RANGE}:remaining`, label: "Remaining", title: "Full-year budget less the actual of the last range", range: ANNUAL_RANGE, measure: "remaining" },
    );
  }
  return columns;
}

/** Vector slots: actual and budget per range, then the annual budget. */
function slots(ranges: BudgetRange[], annual: boolean) {
  const ids: string[] = [];
  for (const range of ranges) ids.push(`${range.id}:actual`, `${range.id}:budget`);
  if (annual) ids.push(`${ANNUAL_RANGE}:budget`);
  return ids;
}

/** Fill Difference, Difference % and Remaining from a row's actual and budget values, recursively. */
function withVariance(row: BooksReportRow, kind: "revenue" | "expense", ranges: BudgetRange[], annual: boolean): BudgetReportRow {
  const children = row.children?.map((child) => withVariance(child, kind, ranges, annual));
  if (!row.values) return { ...row, children };
  const values = { ...row.values };
  const ratios: Record<string, number | null> = {};
  for (const range of ranges) {
    const actual = values[`${range.id}:actual`] ?? 0;
    const budget = values[`${range.id}:budget`] ?? 0;
    const diff = budgetDifference(kind, actual, budget);
    values[`${range.id}:diff`] = diff || 0;
    ratios[`${range.id}:pct`] = differenceRatio(diff, budget);
  }
  if (annual) {
    const last = ranges[ranges.length - 1];
    values[`${ANNUAL_RANGE}:remaining`] = ((values[`${ANNUAL_RANGE}:budget`] ?? 0) - (last ? values[`${last.id}:actual`] ?? 0 : 0)) || 0;
  }
  return { ...row, values, ratios, children };
}

type Bucket = { accounts: Map<string, Vector>; unlinked: Array<{ line: BudgetLineRow; vector: Vector }> };

export function buildBudgetVsActual(input: BudgetCompareInput): BudgetReport {
  const groupBy = input.groupBy ?? "none";
  const set = ledgerSet(input);
  const annual = Boolean(input.annual);
  const slotIds = slots(input.ranges, annual);
  const size = slotIds.length;
  const slotIndex = new Map(slotIds.map((id, index) => [id, index]));
  const periods: ReportPeriod[] = slotIds.map((id) => ({ id, label: id, start: "", end: "", toDate: null, clipped: false }));
  const warnings: string[] = [];
  const sections = { revenue: new Map<string, Bucket>(), expense: new Map<string, Bucket>() };
  const bucket = (kind: "revenue" | "expense", key: string) => {
    let found = sections[kind].get(key);
    if (!found) {
      found = { accounts: new Map(), unlinked: [] };
      sections[kind].set(key, found);
    }
    return found;
  };
  const add = (map: Map<string, Vector>, accountId: string, slot: number, cents: number) => {
    const vector = map.get(accountId) ?? zeros(size);
    vector[slot] += cents;
    map.set(accountId, vector);
  };
  const kindOf = (account: BooksAccount | undefined): "revenue" | "expense" | null => {
    const section = accountSection(account?.accountType);
    return section === "income" ? "revenue" : section === "expenses" ? "expense" : null;
  };

  // Actuals: revenue and expense lines in each range (closing entries left out).
  let posted = 0;
  for (const row of set.filtered) {
    const kind = kindOf(row.account);
    if (!kind || isClosingEntry(row.entry)) continue;
    const natural = kind === "revenue" ? -row.signed : row.signed;
    let counted = false;
    input.ranges.forEach((range) => {
      if (row.entry.date < range.start || row.entry.date > range.end) return;
      add(bucket(kind, groupKey(groupBy, row.line)).accounts, String(row.account._id), slotIndex.get(`${range.id}:actual`)!, natural);
      counted = true;
    });
    if (counted) posted += row.line.standsFor ?? 1;
  }

  // Budgets: each line's share of every range, from its fiscal year's phasing.
  const byName = new Map<string, BooksAccount>();
  for (const account of input.accounts) {
    if (kindOf(account)) byName.set(account.name.trim().toLowerCase(), account);
  }
  const accountById = set.accountById;
  let budgetLineCount = 0;
  const badYears = new Set<string>();
  for (const line of input.budgets) {
    if (!budgetMatchesFilter(line, input.filter)) continue;
    if ((line.currency ?? set.currency) !== set.currency) continue;
    const window = budgetFiscalYear(line.fiscalYear, input.fiscalYearEnd);
    if (!window) {
      badYears.add(line.fiscalYear);
      continue;
    }
    const account = line.accountId ? accountById.get(String(line.accountId)) : byName.get(String(line.category ?? "").trim().toLowerCase());
    const kind = kindOf(account) ?? "expense";
    const vector = zeros(size);
    for (const range of input.ranges) vector[slotIndex.get(`${range.id}:budget`)!] += budgetForRange(line, window, range.start, range.end);
    if (input.annual && input.annual.start <= window.end && input.annual.end >= window.start) {
      vector[slotIndex.get(`${ANNUAL_RANGE}:budget`)!] += budgetForRange(line, window, input.annual.start, input.annual.end);
    }
    if (vector.every((value) => value === 0)) continue;
    budgetLineCount += 1;
    const target = bucket(kind, groupKey(groupBy, line));
    if (account && kindOf(account)) {
      const existing = target.accounts.get(String(account._id)) ?? zeros(size);
      target.accounts.set(String(account._id), plus(existing, vector));
    } else {
      target.unlinked.push({ line, vector });
    }
  }
  if (badYears.size) warnings.push(`Budget years ${[...badYears].join(", ")} aren't recognised. Label budgets with the year the fiscal year ends, such as 2026.`);
  if (isFilterActive(input.filter) && (input.filter?.dimensions ?? []).some((dimension) => dimension.values.length && (dimension.kind === "tag" || dimension.kind === "counterparty"))) {
    warnings.push("Budgets don't carry tags or counterparties, so budget figures are not narrowed by those filters.");
  }

  const sameSection = (child: BooksAccount, parent: BooksAccount) => accountSection(child.accountType) === accountSection(parent.accountType);
  const sumVectors = (vectors: Vector[]) => vectors.reduce(plus, zeros(size));
  const valuesOf = (vector: Vector) => Object.fromEntries(slotIds.map((id, index) => [id, vector[index] || 0]));
  const bucketRows = (prefix: string, kind: "revenue" | "expense", found: Bucket): BooksReportRow[] => {
    const nodes = accountTree(found.accounts, accountById, size, sameSection);
    const accountRows = treeRows(prefix, nodes, periods, { scope: "period", favourable: kind === "revenue" ? "increase" : "decrease", withTotal: false });
    const unlinked: BooksReportRow[] = found.unlinked.map(({ line, vector }) => ({
      id: `${prefix}:budget:${line._id}`,
      kind: "row",
      label: line.category,
      note: "Budget not linked to an account, so no actual is shown. Link it to an account on the Budgets page.",
      favourable: kind === "revenue" ? "increase" : "decrease",
      drilldown: false,
      values: valuesOf(vector),
    }));
    return [...accountRows, ...unlinked];
  };
  const bucketTotal = (found: Bucket) => sumVectors([...found.accounts.values(), ...found.unlinked.map((item) => item.vector)]);

  const rows: BudgetReportRow[] = [];
  const totals: Record<"revenue" | "expense", Vector> = { revenue: zeros(size), expense: zeros(size) };
  for (const kind of ["revenue", "expense"] as const) {
    const label = kind === "revenue" ? "Revenue" : "Expenses";
    const groups = [...sections[kind].entries()].sort((a, b) => groupLabel(groupBy, a[0], input.names).localeCompare(groupLabel(groupBy, b[0], input.names)));
    const children: BooksReportRow[] = [];
    for (const [key, found] of groups) {
      const groupTotal = bucketTotal(found);
      totals[kind] = plus(totals[kind], groupTotal);
      const prefix = `${kind}:${key || "none"}`;
      if (groupBy === "none") children.push(...bucketRows(prefix, kind, found));
      else children.push({ id: `group:${prefix}`, kind: "row", label: groupLabel(groupBy, key, input.names), favourable: kind === "revenue" ? "increase" : "decrease", drilldown: false, values: valuesOf(groupTotal), children: bucketRows(prefix, kind, found) });
    }
    rows.push(withVariance({ id: `section:${kind}`, kind: "section", label, children: children.length ? children : [{ id: `${kind}:none`, kind: "note", label: kind === "revenue" ? "No revenue budgeted or posted" : "No expenses budgeted or posted" }] }, kind, input.ranges, annual));
    rows.push(withVariance({ id: `subtotal:${kind}`, kind: "subtotal", label: `Total ${label.toLowerCase()}`, favourable: kind === "revenue" ? "increase" : "decrease", drilldown: false, values: valuesOf(totals[kind]) }, kind, input.ranges, annual));
  }
  const net = totals.revenue.map((value, index) => value - totals.expense[index]);
  rows.push(withVariance({ id: "total:net", kind: "total", label: "Excess (deficiency) of revenues over expenses", calculated: true, favourable: "increase", drilldown: false, values: valuesOf(net) }, "revenue", input.ranges, annual));

  return {
    currency: set.currency,
    currencies: reportCurrencies(input.accounts),
    columns: budgetColumns(input.ranges, input.annual),
    rows,
    warnings: [...set.warnings, ...warnings],
    postedLineCount: posted,
    budgetLineCount,
  };
}
