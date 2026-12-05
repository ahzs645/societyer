/**
 * Recurring earnings and deductions inside a payroll calculation
 * (shared/functions/payrollCalculationAdapter.ts). The order they apply in,
 * and which run types use them, are in shared/payrollRecurring.ts.
 *
 * Earnings become classified earning lines (`id: "recurring:<item>"`) using
 * the earning code's own classifications; deductions add to the existing
 * calculator's per-pay deduction inputs. No other calculation is made here.
 */
import type { PortableQueryCtx } from "../portable/ctx";
import type { CalculationInput } from "../payrollCalculation";
import type { BcEarningsResult, ClassifiedEarning } from "../payrollEarnings";
import type { PayrollDeductionInput, PayrollDeductionResult } from "../payrollDeductions";
import {
  payrollRecurringAppliesToRun,
  payrollRecurringInEffect,
  payrollRecurringSize,
  payrollRecurringTaken,
  planPayrollRecurringDeductions,
  type PayrollRecurringApplied,
  type PayrollRecurringDeductionCandidate,
  type PayrollRecurringDeductionType,
  type PayrollRecurringItemFields,
  type PayrollRecurringItemRow,
  type PayrollRecurringOverride,
} from "../payrollRecurring";
import { getOwned } from "./access";
import { payrollBounded, type PayrollRow } from "./payrollCalculationData";

export const RECURRING_LINE_PREFIX = "recurring:";
const ITEM_LIMIT = 50;

/** The definition fields only (no ids, audit stamps or applications), as kept in a run's snapshot. */
export function recurringDefinition(row: PayrollRecurringItemRow): PayrollRecurringItemFields {
  const fields: PayrollRecurringItemFields = { kind: row.kind, name: row.name, method: row.method, paused: row.paused };
  for (const key of ["earningCodeId", "deductionType", "amountCents", "percentBps", "base", "startDate", "endDate", "totalCapCents", "annualLimitCents", "minPerPayCents", "maxPerPayCents", "takenBefore", "courtOrdered", "note"] as const) {
    if (row[key] !== undefined) (fields as Record<string, unknown>)[key] = structuredClone(row[key]);
  }
  return fields;
}

const creation = (row: PayrollRecurringItemRow) => `${row.createdAtISO ?? ""}|${row._id}`;

export type EmployeeRecurring = {
  /** In effect on the pay date, oldest first. */
  items: PayrollRecurringItemRow[];
  overrides: PayrollRecurringOverride[];
  applied: PayrollRecurringApplied[];
  blockers: string[];
  /** What the fingerprint records; empty when nothing recurring touches this employee. */
  source: unknown[];
  year: number;
  excludeCalculationId?: string;
};

/** Load the employee's recurring items for a run. Bonus and off-cycle runs load none. */
export async function loadEmployeeRecurring(
  ctx: PortableQueryCtx,
  args: { societyId: string; employeeId: string; input: CalculationInput; year: number; excludeCalculationId?: string },
): Promise<EmployeeRecurring> {
  const overrides = args.input.recurringOverrides?.filter((row) => row.employeeId === args.employeeId) ?? [];
  const state: EmployeeRecurring = { items: [], overrides, applied: [], blockers: [], source: [], year: args.year, excludeCalculationId: args.excludeCalculationId };
  if (!payrollRecurringAppliesToRun(args.input.runType)) {
    if (overrides.length)
      state.blockers.push("Recurring earnings and deductions aren't applied to bonus or off-cycle runs, so there is nothing to skip or change. Remove the one-run change.");
    return state;
  }
  const rows = (await payrollBounded(
    ctx.db
      .query<PayrollRow>("payrollRecurringItems")
      .withIndex("by_society_employee", (q) => q.eq("societyId", args.societyId).eq("employeeId", args.employeeId)),
    ITEM_LIMIT,
    "Recurring earnings and deductions",
  )) as unknown as PayrollRecurringItemRow[];
  for (const override of overrides)
    if (!rows.some((row) => row._id === override.itemId))
      state.blockers.push("A one-run change refers to a recurring item this employee doesn't have. Remove the change and preview again.");
  state.items = rows.filter((row) => payrollRecurringInEffect(row, args.input.payDate)).sort((a, b) => creation(a).localeCompare(creation(b)));
  if (state.items.length || overrides.length)
    state.source.push({
      employeeId: args.employeeId,
      recurringItems: state.items.map((row) => ({ _id: row._id, version: row.version, definition: recurringDefinition(row), applications: row.applications ?? [] })),
      recurringOverrides: overrides,
    });
  return state;
}

function takenFor(state: EmployeeRecurring, item: PayrollRecurringItemRow) {
  return payrollRecurringTaken(item, state.year, state.excludeCalculationId);
}
function complete(item: PayrollRecurringItemRow, taken: { totalCents: number }) {
  return item.totalCapCents !== undefined && taken.totalCents >= item.totalCapCents;
}

/**
 * Earning lines for the run. Fixed amounts come back at once; percentage
 * items wait for `percentEarningLines`, which needs the calculated earnings.
 */
export async function recurringEarningLines(
  ctx: PortableQueryCtx,
  societyId: string,
  state: EmployeeRecurring,
  input: CalculationInput,
  phase: "fixed" | "percent",
  bases?: { regularCents: number; grossCents: number },
): Promise<{ lines: ClassifiedEarning[]; source: unknown[] }> {
  const lines: ClassifiedEarning[] = [], source: unknown[] = [];
  for (const item of state.items) {
    if (item.kind !== "earning" || (phase === "fixed") !== (item.method === "fixed")) continue;
    const taken = takenFor(state, item);
    if (complete(item, taken)) continue;
    const code = await getOwned<PayrollRow>(ctx, "payrollEarningCodes", item.earningCodeId!, societyId);
    source.push({ recurringCode: code });
    if (!code.active) state.blockers.push(`${item.name}: its earning type ${code.code} is inactive. Choose an active earning type or pause the item.`);
    if (code.paymentKind === "vacation") state.blockers.push(`${item.name}: vacation pay can't be a recurring earning. Use the vacation payout controls.`);
    const override = state.overrides.find((row) => row.itemId === item._id);
    const baseCents = item.method === "percent" ? (item.base === "regular" ? bases?.regularCents ?? 0 : bases?.grossCents ?? 0) : undefined;
    const size = override?.action === "skip"
      ? { calculatedCents: 0, amountCents: 0 }
      : payrollRecurringSize({ item, baseCents, taken, overrideCents: override?.action === "amount" ? override.amountCents : undefined });
    state.applied.push(appliedRow(item, taken, size, override, baseCents, {
      code: String(code.code), name: String(code.name), paymentKind: String(code.paymentKind),
      taxable: Boolean(code.classifications?.taxable), pensionable: Boolean(code.classifications?.pensionable),
      insurable: Boolean(code.classifications?.insurable), cash: Boolean(code.classifications?.cash),
    }));
    if (size.amountCents > 0)
      lines.push({
        id: `${RECURRING_LINE_PREFIX}${item._id}`,
        date: input.periodEnd,
        code: code.code,
        label: item.name,
        amountCents: size.amountCents,
        kind: code.paymentKind === "other" ? "regular" : code.paymentKind,
        ...code.classifications,
        classificationEvidence: code.classificationEvidence,
      });
  }
  return { lines, source };
}

function appliedRow(
  item: PayrollRecurringItemRow,
  taken: { totalCents: number; yearCents: number },
  size: { calculatedCents: number; amountCents: number; limitedBy?: PayrollRecurringApplied["limitedBy"]; shortfallCents?: number },
  override: PayrollRecurringOverride | undefined,
  baseCents: number | undefined,
  earningCode?: PayrollRecurringApplied["earningCode"],
): PayrollRecurringApplied {
  return {
    itemId: item._id,
    kind: item.kind,
    name: item.name,
    definition: recurringDefinition(item),
    ...(earningCode ? { earningCode } : {}),
    ...(baseCents !== undefined ? { baseCents } : {}),
    calculatedCents: size.calculatedCents,
    amountCents: size.amountCents,
    ...(size.limitedBy ? { limitedBy: size.limitedBy } : {}),
    ...(size.shortfallCents ? { shortfallCents: size.shortfallCents } : {}),
    ...(item.totalCapCents !== undefined && taken.totalCents + size.amountCents >= item.totalCapCents && size.amountCents > 0 ? { completes: true } : {}),
    takenBeforeCents: taken.totalCents,
    yearBeforeCents: taken.yearCents,
    ...(override ? { override: { action: override.action, ...(override.amountCents !== undefined ? { amountCents: override.amountCents } : {}), reason: override.reason } } : {}),
    ...(override?.action === "skip" ? { skipped: "override" as const } : size.amountCents === 0 && size.limitedBy === "annual" ? { skipped: "annual" as const } : {}),
  };
}

/** Regular pay: the engine's straight-time wages and salary, without hand-entered or recurring earnings. */
export function recurringRegularPayCents(earnings: BcEarningsResult, handAdjustments: readonly ClassifiedEarning[]) {
  const engine = earnings.lines.filter((line) => line.kind === "regular" && !line.id?.startsWith(RECURRING_LINE_PREFIX)).reduce((a, line) => a + line.amountCents, 0);
  const hand = handAdjustments.filter((line) => line.kind === "regular").reduce((a, line) => a + line.amountCents, 0);
  return Math.max(0, engine - hand);
}

export function hasRecurringDeductions(state: EmployeeRecurring) {
  return state.items.some((item) => item.kind === "deduction");
}

/**
 * Run the existing deduction calculation with the employee's recurring
 * deductions added to its per-pay inputs, sized so that net pay never goes
 * below zero. With no recurring deductions this is the plain calculation.
 */
export function calculateWithRecurringDeductions(
  state: EmployeeRecurring,
  input: PayrollDeductionInput,
  calculate: (input: PayrollDeductionInput, probe: boolean) => PayrollDeductionResult,
  bases: { regularCents: number; grossCents: number },
): PayrollDeductionResult {
  const items = state.items.filter((item) => item.kind === "deduction");
  if (!items.length) return calculate(input, false);
  const candidates: PayrollRecurringDeductionCandidate[] = [];
  const skipped: Array<[PayrollRecurringItemRow, ReturnType<typeof takenFor>, PayrollRecurringOverride]> = [];
  items.forEach((item, order) => {
    const taken = takenFor(state, item);
    if (complete(item, taken)) return;
    const override = state.overrides.find((row) => row.itemId === item._id);
    if (override?.action === "skip") {
      skipped.push([item, taken, override]);
      return;
    }
    candidates.push({
      itemId: item._id,
      name: item.name,
      type: item.deductionType!,
      courtOrdered: Boolean(item.courtOrdered),
      order,
      size: (values) => {
        const baseCents = item.method === "percent" ? (item.base === "regular" ? values.regularCents : item.base === "net" ? values.netCents : values.grossCents) : undefined;
        return { ...payrollRecurringSize({ item, baseCents, taken, overrideCents: override?.action === "amount" ? override.amountCents : undefined }), ...(baseCents !== undefined ? { baseCents } : {}) };
      },
    });
  });
  const base = input.deductions ?? {};
  const withExtra = (extra: Partial<Record<PayrollRecurringDeductionType, number>>): PayrollDeductionInput => {
    if (!Object.values(extra).some((value) => value)) return input;
    const deductions = { ...base };
    for (const [key, value] of Object.entries(extra) as Array<[PayrollRecurringDeductionType, number]>)
      if (value) deductions[key] = (deductions[key] ?? 0) + value;
    return { ...input, deductions };
  };
  const plan = planPayrollRecurringDeductions({
    candidates,
    regularCents: bases.regularCents,
    grossCents: bases.grossCents,
    probe: (extra) => {
      const result = calculate(withExtra(extra), true);
      return {
        netCashCents: result.netCashCents,
        afterStatutoryCents: result.cashGrossCents - result.cppEmployeeCents - result.cpp2EmployeeCents - result.eiEmployeeCents - result.incomeTaxCents,
      };
    },
  });
  for (const [item, taken, override] of skipped) state.applied.push(appliedRow(item, taken, { calculatedCents: 0, amountCents: 0 }, override, undefined));
  for (const candidate of candidates) {
    const item = items.find((row) => row._id === candidate.itemId)!;
    const sized = plan.amounts.get(candidate.itemId)!;
    state.applied.push(appliedRow(item, takenFor(state, item), sized, state.overrides.find((row) => row.itemId === item._id), sized.baseCents));
  }
  // Keep the profile's order in the snapshot: earnings, then deductions, oldest first.
  const order = new Map(state.items.map((item, index) => [item._id, index]));
  state.applied.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "earning" ? -1 : 1) || (order.get(a.itemId)! - order.get(b.itemId)!));
  return calculate(withExtra(plan.byType), false);
}

/** "$1,234.56" for warnings kept in a run's snapshot. */
export function recurringMoney(cents: number) {
  const sign = cents < 0 ? "-" : "";
  return `${sign}$${(Math.abs(cents) / 100).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Year to date for each applied item, this run included. */
export function recurringYearToDate(applied: readonly PayrollRecurringApplied[]) {
  return new Map(applied.map((row) => [row.itemId, row.yearBeforeCents + row.amountCents]));
}
