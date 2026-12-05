/**
 * The invoice and payment emails, driven from the user's action to the email
 * provider (npm run test:invoice-delivery). Each path goes through the
 * registered portable functions the app calls, then the delivery pipeline's
 * prepare and deliver steps (billingAutomation:prepareDue and
 * billingAutomation:deliverLocal, which share claim and finalize with the
 * hosted action), with the provider stubbed at the email capability, the
 * boundary check-billing-automation.ts and check-remittance-advice.ts use:
 *
 * - "Finalize and send" now, "Schedule send" for a later date, an automatic
 *   reminder falling due (including the last one, after which the reminder
 *   schedule pauses), a manual "Send reminder", and a remittance advice;
 * - exactly one message per recipient is handed to the provider;
 * - the invoice is recorded as sent only once every recipient was accepted;
 * - a retry after a provider failure neither loses nor duplicates a message,
 *   and sending the same invoice again while an earlier send waits to retry
 *   replaces it rather than adding a second email.
 *
 * Found by this check (fixed in shared/functions/billingAutomation.ts): a
 * one-off send, a manual reminder and the last automatic reminder stopped
 * their schedule when their run was prepared, and claiming the run then
 * refused it as "This schedule is paused", so those emails never reached the
 * provider.
 */
import assert from "node:assert/strict";
import { makeCapabilities } from "../shared/portable/capabilities";
import { PortableRuntime } from "../shared/portable/define";
import { MemoryDb } from "../shared/portable/memoryDb";
import type { PortableDoc } from "../shared/portable/ctx";
import { PORTABLE_FUNCTIONS } from "../shared/functions/registry";
import { billingWallTime } from "../shared/billingAutomation";
import { addDays } from "../shared/invoicing";
import { resolutionTimeZone } from "../shared/writtenResolutionEvidence";

type Row = Record<string, any>;
const { tables, society } = await import("../src/lib/staticConvexFixtures");
const seed: Record<string, PortableDoc[]> = {};
for (const [key, rows] of Object.entries(tables as Record<string, PortableDoc[]>)) seed[key] = JSON.parse(JSON.stringify(rows));
seed.users = seed.users.map((user) => ({ ...user, status: "Active", authIssuer: "https://issuer.test", authSubject: `sub-${user._id}` }));
seed.societies = [JSON.parse(JSON.stringify(society))];
const db = new MemoryDb({ seed });
const owner = seed.users.find((user) => user.role === "Owner")!;
const S = String(owner.societyId);

/* ------------------------------------------------------------ the provider stub */

type Handed = { to: string; subject: string; idempotencyKey: string; attachments: Array<{ filename: string }> };
const handed: Handed[] = [];
/** Addresses the provider refuses on the next attempt (each refusal is used once). */
const refuse = new Set<string>();
const email = {
  supportsAttachments: true,
  supportsIdempotency: true,
  sendEmail: async (input: Handed) => {
    if (refuse.delete(input.to)) throw new Error(`Provider refused ${input.to} (simulated outage)`);
    handed.push(input);
    return { id: `provider-${handed.length}`, accepted: true };
  },
};
const app = new PortableRuntime({ db, capabilities: makeCapabilities({ email }), principalProvider: () => ({ kind: "user", runtime: "test", assurance: "trusted-workspace", subject: `sub-${owner._id}`, issuer: "https://issuer.test", userId: String(owner._id), societyId: S }) }).registerAll(PORTABLE_FUNCTIONS);
const mutate = <T = Row>(name: string, args: Row) => app.runMutation(name, args) as Promise<T>;
const query = <T = Row>(name: string, args: Row) => app.runQuery(name, args) as Promise<T>;

const PDF = "JVBERi0xLjQKdGVzdA==";
const today = (await query<Row>("invoices:workspace", { societyId: S })).today as string;
const tz = resolutionTimeZone(seed.societies[0] as Parameters<typeof resolutionTimeZone>[0]);
const nowISO = () => new Date(Date.now() + 1_000).toISOString();
/** The delivery pipeline's work at a moment: prepare what is due, then deliver each run with its PDF (what useDeliveryRunner does). */
async function runPipeline(atISO = nowISO()) {
  const ids = await mutate<string[]>("billingAutomation:prepareDue", { societyId: S, atISO });
  const outcomes: string[] = [];
  for (const id of ids) outcomes.push(String((await mutate<Row>("billingAutomation:deliverLocal", { societyId: S, id, pdfBase64: PDF, fileName: "Invoice.pdf", atISO })).status));
  return { ids, outcomes };
}
/** Time passes until a failed run's retry is due (the five-minute cron, a few minutes later). */
async function retryTimeComes() {
  for (const run of (await db.query("billingAutomationRuns").collect()) as Row[]) if (["retry", "blocked"].includes(run.status)) await db.patch(run._id, { nextAttemptAtISO: new Date(Date.now() - 1_000).toISOString() });
}
const to = (address: string) => handed.filter((message) => message.to === address);
const invoiceOf = async (id: string) => (await db.get(id, "invoices")) as Row;
const runsOf = async (invoiceId: string) => ((await db.query("billingAutomationRuns").collect()) as Row[]).filter((run) => run.invoiceId === invoiceId);
const newInvoice = async (name: string, address: string, extra: Row = {}) => String(await mutate("invoices:upsert", { societyId: S, partyKind: "custom", billToName: name, billToEmail: address, issueDate: today, terms: "net_14", lines: [{ item: "Hall rental", quantity: 1, unitPriceCents: 15_000 }], ...extra }));

await mutate("billingAutomation:saveSettings", { societyId: S, enabled: true, fromEmail: "billing@example.org", fromName: "Example Society", senderConfirmed: true });

/* ------------------------------------------------------------ 1. Finalize and send, now */
{
  const id = await newInvoice("Send Now Ltd", "ap@sendnow.test");
  const queued = await mutate<Row>("invoices:send", { id, to: "ap@sendnow.test", cc: ["board@sendnow.test"], subject: "Invoice from Example Society", message: "Hello, please find the invoice attached." });
  assert.equal(queued.now, true);
  assert.equal((await invoiceOf(id)).status, "issued", "finalized (posted), not yet recorded as sent");
  // The provider takes the first address and refuses the second: nothing is recorded as sent.
  refuse.add("board@sendnow.test");
  const first = await runPipeline();
  assert.equal(first.ids.length, 1, "one run for the send");
  assert.deepEqual(first.outcomes, ["blocked"], "a provider failure leaves the run to retry");
  assert.deepEqual([to("ap@sendnow.test").length, to("board@sendnow.test").length], [1, 0]);
  assert.equal((await invoiceOf(id)).status, "issued", "not sent while a recipient is still waiting");
  // A scan before the retry is due sends nothing more.
  assert.deepEqual((await runPipeline()).outcomes.filter((status) => status === "accepted"), [], "nothing is resent before the retry");
  await retryTimeComes();
  const second = await runPipeline();
  assert.deepEqual(second.outcomes, ["accepted"]);
  assert.deepEqual([to("ap@sendnow.test").length, to("board@sendnow.test").length], [1, 1], "the retry sends only the message that failed");
  const sent = await invoiceOf(id);
  assert.deepEqual([sent.status, sent.externalDelivery?.method, sent.externalDelivery?.source], ["sent", "email", "automation"], "recorded as sent once both were accepted");
  assert.equal(sent.externalDelivery?.recipient, "ap@sendnow.test, board@sendnow.test");
  assert.ok(to("ap@sendnow.test")[0].attachments.some((attachment) => attachment.filename === "Invoice.pdf"), "with its PDF");
  // Later scans add nothing.
  await retryTimeComes();
  await runPipeline();
  assert.equal(handed.filter((message) => message.to.endsWith("@sendnow.test")).length, 2, "exactly one message per recipient");
  assert.equal((await runsOf(id)).length, 1);
  console.log("PASS Finalize and send: one message per recipient, a failed recipient retried alone, sent only when all were accepted");
}

/* ------------------------------------------------------------ 2. Schedule send for a later date */
{
  const id = await newInvoice("Later Co", "ap@later.test");
  const sendDate = addDays(today, 3);
  const queued = await mutate<Row>("invoices:send", { id, to: "ap@later.test", subject: "Invoice", message: "Hello", sendDate });
  assert.equal(queued.now, false);
  assert.equal((await runPipeline()).ids.length, 0, "nothing goes before its date");
  assert.equal(to("ap@later.test").length, 0);
  const when = new Date(Date.parse(billingWallTime(sendDate, "09:30", tz)) + 60_000).toISOString();
  const run = await runPipeline(when);
  assert.deepEqual(run.outcomes, ["accepted"], "on the date it is prepared and handed over");
  assert.equal(to("ap@later.test").length, 1);
  assert.equal((await invoiceOf(id)).status, "sent", "and recorded as sent");
  await runPipeline(new Date(Date.parse(when) + 3_600_000).toISOString());
  assert.equal(to("ap@later.test").length, 1, "once");
  console.log("PASS Schedule send: nothing before the date, one message on it, sent only then");
}

/* ------------------------------------------------------------ 3. Sending again while the first send waits to retry */
{
  const id = await newInvoice("Twice Inc", "ap@twice.test");
  await mutate("invoices:send", { id, to: "ap@twice.test", subject: "Invoice", message: "Hello" });
  refuse.add("ap@twice.test");
  assert.deepEqual((await runPipeline()).outcomes, ["blocked"]);
  assert.equal((await invoiceOf(id)).status, "issued");
  // The treasurer sends it again: the waiting send is withdrawn, not delivered as well.
  await mutate("invoices:send", { id, to: "ap@twice.test", subject: "Invoice (again)", message: "Hello again" });
  await retryTimeComes();
  const outcome = await runPipeline();
  assert.ok(outcome.outcomes.includes("accepted"));
  await retryTimeComes();
  await runPipeline();
  assert.equal(to("ap@twice.test").length, 1, "one email, not two");
  assert.equal(to("ap@twice.test")[0].subject, "Invoice (again)", "the newer one");
  const runs = await runsOf(id);
  assert.deepEqual(runs.map((run) => run.status).sort(), ["accepted", "skipped"], "the earlier run is withdrawn");
  const outbox = ((await db.query("pendingEmails").collect()) as Row[]).filter((row) => row.to === "ap@twice.test");
  assert.deepEqual(outbox.map((row) => row.status).sort(), ["cancelled", "sent"], "its Outbox message is cancelled");
  console.log("PASS sending again while a send waits to retry replaces it: one email");
}

/* ------------------------------------------------------------ 4. Automatic reminders falling due */
{
  // Due in a week: the first reminder (a week before) is due today.
  const id = await newInvoice("Reminder Ltd", "ap@reminder.test", { terms: "custom", dueDate: addDays(today, 7), ccEmails: ["cfo@reminder.test"], autoReminders: true });
  await mutate("invoices:markSent", { societyId: S, ids: [id], method: "email", sentDate: today });
  const schedule = ((await db.query("billingAutomationSchedules").collect()) as Row[]).find((row) => row.sourceId === id && row.autoReminder)!;
  assert.ok(schedule?.active, "sent with reminders on: the next reminder is scheduled");
  const due = new Date(Math.max(Date.now() + 1_000, Date.parse(String(schedule.nextRunAtISO)) + 60_000)).toISOString();
  refuse.add("cfo@reminder.test");
  assert.deepEqual((await runPipeline(due)).outcomes, ["blocked"]);
  assert.deepEqual([to("ap@reminder.test").length, to("cfo@reminder.test").length], [1, 0]);
  await retryTimeComes();
  await runPipeline(due);
  await runPipeline(due);
  assert.deepEqual([to("ap@reminder.test").length, to("cfo@reminder.test").length], [1, 1], "one reminder per recipient, the failed one retried");
  assert.match(to("ap@reminder.test")[0].subject, /reminder/i);
  const after = await invoiceOf(id);
  assert.ok(after.lastReminderAtISO, "the reminder is recorded on the invoice");
  assert.equal(after.status, "sent", "a reminder doesn't change the invoice");
  console.log("PASS an automatic reminder: one per recipient, retried after a failure, recorded on the invoice");

  // The last reminder (a week after the due date): its schedule pauses once it is prepared, and it still goes.
  const late = await newInvoice("Last Call Ltd", "ap@lastcall.test", { issueDate: addDays(today, -30), terms: "custom", dueDate: addDays(today, -7), autoReminders: true });
  await mutate("invoices:markSent", { societyId: S, ids: [late], method: "email", sentDate: addDays(today, -30) });
  const lateSchedule = ((await db.query("billingAutomationSchedules").collect()) as Row[]).find((row) => row.sourceId === late && row.autoReminder)!;
  assert.ok(lateSchedule?.active);
  const lateDue = new Date(Math.max(Date.now() + 1_000, Date.parse(String(lateSchedule.nextRunAtISO)) + 60_000)).toISOString();
  const lateRun = await runPipeline(lateDue);
  assert.equal((await db.get(lateSchedule._id, "billingAutomationSchedules"))!.active, false, "no reminder after it: the schedule pauses");
  assert.ok(lateRun.outcomes.includes("accepted"), "and the last reminder is still handed over");
  assert.equal(to("ap@lastcall.test").length, 1);
  console.log("PASS the last automatic reminder goes although its schedule pauses after it");

  // Reminders turned off while a reminder waits to retry: it is not sent.
  const off = await newInvoice("Switch Off Co", "ap@switchoff.test", { terms: "custom", dueDate: addDays(today, 7), autoReminders: true });
  await mutate("invoices:markSent", { societyId: S, ids: [off], method: "email", sentDate: today });
  const offSchedule = ((await db.query("billingAutomationSchedules").collect()) as Row[]).find((row) => row.sourceId === off && row.autoReminder)!;
  const offDue = new Date(Math.max(Date.now() + 1_000, Date.parse(String(offSchedule.nextRunAtISO)) + 60_000)).toISOString();
  refuse.add("ap@switchoff.test");
  await runPipeline(offDue);
  await mutate("invoices:setAutoReminders", { id: off, enabled: false });
  await retryTimeComes();
  await runPipeline(offDue);
  assert.equal(to("ap@switchoff.test").length, 0, "turning reminders off stops one waiting to retry");
  assert.equal((await runsOf(off))[0].status, "skipped");
  console.log("PASS turning automatic reminders off stops a reminder waiting to retry");
}

/* ------------------------------------------------------------ 5. Send reminder (by hand) */
{
  const id = await newInvoice("Manual Reminder Co", "ap@manual.test");
  await mutate("invoices:markSent", { societyId: S, ids: [id], method: "email", sentDate: today });
  const asked = await mutate<Row>("invoices:sendReminders", { societyId: S, ids: [id] });
  assert.deepEqual([asked.emailed, asked.created], [1, 0], "emailed through the pipeline, not drafted");
  refuse.add("ap@manual.test");
  assert.deepEqual((await runPipeline()).outcomes, ["blocked"]);
  assert.equal(to("ap@manual.test").length, 0);
  // Asked again while the first waits to retry: still one reminder.
  await mutate("invoices:sendReminders", { societyId: S, ids: [id] });
  await retryTimeComes();
  await runPipeline();
  await retryTimeComes();
  await runPipeline();
  assert.equal(to("ap@manual.test").length, 1, "one reminder, retried after the failure");
  assert.ok((await invoiceOf(id)).lastReminderAtISO, "recorded on the invoice once accepted");
  // A paid invoice: a reminder still waiting is not sent.
  const paid = await newInvoice("Paid Meanwhile Co", "ap@paid.test");
  await mutate("invoices:markSent", { societyId: S, ids: [paid], method: "email", sentDate: today });
  await mutate("invoices:sendReminders", { societyId: S, ids: [paid] });
  refuse.add("ap@paid.test");
  await runPipeline();
  await mutate("invoices:recordPayment", { id: paid, date: today, amountCents: 15_000, method: "cheque" });
  await retryTimeComes();
  await runPipeline();
  assert.equal(to("ap@paid.test").length, 0, "paid meanwhile: no reminder");
  console.log("PASS Send reminder: one email, retried after a failure, none once the invoice is paid");
}

/* ------------------------------------------------------------ 6. A remittance advice */
{
  const connection = ((await db.query("financialConnections").collect()) as Row[]).find((row) => row.societyId === S)!;
  const bank = String(await db.insert("financialAccounts", { societyId: S, connectionId: connection._id, externalId: "delivery:bank", name: "Delivery chequing", accountType: "Bank", currency: "CAD", balanceCents: 0, isRestricted: false, sourceSystem: "societyer" }));
  const expense = String(await db.insert("financialAccounts", { societyId: S, connectionId: connection._id, externalId: "delivery:expense", name: "Delivery supplies", accountType: "Expense", currency: "CAD", balanceCents: 0, isRestricted: false, sourceSystem: "societyer" }));
  const vendor = String(await db.insert("accountingCounterparties", { societyId: S, kind: "vendor", name: "Remit Hardware", email: "ap@remit.test", provider: "societyer", remittanceAdvice: "auto", createdAtISO: `${today}T00:00:00Z`, updatedAtISO: `${today}T00:00:00Z` }));
  const bill = String(await db.insert("bills", { societyId: S, vendorId: vendor, vendorName: "Remit Hardware", billNumber: "RH-1", billDate: today, dueDate: addDays(today, 30), terms: "net_30", status: "approved", currency: "CAD", lines: [{ key: "l1", accountId: expense, amountCents: 6_000 }], totalCents: 6_000, paidCents: 0, payments: [], approvals: [], timeline: [], createdAtISO: `${today}T00:00:00Z`, updatedAtISO: `${today}T00:00:00Z` }));
  const paid = await mutate<Row>("bills:recordPayment", { id: bill, date: today, amountCents: 6_000, method: "eft", reference: "EFT-RH", cashAccountId: bank });
  assert.equal(paid.remittance?.status, "queued", "the vendor's advice is sent automatically");
  refuse.add("ap@remit.test");
  assert.deepEqual((await runPipeline()).outcomes, ["blocked"]);
  const advice = async () => ((await db.query("remittanceAdvices").collect()) as Row[]).find((row) => row._id === paid.remittance.id)!;
  assert.notEqual((await advice()).status, "sent", "not recorded sent while the provider refuses it");
  await retryTimeComes();
  await runPipeline();
  await retryTimeComes();
  await runPipeline();
  assert.equal(to("ap@remit.test").length, 1, "one advice, retried after the failure");
  assert.equal((await advice()).status, "sent", "recorded sent once accepted");
  console.log("PASS remittance advice: one email, retried after a failure, recorded sent once accepted");
}

console.log("invoice delivery: ok");
