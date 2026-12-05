// Customer credit gate (npm run test:customer-credit): money a customer paid
// beyond their invoices, or before any invoice, kept as their credit; credit
// applied to a later invoice; credit refunded and matched to its withdrawal;
// unmatching refused once credit is used; a credit note kept as credit; the
// rest of a deposit as other income; the receivables aging tying to the books;
// foreign currencies kept apart; closed periods refusing credits. Every
// amount below is worked out by hand from the invoices and deposits named.
//
// The books, on both bases (shared/customerCredits.ts):
//   credit received   Dr Bank / Cr Customer credits and deposits (a liability)
//   credit applied    Dr Customer credits / Cr Accounts receivable, plus the
//                     invoice's cash-basis recognition (revenue and tax on the date used)
//   credit refunded   Dr Customer credits / Cr Bank
import assert from "node:assert/strict";
import { MemoryDb } from "../shared/portable/memoryDb";
import { makeCapabilities } from "../shared/portable/capabilities";
import type { PortableDoc, PortableMutationCtx } from "../shared/portable/ctx";
import { tables, society } from "../src/lib/staticConvexFixtures";
import { entryCountsForBasis, type AccountingBasis } from "../shared/booksReports";
import { addDays, computeInvoiceTotals, settlementTotals } from "../shared/invoicing";
import { buildAgingReport } from "../shared/agingReport";
import {
  agingCredits,
  availableCreditFor,
  creditApplicable,
  creditBalance,
  creditHistory,
  creditStatementMovements,
  customersWithCreditForOverdue,
  planCreditUse,
  type CustomerCreditLike,
} from "../shared/customerCredits";
import { validateAllocationPlan } from "../shared/bankMatching";
import * as inv from "../shared/functions/invoices";
import * as matching from "../shared/functions/bankMatching";
import * as credits from "../shared/functions/customerCredits";
import * as billingDocuments from "../shared/functions/billingDocuments";
import { TRANSACTION_BACKFILL_SOURCE } from "../shared/functions/accounting";
import { assertStoredTotalsIntact, buildStoredTotals, withLedgerWriter } from "./rollup-probe";

// ---- the pure rules
{
  const base: CustomerCreditLike = { _id: "c1", customerKey: "name:sam", partyKind: "custom", customerName: "Sam", source: "advance_deposit", currency: "CAD", date: "2026-05-01", amountCents: 10000, applications: [], refunds: [] };
  const used: CustomerCreditLike = {
    ...base,
    applications: [
      { key: "a1", invoiceId: "i1", invoiceNumber: "INV-1", paymentKey: "p1", date: "2026-05-10", amountCents: 3000 },
      { key: "a2", invoiceId: "i2", invoiceNumber: "INV-2", paymentKey: "p2", date: "2026-05-12", amountCents: 2000, reversedDate: "2026-05-20" },
    ],
    refunds: [{ key: "r1", date: "2026-06-01", amountCents: 1000, method: "cheque" }],
  };
  assert.deepEqual(creditBalance(used), { originalCents: 10000, usedCents: 3000, refundedCents: 1000, availableCents: 6000, active: true }, "available is the original less live uses and refunds");
  assert.equal(creditBalance(used, "2026-04-30").availableCents, 0, "nothing before it was received");
  assert.equal(creditBalance(used, "2026-05-15").availableCents, 5000, "as of a date, a use reversed later still counts");
  assert.equal(creditBalance(used, "2026-05-20").availableCents, 7000, "and stops counting on its reversal date");
  assert.equal(creditBalance({ ...used, reversedDate: "2026-07-01" }).availableCents, 0, "a reversed credit has nothing left");
  assert.equal(availableCreditFor([used, { ...base, _id: "c2", currency: "USD" }], "name:sam", "CAD"), 6000, "currencies are kept apart");
  assert.deepEqual(planCreditUse([{ ...base, _id: "late", date: "2026-06-01" }, { ...base, _id: "early", amountCents: 4000 }], 5000), [{ creditId: "early", amountCents: 4000 }, { creditId: "late", amountCents: 1000 }], "oldest credit first");
  assert.throws(() => planCreditUse([base], 10001), /only \$100\.00 of credit/);
  assert.throws(() => planCreditUse([{ ...base, date: "2026-06-01" }], 100, "2026-05-31"), /only \$0\.00/, "a credit can't pay before it was received");
  assert.equal(creditApplicable({ balanceCents: 4500, availableCents: 6000 }), 4500, "the lower of the balance and the credit");
  assert.deepEqual(creditHistory(used).map((event) => [event.kind, event.amountCents]), [["received", 10000], ["applied", -3000], ["applied", -2000], ["application_reversed", 2000], ["refunded", -1000]]);
  assert.deepEqual(agingCredits([used], { asOf: "2026-12-31", currency: "CAD" }), [{ partyKey: "name:sam", partyName: "Sam", cents: 6000 }]);
  assert.deepEqual(agingCredits([used], { asOf: "2026-12-31", currency: "USD" }), [], "an aging in another currency has no CAD credit");
  const moves = creditStatementMovements([used], "name:sam", "CAD");
  assert.deepEqual(moves.map((row) => [row.kind, row.chargeCents, row.creditCents]), [["Credit received", 0, 10000], ["Credit refunded", 1000, 0]], "received lowers the balance, a refund raises it; uses are the invoices' own rows");
  assert.deepEqual(customersWithCreditForOverdue([used], [{ customerKey: "name:sam", currency: "CAD", balanceCents: 500 }, { customerKey: "name:pat", currency: "CAD", balanceCents: 500 }]), ["name:sam"]);
  assert.deepEqual(customersWithCreditForOverdue([used], [{ customerKey: "name:sam", currency: "USD", balanceCents: 500 }]), [], "credit in CAD can't pay a USD invoice");
  assert.equal(validateAllocationPlan({ lineCents: -5000, allocatedCents: 0, plan: [{ kind: "credit_refund", id: "c1", amountCents: 5000 }] }), 5000, "a withdrawal can refund a credit");
  assert.throws(() => validateAllocationPlan({ lineCents: -5000, allocatedCents: 0, plan: [{ kind: "credit_refund", id: "c1", amountCents: 2500 }, { kind: "bill", id: "b", amountCents: 2500 }] }), /only among bills/);
}

// ---- the handlers, on a workspace with its own chart of accounts
const seed: Record<string, PortableDoc[]> = JSON.parse(JSON.stringify(tables));
seed.users = seed.users.map((user) => ({ ...user, status: "Active", authIssuer: "https://issuer.test", authSubject: `sub-${user._id}` }));
seed.societies = [JSON.parse(JSON.stringify(society))];
for (const table of ["invoices", "invoiceCatalogItems", "invoiceSettings", "invoiceSeries", "invoiceTemplates", "invoicePriceLists", "repairJobs", "financialAccounts", "financialTransactions", "journalEntries", "journalLines", "accountingFiscalPeriods", "booksSettings", "repairOperations", "bankAccountProfiles", "customerCredits"]) seed[table] = [];
const owner = seed.users.find((user) => user.role === "Owner")!;
const S = String(owner.societyId);
const db = new MemoryDb({ seed });
// The ledger writer around the store, as both runtimes put it (it keeps the stored totals and numbers entries).
const ctx: PortableMutationCtx = withLedgerWriter({
  db,
  principal: { kind: "user", runtime: "test", assurance: "trusted-workspace", subject: `sub-${owner._id}`, issuer: "https://issuer.test", userId: owner._id, societyId: S },
  capabilities: makeCapabilities({}),
  runQuery: async () => { throw new Error("nested"); },
  runMutation: async () => { throw new Error("nested"); },
});
const account = (name: string, accountType: string, subtype?: string, currency = "CAD") => db.insert("financialAccounts", { societyId: S, name, accountType, ...(subtype ? { subtype } : {}), currency });
const AR = await account("Accounts receivable", "Asset", "receivable");
const BANK = await account("Chequing", "Bank");
const USD_BANK = await account("US dollar account", "Bank", undefined, "USD");
const REVENUE = await account("Program fees", "Income");
const DONATIONS = await account("Donations", "Income");
const RETURNS = await account("Sales returns and allowances", "Income");
const GST = await account("GST/HST payable", "Liability", "sales_tax_payable");
const PST = await account("PST payable", "Liability", "pst_payable");
await inv.saveAccountMappingPortable(ctx, { societyId: S, receivableAccountId: AR, defaultRevenueAccountId: REVENUE, taxPayableAccountId: GST, taxAccounts: [{ taxLabel: "PST", accountId: PST }], categoryAccounts: [] });
const connectionId = String(seed.financialConnections[0]._id);
// The stored totals exist before anything posts: every credit posting below must keep them equal to the journal.
const entriesBefore = await buildStoredTotals(ctx, S);
const today = (await inv.workspacePortable(ctx, { societyId: S })).today;
const D = addDays(today, -20);

type EntryRow = { _id: string; societyId: string; source: string; basis?: string; status: string; date: string; sourceExternalId?: string };
type LineRow = { journalEntryId: string; accountId: string; side: string; amountCents: number; financialTransactionId?: string };
/** Debit-positive balance of one account on a basis (posted entries, as of a date). */
async function balance(accountId: string, basis: AccountingBasis, asOf = "9999-12-31") {
  const counted = new Set((await db.query<EntryRow>("journalEntries").collect()).filter((entry) => entry.societyId === S && entry.status === "posted" && entry.date <= asOf && entryCountsForBasis(entry, basis)).map((entry) => entry._id));
  return (await db.query<LineRow>("journalLines").collect()).filter((line) => line.accountId === accountId && counted.has(line.journalEntryId)).reduce((sum, line) => sum + (line.side === "debit" ? line.amountCents : -line.amountCents), 0);
}
async function books(basis: AccountingBasis) {
  const creditAccount = (await credits.customerCreditsPortable(ctx, { societyId: S })).account;
  return {
    bank: await balance(BANK, basis),
    ar: await balance(AR, basis),
    credit: creditAccount ? await balance(creditAccount._id, basis) : 0,
    revenue: await balance(REVENUE, basis),
    donations: await balance(DONATIONS, basis),
    gst: await balance(GST, basis),
    pst: await balance(PST, basis),
  };
}
async function both() { return { accrual: await books("accrual"), cash: await books("cash") }; }
/** What changed between two snapshots of the books, per basis (zeros left out). */
function moved(before: Awaited<ReturnType<typeof both>>, after: Awaited<ReturnType<typeof both>>) {
  const out: Record<string, Record<string, number>> = {};
  for (const basis of ["accrual", "cash"] as const) {
    out[basis] = {};
    for (const key of Object.keys(after[basis]) as Array<keyof typeof after.accrual>) {
      const delta = after[basis][key] - before[basis][key];
      if (delta) out[basis][key] = delta;
    }
  }
  return out;
}
const sameOnBoth = (delta: Record<string, number>) => ({ accrual: delta, cash: delta });

let lines = 0;
async function bankLine(amountCents: number, description: string, date = D, accountId = BANK) {
  lines += 1;
  return String(await db.insert("financialTransactions", { societyId: S, connectionId, accountId, externalId: `credit-check-${lines}`, date, description, amountCents, ...(accountId === USD_BANK ? { currency: "USD" } : {}) }));
}
/** A bank line "Backfill imports" already posted (Dr bank / Cr donations), as most imported lines are. */
async function postedBankLine(amountCents: number, description: string) {
  const id = await bankLine(amountCents, description);
  const at = `${D}T12:00:00.000Z`;
  const entryId = await ctx.db.insert("journalEntries", { societyId: S, date: D, memo: description, source: TRANSACTION_BACKFILL_SOURCE, sourceExternalId: id, basis: "both", status: "posted", postedAtISO: at, createdAtISO: at, updatedAtISO: at });
  await ctx.db.insert("journalLines", { societyId: S, journalEntryId: entryId, accountId: BANK, side: "debit", amountCents, lineOrder: 0, financialTransactionId: id, createdAtISO: at, updatedAtISO: at });
  await ctx.db.insert("journalLines", { societyId: S, journalEntryId: entryId, accountId: DONATIONS, side: "credit", amountCents, lineOrder: 1, financialTransactionId: id, createdAtISO: at, updatedAtISO: at });
  await db.patch(id, { category: "Donations", accountingAccountId: DONATIONS, categorizedBy: "rule" });
  return id;
}
type InvoiceLineInput = { item: string; quantity: number; unitPriceCents: number; taxRatePercent?: number; taxLabel?: string; additionalTaxes?: Array<{ label: string; ratePercent: number }> };
async function sentInvoice(name: string, line: InvoiceLineInput, currency = "CAD", issueDate = D) {
  const id = String(await inv.upsertPortable(ctx, { societyId: S, partyKind: "custom", billToName: name, issueDate, terms: "net_15", currency, lines: [line] }));
  await inv.markSentPortable(ctx, { societyId: S, ids: [id] });
  return id;
}
const invoiceRow = async (id: string) => (await inv.workspacePortable(ctx, { societyId: S })).invoices.find((row) => row._id === id)!;
const creditOf = async (id: string) => (await credits.customerCreditsPortable(ctx, { societyId: S })).credits.find((row) => row._id === id)!;
const get = async (id: string) => (await db.get(id))!;

// ---- 1. A deposit pays an invoice in full and the extra becomes the customer's credit
let before = await both();
const westside = await sentInvoice("Westside Yoga", { item: "Studio rental", quantity: 1, unitPriceCents: 10000, taxRatePercent: 5, taxLabel: "GST", additionalTaxes: [{ label: "PST", ratePercent: 7 }] });
const westsideTaxes = computeInvoiceTotals((await get(westside)).lines, undefined, undefined).taxes.map((tax) => [tax.label, tax.cents]);
assert.deepEqual(westsideTaxes, [["GST", 500], ["PST", 700]], "$100.00 with GST 5% and PST 7%: $112.00");
const overpaid = await bankLine(15000, "E-TRANSFER WESTSIDE YOGA");
{
  const panel = await matching.bankMatchPortable(ctx, { id: overpaid });
  assert.ok(panel.candidates.some((row) => row.id === westside), "the invoice is offered");
  assert.ok(panel.remainder, "and what to do with the rest");
  assert.equal(panel.remainder!.suggestedCustomerKey, "name:westside yoga", "the payer the line names is the default customer");
  await matching.matchBankLinePortable(ctx, { id: overpaid, allocations: [{ kind: "invoice", id: westside, amountCents: 11200 }], remainder: { kind: "credit", customer: { partyKind: "custom", name: "Westside Yoga" } } });
}
assert.deepEqual(moved(before, await both()), sameOnBoth({ bank: 15000, credit: -3800, revenue: -10000, gst: -500, pst: -700 }), "invoice and deposit together, accrual and cash alike: the bank holds the whole $150; $112 paid the invoice ($100 revenue, $5 GST, $7 PST) and $38 is held for the customer, not revenue; receivables back to zero");
{
  const row = await invoiceRow(westside);
  assert.deepEqual([row.status, row.balanceCents], ["paid", 0], "the invoice is paid in full");
  assert.deepEqual(computeInvoiceTotals(row.lines, row.discount, row.money).taxes.map((tax) => [tax.label, tax.cents]), westsideTaxes, "its sales tax is unchanged");
  const after = await matching.bankMatchPortable(ctx, { id: overpaid });
  assert.deepEqual([after.lineCents, after.allocatedCents, after.remainingCents, after.open], [15000, 15000, 0, false], "the whole line is applied");
  assert.deepEqual(after.applications.map((row) => [row.kind, row.amountCents]), [["invoice", 11200], ["customer_credit", 3800]]);
  const credit = (await credits.customerCreditsPortable(ctx, { societyId: S })).credits[0];
  assert.deepEqual([credit.source, credit.customerKey, credit.amountCents, credit.availableCents, credit.financialTransactionId], ["overpayment", "name:westside yoga", 3800, 3800, overpaid]);
  assert.match(String(credit.reason), /INV-/, "it says which invoice was overpaid");
  assert.ok(!row.needsAction.some((flag) => flag.code === "deposit_mismatch"), "the invoice isn't flagged: the deposit is fully accounted for");
  await assert.rejects(() => matching.unmatchBankLinePortable(ctx, { id: overpaid, kind: "invoice", documentId: westside, paymentKey: row.payments[0].key }), /kept as customer credit/, "the invoice holding the line can't leave while the credit rides on it");
}
const westsideCredit = (await credits.customerCreditsPortable(ctx, { societyId: S })).credits.find((row) => row.customerKey === "name:westside yoga")!._id;

// ---- 2. A deposit with no invoice at all becomes a deposit received in advance
const northsideLine = await postedBankLine(20000, "CHQ DEP NORTHSIDE THEATRE");
before = await both();
assert.equal(before.accrual.donations, -20000, "the line was in the books as a donation");
{
  const panel = await matching.bankMatchPortable(ctx, { id: northsideLine });
  assert.equal(panel.remainder?.incomeAllowed, false, "with no invoice, the rest can't be called other income (categorize it instead)");
  await assert.rejects(() => matching.matchBankLinePortable(ctx, { id: northsideLine, allocations: [], remainder: { kind: "income" } }), /Categorize it instead/);
  await matching.matchBankLinePortable(ctx, { id: northsideLine, allocations: [], remainder: { kind: "credit", customer: { partyKind: "custom", name: "Northside Theatre" } } });
}
assert.deepEqual(moved(before, await both()), sameOnBoth({ credit: -20000, donations: 20000 }), "the bank still holds the $200 once; it is a customer's deposit now, not a donation");
const northsideCredit = (await credits.customerCreditsPortable(ctx, { societyId: S })).credits.find((row) => row.customerKey === "name:northside theatre")!;
assert.equal(northsideCredit.source, "advance_deposit");
{
  const txn = await get(northsideLine);
  assert.deepEqual([txn.matchedKind, txn.matchedId, txn.accountingAccountId], ["customer_credit", northsideCredit._id, northsideCredit.accountId], "the line is the credit's");
  assert.equal((await get(String((await get(northsideCredit._id)).voidedTransactionEntryId))).status, "void", "its own posting was taken over");
}

// ---- 3. Applying credit to a later invoice pays it and lowers the liability
before = await both();
const northside = await sentInvoice("Northside Theatre", { item: "Hall rental", quantity: 1, unitPriceCents: 15000, taxRatePercent: 5, taxLabel: "GST" }, "CAD", today);
await assert.rejects(() => credits.applyCustomerCreditPortable(ctx, { id: northside, amountCents: 15751, date: today }), /more than the \$157\.50 balance/);
await credits.applyCustomerCreditPortable(ctx, { id: northside, amountCents: 15750, date: today });
assert.deepEqual(moved(before, await both()), sameOnBoth({ credit: 15750, revenue: -15000, gst: -750 }), "invoice and credit together: accrual books the $150 revenue and $7.50 GST when issued and the liability pays the receivable; cash recognises them when the credit is used; receivables net to zero on both");
{
  const row = await invoiceRow(northside);
  assert.deepEqual([row.status, row.balanceCents], ["paid", 0]);
  const payment = row.payments[0];
  assert.deepEqual([payment.kind, payment.method, payment.financialTransactionId, payment.customerCreditId], ["customer_credit", "customer_credit", undefined, northsideCredit._id], "a payment of kind customer credit, with no bank line");
  assert.equal(settlementTotals(row.payments).customerCreditCents, 15750, "shown as paid by credit");
  assert.ok(!row.needsAction.some((flag) => flag.code === "deposit_unlinked"), "it isn't flagged as a deposit to link");
  assert.equal((await creditOf(northsideCredit._id)).availableCents, 4250, "$200 less $157.50 is left");
}
const extra = await sentInvoice("Northside Theatre", { item: "Extra hours", quantity: 1, unitPriceCents: 10000 }, "CAD", today);
await assert.rejects(() => credits.applyCustomerCreditPortable(ctx, { id: extra, amountCents: 5000, date: today }), /only \$42\.50 of credit/, "never more than the credit");
assert.equal((await invoiceRow(extra)).availableCreditCents, 4250, "the open invoice knows its customer has credit");

// ---- 4. Unmatching the deposit: refused once the credit is used, and clean before
await assert.rejects(() => matching.unmatchBankLinePortable(ctx, { id: northsideLine, kind: "customer_credit", documentId: northsideCredit._id }), /used on invoices/, "a used credit can't be unmatched");
before = await both();
await matching.unmatchBankLinePortable(ctx, { id: overpaid, kind: "customer_credit", documentId: westsideCredit });
assert.deepEqual(moved(before, await both()), sameOnBoth({ bank: -3800, credit: 3800 }), "unmatched before use: the credit is reversed and only the invoice's $112 stays in the bank");
{
  const panel = await matching.bankMatchPortable(ctx, { id: overpaid });
  assert.deepEqual([panel.remainingCents, panel.open], [3800, true], "the $38 is open to match again");
  assert.equal((await creditOf(westsideCredit)).reversedDate, today);
}
// The rest as other income, then taken back.
before = await both();
await matching.matchBankLinePortable(ctx, { id: overpaid, allocations: [], remainder: { kind: "income" } });
const otherIncome = (await db.query<PortableDoc>("financialAccounts").collect()).find((row) => row.societyId === S && row.subtype === "other_income")!;
assert.equal(otherIncome.name, "Other income", "created on first use");
assert.deepEqual(moved(before, await both()), sameOnBoth({ bank: 3800 }), "the rest is in the bank once");
assert.equal(await balance(otherIncome._id, "accrual"), -3800);
assert.equal(await balance(otherIncome._id, "cash"), -3800);
const incomeApplication = (await matching.bankMatchPortable(ctx, { id: overpaid })).applications.find((row) => row.kind === "other_income")!;
assert.equal(incomeApplication.label, "Other income");
await matching.unmatchBankLinePortable(ctx, { id: overpaid, kind: "other_income", documentId: incomeApplication.id });
assert.equal(await balance(otherIncome._id, "accrual"), 0, "unmatched: reversed");
// Kept as credit again for the next steps.
await matching.matchBankLinePortable(ctx, { id: overpaid, allocations: [], remainder: { kind: "credit", customer: { partyKind: "custom", name: "Westside Yoga" } } });
const westsideCredit2 = (await credits.customerCreditsPortable(ctx, { societyId: S })).credits.find((row) => row.customerKey === "name:westside yoga" && !row.reversedDate)!;
assert.equal(westsideCredit2.availableCents, 3800);

// ---- 5. Refunding credit clears it against the bank
{
  before = await both();
  const refundKey = await credits.refundCustomerCreditPortable(ctx, { id: northsideCredit._id, amountCents: 4250, date: today, method: "cheque", reference: "CHQ 42", cashAccountId: BANK });
  assert.deepEqual(moved(before, await both()), sameOnBoth({ bank: -4250, credit: 4250 }), "the refund is paid from the bank and clears the liability");
  assert.equal((await creditOf(northsideCredit._id)).availableCents, 0);
  // The cheque clears the bank: matched from the withdrawal, the refund is linked, not counted twice.
  const cheque = await bankLine(-4250, "CHQ 0042 NORTHSIDE THEATRE", today);
  const panel = await matching.bankMatchPortable(ctx, { id: cheque });
  const offered = panel.candidates.find((row) => row.kind === "credit_refund" && row.id === northsideCredit._id);
  assert.ok(offered, "an open customer credit is offered when the payee matches");
  assert.ok(offered!.reasons.includes("Payee matches the customer"));
  before = await both();
  await matching.matchBankLinePortable(ctx, { id: cheque, allocations: [{ kind: "credit_refund", id: northsideCredit._id, amountCents: 4250 }] });
  assert.deepEqual(moved(before, await both()), sameOnBoth({}), "linking the recorded refund moves nothing: the $42.50 leaves the bank once");
  const refund = (await creditOf(northsideCredit._id)).refunds.find((row) => row.key === refundKey)!;
  assert.equal(refund.financialTransactionId, cheque, "the refund is linked to its withdrawal");
  assert.equal((await get(cheque)).matchedKind, "credit_refund");
  // Unmatching the refund gives the credit back and the line its own state.
  await matching.unmatchBankLinePortable(ctx, { id: cheque, kind: "credit_refund", documentId: northsideCredit._id, paymentKey: refundKey });
  assert.equal((await creditOf(northsideCredit._id)).availableCents, 4250);
  assert.equal((await get(cheque)).matchedKind, undefined);
  // Matched straight from the withdrawal this time.
  before = await both();
  await matching.matchBankLinePortable(ctx, { id: cheque, allocations: [{ kind: "credit_refund", id: northsideCredit._id, amountCents: 4250 }] });
  assert.deepEqual(moved(before, await both()), sameOnBoth({ bank: -4250, credit: 4250 }));
  assert.equal((await creditOf(northsideCredit._id)).availableCents, 0);
  await assert.rejects(() => matching.unmatchBankLinePortable(ctx, { id: northsideLine, kind: "customer_credit", documentId: northsideCredit._id }), /used and refunded/);
}

// ---- 6. Credit applied automatically to new invoices (invoice settings), and taken back off
{
  const settings = (await inv.workspacePortable(ctx, { societyId: S })).settings;
  await inv.saveSettingsPortable(ctx, { societyId: S, prefix: settings.prefix, nextNumber: settings.nextNumber, defaultTerms: settings.defaultTerms, autoApplyCredit: true });
  const next = await sentInvoice("Westside Yoga", { item: "Studio rental", quantity: 1, unitPriceCents: 3000 }, "CAD", today);
  const row = await invoiceRow(next);
  assert.deepEqual([row.status, row.payments[0]?.kind, row.payments[0]?.amountCents], ["paid", "customer_credit", 3000], "finalizing takes the customer's credit when the setting is on");
  assert.equal((await creditOf(westsideCredit2._id)).availableCents, 800);
  await inv.removePaymentPortable(ctx, { id: next, paymentKey: row.payments[0].key, reason: "Customer asked to keep the credit" });
  assert.equal((await creditOf(westsideCredit2._id)).availableCents, 3800, "reversing the payment gives the credit back");
  assert.equal((await invoiceRow(next)).balanceCents, 3000);
  await inv.saveSettingsPortable(ctx, { societyId: S, prefix: settings.prefix, nextNumber: (await inv.workspacePortable(ctx, { societyId: S })).settings.nextNumber, defaultTerms: settings.defaultTerms, autoApplyCredit: false });
  const off = await sentInvoice("Westside Yoga", { item: "Studio rental", quantity: 1, unitPriceCents: 1000 }, "CAD", today);
  assert.equal((await invoiceRow(off)).paidCents, 0, "off by default: nothing is applied");
}

// ---- 7. A credit note on a paid invoice kept as the customer's credit
{
  const harbour = await sentInvoice("Harbour Rowing", { item: "Boat storage", quantity: 1, unitPriceCents: 10000 });
  await inv.recordPaymentPortable(ctx, { id: harbour, date: D, amountCents: 10000, method: "cheque", depositAccountId: BANK });
  await inv.recordAdjustmentPortable(ctx, { id: harbour, kind: "credit", date: today, amountCents: 2000, note: "Two weeks unused", idempotencyKey: "harbour-credit-note" });
  assert.equal((await invoiceRow(harbour)).balanceCents, -2000, "overpaid by the credit note");
  before = await both();
  const creditId = await credits.keepOverpaymentAsCreditPortable(ctx, { id: harbour, date: today });
  assert.deepEqual(moved(before, await both()), { accrual: { ar: 2000, credit: -2000 }, cash: { credit: -2000, revenue: 2000 } }, "accrual: the overpaid receivable becomes the liability; cash: the $20 received but now owed back comes out of revenue");
  assert.equal((await invoiceRow(harbour)).balanceCents, 0);
  const credit = await creditOf(creditId);
  assert.deepEqual([credit.source, credit.amountCents, credit.sourceInvoiceNumber], ["credit_note", 2000, (await get(harbour)).number]);
  assert.equal(await balance(REVENUE, "accrual") - before.accrual.revenue, 0);
  before = await both();
  await credits.reverseCustomerCreditPortable(ctx, { id: creditId, reason: "Refunding by cheque instead" });
  assert.deepEqual(moved(before, await both()), { accrual: { ar: -2000, credit: 2000 }, cash: { credit: 2000, revenue: -2000 } }, "reversing it puts the invoice back as it was");
  assert.equal((await invoiceRow(harbour)).balanceCents, -2000);
}

// ---- 8. Foreign currencies don't mix
{
  const usd = await sentInvoice("Northside Theatre", { item: "Touring fee", quantity: 1, unitPriceCents: 5000 }, "USD", today);
  await assert.rejects(() => credits.applyCustomerCreditPortable(ctx, { id: usd, amountCents: 100, date: today }), /kept in CAD and can't pay a USD invoice/);
  const usdLine = await bankLine(5000, "WIRE NORTHSIDE THEATRE", today, USD_BANK);
  await assert.rejects(() => matching.matchBankLinePortable(ctx, { id: usdLine, allocations: [], remainder: { kind: "credit", customer: { partyKind: "custom", name: "Northside Theatre" } } }), /books currency, CAD/);
  assert.equal((await invoiceRow(usd)).availableCreditCents, 0, "a USD invoice sees no CAD credit");
}

// ---- 9. A closed period refuses a credit dated inside it
{
  const closedThrough = addDays(today, -60);
  await db.insert("booksSettings", { societyId: S, closeDate: closedThrough, createdAtISO: `${today}T00:00:00Z`, updatedAtISO: `${today}T00:00:00Z` });
  await assert.rejects(() => credits.recordCustomerCreditPortable(ctx, { societyId: S, customer: { partyKind: "custom", name: "Lakeside Arts" }, amountCents: 1500, date: addDays(closedThrough, -1), reason: "Goodwill", offsetAccountId: RETURNS }), /closed/i);
  const early = await bankLine(2500, "E-TRANSFER LAKESIDE ARTS", addDays(closedThrough, -2));
  await assert.rejects(() => matching.matchBankLinePortable(ctx, { id: early, allocations: [], remainder: { kind: "credit", customer: { partyKind: "custom", name: "Lakeside Arts" } } }), /closed/i);
  assert.equal((await get(early)).matchedKind, undefined, "nothing was kept");
  const manual = await credits.recordCustomerCreditPortable(ctx, { societyId: S, customer: { partyKind: "custom", name: "Lakeside Arts" }, amountCents: 1500, date: today, reason: "Goodwill for a cancelled booking", offsetAccountId: RETURNS });
  assert.equal((await creditOf(manual)).availableCents, 1500, "an open date takes it");
  assert.equal(await balance(RETURNS, "accrual"), 1500);
  assert.equal(await balance(RETURNS, "cash"), 1500, "a credit given by hand is charged on both bases, as the liability is");
}

// ---- 10. Receivables aging: unapplied credit is its own column and the total ties to the books
{
  const records = (await db.query<PortableDoc>("invoices").collect()).filter((row) => row.societyId === S);
  const held = await credits.loadCustomerCredits(ctx, S);
  const report = buildAgingReport(records, { kind: "receivable", asOf: today, currency: "CAD", credits: held });
  const ledger = await books("accrual");
  assert.ok(report.hasCredits);
  assert.equal(report.totals.unappliedCreditCents, ledger.credit, "the credit column is the liability");
  assert.equal(report.totals.totalCents, ledger.ar + ledger.credit, "the total owed is receivables less customer credits, to the cent");
  const lakeside = report.rows.find((row) => row.name === "Lakeside Arts")!;
  assert.deepEqual([lakeside.unappliedCreditCents, lakeside.totalCents, lakeside.documents.length], [-1500, -1500, 0], "a customer holding only credit has a row of their own");
  const westsideRow = report.rows.find((row) => row.name === "Westside Yoga")!;
  assert.equal(westsideRow.unappliedCreditCents, -3800);
  const usd = buildAgingReport(records, { kind: "receivable", asOf: today, currency: "USD", credits: held });
  assert.equal(usd.totals.unappliedCreditCents, 0, "the USD aging has no CAD credit");
  const earlier = buildAgingReport(records, { kind: "receivable", asOf: addDays(D, -1), currency: "CAD", credits: held });
  assert.equal(earlier.totals.unappliedCreditCents, 0, "as of a date before the deposits, there was no credit");
  // The Board report's aging summary is the same report laid out for the board: it agrees with the Reports page.
  const { agingTable } = await import("../src/features/financials/boardReport/boardReportTables");
  const board = agingTable(report, []);
  const boardTotal = board.rows.find((row) => row.id === "total")!;
  assert.ok(board.columns.some((column) => column.id === "credit" && column.label === "Unapplied credit"), "the board's aging has the Unapplied credit column");
  assert.equal(board.columns.find((column) => column.id === "total")?.label, "Net owed");
  assert.equal(boardTotal.values?.credit, report.totals.unappliedCreditCents, "the board's credit total is the Reports page's");
  assert.equal(boardTotal.values?.total, report.totals.totalCents, "the board's receivables total is the Reports page's (open invoices less unapplied credit)");
  assert.equal(board.rows.filter((row) => row.id !== "total").reduce((sum, row) => sum + (row.values?.total ?? 0), 0), report.totals.totalCents, "the board's customer rows add up to it");
  // And the exports the Reports page offers carry the same column and total.
  const { agingSheet, agingPdfData } = await import("../src/features/financials/reports/agingExport");
  const sheet = agingSheet(report, ["Receivables aging"]);
  assert.ok(sheet.columns.some((column) => column.header === "Unapplied credit"), "Excel and CSV have the credit column");
  const sheetTotal = sheet.rows[sheet.rows.length - 1];
  assert.ok(!Array.isArray(sheetTotal) && sheetTotal.cells.includes(report.totals.unappliedCreditCents) && sheetTotal.cells.includes(report.totals.totalCents), "and its total row carries the credit and the net total");
  const pdf = agingPdfData(report, []);
  assert.ok(pdf.columns.some((column) => column.label === "Unapplied credit"), "the PDF has the credit column");
}

// ---- 11. Customer statements: credit received, paid by credit, refunded
{
  const statement = await billingDocuments.customerStatementPortable(ctx, { societyId: S, customerKey: "name:northside theatre", currency: "CAD", from: addDays(D, -1), to: today });
  const kinds = statement.rows.map((row) => row.kind);
  assert.ok(kinds.includes("Credit received") && kinds.includes("Paid by credit") && kinds.includes("Credit refunded"), "the credit and its use appear");
  assert.equal(statement.closingCents, 10000, "invoices $157.50 + $100, less $200 received, plus $42.50 refunded (once linked, once from the line, one reversed): $100 still owed");
  const lakeside = await billingDocuments.customerStatementPortable(ctx, { societyId: S, customerKey: "name:lakeside arts", currency: "CAD", from: addDays(D, -1), to: today });
  assert.equal(lakeside.closingCents, -1500, "a customer with only credit gets a statement too, in credit");
}

// ---- 12. Customers list and "Needs you"
{
  const ws = await inv.workspacePortable(ctx, { societyId: S });
  assert.equal(ws.customers.find((row) => row.key === "name:westside yoga")?.creditCents, 3800, "the customers list shows each customer's credit");
  assert.equal(ws.customers.find((row) => row.key === "name:lakeside arts")?.creditCents, 1500, "including one with no invoice yet");
  const { needsYouPortable } = await import("../shared/functions/financeHome");
  const none = await needsYouPortable(ctx, { societyId: S });
  assert.equal(none.counts.creditForOverdue, undefined, "no line while no invoice of a customer with credit is overdue");
  const late = await sentInvoice("Westside Yoga", { item: "Late fee", quantity: 1, unitPriceCents: 2500 }, "CAD", addDays(today, -40));
  assert.ok(late);
  const counts = (await needsYouPortable(ctx, { societyId: S })).counts;
  assert.equal(counts.creditForOverdue?.count, 1, "1 customer has credit that could pay an overdue invoice");
}

// Every posting above (credit received, given, applied, refunded, reversed) is numbered and kept in the stored totals.
const compared = await assertStoredTotalsIntact(ctx, S, "customer credit", entriesBefore);
console.log(`customer credit: ok (${compared} entries numbered and kept in the stored totals)`);
