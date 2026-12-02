import { DatePicker } from "../../components/DatePicker";
import { Select } from "../../components/Select";
import { Field } from "../../components/ui";
import { PAYROLL_EXTERNAL_PROCESSES, PDOC_OUTCOMES, payrollLiveUseStatus, type PayrollLiveUseField, type PayrollLiveUseSetup } from "../../../shared/payrollLiveUse";
import { FieldRow } from "./formHelpers";

const PDOC_URL = "https://www.canada.ca/en/revenue-agency/services/e-services/digital-services-businesses/payroll-deductions-online-calculator.html";

export function PayrollLiveUseFields({ setup, today, canWrite, onChange }: {
  setup: PayrollLiveUseSetup;
  today: string;
  canWrite: boolean;
  onChange: (key: PayrollLiveUseField, value: string) => void;
}) {
  const status = payrollLiveUseStatus(setup);
  const input = (key: PayrollLiveUseField, label: string, hint?: string) => (
    <Field key={key} label={label} hint={hint}>
      <input className="input" value={setup[key] ?? ""} maxLength={500} disabled={!canWrite} onChange={(event) => onChange(key, event.target.value)} />
    </Field>
  );
  const date = (key: "pdocDate" | "signoffDate", label: string) => (
    <Field label={label}><DatePicker max={today} value={setup[key] ?? ""} disabled={!canWrite} onChange={(value) => onChange(key, value)} /></Field>
  );
  return (
    <section className="register-section">
      <h3 className="register-section__title">Live payroll setup</h3>
      <div className="form-stack">
        <details className="disclosure">
          <summary>External payments and submissions ({status.externalRecorded}/{status.externalTotal})</summary>
          <div className="form-stack">
            <p className="register-hint">Record who makes each payment or submission and where the receipt is kept. Use a role, provider or procedure reference. Keep bank details and employee identifiers in the source system.</p>
            {(Object.keys(PAYROLL_EXTERNAL_PROCESSES) as Array<keyof typeof PAYROLL_EXTERNAL_PROCESSES>).map((key) => input(key, PAYROLL_EXTERNAL_PROCESSES[key]))}
          </div>
        </details>
        <details className="disclosure">
          <summary>CRA calculator comparison · {status.comparisonRecorded ? "Recorded" : status.differencesOpen ? "Differences open" : "Pending"}</summary>
          <div className="form-stack">
            <p className="register-hint">Compare a representative pay run using the same inputs. Keep the inputs, both results and any explanation together. <a href={PDOC_URL} className="text-link" target="_blank" rel="noreferrer">Open CRA’s Payroll Deductions Online Calculator</a></p>
            <FieldRow>
              {date("pdocDate", "Comparison date")}
              <Field label="Comparison result">
                <Select value={setup.pdocOutcome ?? ""} onChange={(value) => onChange("pdocOutcome", value)}
                  options={Object.entries(PDOC_OUTCOMES).map(([value, label]) => ({ value, label }))} clearable clearLabel="Pending" disabled={!canWrite} />
              </Field>
            </FieldRow>
            {input("pdocReference", "Comparison evidence reference", "Document or case reference for the comparison.")}
          </div>
        </details>
        <details className="disclosure">
          <summary>Canadian payroll professional sign-off · {status.signoffRecorded ? "Recorded" : "Pending"}</summary>
          <div className="form-stack">
            <FieldRow>
              {input("reviewer", "Reviewing payroll professional", "Name and designation from the signed review.")}
              {date("signoffDate", "Sign-off date")}
            </FieldRow>
            {input("signoffReference", "Signed review reference", "Reference to the signed review, including its scope and payroll rule edition.")}
          </div>
        </details>
      </div>
    </section>
  );
}
