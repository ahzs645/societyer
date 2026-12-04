/**
 * Saves a period timesheet in one transaction: each entry becomes (or
 * updates) the employee's work-day record for that date through the same
 * checks as the one-day form (saveWorkDayPortable), keeping any detail the
 * day already had (rest premium, vacation, notes). Days already in a
 * finalized calculation are refused there, so the whole save is refused.
 */
import type { PortableMutationCtx } from "../portable/ctx";
import type { WorkDayFields } from "../payrollCalculation";
import { TIMESHEET_MAX_ENTRIES, workDayKind, type TimesheetDayKind } from "../payrollTimesheet";
import { payrollWrite, saveWorkDayPortable } from "./payrollCalculationData";

type Row = Record<string, any> & { _id: string };

const WORK_DAY_KEYS = [
  "date", "minutes", "holiday", "sickLeave", "restPremiumMinutes", "paidVacationMinutes", "salaryVacationSourceReference", "vacationRequestId",
  "salaryIncludedHolidayCents", "salaryIncludedSickCents", "insurablePaidLeaveMinutes", "historicalNonOvertimeWagesCents", "workedOrEarned", "notes",
] as const;

function workDayFields(row: Row): WorkDayFields {
  const fields: Record<string, unknown> = {};
  for (const key of WORK_DAY_KEYS) if (row[key] !== undefined) fields[key] = row[key];
  return fields as WorkDayFields;
}

export async function saveTimesheetPortable(
  ctx: PortableMutationCtx,
  args: { societyId: string; entries: Array<{ employeeId: string; date: string; minutes: number; kind: TimesheetDayKind }> },
) {
  await payrollWrite(ctx, args.societyId);
  if (!Array.isArray(args.entries) || args.entries.length > TIMESHEET_MAX_ENTRIES) throw new Error(`Save at most ${TIMESHEET_MAX_ENTRIES} days at a time.`);
  const keys = new Set<string>();
  let saved = 0, unchanged = 0;
  for (const entry of args.entries) {
    const key = `${entry.employeeId}:${entry.date}`;
    if (keys.has(key)) throw new Error("Each person and day can appear only once.");
    keys.add(key);
    if (!["work", "holiday", "sick_paid", "sick_unpaid"].includes(entry.kind)) throw new Error("Choose worked, statutory holiday or a sick day.");
    const existing = await ctx.db
      .query<Row>("payrollWorkDays")
      .withIndex("by_society_employee_date", (q) => q.eq("societyId", args.societyId).eq("employeeId", entry.employeeId).eq("date", entry.date))
      .first();
    if (existing && existing.minutes === entry.minutes && workDayKind({ holiday: existing.holiday, sickLeave: existing.sickLeave }) === entry.kind) {
      unchanged += 1;
      continue;
    }
    if (!existing && entry.minutes === 0 && entry.kind === "work") {
      unchanged += 1;
      continue;
    }
    if (existing?.postedCalculationId)
      throw new Error(`Hours on ${entry.date} are already in a finalized pay run, so nothing was saved. Correct that pay run instead, or leave the day as it was.`);
    const before = existing ? workDayFields(existing) : ({} as Partial<WorkDayFields>);
    const fields: WorkDayFields = {
      ...before,
      date: entry.date,
      minutes: entry.minutes,
      holiday: entry.kind === "holiday" ? true : undefined,
      sickLeave: entry.kind === "sick_paid" ? "paid" : entry.kind === "sick_unpaid" ? "unpaid" : undefined,
      workedOrEarned: entry.minutes > 0 || (before.minutes === 0 && before.workedOrEarned === true),
    };
    if (fields.restPremiumMinutes !== undefined && fields.restPremiumMinutes > fields.minutes) fields.restPremiumMinutes = fields.minutes;
    await saveWorkDayPortable(ctx, { societyId: args.societyId, id: existing?._id, employeeId: entry.employeeId, fields });
    saved += 1;
  }
  return { saved, unchanged };
}
