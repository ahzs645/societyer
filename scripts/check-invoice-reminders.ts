// Automatic invoice reminders and "Finalize and send" gate (npm run
// test:invoice-reminders): which reminder is due on a given day for an invoice
// that is sent, paid, void, unsent or has no address; a slot is never sent
// twice and an earlier missed slot is never sent after a later one; then the
// portable handlers on the demo seed: turning reminders on schedules the next
// reminder, the delivery pipeline prepares one run per slot (idempotent on a
// second scan), a paid invoice stops them, sending needs a configured sender,
// and an invoice is recorded as sent only once the provider accepts it; "Send
// reminder" emails one reminder a day at most; a recurring series can skip one occurrence.
import assert from "node:assert/strict";
import {
  cleanCcEmails,
  cleanReminderOffsets,
  dueReminderSlot,
  invoiceRecipients,
  nextReminderDate,
  reminderBlock,
  reminderOffsetLabel,
  reminderSchedule,
  reminderSlotKey,
  DEFAULT_REMINDER_OFFSETS,
  type ReminderInvoiceState,
} from "../shared/invoiceReminders";
import type { PortableDoc, PortableMutationCtx } from "../shared/portable/ctx";

// ---- which reminder is due on which day
{
  const sent: ReminderInvoiceState = { lifecycle: "sent", balanceCents: 12000, dueDate: "2026-05-20", recipients: ["pay@example.org"] };
  const none = new Set<string>();
  const due = (invoice: ReminderInvoiceState, today: string, taken: ReadonlySet<string> = none) => dueReminderSlot({ invoice, offsets: DEFAULT_REMINDER_OFFSETS, today, sentKeys: taken })?.key ?? null;
  assert.equal(due(sent, "2026-05-12"), null, "nothing eight days before");
  assert.equal(due(sent, "2026-05-13"), "due-7", "a week before");
  assert.equal(due(sent, "2026-05-19"), "due-1", "the day before");
  assert.equal(due(sent, "2026-05-20"), "due-1", "on the due date the day-before reminder still goes if it hasn't");
  assert.equal(due(sent, "2026-05-21"), "due+1", "the day after");
  assert.equal(due(sent, "2026-05-27"), "due+7", "a week after");
  assert.equal(due(sent, "2026-05-30"), "due+7", "a late run still sends within the grace days");
  assert.equal(due(sent, "2026-05-31"), null, "but not long after");
  assert.equal(due(sent, "2026-05-13", new Set([reminderSlotKey(-7)])), null, "a slot is never sent twice");
  assert.equal(due(sent, "2026-05-21", new Set([reminderSlotKey(1)])), null, "and the earlier, missed slot is not sent after a later one");
  assert.equal(due({ ...sent, balanceCents: 0 }, "2026-05-21"), null, "paid (or written off): none");
  assert.equal(due({ ...sent, lifecycle: "void", balanceCents: 0 }, "2026-05-21"), null, "void: none");
  assert.equal(due({ ...sent, lifecycle: "issued" }, "2026-05-21"), null, "not sent yet: none");
  assert.equal(due({ ...sent, lifecycle: "draft" }, "2026-05-21"), null, "draft: none");
  assert.equal(due({ ...sent, recipients: [] }, "2026-05-21"), null, "no address: none");
  assert.equal(reminderBlock({ ...sent, recipients: [] }), "Add the customer's email address to send reminders.");
  assert.equal(reminderBlock({ ...sent, balanceCents: 0 }), "The invoice is paid.");
  assert.equal(nextReminderDate({ dueDate: sent.dueDate, offsets: DEFAULT_REMINDER_OFFSETS, from: "2026-05-14", sentKeys: new Set(["due-7"]) }), "2026-05-19");
  assert.equal(nextReminderDate({ dueDate: sent.dueDate, offsets: DEFAULT_REMINDER_OFFSETS, from: "2026-05-28", sentKeys: none }), null, "the schedule ends after the last slot");
  const list = reminderSchedule({ dueDate: sent.dueDate, offsets: DEFAULT_REMINDER_OFFSETS, today: "2026-05-21", sentKeys: new Set(["due-7", "due-1"]) });
  assert.deepEqual(list.map((slot) => [slot.date, slot.state]), [["2026-05-13", "sent"], ["2026-05-19", "sent"], ["2026-05-21", "due"], ["2026-05-27", "upcoming"]], "the drawer lists each date with sent marked");
  const stopped = reminderSchedule({ dueDate: sent.dueDate, offsets: DEFAULT_REMINDER_OFFSETS, today: "2026-05-21", sentKeys: new Set(["due-7"]), block: "The invoice is paid." });
  assert.deepEqual(stopped.map((slot) => slot.state), ["sent", "stopped", "stopped", "stopped"], "after payment the rest show as stopped");
  assert.deepEqual(cleanReminderOffsets([7, -7, -1, 7, 1]), [-7, -1, 1, 7], "settings keep each day once, in order");
  assert.deepEqual(cleanReminderOffsets([]), [], "every reminder can be removed");
  assert.throws(() => cleanReminderOffsets([1.5]), /whole number/);
  assert.throws(() => cleanReminderOffsets([200]), /120 days/);
  assert.equal(reminderOffsetLabel(-7), "1 week before the due date");
  assert.equal(reminderOffsetLabel(1), "1 day after the due date");
  assert.equal(reminderOffsetLabel(-3), "3 days before the due date");
  assert.deepEqual(invoiceRecipients({ billToEmail: "Pay@Example.org", ccEmails: ["pay@example.org", "board@example.org", "not an email"] }), ["pay@example.org", "board@example.org"]);
  assert.deepEqual(cleanCcEmails("a@example.org, b@example.org; a@example.org"), ["a@example.org", "b@example.org"]);
  assert.throws(() => cleanCcEmails(["nope"]), /doesn't look like an email/);
}

// ---- portable handlers on the demo seed
const { tables, society } = await import("../src/lib/staticConvexFixtures");
const { MemoryDb } = await import("../shared/portable/memoryDb");
const { makeCapabilities } = await import("../shared/portable/capabilities");
const inv = await import("../shared/functions/invoices");
const automation = await import("../shared/functions/billingAutomation");
const reminders = await import("../shared/functions/invoiceReminders");
const { billingWallTime } = await import("../shared/billingAutomation");
const { addDays } = await import("../shared/invoicing");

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
const ws = await inv.workspacePortable(ctx, { societyId: S });
const today = ws.today;
const schedulesFor = async (invoiceId: string) => (await db.query<Row>("billingAutomationSchedules").collect()).filter((row) => row.sourceId === invoiceId);
const runsFor = async (scheduleId: string) => (await db.query<Row>("billingAutomationRuns").collect()).filter((row) => row.scheduleId === scheduleId);
const at = (date: string) => billingWallTime(date, "09:30", tz);
let tz = "America/Vancouver";

// Without a sender, sending explains what to set up and nothing is queued.
const plain = await inv.upsertPortable(ctx, { societyId: S, partyKind: "custom", billToName: "Reminder Test", billToEmail: "treasurer@example.org", issueDate: today, terms: "net_14", lines: [{ item: "Hall rental", quantity: 1, unitPriceCents: 15000 }], autoReminders: true, ccEmails: ["board@example.org"] });
const draftPlan = await reminders.sendDraftPortable(ctx, { id: String(plain) });
assert.equal(draftPlan.sender.ready, false);
assert.match(draftPlan.sender.hint!, /Sender settings/);
assert.deepEqual([draftPlan.to, draftPlan.cc], ["treasurer@example.org", ["board@example.org"]], "the review step starts from the invoice's addresses");
await assert.rejects(() => reminders.sendInvoicePortable(ctx, { id: String(plain), to: "treasurer@example.org", subject: "Invoice", message: "Hello" }), /Sender settings/);
assert.equal((await schedulesFor(String(plain))).length, 0, "a draft with reminders on has nothing scheduled yet");

// With a sender: Finalize and send queues one email; the invoice is sent only on provider acceptance.
await automation.saveSettingsPortable(ctx, { societyId: S, enabled: true, fromEmail: "billing@example.org", fromName: "Example Society", senderConfirmed: true });
const queued = await reminders.sendInvoicePortable(ctx, { id: String(plain), to: "treasurer@example.org", cc: ["board@example.org"], subject: "Invoice from Example Society", message: "Hello, please find the invoice attached." });
assert.equal(queued.now, true);
let invoice = (await db.get(String(plain)))!;
assert.equal(invoice.status, "issued", "finalized, not yet recorded as sent");
const sendSchedule = (await schedulesFor(String(plain))).find((row) => row.kind === "invoice_send")!;
assert.deepEqual(sendSchedule.recipients, ["treasurer@example.org", "board@example.org"]);
const organization = (await db.get(S))!;
const { resolutionTimeZone } = await import("../shared/writtenResolutionEvidence");
tz = resolutionTimeZone(organization as Parameters<typeof resolutionTimeZone>[0]);
const nowIso = new Date(Date.now() + 60_000).toISOString();
const prepared = await automation.prepareDuePortable(ctx, { societyId: S, atISO: nowIso });
const sendRun = (await runsFor(sendSchedule._id))[0];
assert.ok(sendRun && prepared.includes(sendRun._id), "the send is prepared on the delivery pipeline");
assert.deepEqual([sendRun.occurrenceKey, sendRun.emailSubject, sendRun.deliveries.length], ["send", "Invoice from Example Society", 2]);
assert.equal((await db.get(sendSchedule._id))!.active, false, "a send runs once");
// Simulate the provider accepting both messages, then the pipeline's finalize step.
const acceptedAtISO = new Date().toISOString();
await db.patch(sendRun._id, { status: "accepted", deliveries: sendRun.deliveries.map((delivery: Row) => ({ ...delivery, status: "accepted", provider: "test", providerId: `msg-${delivery.to}`, acceptedAtISO })) });
await automation.finalizeRunPortable(ctx, { societyId: S, id: sendRun._id });
invoice = (await db.get(String(plain)))!;
assert.deepEqual([invoice.status, invoice.externalDelivery?.method, invoice.externalDelivery?.source], ["sent", "email", "automation"], "recorded as sent by email once the provider accepted it");

// Now sent with reminders on: the next reminder is scheduled.
const autoSchedule = (await schedulesFor(String(plain))).find((row) => row.autoReminder)!;
assert.ok(autoSchedule?.active, "turning reminders on and sending schedules them");
const dueDate = String(invoice.dueDate);
assert.equal(autoSchedule.nextLocalDate, addDays(dueDate, -7), "the first reminder is a week before the due date");
assert.deepEqual(autoSchedule.recipients, ["treasurer@example.org", "board@example.org"], "reminders go to the customer and CC");
// The reminder a week before: one run, and a second scan the same day adds none.
const weekBefore = at(addDays(dueDate, -7));
await automation.prepareDuePortable(ctx, { societyId: S, atISO: weekBefore });
await automation.prepareDuePortable(ctx, { societyId: S, atISO: weekBefore });
let runs = await runsFor(autoSchedule._id);
assert.deepEqual(runs.map((run) => run.occurrenceKey), ["due-7"], "one reminder run for the slot, never two");
assert.match(String(runs[0].emailText), /friendly reminder/);
assert.equal((await db.get(autoSchedule._id))!.nextLocalDate, addDays(dueDate, -1), "the schedule moves to the next reminder");
let plan = await reminders.reminderPlanPortable(ctx, { id: String(plain) });
assert.equal(plan.slots[0].state, "upcoming", "a reminder still being delivered isn't marked sent");
await db.patch(runs[0]._id, { status: "accepted" });
plan = await reminders.reminderPlanPortable(ctx, { id: String(plain) });
assert.deepEqual(plan.slots.map((slot) => slot.key), ["due-7", "due-1", "due+1", "due+7"]);
assert.equal(plan.slots[0].state, "sent", "an accepted reminder is marked sent");
// Paid: the rest stop.
await inv.recordPaymentPortable(ctx, { id: String(plain), date: today, amountCents: 15000, method: "cheque" });
await automation.prepareDuePortable(ctx, { societyId: S, atISO: at(addDays(dueDate, -1)) });
runs = await runsFor(autoSchedule._id);
assert.equal(runs.length, 1, "no reminder for a paid invoice");
assert.equal((await db.get(autoSchedule._id))!.active, false, "and its schedule pauses");

// Turning reminders off pauses them; an invoice without an address never gets any.
const noAddress = await inv.upsertPortable(ctx, { societyId: S, partyKind: "custom", billToName: "No Email Co", issueDate: today, terms: "net_14", lines: [{ item: "Room", quantity: 1, unitPriceCents: 5000 }], autoReminders: true });
await inv.markSentPortable(ctx, { societyId: S, ids: [String(noAddress)], method: "post", sentDate: today });
assert.equal((await schedulesFor(String(noAddress))).length, 0, "no address, no reminder schedule");
assert.equal((await reminders.reminderPlanPortable(ctx, { id: String(noAddress) })).block, "Add the customer's email address to send reminders.");
const withAddress = await inv.upsertPortable(ctx, { societyId: S, partyKind: "custom", billToName: "Off Switch Ltd", billToEmail: "ap@example.org", issueDate: today, terms: "net_14", lines: [{ item: "Room", quantity: 1, unitPriceCents: 5000 }] });
await inv.markSentPortable(ctx, { societyId: S, ids: [String(withAddress)], method: "email", sentDate: today });
assert.equal((await schedulesFor(String(withAddress))).length, 0, "reminders default to off unless Invoice settings turn them on");
await reminders.setAutoRemindersPortable(ctx, { id: String(withAddress), enabled: true });
assert.equal((await schedulesFor(String(withAddress))).find((row) => row.autoReminder)?.active, true);
await reminders.setAutoRemindersPortable(ctx, { id: String(withAddress), enabled: false });
assert.equal((await schedulesFor(String(withAddress))).find((row) => row.autoReminder)?.active, false, "turning them off pauses the schedule");

// "Send reminder" with a sender set up emails one reminder (not an Outbox draft), once a day at most.
const manual = await inv.sendRemindersPortable(ctx, { societyId: S, ids: [String(withAddress)] });
assert.deepEqual([manual.emailed, manual.created], [1, 0], "a reminder is emailed, not drafted");
await inv.sendRemindersPortable(ctx, { societyId: S, ids: [String(withAddress)] });
const manualSchedules = (await schedulesFor(String(withAddress))).filter((row) => !row.autoReminder && row.kind === "invoice_reminder");
assert.equal(manualSchedules.length, 1, "asking twice the same day queues one reminder");
await automation.prepareDuePortable(ctx, { societyId: S, atISO: new Date(Date.now() + 120_000).toISOString() });
const manualRuns = await runsFor(manualSchedules[0]._id);
assert.deepEqual(manualRuns.map((run) => run.occurrenceKey), [`manual:${today}`]);
assert.match(String(manualRuns[0].emailSubject), /invoice/i);
assert.equal((await db.get(manualSchedules[0]._id))!.active, false, "and it runs once");

// Invoice settings: the default switch and the reminder days.
await inv.saveSettingsPortable(ctx, { societyId: S, prefix: ws.settings.prefix, nextNumber: (await inv.workspacePortable(ctx, { societyId: S })).settings.nextNumber, defaultTerms: "net_30", autoRemindersDefault: true, reminderOffsets: [-3, 5] });
const settings = (await inv.workspacePortable(ctx, { societyId: S })).settings;
assert.deepEqual([settings.autoRemindersDefault, settings.reminderOffsets], [true, [-3, 5]]);
const defaulted = await inv.upsertPortable(ctx, { societyId: S, partyKind: "custom", billToName: "Default On", billToEmail: "x@example.org", issueDate: today, terms: "net_14", lines: [{ item: "Room", quantity: 1, unitPriceCents: 5000 }] });
assert.equal((await db.get(String(defaulted)))!.autoReminders, true, "new invoices take the default");

// Recurring series: skipping one occurrence moves the date on without counting it as issued.
const seriesId = String(await db.insert("invoiceSeries", { societyId: S, name: "Fortnightly room rental", frequency: "every_2_weeks", startDate: "2026-01-05", nextIssueDate: "2026-01-19", endKind: "after_count", endAfterCount: 3, issuedCount: 1, autoSend: false, status: "active", partyKind: "custom", billToName: "Room renter", terms: "net_14", currency: "CAD", lines: [{ key: "l1", item: "Room", quantity: 1, unitPriceCents: 5000 }], createdAtISO: today, updatedAtISO: today }));
assert.equal(await inv.skipSeriesOccurrencePortable(ctx, { id: seriesId }), "2026-02-02", "skipping the 19th moves to two weeks later");
const skipped = (await db.get(seriesId))!;
assert.deepEqual([skipped.issuedCount, skipped.skippedCount, skipped.skippedDates], [1, 1, ["2026-01-19"]], "a skip isn't an issued invoice");
const issuedId = await inv.issueFromSeriesPortable(ctx, { id: seriesId });
assert.equal((await db.get(String(issuedId)))!.issueDate, "2026-02-02", "the next invoice is dated the occurrence after the skip");
assert.equal((await db.get(seriesId))!.nextIssueDate, "2026-02-16");

console.log("invoice reminders: ok");
