/**
 * PORTABLE FUNCTIONS: recurring earnings and deductions on an employee's
 * payroll profile (shared/payrollRecurring.ts has the rules and the order
 * they apply in).
 *
 * recurringItems: an employee's items with status and amount taken to date.
 * saveRecurringItem / changeRecurringItem (pause, resume, end) /
 * removeRecurringItem (only one never applied): payroll writers only.
 *
 * Finalizing a run records what it applied to each item; reversing the run
 * records the same amounts negated (record/reverseRecurringApplications,
 * called from shared/functions/payrollCalculationLifecycle.ts).
 */
import type { PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import type { PayrollCalculationPreview } from "../payrollCalculation";
import {
  cleanPayrollRecurringItem,
  payrollRecurringStatus,
  payrollRecurringTaken,
  type PayrollRecurringApplicationEntry,
  type PayrollRecurringItemFields,
  type PayrollRecurringItemRow,
  type PayrollRecurringStatus,
} from "../payrollRecurring";
import { payrollDate } from "../payrollCalculationValidation";
import { getOwned } from "./access";
import {
  payrollActor,
  payrollBounded,
  payrollOrganization,
  payrollRead,
  payrollWrite,
  type PayrollRow,
} from "./payrollCalculationData";
import { recurringDefinition } from "./payrollRecurringRun";

const TABLE = "payrollRecurringItems";
const PER_EMPLOYEE = 50;
const PER_WORKSPACE = 500;
/** About ten years of weekly pay, with room for reversals. */
const APPLICATION_LIMIT = 1200;

export type PayrollRecurringItemView = {
  _id: string;
  employeeId: string;
  fields: PayrollRecurringItemFields;
  status: PayrollRecurringStatus;
  /** Calendar year of "this year" amounts (the organization's today). */
  year: number;
  takenCents: number;
  takenThisYearCents: number;
  /** Left under the total cap, when there is one. */
  remainingCents?: number;
  /** Finalized runs that applied it and still stand. */
  runs: number;
  lastPayDate?: string;
  earningCode?: { code: string; name: string; active: boolean; taxable: boolean; pensionable: boolean; insurable: boolean; cash: boolean };
  /** Never applied by a finalized run, so it can be deleted. */
  canDelete: boolean;
  version: number;
};

async function employeeItems(ctx: PortableQueryCtx, societyId: string, employeeId: string) {
  return (await payrollBounded(
    ctx.db.query<PayrollRow>(TABLE).withIndex("by_society_employee", (q) => q.eq("societyId", societyId).eq("employeeId", employeeId)),
    PER_EMPLOYEE,
    "Recurring earnings and deductions for one employee",
  )) as unknown as PayrollRecurringItemRow[];
}

/** An employee's recurring items (or the whole workspace's), with status and taken to date. */
export async function recurringItemsPortable(ctx: PortableQueryCtx, args: { societyId: string; employeeId?: string }) {
  await payrollRead(ctx, args.societyId);
  if (args.employeeId) await getOwned(ctx, "employees", args.employeeId, args.societyId);
  const { today } = await payrollOrganization(ctx, args.societyId);
  const year = Number(today.slice(0, 4));
  const rows = args.employeeId
    ? await employeeItems(ctx, args.societyId, args.employeeId)
    : ((await payrollBounded(
        ctx.db.query<PayrollRow>(TABLE).withIndex("by_society", (q) => q.eq("societyId", args.societyId)),
        PER_WORKSPACE,
        "Recurring earnings and deductions",
      )) as unknown as PayrollRecurringItemRow[]);
  const codes = new Map<string, PayrollRow | null>();
  const items: PayrollRecurringItemView[] = [];
  for (const row of rows.sort((a, b) => `${a.createdAtISO ?? ""}|${a._id}`.localeCompare(`${b.createdAtISO ?? ""}|${b._id}`))) {
    const taken = payrollRecurringTaken(row, year);
    let code: PayrollRow | null | undefined;
    if (row.earningCodeId) {
      code = codes.get(row.earningCodeId);
      if (code === undefined) {
        const found = await ctx.db.get<PayrollRow>(row.earningCodeId, "payrollEarningCodes");
        code = found && found.societyId === args.societyId ? found : null;
        codes.set(row.earningCodeId, code);
      }
    }
    items.push({
      _id: row._id,
      employeeId: row.employeeId,
      fields: recurringDefinition(row),
      status: payrollRecurringStatus(row, today, taken),
      year,
      takenCents: taken.totalCents,
      takenThisYearCents: taken.yearCents,
      ...(row.totalCapCents !== undefined ? { remainingCents: Math.max(0, row.totalCapCents - taken.totalCents) } : {}),
      runs: taken.runs,
      ...(taken.lastPayDate ? { lastPayDate: taken.lastPayDate } : {}),
      ...(code
        ? {
            earningCode: {
              code: String(code.code),
              name: String(code.name),
              active: Boolean(code.active),
              taxable: Boolean(code.classifications?.taxable),
              pensionable: Boolean(code.classifications?.pensionable),
              insurable: Boolean(code.classifications?.insurable),
              cash: Boolean(code.classifications?.cash),
            },
          }
        : {}),
      canDelete: !(row.applications?.length),
      version: row.version ?? 1,
    });
  }
  return { today, year, items };
}

/** Add or change a recurring item. Its type can't change once a finalized run has applied it. */
export async function saveRecurringItemPortable(
  ctx: PortableMutationCtx,
  args: { societyId: string; id?: string; employeeId: string; fields: PayrollRecurringItemFields },
) {
  await payrollWrite(ctx, args.societyId);
  await getOwned(ctx, "employees", args.employeeId, args.societyId);
  const fields = cleanPayrollRecurringItem(args.fields);
  if (fields.earningCodeId) {
    const code = await getOwned<PayrollRow>(ctx, "payrollEarningCodes", fields.earningCodeId, args.societyId);
    if (!code.active) throw new Error("Choose an active earning type.");
    if (code.paymentKind === "vacation") throw new Error("Vacation pay can't be a recurring earning. Use the vacation payout controls on the run.");
  }
  const old = args.id ? ((await getOwned<PayrollRow>(ctx, TABLE, args.id, args.societyId)) as unknown as PayrollRecurringItemRow) : null;
  if (old && old.employeeId !== args.employeeId) throw new Error("A recurring item can't be moved to another employee.");
  if (old?.applications?.length && (old.kind !== fields.kind || old.deductionType !== fields.deductionType || old.earningCodeId !== fields.earningCodeId))
    throw new Error("Pay runs have already used this item, so its type can't change. End it and add a new item instead.");
  if (!old && (await employeeItems(ctx, args.societyId, args.employeeId)).length >= PER_EMPLOYEE)
    throw new Error(`An employee can have at most ${PER_EMPLOYEE} recurring items. End or delete one first.`);
  const at = new Date().toISOString(), actor = await payrollActor(ctx, args.societyId);
  const record = {
    ...fields,
    societyId: args.societyId,
    employeeId: args.employeeId,
    ...(old?.applications ? { applications: old.applications } : {}),
    createdByUserId: (old as PayrollRow | null)?.createdByUserId ?? actor,
    createdAtISO: old?.createdAtISO ?? at,
    updatedByUserId: actor,
    updatedAtISO: at,
    version: (old?.version ?? 0) + 1,
  };
  if (old) {
    await ctx.db.replace(old._id, record);
    return old._id;
  }
  return ctx.db.insert(TABLE, record);
}

/** Pause, resume or end a recurring item. Ending sets its end date (today unless given). */
export async function changeRecurringItemPortable(
  ctx: PortableMutationCtx,
  args: { societyId: string; id: string; action: "pause" | "resume" | "end"; endDate?: string },
) {
  await payrollWrite(ctx, args.societyId);
  const row = (await getOwned<PayrollRow>(ctx, TABLE, args.id, args.societyId)) as unknown as PayrollRecurringItemRow;
  const at = new Date().toISOString(), actor = await payrollActor(ctx, args.societyId);
  const patch: Record<string, unknown> = { updatedAtISO: at, updatedByUserId: actor, version: (row.version ?? 0) + 1 };
  if (args.action === "pause") patch.paused = true;
  else if (args.action === "resume") patch.paused = false;
  else if (args.action === "end") {
    const endDate = args.endDate ? payrollDate(args.endDate, "End date") : (await payrollOrganization(ctx, args.societyId)).today;
    if (row.startDate && endDate < row.startDate) throw new Error("The end date can't be before the start date.");
    patch.endDate = endDate;
  } else throw new Error("Choose to pause, resume or end the item.");
  await ctx.db.patch(row._id, patch);
  return row._id;
}

/** Delete an item no finalized run has used. One that has been used is ended instead, so its history stays. */
export async function removeRecurringItemPortable(ctx: PortableMutationCtx, args: { societyId: string; id: string }) {
  await payrollWrite(ctx, args.societyId);
  const row = (await getOwned<PayrollRow>(ctx, TABLE, args.id, args.societyId)) as unknown as PayrollRecurringItemRow;
  if (row.applications?.length) throw new Error("Pay runs have already used this item, so it can't be deleted. End it instead.");
  await ctx.db.delete(row._id);
  return null;
}

/** On finalization: write what the run applied to each item (same transaction as the pay run). */
export async function recordRecurringApplications(
  ctx: PortableMutationCtx,
  societyId: string,
  row: PayrollRow,
  result: PayrollCalculationPreview,
  payRunId: string,
) {
  for (const employee of result.employees)
    for (const applied of employee.recurring ?? []) {
      if (applied.amountCents <= 0) continue;
      const item = (await getOwned<PayrollRow>(ctx, TABLE, applied.itemId, societyId)) as unknown as PayrollRecurringItemRow;
      if (item.employeeId !== employee.employeeId) throw new Error("A recurring item belongs to another employee.");
      const applications = item.applications ?? [];
      if (applications.some((entry) => entry.calculationId === row._id && !entry.reversal)) continue;
      if (applications.length >= APPLICATION_LIMIT)
        throw new Error(`${applied.name} has been applied ${APPLICATION_LIMIT} times. End it and add a new item to keep going.`);
      const entry: PayrollRecurringApplicationEntry = { calculationId: row._id, payRunId, payDate: String(row.payDate), amountCents: applied.amountCents };
      await ctx.db.patch(item._id, { applications: [...applications, entry] });
    }
}

/** On reversal: the same amounts negated, dated with the original pay date so the year's total nets out. */
export async function reverseRecurringApplications(
  ctx: PortableMutationCtx,
  societyId: string,
  row: PayrollRow,
  result: PayrollCalculationPreview,
  reversalPayRunId: string,
) {
  for (const employee of result.employees)
    for (const applied of employee.recurring ?? []) {
      if (applied.amountCents <= 0) continue;
      const item = await ctx.db.get<PayrollRow>(applied.itemId, TABLE);
      // An applied item can't be deleted; if it's gone, the run's own snapshot is still reversed.
      if (!item || item.societyId !== societyId) continue;
      const applications = (item.applications ?? []) as PayrollRecurringApplicationEntry[];
      const original = applications.filter((entry) => entry.calculationId === row._id && !entry.reversal).reduce((a, entry) => a + entry.amountCents, 0);
      const reversed = applications.filter((entry) => entry.calculationId === row._id && entry.reversal).reduce((a, entry) => a + entry.amountCents, 0);
      if (!original || original + reversed === 0) continue;
      const entry: PayrollRecurringApplicationEntry = { calculationId: row._id, payRunId: reversalPayRunId, payDate: String(row.payDate), amountCents: -applied.amountCents, reversal: true };
      await ctx.db.patch(item._id, { applications: [...applications, entry] });
    }
}
