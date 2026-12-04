import assert from "node:assert/strict";
import { convexTest } from "convex-test";
import schema from "../convex/schema";
import { api, internal } from "../convex/_generated/api";
import { buildCpa005File, parseCpa005File } from "../shared/cpa005";
import { depreciationSchedule, disposalLines } from "../shared/depreciation";
import { nextOccurrence, spreadCents } from "../shared/recurrence";
import { validateBalancedJournalLines } from "../shared/accountingCore";
import { reimbursementBalances } from "../shared/reimbursements";

const issuer = "https://finance-fixture.clerk.accounts.dev";
process.env.AUTH_MODE = "clerk";
process.env.CLERK_JWT_ISSUER_DOMAIN = issuer;
process.env.APP_BASE_URL = "https://finance.example.test";
process.env.SECRET_VAULT_ENCRYPTION_KEY = "finance-fixture-only";
const t = convexTest(schema, {
  "./_generated/server.js": () => import("../convex/_generated/server"),
  "./authorization.js": () => import("../convex/authorization"),
  "./onlinePayments.js": () => import("../convex/onlinePayments"),
  "./paymentBatches.js": () => import("../convex/paymentBatches"),
  "./recurringSchedules.js": () => import("../convex/recurringSchedules"),
  "./depreciation.js": () => import("../convex/depreciation"),
  "./invoices.js": () => import("../convex/invoices"),
  "./bills.js": () => import("../convex/bills"),
  "./expenseReports.js": () => import("../convex/expenseReports"),
});
const maker = t.withIdentity({ issuer, subject: "maker" });
const reviewer = t.withIdentity({ issuer, subject: "reviewer" });
const second = t.withIdentity({ issuer, subject: "second" });
const viewer = t.withIdentity({ issuer, subject: "viewer" });
const at = "2026-01-01T12:00:00.000Z";
const { societyId, prepaid, expense, fixed, assetId, bankId, connectionId: booksConnectionId } = await t.run(async ({ db }) => {
  const societyId = await db.insert("societies", { name: "Synthetic Finance Society", isCharity: false, isMemberFunded: false, updatedAt: 0, fiscalYearEnd: "12-31" });
  for (const [subject, role] of [["maker", "Owner"], ["reviewer", "Admin"], ["second", "Admin"], ["viewer", "Viewer"]]) {
    await db.insert("users", { societyId, displayName: subject, role, status: "Active", email: `${subject}@example.test`, authSubject: subject, authIssuer: issuer, authProvider: "clerk", createdAtISO: at });
  }
  const connectionId = await db.insert("financialConnections", { societyId, provider: "societyer", accountLabel: "Fixture books", status: "connected", connectedAtISO: at, demo: false });
  const account = (externalId: string, name: string, accountType: string) => db.insert("financialAccounts", { societyId, connectionId, externalId, name, accountType, currency: "CAD", balanceCents: 0, isRestricted: false, sourceSystem: "societyer" });
  const prepaid = await account("prepaid", "Prepaid insurance", "Asset");
  const fixed = await account("cost", "Equipment cost", "Asset");
  const expense = await account("expense", "Insurance expense", "Expense");
  const bankId = await account("bank", "Synthetic bank", "Bank");
  const assetId = await db.insert("assets", { societyId, name: "Fixture equipment", assetTag: "SYN-1", capitalized: true, category: "Equipment", condition: "Good", status: "Active", sourceDocumentIds: [], disposalDocumentIds: [], createdAtISO: at, updatedAtISO: at });
  return { societyId, prepaid, expense, fixed, assetId, bankId, connectionId };
});

assert.deepEqual(spreadCents(100, 3), [33, 33, 34]);
assert.equal(nextOccurrence({ frequency: "monthly", startDate: "2024-01-31", endKind: "never" }, 1)?.date, "2024-02-29");
assert.equal(nextOccurrence({ frequency: "monthly", startDate: "2024-01-31", endKind: "never" }, 2)?.date, "2024-03-31");
// Weekly and every-two-weeks schedules, and moving a date off a weekend or bank holiday.
assert.equal(nextOccurrence({ frequency: "weekly", startDate: "2026-12-04", endKind: "never" }, 3)?.date, "2026-12-25");
assert.equal(nextOccurrence({ frequency: "biweekly", startDate: "2026-12-04", endKind: "never" }, 2)?.date, "2027-01-01");
assert.equal(nextOccurrence({ frequency: "weekly", startDate: "2026-12-04", endKind: "never", businessDay: "next_business_day" }, 3)?.date, "2026-12-29", "Christmas Friday, then the weekend, then Boxing Day observed Monday");
assert.equal(nextOccurrence({ frequency: "biweekly", startDate: "2026-12-04", endKind: "never", businessDay: "next_business_day" }, 2)?.date, "2027-01-04", "New Year's Day, then the weekend");
assert.equal(nextOccurrence({ frequency: "monthly", startDate: "2026-08-03", endKind: "never", businessDay: "next_business_day" }, 0)?.date, "2026-08-04", "B.C. Day (first Monday of August)");
assert.equal(nextOccurrence({ frequency: "monthly", startDate: "2026-04-03", endKind: "never", businessDay: "next_business_day" }, 0)?.date, "2026-04-06", "Good Friday, then the weekend");
assert.equal(nextOccurrence({ frequency: "monthly", startDate: "2026-11-15", endKind: "never", businessDay: "next_business_day" }, 0)?.date, "2026-11-16", "Sunday moves to Monday");
assert.equal(nextOccurrence({ frequency: "monthly", startDate: "2026-11-16", endKind: "never", businessDay: "next_business_day" }, 1)?.date, "2026-12-16", "a weekday stays put");
const depreciation = { method: "straight_line", frequency: "monthly", costCents: 10_001, residualCents: 1_000, inServiceDate: "2026-01-01", usefulLifeMonths: 3, halfYearRule: false, fiscalYearEnd: "12-31" } as const;
assert.equal(depreciationSchedule(depreciation).at(-1)?.netBookValueCents, 1_000);
assert.deepEqual(depreciationSchedule({ ...depreciation, disposalDate: "2026-03-01" }), depreciationSchedule(depreciation).slice(0, 2));
const long = depreciationSchedule({ ...depreciation, costCents: 900_000, usefulLifeMonths: 720, inServiceDate: "2026-12-30", fiscalYearEnd: "12-15" });
assert.equal(long.length, 720);
assert.equal(new Set(long.map((period) => period.key)).size, 720);
assert.equal(long.at(-1)?.netBookValueCents, depreciation.residualCents);
assert.equal(depreciationSchedule({ ...depreciation, method: "declining_balance", costCents: 10_000, residualCents: 9_000, ratePercent: 50 }).at(-1)?.netBookValueCents, 9_000);
validateBalancedJournalLines(disposalLines({ costCents: 10_001, accumulatedCents: 6_001, proceedsCents: 3_000, assetAccountId: "asset", accumulatedAccountId: "accumulated", proceedsAccountId: "cash", gainLossAccountId: "gain", label: "Equipment" }));
console.log("PASS schedule cents, leap-year anchoring, residual floor and balanced disposal");

const spread = { totalCents: 100, fromAccountId: prepaid, toAccountId: expense };
const draft = { societyId, name: "Fixture prepayment", kind: "prepaid", mode: "post", frequency: "monthly", startDate: "2025-01-31", endKind: "after_count", endAfterCount: 3, spread };
const scheduleId = await maker.mutation(api.recurringSchedules.save, draft);
assert.equal((await maker.mutation(api.recurringSchedules.runNow, { id: scheduleId })).made, 3);
assert.equal((await maker.mutation(api.recurringSchedules.runNow, { id: scheduleId })).made, 0);
await assert.rejects(maker.mutation(api.recurringSchedules.save, { ...draft, id: scheduleId, spread: { ...spread, totalCents: 101 } }), /fixed after the first/i);
const scheduleOutput = await t.run(async ({ db }) => {
  const runs = await db.query("recurringScheduleRuns").collect();
  return Promise.all(runs.map(async ({ journalEntryId }) => {
    assert.ok(journalEntryId);
    const changes = await db.query("ledgerChanges").withIndex("by_society_record", (q) =>
      q.eq("societyId", societyId).eq("recordTable", "journalEntries").eq("recordId", journalEntryId),
    ).collect();
    assert.deepEqual(changes.map((change) => change.action), ["posted"]);
    assert.ok(changes[0].after);
    const lines = await db.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", journalEntryId)).collect();
    return lines.find((line) => line.side === "debit")?.amountCents;
  }));
});
assert.deepEqual(scheduleOutput, [33, 33, 34]);
const { fiscalYearEnd: _fiscalYearEnd, ...depArgs } = depreciation;
const depId = await maker.mutation(api.depreciation.saveSchedule, { ...depArgs, societyId, assetId, assetAccountId: fixed, autoPost: false });
assert.equal((await maker.mutation(api.depreciation.postThrough, { id: depId, throughDate: "2026-02-28" })).posted.length, 2);
assert.equal((await maker.mutation(api.depreciation.postThrough, { id: depId, throughDate: "2026-02-28" })).posted.length, 0);
await maker.mutation(api.depreciation.dispose, { id: depId, disposalDate: "2026-03-01", proceedsCents: 0 });
assert.equal((await t.run(({ db }) => db.get(assetId)))?.bookValueCents, 0);
assert.equal((await t.run(({ db }) => db.get(assetId)))?.status, "Disposed");
const seriesId = await maker.mutation(api.invoices.upsertSeries, {
  societyId, name: "Fixture invoice series", partyKind: "custom", billToName: "Fixture tenant", terms: "net_30", currency: "CAD",
  frequency: "monthly", startDate: "2026-01-31", endKind: "after_count", endAfterCount: 1,
  lines: [{ item: "Synthetic rent", quantity: 1, unitPriceCents: 1_000 }],
});
const seriesSchedule = { societyId, name: "Invoice generation", kind: "invoice", mode: "draft", invoiceSeriesId: seriesId };
const linkedSchedule = await maker.mutation(api.recurringSchedules.save, seriesSchedule);
await assert.rejects(maker.mutation(api.recurringSchedules.save, seriesSchedule), /already has an active recurring schedule/);
const deliveryId = await t.run(({ db }) => db.insert("billingAutomationSchedules", {
  societyId, name: "Fixture invoice delivery", kind: "recurring_invoice", sourceId: seriesId, active: true,
  recipients: ["recipient@example.test"], recipientsConfirmed: true, timezone: "America/Vancouver", localTime: "09:00",
  cadence: "monthly", anchorDay: 31, nextLocalDate: "2026-01-31", nextRunAtISO: at, createdByUserId: "fixture", createdAtISO: at, updatedAtISO: at,
}));
await assert.rejects(maker.mutation(api.recurringSchedules.runNow, { id: linkedSchedule }), /Automatic delivery already runs this series/);
await t.run(({ db }) => db.patch(deliveryId, { active: false }));
assert.equal((await maker.mutation(api.recurringSchedules.runNow, { id: linkedSchedule })).made, 1);
assert.equal((await maker.mutation(api.recurringSchedules.runNow, { id: linkedSchedule })).made, 0);
console.log("PASS Convex posting retries, locked prepaid terms, invoice automation conflicts and disposal");

const bank = { institution: "999", transit: "01234", account: "001234567890" };
const file = buildCpa005File({
  originatorId: "9990001234", fileCreationNumber: 17, creationDate: "2026-02-01", dueDate: "2026-02-02", destinationDataCentre: "86900",
  currency: "CAD", originatorShortName: "FIXTURE", originatorLongName: "SYNTHETIC FIXTURE", returnBanking: bank, transactionCode: "460",
}, Array.from({ length: 7 }, (_, index) => ({ amountCents: 100 + index, payeeName: "Fixture", banking: bank, crossReference: `FIX-${index}`, ...(index === 6 ? { transactionCode: "452" } : {}) })));
const parsed = parseCpa005File(file.content);
assert.deepEqual(parsed.records.map((row) => row.length), [1464, 1464, 1464, 1464]);
assert.equal(parsed.trailer.creditCount, 7);
assert.equal(parsed.trailer.creditTotalCents, 721);
assert.equal(parsed.credits[0].account, bank.account);
assert.equal(parsed.credits[6].transactionCode, "452");

// A bill is paid only to a payee linked to its vendor (scripts/check-finance-security.ts).
const vendorId = await t.run(({ db }) => db.insert("accountingCounterparties", { societyId, name: "Fixture supplier", kind: "vendor", provider: "societyer", createdAtISO: at, updatedAtISO: at }));
const bill = await maker.mutation(api.bills.upsert, { societyId, vendorId, billNumber: "FIX-1", billDate: "2026-01-01", currency: "CAD", lines: [{ key: "line", accountId: expense, amountCents: 600_001 }] });
await t.run(({ db }) => db.patch(bill.id, { status: "approved" }));
const payeeId = await maker.mutation(api.paymentBatches.savePayee, { societyId, name: "Fixture supplier", kind: "vendor", counterpartyId: vendorId });
await assert.rejects(viewer.mutation(api.paymentBatches.savePayeeBanking, { id: payeeId, ...bank }), /forbidden|finance|permission|admin/i);
await maker.mutation(api.paymentBatches.savePayeeBanking, { id: payeeId, ...bank });
await maker.mutation(api.paymentBatches.saveSettings, { societyId, originatorId: "9990001234", destinationDataCentre: "86900", originatorShortName: "FIXTURE", originatorLongName: "SYNTHETIC FIXTURE", nextFileCreationNumber: 17, fundingAccountId: bankId });
await maker.mutation(api.paymentBatches.saveReturnBanking, { societyId, ...bank, account: "000011112222" });
const batches = await maker.query(api.paymentBatches.workspace, { societyId });
assert.doesNotMatch(JSON.stringify(batches), new RegExp(bank.account));
const vault = await t.run(({ db }) => db.query("secretVaultItems").collect());
assert.equal(vault.length, 2);
assert.ok(vault.every((row) => row.secretEncrypted?.startsWith("v1.")));
assert.doesNotMatch(JSON.stringify(vault), new RegExp(bank.account));
const batchId = await maker.mutation(api.paymentBatches.createBatch, { societyId, format: "cpa005", paymentDate: batches.today, items: [{ kind: "bill", billId: bill.id, payeeId }] });
const id = { id: batchId };
await maker.mutation(api.paymentBatches.submit, id);
await assert.rejects(maker.mutation(api.paymentBatches.approve, id), /own batch/i);
assert.equal(await reviewer.mutation(api.paymentBatches.approve, id), "awaiting_approval");
await assert.rejects(reviewer.mutation(api.paymentBatches.approve, id), /already approved/i);
await assert.rejects(maker.mutation(api.paymentBatches.generateFile, id), /approve the batch/i);
assert.equal(await second.mutation(api.paymentBatches.approve, id), "approved");
await maker.mutation(api.paymentBatches.savePayeeBanking, { id: payeeId, ...bank, account: "001234567891" });
await assert.rejects(maker.mutation(api.paymentBatches.generateFile, id), /changed since submission/i);
await maker.mutation(api.paymentBatches.decline, { ...id, reason: "Review updated bank details" });
await maker.mutation(api.paymentBatches.submit, id);
await reviewer.mutation(api.paymentBatches.approve, id);
await second.mutation(api.paymentBatches.approve, id);
const first = await maker.mutation(api.paymentBatches.generateFile, id);
const retried = await maker.mutation(api.paymentBatches.generateFile, id);
assert.equal(retried.content, first.content);
assert.equal(first.fileCreationNumber, 17);
assert.equal(parseCpa005File(first.content).credits[0].amountCents, 600_001);
const fileHistory = (await maker.query(api.paymentBatches.workspace, { societyId })).batches[0].files;
assert.equal(fileHistory.length, 1);
assert.equal((await maker.query(api.paymentBatches.workspace, { societyId })).settings.nextFileCreationNumber, 17);
await maker.mutation(api.paymentBatches.confirmSent, id);
await maker.mutation(api.paymentBatches.confirmSent, id);
assert.equal((await t.run(({ db }) => db.get(bill.id)))?.payments.length, 1);
assert.equal((await maker.query(api.paymentBatches.workspace, { societyId })).settings.nextFileCreationNumber, 18);
const debit = await t.run(({ db }) => db.insert("financialTransactions", {
  societyId, connectionId: booksConnectionId, accountId: bankId, externalId: "fixture-debit", date: batches.today,
  description: "Synthetic batch debit", amountCents: -600_001,
}));
await maker.mutation(api.paymentBatches.matchBankDebit, { ...id, financialTransactionId: debit });
assert.equal((await maker.query(api.paymentBatches.workspace, { societyId })).batches[0].status, "matched");
assert.equal((await t.run(({ db }) => db.get(debit)))?.matchedKind, "payment_batch");
console.log("PASS CPA-005 field positions, encrypted details, independent approvals, file retries, send confirmation and debit matching");

// A payment that came back reopens the bill and flags the payee's bank details.
const sentItem = (await maker.query(api.paymentBatches.workspace, { societyId })).batches[0].items[0];
assert.ok(sentItem.bankingUpdatedAtISO, "approvers see when the bank details last changed");
assert.equal(sentItem.bankingChangedSinceLastPayment, true, "never paid before: the details are new to approvers");
await assert.rejects(maker.mutation(api.paymentBatches.markItemReturned, { ...id, itemKey: sentItem.key, reason: " " }), /why/i);
await maker.mutation(api.paymentBatches.markItemReturned, { ...id, itemKey: sentItem.key, reason: "Account closed" });
await maker.mutation(api.paymentBatches.markItemReturned, { ...id, itemKey: sentItem.key, reason: "Account closed" });
const reopened = await t.run(({ db }) => db.get(bill.id));
assert.equal(reopened?.payments.length, 1);
assert.ok(reopened?.payments[0].reversedDate, "the bill payment is reversed, not deleted");
const afterReturn = await maker.query(api.paymentBatches.workspace, { societyId });
assert.equal(afterReturn.batches[0].items[0].status, "returned");
assert.equal(afterReturn.batches[0].returnedCount, 1);
assert.ok(afterReturn.payees.find((payee: { _id: string }) => payee._id === payeeId)?.bankingNeedsCheckAtISO, "the payee's bank details are flagged");
assert.ok(afterReturn.candidates.bills.some((candidate: { billId: string }) => candidate.billId === bill.id), "the reopened bill can be paid again");

// A manual run of cheques: same approvals, no bank file, a cheque number for each payment.
const runId = await maker.mutation(api.paymentBatches.createBatch, { societyId, format: "manual", paymentMethod: "cheque", fundingAccountId: bankId, paymentDate: batches.today, items: [{ kind: "bill", billId: bill.id }] });
const run = { id: runId };
const draftRun = (await maker.query(api.paymentBatches.workspace, { societyId })).batches.find((row: { _id: string }) => row._id === runId);
// The bill's vendor has a linked payee, which is chosen for it; a manual run would also go without one.
assert.equal(draftRun.items[0].payeeId, payeeId, "the payee linked to the bill's vendor is chosen by default");
assert.equal(draftRun.items[0].method, "cheque");
await maker.mutation(api.paymentBatches.submit, run);
await assert.rejects(maker.mutation(api.paymentBatches.approve, run), /own batch/i);
await reviewer.mutation(api.paymentBatches.approve, run);
assert.equal(await second.mutation(api.paymentBatches.approve, run), "approved");
await assert.rejects(maker.mutation(api.paymentBatches.generateFile, run), /no bank file/i);
await assert.rejects(maker.mutation(api.paymentBatches.confirmSent, run), /cheque number/i);
await assert.rejects(maker.mutation(api.paymentBatches.confirmSent, { ...run, payments: [{ key: draftRun.items[0].key, reference: "CHQ-A" }] }), /digits only/i);
await maker.mutation(api.paymentBatches.confirmSent, { ...run, payments: [{ key: draftRun.items[0].key, reference: "1042" }] });
const paidByCheque = await t.run(({ db }) => db.get(bill.id));
const cheque = paidByCheque?.payments.find((payment) => !payment.reversedDate);
assert.equal(cheque?.method, "cheque");
assert.equal(cheque?.reference, "1042");
assert.equal(cheque?.cashAccountId, bankId, "a cheque leaves the run's bank account directly");
const sentRun = (await maker.query(api.paymentBatches.workspace, { societyId })).batches.find((row: { _id: string }) => row._id === runId);
assert.equal(sentRun.status, "sent");
assert.equal(sentRun.items[0].paymentReference, "1042");
await assert.rejects(maker.mutation(api.paymentBatches.matchBankDebit, { ...run, financialTransactionId: debit }), /own bank line/i);
// The audit log records both with the acting user and channel: the return (and the flagged bank details) once, the run's cheque numbers.
const makerUserId = await t.run(async ({ db }) => (await db.query("users").collect()).find((row) => row.authSubject === "maker")?._id);
const auditRows = await t.run(({ db }) => db.query("activity").collect());
const returnedRows = auditRows.filter((row) => row.entityType === "paymentBatches" && row.action === "payment-returned");
assert.equal(returnedRows.length, 1, "a second click on an already returned payment writes nothing");
assert.equal(returnedRows[0].actorUserId, makerUserId);
assert.equal(returnedRows[0].via, "app");
assert.match(returnedRows[0].summary, /as returned .*Account closed.*bank details are flagged/);
const runSent = auditRows.find((row) => row.entityType === "paymentBatches" && row.action === "payment-run-sent" && row.subjectId === runId);
assert.equal(runSent?.actorUserId, makerUserId);
assert.match(String(runSent?.summary), /by Cheque 1042/);
console.log("PASS returned payments reopen the bill, manual cheque runs record each cheque number, both in the audit log");

const invoiceId = await maker.mutation(api.invoices.upsert, {
  societyId, partyKind: "customer", billToName: "Synthetic customer", billToEmail: "never-send@example.test", issueDate: "2026-01-05", terms: "net_30", currency: "CAD",
  lines: [{ key: "line", item: "Synthetic service", quantity: 1, unitPriceCents: 4_900 }],
});
await maker.mutation(api.invoices.issue, { societyId, ids: [invoiceId] });
const connectionId = await maker.mutation(api.onlinePayments.connect, { societyId, secretKey: "sk_test_FixtureOnly0000", webhookSecret: "whsec_FixtureOnly000000" });
await assert.rejects(maker.mutation(api.onlinePayments.createPayLink, { invoiceId }), /connecting Stripe/i);
await maker.mutation(api.onlinePayments.connect, { societyId, secretKey: "sk_live_FixtureOnly0000", webhookSecret: "whsec_FixtureOnly000001" });
const link = await maker.mutation(api.onlinePayments.createPayLink, { invoiceId });
assert.equal((await maker.mutation(api.onlinePayments.createPayLink, { invoiceId })).token, link.token);
const publicPage = await t.query(api.onlinePayments.publicPayPage, { token: link.token });
assert.equal(publicPage.invoice.balanceCents, 4_900);
assert.doesNotMatch(JSON.stringify(publicPage), /@example\.test|FixtureOnly/);
// The pay page shows the invoice itself: lines with amounts, totals with tax, and a PDF source without payment or bookkeeping history.
assert.ok(publicPage.invoice.lines.length > 0 && publicPage.invoice.lines.every((line: { amountCents: number }) => Number.isInteger(line.amountCents)));
assert.equal(publicPage.invoice.subtotalCents + publicPage.invoice.taxes.reduce((sum: number, tax: { cents: number }) => sum + tax.cents, 0) - publicPage.invoice.discountCents + publicPage.invoice.shippingCents - publicPage.invoice.withholdingCents, publicPage.invoice.totalCents);
assert.ok(publicPage.document && !("payments" in publicPage.document) && !("timeline" in publicPage.document) && !("journalEntryId" in publicPage.document));
assert.equal(publicPage.voided, false);
const originalFetch = globalThis.fetch;
const requests: string[] = [];
globalThis.fetch = async (input, init) => {
  assert.equal(String(input), "https://api.stripe.com/v1/checkout/sessions", "Outbound requests may only reach the fake Checkout fixture.");
  const fields = init?.body as URLSearchParams;
  assert.equal(fields.get("line_items[0][price_data][unit_amount]"), "4900");
  assert.equal(fields.get("payment_method_types[0]"), "card");
  assert.match(fields.get("success_url") ?? "", /finance\.example\.test\/pay\/.*\?paid=1$/);
  requests.push(new Headers(init?.headers).get("idempotency-key") ?? "");
  return Response.json({ id: "cs_fixture", url: "https://checkout.stripe.com/c/pay/cs_fixture", expires_at: Math.floor(Date.now() / 1000) + 86_400 });
};
try {
  const checkout = { token: link.token };
  assert.equal((await t.action(api.onlinePayments.startCheckout, checkout)).url, "https://checkout.stripe.com/c/pay/cs_fixture");
  await t.action(api.onlinePayments.startCheckout, checkout);
  assert.equal(requests.length, 2);
  assert.ok(requests[0] && requests[0] === requests[1]);
  await t.run(({ db }) => db.patch(link._id, { lastCheckoutExpiresAtISO: "2026-01-01T00:00:00.000Z" }));
  await t.action(api.onlinePayments.startCheckout, checkout);
  assert.ok(requests[2] && requests[2] !== requests[0], "An expired Checkout Session gets a new idempotency key");
} finally { globalThis.fetch = originalFetch; }
const event = (id: string, livemode: boolean, amount = 4_900) => JSON.stringify({
  id, livemode, type: "checkout.session.completed", created: Date.parse("2026-01-06T16:00:00Z") / 1000,
  data: { object: { id: "cs_fixture", payment_status: "paid", payment_intent: "pi_fixture", amount_total: amount, currency: "cad",
    metadata: { kind: "societyer_invoice", societyId, invoiceId, payLinkId: link._id } } },
});
const apply = (eventJson: string) => t.mutation(internal.onlinePayments._applyEvent, { connectionId, eventJson, fee: { feeCents: 150, netCents: 4_750 } });
assert.equal((await apply(event("evt_test", false))).outcome, "ignored");
assert.equal((await apply(event("evt_one", true))).outcome, "recorded");
assert.equal((await apply(event("evt_one", true))).outcome, "duplicate");
assert.equal((await apply(event("evt_two", true))).outcome, "duplicate");
assert.equal((await t.query(api.onlinePayments.publicPayPage, { token: link.token })).paid, true);
assert.equal((await t.run(({ db }) => db.query("stripeInvoicePayments").collect())).length, 1);
await maker.mutation(api.onlinePayments.revokePayLink, { id: link._id });
assert.equal(await t.query(api.onlinePayments.publicPayPage, { token: link.token }), null);
console.log("PASS public link, fake Checkout cents and retries, test-mode rejection, webhook deduplication and revocation");

const historicalAccountId = await t.run(async ({ db }) => {
  const accountId = await db.insert("financialAccounts", {
    societyId, connectionId: booksConnectionId, externalId: "personal-card-fixture", name: "Personal card fixture",
    accountType: "Bank", currency: "CAD", balanceCents: -9_120, isRestricted: false, sourceSystem: "wave",
  });
  const addLine = (externalId: string, date: string, amountCents: number) => db.insert("financialTransactions", {
    societyId, connectionId: booksConnectionId, accountId, externalId, date, amountCents,
    description: externalId, counterparty: "Subscription fixture", category: "Software",
  });
  for (let i = 0; i < 122; i += 1) await addLine(`old-${i}`, "2025-01-31", -2_499);
  await addLine("cutoff-day", "2025-04-01", -2_499);
  await addLine("refund", "2025-04-09", 499);
  await addLine("recent", "2025-05-31", -2_499);
  return accountId;
});
const historyArgs = { societyId, accountId: historicalAccountId, claimantName: "Claimant fixture", dismissBefore: "2025-04-01" };
await assert.rejects(viewer.mutation(api.expenseReports.importHistory, historyArgs), /forbidden|permission|finance/i);
const pageOne = await maker.mutation(api.expenseReports.importHistory, historyArgs);
assert.ok(pageOne.nextCursor);
const pageTwo = await maker.mutation(api.expenseReports.importHistory, { ...historyArgs, cursor: pageOne.nextCursor });
assert.equal(pageTwo.nextCursor, null);
assert.equal(pageOne.added + pageTwo.added, 125);
assert.equal(pageOne.dismissed + pageTwo.dismissed, 122);
const repeat = await maker.mutation(api.expenseReports.importHistory, historyArgs);
assert.equal(repeat.existing, 120);
assert.equal(repeat.added, 0);
const review = await maker.query(api.expenseReports.history, { societyId, state: "review" });
assert.equal(review.entries.length, 3);
assert.equal(review.entries.find((entry) => entry.description === "refund")?.amountCents, 499);
const purchase = review.entries.find((entry) => entry.description === "cutoff-day");
assert.ok(purchase);
const olderHistory = await maker.query(api.expenseReports.history, { societyId, state: "dismissed" });
assert.ok(olderHistory.nextCursor);
assert.equal(olderHistory.entries.length, 40);
const oldEntry = olderHistory.entries[0];
await maker.mutation(api.expenseReports.updateHistory, { id: oldEntry._id, action: "restore" });
const archivedAgain = await maker.mutation(api.expenseReports.dismissHistoryBefore, { societyId, date: "2025-04-01" });
assert.equal(archivedAgain.count, 1);

const line = { description: "Subscription charge", merchant: "Subscription fixture", category: "Software", incurredAtISO: "2025-04-01", amountCents: 2_000 };
const reportArgs = { societyId, claimantName: "Claimant fixture", title: "Historical report", category: "Other", amountCents: 1, currency: "CAD", incurredAtISO: "2025-05-01", status: "Draft", lines: [line, { ...line, description: "Materials", category: "Supplies", amountCents: 500 }] };
const importedClaim = await maker.mutation(api.expenseReports.upsert, { ...reportArgs, historyEntryId: purchase._id });
const report = await t.run(({ db }) => db.get(importedClaim));
assert.equal(report?.amountCents, 2_500);
assert.equal(report?.category, "Multiple categories");
assert.equal(report?.incurredAtISO, "2025-04-01");
assert.deepEqual(reimbursementBalances(report ? [report] : []), []);
await assert.rejects(maker.mutation(api.expenseReports.upsert, { ...reportArgs, historyEntryId: purchase._id }), /unreviewed purchase/);
assert.equal((await maker.query(api.expenseReports.history, { societyId, state: "linked" })).entries[0].claimId, importedClaim);
await maker.mutation(api.expenseReports.setStatus, { id: importedClaim, status: "Submitted" });
await reviewer.mutation(api.expenseReports.decide, { id: importedClaim, decision: "approve" });
const approved = await t.run(({ db }) => db.get(importedClaim));
assert.equal(reimbursementBalances(approved ? [approved] : [])[0]?.owedCents, 2_500);
await maker.mutation(api.expenseReports.upsert, { ...reportArgs, id: importedClaim, status: "Approved", lines: [line, { ...line, amountCents: 500 }] });
assert.equal((await t.run(({ db }) => db.get(importedClaim)))?.status, "Submitted", "Changing line details resets approval even when the total is unchanged");
// Asking for changes sends the claim back marked as a request, not a decline; resubmitting clears it.
await assert.rejects(reviewer.mutation(api.expenseReports.decide, { id: importedClaim, decision: "request_changes", reason: "" }), /what needs to change/i);
await reviewer.mutation(api.expenseReports.decide, { id: importedClaim, decision: "request_changes", reason: "Attach the invoice" });
const sentBack = await t.run(({ db }) => db.get(importedClaim));
assert.deepEqual([sentBack?.status, sentBack?.changesRequested, sentBack?.declinedReason, sentBack?.approvalTrail?.at(-1)?.action], ["Rejected", true, "Attach the invoice", "changes_requested"]);
await maker.mutation(api.expenseReports.setStatus, { id: importedClaim, status: "Submitted" });
assert.deepEqual([(await t.run(({ db }) => db.get(importedClaim)))?.status, (await t.run(({ db }) => db.get(importedClaim)))?.changesRequested], ["Submitted", undefined]);
await maker.mutation(api.expenseReports.remove, { id: importedClaim });
assert.ok((await maker.query(api.expenseReports.history, { societyId, state: "review" })).entries.some((entry) => entry._id === purchase._id));

const reimbursementScheduleId = await maker.mutation(api.recurringSchedules.save, {
  societyId, name: "Fixture subscription", kind: "reimbursement", mode: "draft", frequency: "monthly", startDate: "2025-01-31", endKind: "on_date", endDate: "2025-03-31",
  reimbursement: { claimantName: "Claimant fixture", category: "Software", merchant: "Subscription fixture", currency: "CAD", amountCents: 2_499 },
});
assert.equal((await t.mutation(internal.recurringSchedules._runSchedule, { id: reimbursementScheduleId }))?.made, 3);
assert.equal((await maker.mutation(api.recurringSchedules.runNow, { id: reimbursementScheduleId })).made, 0);
const reimbursementRuns = await t.run(async ({ db }) => {
  const runs = await db.query("recurringScheduleRuns").withIndex("by_schedule", (q) => q.eq("scheduleId", reimbursementScheduleId)).collect();
  return Promise.all(runs.map(async (run) => ({ run, claim: run.expenseReportId ? await db.get(run.expenseReportId) : null })));
});
assert.deepEqual(reimbursementRuns.map(({ run }) => run.occurrenceDate), ["2025-01-31", "2025-02-28", "2025-03-31"]);
assert.ok(reimbursementRuns.every(({ run, claim }) => !run.journalEntryId && claim?.status === "Draft" && claim.amountCents === 2_499));
assert.deepEqual(reimbursementBalances(reimbursementRuns.flatMap(({ claim }) => claim ? [claim] : [])), []);
console.log("PASS itemized claim approvals, paged history import, cutoff dismissal and restoration, and recurring draft reimbursements");
