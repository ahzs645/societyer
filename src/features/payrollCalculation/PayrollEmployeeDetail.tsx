import type {
  PayrollCalculatedEmployee,
  PayrollCalculationPreview,
} from "../../../shared/payrollCalculation";
import { Money } from "../../components/Money";
import { formatDate } from "../../lib/format";
import { PayrollCalculationResult } from "./PayrollCalculationResult";
import { PayrollStatementActions } from "./PayrollStatementActions";
import { PayrollRecurringRunLines } from "./PayrollRecurringRunLines";
import type { PayrollRecurringOverride } from "../../../shared/payrollRecurring";

const PAYOUT_TREATMENT: Record<string, string> = {
  vacation_leave: "Vacation leave taken",
  unused_cashout: "Unused vacation paid out",
};

const ATTRIBUTION_BASIS: Record<string, string> = {
  primary_reporting: "Main reporting location",
  reasonable_allocation: "Reasonable allocation",
};

/**
 * One employee's full breakdown in a payroll calculation: vacation pay,
 * employer costs entered for the run, EHT location, part-period salary, the
 * calculated statement (or what blocks it) and cost allocations. Opened from
 * the pay table's row.
 */
export function PayrollEmployeeDetail({
  societyId,
  result,
  employee,
  frozen,
  onOverride,
}: {
  societyId: string;
  result: PayrollCalculationPreview;
  employee: PayrollCalculatedEmployee;
  frozen: boolean;
  /** In a preview: skip or change a recurring item for this run only. */
  onOverride?: (next: PayrollRecurringOverride[]) => void;
}) {
  const payouts =
    result.input.vacationPayouts?.filter(
      (payout) => payout.employeeId === employee.employeeId,
    ) ?? [];
  const costOverrides =
    result.input.employerCostOverrides?.filter(
      (override) => override.employeeId === employee.employeeId,
    ) ?? [];
  return (
    <div className="payroll-employee-detail">
      {(employee.vacationBalanceComplete !== undefined || payouts.length > 0) && (
        <section
          className="payroll-calculator__notice"
          aria-label={`${employee.employeeName} vacation pay`}
        >
          <h3>Vacation pay</h3>
          <p>
            Vacation pay owed before this run:{" "}
            {employee.vacationBalanceComplete === true &&
            employee.vacationBalanceBeforeCents !== undefined ? (
              <Money cents={employee.vacationBalanceBeforeCents} currency="CAD" />
            ) : (
              "Unknown. Check the opening balance and earlier pay runs."
            )}
          </p>
          {payouts.map((payout, index) => (
            <div key={index}>
              <p>
                <Money cents={payout.amountCents} currency="CAD" /> ·{" "}
                {PAYOUT_TREATMENT[payout.treatment] ?? payout.treatment} ·{" "}
                {payout.sourceReference}
              </p>
              <p>
                Insurable hours:{" "}
                {payout.insurableMinutes === undefined
                  ? "Unknown"
                  : (payout.insurableMinutes / 60).toLocaleString(undefined, {
                      maximumFractionDigits: 6,
                    })}
                {payout.vacationRequestId
                  ? " · From an approved vacation request"
                  : " · Entered by hand"}
                .
              </p>
            </div>
          ))}
          {employee.priorVacationLiabilityReleasedCents !== undefined && (
            <p>
              Earlier vacation pay owed and paid out in this run:{" "}
              <Money
                cents={employee.priorVacationLiabilityReleasedCents}
                currency="CAD"
              />
              .
            </p>
          )}
        </section>
      )}
      {costOverrides.map((override, index) => (
        <details key={`run-cost:${index}`} className="payroll-calculator__notice">
          <summary>Employer costs entered for this run</summary>
          <p>{override.evidence}</p>
          <dl className="payroll-calculator__amounts">
            {(
              [
                ["Employer benefits", override.benefitsCents],
                ["Employer pension", override.pensionCents],
                ["Benefits already in earnings", override.benefitsAlreadyInEarningsCents],
                ["Pension already in earnings", override.pensionAlreadyInEarningsCents],
              ] as const
            ).map(([label, amount]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  {amount === undefined ? (
                    "Employer setup default"
                  ) : (
                    <Money cents={amount} currency="CAD" />
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </details>
      ))}
      {employee.ehtLocationId && (
        <details className="payroll-calculator__notice">
          <summary>Employer health tax location</summary>
          <p>
            {employee.ehtLocationId}
            {employee.ehtAttributionBasis
              ? ` · ${ATTRIBUTION_BASIS[employee.ehtAttributionBasis] ?? employee.ehtAttributionBasis}`
              : ""}
          </p>
          {employee.ehtAttributionEvidence && <p>{employee.ehtAttributionEvidence}</p>}
        </details>
      )}
      {employee.earningsInput?.salary?.proration && (
        <details className="payroll-calculator__notice">
          <summary>Part-period salary</summary>
          <p>
            {employee.earningsInput.salary.proration.reviewed
              ? "Reviewed"
              : "Needs review"}{" "}
            · By calendar days · {employee.earningsInput.salary.proration.evidence}
          </p>
          <p>
            Covers {formatDate(result.input.periodStart)} to{" "}
            {formatDate(result.input.periodEnd)}.
          </p>
        </details>
      )}
      <PayrollRecurringRunLines
        employee={employee}
        overrides={result.input.recurringOverrides}
        onOverride={frozen ? undefined : onOverride}
      />
      {employee.statement ? (
        <>
          <PayrollCalculationResult
            statement={employee.statement}
            warnings={employee.warnings}
            blockers={employee.blockers}
            frozen={frozen}
          />
          <PayrollStatementActions
            societyId={societyId}
            statement={employee.statement}
            showRunActions={false}
          />
        </>
      ) : (
        <section
          className="card payroll-calculator__panel"
          aria-label={`${employee.employeeName}: what to fix`}
        >
          <div className="card__head">
            <h3 className="card__title">What to fix before this pay can be calculated</h3>
          </div>
          <div className="card__body">
            <ul>
              {employee.blockers.map((blocker, index) => (
                <li key={index}>{blocker}</li>
              ))}
              {employee.warnings.map((warning, index) => (
                <li key={`warning:${index}`}>{warning}</li>
              ))}
            </ul>
          </div>
        </section>
      )}
      {employee.allocations && employee.allocations.length > 0 && (
        <section
          className="card payroll-calculator__panel"
          aria-label="Employer cost allocations"
        >
          <div className="card__head">
            <h3 className="card__title">Where the cost is charged</h3>
          </div>
          <div className="card__body">
            <div className="payroll-calculator__table-wrap">
              <table className="table table--report">
                <thead>
                  <tr>
                    <th scope="col">Allocation</th>
                    <th scope="col" className="num">Share</th>
                    <th scope="col">Charged to</th>
                    <th scope="col" className="num">Full cost</th>
                  </tr>
                </thead>
                <tbody>
                  {employee.allocations.map((allocation, index) => (
                    <tr key={index}>
                      <th scope="row">{allocation.label}</th>
                      <td className="num">{(allocation.shareBps / 100).toFixed(2)}%</td>
                      <td>
                        {[
                          allocation.programCode ? `Program ${allocation.programCode}` : null,
                          allocation.fundRestrictionId ? "Restricted fund" : null,
                          allocation.grantId ? "Grant" : null,
                        ]
                          .filter(Boolean)
                          .join(" · ") || "General operations"}
                      </td>
                      <td className="num">
                        <Money cents={allocation.totalCents} currency="CAD" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
