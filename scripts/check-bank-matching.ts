// Bank-line matching gate (npm run test:bank-matching): the invoice-number
// signal in deposit suggestions (the forms people type into an e-Transfer
// message, and near misses that must not match), the ranking and plan rules
// of the transaction panel's "Match to…" section, and the portable handlers on
// the demo seed: one deposit paying two invoices (both paid, the books right,
// the line fully applied), a part allocation, unmatching one application
// while the other stays, a deposit the books already posted shared and then
// released in either order, and receivables totals moving only by the payments.
import assert from "node:assert/strict";
import { invoiceNumberMentioned, scoreBankMatch, suggestPaymentTransactions, summarizeCustomers } from "../shared/invoicing";
import { allocationTotals, paymentMethodForLine, rankMatchCandidates, storedAllocations, validateAllocationPlan } from "../shared/bankMatching";
import { invoicePaymentText, defaultInvoicePayments } from "../shared/invoicePaymentMethods";
import type { PortableDoc, PortableMutationCtx } from "../shared/portable/ctx";

// ---- the invoice number, as people type it
{
  for (const text of ["INV-0042", "inv 42", "#42", "Invoice 0042", "invoice no. 42", "Payment for INV0042 thanks", "e-transfer re: inv#42", "INVOICE NUMBER 42", "Dues (#0042)"]) {
    assert.ok(invoiceNumberMentioned("INV-0042", text), `"${text}" quotes INV-0042`);
  }
  for (const text of ["#420", "INV-00421", "inv 142", "1042", "42", "12#42", "Invoices 42", "INV-0043", ""]) {
    assert.ok(!invoiceNumberMentioned("INV-0042", text), `"${text}" does not quote INV-0042`);
  }
  assert.ok(invoiceNumberMentioned("DUES-7", "dues 7 for Sam"), "a workspace's own prefix counts as a label");
  assert.ok(invoiceNumberMentioned("INV-0042", undefined, "Westside Yoga", "memo: invoice 42"), "the memo is searched too");
  assert.ok(!invoiceNumberMentioned(undefined, "INV-0042"));

  const invoice = { issueDate: "2026-04-01", dueDate: "2026-04-30", totalCents: 50400, balanceCents: 50400, billToName: "Westside Yoga", number: "INV-0042" };
  const ranked = suggestPaymentTransactions(invoice, [
    { _id: "quoted", date: "2026-05-20", amountCents: 50400, description: "INTERAC E-TRANSFER", memo: "inv 42" },
    { _id: "plain", date: "2026-05-20", amountCents: 50400, description: "INTERAC E-TRANSFER" },
    { _id: "nearMiss", date: "2026-05-20", amountCents: 50400, description: "INTERAC E-TRANSFER #420" },
  ]);
  assert.equal(ranked[0]._id, "quoted", "the deposit quoting the invoice number ranks first");
  assert.equal(ranked.find((row) => row._id === "plain")?.score, ranked.find((row) => row._id === "nearMiss")?.score, "a longer number scores like no number at all");
  assert.ok(ranked[0].reasons.includes("INV-0042 quoted in the bank details"), "and says why");
  const partWithNumber = scoreBankMatch({ amountCents: 20000, date: "2026-04-28", description: "Payment INV-0042" }, { balanceCents: 50400, dueDate: "2026-04-30", number: "INV-0042" });
  assert.ok(partWithNumber && partWithNumber.score >= 30 && partWithNumber.numberMentioned, "a part payment quoting the number still clears the bar");
  assert.equal(scoreBankMatch({ amountCents: 99900, date: "2026-04-28", description: "DEPOSIT" }, { balanceCents: 50400, dueDate: "2026-04-30", number: "INV-0042" }), null, "a larger deposit without the number is not this invoice's payment");
}

// ---- customers: the last cash payment received
{
  const [customer] = summarizeCustomers([{ partyKind: "custom", billToName: "Lakeside Arts", status: "paid", totalCents: 10000, balanceCents: 0, issueDate: "2026-01-05", payments: [
    { date: "2026-02-01", amountCents: 6000 },
    { date: "2026-03-01", amountCents: 4000, reversedDate: "2026-03-02" },
    { date: "2026-04-01", amountCents: 4000, kind: "credit" },
  ] }]);
  assert.equal(customer.lastPaidDate, "2026-02-01", "reversed payments and credits don't count as paid");
}

// ---- payment instructions ask payers to quote the number (new invoices only)
{
  const methods = [{ id: "et", name: "E-transfer", type: "e_transfer" as const, details: "pay@example.org" }];
  assert.match(invoicePaymentText({ number: "INV-0042", askPaymentReference: true, paymentMethods: methods }), /Please include INV-0042 in your e-Transfer message or payment reference/);
  assert.doesNotMatch(invoicePaymentText({ number: "INV-0042", paymentMethods: methods }), /Please include/, "an invoice made before the request renders as it was sent");
  assert.equal(invoicePaymentText({ number: "INV-0042", askPaymentReference: true }), "", "no payment methods, no request");
  assert.equal(defaultInvoicePayments(null).askPaymentReference, true, "on by default");
  assert.equal(defaultInvoicePayments({ askPaymentReference: false }).askPaymentReference, false);
}

// ---- allocation rules and ranking
{
  assert.deepEqual(storedAllocations({ amountCents: 5000, matchedKind: "invoice", matchedId: "inv_1" }), [{ kind: "invoice", id: "inv_1", amountCents: 5000 }], "an old single link reads as an allocation of one");
  assert.deepEqual(storedAllocations({ amountCents: 5000, matchedKind: "manual", matchedId: "manual" }), [], "a statement match is not an allocation");
  assert.deepEqual(allocationTotals(10000, [{ amountCents: 6000 }]), { lineCents: 10000, allocatedCents: 6000, remainingCents: 4000 });
  assert.equal(validateAllocationPlan({ lineCents: 10000, allocatedCents: 0, plan: [{ kind: "invoice", id: "a", amountCents: 6000 }, { kind: "invoice", id: "b", amountCents: 4000 }] }), 10000);
  assert.throws(() => validateAllocationPlan({ lineCents: 10000, allocatedCents: 6000, plan: [{ kind: "invoice", id: "b", amountCents: 4001 }] }), /more than the \$40\.00 left/);
  assert.throws(() => validateAllocationPlan({ lineCents: 10000, allocatedCents: 0, plan: [{ kind: "invoice", id: "a", amountCents: 0 }] }), /above zero/);
  assert.throws(() => validateAllocationPlan({ lineCents: 10000, allocatedCents: 0, plan: [{ kind: "invoice", id: "a", amountCents: 100 }, { kind: "invoice", id: "a", amountCents: 100 }] }), /once/);
  assert.equal(validateAllocationPlan({ lineCents: -10000, allocatedCents: 0, plan: [{ kind: "bill", id: "a", amountCents: 5000 }, { kind: "bill", id: "b", amountCents: 5000 }] }), 10000, "one withdrawal can pay several bills");
  assert.equal(validateAllocationPlan({ lineCents: -10000, allocatedCents: 6000, plan: [{ kind: "bill", id: "b", amountCents: 4000 }], appliedKinds: ["bill"] }), 4000, "what is left can go to another bill");
  assert.throws(() => validateAllocationPlan({ lineCents: -10000, allocatedCents: 0, plan: [{ kind: "bill", id: "a", amountCents: 5000 }, { kind: "claim", id: "b", amountCents: 5000 }] }), /only among bills/);
  assert.throws(() => validateAllocationPlan({ lineCents: -10000, allocatedCents: 6000, plan: [{ kind: "bill", id: "a", amountCents: 4000 }], appliedKinds: ["payment_batch"] }), /only among bills/, "a line a batch took stays the batch's");
  assert.throws(() => validateAllocationPlan({ lineCents: -10000, allocatedCents: 0, plan: [{ kind: "bill", id: "a", amountCents: 6000 }, { kind: "bill", id: "b", amountCents: 5000 }] }), /more than the \$100\.00 left/);
  {
    const out = { amountCents: -10000, date: "2026-05-02", description: "CHQ 104 HYDRO" };
    const billBase = { kind: "bill" as const, matchable: true, earliestDate: "2026-04-01", dueDate: "2026-05-01" };
    const bills = rankMatchCandidates(out, 10000, [
      { ...billBase, id: "h1", label: "Hydro · bill 1", number: "1", name: "Hydro", balanceCents: 7000 },
      { ...billBase, id: "h2", label: "Hydro · bill 2", number: "2", name: "Hydro", balanceCents: 3000 },
    ]);
    assert.equal(bills.find((row) => row.id === "h1")?.pairsWithId, "h2", "two bills that add up to a withdrawal are paired");
    assert.ok(bills.find((row) => row.id === "h1")!.reasons[0].includes("adds up to the withdrawal"));
    assert.equal(bills.find((row) => row.id === "h2")?.suggestedCents, 3000, "each bill defaults to its balance");
  }
  assert.throws(() => validateAllocationPlan({ lineCents: 10000, allocatedCents: 0, plan: [{ kind: "bill", id: "a", amountCents: 100 }] }), /invoices/);
  const line = { amountCents: 10000, date: "2026-05-02", description: "E-TRANSFER R PATEL" };
  const base = { kind: "invoice" as const, matchable: true, earliestDate: "2026-04-01", dueDate: "2026-05-01" };
  const ranked = rankMatchCandidates(line, 10000, [
    { ...base, id: "a", label: "INV-0010 · R Patel", number: "INV-0010", name: "R Patel", balanceCents: 6000 },
    { ...base, id: "b", label: "INV-0011 · R Patel", number: "INV-0011", name: "R Patel", balanceCents: 4000 },
    { ...base, id: "exact", label: "INV-0012 · Other", number: "INV-0012", name: "Someone Else", balanceCents: 10000 },
    { ...base, id: "far", label: "INV-0013 · Nobody", number: "INV-0013", name: "Nobody", balanceCents: 25000, dueDate: "2025-01-01" },
  ]);
  assert.equal(ranked[0].id, "exact", "an exact amount ranks first");
  assert.ok(ranked.some((row) => row.id === "a" && row.pairsWithId === "b") && ranked.some((row) => row.id === "b" && row.pairsWithId === "a"), "two invoices adding up to the deposit are paired");
  assert.ok(ranked.find((row) => row.id === "a")!.reasons[0].startsWith("With INV-0011"), "and say so");
  assert.equal(ranked.find((row) => row.id === "a")!.suggestedCents, 6000, "a match applies the invoice's balance by default");
  assert.equal(paymentMethodForLine({ description: "INTERAC E-TRANSFER FROM SAM" }), "e_transfer");
  assert.equal(paymentMethodForLine({ description: "CHQ DEP 104" }), "cheque");
}

// ---- portable handlers on the demo seed
const { tables, society } = await import("../src/lib/staticConvexFixtures");
const { MemoryDb } = await import("../shared/portable/memoryDb");
const { makeCapabilities } = await import("../shared/portable/capabilities");
const inv = await import("../shared/functions/invoices");
const matching = await import("../shared/functions/bankMatching");
const { ledgerBalance } = await import("../shared/invoiceLedger");
const { journalBasisOf } = await import("../shared/booksReports");

type Row = PortableDoc;
const seed: Record<string, Row[]> = {};
for (const [key, rows] of Object.entries(tables as Record<string, Row[]>)) seed[key] = JSON.parse(JSON.stringify(rows));
seed.users = seed.users.map((user) => ({ ...user, status: "Active", authIssuer: "https://issuer.test", authSubject: `sub-${user._id}` }));
seed.societies = [JSON.parse(JSON.stringify(society))];
const db = new MemoryDb({ seed });
const owner = seed.users.find((user) => user.role === "Owner")!;
const S = String(owner.societyId);
const ctx: PortableMutationCtx = {
  db,
  principal: { kind: "user", runtime: "test", assurance: "trusted-workspace", subject: `sub-${owner._id}`, issuer: "https://issuer.test", userId: owner._id, societyId: S },
  capabilities: makeCapabilities({}),
  runQuery: async () => { throw new Error("nested"); },
  runMutation: async () => { throw new Error("nested"); },
};
const AR = "static_financial_ar";
const get = async (id: string) => (await db.get(id))!;
type EntryRow = { _id: string; societyId: string; source: string; sourceExternalId?: string; basis?: string; status: string; date: string };
type LineRow = { _id: string; journalEntryId: string; accountId: string; side: string; amountCents: number; lineOrder: number; financialTransactionId?: string };
const entries = async () => (await db.query<EntryRow>("journalEntries").collect()).filter((entry) => entry.societyId === S);
const allLines = async () => db.query<LineRow>("journalLines").collect();
const linesOf = async (entryId: string) => (await allLines()).filter((row) => row.journalEntryId === entryId);
const balance = async (accountId: string) => {
  const counted = new Set((await entries()).filter((entry) => entry.status === "posted" && journalBasisOf(entry) !== "cash-only").map((entry) => entry._id));
  return (await allLines()).filter((row) => row.accountId === accountId && counted.has(row.journalEntryId)).reduce((sum, row) => sum + (row.side === "debit" ? row.amountCents : -row.amountCents), 0);
};
const workspace = () => inv.workspacePortable(ctx, { societyId: S });
const invoiceRow = async (id: string) => (await workspace()).invoices.find((row) => row._id === id)!;
let ws = await workspace();
const today = ws.today;

// A bank account and feed connection the demo already uses for deposits.
const template = (await db.query<Row>("financialTransactions").collect()).find((txn) => txn.societyId === S && Number(txn.amountCents) > 0 && txn.connectionId && txn.accountId)!;
const bankAccountId = String(template.accountId);
let lineCount = 0;
async function deposit(amountCents: number, description: string) {
  lineCount += 1;
  return String(await db.insert("financialTransactions", { societyId: S, connectionId: template.connectionId, accountId: template.accountId, externalId: `bank-matching-${lineCount}`, date: today, description, amountCents }));
}
async function sentInvoice(name: string, cents: number) {
  const id = await inv.upsertPortable(ctx, { societyId: S, partyKind: "custom", billToName: name, issueDate: today, terms: "net_15", lines: [{ item: "Membership dues", quantity: 1, unitPriceCents: cents }] });
  await inv.markSentPortable(ctx, { societyId: S, ids: [String(id)] });
  return String(id);
}

// One deposit pays two invoices: both paid, the books right, the line fully applied.
{
  const outstandingBefore = ws.summary.outstandingCents;
  const a = await sentInvoice("Priya Shah family", 6000);
  const b = await sentInvoice("Priya Shah family", 4000);
  ws = await workspace();
  assert.equal(ws.summary.outstandingCents, outstandingBefore + 10000);
  const arBefore = await balance(AR);
  const bankBefore = await balance(bankAccountId);
  const line = await deposit(10000, `INTERAC E-TRANSFER P SHAH ${(await invoiceRow(a)).number}`);

  const panel = await matching.bankMatchPortable(ctx, { id: line });
  assert.deepEqual([panel.lineCents, panel.allocatedCents, panel.remainingCents, panel.open], [10000, 0, 10000, true]);
  const first = panel.candidates.find((row) => row.id === a)!;
  assert.ok(first, "the invoice is offered");
  assert.ok(first.reasons.some((reason) => reason.includes("quoted")), "with the number quoted as a reason");
  assert.ok(panel.candidates.find((row) => row.id === b)?.pairsWithId === a, "the sibling invoice is paired");

  const result = await matching.matchBankLinePortable(ctx, { id: line, allocations: [{ kind: "invoice", id: a, amountCents: 6000 }, { kind: "invoice", id: b, amountCents: 4000 }] });
  assert.equal(result.remainingCents, 0);
  const [rowA, rowB] = [await invoiceRow(a), await invoiceRow(b)];
  assert.deepEqual([rowA.status, rowB.status], ["paid", "paid"], "both invoices are paid");
  assert.equal(await balance(AR), arBefore - 10000, "receivables fall by the deposit");
  assert.equal(await balance(bankAccountId), bankBefore + 10000, "the bank account rises by the deposit, once");
  for (const row of [rowA, rowB]) {
    const payment = row.payments[0];
    assert.equal(payment.financialTransactionId, line);
    assert.ok(ledgerBalance(await linesOf(payment.journalEntryId!)).balanced, "each payment entry balances");
    assert.ok(!row.needsAction.some((flag) => flag.code === "deposit_mismatch"), "a fully applied shared deposit is not flagged");
  }
  assert.equal(rowA.payments[0].method, "e_transfer", "the method comes from the bank line");
  const txn = await get(line);
  assert.equal(txn.matchedKind, "invoice");
  assert.deepEqual((txn.matchAllocations as Array<{ id: string; amountCents: number }>).map((row) => [row.id, row.amountCents]), [[a, 6000], [b, 4000]], "the line lists both applications");
  const after = await matching.bankMatchPortable(ctx, { id: line });
  assert.deepEqual([after.allocatedCents, after.remainingCents, after.applications.length, after.open], [10000, 0, 2, false], "the line reads as fully applied");
  ws = await workspace();
  assert.equal(ws.summary.outstandingCents, outstandingBefore, "receivables totals are back where they were: only the payment changed them");
  assert.equal(ws.transactions.find((row) => row._id === line)?.remainingCents, 0);
  await assert.rejects(() => matching.matchBankLinePortable(ctx, { id: line, allocations: [{ kind: "invoice", id: a, amountCents: 1 }] }), /left on this bank line/);

  // Unmatching one application leaves the other intact.
  await matching.unmatchBankLinePortable(ctx, { id: line, kind: "invoice", documentId: a, paymentKey: rowA.payments[0].key });
  const [againA, againB] = [await invoiceRow(a), await invoiceRow(b)];
  assert.equal(againA.balanceCents, 6000, "the unmatched invoice is owed again");
  assert.equal(againB.status, "paid", "the other invoice stays paid");
  assert.equal(await balance(AR), arBefore - 4000);
  assert.equal(await balance(bankAccountId), bankBefore + 4000, "only the remaining share is in the bank account");
  const shared = await get(line);
  assert.deepEqual([shared.matchedKind, shared.matchedId, (shared.matchAllocations as unknown[]).length], ["invoice", b, 1], "the line now names the remaining invoice");
  const reopened = await matching.bankMatchPortable(ctx, { id: line });
  assert.deepEqual([reopened.allocatedCents, reopened.remainingCents, reopened.open], [4000, 6000, true], "and has the unmatched amount left to apply");
  // Rematch it, then take both off: the line is back as it was.
  await matching.matchBankLinePortable(ctx, { id: line, allocations: [{ kind: "invoice", id: a, amountCents: 6000 }] });
  assert.equal((await invoiceRow(a)).status, "paid");
  for (const id of [b, a]) {
    const row = await invoiceRow(id);
    const payment = row.payments.find((entry) => !entry.reversedDate)!;
    await matching.unmatchBankLinePortable(ctx, { id: line, kind: "invoice", documentId: id, paymentKey: payment.key });
  }
  const released = await get(line);
  assert.deepEqual([released.matchedKind, released.matchedId, released.matchAllocations], [undefined, undefined, undefined], "fully unmatched, the line is free again");
  assert.equal(await balance(AR), arBefore, "receivables are back to the full invoices");
  assert.equal(await balance(bankAccountId), bankBefore, "and the bank account to where it was");
}

// A part allocation leaves the right balances.
{
  const big = await sentInvoice("Coastal Rowing Club", 8000);
  const line = await deposit(5000, "CHQ DEP COASTAL ROWING");
  await matching.matchBankLinePortable(ctx, { id: line, allocations: [{ kind: "invoice", id: big, amountCents: 5000 }] });
  const row = await invoiceRow(big);
  assert.deepEqual([row.status, row.balanceCents, row.payments[0].method], ["partially_paid", 3000, "cheque"], "a deposit smaller than the invoice pays part of it");
  const small = await sentInvoice("Lakeside Arts", 3000);
  const roomy = await deposit(4500, "E-TRANSFER LAKESIDE ARTS");
  await matching.matchBankLinePortable(ctx, { id: roomy, allocations: [{ kind: "invoice", id: small, amountCents: 3000 }] });
  const panel = await matching.bankMatchPortable(ctx, { id: roomy });
  assert.deepEqual([panel.allocatedCents, panel.remainingCents], [3000, 1500], "a deposit larger than the invoice keeps its remainder to apply");
  assert.equal((await invoiceRow(small)).status, "paid");
  assert.ok((await invoiceRow(small)).needsAction.some((flag) => flag.code === "deposit_mismatch"), "a deposit with an unapplied remainder is flagged on the invoice (the remainder isn't in the books)");
}

// A deposit the books already posted ("Backfill imports"): shared, then released in either order.
{
  const backfilled = (await entries()).filter((entry) => entry.source === "financialTransactionBackfill" && entry.status === "posted");
  let line: Row | undefined;
  for (const entry of backfilled) {
    const txnId = (await linesOf(entry._id)).find((row) => row.financialTransactionId)?.financialTransactionId;
    const txn = txnId ? await get(txnId) : undefined;
    if (txn && Number(txn.amountCents) > 200 && !txn.matchedKind && String(txn.date) <= today) { line = txn; break; }
  }
  if (!line) throw new Error("the demo has a posted money-in bank line");
  const total = Number(line.amountCents);
  const firstCents = Math.floor(total / 3);
  const a = await sentInvoice("Shared Deposit One", firstCents);
  const b = await sentInvoice("Shared Deposit Two", total - firstCents);
  const lineAccount = String(line.accountId);
  const bankBefore = await balance(lineAccount);
  const arBefore = await balance(AR);
  const category = line.category;
  await matching.matchBankLinePortable(ctx, { id: line._id, allocations: [{ kind: "invoice", id: a, amountCents: firstCents }, { kind: "invoice", id: b, amountCents: total - firstCents }] });
  const [rowA, rowB] = [await invoiceRow(a), await invoiceRow(b)];
  assert.deepEqual([rowA.status, rowB.status], ["paid", "paid"]);
  assert.ok(!rowA.payments[0].sharedDeposit && rowB.payments[0].sharedDeposit, "the first payment takes the bank posting over; the second shares it");
  assert.equal(await balance(lineAccount), bankBefore, "the deposit is counted once in the bank account");
  assert.equal(await balance(AR), arBefore - total);
  // The holder leaves first: its claim passes to the other invoice.
  await matching.unmatchBankLinePortable(ctx, { id: line._id, kind: "invoice", documentId: a, paymentKey: rowA.payments[0].key });
  const heir = (await invoiceRow(b)).payments.find((payment) => !payment.reversedDate)!;
  assert.ok(!heir.sharedDeposit && (heir.voidedTransactionEntryId || heir.replacedTransactionEntryId), "the remaining invoice now holds the bank posting");
  assert.equal(await balance(lineAccount), bankBefore - firstCents, "only the remaining share is in the bank account");
  await matching.unmatchBankLinePortable(ctx, { id: line._id, kind: "invoice", documentId: b, paymentKey: heir.key });
  assert.equal(await balance(lineAccount), bankBefore, "the last unmatch restores the bank posting");
  assert.equal(await balance(AR), arBefore, "and receivables");
  const restored = await get(line._id);
  assert.deepEqual([restored.matchedKind, restored.category], [undefined, category], "the line is back as it was");
}

// ---- One withdrawal pays several bills, through the same bill payment as "Record payment".
const billFns = await import("../shared/functions/bills");
type BillView = { _id: string; status: string; balanceCents: number; payments: Array<{ key: string; amountCents: number; reversedDate?: string; financialTransactionId?: string; transactionBefore?: unknown; voidedTransactionEntryId?: string; replacedTransactionEntryId?: string; bankTransferJournalEntryId?: string; claimFrom?: unknown; journalEntryId?: string }> };
const billRow = async (id: string) => (await get(id)) as unknown as BillView;
const expenseAccount = (await db.query<Row>("financialAccounts").collect()).find((account) => account.societyId === S && account.accountType === "Expense")!;
let billCount = 0;
async function approvedBill(vendorName: string, cents: number) {
  billCount += 1;
  const at = `${today}T00:00:00.000Z`;
  return String(await db.insert("bills", { societyId: S, vendorName, billNumber: `BM-${billCount}`, billDate: today, terms: "net_30", dueDate: today, currency: "CAD", status: "approved", lines: [{ key: `line-${billCount}`, accountId: expenseAccount._id, amountCents: cents, memo: "Service" }], totalCents: cents, paidCents: 0, payments: [], approvals: [], timeline: [], createdAtISO: at, updatedAtISO: at }));
}
async function withdrawal(amountCents: number, description: string) {
  lineCount += 1;
  return String(await db.insert("financialTransactions", { societyId: S, connectionId: template.connectionId, accountId: template.accountId, externalId: `bank-matching-out-${lineCount}`, date: today, description, amountCents: -amountCents }));
}
const billStatus = (row: BillView) => (row.balanceCents ?? 0) <= 0 ? "paid" : row.status;
const billBalance = (row: BillView) => (row.payments ?? []).filter((payment) => !payment.reversedDate).reduce((sum, payment) => sum - payment.amountCents, Number((row as unknown as { totalCents: number }).totalCents));
{
  const hydro = await approvedBill("Coastal Hydro", 7000);
  const gas = await approvedBill("Fortis Gas", 3000);
  const bankBefore = await balance(bankAccountId);
  const line = await withdrawal(10000, "CHQ 0104 COASTAL HYDRO FORTIS");
  const panel = await matching.bankMatchPortable(ctx, { id: line });
  assert.deepEqual([panel.remainingCents, panel.open], [10000, true]);
  const offered = new Map(panel.candidates.map((row) => [row.id, row]));
  assert.ok(offered.get(hydro) && offered.get(gas), "bills smaller than the withdrawal are offered");
  assert.equal(offered.get(hydro)?.suggestedCents, 7000, "a bill defaults to its balance");

  const result = await matching.matchBankLinePortable(ctx, { id: line, allocations: [{ kind: "bill", id: hydro, amountCents: 7000 }, { kind: "bill", id: gas, amountCents: 3000 }] });
  assert.equal(result.remainingCents, 0, "the withdrawal is fully applied");
  const [rowH, rowG] = [await billRow(hydro), await billRow(gas)];
  assert.deepEqual([billBalance(rowH), billBalance(rowG)], [0, 0], "both bills are paid");
  assert.equal(await balance(bankAccountId), bankBefore - 10000, "the bank account falls by the withdrawal, once");
  for (const row of [rowH, rowG]) {
    const payment = row.payments[0];
    assert.equal(payment.financialTransactionId, line, "each payment is linked to the line");
    assert.ok(ledgerBalance(await linesOf(payment.journalEntryId!)).balanced, "each bill payment entry balances");
  }
  assert.ok(rowH.payments[0].transactionBefore && !rowG.payments[0].transactionBefore, "the first bill holds the line; the second joins it");
  const txn = await get(line);
  assert.equal(txn.matchedKind, "bill");
  assert.deepEqual((txn.matchAllocations as Array<{ id: string; amountCents: number }>).map((row) => [row.id, row.amountCents]), [[hydro, 7000], [gas, 3000]], "the line lists both bills");
  const after = await matching.bankMatchPortable(ctx, { id: line });
  assert.deepEqual([after.allocatedCents, after.remainingCents, after.applications.length, after.open], [10000, 0, 2, false]);
  await assert.rejects(() => matching.matchBankLinePortable(ctx, { id: line, allocations: [{ kind: "bill", id: hydro, amountCents: 1 }] }), /left on this bank line/);

  // Unmatch the bill that holds the line: the other keeps it, and its share stays in the bank account.
  await matching.unmatchBankLinePortable(ctx, { id: line, kind: "bill", documentId: hydro, paymentKey: rowH.payments[0].key });
  assert.equal(billBalance(await billRow(hydro)), 7000, "the unmatched bill is owed again");
  assert.equal(billBalance(await billRow(gas)), 0, "the other bill stays paid");
  assert.equal(await balance(bankAccountId), bankBefore - 3000, "only the remaining bill's share is in the bank account");
  const heir = (await billRow(gas)).payments.find((payment) => !payment.reversedDate)!;
  assert.ok(heir.transactionBefore, "the remaining bill now holds the line");
  const shared = await get(line);
  assert.deepEqual([shared.matchedKind, shared.matchedId, (shared.matchAllocations as unknown[]).length], ["bill", gas, 1], "the line names the remaining bill");
  const reopened = await matching.bankMatchPortable(ctx, { id: line });
  assert.deepEqual([reopened.allocatedCents, reopened.remainingCents, reopened.open], [3000, 7000, true], "with the unmatched amount left to apply");
  assert.ok(reopened.candidates.every((row) => row.kind === "bill"), "only bills can join bills on a withdrawal");
  // Match it again for part, then take everything off: the line is back as it was.
  await matching.matchBankLinePortable(ctx, { id: line, allocations: [{ kind: "bill", id: hydro, amountCents: 5000 }] });
  assert.equal(billBalance(await billRow(hydro)), 2000, "a bill can take part of what is left");
  assert.equal((await matching.bankMatchPortable(ctx, { id: line })).remainingCents, 2000, "Remaining to match");
  for (const id of [gas, hydro]) {
    const row = await billRow(id);
    const payment = row.payments.find((entry) => !entry.reversedDate)!;
    await matching.unmatchBankLinePortable(ctx, { id: line, kind: "bill", documentId: id, paymentKey: payment.key });
  }
  const released = await get(line);
  assert.deepEqual([released.matchedKind, released.matchedId, released.matchAllocations], [undefined, undefined, undefined], "fully unmatched, the line is free again");
  assert.equal(await balance(bankAccountId), bankBefore, "and the bank account is back where it was");
  void billStatus;
}

// A withdrawal the books already posted ("Backfill imports"): shared by two bills, released in either order.
{
  const backfilled = (await entries()).filter((entry) => entry.source === "financialTransactionBackfill" && entry.status === "posted");
  let line: Row | undefined;
  for (const entry of backfilled) {
    const txnId = (await linesOf(entry._id)).find((row) => row.financialTransactionId)?.financialTransactionId;
    const txn = txnId ? await get(txnId) : undefined;
    if (txn && Number(txn.amountCents) < -200 && !txn.matchedKind && String(txn.date) <= today) { line = txn; break; }
  }
  if (line) {
    const total = -Number(line.amountCents);
    const firstCents = Math.floor(total / 3);
    const a = await approvedBill("Shared Withdrawal One", firstCents);
    const b = await approvedBill("Shared Withdrawal Two", total - firstCents);
    const lineAccount = String(line.accountId);
    const bankBefore = await balance(lineAccount);
    const category = line.category;
    await matching.matchBankLinePortable(ctx, { id: line._id, allocations: [{ kind: "bill", id: a, amountCents: firstCents }, { kind: "bill", id: b, amountCents: total - firstCents }] });
    assert.equal(await balance(lineAccount), bankBefore, "the withdrawal is counted once in the bank account");
    const holder = (await billRow(a)).payments[0];
    assert.ok(holder.voidedTransactionEntryId || holder.replacedTransactionEntryId, "the first bill took the bank posting over");
    await matching.unmatchBankLinePortable(ctx, { id: line._id, kind: "bill", documentId: a, paymentKey: holder.key });
    const heir = (await billRow(b)).payments.find((payment) => !payment.reversedDate)!;
    assert.ok(heir.voidedTransactionEntryId || heir.replacedTransactionEntryId, "the remaining bill now holds the bank posting");
    assert.equal(await balance(lineAccount), bankBefore + firstCents, "only the remaining share is out of the bank account");
    await matching.unmatchBankLinePortable(ctx, { id: line._id, kind: "bill", documentId: b, paymentKey: heir.key });
    assert.equal(await balance(lineAccount), bankBefore, "the last unmatch restores the bank posting");
    const restored = await get(line._id);
    assert.deepEqual([restored.matchedKind, restored.category, restored.matchAllocations], [undefined, category, undefined], "the line is back as it was");
  } else console.log("bank matching: the demo has no posted money-out line; the shared-posting case is covered for deposits only");
  void billFns;
}

console.log("bank matching: ok");
