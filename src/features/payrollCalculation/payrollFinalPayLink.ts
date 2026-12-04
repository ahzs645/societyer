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
