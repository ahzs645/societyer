import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import {
  isProviderImportedStatement,
  payrollStatementCsv,
  payrollStatementReport,
  type PayrollStatement,
} from "../../../shared/payrollReporting";
import { PAYROLL_RECORD_PERMISSION } from "../../../shared/functions/payrollRecordAccess";
import { ReportPdfDownload } from "../financials/reports/ReportPdfDownload";
import { useFinancePermissions } from "../../hooks/useFinancePermissions";
import { usePermissions } from "../../hooks/usePermissions";
import { triggerBlobDownload } from "../../lib/zip";
import { formatDateTime } from "../../lib/format";
import { PayrollRunStatementActions, type RunStatements } from "../payrollSelfService/RunStatementActions";

/** Where this employee's statement notice went, as recorded on the run. */
function DeliveryNote({ data, employeeId }: { data: RunStatements; employeeId: string }) {
  const person = data.employees.find((row) => row.employeeId === employeeId);
  const delivery = person?.delivery;
  if (!delivery) return null;
  const text =
    delivery.status === "sent" && delivery.sentAtISO
      ? `Statement notice sent to ${delivery.to ?? "the employee"} on ${formatDateTime(delivery.sentAtISO)}.`
      : delivery.status === "queued"
        ? `Sending the statement notice to ${delivery.to ?? "the employee"}…`
        : `Statement notice not sent: ${delivery.reason ?? "the email service didn't accept it."}`;
  return <p className="field__hint" role="status">{text}</p>;
}

export function PayrollStatementActions({
  societyId,
  statement,
  disabled = false,
  showRunActions = true,
}: {
  societyId: string;
  statement: PayrollStatement;
  disabled?: boolean;
  /**
   * Show the run's "Download all statements" / "Send statements" panel above
   * the first employee's statement of a finalized calculation. Pass false
   * where the run panel is mounted at the top of the run instead.
   */
  showRunActions?: boolean;
}) {
  const { canExport } = useFinancePermissions();
  const permissions = usePermissions();
  // Run statements and deliveries are payroll records: Owners and Admins.
  const payrollAdmin = permissions.loaded && permissions.can("financials:read") && permissions.can(PAYROLL_RECORD_PERMISSION);
  const native = !isProviderImportedStatement(statement);
  const finalized = native && statement.status === "finalized";
  const run = useQuery(
    api.payrollSelfService.runStatements,
    payrollAdmin && finalized ? { societyId, calculationId: statement.calculationId } : "skip",
  ) as RunStatements | undefined;
  const firstWithStatement = run?.employees.find((row) => row.statement)?.employeeId;
  const report = payrollStatementReport(statement);
  const filename = `Pay statement ${statement.statementNumber}`.replace(
    /[^a-z0-9 _-]/gi,
    "_",
  );
  return (
    <>
      {run && showRunActions && firstWithStatement === statement.employee.employeeId && (
        <PayrollRunStatementActions societyId={societyId} calculationId={statement.calculationId} data={run} />
      )}
      <div className="form-stack">
        <ReportPdfDownload
          societyId={societyId}
          report={report}
          filename={filename}
          label="Download pay statement PDF"
          organizationOverride={{
            name: statement.employer.name,
            address: statement.employer.address,
          }}
          disabled={disabled || !canExport}
        />
        <button
          type="button"
          className="btn btn--sm"
          disabled={disabled || !canExport}
          onClick={() =>
            triggerBlobDownload(
              new Blob([payrollStatementCsv(statement)], {
                type: "text/csv;charset=utf-8",
              }),
              `${filename}.csv`,
            )
          }
        >
          Export pay statement CSV
        </button>
        {run && <DeliveryNote data={run} employeeId={statement.employee.employeeId} />}
      </div>
    </>
  );
}
