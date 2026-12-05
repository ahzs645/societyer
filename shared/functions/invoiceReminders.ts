/**
 * PORTABLE FUNCTIONS: automatic invoice reminders and "Finalize and send".
 *
 * Both run on the billing-automation delivery pipeline
 * (shared/functions/billingAutomation.ts): sender settings, a frozen PDF,
 * provider acceptance recorded per recipient, the Outbox audit, the hosted
 * five-minute cron and the local runner. Each invoice with "Send reminders
 * automatically" on has one hidden reminder schedule (kind invoice_reminder,
 * autoReminder) whose next run is the next reminder date; each reminder slot
 * is one run keyed by the slot, so a slot is never sent twice. Sending an
 * invoice by email is a one-shot schedule (kind invoice_send); the invoice
 * is recorded as sent only when the email provider accepts the message.
 */
import type { PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, principalUserId, requireOwnedRow } from "./access";
// Circular with ./invoices (each calls the other only inside functions). A dynamic import here fails on hosted Convex.
import { issuePortable } from "./invoices";
import { requireFinancePermission, holdsFinancePermission } from "./financeAccess";
import { resolutionCalendarDate, resolutionTimeZone } from "../writtenResolutionEvidence";
import { billingWallTime } from "../billingAutomation";
import { computeInvoiceTotals, paidCents, isCalendarDate, addDays } from "../invoicing";
import {
  REMINDER_GRACE_DAYS,
  REMINDER_LOCAL_TIME,
  cleanCcEmails,
  invoiceRecipients,
  nextReminderDate,
  reminderBlock,
  reminderOffsetsOf,
  reminderSchedule,
  reminderEmail,
  reminderSlotKey,
  type ReminderInvoiceState,
} from "../invoiceReminders";

type Row = { _id: string; societyId: string; [key: string]: any };

const FAR_FUTURE = "9999-12-31T23:59:00.000Z";

/** Runs the delivery pipeline may still pick up (or retry). */
const UNFINISHED_RUN = new Set(["queued", "retry", "blocked", "working", "uncertain"]);

/** Withdraw a prepared run nothing has been sent for: skipped, with its Outbox messages cancelled. */
async function withdrawRun(ctx: PortableMutationCtx, run: Row, reason: string, at: string) {
  const deliveries = (run.deliveries ?? []).map((delivery: Row) => ({ ...delivery, status: "skipped" }));
  for (const delivery of deliveries) if (delivery.pendingEmailId) await ctx.db.patch(delivery.pendingEmailId, { status: "cancelled", providerState: "skipped", notes: reason });
  await ctx.db.patch(run._id, { status: "skipped", deliveries, lastError: reason, leaseToken: undefined, leaseUntilISO: undefined, updatedAtISO: at, history: [...(run.history ?? []), { atISO: at, event: "skipped", detail: reason }].slice(-150) });
}

function nowISO() {
  return new Date().toISOString();
}

async function organizationOf(ctx: PortableQueryCtx, societyId: string) {
  return ctx.db.get(societyId, "societies") as Promise<Row | null>;
}

function timeZoneOf(organization: Row | null) {
  return resolutionTimeZone(organization as Parameters<typeof resolutionTimeZone>[0]);
}

async function todayFor(ctx: PortableQueryCtx, societyId: string) {
  const iso = nowISO();
  return resolutionCalendarDate(iso, timeZoneOf(await organizationOf(ctx, societyId))) ?? iso.slice(0, 10);
}

async function invoiceSettings(ctx: PortableQueryCtx, societyId: string) {
  return (await ctx.db.query("invoiceSettings").withIndex("by_society", (q) => q.eq("societyId", societyId)).first()) as Row | null;
}

async function senderSettings(ctx: PortableQueryCtx, societyId: string) {
  return (await ctx.db.query("billingAutomationSettings").withIndex("by_society", (q) => q.eq("societyId", societyId)).first()) as Row | null;
}

/** Whether the workspace can send email, and what to set up when it can't. */
export function senderStatus(settings: Row | null): { ready: boolean; hint: string | null; fromEmail?: string } {
  if (!settings?.fromEmail) return { ready: false, hint: "Set up a sender under Invoices › Setup › Automation › Sender settings so reminders and invoices can be emailed. Until then, reminders are drafted in the Outbox." };
  if (!settings.enabled) return { ready: false, hint: "Turn on workspace delivery in Invoices › Setup › Automation › Sender settings. Until then, reminders are drafted in the Outbox.", fromEmail: settings.fromEmail };
  if (!settings.senderConfirmed) return { ready: false, hint: "Confirm that this workspace may send from its sender address in Sender settings.", fromEmail: settings.fromEmail };
  return { ready: true, hint: null, fromEmail: settings.fromEmail };
}

export function invoiceReminderState(invoice: Row): ReminderInvoiceState {
  const total = computeInvoiceTotals(invoice.lines ?? [], invoice.discount, invoice.money).totalCents;
  return { lifecycle: String(invoice.status), balanceCents: invoice.status === "void" ? 0 : total - paidCents(invoice.payments), dueDate: String(invoice.dueDate), recipients: invoiceRecipients({ billToEmail: invoice.billToEmail, ccEmails: invoice.ccEmails }) };
}

async function reminderScheduleOf(ctx: PortableQueryCtx, invoice: Row): Promise<Row | null> {
  const rows = (await ctx.db.query("billingAutomationSchedules").withIndex("by_society_kind_source", (q) => q.eq("societyId", invoice.societyId).eq("kind", "invoice_reminder").eq("sourceId", invoice._id)).take(10)) as Row[];
  return rows.find((row) => row.autoReminder) ?? null;
}

/** The reminder slots already taken (a run exists for them: sent, sending or skipped). */
export async function takenReminderSlots(ctx: PortableQueryCtx, scheduleId: string | undefined, offsets: readonly number[]): Promise<{ taken: Set<string>; sent: Set<string> }> {
  const taken = new Set<string>(), sent = new Set<string>();
  if (!scheduleId) return { taken, sent };
  for (const offset of offsets) {
    const key = reminderSlotKey(offset);
    const run = (await ctx.db.query("billingAutomationRuns").withIndex("by_schedule_occurrence", (q) => q.eq("scheduleId", scheduleId).eq("occurrenceKey", key)).first()) as Row | null;
    if (!run) continue;
    taken.add(key);
    if (run.status === "accepted") sent.add(key);
  }
  return { taken, sent };
}

/**
 * Bring an invoice's reminder schedule in line with the invoice: active, at
 * the next unsent reminder date, while reminders are on and the invoice is
 * sent and unpaid with an address; paused otherwise. Called whenever the
 * switch, the invoice's sending state or its due date changes.
 */
export async function syncAutoReminderSchedule(ctx: PortableMutationCtx, invoiceId: string, ownerUserId?: string) {
  const invoice = (await ctx.db.get(invoiceId, "invoices")) as Row | null;
  if (!invoice) return;
  const schedule = await reminderScheduleOf(ctx, invoice);
  const settings = await invoiceSettings(ctx, invoice.societyId);
  const offsets = reminderOffsetsOf({ reminderOffsets: settings?.reminderOffsets });
  const state = invoiceReminderState(invoice);
  // Paid, void, unsent or addressless invoices have nothing scheduled.
  const wanted = Boolean(invoice.autoReminders) && !reminderBlock(state);
  const today = await todayFor(ctx, invoice.societyId);
  const { taken } = await takenReminderSlots(ctx, schedule?._id, offsets);
  const next = wanted ? nextReminderDate({ dueDate: state.dueDate, offsets, from: addDays(today, -REMINDER_GRACE_DAYS), sentKeys: taken }) : null;
  const at = nowISO();
  if (!next) {
    if (schedule?.active) await ctx.db.patch(schedule._id, { active: false, nextRunAtISO: FAR_FUTURE, updatedAtISO: at });
    return;
  }
  const timezone = timeZoneOf(await organizationOf(ctx, invoice.societyId));
  const fields = {
    name: `Automatic reminders · ${invoice.number}`,
    recipients: state.recipients,
    recipientsConfirmed: true,
    active: true,
    timezone,
    localTime: REMINDER_LOCAL_TIME,
    nextLocalDate: next,
    // A reminder date already past (within the grace days) goes out on the next run.
    nextRunAtISO: next < today ? at : billingWallTime(next, REMINDER_LOCAL_TIME, timezone),
    updatedAtISO: at,
  };
  if (schedule) await ctx.db.patch(schedule._id, fields);
  else {
    const owner = ownerUserId ?? await principalUserId(ctx, invoice.societyId).catch(() => undefined);
    if (!owner) return;
    await ctx.db.insert("billingAutomationSchedules", { societyId: invoice.societyId, kind: "invoice_reminder", sourceId: invoice._id, autoReminder: true, cadence: "daily", anchorDay: Number(next.slice(8, 10)), createdByUserId: owner, createdAtISO: at, ...fields });
  }
}

/** Turn "Send reminders automatically" on or off for one invoice. */
export async function setAutoRemindersPortable(ctx: PortableMutationCtx, { id, enabled }: { id: string; enabled: boolean }) {
  const invoice = await requireOwnedRow<Row>(ctx, "invoices", id);
  await requireFinancePermission(ctx, invoice.societyId, "financials:write");
  if (Boolean(invoice.autoReminders) !== enabled) {
    await ctx.db.patch(invoice._id, { autoReminders: enabled, updatedAtISO: nowISO(), timeline: [...(invoice.timeline ?? []), { atISO: nowISO(), kind: "reminders", label: enabled ? "Automatic reminders turned on" : "Automatic reminders turned off" }] });
  }
  await syncAutoReminderSchedule(ctx, invoice._id);
  return null;
}

/**
 * The invoice drawer's reminder list: each reminder's date, whether it was
 * sent, and why reminders are paused (sender not set up, invoice not sent,
 * paid, void, no address).
 */
export async function reminderPlanPortable(ctx: PortableQueryCtx, { id }: { id: string }) {
  const invoice = await requireOwnedRow<Row>(ctx, "invoices", id);
  await requireFinancePermission(ctx, invoice.societyId, "financials:read");
  const [settings, sender, schedule, today, canWrite] = await Promise.all([
    invoiceSettings(ctx, invoice.societyId),
    senderSettings(ctx, invoice.societyId),
    reminderScheduleOf(ctx, invoice),
    todayFor(ctx, invoice.societyId),
    holdsFinancePermission(ctx, invoice.societyId, "financials:write"),
  ]);
  const offsets = reminderOffsetsOf({ reminderOffsets: settings?.reminderOffsets });
  const { sent } = await takenReminderSlots(ctx, schedule?._id, offsets);
  const state = invoiceReminderState(invoice);
  const status = senderStatus(sender);
  const block = reminderBlock(state);
  return {
    enabled: Boolean(invoice.autoReminders),
    canWrite,
    sender: status,
    recipients: state.recipients,
    block,
    slots: reminderSchedule({ dueDate: state.dueDate, offsets, today, sentKeys: sent, block: block ?? (status.ready ? null : "No sender") }),
    lastReminderAtISO: invoice.lastReminderAtISO as string | undefined,
  };
}

/** The send-review step's defaults: recipients, subject, message and the sender. */
export async function sendDraftPortable(ctx: PortableQueryCtx, { id }: { id: string }) {
  const invoice = await requireOwnedRow<Row>(ctx, "invoices", id);
  await requireFinancePermission(ctx, invoice.societyId, "financials:read");
  const [organization, sender, today] = await Promise.all([organizationOf(ctx, invoice.societyId), senderSettings(ctx, invoice.societyId), todayFor(ctx, invoice.societyId)]);
  const name = String(organization?.name ?? "our organization");
  const total = computeInvoiceTotals(invoice.lines ?? [], invoice.discount, invoice.money).totalCents;
  const amount = `${invoice.currency} ${(Math.max(0, total - paidCents(invoice.payments)) / 100).toFixed(2)}`;
  return {
    sender: senderStatus(sender),
    today,
    to: String(invoice.billToEmail ?? ""),
    cc: (invoice.ccEmails ?? []) as string[],
    subject: `Invoice ${invoice.number} from ${name}`,
    message: [`Hello ${invoice.billToName},`, "", `Please find invoice ${invoice.number} from ${name} for ${amount}, due ${invoice.dueDate}.`, `Please include ${invoice.number} in your e-Transfer message or payment reference.`, "", "Thank you,", name].join("\n"),
  };
}

/**
 * "Finalize and send" / "Schedule send": finalize a draft (posting it to the
 * books as Finalize does), then queue one email with the PDF to the
 * recipients on the chosen date. The invoice is recorded as sent with method
 * email only when the provider accepts it (billingAutomation finalize).
 */
export async function sendInvoicePortable(ctx: PortableMutationCtx, args: { id: string; to: string; cc?: string[]; subject: string; message: string; sendDate?: string }) {
  const invoice = await requireOwnedRow<Row>(ctx, "invoices", args.id);
  const societyId = invoice.societyId;
  await requireFinancePermission(ctx, societyId, "financials:write");
  if (invoice.status === "void") throw new Error("A void invoice can't be sent.");
  const status = senderStatus(await senderSettings(ctx, societyId));
  if (!status.ready) throw new Error(status.hint ?? "Set up a sender first.");
  const to = cleanCcEmails([args.to])[0];
  if (!to) throw new Error("Add the customer's email address.");
  const cc = cleanCcEmails(args.cc ?? []).filter((email) => email !== to);
  const subject = args.subject.trim().slice(0, 300);
  const message = args.message.trim().slice(0, 10000);
  if (!subject) throw new Error("Add a subject.");
  if (!message) throw new Error("Add a message.");
  const today = await todayFor(ctx, societyId);
  const sendDate = args.sendDate ?? today;
  if (!isCalendarDate(sendDate) || sendDate < today) throw new Error("Choose today or a later date to send.");
  if (sendDate > addDays(today, 365)) throw new Error("Choose a send date within a year.");
  // An earlier send that hasn't gone out yet is replaced, so the invoice is never emailed twice by mistake:
  // one still waiting for its date is cancelled, and one already prepared but not accepted by the email
  // provider (waiting to retry) is withdrawn. One part way through, or partly accepted, is left to finish.
  const earlier = (await ctx.db.query("billingAutomationSchedules").withIndex("by_society_kind_source", (q) => q.eq("societyId", societyId).eq("kind", "invoice_send").eq("sourceId", invoice._id)).take(20)) as Row[];
  const pending = earlier.filter((row) => row.active);
  const unfinished: Row[] = [];
  for (const row of earlier) {
    const run = (await ctx.db.query("billingAutomationRuns").withIndex("by_schedule_occurrence", (q) => q.eq("scheduleId", row._id).eq("occurrenceKey", "send")).first()) as Row | null;
    if (!run || !UNFINISHED_RUN.has(String(run.status))) continue;
    const started = run.status === "working" || run.status === "uncertain" || (run.deliveries ?? []).some((delivery: Row) => delivery.status === "accepted" || delivery.submissionStartedAtISO);
    if (started) throw new Error("An earlier email of this invoice is still being delivered. Check Invoices › Automation before sending it again.");
    unfinished.push(run);
  }
  if (invoice.status === "draft") {
    await issuePortable(ctx, { societyId, ids: [invoice._id] });
  }
  const timezone = timeZoneOf(await organizationOf(ctx, societyId));
  const owner = await principalUserId(ctx, societyId);
  const at = nowISO();
  for (const row of pending) await ctx.db.patch(row._id, { active: false, nextRunAtISO: FAR_FUTURE, updatedAtISO: at });
  for (const run of unfinished) await withdrawRun(ctx, run, "Replaced by a newer send of this invoice.", at);
  // The latest invoice fields (CC) are kept so reminders go to the same people.
  await ctx.db.patch(invoice._id, {
    ccEmails: cc,
    updatedAtISO: at,
    timeline: [...((await getOwned<Row>(ctx, "invoices", invoice._id, societyId)).timeline ?? []), { atISO: at, kind: "send_queued", label: sendDate === today ? `Email queued to ${[to, ...cc].join(", ")}` : `Email scheduled for ${sendDate} to ${[to, ...cc].join(", ")}` }],
  });
  const scheduleId = await ctx.db.insert("billingAutomationSchedules", {
    societyId, name: `Send ${invoice.number}`, kind: "invoice_send", sourceId: invoice._id,
    recipients: [to, ...cc], recipientsConfirmed: true, active: true, timezone, localTime: REMINDER_LOCAL_TIME,
    cadence: "daily", anchorDay: Number(sendDate.slice(8, 10)), nextLocalDate: sendDate,
    nextRunAtISO: sendDate === today ? at : billingWallTime(sendDate, REMINDER_LOCAL_TIME, timezone),
    emailSubject: subject, emailMessage: message, createdByUserId: owner, createdAtISO: at, updatedAtISO: at,
  });
  return { scheduleId, sendDate, now: sendDate === today };
}

/**
 * "Send reminder" (one invoice or a bulk selection) when a sender is set up:
 * one reminder email queued on the delivery pipeline, to the customer and
 * CC, with the PDF. A second click the same day doesn't queue another.
 */
export async function queueReminderEmail(ctx: PortableMutationCtx, invoice: Row, input: { today: string; balanceCents: number; userId: string; at: string }) {
  const manual = ((await ctx.db.query("billingAutomationSchedules").withIndex("by_society_kind_source", (q) => q.eq("societyId", invoice.societyId).eq("kind", "invoice_reminder").eq("sourceId", invoice._id)).take(20)) as Row[])
    .filter((row) => !row.autoReminder && row.emailMessage);
  const existing = manual.find((row) => row.nextLocalDate === input.today);
  if (existing) return existing._id;
  // An earlier reminder still on its way (waiting to retry after a failure) goes out instead of a second one.
  for (const row of manual) {
    if (row.active) return row._id;
    const run = (await ctx.db.query("billingAutomationRuns").withIndex("by_schedule_occurrence", (q) => q.eq("scheduleId", row._id).eq("occurrenceKey", `manual:${row.nextLocalDate}`)).first()) as Row | null;
    if (run && UNFINISHED_RUN.has(String(run.status))) return row._id;
  }
  const organization = await organizationOf(ctx, invoice.societyId);
  const email = reminderEmail({
    number: String(invoice.number), organizationName: String(organization?.name ?? "Our organization"), customerName: String(invoice.billToName),
    balanceText: `${invoice.currency} ${(input.balanceCents / 100).toFixed(2)}`, dueDateText: String(invoice.dueDate),
    offset: input.today > String(invoice.dueDate) ? 1 : input.today === String(invoice.dueDate) ? 0 : -1,
  });
  return ctx.db.insert("billingAutomationSchedules", {
    societyId: invoice.societyId, name: `Reminder ${invoice.number}`, kind: "invoice_reminder", sourceId: invoice._id,
    recipients: invoiceRecipients({ billToEmail: invoice.billToEmail, ccEmails: invoice.ccEmails }), recipientsConfirmed: true, active: true,
    timezone: timeZoneOf(organization), localTime: REMINDER_LOCAL_TIME, cadence: "daily", anchorDay: Number(input.today.slice(8, 10)),
    nextLocalDate: input.today, nextRunAtISO: input.at, emailSubject: email.subject, emailMessage: email.text,
    createdByUserId: input.userId, createdAtISO: input.at, updatedAtISO: input.at,
  });
}

/** Cancel a scheduled send that hasn't gone out. */
export async function cancelScheduledSendPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const invoice = await requireOwnedRow<Row>(ctx, "invoices", id);
  await requireFinancePermission(ctx, invoice.societyId, "financials:write");
  const rows = (await ctx.db.query("billingAutomationSchedules").withIndex("by_society_kind_source", (q) => q.eq("societyId", invoice.societyId).eq("kind", "invoice_send").eq("sourceId", invoice._id)).take(20)) as Row[];
  for (const row of rows.filter((item) => item.active)) await ctx.db.patch(row._id, { active: false, nextRunAtISO: FAR_FUTURE, updatedAtISO: nowISO() });
  return null;
}

/** A send still waiting for its date, for the drawer ("Scheduled to send on …"). */
export async function scheduledSendOf(ctx: PortableQueryCtx, invoice: Row) {
  const rows = (await ctx.db.query("billingAutomationSchedules").withIndex("by_society_kind_source", (q) => q.eq("societyId", invoice.societyId).eq("kind", "invoice_send").eq("sourceId", invoice._id)).take(20)) as Row[];
  const active = rows.find((row) => row.active);
  return active ? { date: String(active.nextLocalDate), recipients: active.recipients as string[] } : null;
}
