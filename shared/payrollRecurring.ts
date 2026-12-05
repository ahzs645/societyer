/**
 * Recurring earnings and deductions on an employee's payroll profile: an
 * allowance, a stipend or a taxable benefit paid every pay, and a registered
 * plan contribution, union dues, support or a loan repayment taken every pay.
 *
 * Nothing here calculates CPP, EI or income tax. A recurring earning becomes
 * one more classified earning line (the earning code's own taxable,
 * pensionable and insurable flags), and a recurring deduction adds to the
 * calculator's existing per-pay deduction inputs (`registeredPlanCents`,
 * `unionDuesCents`, `maintenanceCents`, `otherCashCents`), so the one existing
 * calculation (shared/payrollDeductions.ts) decides what each changes.
 *
 * ORDER OF APPLICATION (each run, for each employee):
 *  1. Fixed-amount recurring earnings, oldest item first.
 *  2. Percentage recurring earnings, on regular pay or on gross earnings
 *     before any percentage-based recurring earning (so they never feed each
 *     other). Earnings are then recalculated once with them included.
 *  3. Deductions that reduce taxable income (registered plan, union dues,
 *     support under a legal document), on regular pay or on the final gross.
 *     They go into the calculator before CPP, EI and income tax are worked
 *     out, so they lower income tax only.
 *  4. CPP, CPP2, EI and income tax, by the existing calculation.
 *  5. Deductions from net pay, court-ordered ones first, then oldest first,
 *     as a fixed amount or a percentage of regular pay, gross, or net pay
 *     after statutory deductions (gross cash less CPP, CPP2, EI and tax).
 *  6. Limits on every amount, in this order: per-pay minimum, per-pay
 *     maximum, what is left of the yearly limit (calendar year of the pay
 *     date), what is left of the total cap. The last application before a
 *     limit is reached takes only what is left.
 *  7. Net pay never goes below zero. If it would, recurring deductions are
 *     reduced, lowest priority first: other net-pay deductions (newest
 *     first), registered plan, union dues, court-ordered net-pay deductions,
 *     then support. Every reduction is shown as a warning on the run.
 *
 * RUN TYPES: regular, final and correction (replacement) runs apply recurring
 * items; bonus and off-cycle runs do not (they pay one-off amounts, and the
 * period's regular run already applied its recurring items). A reversal does
 * not recalculate: it reverses exactly the amounts its run applied, from the
 * run's snapshot.
 */

export type PayrollRecurringKind = "earning" | "deduction";
export type PayrollRecurringMethod = "fixed" | "percent";
export type PayrollRecurringBase = "regular" | "gross" | "net";
/** The calculator's own per-pay deduction inputs (shared/payrollDeductions.ts). */
export type PayrollRecurringDeductionType =
  | "registeredPlanCents"
  | "unionDuesCents"
  | "maintenanceCents"
  | "otherCashCents";

export type PayrollRecurringItemFields = {
  kind: PayrollRecurringKind;
  /** The plain name on statements: "Transit allowance", "Group RRSP". */
  name: string;
  /** Earnings: one of the organization's earning codes. */
  earningCodeId?: string;
  /** Deductions: one of the calculator's deduction types. */
  deductionType?: PayrollRecurringDeductionType;
  method: PayrollRecurringMethod;
  amountCents?: number;
  /** Hundredths of a percent: 500 is 5%. */
  percentBps?: number;
  base?: PayrollRecurringBase;
  startDate?: string;
  endDate?: string;
  /** The most ever taken or paid (a loan or an advance). */
  totalCapCents?: number;
  /** The most in a calendar year; resets each January. */
  annualLimitCents?: number;
  minPerPayCents?: number;
  maxPerPayCents?: number;
  /** Already taken or paid before this item was set up (another system, or fixed profile amounts). */
  takenBefore?: { totalCents: number; year?: number; yearCents?: number };
  /** A net-pay deduction required by a court order or a legal demand to pay. */
  courtOrdered?: boolean;
  note?: string;
  paused: boolean;
};

/** One finalized run's amount for an item; a reversal adds the same amount negated. */
export type PayrollRecurringApplicationEntry = {
  calculationId: string;
  payRunId?: string;
  payDate: string;
  amountCents: number;
  reversal?: boolean;
};

export type PayrollRecurringItemRow = PayrollRecurringItemFields & {
  _id: string;
  societyId: string;
  employeeId: string;
  applications?: PayrollRecurringApplicationEntry[];
  createdAtISO?: string;
  version?: number;
};

export type PayrollRecurringStatus = "active" | "paused" | "not_started" | "ended" | "complete";

export const PAYROLL_RECURRING_STATUS_LABELS: Record<PayrollRecurringStatus, string> = {
  active: "Active",
  paused: "Paused",
  not_started: "Not started",
  ended: "Ended",
  complete: "Complete",
};

export const PAYROLL_RECURRING_BASE_LABELS: Record<PayrollRecurringBase, string> = {
  regular: "regular pay",
  gross: "gross earnings",
  net: "net pay after CPP, EI and income tax",
};

/** Short form for "5% of gross $2,400.00". */
export const PAYROLL_RECURRING_BASE_SHORT: Record<PayrollRecurringBase, string> = {
  regular: "regular pay",
  gross: "gross",
  net: "net",
};

/**
 * The calculator's deduction types, with what the calculator already does
 * with each (`reducesTaxableIncome` mirrors shared/payrollDeductions.ts,
 * which subtracts registered plan, union dues and maintenance from taxable
 * income and takes "other" from net pay only). The ledger payable for each
 * is the one shared/functions/payrollCalculationLedger.ts already maps it to.
 */
export const PAYROLL_RECURRING_DEDUCTION_TYPES: Record<
  PayrollRecurringDeductionType,
  { label: string; hint: string; reducesTaxableIncome: boolean; payable: string }
> = {
  registeredPlanCents: {
    label: "Registered pension or RRSP contribution",
    hint: "Lowers income tax on this pay. CPP and EI don't change.",
    reducesTaxableIncome: true,
    payable: "RRSP and pension deductions payable",
  },
  unionDuesCents: {
    label: "Union dues",
    hint: "Lowers income tax on this pay. CPP and EI don't change.",
    reducesTaxableIncome: true,
    payable: "Union dues payable",
  },
  maintenanceCents: {
    label: "Support payments required by a legal document",
    hint: "The calculator lowers income tax for these, as CRA allows for support required by a legal document dated before May 7, 1997. Ask your accountant before using it for a newer order; use a deduction from net pay instead.",
    reducesTaxableIncome: true,
    payable: "Garnishments and support payable",
  },
  otherCashCents: {
    label: "Other deduction from net pay",
    hint: "A loan repayment, an advance, a garnishment or anything else taken after tax. CPP, EI and income tax don't change.",
    reducesTaxableIncome: false,
    payable: "Other employee deductions payable",
  },
};

export const PAYROLL_RECURRING_DEDUCTION_TYPE_KEYS = Object.keys(
  PAYROLL_RECURRING_DEDUCTION_TYPES,
) as PayrollRecurringDeductionType[];

/** Run types that apply recurring items (see the header). */
export const PAYROLL_RECURRING_RUN_TYPES = ["regular", "final", "correction"] as const;
export function payrollRecurringAppliesToRun(runType: string) {
  return (PAYROLL_RECURRING_RUN_TYPES as readonly string[]).includes(runType);
}

/** Bases a percentage may use: never net pay for an earning or for a deduction that lowers tax, because net depends on it. */
export function payrollRecurringBases(
  kind: PayrollRecurringKind,
  deductionType?: PayrollRecurringDeductionType,
): PayrollRecurringBase[] {
  if (kind === "earning") return ["regular", "gross"];
  if (deductionType && !PAYROLL_RECURRING_DEDUCTION_TYPES[deductionType].reducesTaxableIncome)
    return ["regular", "gross", "net"];
  return ["regular", "gross"];
}

/* ------------------------------------------------------------ validation */

const MAX_CENTS = 100_000_000_00;
function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
function text(value: unknown, label: string, max: number) {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value))
    throw new Error(`Enter ${label} (1 to ${max} characters).`);
  return value.trim();
}
function optionalText(value: unknown, label: string, max: number) {
  return value == null || value === "" ? undefined : text(value, label, max);
}
function cents(value: unknown, label: string, { positive = false } = {}) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > MAX_CENTS || (positive && value === 0))
    throw new Error(`${label} must be ${positive ? "more than zero" : "zero or more"}, in whole cents.`);
  return value;
}
function optionalCents(value: unknown, label: string, positive = false) {
  return value == null ? undefined : cents(value, label, { positive });
}
function day(value: unknown, label: string) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value)
    throw new Error(`${label} must be a date.`);
  return value;
}
function optionalDay(value: unknown, label: string) {
  return value == null || value === "" ? undefined : day(value, label);
}

/** Normalize an item before it is saved, keeping only known fields. */
export function cleanPayrollRecurringItem(raw: unknown): PayrollRecurringItemFields {
  if (!isRecord(raw)) throw new Error("Enter the recurring item.");
  const kind = raw.kind === "earning" || raw.kind === "deduction" ? raw.kind : null;
  if (!kind) throw new Error("Choose whether this is an earning or a deduction.");
  const name = text(raw.name, "the name shown on pay statements", 80);
  const method = raw.method === "fixed" || raw.method === "percent" ? raw.method : null;
  if (!method) throw new Error("Choose a fixed amount or a percentage.");
  let earningCodeId: string | undefined, deductionType: PayrollRecurringDeductionType | undefined;
  if (kind === "earning") {
    earningCodeId = text(raw.earningCodeId, "the earning type", 1000);
  } else {
    if (typeof raw.deductionType !== "string" || !PAYROLL_RECURRING_DEDUCTION_TYPE_KEYS.includes(raw.deductionType as PayrollRecurringDeductionType))
      throw new Error("Choose the kind of deduction.");
    deductionType = raw.deductionType as PayrollRecurringDeductionType;
  }
  const fields: PayrollRecurringItemFields = { kind, name, method, paused: raw.paused === true };
  if (earningCodeId) fields.earningCodeId = earningCodeId;
  if (deductionType) fields.deductionType = deductionType;
  if (method === "fixed") {
    fields.amountCents = cents(raw.amountCents, "The amount per pay", { positive: true });
  } else {
    const bps = raw.percentBps;
    if (typeof bps !== "number" || !Number.isSafeInteger(bps) || bps < 1 || bps > 10000)
      throw new Error("Enter a percentage from 0.01% to 100%, with at most two decimals.");
    fields.percentBps = bps;
    const base = raw.base;
    const allowed = payrollRecurringBases(kind, deductionType);
    if (typeof base !== "string" || !allowed.includes(base as PayrollRecurringBase))
      throw new Error(
        kind === "deduction" && deductionType && PAYROLL_RECURRING_DEDUCTION_TYPES[deductionType].reducesTaxableIncome && base === "net"
          ? "A deduction that lowers income tax can't be a percentage of net pay, because net pay depends on it. Use regular pay or gross earnings."
          : `Choose what the percentage is of: ${allowed.map((key) => PAYROLL_RECURRING_BASE_LABELS[key]).join(", ")}.`,
      );
    fields.base = base as PayrollRecurringBase;
    const min = optionalCents(raw.minPerPayCents, "The minimum per pay");
    const max = optionalCents(raw.maxPerPayCents, "The maximum per pay", true);
    if (min !== undefined && max !== undefined && min > max) throw new Error("The minimum per pay can't be more than the maximum.");
    if (min !== undefined) fields.minPerPayCents = min;
    if (max !== undefined) fields.maxPerPayCents = max;
  }
  const startDate = optionalDay(raw.startDate, "The start date"), endDate = optionalDay(raw.endDate, "The end date");
  if (startDate && endDate && endDate < startDate) throw new Error("The end date can't be before the start date.");
  if (startDate) fields.startDate = startDate;
  if (endDate) fields.endDate = endDate;
  const cap = optionalCents(raw.totalCapCents, "The total cap", true);
  const annual = optionalCents(raw.annualLimitCents, "The yearly limit", true);
  if (cap !== undefined) fields.totalCapCents = cap;
  if (annual !== undefined) fields.annualLimitCents = annual;
  if (raw.takenBefore != null) {
    if (!isRecord(raw.takenBefore)) throw new Error("Enter what was already taken before.");
    const totalCents = cents(raw.takenBefore.totalCents ?? 0, "The amount already taken");
    const yearCents = optionalCents(raw.takenBefore.yearCents, "The amount already taken this year");
    const year = raw.takenBefore.year;
    if (yearCents !== undefined && (typeof year !== "number" || !Number.isInteger(year) || year < 2000 || year > 2100))
      throw new Error("Choose the year the amount already taken belongs to.");
    if (yearCents !== undefined && yearCents > totalCents) throw new Error("The amount taken this year can't be more than the total already taken.");
    if (totalCents > 0 || yearCents) fields.takenBefore = { totalCents, ...(yearCents !== undefined ? { year: year as number, yearCents } : {}) };
  }
  if (raw.courtOrdered === true) {
    if (deductionType !== "otherCashCents") throw new Error("Only a deduction from net pay can be marked as court-ordered.");
    fields.courtOrdered = true;
  }
  const note = optionalText(raw.note, "the note", 500);
  if (note) fields.note = note;
  return fields;
}

/* ------------------------------------------------------- taken and status */

export type PayrollRecurringTaken = {
  /** Everything taken or paid so far, including what was taken before the item was set up. */
  totalCents: number;
  /** Taken or paid in the given calendar year. */
  yearCents: number;
  /** Finalized runs (not reversed) that applied it. */
  runs: number;
  lastPayDate?: string;
};

/**
 * What finalized runs have taken under an item. Each finalized run's amount is
 * written to the item when the run is finalized, and the same amount negated
 * when it is reversed, so the sum is the finalized runs that still stand.
 */
export function payrollRecurringTaken(
  item: Pick<PayrollRecurringItemRow, "applications" | "takenBefore">,
  year: number,
  excludeCalculationId?: string,
): PayrollRecurringTaken {
  let total = item.takenBefore?.totalCents ?? 0,
    yearCents = item.takenBefore?.year === year ? (item.takenBefore.yearCents ?? 0) : 0;
  const net = new Map<string, number>();
  let lastPayDate: string | undefined;
  for (const entry of item.applications ?? []) {
    if (excludeCalculationId && entry.calculationId === excludeCalculationId) continue;
    total += entry.amountCents;
    if (Number(entry.payDate.slice(0, 4)) === year) yearCents += entry.amountCents;
    net.set(entry.calculationId, (net.get(entry.calculationId) ?? 0) + entry.amountCents);
    if (!entry.reversal && entry.amountCents > 0 && (!lastPayDate || entry.payDate > lastPayDate)) lastPayDate = entry.payDate;
  }
  const runs = [...net.values()].filter((value) => value !== 0).length;
  return { totalCents: total, yearCents, runs, ...(lastPayDate ? { lastPayDate } : {}) };
}

export function payrollRecurringStatus(
  item: Pick<PayrollRecurringItemFields, "paused" | "startDate" | "endDate" | "totalCapCents">,
  today: string,
  taken: Pick<PayrollRecurringTaken, "totalCents">,
): PayrollRecurringStatus {
  if (item.endDate && item.endDate < today) return "ended";
  if (item.totalCapCents !== undefined && taken.totalCents >= item.totalCapCents) return "complete";
  if (item.paused) return "paused";
  if (item.startDate && item.startDate > today) return "not_started";
  return "active";
}

/** Whether an item is in effect for a pay date (paused and out-of-date items are not). */
export function payrollRecurringInEffect(
  item: Pick<PayrollRecurringItemFields, "paused" | "startDate" | "endDate">,
  payDate: string,
) {
  return !item.paused && (!item.startDate || item.startDate <= payDate) && (!item.endDate || item.endDate >= payDate);
}

/* -------------------------------------------------------------- amounts */

/** Half-up cents of a percentage in hundredths of a percent. */
export function payrollRecurringPercent(baseCents: number, percentBps: number) {
  if (baseCents <= 0) return 0;
  const n = BigInt(baseCents) * BigInt(percentBps);
  return Number((n * 2n + 10000n) / 20000n);
}

export type PayrollRecurringOverride = {
  employeeId: string;
  itemId: string;
  action: "skip" | "amount";
  amountCents?: number;
  reason: string;
};

export type PayrollRecurringLimitReason = "minimum" | "maximum" | "annual" | "cap";

/**
 * The amount an item asks for this run, after its per-pay minimum and
 * maximum and what is left of its yearly limit and total cap. A one-run
 * amount override replaces the calculated amount but still respects the
 * yearly limit and the cap.
 */
export function payrollRecurringSize(input: {
  item: Pick<PayrollRecurringItemFields, "method" | "amountCents" | "percentBps" | "minPerPayCents" | "maxPerPayCents" | "totalCapCents" | "annualLimitCents">;
  baseCents?: number;
  taken: Pick<PayrollRecurringTaken, "totalCents" | "yearCents">;
  overrideCents?: number;
}): { calculatedCents: number; amountCents: number; limitedBy?: PayrollRecurringLimitReason } {
  const { item, taken } = input;
  let calculated = item.method === "fixed" ? (item.amountCents ?? 0) : payrollRecurringPercent(input.baseCents ?? 0, item.percentBps ?? 0);
  let limitedBy: PayrollRecurringLimitReason | undefined;
  if (input.overrideCents !== undefined) calculated = input.overrideCents;
  else if (item.method === "percent") {
    if (item.minPerPayCents !== undefined && calculated < item.minPerPayCents) {
      calculated = item.minPerPayCents;
      limitedBy = "minimum";
    }
    if (item.maxPerPayCents !== undefined && calculated > item.maxPerPayCents) {
      calculated = item.maxPerPayCents;
      limitedBy = "maximum";
    }
  }
  let amount = calculated;
  if (item.annualLimitCents !== undefined) {
    const left = Math.max(0, item.annualLimitCents - taken.yearCents);
    if (amount > left) {
      amount = left;
      limitedBy = "annual";
    }
  }
  if (item.totalCapCents !== undefined) {
    const left = Math.max(0, item.totalCapCents - taken.totalCents);
    if (amount > left) {
      amount = left;
      limitedBy = "cap";
    }
  }
  return { calculatedCents: calculated, amountCents: amount, ...(limitedBy ? { limitedBy } : {}) };
}

/* ---------------------------------------------------- what a run applied */

/** One item as a run applied it: the definition as it was and the computed amount. */
export type PayrollRecurringApplied = {
  itemId: string;
  kind: PayrollRecurringKind;
  name: string;
  /** The item's definition when the run was calculated. */
  definition: PayrollRecurringItemFields;
  /** For earnings: the earning code as it was. */
  earningCode?: { code: string; name: string; paymentKind: string; taxable: boolean; pensionable: boolean; insurable: boolean; cash: boolean };
  /** What a percentage was of, in cents. */
  baseCents?: number;
  /** Before the yearly limit, the cap and the net-pay floor. */
  calculatedCents: number;
  amountCents: number;
  limitedBy?: PayrollRecurringLimitReason | "net";
  /** Net pay could not cover all of it. */
  shortfallCents?: number;
  /** This run reaches the total cap. */
  completes?: boolean;
  /** Taken before this run (total including the amount taken before setup, and this calendar year). */
  takenBeforeCents: number;
  yearBeforeCents: number;
  override?: { action: "skip" | "amount"; amountCents?: number; reason: string };
  /** Why nothing was applied, when nothing was. */
  skipped?: "override" | "annual";
};

/* -------------------------------------------------- deductions and net pay */

export type PayrollRecurringDeductionCandidate = {
  itemId: string;
  name: string;
  type: PayrollRecurringDeductionType;
  courtOrdered: boolean;
  /** Creation order: older first. */
  order: number;
  /** Sizes the item from its base; net-pay percentages get the net after statutory deductions. */
  size: (bases: { regularCents: number; grossCents: number; netCents: number }) => { calculatedCents: number; amountCents: number; limitedBy?: PayrollRecurringLimitReason; baseCents?: number };
};

export type PayrollRecurringProbe = {
  /** Net cash after everything passed in (may be negative while probing). */
  netCashCents: number;
  /** Cash gross less CPP, CPP2, EI and income tax. */
  afterStatutoryCents: number;
};

export type PayrollRecurringDeductionPlan = {
  amounts: Map<string, { calculatedCents: number; wantedCents: number; amountCents: number; limitedBy?: PayrollRecurringLimitReason | "net"; shortfallCents?: number; baseCents?: number }>;
  byType: Partial<Record<PayrollRecurringDeductionType, number>>;
};

const reducesTax = (type: PayrollRecurringDeductionType) => PAYROLL_RECURRING_DEDUCTION_TYPES[type].reducesTaxableIncome;

/** Lowest priority first: the order deductions are reduced in when net pay can't cover them. */
export function payrollRecurringReductionOrder(candidates: readonly PayrollRecurringDeductionCandidate[]) {
  const rank = (c: PayrollRecurringDeductionCandidate) =>
    c.type === "otherCashCents" ? (c.courtOrdered ? 3 : 0) : c.type === "registeredPlanCents" ? 1 : c.type === "unionDuesCents" ? 2 : 4;
  return [...candidates].sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? b.order - a.order : a.order - b.order));
}

/**
 * Size every recurring deduction for one employee's pay, so that net pay
 * never goes below zero. `probe` runs the existing calculation with these
 * extra per-type deduction amounts and reports net pay without refusing a
 * negative one; the caller then runs the real calculation with `byType`.
 */
export function planPayrollRecurringDeductions(input: {
  candidates: readonly PayrollRecurringDeductionCandidate[];
  regularCents: number;
  grossCents: number;
  probe: (byType: Partial<Record<PayrollRecurringDeductionType, number>>) => PayrollRecurringProbe;
}): PayrollRecurringDeductionPlan {
  const pre = input.candidates.filter((c) => reducesTax(c.type)).sort((a, b) => a.order - b.order);
  const post = input.candidates
    .filter((c) => !reducesTax(c.type))
    .sort((a, b) => Number(b.courtOrdered) - Number(a.courtOrdered) || a.order - b.order);
  // Pre-tax sizes don't depend on net pay; work them out once.
  const preSized = new Map(pre.map((c) => [c.itemId, c.size({ regularCents: input.regularCents, grossCents: input.grossCents, netCents: 0 })]));
  const allowed = new Map<string, number>();
  const evaluate = () => {
    const byType: Partial<Record<PayrollRecurringDeductionType, number>> = {};
    const amounts = new Map<string, number>();
    const sized = new Map<string, ReturnType<PayrollRecurringDeductionCandidate["size"]>>();
    for (const c of pre) {
      const size = preSized.get(c.itemId)!;
      const amount = Math.min(size.amountCents, allowed.get(c.itemId) ?? Infinity);
      amounts.set(c.itemId, amount);
      sized.set(c.itemId, size);
      byType[c.type] = (byType[c.type] ?? 0) + amount;
    }
    const before = input.probe(byType);
    let net = before.netCashCents;
    for (const c of post) {
      const size = c.size({ regularCents: input.regularCents, grossCents: input.grossCents, netCents: Math.max(0, before.afterStatutoryCents) });
      const amount = Math.min(size.amountCents, allowed.get(c.itemId) ?? Infinity);
      amounts.set(c.itemId, amount);
      sized.set(c.itemId, size);
      byType[c.type] = (byType[c.type] ?? 0) + amount;
      net -= amount;
    }
    return { byType, amounts, sized, net };
  };
  let state = evaluate();
  const wanted = new Map(state.amounts);
  const firstSized = state.sized;
  if (state.net < 0) {
    for (const c of payrollRecurringReductionOrder(input.candidates)) {
      if (state.net >= 0) break;
      const current = state.amounts.get(c.itemId) ?? 0;
      if (!current) continue;
      if (!reducesTax(c.type)) {
        allowed.set(c.itemId, Math.max(0, current + state.net));
        state = evaluate();
        continue;
      }
      // A deduction that lowers tax: less of it raises tax, so find the most
      // that still leaves net pay at or above zero.
      let lo = 0, hi = current, best = 0;
      while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        allowed.set(c.itemId, mid);
        if (evaluate().net >= 0) {
          best = mid;
          lo = mid + 1;
        } else hi = mid - 1;
      }
      allowed.set(c.itemId, best);
      state = evaluate();
    }
  }
  const amounts: PayrollRecurringDeductionPlan["amounts"] = new Map();
  for (const c of input.candidates) {
    const size = state.sized.get(c.itemId) ?? firstSized.get(c.itemId)!;
    const amount = state.amounts.get(c.itemId) ?? 0, want = wanted.get(c.itemId) ?? 0;
    amounts.set(c.itemId, {
      calculatedCents: size.calculatedCents,
      wantedCents: want,
      amountCents: amount,
      ...(amount < want ? { limitedBy: "net" as const, shortfallCents: want - amount } : size.limitedBy ? { limitedBy: size.limitedBy } : {}),
      ...(size.baseCents !== undefined ? { baseCents: size.baseCents } : {}),
    });
  }
  return { amounts, byType: state.byType };
}

/* -------------------------------------------------------------- overrides */

/** Validate a run's one-run changes to recurring items. */
export function cleanPayrollRecurringOverrides(raw: unknown, employeeIds: readonly string[]): PayrollRecurringOverride[] | undefined {
  if (raw == null) return undefined;
  if (!Array.isArray(raw) || raw.length > 100) throw new Error("Enter at most 100 one-run changes to recurring items.");
  const seen = new Set<string>();
  const rows = raw.map((value): PayrollRecurringOverride => {
    if (!isRecord(value)) throw new Error("Enter the one-run change to a recurring item.");
    const employeeId = text(value.employeeId, "the employee", 1000), itemId = text(value.itemId, "the recurring item", 1000);
    if (!employeeIds.includes(employeeId)) throw new Error("A one-run change to a recurring item must belong to someone paid in this run.");
    const key = `${employeeId}:${itemId}`;
    if (seen.has(key)) throw new Error("Change each recurring item at most once in a run.");
    seen.add(key);
    const action = value.action === "skip" || value.action === "amount" ? value.action : null;
    if (!action) throw new Error("Choose to skip the item or to use another amount this run.");
    const reason = text(value.reason, "the reason for this run's change", 500);
    return action === "amount"
      ? { employeeId, itemId, action, amountCents: cents(value.amountCents, "This run's amount"), reason }
      : { employeeId, itemId, action, reason };
  });
  return rows.length ? rows : undefined;
}

/* -------------------------------------------------------------- wording */

export function payrollRecurringBasisParts(applied: Pick<PayrollRecurringApplied, "definition" | "baseCents" | "override">) {
  const d = applied.definition;
  if (applied.override?.action === "amount") return { kind: "override" as const };
  if (d.method === "fixed") return { kind: "fixed" as const, amountCents: d.amountCents ?? 0 };
  return { kind: "percent" as const, percent: (d.percentBps ?? 0) / 100, base: d.base ?? "gross", baseCents: applied.baseCents ?? 0 };
}

/** "5%" from 500. */
export function payrollRecurringPercentLabel(percentBps: number) {
  return `${(percentBps / 100).toLocaleString("en-CA", { maximumFractionDigits: 2 })}%`;
}

/** Plain sentences for a run's recurring item that was limited, reduced or skipped. */
export function payrollRecurringWarnings(employeeName: string, applied: readonly PayrollRecurringApplied[], money: (cents: number) => string) {
  const warnings: string[] = [];
  for (const row of applied) {
    if (row.limitedBy === "net" && row.shortfallCents) {
      warnings.push(
        `${employeeName}: ${row.name} took ${money(row.amountCents)} of ${money(row.amountCents + row.shortfallCents)}, because net pay can't go below zero. ${money(row.shortfallCents)} was not taken this pay${row.definition.courtOrdered || row.definition.deductionType === "maintenanceCents" ? "; it is court-ordered, so tell the court or agency about the shortfall" : ""}.`,
      );
    }
  }
  return warnings;
}
