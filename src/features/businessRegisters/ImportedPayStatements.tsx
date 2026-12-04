import { useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { FileText } from "lucide-react";
import { api } from "@/lib/convexApi";
import { usePermissions } from "../../hooks/usePermissions";
import { Money } from "../../components/Money";
import { formatDate } from "../../lib/format";
import { PayrollStatementActions } from "../payrollCalculation/PayrollStatementActions";
import { PAYROLL_RECORD_PERMISSION } from "../../../shared/functions/payrollRecordAccess";
import { periodLabel } from "../../../shared/businessRegisters";
import type { PayStatementListItem } from "../../../shared/functions/payStatements";

/**
 * Pay statements are payroll records (pay and, for some providers, the home
 * address): finance read plus the payroll-record permission (Owners and
 * Admins), matching the server.
 */
function usePayStatementAccess() {
  const { loaded, can } = usePermissions();
  return { loaded, allowed: loaded && can("financials:read") && can(PAYROLL_RECORD_PERMISSION) };
}

function OriginalPdfLink({ documentId }: { documentId?: string }) {
  if (!documentId) return null;
  return (
    <Link className="btn btn--sm" to={`/app/documents/${documentId}`}>
      <FileText size={12} aria-hidden="true" /> Original PDF
    </Link>
  );
}

/**
 * Each employee's pay statement on an imported pay run: download it as a
 * Societyer statement, or open the provider's original PDF.
 */
export function ImportedPayStatements({ societyId, payRunId }: { societyId: string; payRunId: string }) {
  const { loaded, allowed } = usePayStatementAccess();
  const statements = useQuery(api.payStatements.forPayRun, allowed ? { societyId, payRunId } : "skip") as
    | PayStatementListItem[]
    | undefined;
  if (!loaded) return null;
  return (
    <section className="register-section">
      <h3 className="register-section__title">Pay statements</h3>
      {!allowed ? (
        <p className="register-hint">Pay statements are payroll records. Owners and Admins can open them.</p>
      ) : statements === undefined ? (
        <p className="register-hint">Loading pay statements…</p>
      ) : statements.length === 0 ? (
        <p className="register-hint">No pay statements were imported for this run.</p>
      ) : (
        statements.map((row) => (
          <fieldset className="register-employee" key={row._id}>
            <legend>{row.employeeName}</legend>
            <p className="register-hint">
              Paid {formatDate(row.payDate)} · Net <Money cents={row.netCents} /> · Imported from {row.provider}
            </p>
            <PayrollStatementActions societyId={societyId} statement={row.statement} />
            <OriginalPdfLink documentId={row.originalDocumentId} />
          </fieldset>
        ))
      )}
    </section>
  );
}

/**
 * One employee's pay statements, newest first, for the employee drawer.
 * Renders nothing for people without payroll-record access: the section
 * names pay, so its absence says nothing either.
 */
export function EmployeePayStatements({ societyId, employeeId }: { societyId: string; employeeId: string }) {
  const { allowed } = usePayStatementAccess();
  const statements = useQuery(api.payStatements.forEmployee, allowed ? { societyId, employeeId } : "skip") as
    | PayStatementListItem[]
    | undefined;
  if (!allowed) return null;
  return (
    <section className="register-section">
      <h3 className="register-section__title">Imported pay statements</h3>
      {statements === undefined ? (
        <p className="register-hint">Loading pay statements…</p>
      ) : statements.length === 0 ? (
        <p className="register-hint">None imported. Statements for pay runs calculated here are on each finished run in the payroll calculator, and on this person's pay page.</p>
      ) : (
        statements.map((row) => (
          <fieldset className="register-employee" key={row._id}>
            <legend>{periodLabel(row.periodStart, row.periodEnd)}</legend>
            <dl className="register-summary register-summary--recon">
              <div><dt>Pay date</dt><dd>{formatDate(row.payDate)}</dd></div>
              <div><dt>Gross</dt><dd><Money cents={row.statement.totals.grossCents} /></dd></div>
              <div><dt>Net</dt><dd><Money cents={row.netCents} /></dd></div>
            </dl>
            <PayrollStatementActions societyId={societyId} statement={row.statement} />
            <OriginalPdfLink documentId={row.originalDocumentId} />
          </fieldset>
        ))
      )}
    </section>
  );
}
