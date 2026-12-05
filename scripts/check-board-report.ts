/**
 * The finance home after the Treasurer's report was folded into Financials:
 * the board report's own figures (cash position by account, notable entries,
 * claims by person), the overview's new figures (largest budget differences,
 * restricted fund net assets, the three-month average) and where the old
 * /app/treasurer address now lands.
 *
 * Statements, budget against actual, fund movement and aging come from the
 * shared report builders, which have their own checks; this covers what the
 * board report and the overview compute on top of them.
 */
import assert from "node:assert/strict";
import { buildBooksReport, type BooksAccount, type BooksEntry, type BooksLine } from "../shared/booksReports";
import { buildBudgetVsActual, type BudgetLineRow } from "../shared/budgetVsActual";
import { cashPositionByAccount, claimsByPerson, fundMovement, largestBudgetDifferences, notableEntries, restrictedFundNetAssets, NOTABLE_MULTIPLE } from "../shared/boardReport";
import { monthlyAverages } from "../shared/financeNarrative";
import { treasurerRedirectTarget } from "../src/features/financials/boardReport/treasurerRedirectTarget";

const accounts: BooksAccount[] = [
  { _id: "bank", code: "1000", name: "Chequing", accountType: "Bank", currency: "CAD" },
  { _id: "savings", code: "1010", name: "Savings", accountType: "Asset", subtype: "cash", currency: "CAD" },
  { _id: "ar", code: "1200", name: "Receivables", accountType: "Asset", subtype: "receivable", currency: "CAD" },
  { _id: "ap", code: "2000", name: "Payables", accountType: "Liability", currency: "CAD" },
  { _id: "equity", code: "3000", name: "Net assets", accountType: "Equity", currency: "CAD" },
  { _id: "grants", code: "4000", name: "Grant revenue", accountType: "Income", currency: "CAD" },
  { _id: "donations", code: "4100", name: "Donations", accountType: "Income", currency: "CAD" },
  { _id: "rent", code: "5000", name: "Rent", accountType: "Expense", currency: "CAD" },
  { _id: "supplies", code: "5100", name: "Program supplies", accountType: "Expense", currency: "CAD" },
];

const entries: BooksEntry[] = [];
const lines: BooksLine[] = [];
let n = 0;
function post(date: string, pairs: Array<[account: string, side: "debit" | "credit", cents: number, fund?: string]>, extra: Partial<BooksEntry> = {}) {
  n += 1;
  const id = `e${n}`;
  entries.push({ _id: id, date, status: "posted", source: "manual", memo: `Entry ${n}`, ...extra });
  pairs.forEach(([accountId, side, amountCents, fund], index) => lines.push({ _id: `${id}:${index}`, journalEntryId: id, accountId, side, amountCents, fundRestrictionId: fund ?? null }));
  return id;
}

// Before the period: opening balances and a donation.
post("2025-12-31", [["bank", "debit", 500_000], ["savings", "debit", 200_000], ["equity", "credit", 700_000]], { source: "opening_balance", memo: "Opening balances" });
post("2026-01-20", [["bank", "debit", 10_000], ["donations", "credit", 10_000]]);
// In the period (Feb 2026): ordinary entries, one transfer between cash accounts, one large grant, one large rent.
post("2026-02-02", [["rent", "debit", 9_000], ["bank", "credit", 9_000]]);
post("2026-02-05", [["supplies", "debit", 11_000], ["bank", "credit", 11_000]]);
post("2026-02-09", [["donations", "credit", 10_000], ["bank", "debit", 10_000]]);
post("2026-02-12", [["savings", "debit", 12_000], ["bank", "credit", 12_000]], { memo: "Move to savings" });
const bigGrant = post("2026-02-15", [["bank", "debit", 100_000, "fund_youth"], ["grants", "credit", 100_000, "fund_youth"]], { memo: "Youth grant received" });
const bigRent = post("2026-02-20", [["rent", "debit", 50_000], ["ap", "credit", 50_000]], { memo: "Annual hall rent" });
post("2026-02-25", [["supplies", "debit", 30_000, "fund_youth"], ["bank", "credit", 30_000, "fund_youth"]], { memo: "Youth supplies" });
// A draft and a voided entry count for nothing.
post("2026-02-26", [["rent", "debit", 999_000], ["bank", "credit", 999_000]], { status: "draft" });
post("2026-02-27", [["rent", "debit", 888_000], ["bank", "credit", 888_000]], { status: "voided" });
// After the period.
post("2026-03-05", [["rent", "debit", 7_000], ["bank", "credit", 7_000]]);

const books = { accounts, entries, lines, basis: "accrual" as const, currency: "CAD" };

/* -------------------------------------------------------- cash position */
{
  const cash = cashPositionByAccount(books, "2026-02-01", "2026-02-28");
  assert.deepEqual(cash.rows.map((row) => row.accountId), ["bank", "savings"], "cash and bank accounts only, by code");
  const bank = cash.rows.find((row) => row.accountId === "bank")!;
  assert.equal(bank.openingCents, 510_000, "opening: everything posted before the period");
  assert.equal(bank.inCents, 110_000, "money in: the donation and the grant");
  assert.equal(bank.outCents, 62_000, "money out: rent, supplies, the transfer to savings and youth supplies; drafts and voided entries left out");
  assert.equal(bank.closingCents, 558_000);
  const savings = cash.rows.find((row) => row.accountId === "savings")!;
  assert.deepEqual([savings.openingCents, savings.inCents, savings.outCents, savings.closingCents], [200_000, 12_000, 0, 212_000], "a transfer is money out of one account and into the other");
  assert.deepEqual(cash.totals, { openingCents: 710_000, inCents: 122_000, outCents: 62_000, closingCents: 770_000 });
  // The closing total is the balance sheet's cash at the end of the period.
  const sheet = buildBooksReport("balance_sheet", { ...books, periods: [{ id: "p", label: "Feb", start: "2026-02-01", end: "2026-02-28", toDate: null, clipped: false }] });
  const flat = (rows: typeof sheet.rows): typeof sheet.rows => rows.flatMap((row) => [row, ...flat(row.children ?? [])]);
  const cashRows = flat(sheet.rows).filter((row) => row.kind === "row" && (row.code === "1000" || row.code === "1010"));
  assert.equal(cashRows.reduce((sum, row) => sum + (row.values?.p ?? 0), 0), cash.totals.closingCents, "closing cash agrees with the balance sheet");
  // An account with nothing in it and no movement is left out.
  const quiet = cashPositionByAccount({ ...books, accounts: [...accounts, { _id: "petty", code: "1020", name: "Petty cash", accountType: "Bank", currency: "CAD" }] }, "2026-02-01", "2026-02-28");
  assert.ok(!quiet.rows.some((row) => row.accountId === "petty"));
  console.log("PASS cash position by account: opening, in, out and closing from posted lines, agreeing with the balance sheet");
}

/* ------------------------------------------------------ notable entries */
{
  const notable = notableEntries(books, "2026-02-01", "2026-02-28");
  // Entry sizes in February: 9,000 · 11,000 · 10,000 · 12,000 · 100,000 · 50,000 · 30,000 → median 12,000.
  assert.deepEqual(notable.map((row) => row.entryId), [bigGrant, bigRent], `entries at least ${NOTABLE_MULTIPLE}x the median, largest first`);
  assert.equal(notable[0].amountCents, 100_000);
  assert.equal(notable[0].timesMedian, 8.3);
  assert.equal(notable[0].memo, "Youth grant received");
  const january = notableEntries(books, "2025-12-01", "2026-01-31");
  assert.deepEqual(january, [], "opening balances are not notable, and two entries are too few to stand out from");
  assert.deepEqual(notableEntries(books, "2026-02-01", "2026-02-28", { multiple: 20 }), [], "nothing reaches twenty times the median");
  assert.equal(notableEntries(books, "2026-02-01", "2026-02-28", { limit: 1 }).length, 1);
  console.log("PASS notable entries: the period's largest entries that stand out from its median entry");
}

/* ----------------------------------------------------- claims by person */
{
  const claims = [
    { claimantName: "Avery Santos", claimantUserId: "u_avery", currency: "CAD", amountCents: 4_000, status: "Submitted" },
    { claimantName: "Avery Santos", claimantUserId: "u_avery", currency: "CAD", amountCents: 1_500, status: "Approved" },
    { claimantName: "Avery S.", claimantUserId: "u_avery", currency: "CAD", amountCents: 2_000, status: "Paid", paidAtISO: "2026-02-10T18:00:00.000Z" },
    { claimantName: "Avery Santos", claimantUserId: "u_avery", currency: "USD", amountCents: 900, status: "Approved" },
    { claimantName: "Jordan Lee", currency: "CAD", amountCents: 3_000, status: "Paid", paidAtISO: "2026-01-10" },
    { claimantName: "jordan lee", currency: "CAD", amountCents: 700, status: "Submitted" },
    { claimantName: "Mina Patel", currency: "CAD", amountCents: 8_000, status: "Draft" },
    { claimantName: "Mina Patel", currency: "CAD", amountCents: 6_000, status: "Rejected" },
    { claimantName: "Mina Patel", currency: "CAD", amountCents: 0, status: "Submitted" },
  ];
  const result = claimsByPerson(claims, "2026-02-01", "2026-02-28");
  assert.deepEqual(result.currencies, ["CAD", "USD"]);
  assert.deepEqual(
    result.rows.map((row) => [row.name, row.currency, row.awaitingCents, row.toPayCents, row.paidInPeriodCents]),
    [
      ["Avery Santos", "CAD", 4_000, 1_500, 2_000],
      ["Avery Santos", "USD", 0, 900, 0],
      // Jordan's paid claim was paid before the period, so only the submitted one (same name, any case) shows.
      ["jordan lee", "CAD", 700, 0, 0],
    ],
    "one row per person and currency (by user, else by name); drafts, declined and zero claims are not owed; a payment outside the period is not counted",
  );
  assert.equal(result.rows[0].awaitingCount, 1);
  assert.equal(result.rows[0].toPayCount, 1);
  console.log("PASS claims by person: waiting for approval, approved to pay and paid in the period");
}

/* ---------------------------------------------- largest budget differences */
{
  const budgets: BudgetLineRow[] = [
    { _id: "b_rent", fiscalYear: "2026", category: "Rent", plannedCents: 120_000 },
    { _id: "b_supplies", fiscalYear: "2026", category: "Program supplies", plannedCents: 24_000 },
    { _id: "b_grants", fiscalYear: "2026", category: "Grant revenue", plannedCents: 240_000 },
  ];
  const report = buildBudgetVsActual({ ...books, budgets, fiscalYearEnd: "12-31", ranges: [{ id: "fy", label: "FY 2026", start: "2026-01-01", end: "2026-12-31" }] });
  const largest = largestBudgetDifferences(report, "fy");
  assert.deepEqual(
    largest.map((row) => [row.label, row.section, row.actualCents, row.budgetCents, row.differenceCents]),
    [
      ["Grant revenue", "revenue", 100_000, 240_000, -140_000],
      ["Rent", "expense", 66_000, 120_000, 54_000],
      ["Program supplies", "expense", 41_000, 24_000, -17_000],
    ],
    "largest first by size; revenue below budget and spending over it are negative; Donations has no budget and is left out",
  );
  assert.equal(largestBudgetDifferences(report, "fy", 1).length, 1);
  console.log("PASS budget card: the lines furthest from their budget, from the shared budget-against-actual report");
}

/* ---------------------------------------------- restricted fund net assets */
{
  const funds = [{ _id: "fund_youth", name: "Youth programs", fundClass: "externally_restricted" }, { _id: "fund_empty", name: "Building" }];
  const result = restrictedFundNetAssets({ ...books, funds, asOf: "2026-02-28" });
  assert.deepEqual(result.rows, [{ fundId: "fund_youth", name: "Youth programs", netAssetsCents: 70_000 }], "grant received less supplies spent; a fund with nothing posted is left out");
  assert.equal(result.totalCents, 70_000);
  assert.equal(restrictedFundNetAssets({ ...books, funds, asOf: "2026-02-14" }).totalCents, 0, "as at a date before anything was tagged to a fund");
  console.log("PASS restricted fund net assets: posted lines tagged to each fund, unrestricted lines left out");

  const movement = fundMovement({ ...books, funds, from: "2026-02-01", to: "2026-02-28" });
  assert.deepEqual(
    movement.rows.map((row) => [row.name, row.restricted, row.openingCents, row.changeCents, row.closingCents]),
    [
      ["Youth programs", true, 0, 70_000, 70_000],
      // Opening net assets 700,000 plus January's 10,000 donation; February: 10,000 donated less 9,000 + 11,000 + 50,000 spent.
      ["Unrestricted", false, 710_000, -60_000, 650_000],
    ],
    "restricted funds first, then the unrestricted fund",
  );
  assert.deepEqual(movement.totals, { openingCents: 710_000, changeCents: 10_000, closingCents: 720_000 });
  console.log("PASS fund movement: each fund's net assets at the start, the change and the end of the period");
}

/* --------------------------------------------------- three-month average */
{
  const txns = [
    { date: "2026-08-15", amountCents: 99_000 },
    { date: "2026-09-03", amountCents: 30_000 },
    { date: "2026-09-20", amountCents: -12_000 },
    { date: "2026-10-04", amountCents: 15_000 },
    { date: "2026-10-28", amountCents: -9_000, category: "Transfer" },
    { date: "2026-11-11", amountCents: -21_000 },
    { date: "2026-12-02", amountCents: 50_000 },
  ];
  const avg = monthlyAverages(txns, "2026-12-04");
  assert.ok(avg);
  assert.equal(avg.inflowCents, 15_000, "Sep–Nov money in, averaged over three months; August and the current month are left out");
  assert.equal(avg.outflowCents, 11_000, "Sep–Nov money out; a transfer between your own accounts is left out");
  assert.equal(avg.label, "Sep–Nov 2026");
  assert.deepEqual(avg.window, { start: "2026-09-01", end: "2026-11-30" });
  assert.equal(monthlyAverages(txns.slice(3), "2026-12-04"), null, "no average until three completed months of history exist");
  console.log("PASS three-month average: money in and out a month over the last three completed months");
}

/* ------------------------------------------------- the old Treasurer address */
{
  assert.deepEqual(treasurerRedirectTarget(""), { pathname: "/app/financials/board-report", search: "" });
  assert.deepEqual(treasurerRedirectTarget("?preset=last-month&utm=x"), { pathname: "/app/financials/board-report", search: "?preset=last-month" }, "a period carries over; other parameters are dropped");
  assert.deepEqual(treasurerRedirectTarget("?claim=abc%201"), { pathname: "/app/approvals", search: "?claim=abc+1" }, "a claim link opens that claim on Claims and approvals");
  assert.deepEqual(treasurerRedirectTarget("?intent=new-claim"), { pathname: "/app/approvals", search: "?intent=new-claim" }, "the new-claim command opens the claim form there");
  assert.deepEqual(treasurerRedirectTarget("?intent=other"), { pathname: "/app/financials/board-report", search: "" });
  console.log("PASS /app/treasurer: the Board report, or Claims and approvals for claim links");
}

console.log("Board report and finance home checks passed.");
