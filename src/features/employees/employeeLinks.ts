/** `/app/payroll/calculator?tab=calculate&finalPay=<employee>&lastDay=<date>` starts a final pay run for one person. */
export const FINAL_PAY_PARAM = "finalPay";
export const FINAL_PAY_LAST_DAY_PARAM = "lastDay";

export function finalPayHref(employeeId: string, lastDay: string) {
  const params = new URLSearchParams({ tab: "calculate", [FINAL_PAY_PARAM]: employeeId, [FINAL_PAY_LAST_DAY_PARAM]: lastDay });
  return `/app/payroll/calculator?${params.toString()}`;
}
