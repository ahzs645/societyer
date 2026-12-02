/**
 * Depreciation of capital assets from the asset register
 * (shared/functions/depreciation.ts posts what this computes).
 *
 * Methods
 * - Straight-line: (cost − residual value) spread evenly over the useful life.
 *   The running total after each period is worked out from the start and
 *   rounded, so cents never drift and the last period lands exactly on the
 *   residual value.
 * - Declining balance: each fiscal year charges the opening net book value ×
 *   the annual rate (e.g. 20% or 30%), never going below the residual value.
 *
 * Timing
 * - An asset depreciates from the month it went into service (a whole month,
 *   whatever the day) up to the month before it was disposed of.
 * - Half-year rule (optional): the first fiscal year charges half a normal
 *   year whatever month the asset arrived, as CRA's capital cost allowance
 *   does; without it the first year is pro-rated by months in service.
 * - Monthly schedules split each fiscal year's charge over its months in
 *   service (the last month takes the rounding); annual schedules post once at
 *   the fiscal year end, or on the disposal date in the year of disposal.
 *
 * Pure and dependency-free. Dates are ISO calendar dates; the fiscal year end
 * is "MM-DD".
 */
import { addMonths, isCalendarDate, monthEnd, spreadCents } from "./recurrence";

export const DEPRECIATION_METHODS = ["straight_line", "declining_balance"] as const;
export type DepreciationMethod = (typeof DEPRECIATION_METHODS)[number];
export const DEPRECIATION_FREQUENCIES = ["monthly", "annual"] as const;
export type DepreciationFrequency = (typeof DEPRECIATION_FREQUENCIES)[number];

export const DEPRECIATION_METHOD_LABELS: Record<DepreciationMethod, string> = {
  straight_line: "Straight-line",
  declining_balance: "Declining balance",
};

export type DepreciationInput = {
  method: DepreciationMethod;
  frequency: DepreciationFrequency;
  costCents: number;
  residualCents: number;
  inServiceDate: string;
  /** Straight-line: life in months. */
  usefulLifeMonths?: number;
  /** Declining balance: annual rate in percent (20 = 20%). */
  ratePercent?: number;
  halfYearRule: boolean;
  /** "MM-DD", e.g. "03-31". */
  fiscalYearEnd: string;
  disposalDate?: string;
};

export type DepreciationPeriod = {
  /** "2026-03" (monthly) or "FY2026" (annual, named by the year it ends). */
  key: string;
  periodStart: string;
  periodEnd: string;
  /** The date the entry is dated. */
  postingDate: string;
  amountCents: number;
  accumulatedCents: number;
  netBookValueCents: number;
};

const MAX_YEARS = 60;

export function depreciationProblems(input: Partial<DepreciationInput>): string[] {
  const problems: string[] = [];
  if (!DEPRECIATION_METHODS.includes(input.method as DepreciationMethod)) problems.push("Choose a depreciation method.");
  if (!DEPRECIATION_FREQUENCIES.includes(input.frequency as DepreciationFrequency)) problems.push("Choose monthly or yearly entries.");
  if (!Number.isSafeInteger(input.costCents) || Number(input.costCents) <= 0) problems.push("Enter the asset's cost.");
  if (!Number.isSafeInteger(input.residualCents) || Number(input.residualCents) < 0 || Number(input.residualCents) >= Number(input.costCents)) {
    problems.push("The residual value must be at least $0 and less than the cost.");
  }
  if (!isCalendarDate(input.inServiceDate)) problems.push("Choose the date it went into service.");
  if (input.method === "straight_line" && !(Number.isInteger(input.usefulLifeMonths) && Number(input.usefulLifeMonths) >= 1 && Number(input.usefulLifeMonths) <= MAX_YEARS * 12)) {
    problems.push("Enter the useful life in months (1 to 720).");
  }
  if (input.method === "declining_balance" && !(typeof input.ratePercent === "number" && input.ratePercent > 0 && input.ratePercent <= 100)) {
    problems.push("Enter the yearly rate, above 0% and up to 100%.");
  }
  if (!/^\d{2}-\d{2}$/.test(input.fiscalYearEnd ?? "") || !isCalendarDate(`2024-${input.fiscalYearEnd}`)) problems.push("Set the fiscal year end.");
  if (input.disposalDate !== undefined && (!isCalendarDate(input.disposalDate) || (isCalendarDate(input.inServiceDate) && input.disposalDate < String(input.inServiceDate)))) {
    problems.push("The disposal date must be on or after the in-service date.");
  }
  return problems;
}

/** The fiscal year end on or after `date`. */
export function fiscalYearEndFor(date: string, fiscalYearEnd: string): string {
  const [month, day] = fiscalYearEnd.split("-").map(Number);
  const year = Number(date.slice(0, 4));
  const candidate = (y: number) => {
    const last = Number(monthEnd(`${y}-${String(month).padStart(2, "0")}-01`).slice(8, 10));
    return `${y}-${String(month).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
  };
  const thisYear = candidate(year);
  return thisYear >= date ? thisYear : candidate(year + 1);
}

function monthKey(date: string): string {
  return date.slice(0, 7);
}

function monthStart(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

/** Months of the fiscal year (by first-of-month) the asset is in service. */
function activeMonths(fyStart: string, fyEnd: string, firstMonth: string, stopBeforeMonth: string | null): string[] {
  const months: string[] = [];
  for (let month = monthStart(fyStart); monthEnd(month) <= fyEnd; month = addMonths(month, 1, 1)) {
    if (month < firstMonth || monthEnd(month) < fyStart) continue;
    if (stopBeforeMonth && month >= stopBeforeMonth) break;
    months.push(month);
  }
  return months;
}

type FiscalYearCharge = { fyStart: string; fyEnd: string; months: string[]; monthsBefore: number; amountCents: number };

function straightLineTarget(depreciable: number, months: number, life: number): number {
  const wholeMonths = Math.min(life, months);
  const doubled = BigInt(depreciable) * BigInt(2 * wholeMonths);
  const divisor = BigInt(life);
  return Number((doubled + divisor) / (2n * divisor));
}

/** Each fiscal year's charge, from the in-service year until fully depreciated or disposed of. */
export function fiscalYearCharges(input: DepreciationInput): FiscalYearCharge[] {
  const problems = depreciationProblems(input);
  if (problems.length) throw new Error(problems[0]);
  const depreciable = input.costCents - input.residualCents;
  const firstMonth = monthStart(input.inServiceDate);
  const stopBeforeMonth = input.disposalDate ? monthStart(input.disposalDate) : null;
  const charges: FiscalYearCharge[] = [];
  let fyEnd = fiscalYearEndFor(input.inServiceDate, input.fiscalYearEnd);
  let fyStart = addMonths(fyEnd, -12);
  fyStart = addDaysIso(fyStart, 1);
  let accumulated = 0;
  // Straight-line: months in service counted from the start, for the running total.
  let monthsSoFar = 0;
  for (let year = 0; year < MAX_YEARS + 2 && accumulated < depreciable; year += 1) {
    const months = activeMonths(fyStart, fyEnd, firstMonth, stopBeforeMonth);
    if (stopBeforeMonth && monthStart(fyStart) >= stopBeforeMonth) break;
    const remaining = depreciable - accumulated;
    let amount = 0;
    if (input.method === "straight_line") {
      const life = Number(input.usefulLifeMonths);
      if (input.halfYearRule) {
        // Half a year's charge in the first year, then whole years: the running total after
        // year k is (k + ½) years of charge, pro-rated by months in a year cut short by disposal.
        const annual = (depreciable * 12) / life;
        const fullMonths = activeMonths(fyStart, fyEnd, firstMonth, null).length;
        const fraction = fullMonths ? months.length / fullMonths : 0;
        const yearsBefore = year === 0 ? 0 : year - 0.5;
        const yearShare = (year === 0 ? 0.5 : 1) * fraction;
        const target = Math.min(depreciable, Math.round(annual * (yearsBefore + yearShare)));
        amount = Math.max(0, Math.min(remaining, target - accumulated));
      } else {
        const before = straightLineTarget(depreciable, monthsSoFar, life);
        const after = straightLineTarget(depreciable, monthsSoFar + months.length, life);
        amount = Math.max(0, Math.min(remaining, after - before));
      }
    } else {
      const rate = Number(input.ratePercent) / 100;
      const opening = input.costCents - accumulated;
      const fullYear = opening * rate;
      const fullMonths = activeMonths(fyStart, fyEnd, firstMonth, null).length;
      const share = year === 0 && input.halfYearRule ? 0.5 * (fullMonths ? months.length / fullMonths : 0) : months.length / 12;
      amount = Math.min(remaining, Math.round(fullYear * share));
    }
    if (months.length && amount > 0) charges.push({ fyStart, fyEnd, months, monthsBefore: monthsSoFar, amountCents: amount });
    monthsSoFar += months.length;
    accumulated += amount;
    if (stopBeforeMonth && fyEnd >= stopBeforeMonth) break;
    if (input.method === "declining_balance" && amount === 0 && months.length === 12) break;
    fyStart = addDaysIso(fyEnd, 1);
    fyEnd = fiscalYearEndFor(fyStart, input.fiscalYearEnd);
  }
  return charges;
}

function addDaysIso(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return next.toISOString().slice(0, 10);
}

/** The full schedule of entries, monthly or yearly. */
export function depreciationSchedule(input: DepreciationInput): DepreciationPeriod[] {
  const periods: DepreciationPeriod[] = [];
  let accumulated = 0;
  const push = (key: string, periodStart: string, periodEnd: string, postingDate: string, amountCents: number) => {
    if (amountCents <= 0) return;
    accumulated += amountCents;
    periods.push({ key, periodStart, periodEnd, postingDate, amountCents, accumulatedCents: accumulated, netBookValueCents: input.costCents - accumulated });
  };
  for (const charge of fiscalYearCharges(input)) {
    if (input.frequency === "annual") {
      const disposedThisYear = input.disposalDate && input.disposalDate <= charge.fyEnd && input.disposalDate >= charge.fyStart;
      const postingDate = disposedThisYear ? String(input.disposalDate) : charge.fyEnd;
      push(`FY${charge.fyEnd.slice(0, 4)}`, charge.fyStart, charge.fyEnd, postingDate, charge.amountCents);
      continue;
    }
    const parts = input.method === "straight_line" && !input.halfYearRule
      ? charge.months.map((_, index) => {
          const month = charge.monthsBefore + index;
          const depreciable = input.costCents - input.residualCents;
          const life = Number(input.usefulLifeMonths);
          return straightLineTarget(depreciable, month + 1, life) - straightLineTarget(depreciable, month, life);
        })
      : spreadCents(charge.amountCents, charge.months.length);
    charge.months.forEach((month, index) => push(monthKey(month), month, monthEnd(month), monthEnd(month), parts[index]));
  }
  return periods;
}

/** Totals as of a date: what has been charged by then and the net book value. */
export function bookValueAsOf(input: DepreciationInput, date: string): { accumulatedCents: number; netBookValueCents: number } {
  const accumulatedCents = depreciationSchedule(input).filter((period) => period.postingDate <= date).reduce((sum, period) => sum + period.amountCents, 0);
  return { accumulatedCents, netBookValueCents: input.costCents - accumulatedCents };
}

/** Gain (positive) or loss (negative) on disposal: proceeds less net book value. */
export function disposalGainCents(input: { costCents: number; accumulatedCents: number; proceedsCents: number }): number {
  return input.proceedsCents - (input.costCents - input.accumulatedCents);
}

/**
 * Balanced lines for a disposal: Dr accumulated depreciation, Dr proceeds,
 * Cr asset cost, and the gain (credit) or loss (debit).
 */
export function disposalLines(input: {
  costCents: number;
  accumulatedCents: number;
  proceedsCents: number;
  assetAccountId: string;
  accumulatedAccountId: string;
  proceedsAccountId?: string;
  gainLossAccountId: string;
  label: string;
}): Array<{ accountId: string; side: "debit" | "credit"; amountCents: number; description: string }> {
  const lines: Array<{ accountId: string; side: "debit" | "credit"; amountCents: number; description: string }> = [];
  if (input.accumulatedCents > 0) lines.push({ accountId: input.accumulatedAccountId, side: "debit", amountCents: input.accumulatedCents, description: `Remove accumulated depreciation: ${input.label}` });
  if (input.proceedsCents > 0) {
    if (!input.proceedsAccountId) throw new Error("Choose the account the sale money went to.");
    lines.push({ accountId: input.proceedsAccountId, side: "debit", amountCents: input.proceedsCents, description: `Proceeds: ${input.label}` });
  }
  lines.push({ accountId: input.assetAccountId, side: "credit", amountCents: input.costCents, description: `Remove cost: ${input.label}` });
  const gain = disposalGainCents(input);
  if (gain > 0) lines.push({ accountId: input.gainLossAccountId, side: "credit", amountCents: gain, description: `Gain on disposal: ${input.label}` });
  if (gain < 0) lines.push({ accountId: input.gainLossAccountId, side: "debit", amountCents: -gain, description: `Loss on disposal: ${input.label}` });
  return lines;
}
