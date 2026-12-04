/**
 * Automatic invoice reminders: a schedule relative to the due date (by
 * default a week before, the day before, the day after and a week after),
 * sent by the workspace's email sender through the billing-automation
 * delivery pipeline. These helpers are pure so the hosted cron, the local
 * runtime, the builder preview and the invoice drawer agree on which
 * reminders exist, which were sent and which are due on a given day.
 */
import { addDays } from "./invoicing";

/** Days relative to the due date: negative before, positive after. */
export const DEFAULT_REMINDER_OFFSETS: readonly number[] = [-7, -1, 1, 7];
export const MAX_REMINDER_OFFSETS = 8;
/** A reminder that comes due while the run is late still goes out this many days after its date, then is skipped. */
export const REMINDER_GRACE_DAYS = 3;
/** Local time reminders go out at, in the organization's time zone. */
export const REMINDER_LOCAL_TIME = "09:00";

/** Whole days between 60 before and 120 after the due date, each once, in order. */
export function cleanReminderOffsets(values: unknown): number[] {
  if (!Array.isArray(values)) throw new Error("Choose the reminder days.");
  if (values.length > MAX_REMINDER_OFFSETS) throw new Error(`Keep up to ${MAX_REMINDER_OFFSETS} reminders.`);
  const offsets = values.map((value) => Number(value));
  if (offsets.some((value) => !Number.isInteger(value) || value < -60 || value > 120)) throw new Error("Each reminder must be a whole number of days, from 60 days before to 120 days after the due date.");
  return [...new Set(offsets)].sort((a, b) => a - b);
}

export function reminderOffsetsOf(settings: { reminderOffsets?: number[] | null } | null | undefined): number[] {
  return settings?.reminderOffsets ? [...settings.reminderOffsets].sort((a, b) => a - b) : [...DEFAULT_REMINDER_OFFSETS];
}

/** "1 week before the due date", "1 day after the due date", "On the due date". */
export function reminderOffsetLabel(offset: number): string {
  if (offset === 0) return "On the due date";
  const days = Math.abs(offset);
  const amount = days % 7 === 0 ? `${days / 7} week${days === 7 ? "" : "s"}` : `${days} day${days === 1 ? "" : "s"}`;
  return `${amount} ${offset < 0 ? "before" : "after"} the due date`;
}

/** The stored occurrence key of a slot, so a slot is never sent twice. */
export function reminderSlotKey(offset: number): string {
  return `due${offset < 0 ? "" : "+"}${offset}`;
}

export function reminderSlotDate(dueDate: string, offset: number): string {
  return addDays(dueDate, offset);
}

/** Why an invoice gets no reminders right now, in plain words; null when it can. */
export type ReminderInvoiceState = {
  /** draft | issued | sent | void */
  lifecycle: string;
  balanceCents: number;
  dueDate: string;
  recipients: string[];
};

export function reminderBlock(invoice: ReminderInvoiceState): string | null {
  if (invoice.lifecycle === "void") return "The invoice is void.";
  if (invoice.balanceCents <= 0) return "The invoice is paid.";
  if (invoice.lifecycle !== "sent") return "Reminders start once the invoice is sent.";
  if (!invoice.recipients.length) return "Add the customer's email address to send reminders.";
  return null;
}

export type ReminderSlotState = "sent" | "upcoming" | "due" | "skipped" | "stopped";

export type ReminderSlot = {
  key: string;
  offset: number;
  date: string;
  label: string;
  state: ReminderSlotState;
};

/**
 * The dated reminder list for one invoice: each slot's date and whether it
 * was sent, is due today, is still to come, was missed (more than the grace
 * period late, never sent), or won't go out because reminders stopped (paid,
 * void, written off, or no address).
 */
export function reminderSchedule(input: { dueDate: string; offsets: readonly number[]; today: string; sentKeys: ReadonlySet<string>; block?: string | null }): ReminderSlot[] {
  return [...input.offsets].sort((a, b) => a - b).map((offset) => {
    const key = reminderSlotKey(offset);
    const date = reminderSlotDate(input.dueDate, offset);
    let state: ReminderSlotState;
    if (input.sentKeys.has(key)) state = "sent";
    else if (date < addDays(input.today, -REMINDER_GRACE_DAYS)) state = "skipped";
    else if (input.block) state = "stopped";
    else if (date > input.today) state = "upcoming";
    else if (date >= addDays(input.today, -REMINDER_GRACE_DAYS)) state = "due";
    else state = "skipped";
    return { key, offset, date, label: reminderOffsetLabel(offset), state };
  });
}

/**
 * The one reminder to send for an invoice today, if any: the latest slot
 * that has come due within the grace period and was not sent. Earlier
 * missed slots are not sent late, and nothing goes out for a blocked
 * invoice (paid, void, unsent, no address).
 */
export function dueReminderSlot(input: { invoice: ReminderInvoiceState; offsets: readonly number[]; today: string; sentKeys: ReadonlySet<string> }): ReminderSlot | null {
  if (reminderBlock(input.invoice)) return null;
  const after = latestTakenDate(input.invoice.dueDate, input.offsets, input.sentKeys);
  const due = reminderSchedule({ dueDate: input.invoice.dueDate, offsets: input.offsets, today: input.today, sentKeys: input.sentKeys }).filter((slot) => slot.state === "due" && (!after || slot.date > after));
  return due.at(-1) ?? null;
}

/** The next slot date on or after `from` that hasn't been sent; null when the schedule is finished. */
export function nextReminderDate(input: { dueDate: string; offsets: readonly number[]; from: string; sentKeys: ReadonlySet<string> }): string | null {
  const after = latestTakenDate(input.dueDate, input.offsets, input.sentKeys);
  const dates = [...input.offsets]
    .sort((a, b) => a - b)
    .filter((offset) => !input.sentKeys.has(reminderSlotKey(offset)))
    .map((offset) => reminderSlotDate(input.dueDate, offset))
    .filter((date) => date >= input.from && (!after || date > after));
  return dates[0] ?? null;
}

/** The date of the latest reminder already sent (or attempted): an earlier one is never sent after it. */
function latestTakenDate(dueDate: string, offsets: readonly number[], taken: ReadonlySet<string>): string | null {
  const dates = offsets.filter((offset) => taken.has(reminderSlotKey(offset))).map((offset) => reminderSlotDate(dueDate, offset)).sort();
  return dates.at(-1) ?? null;
}

/** The invoice's reminder addresses: the bill-to email plus CC, each once, lower-cased. */
export function invoiceRecipients(invoice: { billToEmail?: string | null; ccEmails?: readonly string[] | null }): string[] {
  return [...new Set([invoice.billToEmail, ...(invoice.ccEmails ?? [])].map((value) => String(value ?? "").trim().toLowerCase()).filter((value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)))].slice(0, 20);
}

/** Clean a list of CC addresses typed into a form (comma, semicolon or newline separated). */
export function cleanCcEmails(value: unknown): string[] {
  const raw = Array.isArray(value) ? value.map(String) : String(value ?? "").split(/[\s,;]+/);
  const emails = [...new Set(raw.map((item) => item.trim().toLowerCase()).filter(Boolean))];
  if (emails.length > 10) throw new Error("Add up to 10 CC addresses.");
  for (const email of emails) if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error(`${email} doesn't look like an email address.`);
  return emails;
}

/** The reminder email for one slot. */
export function reminderEmail(input: { number: string; organizationName: string; customerName: string; balanceText: string; dueDateText: string; offset: number; payLink?: string }) {
  const overdue = input.offset > 0;
  const subject = overdue ? `Overdue: invoice ${input.number} from ${input.organizationName}` : `Reminder: invoice ${input.number} from ${input.organizationName} is due ${input.dueDateText}`;
  const lines = [
    `Hello ${input.customerName},`,
    "",
    overdue
      ? `Invoice ${input.number} for ${input.balanceText} was due ${input.dueDateText} and is still unpaid.`
      : input.offset === 0
        ? `Invoice ${input.number} for ${input.balanceText} is due today.`
        : `This is a friendly reminder that invoice ${input.number} for ${input.balanceText} is due ${input.dueDateText}.`,
    `Please include ${input.number} in your e-Transfer message or payment reference.`,
    ...(input.payLink ? ["", `View and pay online: ${input.payLink}`] : []),
    "",
    "The invoice is attached. If you have already paid, thank you, and please ignore this reminder.",
    "",
    input.organizationName,
  ];
  return { subject, text: lines.join("\n") };
}
