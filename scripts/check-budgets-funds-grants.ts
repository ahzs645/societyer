// Budgets, funds and grants gate (docs/finance/budgets-funds-grants.md), on
// synthetic data with no live backend:
//  - monthly phasing (even, pattern, month by month) and budget for any range;
//  - budget against actual: difference in dollars and percent, filters, groups;
//  - statements by fund: operations, financial position (each column balances),
//    changes in net assets (each column adds up), expenses by function;
//  - the deferral method: release, reversal, cap at money received, and the
//    reviewed post / undo flow through the portable handlers;
//  - transfers between funds: approval required, posted, voided;
//  - the Canada Summer Jobs claim.

import assert from "node:assert/strict";
import { MemoryDb, PortableRuntime, definePortableMutation, definePortableQuery, makeCapabilities } from "../shared/portable/index";
import type { PortableMutationCtx, PortableQueryCtx } from "../shared/portable/ctx";
import { budgetFiscalYear, budgetForRange, budgetFiscalYearLabelFor, budgetMonths, phaseByPattern, phaseEvenly, rephaseForNewTotal, resolvePhasing } from "../shared/budgetPhasing";
import { budgetDifference, buildBudgetVsActual, differenceRatio, type BudgetLineRow, type BudgetReportRow } from "../shared/budgetVsActual";
import { buildChangesInNetAssets, buildFinancialPositionByFund, buildFunctionalExpenses, buildOperationsByFund, expenseFunctionOf, fundClassOf, netAssetsByFund, type FundInfo } from "../shared/fundStatements";
import { buildCsjClaim, buildGrantBudgetReport, deferralJournalLines, deferralPosition, weeksBetween, type GrantLine } from "../shared/grantFinance";
import type { BooksAccount, BooksEntry, BooksLine, BooksReportRow } from "../shared/booksReports";
import { upsertJournalEntryPortable } from "../shared/functions/accounting";
import {
  approveInterfundTransferPortable,
  grantOverviewPortable,
  postGrantDeferralPortable,
  postInterfundTransferPortable,
  saveGrantBudgetLinesPortable,
  saveGrantDeferralSettingsPortable,
  saveInterfundTransferPortable,
  undoGrantDeferralPortable,
  voidInterfundTransferPortable,
} from "../shared/functions/fundAccounting";
import { portableTestPrincipal, seedPortableTestMembership } from "./portable-test-fixture";

let passed = 0;
function check(label: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`✓ ${label}`);
}
async function checkAsync(label: string, fn: () => Promise<void>) {
  await fn();
  passed += 1;
  console.log(`✓ ${label}`);
}
const sum = (values: number[]) => values.reduce((acc, value) => acc + value, 0);

/* ----------------------------------------------------------------- phasing */

check("even phasing splits to the cent and adds back to the annual amount", () => {
  const months = phaseEvenly(1_000_001);
  assert.equal(months.length, 12);
  assert.equal(sum(months), 1_000_001);
  assert.ok(Math.max(...months) - Math.min(...months) <= 1);
  assert.deepEqual(phaseEvenly(1200), Array(12).fill(100));
});

check("a pattern spreads by weight with no rounding drift", () => {
  const weights = [1, 1, 1, 1, 2, 3, 3, 2, 1, 1, 1, 1];
  const months = phaseByPattern(1_800_000, weights);
  assert.equal(sum(months), 1_800_000);
  assert.equal(months[5], 300_000);
  assert.equal(months[0], 100_000);
  assert.equal(sum(phaseByPattern(1001, [1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0])), 1001);
  assert.throws(() => phaseByPattern(100, Array(12).fill(0)), /at least one month/);
  assert.throws(() => phaseByPattern(100, [1, 2]), /12 months/);
});

check("month-by-month entry makes the annual amount their sum", () => {
  const resolved = resolvePhasing({ phasing: "monthly", plannedCents: 0, monthlyCents: [100, 200, 300, 0, 0, 0, 0, 0, 0, 0, 0, 400] });
  assert.equal(resolved.plannedCents, 1000);
  assert.deepEqual(budgetMonths({ plannedCents: 1000, phasing: "monthly", monthlyCents: resolved.monthlyCents }), [100, 200, 300, 0, 0, 0, 0, 0, 0, 0, 0, 400]);
  assert.throws(() => resolvePhasing({ phasing: "monthly", plannedCents: 0, monthlyCents: [1, 2] }), /each of the 12 months/);
  const even = resolvePhasing({ plannedCents: 1200 });
  assert.equal(even.phasing, "even");
  assert.equal(even.monthlyCents, undefined);
});

check("a new annual amount keeps a pattern's or typed months' shape", () => {
  const pattern = { plannedCents: 1200, phasing: "pattern", phasingWeights: [0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0] };
  assert.deepEqual(rephaseForNewTotal(pattern, 2000).monthlyCents, [0, 0, 0, 0, 0, 1000, 1000, 0, 0, 0, 0, 0]);
  const typed = { plannedCents: 300, phasing: "monthly", monthlyCents: [100, 200, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
  assert.deepEqual(rephaseForNewTotal(typed, 600).monthlyCents, [200, 400, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(rephaseForNewTotal({ plannedCents: 1200 }, 2400).monthlyCents, undefined);
});

check("fiscal-year labels resolve to their dates for a March 31 year end", () => {
  const fy = budgetFiscalYear("2026", "03-31")!;
  assert.equal(fy.start, "2025-04-01");
  assert.equal(fy.end, "2026-03-31");
  assert.equal(budgetFiscalYear("2025-2026", "03-31")!.end, "2026-03-31");
  assert.equal(budgetFiscalYear("FY2025-26", "03-31")!.start, "2025-04-01");
  assert.equal(budgetFiscalYear("2026")!.start, "2026-01-01");
  assert.equal(budgetFiscalYear("next year"), null);
  assert.equal(budgetFiscalYearLabelFor("2025-06-15", "03-31"), "2026");
  assert.equal(budgetFiscalYearLabelFor("2026-02-01", "03-31"), "2026");
  assert.equal(budgetFiscalYearLabelFor("2026-04-01", "03-31"), "2027");
});

check("budget for a month, the year to date and a custom range", () => {
  const fy = budgetFiscalYear("2026", "03-31")!;
  const line = { plannedCents: 120_000, phasing: "pattern", phasingWeights: [2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0] };
  const months = budgetMonths(line);
  assert.equal(sum(months), 120_000);
  assert.equal(budgetForRange(line, fy, "2025-04-01", "2025-04-30"), months[0]);
  assert.equal(budgetForRange(line, fy, "2025-04-01", "2025-06-30"), months[0] + months[1] + months[2]);
  assert.equal(budgetForRange(line, fy, "2025-04-01", "2026-03-31"), 120_000);
  // Half of June (15 of 30 days).
  assert.equal(budgetForRange(line, fy, "2025-06-01", "2025-06-15"), Math.round(months[2] / 2));
  assert.equal(budgetForRange(line, fy, "2024-01-01", "2024-12-31"), 0);
});

/* -------------------------------------------------- the synthetic ledger */

const accounts: BooksAccount[] = [
  { _id: "cash", code: "1000", name: "Chequing", accountType: "Bank", currency: "CAD" },
  { _id: "deferred", code: "2100", name: "Deferred contributions", accountType: "Liability", subtype: "deferred_revenue", currency: "CAD" },
  { _id: "na", code: "3000", name: "Unrestricted net assets", accountType: "Equity", subtype: "net_assets", currency: "CAD" },
  { _id: "rna", code: "3100", name: "Restricted net assets", accountType: "Equity", subtype: "restricted_net_assets", currency: "CAD" },
  { _id: "donations", code: "4000", name: "Donations", accountType: "Income", currency: "CAD" },
  { _id: "grants", code: "4100", name: "Grant revenue", accountType: "Income", currency: "CAD" },
  { _id: "supplies", code: "5000", name: "Program supplies", accountType: "Expense", currency: "CAD" },
  { _id: "wages", code: "5100", name: "Wages", accountType: "Expense", currency: "CAD" },
  { _id: "rent", code: "5200", name: "Rent", accountType: "Expense", currency: "CAD" },
];
const funds: FundInfo[] = [
  { _id: "building", name: "Building reserve", fundClass: "internally_restricted", status: "active" },
  { _id: "youth", name: "Youth grant", fundClass: "externally_restricted", status: "active", linkedGrantId: "grant1" },
  { _id: "legacy", name: "Legacy endowment", fundClass: "endowment", status: "active" },
];
const entries: BooksEntry[] = [];
const lines: BooksLine[] = [];
function post(date: string, source: string, rows: Array<[string, "debit" | "credit", number, Partial<BooksLine>?]>) {
  const id = `e${entries.length + 1}`;
  entries.push({ _id: id, date, status: "posted", source });
  rows.forEach(([accountId, side, amountCents, extra], index) => lines.push({ _id: `${id}:${index}`, journalEntryId: id, accountId, side, amountCents, ...(extra ?? {}) }));
}
post("2025-03-31", "opening_balance", [["cash", "debit", 50_000], ["na", "credit", 30_000], ["rna", "credit", 20_000, { fundRestrictionId: "legacy" }]]);
post("2025-04-10", "manual", [["cash", "debit", 12_000], ["donations", "credit", 12_000, { programCode: "Youth" }]]);
post("2025-04-15", "manual", [["supplies", "debit", 3_000, { programCode: "Youth" }], ["cash", "credit", 3_000]]);
post("2025-05-01", "manual", [["cash", "debit", 10_000], ["grants", "credit", 10_000, { fundRestrictionId: "youth", grantId: "grant1" }]]);
post("2025-05-20", "manual", [["wages", "debit", 4_000, { fundRestrictionId: "youth", grantId: "grant1", programCode: "Youth" }], ["cash", "credit", 4_000]]);
post("2025-06-05", "manual", [["rent", "debit", 2_000, { programCode: "Administration" }], ["cash", "credit", 2_000]]);
post("2025-06-06", "manual", [["supplies", "debit", 500, { programCode: "Fundraising gala" }], ["cash", "credit", 500]]);
post("2025-06-30", "interfund_transfer", [["na", "debit", 5_000], ["rna", "credit", 5_000, { fundRestrictionId: "building" }]]);
// A closing entry (posted by the year-end close) never counts as the period's revenue.
post("2025-06-30", "year_end_close", [["donations", "debit", 1_000], ["na", "credit", 1_000]]);
post("2025-07-01", "manual", [["cash", "debit", 99_999], ["donations", "credit", 99_999]]);
const ledger = { accounts, entries, lines, basis: "accrual" as const, currency: "CAD" };

/* ------------------------------------------------------ budget vs actual */

const budgets: BudgetLineRow[] = [
  { _id: "b1", fiscalYear: "2026", category: "Donations", plannedCents: 120_000, accountId: "donations", programCode: "Youth" },
  { _id: "b2", fiscalYear: "2026", category: "Program supplies", plannedCents: 24_000, phasing: "monthly", monthlyCents: [2_000, 2_000, 2_000, 2_000, 2_000, 2_000, 2_000, 2_000, 2_000, 2_000, 2_000, 2_000] },
  { _id: "b3", fiscalYear: "2026", category: "Wages", plannedCents: 36_000, accountId: "wages", fundRestrictionId: "youth", grantId: "grant1", programCode: "Youth" },
  { _id: "b4", fiscalYear: "2026", category: "Travel", plannedCents: 12_000 },
];
function find(rows: BudgetReportRow[], predicate: (row: BudgetReportRow) => boolean): BudgetReportRow | undefined {
  for (const row of rows) {
    if (predicate(row)) return row;
    const child = row.children ? find(row.children, predicate) : undefined;
    if (child) return child;
  }
  return undefined;
}

check("difference is positive when favourable and the percent is over the budget", () => {
  assert.equal(budgetDifference("revenue", 12_000, 10_000), 2_000);
  assert.equal(budgetDifference("expense", 12_000, 10_000), -2_000);
  assert.equal(differenceRatio(-2_000, 10_000), -0.2);
  assert.equal(differenceRatio(500, 0), null);
});

check("budget against actual for April, the year to date and the full year", () => {
  const report = buildBudgetVsActual({
    ...ledger,
    budgets,
    fiscalYearEnd: "03-31",
    ranges: [{ id: "month", label: "Apr 2025", start: "2025-04-01", end: "2025-04-30" }, { id: "ytd", label: "Year to date", start: "2025-04-01", end: "2025-06-30" }],
    annual: { start: "2025-04-01", end: "2026-03-31", label: "FY 2026" },
  });
  const donations = find(report.rows, (row) => row.id.endsWith(":donations"))!;
  assert.equal(donations.values!["month:actual"], 12_000);
  assert.equal(donations.values!["month:budget"], 10_000);
  assert.equal(donations.values!["month:diff"], 2_000);
  assert.equal(donations.ratios!["month:pct"], 0.2);
  // The closing entry is left out; July is after the range.
  assert.equal(donations.values!["ytd:actual"], 12_000);
  assert.equal(donations.values!["annual:budget"], 120_000);
  assert.equal(donations.values!["annual:remaining"], 108_000);
  // "Program supplies" matched by name: 3,500 spent vs 6,000 budget is 2,500 favourable.
  const supplies = find(report.rows, (row) => row.id.endsWith(":supplies"))!;
  assert.equal(supplies.values!["ytd:actual"], 3_500);
  assert.equal(supplies.values!["ytd:budget"], 6_000);
  assert.equal(supplies.values!["ytd:diff"], 2_500);
  const travel = find(report.rows, (row) => row.id.endsWith(":budget:b4"))!;
  assert.match(String(travel.note), /not linked to an account/);
  assert.equal(travel.values!["ytd:budget"], 3_000);
  const net = report.rows.find((row) => row.id === "total:net")!;
  const revenueYtd = 12_000 + 10_000;
  const expenseYtd = 3_000 + 4_000 + 2_000 + 500;
  assert.equal(net.values!["ytd:actual"], revenueYtd - expenseYtd);
  const budgetNet = 30_000 - (6_000 + 9_000 + 3_000);
  assert.equal(net.values!["ytd:budget"], budgetNet);
  assert.equal(net.values!["ytd:diff"], revenueYtd - expenseYtd - budgetNet);
});

check("a fund filter narrows budgets and actuals alike, and grouping by program nests accounts", () => {
  const youth = buildBudgetVsActual({ ...ledger, filter: { fund: "youth" }, budgets, fiscalYearEnd: "03-31", ranges: [{ id: "ytd", label: "YTD", start: "2025-04-01", end: "2025-06-30" }] });
  const wages = find(youth.rows, (row) => row.id.endsWith(":wages"))!;
  assert.equal(wages.values!["ytd:actual"], 4_000);
  assert.equal(wages.values!["ytd:budget"], 9_000);
  assert.equal(find(youth.rows, (row) => row.id.endsWith(":donations")), undefined);
  const grouped = buildBudgetVsActual({ ...ledger, budgets, groupBy: "program", fiscalYearEnd: "03-31", ranges: [{ id: "ytd", label: "YTD", start: "2025-04-01", end: "2025-06-30" }] });
  const youthGroup = find(grouped.rows, (row) => row.id === "group:expense:Youth")!;
  assert.equal(youthGroup.values!["ytd:actual"], 3_000 + 4_000);
  assert.equal(youthGroup.values!["ytd:budget"], 9_000);
});

/* ------------------------------------------------------ statements by fund */

const byId = (rows: BooksReportRow[], id: string): BooksReportRow | undefined => {
  for (const row of rows) {
    if (row.id === id) return row;
    const child = row.children ? byId(row.children, id) : undefined;
    if (child) return child;
  }
  return undefined;
};

check("funds without a kind read as externally restricted; no fund is unrestricted", () => {
  assert.equal(fundClassOf(null), "unrestricted");
  assert.equal(fundClassOf({ _id: "x", name: "X" }), "externally_restricted");
  assert.equal(fundClassOf({ _id: "x", name: "X", fundClass: "endowment" }), "endowment");
});

check("statement of operations by kind of fund, closing entries left out", () => {
  const report = buildOperationsByFund({ ...ledger, funds, mode: "class", from: "2025-04-01", to: "2025-06-30" });
  assert.deepEqual(report.columns.map((column) => column.id), ["class:unrestricted", "class:internally_restricted", "class:externally_restricted", "class:endowment"]);
  const net = byId(report.rows, "total:net")!.values!;
  assert.equal(net["class:unrestricted"], 12_000 - 3_000 - 2_000 - 500);
  assert.equal(net["class:externally_restricted"], 10_000 - 4_000);
  assert.equal(net["class:endowment"], 0);
  assert.equal(net.total, 12_500);
});

check("financial position by fund: every column balances and owed-between-funds nets to zero", () => {
  const report = buildFinancialPositionByFund({ ...ledger, funds, mode: "fund", from: "2025-04-01", to: "2025-06-30" });
  const assets = byId(report.rows, "subtotal:assets")!.values!;
  const right = byId(report.rows, "total:liabilities_net_assets")!.values!;
  for (const column of report.columns) assert.equal(assets[column.id], right[column.id], column.label);
  assert.equal(assets.total, 50_000 + 12_000 - 3_000 + 10_000 - 4_000 - 2_000 - 500);
  assert.equal(byId(report.rows, "assets:interfund")!.values!.total, 0);
  assert.equal(report.warnings.length, 0);
  assert.equal(byId(report.rows, "subtotal:net_assets")!.values!["fund:building"], 5_000);
});

check("changes in net assets add up in every column and show the transfer", () => {
  const report = buildChangesInNetAssets({ ...ledger, funds, mode: "class", from: "2025-04-01", to: "2025-06-30" });
  const get = (id: string) => byId(report.rows, id)?.values ?? {};
  for (const column of [...report.columns.map((c) => c.id), "total"]) {
    const total = (get("changes:beginning")[column] ?? 0) + (get("changes:excess")[column] ?? 0) + (get("changes:transfers")[column] ?? 0) + (get("changes:other")[column] ?? 0);
    assert.equal(total, get("changes:ending")[column], column);
  }
  assert.equal(get("changes:beginning")["class:endowment"], 20_000);
  assert.equal(get("changes:transfers")["class:unrestricted"], -5_000);
  assert.equal(get("changes:transfers")["class:internally_restricted"], 5_000);
  assert.equal(get("changes:transfers").total, 0);
  assert.equal(get("changes:excess").total, 12_500);
  assert.equal(get("changes:ending").total, 50_000 + 12_500);
});

check("net assets by fund are the one helper the year-end close shares", () => {
  const balances = netAssetsByFund({ ...ledger, asOf: "2025-06-30" });
  assert.equal(balances.get("legacy")?.netAssetsCents, 20_000);
  assert.equal(balances.get("building")?.netAssetsCents, 5_000);
  assert.equal(balances.get("youth")?.unclosedCents, 6_000);
  const total = [...balances.values()].reduce((acc, row) => acc + row.netAssetsCents, 0);
  assert.equal(total, 62_500);
});

check("expenses by function: programs, administration, fundraising", () => {
  assert.equal(expenseFunctionOf("Administration"), "administration");
  assert.equal(expenseFunctionOf("Fundraising gala"), "fundraising");
  assert.equal(expenseFunctionOf(""), "unassigned");
  assert.equal(expenseFunctionOf("Youth"), "program");
  const report = buildFunctionalExpenses({ ...ledger, from: "2025-04-01", to: "2025-06-30" });
  const totals = byId(report.rows, "subtotal:expenses")!.values!;
  assert.equal(totals["program:Youth"], 7_000);
  assert.equal(totals["function:administration"], 2_000);
  assert.equal(totals["function:fundraising"], 500);
  assert.equal(totals.total, 9_500);
});

/* ------------------------------------------------------------- deferral */

const grantAccounts = accounts.map((account) => ({ ...account, code: account.code ?? null }));
function grantLine(id: string, date: string, accountId: string, side: "debit" | "credit", amountCents: number): GrantLine {
  return { _id: id, journalEntryId: id, accountId, side, amountCents, date, grantId: "g" };
}

check("money received into deferred contributions is released as eligible spending happens", () => {
  const received = [grantLine("r", "2025-05-01", "deferred", "credit", 10_000), grantLine("w", "2025-05-20", "wages", "debit", 4_000)];
  const position = deferralPosition({ accounts: grantAccounts, lines: received, deferredAccountId: "deferred", throughDate: "2025-06-30" });
  assert.equal(position.receivedCents, 10_000);
  assert.equal(position.eligibleSpentCents, 4_000);
  assert.equal(position.adjustmentCents, 4_000);
  assert.equal(position.deferredBalanceAfterCents, 6_000);
  const journal = deferralJournalLines({ adjustmentCents: 4_000, deferredAccountId: "deferred", revenueAccountId: "grants", grantId: "g", description: "Release" });
  assert.deepEqual(journal.map((line) => [line.accountId, line.side, line.amountCents]), [["deferred", "debit", 4_000], ["grants", "credit", 4_000]]);
  // Before the spending date nothing is due.
  assert.equal(deferralPosition({ accounts: grantAccounts, lines: received, deferredAccountId: "deferred", throughDate: "2025-05-10" }).adjustmentCents, 0);
});

check("money booked straight to revenue ahead of spending moves back to deferred", () => {
  const position = deferralPosition({ accounts: grantAccounts, lines: [grantLine("r", "2025-05-01", "grants", "credit", 10_000), grantLine("w", "2025-05-20", "wages", "debit", 2_500)], deferredAccountId: "deferred", throughDate: "2025-06-30" });
  assert.equal(position.recognizedCents, 10_000);
  assert.equal(position.adjustmentCents, -7_500);
  assert.equal(position.deferredBalanceAfterCents, 7_500);
  const journal = deferralJournalLines({ adjustmentCents: -7_500, deferredAccountId: "deferred", revenueAccountId: "grants", grantId: "g", description: "Return" });
  assert.deepEqual(journal.map((line) => [line.accountId, line.side]), [["grants", "debit"], ["deferred", "credit"]]);
});

check("revenue stops at the money received, and ineligible lines are never released", () => {
  const over = deferralPosition({ accounts: grantAccounts, lines: [grantLine("r", "2025-05-01", "deferred", "credit", 3_000), grantLine("w", "2025-05-20", "wages", "debit", 5_000)], deferredAccountId: "deferred", throughDate: "2025-06-30" });
  assert.equal(over.adjustmentCents, 3_000);
  assert.ok(over.notes.some((note) => /stops at what was received/.test(note)));
  const budgetLines = [{ _id: "l1", label: "Wages", budgetCents: 5_000, accountIds: ["wages"] }, { _id: "l2", label: "Rent", budgetCents: 1_000, accountIds: ["rent"], eligible: false }];
  const mixed = deferralPosition({ accounts: grantAccounts, budgetLines, lines: [grantLine("r", "2025-05-01", "deferred", "credit", 10_000), grantLine("w", "2025-05-20", "wages", "debit", 2_000), grantLine("x", "2025-05-21", "rent", "debit", 1_000)], deferredAccountId: "deferred", throughDate: "2025-06-30" });
  assert.equal(mixed.eligibleSpentCents, 2_000);
  assert.equal(mixed.adjustmentCents, 2_000);
});

check("grant budget against spending, with the transactions behind each line", () => {
  const report = buildGrantBudgetReport({
    accounts: grantAccounts,
    budgetLines: [{ _id: "l1", label: "Wages", budgetCents: 5_000, accountIds: ["wages"] }, { _id: "l2", label: "Supplies", budgetCents: 1_000, accountIds: ["supplies"] }],
    lines: [grantLine("r", "2025-05-01", "deferred", "credit", 10_000), grantLine("w", "2025-05-20", "wages", "debit", 2_000), grantLine("x", "2025-05-21", "rent", "debit", 300)],
  });
  const wagesLine = report.lines.find((line) => line.label === "Wages")!;
  assert.equal(wagesLine.spentCents, 2_000);
  assert.equal(wagesLine.remainingCents, 3_000);
  assert.equal(wagesLine.usedRatio, 0.4);
  assert.equal(wagesLine.transactions.length, 1);
  assert.equal(report.lines.find((line) => line.label === "Supplies")!.spentCents, 0);
  assert.equal(report.unbudgeted.spentCents, 300);
  assert.deepEqual(report.totals, { budgetCents: 6_000, spentCents: 2_300, remainingCents: 3_700 });
  assert.equal(report.receivedCents, 10_000);
});

/* ------------------------------------------------------- Canada Summer Jobs */

check("the Canada Summer Jobs worksheet caps wage estimates and flags partial payroll periods", () => {
  assert.equal(weeksBetween("2025-07-02", "2025-08-26"), 8);
  const claim = buildCsjClaim({
    grantStart: "2025-07-01",
    grantEnd: "2025-08-31",
    awardCents: 900_000,
    participants: [{
      linkId: "p1", employeeName: "Sam Summer", startDate: "2025-07-02", endDate: "2025-08-26", fundedHoursPerWeek: 30, fundedHourlyWageCents: 1_785,
      statements: [
        { periodStart: "2025-07-01", periodEnd: "2025-07-15", payDate: "2025-07-18", status: "finalized", grossCents: 200_000, hours: 60, employerContributionsCents: 15_000 },
        { periodStart: "2025-07-16", periodEnd: "2025-07-31", payDate: "2025-08-01", status: "finalized", grossCents: 300_000, hours: 66, employerContributionsCents: 20_000 },
        { periodStart: "2025-08-01", periodEnd: "2025-08-15", payDate: "2025-08-18", status: "draft", grossCents: 999_999, hours: 99, employerContributionsCents: 99_999 },
      ],
    }],
  });
  const row = claim.rows[0];
  assert.equal(row.plannedWagesCents, 8 * 30 * 1_785);
  assert.equal(row.grossWagesCents, 300_000);
  assert.equal(row.payStatementCount, 1);
  assert.equal(row.boundaryStatementCount, 1);
  assert.equal(row.wageEstimateCents, 66 * 1_785);
  assert.equal(row.employerContributionsCents, 20_000);
  assert.equal(claim.totals.awardCents, 900_000);
});

/* --------------------------------------------- reviewed posting (portable) */

const db = new MemoryDb({ seed: {} });
const caps = makeCapabilities({});
let counter = 0;
const runtime = () => new PortableRuntime({ db, capabilities: caps, principalProvider: portableTestPrincipal });
function mutate<R>(handler: (ctx: PortableMutationCtx) => Promise<R>): Promise<R> {
  const name = `bfg:m${(counter += 1)}`;
  return runtime().register(definePortableMutation({ name, handler: (ctx: PortableMutationCtx) => handler(ctx) })).runMutation<R>(name, {});
}
function read<R>(handler: (ctx: PortableQueryCtx) => Promise<R>): Promise<R> {
  const name = `bfg:q${(counter += 1)}`;
  return runtime().register(definePortableQuery({ name, handler: (ctx: PortableQueryCtx) => handler(ctx) })).runQuery<R>(name, {});
}
async function refused(label: string, pattern: RegExp, fn: () => Promise<unknown>) {
  await assert.rejects(fn, (error: unknown) => {
    assert.ok(error instanceof Error, label);
    assert.match(error.message, pattern, label);
    return true;
  }, label);
}

const ids = await mutate(async (ctx) => {
  const societyId = await ctx.db.insert("societies", { name: "Fund Co", fiscalYearEnd: "03-31" });
  await seedPortableTestMembership(ctx, societyId);
  const connectionId = await ctx.db.insert("financialConnections", { societyId, provider: "societyer", status: "connected", accountLabel: "Ledger", syncMode: "internal", connectedAtISO: "2025-01-01T00:00:00.000Z", demo: false });
  const account = (code: string, name: string, accountType: string, subtype?: string) => ctx.db.insert("financialAccounts", { societyId, connectionId, externalId: `societyer:${code}`, code, name, currency: "CAD", accountType, subtype, balanceCents: 0, isRestricted: false });
  const grantId = await ctx.db.insert("grants", { societyId, title: "Youth leaders", funder: "Harbour Foundation", status: "Active", amountAwardedCents: 10_000, createdAtISO: "2025-01-01T00:00:00.000Z" });
  const ids = {
    societyId,
    grantId,
    cash: await account("1000", "Chequing", "Bank"),
    deferred: await account("2100", "Deferred contributions", "Liability", "deferred_revenue"),
    na: await account("3000", "Unrestricted net assets", "Equity", "net_assets"),
    rna: await account("3100", "Restricted net assets", "Equity", "restricted_net_assets"),
    revenue: await account("4100", "Grant revenue", "Income", "grants"),
    wages: await account("5100", "Wages", "Expense"),
    building: await ctx.db.insert("fundRestrictions", { societyId, name: "Building reserve", purpose: "Roof", status: "active", fundClass: "internally_restricted", createdAtISO: "2025-01-01T00:00:00.000Z", updatedAtISO: "2025-01-01T00:00:00.000Z" }),
    pendingMotion: await ctx.db.insert("motions", { societyId, text: "Move 5,000 to the building reserve", status: "Moved" }),
    carriedMotion: await ctx.db.insert("motions", { societyId, text: "Move 5,000 to the building reserve", status: "Voted", outcome: "Carried" }),
  };
  return ids;
});

await checkAsync("a deferral release is reviewed, posted once, refused when stale and undone by voiding", async () => {
  const entry = (date: string, rows: Array<{ accountId: string; side: string; amountCents: number; grantId?: string }>) => mutate((ctx) => upsertJournalEntryPortable(ctx, { societyId: ids.societyId, date, memo: "Test", source: "manual", status: "posted", lines: rows }));
  await entry("2025-05-01", [{ accountId: ids.cash, side: "debit", amountCents: 10_000 }, { accountId: ids.deferred, side: "credit", amountCents: 10_000, grantId: ids.grantId }]);
  await entry("2025-05-20", [{ accountId: ids.wages, side: "debit", amountCents: 4_000, grantId: ids.grantId }, { accountId: ids.cash, side: "credit", amountCents: 4_000 }]);
  await mutate((ctx) => saveGrantBudgetLinesPortable(ctx, { societyId: ids.societyId, grantId: ids.grantId, lines: [{ label: "Wages", budgetCents: 8_000, accountIds: [ids.wages] }] }));
  await refused("revenue account must be income", /income account/, () => mutate((ctx) => saveGrantDeferralSettingsPortable(ctx, { societyId: ids.societyId, grantId: ids.grantId, method: "deferral", deferredAccountId: ids.deferred, revenueAccountId: ids.wages })));
  await mutate((ctx) => saveGrantDeferralSettingsPortable(ctx, { societyId: ids.societyId, grantId: ids.grantId, method: "deferral", deferredAccountId: ids.deferred, revenueAccountId: ids.revenue }));
  const overview = await read((ctx) => grantOverviewPortable(ctx, { societyId: ids.societyId, grantId: ids.grantId, throughDate: "2025-06-30" }));
  assert.equal(overview.deferral?.adjustmentCents, 4_000);
  assert.equal(overview.report.lines[0].spentCents, 4_000);
  await refused("stale figures", /changed since you reviewed/, () => mutate((ctx) => postGrantDeferralPortable(ctx, { societyId: ids.societyId, grantId: ids.grantId, throughDate: "2025-06-30", expectedAdjustmentCents: 3_999 })));
  const releaseId = await mutate((ctx) => postGrantDeferralPortable(ctx, { societyId: ids.societyId, grantId: ids.grantId, throughDate: "2025-06-30", expectedAdjustmentCents: 4_000 }));
  const after = await read((ctx) => grantOverviewPortable(ctx, { societyId: ids.societyId, grantId: ids.grantId, throughDate: "2025-06-30" }));
  assert.equal(after.deferral?.adjustmentCents, 0);
  assert.equal(after.deferral?.deferredBalanceCents, 6_000);
  assert.equal(after.deferral?.recognizedCents, 4_000);
  await refused("nothing left to release", /nothing to release/, () => mutate((ctx) => postGrantDeferralPortable(ctx, { societyId: ids.societyId, grantId: ids.grantId, throughDate: "2025-06-30", expectedAdjustmentCents: 0 })));
  await mutate((ctx) => undoGrantDeferralPortable(ctx, { societyId: ids.societyId, id: String(releaseId) }));
  const undone = await read((ctx) => grantOverviewPortable(ctx, { societyId: ids.societyId, grantId: ids.grantId, throughDate: "2025-06-30" }));
  assert.equal(undone.deferral?.adjustmentCents, 4_000);
  assert.equal(undone.releases[0].status, "undone");
});

await checkAsync("a transfer between funds needs a carried motion before it posts, and voids cleanly", async () => {
  const transferId = String(await mutate((ctx) => saveInterfundTransferPortable(ctx, { societyId: ids.societyId, date: "2025-06-30", toFundId: ids.building, amountCents: 5_000, reason: "Roof reserve", fromAccountId: ids.na, toAccountId: ids.rna })));
  await refused("same fund twice", /two different funds/, () => mutate((ctx) => saveInterfundTransferPortable(ctx, { societyId: ids.societyId, date: "2025-06-30", fromFundId: ids.building, toFundId: ids.building, amountCents: 1, reason: "x", fromAccountId: ids.rna, toAccountId: ids.rna })));
  await refused("not a net-asset account", /isn't a net-asset account/, () => mutate((ctx) => saveInterfundTransferPortable(ctx, { societyId: ids.societyId, date: "2025-06-30", toFundId: ids.building, amountCents: 1, reason: "x", fromAccountId: ids.cash, toAccountId: ids.rna })));
  await refused("post before approval", /approval before posting/, () => mutate((ctx) => postInterfundTransferPortable(ctx, { societyId: ids.societyId, id: transferId })));
  await refused("a motion that hasn't carried", /hasn't carried/, () => mutate((ctx) => approveInterfundTransferPortable(ctx, { societyId: ids.societyId, id: transferId, motionId: ids.pendingMotion })));
  await mutate((ctx) => approveInterfundTransferPortable(ctx, { societyId: ids.societyId, id: transferId, motionId: ids.carriedMotion }));
  const entryId = String(await mutate((ctx) => postInterfundTransferPortable(ctx, { societyId: ids.societyId, id: transferId })));
  const posted = await read((ctx) => ctx.db.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", entryId)).collect());
  assert.deepEqual(posted.map((line) => [line.side, line.amountCents, line.fundRestrictionId ?? null]).sort(), [["credit", 5_000, ids.building], ["debit", 5_000, null]].sort());
  await mutate((ctx) => voidInterfundTransferPortable(ctx, { societyId: ids.societyId, id: transferId }));
  const entry = await read((ctx) => ctx.db.get(entryId, "journalEntries"));
  assert.equal(entry?.status, "void");
});

console.log(`\n${passed} budget, fund and grant checks passed.`);
