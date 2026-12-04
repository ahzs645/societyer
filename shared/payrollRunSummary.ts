/**
 * The pay table at the top of a payroll calculation's review: one row per
 * employee with hours, gross, deductions, net pay and employer cost, a short
 * status where something needs attention, and the run's totals. Pure, so the
 * check script (scripts/check-payroll-run-summary.ts) can prove the totals.
 */
import type { PayrollCalculatedEmployee, PayrollCalculationPreview } from "./payrollCalculation";

export type PayrollRowStatusTone = "danger" | "warn" | "info";
export type PayrollRowStatus = { label: string; tone: PayrollRowStatusTone; detail: string };

export type PayrollPayTableRow = {
  employeeId: string;
  name: string;
  /** Regular hours worked, from the work days in the period; null when none were entered. */
  regularHours: number | null;
  /** Overtime hours at 1.5× and 2×, together. */
  overtimeHours: number;
  grossCents: number;
  cppCents: number;
  eiCents: number;
  incomeTaxCents: number;
  otherDeductionsCents: number;
  /** Everything withheld from the employee: CPP, CPP2, EI, income tax and other deductions. Null until a statement can be calculated. */
  deductionsCents: number | null;
  netCents: number | null;
  /** Employer CPP, CPP2 and EI on top of gross. */
  employerContributionsCents: number | null;
  /** Gross plus every employer cost (CPP, EI, WorkSafeBC, EHT, vacation, benefits). */
  employerCostCents: number | null;
  statuses: PayrollRowStatus[];
};

export type PayrollPayTableSummary = {
  periodStart: string;
  periodEnd: string;
  payDate: string;
  people: number;
  grossCents: number;
  deductionsCents: number;
  netCents: number;
  employerCostCents: number;
  /** Rows still missing a calculated statement; their amounts are left out of the totals. */
  incompleteCount: number;
  needsAttentionCount: number;
};

const minutesToHours = (minutes: number) => Math.round((minutes / 60) * 100) / 100;

function employeeGross(employee: PayrollCalculatedEmployee): number {
  if (employee.statement) return employee.statement.totals.grossCents;
  const bases = employee.earnings?.bases;
  return bases ? bases.cashCents : 0;
}

/** Short statuses, most serious first, from the employee's blockers, warnings and amounts. */
export function payrollRowStatuses(employee: PayrollCalculatedEmployee): PayrollRowStatus[] {
  const statuses: PayrollRowStatus[] = [];
  const blockers = employee.blockers ?? [];
  const td1 = blockers.find((blocker) => /\bTD1\b/i.test(blocker));
  if (employee.statement && employee.statement.totals.netCents < 0)
    statuses.push({ label: "Negative net pay", tone: "danger", detail: "Deductions are more than this person's pay. Reduce a deduction or add earnings." });
  if (td1) statuses.push({ label: "TD1 missing", tone: "danger", detail: td1 });
  const other = blockers.filter((blocker) => blocker !== td1);
  if (other.length) statuses.push({ label: "Needs review", tone: "warn", detail: other[0] });
  const minutes = employee.earnings?.minutes;
  const worked = minutes ? minutes.regular + minutes.overtime15 + minutes.overtime2 : 0;
  if (!worked && employeeGross(employee) === 0)
    statuses.push({ label: "No hours entered", tone: "warn", detail: "No work days or earnings were found for this person in the pay period." });
  if (!statuses.length && (employee.warnings ?? []).length)
    statuses.push({ label: "Check notes", tone: "info", detail: employee.warnings[0] });
  return statuses;
}

export function payrollPayTableRow(employee: PayrollCalculatedEmployee): PayrollPayTableRow {
  const totals = employee.statement?.totals;
  const minutes = employee.earnings?.minutes;
  const deductions = totals
    ? totals.cppEmployeeCents + totals.cpp2EmployeeCents + totals.eiEmployeeCents + totals.incomeTaxCents + totals.otherDeductionsCents
    : null;
  return {
    employeeId: employee.employeeId,
    name: employee.employeeName,
    regularHours: minutes && minutes.regular > 0 ? minutesToHours(minutes.regular) : null,
    overtimeHours: minutes ? minutesToHours(minutes.overtime15 + minutes.overtime2) : 0,
    grossCents: employeeGross(employee),
    cppCents: totals ? totals.cppEmployeeCents + totals.cpp2EmployeeCents : 0,
    eiCents: totals ? totals.eiEmployeeCents : 0,
    incomeTaxCents: totals ? totals.incomeTaxCents : 0,
    otherDeductionsCents: totals ? totals.otherDeductionsCents : 0,
    deductionsCents: deductions,
    netCents: totals ? totals.netCents : null,
    employerContributionsCents: totals ? totals.cppEmployerCents + totals.cpp2EmployerCents + totals.eiEmployerCents : null,
    employerCostCents: totals ? totals.employerCostCents : employee.employerCosts && !employee.employerCosts.blockers.length ? employee.employerCosts.totalEmployerCostCents : null,
    statuses: payrollRowStatuses(employee),
  };
}

export function payrollPayTable(result: Pick<PayrollCalculationPreview, "employees" | "input">): { rows: PayrollPayTableRow[]; summary: PayrollPayTableSummary } {
  const rows = result.employees.map(payrollPayTableRow);
  const sum = (pick: (row: PayrollPayTableRow) => number | null) => rows.reduce((total, row) => total + (pick(row) ?? 0), 0);
  return {
    rows,
    summary: {
      periodStart: result.input.periodStart,
      periodEnd: result.input.periodEnd,
      payDate: result.input.payDate,
      people: rows.length,
      grossCents: sum((row) => row.grossCents),
      deductionsCents: sum((row) => row.deductionsCents),
      netCents: sum((row) => row.netCents),
      employerCostCents: sum((row) => row.employerCostCents),
      incompleteCount: rows.filter((row) => row.netCents === null).length,
      needsAttentionCount: rows.filter((row) => row.statuses.some((status) => status.tone !== "info")).length,
    },
  };
}
