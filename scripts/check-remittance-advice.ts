/**
 * Remittance advice (shared/remittanceAdvice.ts, shared/functions/remittanceAdvice.ts):
 *
 * - its content for one bill, several bills and a claim: who paid, the date,
 *   the method and reference, the total, and each bill or claim item;
 * - bank details never beyond the last four digits; a reimbursement never
 *   mentions payroll;
 * - the vendor's setting: ask (offered, sent when someone says so), never
 *   (nothing sent), automatically (sent at once); the workspace default is ask;
 * - with no sender set up it is drafted in the Outbox; with one, it goes out
 *   through the invoice delivery pipeline with its PDF and is recorded sent
 *   when the provider accepts it; every send is recorded (to, when, by whom)
 *   and an advice can be sent again;
 * - a batch sends one advice per payee, not per item;
 * - a member of another workspace reads and sends none of it.
 */
import assert from "node:assert/strict";
import { makeCapabilities } from "../shared/portable/capabilities";
import { PortableRuntime } from "../shared/portable/define";
import { MemoryDb } from "../shared/portable/memoryDb";
import { PORTABLE_FUNCTIONS } from "../shared/functions/registry";
import { accountEnding, effectiveRemittanceSetting, remittanceEmail, remittanceReport, type RemittanceContent } from "../shared/remittanceAdvice";

/* ------------------------------------------------------------- content */
const base: RemittanceContent = {
  organizationName: "Harbour Society", payeeName: "Coastal Printing", payeeKind: "vendor", paymentDate: "2026-11-20", method: "cheque", reference: "0457",
  totalCents: 12_345, currency: "CAD", lines: [{ kind: "bill", label: "Bill", number: "INV-88", date: "2026-11-01", amountCents: 12_345 }],
};
const one = remittanceEmail(base);
assert.equal(one.subject, "Payment from Harbour Society: $123.45");
assert.match(one.text, /sent you a payment of \$123\.45 on November 20, 2026 by Cheque \(cheque number 0457\)/);
assert.match(one.text, /INV-88 · Bill \(2026-11-01\): \$123\.45/);
const several = remittanceEmail({ ...base, method: "eft", reference: "PB-0007", accountLastDigits: "4321", totalCents: 30_000, lines: [{ kind: "bill", label: "Bill", number: "A-1", amountCents: 10_000 }, { kind: "bill", label: "Bill", number: "A-2", amountCents: 20_000 }] });
assert.match(several.text, /A-1 · Bill: \$100\.00\n- A-2 · Bill: \$200\.00/);
assert.match(several.text, /Total: \$300\.00/);
assert.match(several.text, /to the account ending 4321/);
const claim = remittanceEmail({ ...base, payeeName: "Sam Lee", payeeKind: "claimant", method: "e_transfer", reference: "CA1B2C", lines: [{ kind: "claim_item", number: "1", label: "Paint · Home Depot", amountCents: 8_000 }, { kind: "claim_item", number: "2", label: "Brushes", amountCents: 4_345 }] });
assert.match(claim.subject, /^Reimbursement from Harbour Society/);
assert.match(claim.text, /It reimburses:/);
assert.doesNotMatch(`${claim.subject}\n${claim.text}\n${JSON.stringify(remittanceReport({ ...base, payeeKind: "claimant" }))}`, /payroll|pay run|net pay|wage|salary/i, "a reimbursement never mentions payroll");
assert.equal(accountEnding("••4321"), "4321");
assert.equal(accountEnding("001234567890"), "7890", "never more than the last four digits");
assert.equal(accountEnding(undefined), undefined);
assert.equal(effectiveRemittanceSetting(undefined, undefined), "ask", "the workspace default is ask");
assert.equal(effectiveRemittanceSetting("never", "auto"), "never", "the vendor's own setting wins");
assert.equal(effectiveRemittanceSetting(undefined, "auto"), "auto");
assert.equal(remittanceReport(base).blocks?.length, 1);
console.log("PASS advice content for one bill, several bills and a claim; last four digits only; no payroll words");

/* ---------------------------------------------------------------- live */
const societyId = "societies_rem";
const now = "2026-11-01T00:00:00.000Z";
const user = (key: string, role: string) => ({ _id: `users_${key}`, societyId, role, status: "Active", displayName: key, email: `${key}@example.test` });
const vendor = (key: string, name: string, extra: Record<string, unknown> = {}) => ({ _id: `accountingCounterparties_${key}`, societyId, kind: "vendor", name, email: `${key}@vendor.test`, provider: "societyer", createdAtISO: now, updatedAtISO: now, ...extra });
const bill = (key: string, vendorKey: string, vendorName: string, totalCents: number) => ({
  _id: `bills_${key}`, societyId, vendorId: `accountingCounterparties_${vendorKey}`, vendorName, billNumber: key, billDate: "2026-10-01", dueDate: "2026-10-31", terms: "net_30",
  status: "approved", currency: "CAD", lines: [{ key: "l1", accountId: "financialAccounts_expense", amountCents: totalCents }], totalCents, paidCents: 0, payments: [], approvals: [], timeline: [], createdAtISO: now, updatedAtISO: now,
});
const db = new MemoryDb({
  seed: {
    societies: [{ _id: societyId, name: "Harbour Society", fiscalYearEnd: "12-31", timeZone: "America/Vancouver" }, { _id: "societies_other", name: "Elsewhere" }],
    users: [user("owner", "Owner"), user("treasurer", "Treasurer"), user("claimant", "Member"), { _id: "users_outsider", societyId: "societies_other", role: "Owner", status: "Active", displayName: "outsider", authSubject: "outsider", authIssuer: "https://rem.example.test" }],
    financialConnections: [{ _id: "financialConnections_books", societyId, provider: "societyer", accountLabel: "Books", status: "connected", connectedAtISO: now, demo: false }],
    financialAccounts: [
      { _id: "financialAccounts_expense", societyId, connectionId: "financialConnections_books", externalId: "e", name: "Supplies", accountType: "Expense", currency: "CAD", balanceCents: 0, isRestricted: false, sourceSystem: "societyer" },
      { _id: "financialAccounts_bank", societyId, connectionId: "financialConnections_books", externalId: "b", name: "Chequing", accountType: "Bank", currency: "CAD", balanceCents: 0, isRestricted: false, sourceSystem: "societyer" },
    ],
    accountingCounterparties: [vendor("ask", "Coastal Printing"), vendor("never", "Quiet Supplies", { remittanceAdvice: "never" }), vendor("auto", "Auto Hardware", { remittanceAdvice: "auto" }), vendor("run", "Run Paper Co")],
    bills: [bill("P-1", "ask", "Coastal Printing", 12_000), bill("P-2", "ask", "Coastal Printing", 3_000), bill("P-3", "ask", "Coastal Printing", 4_000), bill("Q-1", "never", "Quiet Supplies", 5_000), bill("H-1", "auto", "Auto Hardware", 6_000), bill("R-1", "run", "Run Paper Co", 1_000), bill("R-2", "run", "Run Paper Co", 2_000)],
    expenseReports: [{ _id: "expenseReports_paint", societyId, claimantName: "claimant", claimantUserId: "users_claimant", title: "Paint for the hall", category: "Supplies", amountCents: 4_500, currency: "CAD", incurredAtISO: "2026-10-20", status: "Approved", createdAtISO: now, updatedAtISO: now }],
  },
});
const sent: Array<{ to: string; subject: string; attachments: Array<{ filename: string }> }> = [];
const email = { supportsAttachments: true, supportsIdempotency: true, sendEmail: async (input: { to: string; subject: string; attachments: Array<{ filename: string }> }) => { sent.push(input); return { id: `accepted-${sent.length}`, accepted: true }; } };
const runtime = (key: string) => new PortableRuntime({ db, capabilities: makeCapabilities({ email }), principalProvider: () => ({ kind: "user", runtime: "test", assurance: "trusted-workspace", subject: key, userId: `users_${key}`, societyId }) }).registerAll(PORTABLE_FUNCTIONS);
const treasurer = runtime("treasurer");
const owner = runtime("owner");
const outsider = new PortableRuntime({ db, capabilities: makeCapabilities({}), principalProvider: () => ({ kind: "user", runtime: "test", assurance: "verified-jwt", subject: "outsider", issuer: "https://rem.example.test" }) }).registerAll(PORTABLE_FUNCTIONS);
type Row = Record<string, any>;
const today = ((await treasurer.runQuery("paymentBatches:workspace", { societyId })) as Row).today as string;
const advices = async () => (await db.query("remittanceAdvices").collect()) as Row[];
const outbox = async () => (await db.query("pendingEmails").collect()) as Row[];

// Ask (the default): offered after the payment, nothing sent until someone says so.
const paid = (await treasurer.runMutation("bills:recordPayment", { id: "bills_P-1", date: today, amountCents: 12_000, method: "cheque", reference: "0457", cashAccountId: "financialAccounts_bank" })) as Row;
assert.equal(paid.remittance.status, "offered", "the vendor's advice is offered");
assert.equal(paid.remittance.to, "ask@vendor.test", "the address comes from the vendor");
assert.equal((await outbox()).length, 0, "nothing is sent while it waits for an answer");
let advice = (await advices())[0];
assert.equal(advice.method, "cheque");
assert.equal(advice.reference, "0457");
assert.deepEqual(advice.lines.map((line: Row) => [line.number, line.amountCents]), [["P-1", 12_000]]);
assert.equal(((await db.get("bills_P-1", "bills")) as Row).payments[0].remittanceAdviceId, advice._id, "the advice is recorded on the payment");
// No sender set up: it is drafted in the Outbox, to the address chosen.
await assert.rejects(() => treasurer.runMutation("remittanceAdvice:send", { id: advice._id, to: "not an email" }), /email address/);
assert.equal((await treasurer.runMutation("remittanceAdvice:send", { id: advice._id, to: "accounts@coastal.test" }) as Row).status, "drafted");
const draft = (await outbox())[0];
assert.equal(draft.status, "draft");
assert.equal(draft.to, "accounts@coastal.test", "the address can be changed before sending");
assert.match(draft.subject, /^Payment from Harbour Society: \$120\.00/);
advice = (await advices())[0];
assert.equal(advice.deliveries.length, 1);
assert.equal(advice.deliveries[0].byName, "treasurer", "who sent it is recorded");
assert.equal(advice.deliveries[0].channel, "outbox");
await treasurer.runMutation("remittanceAdvice:send", { id: advice._id, to: "accounts@coastal.test" });
assert.equal((await advices())[0].deliveries.length, 2, "it can be sent again");

// Several bills of one vendor paid together: one advice listing each bill.
const bulk = (await treasurer.runMutation("bills:markPaid", { societyId, ids: ["bills_P-2", "bills_P-3"], date: today, method: "e_transfer", reference: "CA9X", cashAccountId: "financialAccounts_bank" })) as Row;
assert.equal(bulk.remittance.length, 1, "one advice for the vendor");
const bulkAdvice = (await advices()).find((row) => row._id === bulk.remittance[0].id)!;
assert.equal(bulkAdvice.totalCents, 7_000);
assert.deepEqual(bulkAdvice.lines.map((line: Row) => line.number).sort(), ["P-2", "P-3"]);

// Never: nothing offered, nothing sent.
const quiet = (await treasurer.runMutation("bills:recordPayment", { id: "bills_Q-1", date: today, amountCents: 5_000, method: "eft", reference: "EFT1", cashAccountId: "financialAccounts_bank" })) as Row;
assert.equal(quiet.remittance.status, "skipped");
const quietAdvice = (await advices()).find((row) => row._id === quiet.remittance.id)!;
assert.deepEqual(quietAdvice.deliveries, [], "nothing is sent when the setting says never");
assert.equal((await outbox()).filter((row) => row.to === "never@vendor.test").length, 0);

// A claim reimbursed: the claimant's advice lists the claim, and never mentions payroll.
const claimPaid = (await treasurer.runMutation("expenseReports:setStatus", { id: "expenseReports_paint", status: "Paid", paymentMethod: "e_transfer", paymentReference: "CAZ7" })) as Row;
const claimAdvice = (await advices()).find((row) => row._id === claimPaid.remittance.id)!;
assert.equal(claimAdvice.payeeKind, "claimant");
assert.equal(claimAdvice.totalCents, 4_500);
assert.equal(claimPaid.remittance.to, "claimant@example.test", "the claimant's own address");
console.log("PASS ask, never, Outbox drafts with who and when, re-send, several bills in one advice, claims");

// A sender set up and the vendor set to send automatically: through the delivery pipeline with the PDF.
await treasurer.runMutation("billingAutomation:saveSettings", { societyId, enabled: true, fromEmail: "treasurer@harbour.test", fromName: "Harbour Society", senderConfirmed: true });
const auto = (await treasurer.runMutation("bills:recordPayment", { id: "bills_H-1", date: today, amountCents: 6_000, method: "eft", reference: "EFT2", cashAccountId: "financialAccounts_bank" })) as Row;
assert.equal(auto.remittance.status, "queued", "sent automatically");
const schedules = (await db.query("billingAutomationSchedules").collect()) as Row[];
assert.equal(schedules.filter((row) => row.kind === "remittance_advice").length, 1);
const runIds = (await treasurer.runMutation("billingAutomation:prepareDue", { societyId })) as string[];
assert.equal(runIds.length, 1);
const run = (await treasurer.runQuery("billingAutomation:getRun", { societyId, id: runIds[0] })) as Row;
assert.equal(run.snapshot.kind, "remittance");
assert.equal(run.snapshot.report.title, "Remittance advice");
const outcome = (await treasurer.runMutation("billingAutomation:deliverLocal", { societyId, id: runIds[0], pdfBase64: "JVBERi0xLjQK", fileName: "Remittance.pdf" })) as Row;
assert.equal(outcome.status, "accepted");
assert.equal(sent.length, 1);
assert.equal(sent[0].to, "auto@vendor.test");
assert.match(sent[0].subject, /^Payment from Harbour Society: \$60\.00/);
assert.equal(sent[0].attachments[0].filename, "Remittance.pdf", "the PDF is attached");
assert.equal((await advices()).find((row) => row._id === auto.remittance.id)!.status, "sent", "recorded sent once the provider accepts it");

// A batch sends one advice per payee, not per item.
const runId = await treasurer.runMutation("paymentBatches:createBatch", { societyId, format: "manual", paymentMethod: "e_transfer", fundingAccountId: "financialAccounts_bank", paymentDate: today, items: [{ kind: "bill", billId: "bills_R-1" }, { kind: "bill", billId: "bills_R-2" }] }) as string;
await treasurer.runMutation("paymentBatches:submit", { id: runId });
await owner.runMutation("paymentBatches:approve", { id: runId });
const items = ((await db.get(runId, "paymentBatches")) as Row).items as Row[];
const confirmed = (await treasurer.runMutation("paymentBatches:confirmSent", { id: runId, payments: items.map((item, index) => ({ key: item.key, method: "e_transfer", reference: `RUN${index}` })) })) as Row;
assert.equal(confirmed.remittance.length, 1, "two bills to one payee: one advice");
const runAdvice = (await advices()).find((row) => row._id === confirmed.remittance[0].id)!;
assert.equal(runAdvice.lines.length, 2);
assert.equal(runAdvice.totalCents, 3_000);
assert.ok(((await db.get(runId, "paymentBatches")) as Row).items.every((item: Row) => item.remittanceAdviceId === runAdvice._id), "each item records the advice");
const byRecord = (await treasurer.runQuery("remittanceAdvice:forRecord", { batchId: runId })) as Row;
assert.equal(byRecord.advices.length, 1, "the batch lists one advice");
assert.equal(byRecord.advices[0].report.title, "Remittance advice", "it can be downloaded");
console.log("PASS automatic sending through the delivery pipeline with the PDF, one advice per payee per batch");

// Settings: the workspace default needs finance settings access; a vendor's setting is finance edit.
await treasurer.runMutation("remittanceAdvice:setVendorSetting", { vendorId: "accountingCounterparties_run", setting: "never" });
assert.equal(((await db.get("accountingCounterparties_run", "accountingCounterparties")) as Row).remittanceAdvice, "never");
await owner.runMutation("remittanceAdvice:setDefault", { societyId, setting: "auto" });
assert.equal(((await treasurer.runQuery("remittanceAdvice:settings", { societyId })) as Row).defaultSetting, "auto");

// Another workspace reads and sends none of it.
await assert.rejects(() => outsider.runQuery("remittanceAdvice:forRecord", { billId: "bills_P-1" }), /./);
await assert.rejects(() => outsider.runQuery("remittanceAdvice:get", { ids: [advice._id] }), /./);
await assert.rejects(() => outsider.runQuery("remittanceAdvice:settings", { societyId }), /./);
await assert.rejects(() => outsider.runMutation("remittanceAdvice:send", { id: advice._id, to: "thief@example.test" }), /./);
await assert.rejects(() => outsider.runMutation("remittanceAdvice:skip", { id: advice._id }), /./);
await assert.rejects(() => outsider.runMutation("remittanceAdvice:setVendorSetting", { vendorId: "accountingCounterparties_ask", setting: "auto" }), /./);
await assert.rejects(() => outsider.runMutation("remittanceAdvice:setDefault", { societyId, setting: "never" }), /./);
assert.equal((await outbox()).some((row) => row.to === "thief@example.test"), false);
console.log("PASS settings and another workspace reads and sends none of it");
