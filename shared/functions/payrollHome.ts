/**
 * The payroll home summary: the next pay date and its period, and the to-do
 * counts that need the native payroll records (drafts the viewer can approve,
 * drafts they prepared that wait for someone else to approve, approved runs
 * not finalized, employees without a confirmed TD1). The approval split
 * follows the preparer rule in payrollSignoff.ts. Runs not in the books are
 * counted on the page from payroll:ledgerStatus, as the pay runs list does. Every read is by index and capped;
 * remittances and the cost chart come from the payroll register query the
 * page already loads.
 */
import type { PortableQueryCtx } from "../portable/ctx";
import { requirePermissionPortable } from "./permissions";
import { payrollOrganization, type PayrollRow } from "./payrollCalculationData";
import { generatePaySchedule, type PayScheduleSettings } from "../payrollPaySchedule";
import type { PayrollFrequency } from "../payrollCalculation";
import { requireSocietyMembership } from "./access";
import { canApprovePayrollRole, payrollApprovers, payrollPreparer, payrollSelfApprovalAllowed } from "./payrollSignoff";

type Row = Record<string, any> & { _id: string };

export type PayrollHomeTodo = { count: number; latestId: string | null; latestPayDate: string | null };
export type PayrollHomeSummary = {
  today: string;
  nextPay: { payDate: string; periodStart: string | null; periodEnd: string | null; frequency: PayrollFrequency } | null;
  previousPayDate: string | null;
  /** No employer year saved for this or next year. */
  scheduleMissing: boolean;
  /** Null when the person can't read employee payroll records. */
  calculations: {
    /** Drafts the person looking may approve. */
    drafts: PayrollHomeTodo;
    /** Drafts waiting for someone else: ones they prepared while another person can approve, or any draft when they can't approve payroll. */
    awaitingOthers: PayrollHomeTodo;
    approved: PayrollHomeTodo;
    complete: boolean;
  } | null;
  td1: { count: number; names: string[]; complete: boolean } | null;
};

const CALCULATION_PAGE = 150;
const PEOPLE_LIMIT = 500;

async function canReadEmployees(ctx: PortableQueryCtx, societyId: string) {
  try {
    await requirePermissionPortable(ctx, societyId, "employees:read");
    return true;
  } catch (error) {
    if (error instanceof Error && /^(?:Permission|Service scope) [a-zA-Z]+:[a-z]+ required\.$/.test(error.message)) return false;
    throw error;
  }
}

function todo(rows: Row[]): PayrollHomeTodo {
  const latest = [...rows].sort((a, b) => String(b.payDate).localeCompare(String(a.payDate)))[0];
  return { count: rows.length, latestId: latest ? String(latest._id) : null, latestPayDate: latest ? String(latest.payDate) : null };
}

/** Pay dates (with their periods when the schedule was generated) from employer years. */
export function payrollHomePayDates(employers: ReadonlyArray<{ year: number; payFrequency: PayrollFrequency; payDates: string[]; paySchedule?: PayScheduleSettings }>) {
  const dates: Array<{ payDate: string; periodStart: string | null; periodEnd: string | null; frequency: PayrollFrequency }> = [];
  for (const employer of employers) {
    if (employer.paySchedule) {
      try {
        for (const period of generatePaySchedule(employer.payFrequency, employer.paySchedule, employer.year)) dates.push({ payDate: period.payDate, periodStart: period.periodStart, periodEnd: period.periodEnd, frequency: employer.payFrequency });
        continue;
      } catch {
        // A schedule that no longer validates falls back to the saved dates.
      }
    }
    for (const payDate of employer.payDates) dates.push({ payDate, periodStart: null, periodEnd: null, frequency: employer.payFrequency });
  }
  return dates.sort((a, b) => a.payDate.localeCompare(b.payDate));
}

/**
 * Calculated pay runs to act on: drafts the person looking may approve,
 * drafts waiting for someone else, and approved runs not finalized. One
 * bounded page of this and last year's runs. Shared with the finance
 * "Needs you" card so both say the same. The caller checks employees:read.
 */
export async function payrollCalculationTodos(ctx: PortableQueryCtx, societyId: string, year: number): Promise<NonNullable<PayrollHomeSummary["calculations"]>> {
  const page = await ctx.db
    .query<PayrollRow>("payrollCalculations")
    .withIndex("by_society_pay_date", (q) => q.eq("societyId", societyId).gte("payDate", `${year - 1}-01-01`))
    .order("desc")
    .paginate({ numItems: CALCULATION_PAGE, cursor: null, maximumBytesRead: 4_000_000 });
  const calculations = page.page;
  const drafts = calculations.filter((row) => row.status === "draft");
  // The same rule approve enforces: the preparer waits for another approver
  // unless nobody else can approve or the workspace lets preparers approve.
  const viewer = drafts.length ? await requireSocietyMembership(ctx, societyId) : null;
  const viewerId = viewer ? String(viewer._id) : "";
  const viewerApproves = viewer ? canApprovePayrollRole(viewer.role) : false;
  const otherApprovers = viewer ? (await payrollApprovers(ctx, societyId)).filter((user) => String(user._id) !== viewerId).length : 0;
  const selfApproval = otherApprovers > 0 && (await payrollSelfApprovalAllowed(ctx, societyId));
  const waitsForOthers = (row: PayrollRow) => !viewerApproves || (String(payrollPreparer(row).userId ?? "") === viewerId && otherApprovers > 0 && !selfApproval);
  return {
    drafts: todo(drafts.filter((row) => !waitsForOthers(row))),
    awaitingOthers: todo(drafts.filter(waitsForOthers)),
    approved: todo(calculations.filter((row) => row.status === "approved")),
    complete: page.isDone,
  };
}

export async function payrollHomePortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }): Promise<PayrollHomeSummary> {
  await requirePermissionPortable(ctx, societyId, "financials:read");
  const { today } = await payrollOrganization(ctx, societyId);
  const year = Number(today.slice(0, 4));
  const employers = (
    await Promise.all(
      [year - 1, year, year + 1].map((candidate) =>
        ctx.db.query<Row>("payrollEmployerProfiles").withIndex("by_society_year", (q) => q.eq("societyId", societyId).eq("year", candidate)).first(),
      ),
    )
  ).filter((row): row is Row => Boolean(row));
  const dates = payrollHomePayDates(employers.map((row) => ({ year: Number(row.year), payFrequency: row.payFrequency, payDates: row.payDates ?? [], paySchedule: row.paySchedule })));
  const nextPay = dates.find((entry) => entry.payDate >= today) ?? null;
  const previous = [...dates].reverse().find((entry) => entry.payDate < today) ?? null;
  const current = employers.find((row) => Number(row.year) === year) ?? null;
  const base: PayrollHomeSummary = {
    today,
    nextPay,
    previousPayDate: previous?.payDate ?? null,
    scheduleMissing: !employers.some((row) => Number(row.year) >= year),
    calculations: null,
    td1: null,
  };
  if (!(await canReadEmployees(ctx, societyId))) return base;

  base.calculations = await payrollCalculationTodos(ctx, societyId, year);

  const [profiles, employees] = await Promise.all([
    ctx.db.query<Row>("payrollEmployeeProfiles").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(PEOPLE_LIMIT + 1),
    ctx.db.query<Row>("employees").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(PEOPLE_LIMIT + 1),
  ]);
  const active = employees.slice(0, PEOPLE_LIMIT).filter((row) => (!row.startDate || row.startDate <= today) && (!row.endDate || row.endDate >= today));
  const effective = new Map<string, Row>();
  for (const profile of profiles.slice(0, PEOPLE_LIMIT))
    if (profile.effectiveFrom <= today && (!profile.effectiveTo || profile.effectiveTo >= today)) effective.set(String(profile.employeeId), profile);
  // Without a native payroll year, employees paid through a provider need no TD1 here.
  const usesNativePayroll = Boolean(current) || effective.size > 0;
  const missing = usesNativePayroll
    ? active.filter((employee) => {
        const profile = effective.get(String(employee._id));
        return !profile || profile.td1?.confirmed !== true;
      })
    : [];
  base.td1 = {
    count: missing.length,
    names: missing.slice(0, 5).map((row) => `${row.firstName ?? ""} ${row.lastName ?? ""}`.trim()).filter(Boolean),
    complete: profiles.length <= PEOPLE_LIMIT && employees.length <= PEOPLE_LIMIT,
  };
  return base;
}
