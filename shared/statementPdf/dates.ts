/**
 * Dates as Canadian statements print them, in English and French:
 * "2026-11-03", "Nov 3", "NOV03", "November 3, 2026", "03 Nov", "3 nov.",
 * "1er novembre 2026", "03-Nov-2026", "11/03/2026". A date without a year
 * takes it from the statement period, including a period that crosses a year
 * end. Numeric dates are read day-first or month-first only when the period
 * (or another date on the statement) settles which.
 */
import { addDaysToDateOnly } from "../dateOnly";

const MONTHS: Array<[RegExp, number]> = [
  [/^(?:january|janvier|janv|jan)$/, 1],
  [/^(?:february|fevrier|fevr|fev|feb)$/, 2],
  [/^(?:march|mars|mar)$/, 3],
  [/^(?:april|avril|avr|apr)$/, 4],
  [/^(?:may|mai)$/, 5],
  [/^(?:june|juin|jun)$/, 6],
  [/^(?:july|juillet|juil|jul)$/, 7],
  [/^(?:august|aout|aug)$/, 8],
  [/^(?:september|septembre|sept|sep)$/, 9],
  [/^(?:october|octobre|oct)$/, 10],
  [/^(?:november|novembre|nov)$/, 11],
  [/^(?:december|decembre|dec)$/, 12],
];

const MONTH_WORD = String.raw`(?:janvier|january|janv|jan|fevrier|février|february|fevr|févr|fev|fév|feb|mars|march|mar|avril|april|avr|apr|mai|may|juin|june|jun|juillet|juil|july|jul|aout|août|august|aug|septembre|september|sept|sep|octobre|october|oct|novembre|november|nov|decembre|décembre|december|dec|déc)`;

/** Lower case without accents, for matching labels and month names. */
export function foldText(value: string): string {
  return value.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[’‘`]/g, "'").toLowerCase();
}

export function monthNumber(word: string): number | null {
  const folded = foldText(word).replace(/\.$/, "");
  for (const [pattern, month] of MONTHS) if (pattern.test(folded)) return month;
  return null;
}

/** A date found in text: year missing when not printed; `ambiguous` when a numeric date could be read day-first. */
export type DateToken = {
  year?: number;
  month: number;
  day: number;
  /** Day-first reading of a numeric date such as 03/11 (month and day swapped). */
  alternate?: { month: number; day: number };
  start: number;
  end: number;
  raw: string;
};

type Pattern = { source: string; flags: string; read: (m: RegExpExecArray) => Omit<DateToken, "start" | "end" | "raw"> | null };

const withYear = (year: string | undefined) => {
  const value = Number(year);
  return year && value >= 1990 && value <= 2100 ? { year: value } : {};
};

const PATTERNS: Pattern[] = [
  // 2026-11-03, 2026/11/03, 2026.11.03
  {
    source: String.raw`(?<![\d/.-])(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?![\d/.-])`,
    flags: "",
    read: (m) => ({ year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) }),
  },
  // Nov 3, 2026 · NOV03 · November 3 · Nov. 3rd · Nov-03-2026
  {
    source: String.raw`(?<![a-zà-ÿ])(${MONTH_WORD})\.?[\s-]?(\d{1,2})(?:st|nd|rd|th|er)?(?![\d])(?:,?[\s-]*(\d{4})(?![\d.,]))?`,
    flags: "i",
    read: (m) => {
      const month = monthNumber(m[1]);
      return month ? { month, day: Number(m[2]), ...withYear(m[3]) } : null;
    },
  },
  // 03 Nov · 3 nov. 2026 · 03NOV · 1er novembre 2026 · 03-Nov-2026
  {
    source: String.raw`(?<![\d/.,])(\d{1,2})(?:er|st|nd|rd|th)?[\s-]?(${MONTH_WORD})(?![a-zà-ÿ])\.?(?:,?[\s-]*(\d{4})(?![\d.,]))?`,
    flags: "i",
    read: (m) => {
      const month = monthNumber(m[2]);
      return month ? { month, day: Number(m[1]), ...withYear(m[3]) } : null;
    },
  },
  // 11/03/2026 or 03/11/2026 (settled later), 11/03 without a year
  {
    source: String.raw`(?<![\d/.-])(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}))?(?![\d/.-])`,
    flags: "",
    read: (m) => {
      const a = Number(m[1]);
      const b = Number(m[2]);
      const year = withYear(m[3]);
      if (a > 12 && b <= 12) return { month: b, day: a, ...year };
      if (b > 12 && a <= 12) return { month: a, day: b, ...year };
      if (a > 12 || b > 12) return null;
      return { month: a, day: b, ...year, ...(a !== b ? { alternate: { month: b, day: a } } : {}) };
    },
  },
];

const GLOBAL = PATTERNS.map((pattern) => ({ re: new RegExp(pattern.source, `g${pattern.flags}`), read: pattern.read }));
const STICKY = PATTERNS.map((pattern) => ({ re: new RegExp(pattern.source, `y${pattern.flags}`), read: pattern.read }));

function validDay(year: number, month: number, day: number) {
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Every date in a piece of text, left to right, without overlaps (the first pattern to claim a span wins). */
export function findDates(text: string): DateToken[] {
  const found: DateToken[] = [];
  for (const { re, read } of GLOBAL) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const start = m.index;
      const end = m.index + m[0].length;
      if (found.some((token) => start < token.end && end > token.start)) continue;
      const value = read(m);
      if (!value) continue;
      if (!validDay(value.year ?? 2000, value.month, value.day)) continue;
      found.push({ ...value, start, end, raw: m[0] });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

/** The longest date starting exactly at `at` (after any spaces), or null. */
export function dateAt(text: string, at: number): DateToken | null {
  let from = at;
  while (from < text.length && /\s/.test(text[from])) from += 1;
  let best: DateToken | null = null;
  for (const { re, read } of STICKY) {
    re.lastIndex = from;
    const m = re.exec(text);
    if (!m) continue;
    const value = read(m);
    if (!value || !validDay(value.year ?? 2000, value.month, value.day)) continue;
    if (!best || m[0].length > best.end - best.start) best = { ...value, start: from, end: from + m[0].length, raw: m[0] };
  }
  return best;
}

/** The dates a table row starts with ("Nov 3", or "Nov 3 Nov 4" for a transaction and a posting date). */
export function leadingDates(text: string, max = 2): DateToken[] {
  const out: DateToken[] = [];
  let at = 0;
  while (out.length < max) {
    const token = dateAt(text, at);
    if (!token) break;
    out.push(token);
    at = token.end;
  }
  return out;
}

export function isoDate(year: number, month: number, day: number): string | null {
  if (!validDay(year, month, day)) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export type YearContext = { start?: string; end?: string };

/**
 * The date a token stands for. A printed year wins. Without one the year is
 * the one that puts the date in (or within two weeks of) the statement
 * period; with no period end there is no year to take, and the date is
 * unread. `dayFirst` settles a numeric date such as 03/11.
 */
export function resolveDate(token: Pick<DateToken, "year" | "month" | "day" | "alternate">, context: YearContext, dayFirst?: boolean): string | null {
  const parts = dayFirst && token.alternate ? token.alternate : { month: token.month, day: token.day };
  if (token.year) return isoDate(token.year, parts.month, parts.day);
  if (!context.end) return null;
  const endYear = Number(context.end.slice(0, 4));
  const low = (context.start ? addDaysToDateOnly(context.start, -15) : addDaysToDateOnly(context.end, -75)) ?? context.end;
  const high = addDaysToDateOnly(context.end, 15) ?? context.end;
  const candidates = [endYear, endYear - 1, endYear + 1]
    .map((year) => isoDate(year, parts.month, parts.day))
    .filter((value): value is string => Boolean(value) && value! >= low && value! <= high);
  return candidates[0] ?? null;
}

/** Day-first or month-first for numeric dates, from any numeric date on the statement that only reads one way. */
export function numericOrder(texts: readonly string[]): "day-first" | "month-first" | null {
  for (const text of texts) {
    const re = /(?<![\d/.-])(\d{1,2})[/-](\d{1,2})(?:[/-]\d{4})?(?![\d/.-])/g;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (a > 12 && b <= 12) return "day-first";
      if (b > 12 && a <= 12) return "month-first";
    }
  }
  return null;
}
