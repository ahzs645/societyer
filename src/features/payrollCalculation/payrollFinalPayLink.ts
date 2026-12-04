import type { CalculationInput } from "../../../shared/payrollCalculation";
import { FINAL_PAY_LAST_DAY_PARAM, FINAL_PAY_PARAM } from "../employees/employeeLinks";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The final-pay draft a link from "End employment" asks for: one person, run
 * type final, the pay period ending on their last day and paid today. The
 * treasurer still enters when employment ended and checks the period.
 */
export function finalPayDraft(params: URLSearchParams, today: string): { key: string; input: CalculationInput; consumed: string[] } | null {
  const employeeId = params.get(FINAL_PAY_PARAM);
  if (!employeeId) return null;
  const lastDay = params.get(FINAL_PAY_LAST_DAY_PARAM) ?? "";
  const end = DATE.test(lastDay) ? lastDay : today;
  return {
    key: `${employeeId}:${end}`,
    consumed: [FINAL_PAY_PARAM, FINAL_PAY_LAST_DAY_PARAM],
    input: {
      periodStart: end,
      periodEnd: end,
      payDate: today < end ? end : today,
      runType: "final",
      employeeIds: [employeeId],
      method: "option1",
    },
  };
}

/** `?tab=calculate&payDate=&periodStart=&periodEnd=`: the payroll home's "Calculate this pay run". */
export const SCHEDULED_PAY_PARAMS = ["payDate", "periodStart", "periodEnd"] as const;

/** The calculator link for one scheduled pay date and its work period. */
export function scheduledPayHref(next: { payDate: string; periodStart: string | null; periodEnd: string | null }) {
  const params = new URLSearchParams({ tab: "calculate", payDate: next.payDate });
  if (next.periodStart && next.periodEnd) {
    params.set("periodStart", next.periodStart);
    params.set("periodEnd", next.periodEnd);
  }
  return `/app/payroll/calculator?${params.toString()}`;
}

/**
 * The regular run a scheduled pay date asks for: its work period and pay
 * date, with everyone currently employed ticked. The treasurer still checks
 * the people and amounts before previewing.
 */
export function scheduledPayDraft(params: URLSearchParams, employees: ReadonlyArray<{ _id: string; status?: string }>): { key: string; input: CalculationInput; consumed: string[] } | null {
  const payDate = params.get("payDate") ?? "";
  if (!DATE.test(payDate)) return null;
  const start = params.get("periodStart") ?? "";
  const end = params.get("periodEnd") ?? "";
  const hasPeriod = DATE.test(start) && DATE.test(end) && start <= end;
  return {
    key: `scheduled:${payDate}:${start}:${end}`,
    consumed: [...SCHEDULED_PAY_PARAMS],
    input: {
      periodStart: hasPeriod ? start : payDate,
      periodEnd: hasPeriod ? end : payDate,
      payDate,
      runType: "regular",
      employeeIds: employees.filter((employee) => !employee.status || employee.status === "active").map((employee) => employee._id),
      method: "option1",
    },
  };
}
