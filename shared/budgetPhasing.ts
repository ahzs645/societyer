/**
 * Monthly budget phasing: how an annual budget line spreads over the twelve
 * months of its fiscal year, and how much of it falls in any date range.
 *
 * A `budgets` row stores its months as `monthlyCents` (fiscal-month order,
 * summing to `plannedCents`). Three ways to make them:
 *  - "even": the annual amount split evenly (absent `monthlyCents` means this);
 *  - "pattern": split by relative weights (a seasonal pattern such as more in
 *    summer), kept in `phasingWeights` so a new annual amount re-spreads;
 *  - "monthly": typed month by month; the annual amount is their sum.
 *
 * Splits use the largest-remainder rule, so the months always add up to the
 * exact annual cents. Pure TypeScript, shared by the server, the browser and
 * scripts/check-budgets-funds-grants.ts.
 */

export const FISCAL_MONTHS = 12;
export const BUDGET_PHASINGS = ["even", "pattern", "monthly"] as const;
export type BudgetPhasing = (typeof BUDGET_PHASINGS)[number];

export const PHASING_LABELS: Record<BudgetPhasing, string> = {
  even: "Spread evenly",
  pattern: "Spread by a pattern",
  monthly: "Month by month",
};

export function isBudgetPhasing(value: unknown): value is BudgetPhasing {
  return typeof value === "string" && (BUDGET_PHASINGS as readonly string[]).includes(value);
}

/** Split integer `totalCents` in proportion to `weights` (largest remainder; the parts sum exactly). */
export function allocateByWeights(totalCents: number, weights: readonly number[]): number[] {
  if (!Number.isSafeInteger(totalCents)) throw new Error("Budget amounts must be whole cents.");
  const clean = weights.map((weight) => (Number.isFinite(weight) && weight > 0 ? weight : 0));
  const sum = clean.reduce((acc, weight) => acc + weight, 0);
  if (!clean.length) return [];
  if (sum <= 0) return allocateByWeights(totalCents, clean.map(() => 1));
  const sign = totalCents < 0 ? -1 : 1;
  const magnitude = Math.abs(totalCents);
  const exact = clean.map((weight) => (magnitude * weight) / sum);
  const floors = exact.map((value) => Math.floor(value));
  let left = magnitude - floors.reduce((acc, value) => acc + value, 0);
  const order = exact
    .map((value, index) => ({ index, remainder: value - floors[index] }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) break;
    floors[index] += 1;
    left -= 1;
  }
  return floors.map((value) => value * sign || 0);
}

export function phaseEvenly(annualCents: number): number[] {
  return allocateByWeights(annualCents, Array.from({ length: FISCAL_MONTHS }, () => 1));
}

export function phaseByPattern(annualCents: number, weights: readonly number[]): number[] {
  if (weights.length !== FISCAL_MONTHS) throw new Error("A phasing pattern has one weight for each of the 12 months.");
  if (weights.some((weight) => !Number.isFinite(weight) || weight < 0)) throw new Error("Pattern weights can't be negative.");
  if (!weights.some((weight) => weight > 0)) throw new Error("Give at least one month a share of the budget.");
  return allocateByWeights(annualCents, weights);
}

export type PhasedBudgetLine = {
  plannedCents: number;
  phasing?: string | null;
  monthlyCents?: readonly number[] | null;
  phasingWeights?: readonly number[] | null;
};

/** The twelve monthly amounts of a budget line, in fiscal-month order. */
export function budgetMonths(line: PhasedBudgetLine): number[] {
  const stored = line.monthlyCents;
  if (stored && stored.length === FISCAL_MONTHS && stored.every((value) => Number.isSafeInteger(value))) return [...stored];
  if (line.phasing === "pattern" && line.phasingWeights?.length === FISCAL_MONTHS) {
    try {
      return phaseByPattern(Math.round(line.plannedCents), line.phasingWeights);
    } catch {
      // A broken pattern falls back to an even spread.
    }
  }
  return phaseEvenly(Math.round(line.plannedCents || 0));
}

/**
 * What to store for a line from the editor: the phasing, its months and the
 * annual total they add up to. Throws a plain-language error for bad input.
 */
export function resolvePhasing(input: { phasing?: string | null; plannedCents: number; monthlyCents?: readonly number[] | null; phasingWeights?: readonly number[] | null }) {
  const phasing: BudgetPhasing = isBudgetPhasing(input.phasing) ? input.phasing : "even";
  if (phasing === "monthly") {
    const months = input.monthlyCents ?? [];
    if (months.length !== FISCAL_MONTHS) throw new Error("Enter an amount for each of the 12 months.");
    if (months.some((value) => !Number.isSafeInteger(value))) throw new Error("Monthly amounts must be whole cents.");
    return { phasing, monthlyCents: [...months], phasingWeights: undefined, plannedCents: months.reduce((acc, value) => acc + value, 0) };
  }
  if (!Number.isSafeInteger(input.plannedCents)) throw new Error("Budget amount must be whole cents.");
  if (phasing === "pattern") {
    const weights = [...(input.phasingWeights ?? [])];
    return { phasing, monthlyCents: phaseByPattern(input.plannedCents, weights), phasingWeights: weights, plannedCents: input.plannedCents };
  }
  return { phasing, monthlyCents: undefined, phasingWeights: undefined, plannedCents: input.plannedCents };
}

/**
 * New months for a line whose annual amount changed elsewhere (the budget
 * grid): a pattern re-spreads by its weights, typed months scale by their own
 * shape, an even line stays even.
 */
export function rephaseForNewTotal(line: PhasedBudgetLine, plannedCents: number) {
  if (line.phasing === "pattern" && line.phasingWeights?.length === FISCAL_MONTHS) {
    return { monthlyCents: phaseByPattern(plannedCents, line.phasingWeights) };
  }
  if (line.monthlyCents?.length === FISCAL_MONTHS) {
    const shape = line.monthlyCents.map((value) => Math.abs(value));
    return { monthlyCents: shape.some((value) => value > 0) ? allocateByWeights(plannedCents, shape) : phaseEvenly(plannedCents) };
  }
  return { monthlyCents: undefined };
}

/* ------------------------------------------------------------------ dates */

function ymd(year: number, month: number, day: number) {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function daysInMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function dayNumber(iso: string) {
  return Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
}

export type FiscalYearWindow = { label: string; start: string; end: string; startMonth: number };

/**
 * The dates a budget's fiscal-year label covers. Labels name the year the
 * fiscal year ends ("2026", "2025-2026", "FY2025-26"); `fiscalYearEnd` is the
 * society's "MM-DD" year end (December 31 when unknown). A mid-month year end
 * is treated as the end of that month, as the books reports do.
 */
export function budgetFiscalYear(label: string, fiscalYearEnd?: string | null): FiscalYearWindow | null {
  const text = String(label ?? "").trim();
  const range = /^(?:FY)?\s*(\d{4})\s*[-–/]\s*(\d{2}|\d{4})$/i.exec(text);
  const single = /^(?:FY)?\s*(\d{4})$/i.exec(text);
  let endYear: number;
  if (range) {
    const tail = range[2];
    endYear = tail.length === 4 ? Number(tail) : Number(range[1].slice(0, 2) + tail);
  } else if (single) {
    endYear = Number(single[1]);
  } else {
    return null;
  }
  const match = /^(\d{2})-(\d{2})$/.exec(String(fiscalYearEnd ?? ""));
  const endMonth = match && Number(match[1]) >= 1 && Number(match[1]) <= 12 ? Number(match[1]) : 12;
  const startMonth = (endMonth % 12) + 1;
  const startYear = startMonth === 1 ? endYear : endYear - 1;
  return { label: text, start: ymd(startYear, startMonth, 1), end: ymd(endYear, endMonth, daysInMonth(endYear, endMonth)), startMonth };
}

/** The fiscal-year label ("2026") whose window contains `iso`, matching how budgets are labelled. */
export function budgetFiscalYearLabelFor(iso: string, fiscalYearEnd?: string | null) {
  const year = Number(iso.slice(0, 4));
  for (const candidate of [year, year + 1]) {
    const window = budgetFiscalYear(String(candidate), fiscalYearEnd);
    if (window && iso >= window.start && iso <= window.end) return String(candidate);
  }
  return String(year);
}

/** Start and end of each fiscal month of a window. */
export function fiscalMonths(window: FiscalYearWindow) {
  const startYear = Number(window.start.slice(0, 4));
  return Array.from({ length: FISCAL_MONTHS }, (_, offset) => {
    const index = startYear * 12 + (window.startMonth - 1) + offset;
    const year = Math.floor(index / 12);
    const month = (index % 12) + 1;
    return { year, month, start: ymd(year, month, 1), end: ymd(year, month, daysInMonth(year, month)) };
  });
}

/**
 * The part of a budget line that falls between `from` and `to` (inclusive):
 * whole months count in full and a month the range only partly covers counts
 * by its share of days, rounded to the cent.
 */
export function budgetForRange(line: PhasedBudgetLine, window: FiscalYearWindow, from: string, to: string) {
  if (to < window.start || from > window.end || from > to) return 0;
  const months = budgetMonths(line);
  let total = 0;
  fiscalMonths(window).forEach((month, index) => {
    const start = from > month.start ? from : month.start;
    const end = to < month.end ? to : month.end;
    if (start > end) return;
    const covered = dayNumber(end) - dayNumber(start) + 1;
    const length = dayNumber(month.end) - dayNumber(month.start) + 1;
    total += covered === length ? months[index] : Math.round((months[index] * covered) / length);
  });
  return total;
}

/** Short month names for a window's columns ("Apr", "May"…). */
export function fiscalMonthLabels(window: FiscalYearWindow) {
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return fiscalMonths(window).map((month) => `${names[month.month - 1]} ${month.year}`);
}
