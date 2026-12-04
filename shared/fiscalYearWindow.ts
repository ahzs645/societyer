/**
 * Which journal entries belong to a fiscal year, decided by date.
 *
 * A fiscal year is a date window. It comes from the fiscal-period records that
 * carry its label (the earliest start to the latest end), or, when no record
 * carries it, from the organization's fiscal year end ("MM-DD"; December 31
 * when unset). An entry belongs to the year when its date falls inside the
 * window. The stored `entry.fiscalYear` label is read only for an entry with no
 * usable date, so an entry with no period, or with a mistyped label, no longer
 * drops out of a year-end export.
 *
 * Labels made here follow the labels already in use: "2026" for a calendar
 * year, "2025-2026" for a year that ends in 2026 on another date. A bare year
 * label for a non-calendar year ("2026") means the year that ends in 2026.
 */

export type FiscalPeriodLike = { fiscalYear?: string | null; startDate: string; endDate: string };
export type FiscalYearWindow = { label: string; startDate: string; endDate: string };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDateOnly(value: unknown): value is string {
  return typeof value === "string" && ISO_DATE.test(value);
}

function daysInMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function pad(value: number, width = 2) {
  return String(value).padStart(width, "0");
}

function addDays(iso: string, days: number) {
  const [year, month, day] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/** The organization's year end as month and day; December 31 when unset or unreadable. */
export function yearEnd(fiscalYearEnd: string | null | undefined): { month: number; day: number } {
  const match = /^(\d{1,2})-(\d{1,2})$/.exec(String(fiscalYearEnd ?? "").trim());
  if (!match) return { month: 12, day: 31 };
  const month = Number(match[1]);
  const day = Number(match[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return { month: 12, day: 31 };
  return { month, day };
}

function isCalendarYear(fiscalYearEnd: string | null | undefined) {
  const end = yearEnd(fiscalYearEnd);
  return end.month === 12 && end.day === 31;
}

/** The last day of the fiscal year that ends in `endYear`. */
function yearEndDate(endYear: number, fiscalYearEnd: string | null | undefined) {
  const end = yearEnd(fiscalYearEnd);
  return `${pad(endYear, 4)}-${pad(end.month)}-${pad(Math.min(end.day, daysInMonth(endYear, end.month)))}`;
}

/** The fiscal year ending in `endYear`, from the year-end setting alone. */
export function settingWindow(endYear: number, fiscalYearEnd: string | null | undefined): FiscalYearWindow {
  return {
    label: isCalendarYear(fiscalYearEnd) ? String(endYear) : `${endYear - 1}-${endYear}`,
    startDate: addDays(yearEndDate(endYear - 1, fiscalYearEnd), 1),
    endDate: yearEndDate(endYear, fiscalYearEnd),
  };
}

function windowFromRecords(label: string, periods: readonly FiscalPeriodLike[]): FiscalYearWindow | null {
  const own = periods.filter((period) => String(period.fiscalYear ?? "").trim() === label && isIsoDateOnly(period.startDate) && isIsoDateOnly(period.endDate));
  if (!own.length) return null;
  return {
    label,
    startDate: own.map((period) => period.startDate).sort()[0],
    endDate: own.map((period) => period.endDate).sort().at(-1)!,
  };
}

/**
 * The window a requested fiscal-year label stands for: the fiscal-period
 * records carrying it, else the label read against the year-end setting
 * ("2026", "FY2026", "2025-2026", "2025-26", "FY2025-26"). Null when the label
 * can't be read as a year, in which case only stored labels can match it.
 */
export function fiscalYearWindowForLabel(
  label: string,
  periods: readonly FiscalPeriodLike[],
  fiscalYearEnd: string | null | undefined,
): FiscalYearWindow | null {
  const text = String(label ?? "").trim();
  if (!text) return null;
  const fromRecords = windowFromRecords(text, periods);
  if (fromRecords) return fromRecords;
  const span = /^(?:FY\s*)?(\d{4})\s*[-–/]\s*(\d{2}|\d{4})$/i.exec(text);
  if (span) {
    const first = Number(span[1]);
    const second = span[2].length === 2 ? Math.floor(first / 100) * 100 + Number(span[2]) : Number(span[2]);
    const endYear = second < first ? second + 100 : second;
    return { ...settingWindow(endYear, fiscalYearEnd), label: text };
  }
  const single = /^(?:FY\s*)?(\d{4})$/i.exec(text);
  if (single) return { ...settingWindow(Number(single[1]), fiscalYearEnd), label: text };
  return null;
}

/**
 * The fiscal year a date falls in: the fiscal-period record covering it (its
 * label's whole window), else the year-end setting.
 */
export function fiscalYearWindowForDate(
  date: string,
  periods: readonly FiscalPeriodLike[],
  fiscalYearEnd: string | null | undefined,
): FiscalYearWindow {
  const covering = periods.find((period) => String(period.fiscalYear ?? "").trim() && period.startDate <= date && period.endDate >= date);
  if (covering) {
    const window = windowFromRecords(String(covering.fiscalYear).trim(), periods);
    if (window) return window;
  }
  const year = Number(date.slice(0, 4));
  const endThisYear = yearEndDate(year, fiscalYearEnd);
  return settingWindow(date <= endThisYear ? year : year + 1, fiscalYearEnd);
}

/** The label to store on an entry dated `date`. */
export function fiscalYearLabelForDate(date: string, periods: readonly FiscalPeriodLike[], fiscalYearEnd: string | null | undefined): string | undefined {
  return isIsoDateOnly(date) ? fiscalYearWindowForDate(date, periods, fiscalYearEnd).label : undefined;
}

/** A selection of entries by fiscal year: by date inside the window, by stored label only for an entry without a usable date. */
export type FiscalYearSelection = { label: string; window: FiscalYearWindow | null };

export function fiscalYearSelection(label: string | undefined, periods: readonly FiscalPeriodLike[], fiscalYearEnd: string | null | undefined): FiscalYearSelection | null {
  const text = String(label ?? "").trim();
  if (!text) return null;
  return { label: text, window: fiscalYearWindowForLabel(text, periods, fiscalYearEnd) };
}

/** Any stored entry: only its `date` and `fiscalYear` are read. */
type DatedEntry = object;

export function inFiscalYear(entry: DatedEntry, selection: FiscalYearSelection | null): boolean {
  if (!selection) return true;
  const { date, fiscalYear } = entry as { date?: unknown; fiscalYear?: unknown };
  if (selection.window && isIsoDateOnly(date)) return date >= selection.window.startDate && date <= selection.window.endDate;
  return String(fiscalYear ?? "").trim() === selection.label;
}

export function dateInFiscalYear(date: unknown, selection: FiscalYearSelection | null): boolean {
  return inFiscalYear({ date }, selection);
}

/**
 * The fiscal years entries fall in, newest first: one window per year the
 * dates land in (labelled from the records or the year-end setting), plus any
 * stored label on an entry without a usable date.
 */
export function fiscalYearsOfEntries(
  entries: ReadonlyArray<DatedEntry>,
  periods: readonly FiscalPeriodLike[],
  fiscalYearEnd: string | null | undefined,
): FiscalYearWindow[] {
  const byLabel = new Map<string, FiscalYearWindow>();
  for (const entry of entries) {
    const { date, fiscalYear } = entry as { date?: unknown; fiscalYear?: unknown };
    if (isIsoDateOnly(date)) {
      const window = fiscalYearWindowForDate(date, periods, fiscalYearEnd);
      byLabel.set(window.label, window);
    } else if (String(fiscalYear ?? "").trim()) {
      const label = String(fiscalYear).trim();
      if (!byLabel.has(label)) byLabel.set(label, fiscalYearWindowForLabel(label, periods, fiscalYearEnd) ?? { label, startDate: "", endDate: "" });
    }
  }
  return [...byLabel.values()].sort((a, b) => b.endDate.localeCompare(a.endDate) || b.label.localeCompare(a.label));
}

/** The fiscal year before `window`, for prior-year comparison. */
export function priorFiscalYearWindow(window: FiscalYearWindow, periods: readonly FiscalPeriodLike[], fiscalYearEnd: string | null | undefined): FiscalYearWindow | null {
  if (!isIsoDateOnly(window.startDate)) return null;
  return fiscalYearWindowForDate(addDays(window.startDate, -1), periods, fiscalYearEnd);
}

/* ------------------------------------------------------------ calendar */

/**
 * Everything that decides where an organization's fiscal years fall: its
 * fiscal-period records and its "MM-DD" year end. The reports, the journal
 * editor and the workbench all resolve a fiscal year through this, so a date
 * lands in the same year everywhere.
 */
export type FiscalCalendar = { periods?: readonly FiscalPeriodLike[] | null; fiscalYearEnd?: string | null };

/** A calendar, or (older callers) the month the fiscal year starts in. */
export type FiscalYearBasis = FiscalCalendar | number;

/** The year-end setting for a fiscal year that starts on the first of `startMonth` ("03-31" for April). */
export function yearEndForStartMonth(startMonth: number): string {
  const month = Number.isInteger(startMonth) && startMonth >= 1 && startMonth <= 12 ? startMonth : 1;
  // Day 31 is clamped to the month's last day by `yearEnd` readers.
  return `${pad(month === 1 ? 12 : month - 1)}-31`;
}

export function fiscalCalendar(basis: FiscalYearBasis | null | undefined): FiscalCalendar {
  if (typeof basis === "number") return { periods: [], fiscalYearEnd: yearEndForStartMonth(basis) };
  return basis ?? {};
}

/** Which fiscal year `date` is in, with its start and end. The one answer to that question. */
export function fiscalYearOfDate(date: string, basis: FiscalYearBasis | null | undefined): FiscalYearWindow {
  const calendar = fiscalCalendar(basis);
  return fiscalYearWindowForDate(date, calendar.periods ?? [], calendar.fiscalYearEnd);
}

/** The current fiscal year's label ("2025-2026" for a March year end in December 2026). */
export function currentFiscalYearLabel(today: string, basis: FiscalYearBasis | null | undefined): string {
  return fiscalYearOfDate(today, basis).label;
}

function monthIndex(iso: string) {
  return Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7)) - 1;
}

function monthFromIndex(index: number) {
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return { start: `${pad(year, 4)}-${pad(month)}-01`, end: `${pad(year, 4)}-${pad(month)}-${pad(daysInMonth(year, month))}` };
}

/**
 * The fiscal quarter `date` is in: three months counted from the start of its
 * fiscal year (`index` 0-3), never running outside that year.
 */
export function fiscalQuarterOfDate(date: string, basis: FiscalYearBasis | null | undefined): { index: number; startDate: string; endDate: string; year: FiscalYearWindow } {
  const year = fiscalYearOfDate(date, basis);
  const first = monthIndex(year.startDate);
  const index = Math.max(0, Math.floor((monthIndex(date) - first) / 3));
  const start = monthFromIndex(first + index * 3).start;
  const end = monthFromIndex(first + index * 3 + 2).end;
  return {
    index,
    startDate: start < year.startDate ? year.startDate : start,
    endDate: end > year.endDate ? year.endDate : end,
    year,
  };
}
