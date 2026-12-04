/**
 * Pay schedules generated from a frequency and a first pay date, instead of a
 * typed list of dates. Each period ends a set number of days before its pay
 * date; a pay date that lands on a weekend or British Columbia statutory
 * holiday moves to the previous business day (unless turned off), and any
 * single date can be overridden by hand. The employer year keeps the final
 * list of dates in `payDates` as before; these settings only say how the list
 * was made so it can be regenerated and previewed.
 *
 * Checked by scripts/check-payroll-pay-schedule.ts.
 */
import type { PayrollFrequency } from "./payrollCalculation";

export const PAY_FREQUENCY_OPTIONS: ReadonlyArray<{ value: PayrollFrequency; label: string; perYear: string }> = [
  { value: "weekly", label: "Weekly", perYear: "52 or 53 pays a year" },
  { value: "biweekly", label: "Every two weeks", perYear: "26 or 27 pays a year" },
  { value: "semimonthly", label: "Twice a month", perYear: "24 pays a year" },
  { value: "monthly", label: "Monthly", perYear: "12 pays a year" },
  { value: "quarterly", label: "Quarterly", perYear: "4 pays a year, for honoraria" },
  { value: "annual", label: "Once a year", perYear: "1 pay a year, for honoraria" },
];
export const PAY_FREQUENCY_LABELS = Object.fromEntries(PAY_FREQUENCY_OPTIONS.map((option) => [option.value, option.label])) as Record<PayrollFrequency, string>;

export type PayScheduleOverride = { scheduled: string; actual: string };
export type PayScheduleSettings = {
  /** Any real pay date on the schedule; the others are counted from it. */
  firstPayDate: string;
  /** Days between the end of a pay period and its pay date (0 pays on the last day). */
  payLagDays: number;
  /** Move a pay date on a weekend or B.C. statutory holiday to the previous business day. */
  shiftNonBusinessDays: boolean;
  /** Single dates changed by hand: the generated date and the date actually used. */
  overrides?: PayScheduleOverride[];
};
export type PayPeriodPreview = {
  index: number;
  periodStart: string;
  periodEnd: string;
  /** The date the frequency gives before any move. */
  scheduledDate: string;
  payDate: string;
  moved: "weekend" | "holiday" | "override" | null;
};

const DAY = 86_400_000;
const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const ms = (date: string) => Date.parse(`${date}T00:00:00Z`);
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
export const addScheduleDays = (date: string, days: number) => iso(ms(date) + days * DAY);
const pad = (value: number) => String(value).padStart(2, "0");
const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
function monthDate(year: number, month: number, day: number) {
  const index = year * 12 + (month - 1);
  const y = Math.floor(index / 12), m = (index % 12) + 1;
  return `${y}-${pad(m)}-${pad(Math.min(day, daysInMonth(y, m)))}`;
}
function nthWeekday(year: number, month: number, weekday: number, occurrence: number) {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return `${year}-${pad(month)}-${pad(1 + ((weekday - first + 7) % 7) + (occurrence - 1) * 7)}`;
}
function easterSunday(year: number) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${pad(month)}-${pad(day)}`;
}

/**
 * British Columbia's statutory holidays (Employment Standards Act): New
 * Year's Day, Family Day, Good Friday, Victoria Day, Canada Day, B.C. Day,
 * Labour Day, the National Day for Truth and Reconciliation (from 2023),
 * Thanksgiving, Remembrance Day and Christmas Day.
 */
export function bcStatutoryHolidays(year: number): Set<string> {
  const may25 = `${year}-05-25`;
  const victoria = addScheduleDays(may25, -(((new Date(`${may25}T00:00:00Z`).getUTCDay() + 6) % 7) || 7));
  return new Set([
    `${year}-01-01`,
    ...(year >= 2013 ? [nthWeekday(year, 2, 1, year < 2019 ? 2 : 3)] : []),
    addScheduleDays(easterSunday(year), -2),
    victoria,
    `${year}-07-01`,
    nthWeekday(year, 8, 1, 1),
    nthWeekday(year, 9, 1, 1),
    ...(year >= 2023 ? [`${year}-09-30`] : []),
    nthWeekday(year, 10, 1, 2),
    `${year}-11-11`,
    `${year}-12-25`,
  ]);
}

export function nonBusinessReason(date: string): "weekend" | "holiday" | null {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (weekday === 0 || weekday === 6) return "weekend";
  return bcStatutoryHolidays(Number(date.slice(0, 4))).has(date) ? "holiday" : null;
}

/** The business day on or before `date`. */
export function previousBusinessDay(date: string) {
  let candidate = date;
  for (let step = 0; step < 14 && nonBusinessReason(candidate); step += 1) candidate = addScheduleDays(candidate, -1);
  return candidate;
}

/** Every scheduled (unmoved) pay date the frequency gives from `start` to `end`, plus the one just before `start`. */
function scheduledDates(frequency: PayrollFrequency, firstPayDate: string, start: string, end: string): string[] {
  const dates: string[] = [];
  if (frequency === "weekly" || frequency === "biweekly") {
    const step = frequency === "weekly" ? 7 : 14;
    const offset = Math.floor((ms(start) - ms(firstPayDate)) / (step * DAY)) - 1;
    for (let index = offset; ; index += 1) {
      const date = addScheduleDays(firstPayDate, index * step);
      if (date > end) break;
      dates.push(date);
    }
    return dates;
  }
  const year = Number(start.slice(0, 4)), anchorDay = Number(firstPayDate.slice(8, 10)), anchorMonth = Number(firstPayDate.slice(5, 7));
  if (frequency === "semimonthly") {
    // The 15th and the last day of the month, or another day and fifteen days later.
    const first = anchorDay === daysInMonth(Number(firstPayDate.slice(0, 4)), anchorMonth) || anchorDay === 15 ? 15 : anchorDay > 15 ? anchorDay - 15 : anchorDay;
    for (let month = 0; month <= 13; month += 1) {
      const a = monthDate(year, month, first), b = first === 15 ? monthDate(year, month, 31) : monthDate(year, month, first + 15);
      for (const date of [a, b]) if (date <= end) dates.push(date);
    }
    return dates.sort();
  }
  const months = frequency === "monthly" ? 1 : frequency === "quarterly" ? 3 : 12;
  for (let month = -12; month <= 14; month += 1) {
    if ((((month - anchorMonth) % months) + months) % months !== 0) continue;
    const date = monthDate(year, month, anchorDay);
    if (date <= end) dates.push(date);
  }
  return dates.sort();
}

export function validatePayScheduleSettings(settings: PayScheduleSettings): PayScheduleSettings {
  if (!isDate(settings.firstPayDate)) throw new Error("Choose the first pay date.");
  if (!Number.isInteger(settings.payLagDays) || settings.payLagDays < 0 || settings.payLagDays > 31) throw new Error("Days from period end to pay date must be a whole number from 0 to 31.");
  const overrides = (settings.overrides ?? []).filter((row) => row.scheduled && row.actual);
  if (overrides.length > 60) throw new Error("Keep at most 60 changed pay dates.");
  for (const row of overrides) if (!isDate(row.scheduled) || !isDate(row.actual)) throw new Error("Each changed pay date needs a valid date.");
  if (new Set(overrides.map((row) => row.scheduled)).size !== overrides.length) throw new Error("A pay date can be changed only once.");
  return { firstPayDate: settings.firstPayDate, payLagDays: settings.payLagDays, shiftNonBusinessDays: settings.shiftNonBusinessDays === true, ...(overrides.length ? { overrides } : {}) };
}

/** The pay periods whose pay date falls in `year`, with their dates moved and overridden as the settings say. */
export function generatePaySchedule(frequency: PayrollFrequency, raw: PayScheduleSettings, year: number): PayPeriodPreview[] {
  const settings = validatePayScheduleSettings(raw);
  const start = `${year}-01-01`, end = `${year}-12-31`;
  const scheduled = scheduledDates(frequency, settings.firstPayDate, start, end);
  const overrides = new Map((settings.overrides ?? []).map((row) => [row.scheduled, row.actual]));
  const periods: PayPeriodPreview[] = [];
  for (let index = 1; index < scheduled.length; index += 1) {
    const date = scheduled[index];
    if (date < start) continue;
    const reason = settings.shiftNonBusinessDays ? nonBusinessReason(date) : null;
    const override = overrides.get(date);
    const payDate = override ?? (reason ? previousBusinessDay(date) : date);
    periods.push({
      index: periods.length + 1,
      periodStart: addScheduleDays(scheduled[index - 1], 1 - settings.payLagDays),
      periodEnd: addScheduleDays(date, -settings.payLagDays),
      scheduledDate: date,
      payDate,
      moved: override ? "override" : reason,
    });
  }
  return periods;
}

/** The final dates for the employer year's `payDates`, in order. */
export function payScheduleDates(periods: readonly PayPeriodPreview[]) {
  return periods.map((period) => period.payDate).sort();
}

/** The next pay date on or after `today` across this year's and next year's schedules. */
export function nextPayPeriod(periods: readonly PayPeriodPreview[], today: string): PayPeriodPreview | null {
  return [...periods].sort((a, b) => a.payDate.localeCompare(b.payDate)).find((period) => period.payDate >= today) ?? null;
}
