/**
 * The cheque register (shared/cheques.ts, shared/functions/cheques.ts):
 *
 * - numbers: digits only, "0123" is cheque 123, the next number keeps the
 *   width, a number used on the account is refused, gaps are listed;
 * - the forms banks write a cheque number in ("CHQ 0123", "CHEQUE #123",
 *   "CK 123", "Chq#000123");
 * - a bill paid by cheque, a payment run's cheque and a claim reimbursed by
 *   cheque each land in the register, and the bill payment's bank-side line is
 *   an outstanding payment in a statement reconciliation until it clears;
 * - a withdrawal carrying the number and the amount is proposed and clears the
 *   cheque against the payment already in the books (nothing new posted); the
 *   same number with another amount is flagged and refused;
 * - voiding reopens the bill (and a run's item) and can't be done to a cleared
 *   cheque; void and reissue; stale after six months;
 * - bringing in earlier cheque payments is idempotent;
 * - a member of another workspace reads and changes none of it.
 */
import assert from "node:assert/strict";
import { makeCapabilities } from "../shared/portable/capabilities";
import { PortableRuntime } from "../shared/portable/define";
import { MemoryDb } from "../shared/portable/memoryDb";
import { PORTABLE_FUNCTIONS } from "../shared/functions/registry";
import { chequeGaps, chequeNumberFromText, chequeNumberProblem, isStale, nextChequeNumber, parseChequeNumber, proposeClearing, staleOn } from "../shared/cheques";
import { compareStatementWithBooks, type BookLine } from "../shared/reconciliationBooks";
import { addDays, addMonthsClamped } from "../shared/invoicing";
import type { PortableMutationCtx } from "../shared/portable/ctx";
import { assertStoredTotalsIntact, buildStoredTotals, withLedgerWriter } from "./rollup-probe";

/* ------------------------------------------------------------- the rules */
assert.deepEqual(parseChequeNumber("0123"), { number: "0123", value: 123 });
assert.equal(parseChequeNumber("12a"), null);
assert.equal(parseChequeNumber("0"), null);
assert.match(chequeNumberProblem("CHQ-1") ?? "", /digits only/);
for (const text of ["CHQ 0123", "CHEQUE #123", "CK 123", "Chq#000123", "Cheque no. 123", "CHECK 123", "Withdrawal CHQ-123 CLEARED"]) {
  assert.equal(chequeNumberFromText(text)?.value, 123, `"${text}" carries cheque 123`);
}
for (const text of ["PAYCHECK 123", "DECK 123 HARDWARE", "Interac e-Transfer 123", "PAD HYDRO 123"]) {
  assert.equal(chequeNumberFromText(text), null, `"${text}" is not a cheque`);
}
assert.equal(nextChequeNumber([{ number: "0099", value: 99 }, { number: "0101", value: 101 }]), "0102", "one past the highest, same width");
assert.equal(nextChequeNumber([]), "");
assert.deepEqual(chequeGaps([101, 104, 105, 108]).gaps, [{ from: 102, to: 103, count: 2 }, { from: 106, to: 107, count: 2 }]);
assert.equal(chequeGaps([101, 104, 105, 108]).total, 4);
assert.equal(chequeGaps([5]).total, 0);
assert.equal(staleOn("2026-01-31"), "2026-07-31");
assert.equal(staleOn("2026-08-31"), "2027-02-28", "six months on, clamped to the month's end");
assert.equal(isStale({ status: "issued", date: "2026-01-15" }, "2026-07-15"), true, "stale on the day six months on");
assert.equal(isStale({ status: "issued", date: "2026-01-15" }, "2026-07-14"), false);
assert.equal(isStale({ status: "cleared", date: "2020-01-15" }, "2026-07-14"), false, "only an outstanding cheque goes stale");
const issued = { _id: "c1", number: "0123", numberValue: 123, amountCents: 5_000, date: "2026-03-01", status: "issued" };
assert.equal(proposeClearing(issued, { _id: "t1", date: "2026-03-05", amountCents: -5_000, description: "CHQ 0123" })?.kind, "match");
assert.equal(proposeClearing(issued, { _id: "t1", date: "2026-03-05", amountCents: -5_100, description: "CHQ 0123" })?.kind, "amount_differs", "the right number for the wrong amount is flagged");
assert.equal(proposeClearing(issued, { _id: "t1", date: "2026-03-05", amountCents: -5_000, description: "CHQ 0124" }), null);
assert.equal(proposeClearing(issued, { _id: "t1", date: "2026-03-05", amountCents: 5_000, description: "CHQ 0123" }), null, "a deposit never clears a cheque");
console.log("PASS cheque numbers, bank forms, next number, gaps, stale date and clearing proposals");

/* ------------------------------------------------------- the register live */
const societyId = "societies_chq";
const otherSociety = "societies_other";
const now = "2026-11-01T00:00:00.000Z";
const user = (key: string, role: string, society = societyId) => ({ _id: `users_${key}`, societyId: society, role, status: "Active", displayName: key, email: `${key}@example.test` });
const account = (key: string, name: string, accountType: string) => ({ _id: `financialAccounts_${key}`, societyId, connectionId: "financialConnections_books", externalId: key, name, accountType, currency: "CAD", balanceCents: 0, isRestricted: false, sourceSystem: "societyer" });
const approvedBill = (key: string, totalCents: number) => ({
  _id: `bills_${key}`, societyId, vendorId: "accountingCounterparties_printer", vendorName: "Harbour Printing", billNumber: key, billDate: "2026-10-01", dueDate: "2026-10-31", terms: "net_30",
  status: "approved", currency: "CAD", lines: [{ key: "l1", accountId: "financialAccounts_expense", amountCents: totalCents }], totalCents, paidCents: 0, payments: [], approvals: [], timeline: [], createdAtISO: now, updatedAtISO: now,
});
const db = new MemoryDb({
  seed: {
    societies: [{ _id: societyId, name: "Cheque Society", fiscalYearEnd: "12-31", timeZone: "America/Vancouver" }, { _id: otherSociety, name: "Elsewhere Society", fiscalYearEnd: "12-31" }],
    users: [user("owner", "Owner"), user("treasurer", "Treasurer"), user("viewer", "Viewer"), { ...user("outsider", "Owner", otherSociety), authSubject: "outsider", authIssuer: "https://cheques.example.test" }],
    financialConnections: [{ _id: "financialConnections_books", societyId, provider: "societyer", accountLabel: "Books", status: "connected", connectedAtISO: now, demo: false }],
    financialAccounts: [account("expense", "Printing", "Expense"), account("bank", "Chequing", "Bank"), account("donations", "Donations made", "Expense")],
    accountingCounterparties: [{ _id: "accountingCounterparties_printer", societyId, kind: "vendor", name: "Harbour Printing", provider: "societyer", createdAtISO: now, updatedAtISO: now }],
    bills: [approvedBill("A-1", 12_000), approvedBill("A-2", 8_000), approvedBill("A-3", 5_000), approvedBill("A-4", 3_000), approvedBill("A-5", 2_500)],
  },
});
const runtime = (key: string, society = societyId) => new PortableRuntime({
  db, capabilities: makeCapabilities({}),
  principalProvider: () => ({ kind: "user", runtime: "test", assurance: "trusted-workspace", subject: key, userId: `users_${key}`, societyId: society }),
}).registerAll(PORTABLE_FUNCTIONS);
const owner = runtime("owner");
const treasurer = runtime("treasurer");
const viewer = runtime("viewer");
// A signed-in Owner of another workspace (a verified sign-in, not the local workspace owner).
const outsider = new PortableRuntime({ db, capabilities: makeCapabilities({}), principalProvider: () => ({ kind: "user", runtime: "test", assurance: "verified-jwt", subject: "outsider", issuer: "https://cheques.example.test" }) }).registerAll(PORTABLE_FUNCTIONS);
type Row = Record<string, any>;
type Register = { today: string; cheques: Row[]; accounts: Row[]; proposals: Row[]; backfill: Row | null };
const register = async () => (await treasurer.runQuery("cheques:register", { societyId })) as Register;
const cheque = async (number: string) => (await register()).cheques.find((row) => row.number === number);
const bank = "financialAccounts_bank";
const today = (await register()).today;
// The stored totals exist before any cheque posts: every posting below must keep them equal to the journal.
const nested = async (): Promise<never> => { throw new Error("nested"); };
const ownerCtx = withLedgerWriter({ db, principal: { kind: "user", runtime: "test", assurance: "trusted-workspace", subject: "owner", userId: "users_owner", societyId }, capabilities: makeCapabilities({}), runQuery: nested, runMutation: nested } as PortableMutationCtx);
const rollupEntriesBefore = await buildStoredTotals(ownerCtx, societyId);

// A bill paid by cheque goes into the register.
await treasurer.runMutation("bills:recordPayment", { id: "bills_A-1", date: today, amountCents: 12_000, method: "cheque", reference: "0101", cashAccountId: bank, chequeSigners: [{ name: "owner", userId: "users_owner" }, { name: "Pat Chair", title: "Chair" }] });
const first = await cheque("0101");
assert.ok(first, "the bill's cheque is in the register");
assert.equal(first.status, "issued");
assert.equal(first.amountCents, 12_000);
assert.equal(first.payeeName, "Harbour Printing");
assert.equal(first.inBooks, true, "the payment's bank-side line is the cheque in the books");
assert.deepEqual(first.signers.map((row: Row) => row.name), ["owner", "Pat Chair"], "who signed is recorded");
assert.equal(((await treasurer.runQuery("cheques:nextNumber", { societyId, bankAccountId: bank })) as Row).nextNumber, "0102", "the next number is suggested");
await assert.rejects(
  () => treasurer.runMutation("bills:recordPayment", { id: "bills_A-2", date: today, amountCents: 8_000, method: "cheque", reference: "101", cashAccountId: bank }),
  /Cheque 0101 is already in the register/,
  "a number already used on the account is refused (0101 and 101 are the same cheque)",
);
assert.equal(((await row("bills", "bills_A-2")).payments as Row[]).length, 0, "the refused payment recorded nothing");
await treasurer.runMutation("bills:recordPayment", { id: "bills_A-2", date: today, amountCents: 8_000, method: "cheque", reference: "0104", cashAccountId: bank });
const afterGap = (await register()).accounts.find((row) => row._id === bank)!;
assert.deepEqual(afterGap.gaps, [{ from: 102, to: 103, count: 2 }], "the missing 0102 and 0103 are listed");
assert.equal(afterGap.nextNumber, "0105");
assert.equal(afterGap.outstandingCount, 2);
assert.equal(afterGap.outstandingCents, 20_000);

// An issued cheque is an outstanding payment when the statement is compared with the books.
async function bookComparison(endDate: string) {
  const lines = (await db.query("journalLines").collect()).filter((line) => line.accountId === bank && line.societyId === societyId);
  const book: BookLine[] = [];
  for (const line of lines) {
    const entry = await db.get(line.journalEntryId, "journalEntries");
    if (!entry || entry.status !== "posted") continue;
    book.push({ _id: line._id, journalEntryId: line.journalEntryId, date: entry.date, side: line.side, amountCents: line.amountCents, financialTransactionId: line.financialTransactionId, source: entry.source, memo: entry.memo });
  }
  const rows = (await db.query("financialTransactions").collect()).filter((txn) => txn.accountId === bank).map((txn) => ({ _id: txn._id, date: txn.date, amountCents: txn.amountCents, description: txn.description }));
  return compareStatementWithBooks({ statement: { _id: "period", startDate: addDays(today, -30), endDate, endingBalanceCents: 0 }, firstStatementStart: addDays(today, -30), lines: book, rows, manualClearings: [] });
}
const before = await bookComparison(addDays(today, 5));
const outstandingLines = (await treasurer.runQuery("cheques:outstandingForAccount", { societyId, bankAccountId: bank })) as Row[];
const firstLine = outstandingLines.find((row) => row.number === "0101");
assert.ok(firstLine, "the statement can link the outstanding payment to cheque 0101");
assert.ok(before.outstanding.some((item) => item.journalLineId === firstLine.journalLineId && item.amountCents === -12_000 && item.kind === "payment"), "cheque 0101 is an outstanding payment in the reconciliation");
assert.equal(before.outstandingPaymentsCents, 20_000);

// The bank's withdrawal for cheque 0101 is proposed and clears it against the payment already in the books.
const insertTxn = (id: string, description: string, amountCents: number, date = today) => db.transaction(() => db.insert("financialTransactions", { _id: id, societyId, connectionId: "financialConnections_books", accountId: bank, externalId: id, date, description, amountCents }));
const clearedId = await insertTxn("financialTransactions_chq101", "CHQ 0101", -12_000);
const wrongId = await insertTxn("financialTransactions_chq104", "Chq#000104", -8_100);
const entriesBefore = (await db.query("journalEntries").collect()).length;
const proposals = (await register()).proposals;
assert.deepEqual(proposals.map((row) => [row.kind, row.transactionId]).sort(), [["amount_differs", wrongId], ["match", clearedId]].sort(), "one cheque looks cleared, one has the right number and the wrong amount");
const panel = (await treasurer.runQuery("cheques:forTransaction", { id: clearedId })) as Row;
assert.equal(panel.proposal.number, "0101", "the transaction panel offers cheque 0101");
const cheque104 = (await cheque("0104"))!;
await assert.rejects(() => treasurer.runMutation("cheques:clear", { id: cheque104._id, financialTransactionId: wrongId }), /aren't matched automatically/, "a number with the wrong amount is refused");
await assert.rejects(() => treasurer.runMutation("cheques:clearMany", { societyId, pairs: [{ chequeId: cheque104._id, financialTransactionId: clearedId }] }), /doesn't carry its number/, "bulk clearing checks the number too");
await treasurer.runMutation("cheques:clearMany", { societyId, pairs: [{ chequeId: first._id, financialTransactionId: clearedId }] });
assert.equal((await cheque("0101"))!.status, "cleared");
assert.equal((await db.query("journalEntries").collect()).length, entriesBefore, "clearing posts nothing new");
const clearedTxn = await row("financialTransactions", clearedId);
assert.equal(clearedTxn.matchedKind, "journal", "the bank line is reconciled against the payment already in the books");
assert.ok(clearedTxn.reconciledAtISO);
assert.equal((await row("journalLines", firstLine.journalLineId)).financialTransactionId, clearedId);
const after = await bookComparison(addDays(today, 5));
assert.ok(!after.outstanding.some((item) => item.journalLineId === firstLine.journalLineId), "once cleared it is no longer outstanding");
assert.ok(!after.notRecorded.some((row) => row.transactionId === clearedId), "and the withdrawal is not 'not in the books'");
assert.equal(((await treasurer.runQuery("cheques:forTransaction", { id: clearedId })) as Row).cleared.number, "0101");

// Voiding reopens the bill; a cleared cheque can't be voided.
await assert.rejects(() => treasurer.runMutation("cheques:voidCheque", { id: first._id, reason: "Lost" }), /cleared the bank can't be voided/);
const second = (await cheque("0104"))!;
await assert.rejects(() => treasurer.runMutation("cheques:voidCheque", { id: second._id, reason: " " }), /why/);
await treasurer.runMutation("cheques:voidCheque", { id: second._id, reason: "Spoiled, written for the wrong amount" });
const voided = await cheque("0104");
assert.equal(voided!.status, "void");
const reopened = await row("bills", "bills_A-2");
assert.ok((reopened.payments as Row[])[0].reversedDate, "the bill payment is reversed, not deleted");
assert.equal(reopened.paidCents, 0, "the bill is owed again");
assert.equal((await register()).accounts.find((row) => row._id === bank)!.nextNumber, "0105", "a void number still counts as used");

// Reversing the bill payment elsewhere voids its outstanding cheque too.
await treasurer.runMutation("bills:recordPayment", { id: "bills_A-3", date: today, amountCents: 5_000, method: "cheque", reference: "0105", cashAccountId: bank });
const payment105 = ((await row("bills", "bills_A-3")).payments as Row[])[0];
await treasurer.runMutation("bills:removePayment", { id: "bills_A-3", paymentKey: payment105.key, reason: "Entered twice" });
assert.equal((await cheque("0105"))!.status, "void", "the bill's own Remove payment voids the cheque");

// Void and reissue: the bill is paid again under the new number.
await treasurer.runMutation("bills:recordPayment", { id: "bills_A-4", date: today, amountCents: 3_000, method: "cheque", reference: "0106", cashAccountId: bank });
const toReissue = (await cheque("0106"))!;
const newId = await treasurer.runMutation("cheques:voidCheque", { id: toReissue._id, reason: "Lost in the mail", reissueNumber: "0107", reissueDate: today }) as string;
const reissued = (await register()).cheques.find((row) => row._id === newId)!;
assert.equal(reissued.number, "0107");
assert.equal(reissued.reissueOfNumber, "0106");
assert.equal((await cheque("0106"))!.reissuedAsNumber, "0107");
const billA4 = await row("bills", "bills_A-4");
assert.equal(billA4.paidCents, 3_000, "the reissued cheque pays the bill again");
assert.equal((billA4.payments as Row[]).filter((payment) => !payment.reversedDate).length, 1);

// Stale-dated after six months: a cheque written by hand seven months ago, for something other than a bill.
const old = addMonthsClamped(today, -7);
await treasurer.runMutation("cheques:create", { societyId, bankAccountId: bank, number: "0090", date: old, pays: "other", accountId: "financialAccounts_donations", payeeName: "Food Bank", amountCents: 2_000, memo: "Holiday donation" });
const stale = (await cheque("0090"))!;
assert.equal(stale.displayStatus, "stale", "an outstanding cheque six months old is stale-dated");
assert.equal(stale.status, "issued");
assert.equal(stale.inBooks, true, "a hand-entered cheque is posted, so it is outstanding until it clears");
await assert.rejects(() => treasurer.runMutation("cheques:create", { societyId, bankAccountId: bank, number: "90", date: today, pays: "other", accountId: "financialAccounts_donations", payeeName: "Food Bank", amountCents: 2_000 }), /already in the register/);
const staleEntry = (await db.query("journalEntries").collect()).find((entry) => entry.source === "cheque")!;
await treasurer.runMutation("cheques:voidCheque", { id: stale._id, reason: "Stale-dated, never cashed" });
const voidEntry = (await db.query("journalEntries").collect()).find((entry) => entry.source === "cheque_void");
assert.ok(voidEntry, "voiding a hand-entered cheque reverses its entry");
assert.equal(voidEntry.status, "posted");
assert.notEqual(voidEntry._id, staleEntry._id);
console.log("PASS bill cheques, duplicates and gaps, outstanding in reconciliation, clearing by number and amount, void, reissue and stale");

// A payment run's cheque and a claim reimbursed by cheque land in the register.
const runId = await treasurer.runMutation("paymentBatches:createBatch", { societyId, format: "manual", paymentMethod: "cheque", fundingAccountId: bank, paymentDate: today, items: [{ kind: "bill", billId: "bills_A-5" }] }) as string;
await treasurer.runMutation("paymentBatches:submit", { id: runId });
await owner.runMutation("paymentBatches:approve", { id: runId });
const runItem = ((await row("paymentBatches", runId)).items as Row[])[0];
await assert.rejects(() => treasurer.runMutation("paymentBatches:confirmSent", { id: runId, payments: [{ key: runItem.key, method: "cheque", reference: "0107" }] }), /already in the register/, "a run can't reuse a number");
await treasurer.runMutation("paymentBatches:confirmSent", { id: runId, payments: [{ key: runItem.key, method: "cheque", reference: "0108" }] });
const runCheque = (await cheque("0108"))!;
assert.equal(runCheque.pays, "batch_item");
assert.equal(runCheque.applications[0].batchId, runId);
await treasurer.runMutation("cheques:voidCheque", { id: runCheque._id, reason: "Payee asked for an e-Transfer instead" });
const returnedItem = ((await row("paymentBatches", runId)).items as Row[])[0];
assert.equal(returnedItem.status, "returned", "voiding a run's cheque marks its item returned");
assert.equal((await row("bills", "bills_A-5")).paidCents, 0, "and reopens the bill");

const claimId = await db.transaction(() => db.insert("expenseReports", { societyId, claimantName: "Sam Volunteer", title: "Paint", category: "Supplies", amountCents: 4_500, currency: "CAD", incurredAtISO: "2026-10-20", status: "Approved", createdAtISO: now, updatedAtISO: now }));
await assert.rejects(() => treasurer.runMutation("expenseReports:setStatus", { id: claimId, status: "Paid", paymentMethod: "cheque", paymentReference: "0109" }), /expense account and the bank account/);
await treasurer.runMutation("expenseReports:setStatus", { id: claimId, status: "Paid", paymentMethod: "cheque", paymentReference: "0109", expenseAccountId: "financialAccounts_expense", bankAccountId: bank });
const claimCheque = (await cheque("0109"))!;
assert.equal(claimCheque.pays, "claim");
assert.equal(claimCheque.payeeName, "Sam Volunteer");
assert.equal(claimCheque.inBooks, true);
console.log("PASS payment run cheques, voiding a run's cheque, claim reimbursements by cheque");

// Bringing in earlier cheque payments is bounded, resumable and idempotent.
await db.transaction(async () => {
  await db.insert("bills", { ...approvedBill("OLD-1", 7_700), _id: "bills_OLD-1", paidCents: 7_700, payments: [{ key: "old1", date: "2026-05-02", amountCents: 7_700, method: "cheque", reference: "Cheque 0042", cashAccountId: bank, recordedAtISO: now }] });
  await db.insert("bills", { ...approvedBill("OLD-2", 1_100), _id: "bills_OLD-2", paidCents: 1_100, payments: [{ key: "old2", date: "2026-05-03", amountCents: 1_100, method: "cheque", reference: "42", cashAccountId: bank, recordedAtISO: now }] });
  await db.insert("bills", { ...approvedBill("OLD-3", 900), _id: "bills_OLD-3", paidCents: 900, payments: [{ key: "old3", date: "2026-05-04", amountCents: 900, method: "eft", reference: "EFT 9", cashAccountId: bank, recordedAtISO: now }] });
});
const countCheques = async () => (await db.query("cheques").collect()).filter((row) => row.societyId === societyId).length;
const beforeBackfill = await countCheques();
let step = (await treasurer.runMutation("cheques:backfill", { societyId })) as Row;
for (let guard = 0; !step.done && guard < 20; guard += 1) step = (await treasurer.runMutation("cheques:backfill", { societyId })) as Row;
assert.equal(step.done, true);
const brought = await countCheques();
assert.equal(brought - beforeBackfill, 1, "one earlier cheque payment brought in (the payments already registered are skipped)");
assert.equal(step.skipped, 1, "a second payment with the same number on the account is skipped, not rewritten");
assert.equal((await cheque("0042"))!.source, "backfill");
assert.equal((await row("bills", "bills_OLD-1")).paidCents, 7_700, "the earlier payment is not changed");
step = (await treasurer.runMutation("cheques:backfill", { societyId, restart: true })) as Row;
for (let guard = 0; !step.done && guard < 20; guard += 1) step = (await treasurer.runMutation("cheques:backfill", { societyId })) as Row;
assert.equal(await countCheques(), brought, "running it again adds nothing");
console.log("PASS bringing in earlier cheque payments, once");

// Viewers read the register but change nothing; another workspace reads and changes none of it.
await viewer.runQuery("cheques:register", { societyId });
await assert.rejects(() => viewer.runMutation("cheques:update", { id: claimCheque._id, memo: "x" }), /./);
await assert.rejects(() => outsider.runQuery("cheques:register", { societyId }), /./, "another workspace can't read the register");
await assert.rejects(() => outsider.runQuery("cheques:forTransaction", { id: clearedId }), /./);
await assert.rejects(() => outsider.runQuery("cheques:outstandingForAccount", { societyId, bankAccountId: bank }), /./);
await assert.rejects(() => outsider.runQuery("cheques:nextNumber", { societyId, bankAccountId: bank }), /./);
await assert.rejects(() => outsider.runMutation("cheques:voidCheque", { id: claimCheque._id, reason: "Mine now" }), /./);
await assert.rejects(() => outsider.runMutation("cheques:clear", { id: claimCheque._id, financialTransactionId: wrongId }), /./);
await assert.rejects(() => outsider.runMutation("cheques:backfill", { societyId }), /./);
await assert.rejects(() => outsider.runMutation("cheques:create", { societyId, bankAccountId: bank, number: "5000", date: today, pays: "other", accountId: "financialAccounts_donations", payeeName: "Me", amountCents: 100 }), /./);
assert.equal((await cheque("0109"))!.status, "issued", "nothing changed");
console.log("PASS viewers read only; another workspace reads and changes none of it");

// Cheque payments, hand-entered cheques, voids and reissues: numbered and kept in the stored totals.
const posted = await assertStoredTotalsIntact(ownerCtx, societyId, "cheques", rollupEntriesBefore);
console.log(`PASS ${posted} cheque entries numbered, in the general ledger from the stored totals, which still equal the journal`);

async function row(table: string, id: string) {
  return (await db.get(id, table)) as Row;
}
