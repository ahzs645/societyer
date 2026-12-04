/**
 * Schedule arithmetic for recurring journal entries, bills, invoices and
 * prepaid / accrual spreads (shared/functions/recurringSchedules.ts).
 *
 * - Occurrences fall on the start date's day of the month, every 1, 3 or 12
 *   months; a day the month doesn't have (the 31st in April) moves to the
 *   month's last day without drifting the later ones. Weekly and
 *   every-two-weeks schedules repeat every 7 or 14 days from the start date.
 * - With `businessDay: "next_business_day"` an occurrence on a weekend or
 *   bank holiday moves to the next business day (shared/businessDays.ts);
 *   the later ones keep their own nominal dates.
 * - A schedule ends never, after a number of occurrences, or on a date
 *   (occurrences after it are not made).
 * - A spread divides a total into equal cents per period, the last period
 *   taking the rounding, so the parts always add back to the total.
 *
 * Pure; dates are ISO calendar dates (YYYY-MM-DD).
 */
import { addDaysIso, nextBusinessDay } from "./businessDays";

export const SCHEDULE_FREQUENCIES = ["monthly", "quarterly", "annually", "weekly", "biweekly"] as const;
export type ScheduleFrequency = (typeof SCHEDULE_FREQUENCIES)[number];
export const SCHEDULE_END_KINDS = ["never", "after_count", "on_date"] as const;
export type ScheduleEndKind = (typeof SCHEDULE_END_KINDS)[number];

export const FREQUENCY_LABELS: Record<ScheduleFrequency, string> = { monthly: "Monthly", quarterly: "Every 3 months", annually: "Yearly", weekly: "Weekly", biweekly: "Every two weeks" };

/** What happens to an occurrence on a weekend or bank holiday. */
export const BUSINESS_DAY_RULES = ["none", "next_business_day"] as const;
export type BusinessDayRule = (typeof BUSINESS_DAY_RULES)[number];

export type ScheduleTiming = {
  frequency: ScheduleFrequency;
  startDate: string;
  endKind: ScheduleEndKind;
  endAfterCount?: number;
  endDate?: string;
  businessDay?: BusinessDayRule;
};

const MONTHS: Partial<Record<ScheduleFrequency, number>> = { monthly: 1, quarterly: 3, annually: 12 };
const DAYS: Partial<Record<ScheduleFrequency, number>> = { weekly: 7, biweekly: 14 };

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function daysInMonth(year: number, month1: number): number {
  return new Date(Date.UTC(year, month1, 0)).getUTCDate();
}

/** The date `months` calendar months after `iso`, on the same day or the month's last day. */
export function addMonths(iso: string, months: number, anchorDay?: number): string {
  const [year, month, day] = iso.split("-").map(Number);
  const total = year * 12 + (month - 1) + months;
  const nextYear = Math.floor(total / 12);
  const nextMonth = (total % 12) + 1;
  const wanted = anchorDay ?? day;
  const nextDay = Math.min(wanted, daysInMonth(nextYear, nextMonth));
  return `${String(nextYear).padStart(4, "0")}-${String(nextMonth).padStart(2, "0")}-${String(nextDay).padStart(2, "0")}`;
}

/** Last day of the month `iso` falls in. */
export function monthEnd(iso: string): string {
  const [year, month] = iso.split("-").map(Number);
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(daysInMonth(year, month)).padStart(2, "0")}`;
}

/** Date of the occurrence at `index` (0 = the start date), moved off a weekend or bank holiday when the schedule asks. */
export function occurrenceDate(timing: Pick<ScheduleTiming, "frequency" | "startDate" | "businessDay">, index: number): string {
  const days = DAYS[timing.frequency];
  const nominal = days
    ? addDaysIso(timing.startDate, days * index)
    : addMonths(timing.startDate, (MONTHS[timing.frequency] ?? 1) * index, Number(timing.startDate.slice(8, 10)));
  return timing.businessDay === "next_business_day" ? nextBusinessDay(nominal) : nominal;
}

/** Whether occurrence `index` is inside the schedule's end. */
export function withinEnd(timing: ScheduleTiming, index: number): boolean {
  if (timing.endKind === "after_count") return index < Math.max(0, Math.floor(timing.endAfterCount ?? 0));
  if (timing.endKind === "on_date") return Boolean(timing.endDate) && occurrenceDate(timing, index) <= String(timing.endDate);
  return true;
}

export function timingProblems(timing: Partial<ScheduleTiming>): string[] {
  const problems: string[] = [];
  if (!SCHEDULE_FREQUENCIES.includes(timing.frequency as ScheduleFrequency)) problems.push("Choose how often it repeats.");
  if (!isCalendarDate(timing.startDate)) problems.push("Choose the first date.");
  if (!SCHEDULE_END_KINDS.includes(timing.endKind as ScheduleEndKind)) problems.push("Choose when it ends.");
  if (timing.businessDay !== undefined && !BUSINESS_DAY_RULES.includes(timing.businessDay)) problems.push("Choose what happens on weekends and holidays.");
  if (timing.endKind === "after_count" && !(Number.isInteger(timing.endAfterCount) && Number(timing.endAfterCount) >= 1 && Number(timing.endAfterCount) <= 600)) {
    problems.push("Enter how many times, from 1 to 600.");
  }
  if (timing.endKind === "on_date" && (!isCalendarDate(timing.endDate) || (isCalendarDate(timing.startDate) && String(timing.endDate) < String(timing.startDate)))) {
    problems.push("Choose an end date on or after the first date.");
  }
  return problems;
}

/** The next occurrence not made yet, or null when the schedule has ended. */
export function nextOccurrence(timing: ScheduleTiming, madeCount: number): { index: number; date: string } | null {
  return withinEnd(timing, madeCount) ? { index: madeCount, date: occurrenceDate(timing, madeCount) } : null;
}

/**
 * Occurrences due on or before `today` that haven't been made, oldest first,
 * at most `limit` (a long-paused schedule catches up a little at a time).
 */
export function dueOccurrences(timing: ScheduleTiming, madeCount: number, today: string, limit = 12): Array<{ index: number; date: string }> {
  const due: Array<{ index: number; date: string }> = [];
  for (let index = madeCount; due.length < limit; index += 1) {
    if (!withinEnd(timing, index)) break;
    const date = occurrenceDate(timing, index);
    if (date > today) break;
    due.push({ index, date });
  }
  return due;
}

/** Up to `count` upcoming dates from occurrence `madeCount`, for a preview. */
export function upcomingDates(timing: ScheduleTiming, madeCount: number, count = 6): string[] {
  const dates: string[] = [];
  for (let index = madeCount; dates.length < count && withinEnd(timing, index); index += 1) dates.push(occurrenceDate(timing, index));
  return dates;
}

/** `totalCents` in `periods` equal parts; the last part takes the rounding. */
export function spreadCents(totalCents: number, periods: number): number[] {
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0) throw new Error("Enter an amount above zero.");
  if (!Number.isInteger(periods) || periods < 1) throw new Error("Spread over at least one period.");
  const each = Math.floor(totalCents / periods);
  const parts = Array.from({ length: periods }, () => each);
  parts[periods - 1] += totalCents - each * periods;
  return parts;
}

export type TemplateLine = { accountId: string; side: "debit" | "credit"; amountCents: number; description?: string };

export function journalTemplateProblems(lines: readonly TemplateLine[]): string[] {
  const problems: string[] = [];
  if (lines.length < 2) problems.push("A journal entry needs at least two lines.");
  let debit = 0;
  let credit = 0;
  for (const line of lines) {
    if (!line.accountId) problems.push("Choose an account on every line.");
    if (!Number.isSafeInteger(line.amountCents) || line.amountCents <= 0) problems.push("Every line needs an amount above zero.");
    if (line.side === "debit") debit += line.amountCents;
    else if (line.side === "credit") credit += line.amountCents;
    else problems.push("Every line is a debit or a credit.");
  }
  if (debit !== credit) problems.push("Debits and credits must be equal.");
  return [...new Set(problems)];
}
