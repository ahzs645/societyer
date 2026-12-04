/**
 * Bank business days for scheduled payments: weekends and the statutory
 * holidays banks close for are not business days, so a payment due on one
 * moves to the next business day.
 *
 * Holidays are the British Columbia set (most Societyer organizations are in
 * B.C.) plus Boxing Day, which Payments Canada also observes: New Year's Day,
 * Family Day (third Monday of February), Good Friday, Victoria Day (the Monday
 * before May 25), Canada Day, B.C. Day (first Monday of August), Labour Day,
 * the National Day for Truth and Reconciliation (September 30), Thanksgiving
 * (second Monday of October), Remembrance Day, Christmas Day and Boxing Day.
 * A fixed-date holiday on a weekend is observed on the following weekday
 * (Christmas on Saturday: Monday, with Boxing Day on Tuesday).
 * Sources: B.C. Employment Standards, "Statutory holidays in B.C."
 * (https://www2.gov.bc.ca/gov/content/employment-business/employment-standards-advice/employment-standards/statutory-holidays);
 * Payments Canada, "Holiday schedule" (https://www.payments.ca/our-operations/holiday-schedule).
 *
 * Pure TypeScript; dates are ISO calendar dates (YYYY-MM-DD).
 */

const pad = (value: number) => String(value).padStart(2, "0");
const iso = (year: number, month1: number, day: number) => `${String(year).padStart(4, "0")}-${pad(month1)}-${pad(day)}`;

function utc(date: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

export function addDaysIso(date: string, days: number): string {
  const next = utc(date);
  next.setUTCDate(next.getUTCDate() + days);
  return iso(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
}

/** 0 = Sunday … 6 = Saturday. */
export function weekday(date: string): number {
  return utc(date).getUTCDay();
}

/** The `n`th given weekday of a month (n from 1). */
function nthWeekday(year: number, month1: number, day: number, n: number): string {
  const first = new Date(Date.UTC(year, month1 - 1, 1)).getUTCDay();
  return iso(year, month1, 1 + ((day - first + 7) % 7) + (n - 1) * 7);
}

/** Easter Sunday (Gregorian, anonymous algorithm). */
function easter(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(year, month, day);
}

/** Victoria Day: the last Monday before May 25. */
function victoriaDay(year: number): string {
  let date = iso(year, 5, 24);
  while (weekday(date) !== 1) date = addDaysIso(date, -1);
  return date;
}

const cache = new Map<number, Set<string>>();

/** The bank holidays of a year, observed dates included. */
export function bankHolidays(year: number): Set<string> {
  const cached = cache.get(year);
  if (cached) return cached;
  const fixed = [iso(year, 1, 1), iso(year, 7, 1), iso(year, 9, 30), iso(year, 11, 11)];
  const days = new Set<string>([
    nthWeekday(year, 2, 1, 3), // Family Day
    addDaysIso(easter(year), -2), // Good Friday
    victoriaDay(year),
    nthWeekday(year, 8, 1, 1), // B.C. Day
    nthWeekday(year, 9, 1, 1), // Labour Day
    nthWeekday(year, 10, 1, 2), // Thanksgiving
  ]);
  for (const date of fixed) {
    days.add(date);
    const day = weekday(date);
    if (day === 6) days.add(addDaysIso(date, 2));
    if (day === 0) days.add(addDaysIso(date, 1));
  }
  // Christmas and Boxing Day: both observed on weekdays when they fall on a weekend.
  const christmas = iso(year, 12, 25);
  const boxing = iso(year, 12, 26);
  days.add(christmas);
  days.add(boxing);
  const xmas = weekday(christmas);
  if (xmas === 5) days.add(addDaysIso(christmas, 3)); // Boxing Day (Sat) → Monday
  if (xmas === 6) { days.add(addDaysIso(christmas, 2)); days.add(addDaysIso(christmas, 3)); }
  if (xmas === 0) { days.add(addDaysIso(christmas, 1)); days.add(addDaysIso(christmas, 2)); }
  cache.set(year, days);
  return days;
}

export function isBusinessDay(date: string): boolean {
  const day = weekday(date);
  if (day === 0 || day === 6) return false;
  return !bankHolidays(Number(date.slice(0, 4))).has(date);
}

/** The date itself when it's a business day, otherwise the next one. */
export function nextBusinessDay(date: string): string {
  let next = date;
  for (let guard = 0; guard < 14 && !isBusinessDay(next); guard += 1) next = addDaysIso(next, 1);
  return next;
}
