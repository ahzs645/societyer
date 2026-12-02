/**
 * Reporting periods for sales tax returns.
 *
 * GST/HST (RC4022, "Reporting periods" and "Filing due dates"):
 * - Reporting periods follow the fiscal year: monthly, quarterly (fiscal
 *   quarters) or annual.
 * - A monthly or quarterly return is due one month after the end of the
 *   period. An annual return (for a filer other than an individual with
 *   business income) is due three months after the fiscal year end.
 *
 * B.C. PST (B.C. Bulletin PST 001 / "Filing and paying PST"): returns are
 * monthly, quarterly, semi-annual or annual and are due on the last day of
 * the month after the period ends. PST periods follow the calendar year.
 *
 * Dates are `YYYY-MM-DD`. Pure TypeScript.
 */
export const GST_FREQUENCIES = ["monthly", "quarterly", "annual"] as const;
export type GstFrequency = (typeof GST_FREQUENCIES)[number];
export const PST_FREQUENCIES = ["monthly", "quarterly", "semiannual", "annual"] as const;
export type PstFrequency = (typeof PST_FREQUENCIES)[number];
export type TaxFrequency = GstFrequency | PstFrequency;

export const FREQUENCY_LABEL: Record<TaxFrequency, string> = {
  monthly: "Monthly",
  quarterly: "Quarterly",
  semiannual: "Every six months",
  annual: "Yearly",
};

const MONTHS_IN: Record<TaxFrequency, number> = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 };

export type TaxPeriod = { start: string; end: string; dueDate: string; label: string; frequency: TaxFrequency };

const pad = (value: number) => String(value).padStart(2, "0");
const iso = (year: number, month: number, day: number) => `${year}-${pad(month)}-${pad(day)}`;
const lastDay = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Add whole months to (year, month), month 1-12. */
function shift(year: number, month: number, by: number): [number, number] {
  const index = year * 12 + (month - 1) + by;
  return [Math.floor(index / 12), (index % 12) + 1];
}

/** The last day of the month `months` after the month `end` falls in. */
export function monthEndAfter(end: string, months: number): string {
  const [year, month] = end.split("-").map(Number);
  const [y, m] = shift(year, month, months);
  return iso(y, m, lastDay(y, m));
}

function label(startYear: number, startMonth: number, endYear: number, endMonth: number, frequency: TaxFrequency): string {
  if (frequency === "monthly") return `${MONTH_NAMES[startMonth - 1]} ${startYear}`;
  const from = `${MONTH_NAMES[startMonth - 1]}${startYear === endYear ? "" : ` ${startYear}`}`;
  return `${from} – ${MONTH_NAMES[endMonth - 1]} ${endYear}`;
}

/**
 * The period containing `date`. `startMonth` is the first month of the fiscal
 * year (1 = January) for GST/HST; PST periods use January.
 * `kind` picks the due-date rule.
 */
export function periodContaining(date: string, frequency: TaxFrequency, startMonth: number, kind: "gst" | "pst"): TaxPeriod {
  const [year, month] = date.split("-").map(Number);
  const size = MONTHS_IN[frequency];
  const offset = ((month - startMonth) % 12 + 12) % 12;
  const fiscalStartYear = month >= startMonth ? year : year - 1;
  const slot = Math.floor(offset / size);
  const [sy, sm] = shift(fiscalStartYear, startMonth, slot * size);
  const [ey, em] = shift(sy, sm, size - 1);
  const end = iso(ey, em, lastDay(ey, em));
  const dueDate = kind === "gst" && frequency === "annual" ? monthEndAfter(end, 3) : monthEndAfter(end, 1);
  return { start: iso(sy, sm, 1), end, dueDate, label: label(sy, sm, ey, em, frequency), frequency };
}

/** The periods ending on or before `today`'s period, newest first, `count` of them (the current one included). */
export function recentPeriods(today: string, frequency: TaxFrequency, startMonth: number, kind: "gst" | "pst", count = 8): TaxPeriod[] {
  const out: TaxPeriod[] = [];
  let cursor = periodContaining(today, frequency, startMonth, kind);
  for (let i = 0; i < count; i++) {
    out.push(cursor);
    const [y, m, d] = cursor.start.split("-").map(Number);
    const previous = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
    cursor = periodContaining(previous, frequency, startMonth, kind);
  }
  return out;
}

export function isGstFrequency(value: unknown): value is GstFrequency {
  return GST_FREQUENCIES.includes(value as GstFrequency);
}

export function isPstFrequency(value: unknown): value is PstFrequency {
  return PST_FREQUENCIES.includes(value as PstFrequency);
}

/** True when `date` is inside [start, end]. */
export function inPeriod(date: string | null | undefined, period: { start: string; end: string }): boolean {
  return Boolean(date) && date! >= period.start && date! <= period.end;
}

/** Whole years between two dates, for the four-year limits (a date four years on, same day). */
export function addYears(date: string, years: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const day = Math.min(d, lastDay(y + years, m));
  return iso(y + years, m, day);
}
