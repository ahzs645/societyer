/**
 * Payroll for people who may not read employee records.
 *
 * One rule, applied in the queries themselves: anyone without `employees:read`
 * (in the role matrix: Bookkeeper, Accountant, Member) sees payroll only as
 * totals per pay run and per period: gross, deductions by kind, employer
 * costs, net and what is owed to each agency. That is what bookkeeping needs
 * and what the payroll journal already shows. They never get a figure tied to
 * a named or identifiable person: no employee lines on a pay run, no year-end
 * slips (T4, T4A, RL-1), no records of employment, no report or grouping by
 * employee, and no download of any of those. A pay run with a single employee
 * is still a total; that is unavoidable, and it is what the journal shows.
 *
 * Owners, Admins, Treasurers, Directors and Viewers hold `employees:read` and
 * keep the per-person detail (pay statements and payroll documents stay behind
 * the stricter `employees:write`, shared/functions/payrollRecordAccess.ts).
 *
 * scripts/check-payroll-people-access.ts asserts this for every payroll read
 * and every role.
 */
import type { Permission } from "./functions/permissions";

/** Per-person payroll figures need this permission. */
export const PAYROLL_PEOPLE_PERMISSION: Permission = "employees:read";

/** Shown wherever per-person payroll detail is withheld. */
export const PAYROLL_TOTALS_ONLY_MESSAGE =
  "Your role sees payroll as totals for each pay run and period. Amounts for each person need access to employee records, which an owner or admin can give.";

/** Refused by the register grouped by employee and the payroll summary. */
export const PAYROLL_PEOPLE_REPORT_REFUSAL =
  "This report shows what each person was paid, which needs access to employee records. The register by pay run, source deductions and employer costs show the same totals.";

/** Refused by a write that would change per-person detail the writer cannot see. */
export const PAYROLL_PEOPLE_WRITE_REFUSAL =
  "Changing a pay run's amounts for each employee, year-end slips or records of employment needs access to employee records. Ask an owner or admin.";

type LineAmounts = { vacationAccruedCents?: number | null };

/**
 * A pay run as someone without employee access receives it: its totals, its
 * headcount, no lines. `employeeDetailWithheld` says the run had lines;
 * `vacationAccruedCents` keeps the run's vacation accrual total (summed from
 * the lines) so the employer cost report still adds up.
 */
export function payRunTotalsOnly<T extends { lines?: ReadonlyArray<LineAmounts> | null }>(run: T): Omit<T, "lines"> & { lines: never[]; employeeDetailWithheld: boolean; vacationAccruedCents?: number } {
  const lines = run.lines ?? [];
  const withVacation = lines.filter((line) => typeof line.vacationAccruedCents === "number");
  const { lines: _lines, ...rest } = run;
  return {
    ...rest,
    lines: [],
    employeeDetailWithheld: lines.length > 0,
    ...(withVacation.length ? { vacationAccruedCents: withVacation.reduce((total, line) => total + Math.round(Number(line.vacationAccruedCents)), 0) } : {}),
  };
}

/** Whether a payroll report (and its grouping) lists people, so needs employee access. */
export function payrollReportListsPeople(reportId: string, groupBy?: string): boolean {
  if (reportId === "summary" || reportId === "roster") return true;
  return reportId === "register" && groupBy === "employee";
}
