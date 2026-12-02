// Sales tax gate: tax codes and the tax arithmetic on purchase lines (GST,
// GST + PST, HST by province, self-assessed PST, tax-included and
// tax-excluded entry), how a bill and a bank line post their input tax
// credits, reporting periods and due dates, the GST34 and FIN 400 lines and
// the public service bodies' rebate against worked examples, then the
// portable handlers on the demo seed: a taxed bill and a coded bank line on
// the worksheet, mark as filed, the period lock, the payment entry and reopen.
// Rules and sources: docs/finance/gst-purchases-and-returns.md.
import assert from "node:assert/strict";
import { splitLineTax, lineGrossCents, purchaseCostAndItc, cleanTaxCode } from "../shared/salesTax/taxCodes";
import { periodContaining, recentPeriods, addYears } from "../shared/salesTax/periods";
import { computeGstReturn, computePstReturn, pstCommissionCents, lineCents, roundToDollar, cleanAdjustments, GST_ADJUSTABLE_LINES, type TaxFact } from "../shared/salesTax/returns";
import { computeRebate, governmentFundingTest, rebateEligibility, rebateDeadline, rebateClaimPeriod, FEDERAL_REBATE_RATES } from "../shared/salesTax/psbRebate";
import { billLedgerLines, billTotalCents, approvalPostingLines, postingBalance, type BillLine } from "../shared/bills";
import { journalLinesForPlanRow, planTransactionBackfill } from "../shared/accountingBackfill";
import type { PortableDoc, PortableMutationCtx } from "../shared/portable/ctx";

/* ------------------------------------------------------------- tax codes */
{
  const gst = splitLineTax(10500, "GST", true);
  assert.deepEqual([gst.netCents, gst.gstCents, gst.pstCents, gst.grossCents], [10000, 500, 0, 10500], "$105 including GST is $100 + $5 GST");
  const both = splitLineTax(11200, "GST_PST_BC", true);
  assert.deepEqual([both.netCents, both.gstCents, both.pstCents, both.taxCents], [10000, 500, 700, 1200], "$112 including GST and PST: each tax on the pre-tax $100, never tax on tax");
  const excluded = splitLineTax(10000, "GST_PST_BC", false);
  assert.deepEqual([excluded.grossCents, excluded.gstCents, excluded.pstCents], [11200, 500, 700], "tax-excluded entry adds the taxes on top");
  const on = splitLineTax(11300, "HST_ON", true);
  assert.deepEqual([on.netCents, on.gstCents, on.hstProvincialCents, on.province], [10000, 500, 800, "ON"], "Ontario HST 13% splits into the 5% federal part and the 8% provincial part");
  const ns = splitLineTax(11400, "HST_NS", true);
  assert.deepEqual([ns.gstCents, ns.hstProvincialCents], [500, 900], "Nova Scotia HST is 14% from April 1, 2025");
  assert.deepEqual([splitLineTax(11500, "HST_NB", true).hstProvincialCents, splitLineTax(11500, "HST_PE", true).hstProvincialCents], [1000, 1000]);
  const self = splitLineTax(20000, "PST_SELF_ASSESS_BC", true);
  assert.deepEqual([self.grossCents, self.selfAssessPstCents, self.taxCents], [20000, 1400, 0], "self-assessed PST is owed on top and isn't part of what was paid");
  assert.deepEqual([splitLineTax(5000, "EXEMPT").taxCents, splitLineTax(5000, "ZERO_RATED").taxCents, splitLineTax(5000, undefined).netCents], [0, 0, 5000]);
  const refund = splitLineTax(-10500, "GST", true);
  assert.deepEqual([refund.netCents, refund.gstCents], [-10000, -500], "amounts keep their sign");
  // A cent that won't divide evenly: $10.00 including GST + PST.
  const odd = splitLineTax(1000, "GST_PST_BC", true);
  assert.equal(odd.netCents + odd.gstCents + odd.pstCents, 1000, "a tax-included split always adds back to the amount paid");
  assert.deepEqual([odd.netCents, odd.gstCents, odd.pstCents], [893, 45, 62]);
  assert.deepEqual(purchaseCostAndItc(both, true), { costCents: 10700, itcCents: 500 }, "PST stays in the cost; GST is claimed back");
  assert.deepEqual(purchaseCostAndItc(both, false), { costCents: 11200, itcCents: 0 }, "without an ITC claim all tax is cost");
  assert.equal(lineGrossCents({ amountCents: 10000, taxCode: "GST", taxIncluded: false }), 10500);
  assert.throws(() => cleanTaxCode("VAT"), /tax code/);
  assert.throws(() => cleanTaxCode("PST_SELF_ASSESS_BC", "sale"), /money coming in/);
}

/* ------------------------------------------------------------ bill lines */
{
  const lines: BillLine[] = [
    { key: "a", accountId: "supplies", amountCents: 11200, taxCode: "GST_PST_BC" },
    { key: "b", accountId: "rent", amountCents: 50000, taxCode: "EXEMPT" },
    { key: "c", accountId: "fees", amountCents: 20000, taxCode: "GST", taxIncluded: false },
    { key: "d", accountId: "travel", amountCents: 10500, taxCode: "GST", noItc: true },
    { key: "e", accountId: "misc", amountCents: 3000 },
  ];
  assert.equal(billTotalCents(lines), 11200 + 50000 + 21000 + 10500 + 3000, "the bill total includes tax added on top of tax-excluded lines");
  const ledger = billLedgerLines(lines, "itc");
  assert.deepEqual(ledger.map((line) => [line.key, line.accountId, line.amountCents]), [
    ["a", "supplies", 10700], ["a:itc", "itc", 500], ["b", "rent", 50000], ["c", "fees", 20000], ["c:itc", "itc", 1000], ["d", "travel", 10500], ["e", "misc", 3000],
  ], "claimable GST/HST moves to the ITC account; PST, exempt lines and lines kept out of ITCs stay in the cost");
  assert.equal(billTotalCents(ledger), billTotalCents(lines), "splitting never changes the total owed");
  const posting = approvalPostingLines({ lines: ledger, billNumber: "1", vendorName: "Supplier" }, "ap");
  assert.ok(postingBalance(posting).balanced);
  assert.deepEqual(billLedgerLines(lines, null).map((line) => line.amountCents), [11200, 50000, 21000, 10500, 3000], "no ITC claimed: every line keeps its tax in the cost");
}

/* ------------------------------------------------------------- bank lines */
{
  const accounts = [
    { _id: "bank", name: "Bank", accountType: "Asset", subtype: "cash" },
    { _id: "supplies", name: "Supplies", accountType: "Expense" },
    { _id: "sales", name: "Sales", accountType: "Income" },
    { _id: "itc", name: "GST/HST paid", accountType: "Asset", subtype: "sales_tax_itc_receivable" },
    { _id: "gst", name: "GST/HST payable", accountType: "Liability", subtype: "sales_tax_payable" },
    { _id: "pst", name: "PST payable", accountType: "Liability", subtype: "pst_payable" },
  ];
  const transactions = [
    { _id: "out", date: "2026-05-01", amountCents: -11200, accountId: "bank", description: "Office supplies", lines: [{ id: "line-1", amountCents: -11200, accountingAccountId: "supplies", taxCode: "GST_PST_BC" }], accountingAccountId: "supplies" },
    { _id: "in", date: "2026-05-02", amountCents: 11200, accountId: "bank", description: "Workshop tickets", lines: [{ id: "line-1", amountCents: 11200, accountingAccountId: "sales", taxCode: "GST_PST_BC" }], accountingAccountId: "sales" },
  ];
  const plan = planTransactionBackfill({ transactions, accounts, mappings: [], postedTransactionIds: [], openingBalanceDate: null, salesTax: { claimItc: true } });
  const entry = (id: string) => journalLinesForPlanRow(transactions.find((txn) => txn._id === id)!, plan.rows.find((row) => row.transactionId === id)!).map((line) => [line.accountId, line.side, line.amountCents]);
  assert.deepEqual(entry("out"), [["bank", "credit", 11200], ["supplies", "debit", 10700], ["itc", "debit", 500]], "money out: cost with PST, GST to the ITC account");
  assert.deepEqual(entry("in"), [["bank", "debit", 11200], ["sales", "credit", 10000], ["gst", "credit", 500], ["pst", "credit", 700]], "money in: revenue before tax, GST and PST to their payable accounts");
  const noClaim = planTransactionBackfill({ transactions, accounts, mappings: [], postedTransactionIds: [], openingBalanceDate: null, salesTax: { claimItc: false } });
  assert.deepEqual(journalLinesForPlanRow(transactions[0], noClaim.rows.find((row) => row.transactionId === "out")!).map((line) => line.amountCents), [11200, 11200], "not claiming ITCs: the whole amount is cost");
}

/* --------------------------------------------------------------- periods */
{
  // Fiscal year April-March (start month 4): fiscal quarters, due one month after.
  assert.deepEqual(periodContaining("2026-05-15", "quarterly", 4, "gst"), { start: "2026-04-01", end: "2026-06-30", dueDate: "2026-07-31", label: "Apr – Jun 2026", frequency: "quarterly" });
  assert.deepEqual(periodContaining("2027-02-10", "quarterly", 4, "gst").start, "2027-01-01");
  // Annual filers: three months after the fiscal year end.
  assert.deepEqual(periodContaining("2026-05-15", "annual", 4, "gst"), { start: "2026-04-01", end: "2027-03-31", dueDate: "2027-06-30", label: "Apr 2026 – Mar 2027", frequency: "annual" });
  assert.equal(periodContaining("2026-12-31", "annual", 1, "gst").dueDate, "2027-03-31");
  assert.equal(periodContaining("2026-02-14", "monthly", 1, "gst").dueDate, "2026-03-31");
  // B.C. PST: calendar periods, due the last day of the next month.
  assert.deepEqual(periodContaining("2026-11-01", "quarterly", 1, "pst").dueDate, "2027-01-31");
  assert.deepEqual([periodContaining("2026-08-01", "semiannual", 1, "pst").start, periodContaining("2026-08-01", "semiannual", 1, "pst").dueDate], ["2026-07-01", "2027-01-31"]);
  assert.deepEqual(recentPeriods("2026-12-01", "quarterly", 4, "gst", 3).map((period) => period.start), ["2026-10-01", "2026-07-01", "2026-04-01"]);
  assert.equal(addYears("2024-02-29", 4), "2028-02-29");
  assert.equal(addYears("2025-02-28", 1), "2026-02-28");
}

/* ------------------------------------------------------------ GST34 lines */
const fact = (overrides: Partial<TaxFact>): TaxFact => ({ key: String(Math.random()), source: "bill", sourceId: "x", side: "purchase", date: "2026-05-01", reference: "", netCents: 0, gstCents: 0, hstProvincialCents: 0, pstCents: 0, selfAssessPstCents: 0, itcCents: 0, ...overrides });
{
  const facts = [
    fact({ key: "inv", side: "sale", netCents: 1000000, gstCents: 50000 }),
    fact({ key: "dep", side: "sale", netCents: 100000, gstCents: 5000, pstCents: 7000 }),
    fact({ key: "void", side: "sale", netCents: -20000, gstCents: -1000, reversal: true }),
    fact({ key: "bill", netCents: 200000, gstCents: 10000, itcCents: 10000 }),
    fact({ key: "on", netCents: 10000, gstCents: 500, hstProvincialCents: 800, province: "ON", itcCents: 1300 }),
    fact({ key: "rev1", side: "revenue", source: "ledger", netCents: 1080000 }),
    fact({ key: "rev2", side: "revenue", source: "ledger", netCents: 443456 }),
  ];
  const lines = computeGstReturn(facts, [{ line: "110", cents: 10000 }, { line: "405", cents: 1000 }], "regular");
  const at = (line: string) => lineCents(lines, line);
  assert.equal(at("101"), 1523500, "line 101: all revenue in the books ($15,234.56), rounded to the dollar");
  assert.equal(at("103"), 54000, "line 103: $500 + $50 collected, less the $10 on a voided invoice");
  assert.equal(at("106"), 11300, "line 106: ITCs, the provincial part of HST included");
  assert.deepEqual([at("105"), at("108"), at("109"), at("112"), at("113A"), at("113B"), at("113C"), at("114"), at("115")], [54000, 11300, 42700, 10000, 32700, 1000, 33700, 0, 33700]);
  assert.deepEqual(lines.find((line) => line.line === "103")!.factKeys.sort(), ["dep", "inv", "void"], "line 103 drills down to the sales behind it");
  assert.deepEqual(lines.find((line) => line.line === "106")!.factKeys.sort(), ["bill", "on"]);
  // Charities' net tax calculation: 60% of the tax charged, no ordinary ITCs.
  const charity = computeGstReturn(facts, [{ line: "106", cents: 2500 }], "charity_net_tax");
  assert.deepEqual([lineCents(charity, "103"), lineCents(charity, "106"), lineCents(charity, "109")], [32400, 2500, 29900], "charity: 60% of $540; ITCs only those entered for real or capital property");
  // A refund: more ITCs than tax collected.
  const refund = computeGstReturn([fact({ itcCents: 9000, gstCents: 9000 })], [], "regular");
  assert.deepEqual([lineCents(refund, "113C"), lineCents(refund, "114"), lineCents(refund, "115")], [-9000, 9000, 0]);
  assert.equal(roundToDollar(-15050), -15100);
  assert.throws(() => cleanAdjustments([{ line: "105", cents: 100 }], GST_ADJUSTABLE_LINES), /by hand/);
}

/* --------------------------------------------------------- FIN 400 boxes */
{
  assert.deepEqual([pstCommissionCents(2000), pstCommissionCents(2200), pstCommissionCents(30000), pstCommissionCents(70000), pstCommissionCents(500000)], [2000, 2200, 2200, 4620, 19800], "commission: all of the tax to $22, $22 to $333.33, then 6.6% capped at $198");
  const lines = computePstReturn([
    fact({ key: "s1", side: "sale", netCents: 1000000, pstCents: 70000 }),
    fact({ key: "p1", netCents: 20000, selfAssessPstCents: 1400 }),
    fact({ key: "p2", netCents: 10000, pstCents: 700 }),
  ], [{ line: "I", cents: 500 }], true);
  const at = (box: string) => lineCents(lines, box);
  assert.deepEqual(["A", "B", "C", "D", "E", "F", "G", "J", "K"].map(at), [1000000, 70000, 4620, 65380, 20000, 1400, 66780, 500, 66280], "PST paid to a supplier isn't on the return; self-assessed PST is");
}

/* ---------------------------------------------------------- PSB rebate */
{
  const facts = [
    fact({ key: "bc", gstCents: 10000 }),
    fact({ key: "on", gstCents: 500, hstProvincialCents: 800, province: "ON" }),
    fact({ key: "ns", gstCents: 500, hstProvincialCents: 900, province: "NS" }),
    fact({ key: "claimed", gstCents: 500, itcCents: 500 }),
    fact({ key: "sale", side: "sale", gstCents: 9999 }),
  ];
  const charity = computeRebate(facts, "charity");
  assert.equal(charity.federalBaseCents, 11000, "the rebate covers GST that wasn't claimed as an ITC; sales never count");
  assert.equal(charity.federalRebateCents, 5500, "charities: 50% of the federal part");
  assert.deepEqual(charity.lines.map((line) => [line.line, line.cents]), [["305", 5500], ["A", 5500], ["B", 0], ["409", 5500]]);
  assert.equal(charity.shares.reduce((sum, share) => sum + share.cents, 0), 5500, "each purchase's share adds up to the claim");
  const npo = computeRebate([fact({ key: "bc", gstCents: 12345 })], "qualifying_npo");
  assert.deepEqual(npo.lines.map((line) => [line.line, line.cents]), [["306", 6173], ["A", 6173], ["B", 0], ["409", 6173]], "a B.C. qualifying NPO: 50% of GST, no provincial part");
  assert.equal(FEDERAL_REBATE_RATES.municipality, 100);
  assert.equal(FEDERAL_REBATE_RATES.hospital, 83);
  // 40% test: the greater of this year and the two years before it.
  const test = governmentFundingTest({ governmentFundingCents: 3000000, totalRevenueCents: 10000000 }, [{ governmentFundingCents: 5000000, totalRevenueCents: 10000000 }, { governmentFundingCents: 4000000, totalRevenueCents: 10000000 }]);
  assert.deepEqual([test.currentPercent, test.previousPercent, test.qualifies], [30, 45, true]);
  assert.equal(governmentFundingTest({ governmentFundingCents: 3999, totalRevenueCents: 10000 }, []).qualifies, false, "39.99% is short of 40%");
  assert.equal(rebateEligibility({ body: "npo", registeredCharity: false, funding: { current: { governmentFundingCents: 10, totalRevenueCents: 100 }, previousYears: [] } }).eligible, false);
  assert.equal(rebateEligibility({ body: "none", registeredCharity: true }).body, "charity", "a registered charity qualifies without choosing a type");
  assert.equal(rebateEligibility({ body: "npo", registeredCharity: false }).eligible, false, "no funding figures, no answer");
  // Claim periods and the four-year limit.
  const registered = rebateClaimPeriod("2026-02-10", true, "quarterly", 4);
  assert.deepEqual([registered.start, registered.end, rebateDeadline(registered, true)], ["2026-01-01", "2026-03-31", "2030-04-30"], "registrant: four years from the return's due date");
  const unregistered = rebateClaimPeriod("2026-02-10", false, "annual", 4);
  assert.deepEqual([unregistered.start, unregistered.end, rebateDeadline(unregistered, false)], ["2025-10-01", "2026-03-31", "2030-03-31"], "non-registrant: half-years of the fiscal year, four years from the end");
}

/* ------------------------------------------------------ portable handlers */
const { tables, society } = await import("../src/lib/staticConvexFixtures");
const { MemoryDb } = await import("../shared/portable/memoryDb");
const { makeCapabilities } = await import("../shared/portable/capabilities");
const bills = await import("../shared/functions/bills");
const salesTax = await import("../shared/functions/salesTax");
const transactionLines = await import("../shared/functions/transactionLines");

const seed: Record<string, PortableDoc[]> = {};
for (const [key, rows] of Object.entries(tables as Record<string, PortableDoc[]>)) seed[key] = JSON.parse(JSON.stringify(rows));
seed.users = seed.users.map((user) => ({ ...user, status: "Active", authIssuer: "https://issuer.test", authSubject: `sub-${user._id}` }));
seed.societies = [JSON.parse(JSON.stringify(society)), { _id: "other_society", name: "Elsewhere Ltd", entityType: "corporation" }];
const db = new MemoryDb({ seed });
const S = String(seed.users[0].societyId);
const contextFor = (user: PortableDoc): PortableMutationCtx => ({
  db,
  principal: { kind: "user", runtime: "test", assurance: "trusted-workspace", subject: `sub-${user._id}`, issuer: "https://issuer.test", userId: user._id, societyId: S },
  capabilities: makeCapabilities({}),
  runQuery: async () => { throw new Error("nested"); },
  runMutation: async () => { throw new Error("nested"); },
});
const owner = seed.users.find((user) => user.role === "Owner")!;
const secretary = seed.users.find((user) => user._id === "static_user_secretary")!;
const ctx = contextFor(owner);
const asSecretary = contextFor(secretary);

await salesTax.saveSettingsPortable(ctx, { societyId: S, gstRegistered: true, gstFrequency: "quarterly", pstRegistered: true, pstFrequency: "quarterly" });
let overview = await salesTax.overviewPortable(ctx, { societyId: S });
assert.equal(overview.settings.gstFrequency, "quarterly");
// The last finished fiscal quarter (the demo's year ends March 31).
const quarter = overview.periods.gst_hst.find((period) => period.end < overview.today)!;
const billDate = quarter.start;
const vendorId = String(seed.accountingCounterparties.find((row) => row.kind === "vendor")!._id);
const created = await bills.upsertPortable(ctx, { societyId: S, vendorId, billNumber: "TAX-1", billDate, lines: [
  { accountId: "static_financial_program_expense", amountCents: 11200, memo: "Craft supplies", taxCode: "GST_PST_BC" },
  { accountId: "static_financial_facilities_expense", amountCents: 20000, memo: "Hall hire", taxCode: "GST", taxIncluded: false },
] });
const billId = String(created.id);
assert.equal((await db.get(billId))!.totalCents, 11200 + 21000, "a tax-excluded line adds its GST to the bill total");
await bills.submitPortable(ctx, { id: billId });
await bills.decidePortable(asSecretary, { id: billId, decision: "approve" });
const bill = (await db.get(billId))!;
assert.equal(bill.status, "approved");
assert.ok(bill.taxItcAccountId, "approval claims the GST to the ITC account");
const itcAccountId = String(bill.taxItcAccountId);
const approval = (await db.query("journalLines").collect()).filter((line) => line.journalEntryId === bill.journalEntryId);
assert.deepEqual(approval.filter((line) => line.accountId === itcAccountId).map((line) => line.amountCents), [500, 1000], "Dr GST/HST paid: $5 + $10");
assert.equal(approval.find((line) => line.accountId === "static_financial_program_expense")!.amountCents, 10700, "the PST stays in the cost");
assert.ok(postingBalance(approval as unknown as Array<{ side: string; amountCents: number }>).balanced);

// A coded bank deposit in the same quarter.
const depositId = await db.insert("financialTransactions", { societyId: S, accountId: "static_financial_cash", date: billDate, description: "Workshop tickets", amountCents: 10500, category: "Program fees" });
await transactionLines.savePortable(ctx, { id: depositId, lines: [{ id: "line-1", amountCents: 10500, category: "Program fees", taxCode: "GST" }] });
const preview = await transactionLines.journalPortable(ctx, { id: depositId });
assert.ok(preview.preview.lines.some((line: { accountLabel: string; amountCents: number }) => /GST\/HST payable/.test(line.accountLabel) && line.amountCents === 500), "posting the deposit would put $5 on GST/HST payable");

let sheet = await salesTax.worksheetPortable(ctx, { societyId: S, kind: "gst_hst", periodStart: quarter.start, periodEnd: quarter.end });
assert.equal(lineCents(sheet.lines, "106"), 1500, "line 106: the bill's $15 of GST");
assert.ok(lineCents(sheet.lines, "103") >= 500, "line 103 includes the coded deposit's GST");
assert.ok(sheet.facts.some((row) => row.key === `bank:${depositId}:line-1`) && sheet.facts.some((row) => row.sourceId === billId), "drill-down lists the bill lines and the bank line");

// Mark as filed: the period locks.
const filedId = await salesTax.markFiledPortable(ctx, { societyId: S, kind: "gst_hst", periodStart: quarter.start, periodEnd: quarter.end, filedDate: overview.today, reference: "CONF-123", adjustments: [] });
await assert.rejects(() => salesTax.markFiledPortable(ctx, { societyId: S, kind: "gst_hst", periodStart: quarter.start, periodEnd: quarter.end, filedDate: overview.today }), /already marked as filed/);
sheet = await salesTax.worksheetPortable(ctx, { societyId: S, kind: "gst_hst", periodStart: quarter.start, periodEnd: quarter.end });
assert.equal(sheet.filed?.reference, "CONF-123");
assert.equal(sheet.changedSinceFiling, false);
const late = await bills.upsertPortable(ctx, { societyId: S, vendorId, billNumber: "TAX-2", billDate, lines: [{ accountId: "static_financial_program_expense", amountCents: 10500, taxCode: "GST" }] });
await bills.submitPortable(ctx, { id: String(late.id) });
await assert.rejects(() => bills.decidePortable(asSecretary, { id: String(late.id), decision: "approve" }), /marked as filed/, "a taxed bill can't be approved into a filed period");
await assert.rejects(() => transactionLines.savePortable(ctx, { id: depositId, lines: [{ id: "line-1", amountCents: 10500, category: "Program fees", taxCode: "EXEMPT" }] }), /marked as filed/, "a bank line's tax can't change in a filed period");
// An untaxed bill in the same period is still fine.
const plain = await bills.upsertPortable(ctx, { societyId: S, vendorId, billNumber: "PLAIN-1", billDate, lines: [{ accountId: "static_financial_program_expense", amountCents: 5000 }] });
await bills.submitPortable(ctx, { id: String(plain.id) });
await bills.decidePortable(asSecretary, { id: String(plain.id), decision: "approve" });

// Record the payment: clears what the period put on the tax accounts.
const owed = lineCents(sheet.filed!.lines as Array<{ line: string; label: string; cents: number; factKeys: string[]; kind: "computed" }>, "113C");
const entryId = await salesTax.recordPaymentPortable(ctx, { id: String(filedId), date: overview.today, accountId: "static_financial_cash", reference: "Online banking" });
const payment = (await db.query("journalLines").collect()).filter((line) => line.journalEntryId === entryId);
assert.ok(postingBalance(payment as unknown as Array<{ side: string; amountCents: number }>).balanced, "the payment entry balances");
const cash = payment.find((line) => line.accountId === "static_financial_cash")!;
assert.equal(cash.side === "credit" ? cash.amountCents : -cash.amountCents, owed, "the bank moves by line 113C");
assert.equal(payment.find((line) => line.accountId === itcAccountId)?.amountCents, 1500, "the ITC account is cleared by the credits claimed");
await assert.rejects(() => salesTax.recordPaymentPortable(ctx, { id: String(filedId), date: overview.today, accountId: "static_financial_cash" }), /already recorded/);

// Reopen (Owner or Admin) unlocks the period.
await assert.rejects(() => salesTax.reopenPortable(ctx, { id: String(filedId), reason: "" }), /why/);
await assert.rejects(() => salesTax.reopenPortable(ctx, { id: String(filedId), reason: "Correcting line 106" }), /Remove the recorded/);
await salesTax.removePaymentPortable(ctx, { id: String(filedId) });
await salesTax.reopenPortable(ctx, { id: String(filedId), reason: "Correcting line 106" });
await bills.decidePortable(asSecretary, { id: String(late.id), decision: "approve" });
overview = await salesTax.overviewPortable(ctx, { societyId: S });
assert.equal(overview.returns.find((row) => row._id === filedId)?.status, "reopened");

// The charity method is only for registered charities.
if (overview.registeredCharity) {
  await salesTax.saveSettingsPortable(ctx, { societyId: S, gstMethod: "charity_net_tax" });
  assert.equal((await salesTax.overviewPortable(ctx, { societyId: S })).settings.gstMethod, "charity_net_tax");
} else {
  await assert.rejects(() => salesTax.saveSettingsPortable(ctx, { societyId: S, gstMethod: "charity_net_tax" }), /registered charit/);
}
// The rebate tab: a qualifying non-profit (45% government funding) claims 50% of its GST.
await salesTax.saveSettingsPortable(ctx, { societyId: S, gstMethod: "regular", publicServiceBody: "npo", fundingYears: [{ fiscalYearEnd: "2027-03-31", governmentFundingCents: 4500000, totalRevenueCents: 10000000 }] });
const rebatePeriod = { societyId: S, kind: "psb_rebate", periodStart: quarter.start, periodEnd: quarter.end };
const rebate = await salesTax.worksheetPortable(ctx, rebatePeriod);
assert.equal(rebate.eligibility?.eligible, true, "45% government funding qualifies");
assert.equal(rebate.needsGst523, true, "a qualifying NPO files GST523-1 each year");
assert.ok(rebate.claimDeadline && rebate.claimDeadline > quarter.end);
assert.equal(lineCents(rebate.lines, "409"), 0, "ITCs claimed on the bill leave nothing to rebate");
const rebateBill = await bills.upsertPortable(ctx, {
  societyId: S, vendorId, billDate, billNumber: "REBATE-1",
  lines: [{ accountId: "static_financial_program_expense", amountCents: 11300, taxCode: "HST_ON", noItc: true }],
});
await bills.submitPortable(ctx, { id: String(rebateBill.id) });
await bills.decidePortable(asSecretary, { id: String(rebateBill.id), decision: "approve" });
const withPurchase = await salesTax.worksheetPortable(ctx, rebatePeriod);
assert.equal(lineCents(withPurchase.lines, "409"), 250, "a B.C. resident recovers only the federal part of eligible HST");
const rebateFact = withPurchase.facts.find((item) => item.sourceId === rebateBill.id)!;
const excluded = await salesTax.worksheetPortable(ctx, { ...rebatePeriod, excludedRebateKeys: [rebateFact.key] });
assert.equal(lineCents(excluded.lines, "409"), 0, "an excluded purchase can still be reviewed but contributes no rebate");
assert.ok(excluded.facts.some((item) => item.key === rebateFact.key));
const rebateId = await salesTax.markFiledPortable(ctx, { ...rebatePeriod, filedDate: overview.today, recordClaim: true });
const claimEntry = (await db.get(rebateId))!.claimJournalEntryId;
assert.ok(claimEntry, "filing created a receivable");
assert.equal((await salesTax.worksheetPortable(ctx, rebatePeriod)).changedSinceFiling, false);
await salesTax.reopenPortable(ctx, { id: String(rebateId), reason: "Review evidence" });
assert.equal((await db.get(claimEntry))?.status, "void", "reopening removes the original claim from posted balances");

await assert.rejects(() => salesTax.saveSettingsPortable(ctx, { societyId: S, fundingYears: [{ fiscalYearEnd: "2027-03-31", governmentFundingCents: 2, totalRevenueCents: 1 }] }), /can't be more/);

// Tenancy: a signed-in (hosted) member can't read or touch another workspace's
// returns. (A trusted local workspace owns every society in its file.)
const hosted: PortableMutationCtx = { ...ctx, principal: { ...ctx.principal, assurance: "verified-jwt" } as PortableMutationCtx["principal"] };
const foreignId = await db.insert("salesTaxReturns", { societyId: "other_society", kind: "gst_hst", periodStart: quarter.start, periodEnd: quarter.end, frequency: "quarterly", status: "filed", lines: [], filedDate: quarter.end, createdAtISO: "", updatedAtISO: "" });
await assert.rejects(() => salesTax.overviewPortable(hosted, { societyId: "other_society" }));
await assert.rejects(() => salesTax.worksheetPortable(hosted, { societyId: "other_society", kind: "gst_hst", periodStart: quarter.start, periodEnd: quarter.end }));
await assert.rejects(() => salesTax.reopenPortable(hosted, { id: String(foreignId), reason: "Not mine" }));
await assert.rejects(() => salesTax.recordPaymentPortable(hosted, { id: String(foreignId), date: overview.today, accountId: "static_financial_cash" }));
assert.ok((await salesTax.overviewPortable(hosted, { societyId: S })).settings, "the member's own workspace still reads");

console.log("Sales tax checks passed: tax codes and splits, bill and bank postings, periods and due dates, GST34 and FIN 400 worked examples, the charity method, the PSB rebate and the 40% test, worksheet drill-down, mark as filed, the period lock, the payment entry and reopen.");
