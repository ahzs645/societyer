import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Calculator, ClipboardCheck } from "lucide-react";
import { api } from "@/lib/convexApi";
import { Drawer, Field, InspectorNote } from "../../components/ui";
import { Select } from "../../components/Select";
import { DatePicker } from "../../components/DatePicker";
import { useToast } from "../../components/Toast";
import { usePermissionedMutation } from "../../hooks/usePermissionedMutation";
import { formatDate } from "../../lib/format";
import { EMPLOYMENT_END_REASONS, type EmploymentEndReason } from "../../../shared/payrollLabels";
import { ROE_REASONS } from "../../../shared/businessRegisters";
import { finalPayHref } from "./employeeLinks";
import "./employees.scss";

function roeReasonLabel(reason: EmploymentEndReason) {
  const code = EMPLOYMENT_END_REASONS.find((item) => item.value === reason)?.roeCode ?? "K";
  return ROE_REASONS.find((item) => item.value === code)?.label ?? code;
}

export type EndEmploymentEmployee = {
  _id: string;
  name: string;
  startDate?: string;
  endDate?: string;
  endReason?: string;
  employmentType?: string;
};

function errorText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n")[0].replace(/^.*Uncaught Error:\s*/, "").replace(/^\[CONVEX[^\]]*\]\s*/, "");
}

/**
 * Ending employment keeps the person and every payroll record about them. It
 * records the last day and why, can add the record of employment that's now
 * owed, then points to final pay and the ROE.
 */
export function EndEmploymentDrawer({
  open,
  onClose,
  employee,
  today,
  canWrite,
}: {
  open: boolean;
  onClose: () => void;
  employee: EndEmploymentEmployee | null;
  today: string;
  canWrite: boolean;
}) {
  const toast = useToast();
  const endEmployment = usePermissionedMutation(api.employees.endEmployment, canWrite);
  const [lastDay, setLastDay] = useState("");
  const [reason, setReason] = useState<EmploymentEndReason | "">("");
  const [notes, setNotes] = useState("");
  const [addRoe, setAddRoe] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ lastDay: string; roeAdded: boolean } | null>(null);

  useEffect(() => {
    if (!open || !employee) return;
    setLastDay(employee.endDate ?? today);
    setReason((EMPLOYMENT_END_REASONS.find((item) => item.value === employee.endReason)?.value) ?? "");
    setNotes("");
    // Contractors aren't on payroll, so no record of employment is owed for them.
    setAddRoe(employee.employmentType !== "Contractor");
    setError("");
    setDone(null);
  }, [open, employee, today]);

  if (!employee) return null;

  const submit = async () => {
    if (!lastDay) return setError("Enter their last day of work.");
    if (!reason) return setError("Choose why their employment ended.");
    setBusy(true);
    setError("");
    try {
      const result = await endEmployment({ id: employee._id, lastDay, reason, notes: notes.trim() || undefined, addRecordOfEmployment: addRoe });
      setDone({ lastDay, roeAdded: Boolean(result?.recordOfEmploymentId) });
      toast.success("Employment ended", `${employee.name}'s last day is ${formatDate(lastDay)}. Their payroll records are kept.`);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={done ? "Employment ended" : `End ${employee.name}'s employment`}
      footer={
        done ? (
          <button type="button" className="btn btn--accent" onClick={onClose}>Done</button>
        ) : (
          <>
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
            <button type="button" className="btn btn--accent" onClick={() => void submit()} disabled={!canWrite || busy}>
              {busy ? "Saving…" : "End employment"}
            </button>
          </>
        )
      }
    >
      {done ? (
        <div className="end-employment">
          <p>
            {employee.name}'s last day is <strong>{formatDate(done.lastDay)}</strong>. They're left out of new pay runs after that day, and
            their pay, deductions and other payroll records stay on file.
          </p>
          <h3 className="end-employment__heading">Next steps</h3>
          <ul className="end-employment__steps">
            <li>
              <Link className="btn btn--sm end-employment__step" to={finalPayHref(employee._id, done.lastDay)}>
                <Calculator size={14} aria-hidden="true" /> Calculate final pay
              </Link>
              <span className="muted">Wages, vacation pay owed and any other final amounts. In B.C. final wages are due within 48 hours when you end employment, or 6 days when they resign.</span>
            </li>
            <li>
              <Link className="btn btn--sm end-employment__step" to={done.roeAdded ? "/app/payroll?tab=roes" : "/app/payroll/calculator?tab=roe"}>
                <ClipboardCheck size={14} aria-hidden="true" /> {done.roeAdded ? "Review the record of employment" : "Prepare a record of employment"}
              </Link>
              <span className="muted">{done.roeAdded ? "Added to your records of employment to issue, with its due date on Deadlines." : "Needed when someone stops working and has insurable earnings."}</span>
            </li>
          </ul>
        </div>
      ) : (
        <fieldset disabled={!canWrite || busy} className="end-employment">
          <InspectorNote title="Their records are kept">
            Ending employment doesn't delete anything. Pay runs, pay statements, TD1 forms and other payroll records must be kept for six years.
          </InspectorNote>
          <Field label="Last day of work" required>
            <DatePicker value={lastDay} onChange={setLastDay} />
          </Field>
          <Field label="Why did their employment end?" required>
            <Select
              value={reason}
              onChange={(value) => setReason(value as EmploymentEndReason)}
              placeholder="Choose a reason"
              options={EMPLOYMENT_END_REASONS.map((item) => ({ value: item.value, label: item.label }))}
            />
          </Field>
          <Field label="Notes" hint="Optional. Kept on their employee record.">
            <textarea className="textarea" rows={3} value={notes} maxLength={2000} onChange={(event) => setNotes(event.target.value)} />
          </Field>
          <label className="checkbox end-employment__check">
            <input type="checkbox" checked={addRoe} onChange={(event) => setAddRoe(event.target.checked)} />
            Add a record of employment to issue
          </label>
          {addRoe && reason && (
            <p className="field__hint">
              Suggested reason code: {roeReasonLabel(reason)}. You can change it on the record of employment.
            </p>
          )}
          {error && <p role="alert" className="end-employment__error">{error}</p>}
        </fieldset>
      )}
    </Drawer>
  );
}
