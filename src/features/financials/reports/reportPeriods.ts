/**
 * Client-side date presets for the financial reports toolbar. Fiscal presets
 * follow the books' fiscal year (`booksSettings.fiscalPeriods` and
 * `fiscalYearEnd`, read by shared/fiscalYearWindow.ts); the columns come from
 * shared/booksReports.ts `buildReportPeriods`.
 */
import { addIsoDays, buildReportPeriods, isIsoDate, type ReportFrequency } from "../../../../shared/booksReports";
import { fiscalCalendar, fiscalQuarterOfDate, fiscalYearOfDate, type FiscalCalendar, type FiscalYearBasis } from "../../../../shared/fiscalYearWindow";
import { formatDate } from "../../../lib/format";

export const RANGE_PRESETS = [
  "this-fy",
  "last-fy",
  "last-12",
  "ytd",
  "this-month",
  "last-month",
  "this-quarter",
  "last-quarter",
  "fiscal-ytd",
  // Payroll reports: the calendar year T4 slips cover.
  "last-year",
  "custom",
] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number];
export type DateRange = { from: string; to: string };

export const PRESET_LABELS: Record<RangePreset, string> = {
  "this-fy": "This fiscal year",
  "last-fy": "Last fiscal year",
  "last-12": "Last 12 months",
  ytd: "Year to date (calendar)",
  "this-month": "This month",
  "last-month": "Last month",
  "this-quarter": "This quarter",
  "last-quarter": "Last quarter",
  "fiscal-ytd": "Fiscal year to date",
  "last-year": "Last calendar year",
  custom: "Custom",
};

/**
 * The one preset list every report on the Reports page offers (statements,
 * trial balance, budget, by fund and the general ledger), so a range picked on
 * one report means the same on the next. Quarters follow the fiscal year.
 */
export const REPORT_PRESETS: readonly RangePreset[] = ["this-month", "last-month", "this-quarter", "last-quarter", "this-fy", "last-fy", "fiscal-ytd", "ytd", "last-12", "custom"];
export function isRangePreset(value: unknown): value is RangePreset {
  return typeof value === "string" && (RANGE_PRESETS as readonly string[]).includes(value);
}

/** First day of the month `offset` months from the month containing `iso`. */
function monthStart(iso: string, offset = 0) {
  const index = Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7)) - 1 + offset;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`;
}

/** Last day of the month `offset` months from the month containing `iso`. */
function monthEnd(iso: string, offset = 0) {
  return addIsoDays(monthStart(iso, offset + 1), -1);
}

/** The fiscal calendar the reports read from Books settings: the fiscal-period records, else the year end. */
export function booksFiscalCalendar(settings: { fiscalPeriods?: FiscalCalendar["periods"]; fiscalYearEnd?: string | null }): FiscalCalendar {
  return { periods: settings.fiscalPeriods ?? [], fiscalYearEnd: settings.fiscalYearEnd ?? null };
}

/**
 * The date range a preset stands for on `today`. `custom` has no range of its
 * own. Fiscal years and quarters come from `fiscal` (the books' fiscal-period
 * records and year end, or a start month), through the same function the
 * server uses to pick a fiscal year's entries.
 */
export function presetRange(preset: Exclude<RangePreset, "custom">, today: string, fiscal: FiscalYearBasis): DateRange {
  const year = fiscalYearOfDate(today, fiscal);
  switch (preset) {
    case "this-fy":
      return { from: year.startDate, to: year.endDate };
    case "last-fy": {
      const last = fiscalYearOfDate(addIsoDays(year.startDate, -1), fiscal);
      return { from: last.startDate, to: last.endDate };
    }
    case "last-12":
      return { from: monthStart(today, -11), to: today };
    case "ytd":
      return { from: `${today.slice(0, 4)}-01-01`, to: today };
    case "this-month":
      return { from: monthStart(today), to: monthEnd(today) };
    case "last-month":
      return { from: monthStart(today, -1), to: monthEnd(today, -1) };
    case "this-quarter":
    case "last-quarter": {
      const current = fiscalQuarterOfDate(today, fiscal);
      const quarter = preset === "last-quarter" ? fiscalQuarterOfDate(addIsoDays(current.startDate, -1), fiscal) : current;
      return { from: quarter.startDate, to: quarter.endDate };
    }
    case "fiscal-ytd":
      return { from: year.startDate, to: today };
    case "last-year":
      return { from: `${Number(today.slice(0, 4)) - 1}-01-01`, to: `${Number(today.slice(0, 4)) - 1}-12-31` };
  }
}

/** First day of the month after `date`: the usual date to reverse a month-end accrual. */
export function nextPeriodStart(date: string) {
  return monthStart(date, 1);
}

/** "Jan 1 – Jan 31, 2026", or both years when the range spans two. */
export function formatPeriodRange(start: string, end: string) {
  if (start === end) return formatDate(start);
  if (start.slice(0, 4) === end.slice(0, 4)) return `${formatDate(start, "MMM d")} – ${formatDate(end)}`;
  return `${formatDate(start)} – ${formatDate(end)}`;
}

/** Why a range can't be reported, or null when it is fine. */
export function rangeProblem(range: DateRange) {
  if (!isIsoDate(range.from) || !isIsoDate(range.to)) return "Choose a start and end date.";
  if (range.from > range.to) return "The start date is after the end date.";
  return null;
}

/**
 * Check a statement range client-side (same rules as the server) so a range
 * with too many columns shows a message instead of a failed query.
 */
export function statementRangeProblem(range: DateRange, frequency: ReportFrequency, today: string, fiscal: FiscalYearBasis) {
  const basic = rangeProblem(range);
  if (basic) return basic;
  try {
    buildReportPeriods({ ...range, frequency, today, fiscalCalendar: fiscalCalendar(fiscal) });
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "Choose a shorter range.";
  }
}

/* ------------------------------------------------------------ comparison */

/** What a statement is compared with: nothing, the period just before, or the same dates a year earlier. */
export const COMPARE_MODES = ["none", "previous-period", "last-year"] as const;
export type CompareMode = (typeof COMPARE_MODES)[number];

export const COMPARE_LABELS: Record<CompareMode, string> = {
  none: "No comparison",
  "previous-period": "Previous period",
  "last-year": "Same period last year",
};

/** URL values (`compare=prior|year`) for the comparison. */
const COMPARE_PARAM: Record<Exclude<CompareMode, "none">, string> = { "previous-period": "prior", "last-year": "year" };

export function readCompareMode(value: string | null): CompareMode {
  if (value === COMPARE_PARAM["previous-period"]) return "previous-period";
  if (value === COMPARE_PARAM["last-year"]) return "last-year";
  return "none";
}

export function compareParam(mode: CompareMode): string | null {
  return mode === "none" ? null : COMPARE_PARAM[mode];
}

/** `iso` moved by whole months, keeping the day where the month has it (Mar 31 → Feb 28). */
export function shiftIsoMonths(iso: string, months: number) {
  const start = monthStart(iso, months);
  const lastDay = Number(monthEnd(start).slice(8, 10));
  const day = Math.min(Number(iso.slice(8, 10)), lastDay);
  return `${start.slice(0, 8)}${String(day).padStart(2, "0")}`;
}

const isMonthStart = (iso: string) => iso.slice(8, 10) === "01";
const isMonthEnd = (iso: string) => monthEnd(iso) === iso;

/**
 * The range a statement shows: the requested range, ending today when it runs
 * past today (the same rule as the report columns).
 */
export function shownRange(range: DateRange, today: string): DateRange {
  return { from: range.from, to: range.from <= today && range.to > today ? today : range.to };
}

/**
 * The range to compare a statement with. "Same period last year" moves both
 * ends back twelve months. "Previous period" is the stretch of the same
 * length just before: whole months move back by their number of months (a
 * quarter to the quarter before, a fiscal year to the year before), any other
 * range by its number of days. When the shown range stops at today, the
 * comparison stops at the same point, so a year to date is compared with the
 * same part of the earlier year.
 */
export function comparisonRange(range: DateRange, mode: Exclude<CompareMode, "none">, today: string): DateRange {
  const shown = shownRange(range, today);
  if (mode === "last-year") return { from: shiftIsoMonths(shown.from, -12), to: shiftIsoMonths(shown.to, -12) };
  if (isMonthStart(range.from) && isMonthEnd(range.to)) {
    const months = (Number(range.to.slice(0, 4)) - Number(range.from.slice(0, 4))) * 12 + Number(range.to.slice(5, 7)) - Number(range.from.slice(5, 7)) + 1;
    const from = monthStart(range.from, -months);
    const to = shown.to === range.to ? monthEnd(range.to, -months) : shiftIsoMonths(shown.to, -months);
    return { from, to };
  }
  const days = Math.round((Date.parse(`${range.to}T00:00:00Z`) - Date.parse(`${range.from}T00:00:00Z`)) / 86_400_000) + 1;
  return { from: addIsoDays(range.from, -days), to: addIsoDays(shown.to, -days) };
}
