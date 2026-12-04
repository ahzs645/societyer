import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "convex/react";
import { api } from "@/lib/convexApi";
import { Banner, Field } from "../../components/ui";
import { Select } from "../../components/Select";
import { DatePicker } from "../../components/DatePicker";
import { useToast } from "../../components/Toast";
import { humanizeCode } from "../../../shared/payrollLabels";
import { formatDate } from "../../lib/format";
import { type PayrollDeductionYtd } from "../../../shared/payrollDeductions";
import type {
  EmployerSettingsFields,
  EarningCodeFields,
  WorkDayFields,
  OpeningBalanceFields,
} from "../../../shared/payrollCalculation";
import {
  amountInput,
  payrollFailure,
  payrollFields,
  payrollMoney,
  payrollNumber,
  PayrollFormActions,
  type PayrollRow,
} from "./payrollUi";
import { PayrollEhtLocationsFields, readPayrollEhtLocations } from "./PayrollEhtLocationsFields";
import { PayrollScheduleFields } from "./PayrollScheduleFields";
import type { PayScheduleSettings } from "../../../shared/payrollPaySchedule";

/** The schedule the pay dates were generated from, or none for typed dates. */
function readPaySchedule(raw: string): PayScheduleSettings | undefined {
  if (!raw) return undefined;
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  return {
    firstPayDate: String(row.firstPayDate ?? ""),
    payLagDays: Number(row.payLagDays),
    shiftNonBusinessDays: row.shiftNonBusinessDays === true,
    ...(Array.isArray(row.overrides) && row.overrides.length
      ? { overrides: row.overrides.map((entry: { scheduled?: unknown; actual?: unknown }) => ({ scheduled: String(entry.scheduled ?? ""), actual: String(entry.actual ?? "") })) }
      : {}),
  };
}

export type PayrollPickerRow = {
  _id: string;
  name?: string;
  employeeName?: string;
  code?: string;
  number?: string;
  accountType?: string;
  status?: string;
  date?: string;
  payDate?: string;
  providerName?: string;
  providerRunId?: string;
  runType?: string;
  lines?: Array<{ employeeId?: string; employeeName?: string }>;
};
export const pickerName = (row: PayrollPickerRow) =>
  row.name ??
  row.employeeName ??
  row.number ??
  row.code ??
  (row.lines
    ?.map((line) => line.employeeName)
    .filter(Boolean)
    .join(", ") ||
    undefined) ??
  row.providerRunId ??
  row._id;
export function TextInput({
  label,
  name,
  value,
  type = "text",
  hint,
  required = false,
}: {
  label: string;
  name: string;
  value?: string | number;
  type?: string;
  hint?: string;
  required?: boolean;
}) {
  if (type === "date") {
    return (
      <Field label={label} hint={hint}>
        <FormDatePicker name={name} value={value === undefined ? "" : String(value)} required={required} />
      </Field>
    );
  }
  return (
    <Field label={label} hint={hint}>
      <input
        className="input"
        name={name}
        type={type}
        defaultValue={value}
        required={required}
        step={
          type === "number"
            ? "any"
            : type === "datetime-local"
              ? "0.001"
              : undefined
        }
      />
    </Field>
  );
}
/**
 * The shared date picker in a payroll form that reads FormData and listens for
 * changes on the form: the date travels in an unseen input named `name`, which
 * announces each pick as an input event so the form's onChange (clearing a
 * stale preview) still runs.
 */
export function FormDatePicker({ name, value, required = false }: { name: string; value: string; required?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [date, setDate] = useState(value);
  const choose = (next: string) => {
    setDate(next);
    const node = input.current;
    if (!node) return;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(node, next);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  };
  return (
    <>
      <DatePicker value={date} onChange={choose} clearable={!required} />
      <input ref={input} type="text" name={name} defaultValue={value} hidden aria-hidden="true" tabIndex={-1} />
    </>
  );
}
export function CheckInput({
  label,
  name,
  checked = false,
  value,
}: {
  label: string;
  name: string;
  checked?: boolean;
  value?: string;
}) {
  return (
    <label className="checkbox-label">
      <input
        name={name}
        type="checkbox"
        value={value}
        defaultChecked={checked}
      />{" "}
      {label}
    </label>
  );
}
export function SelectInput({
  label,
  name,
  value,
  choices,
  optional = false,
  emptyLabel = "None",
  onChange,
}: {
  label: string;
  name: string;
  value?: string;
  choices: readonly (string | { value: string; label: string })[];
  optional?: boolean;
  /** What the empty choice of an `optional` select reads as. */
  emptyLabel?: string;
  /** Called after each choice; the value itself still submits with the form. */
  onChange?: (value: string) => void;
}) {
  const options = choices.map((choice) =>
    typeof choice === "string"
      ? { value: choice, label: humanizeCode(choice) }
      : choice,
  );
  // Uncontrolled like the rest of this form: the hidden input carries the
  // choice into FormData. Without a choice, a required select falls back to
  // its first option, as a native one would.
  const [chosen, setChosen] = useState(value ?? ""),
    selected = chosen || (optional ? "" : (options[0]?.value ?? ""));
  return (
    <Field label={label}>
      <Select
        value={selected}
        onChange={(next) => {
          setChosen(next);
          onChange?.(next);
        }}
        options={options}
        placeholder={optional ? emptyLabel : undefined}
        clearable={optional}
        clearLabel={emptyLabel}
      />
      <input type="hidden" name={name} value={selected} />
    </Field>
  );
}
export function MoneyInput({
  label,
  name,
  value,
  hint,
  required,
}: {
  label: string;
  name: string;
  value?: number;
  hint?: string;
  required?: boolean;
}) {
  return (
    <TextInput
      label={label}
      name={name}
      value={amountInput(value)}
      hint={hint}
      required={required}
    />
  );
}

const FIELD_ACRONYMS: Record<string, string> = { eht: "EHT", ei: "EI", cpp: "CPP", cpp2: "CPP2", td1: "TD1", roe: "ROE", rrsp: "RRSP", bc: "B.C." };
/**
 * A form field's name as words for an error message, never the code:
 * "workSafeAssessableLimitCents" → "WorkSafe assessable limit",
 * "employerBenefitsCentsPerPay" → "Employer benefits per pay".
 */
export function payrollFieldLabel(name: string): string {
  const words = name
    .replace(/WorkSafe/g, "Worksafe")
    .replace(/Cents/g, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => FIELD_ACRONYMS[word] ?? (word === "worksafe" ? "WorkSafe" : word));
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
export const formText = (data: FormData, name: string) =>
  String(data.get(name) ?? "").trim();
export const formOptional = (data: FormData, name: string) =>
  formText(data, name) || undefined;
export const formCheck = (data: FormData, name: string) => data.has(name);
export const formMoney = (data: FormData, name: string, optional = false) =>
  payrollMoney(formText(data, name), payrollFieldLabel(name), optional);
export const formNumber = (data: FormData, name: string, optional = false) =>
  payrollNumber(formText(data, name), payrollFieldLabel(name), optional);
export function SourceForm({
  title,
  children,
  onSave,
  onCancel,
}: {
  title: string;
  children: ReactNode;
  onSave: (data: FormData) => Promise<unknown>;
  onCancel: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await onSave(data);
      // Every payroll source form confirms its save the same way.
      toast.success(`${title} saved`);
    } catch (cause) {
      setError(payrollFailure(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="card payroll-calculator__panel"
      aria-label={title}
      onSubmit={submit}
    >
      <div className="card__head">
        <h2 className="card__title">{title}</h2>
      </div>
      <div className="card__body">
        {error && <Banner tone="danger">{error}</Banner>}
        {/* Disables every field while saving; the card body is the frame. */}
        <fieldset disabled={busy} className="payroll-calculator__form-fieldset">
          {children}
        </fieldset>
        <PayrollFormActions
          busy={busy}
          onCancel={onCancel}
          label={`Save ${title.toLowerCase()}`}
        />
      </div>
    </form>
  );
}
/**
 * Recorded pay runs to tick (the ones an opening balance already covers), as
 * a grid of "Nov 30, 2026 · Avery Santos" with Select all and Clear, since a
 * workspace that imported its history may tick a whole year of runs.
 */
function RecordedRunsPicker({ name, runs, chosen }: { name: string; runs: PayrollPickerRow[]; chosen: readonly string[] }) {
  const box = useRef<HTMLDivElement>(null);
  const setAll = (checked: boolean) => {
    for (const input of box.current?.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`) ?? []) input.checked = checked;
  };
  if (!runs.length) return <p className="muted">No recorded pay runs this year.</p>;
  return (
    <div className="payroll-runs-picker" ref={box}>
      <div className="payroll-runs-picker__actions">
        <button type="button" className="btn btn--sm" onClick={() => setAll(true)}>Select all {runs.length}</button>
        <button type="button" className="btn btn--ghost btn--sm" onClick={() => setAll(false)}>Clear</button>
      </div>
      <div className="payroll-runs-picker__grid">
        {runs.map((run) => (
          <label key={run._id} className="checkbox-label">
            <input type="checkbox" name={name} value={run._id} defaultChecked={chosen.includes(run._id)} />{" "}
            {run.payDate ? formatDate(run.payDate) : "No pay date"} · {pickerName(run)}
          </label>
        ))}
      </div>
    </div>
  );
}

export function EmployeeInput({
  employees,
  employeeId,
}: {
  employees: PayrollPickerRow[];
  employeeId?: string;
}) {
  return (
    <SelectInput
      label="Employee"
      name="employeeId"
      value={employeeId}
      choices={employees.map((row) => ({
        value: row._id,
        label: pickerName(row),
      }))}
    />
  );
}

export function PayrollEmployerForm({
  societyId,
  year,
  value,
  accounts,
  runs,
  onSaved,
  onCancel,
}: {
  societyId: string;
  year: number;
  value?: PayrollRow<EmployerSettingsFields>;
  accounts: PayrollPickerRow[];
  runs: PayrollPickerRow[];
  onSaved: () => void;
  onCancel: () => void;
}) {
  const save = useMutation(api.payrollCalculation.saveEmployerSettings),
    current = payrollFields(value);
  async function onSave(data: FormData) {
    const fields: EmployerSettingsFields = {
      year: formNumber(data, "year")!,
      payFrequency: formText(
        data,
        "payFrequency",
      ) as EmployerSettingsFields["payFrequency"],
      payDates: formText(data, "payDates")
        .split(/[\s,;]+/)
        .filter(Boolean),
      paySchedule: readPaySchedule(formText(data, "paySchedule")),
      eiEmployerMultiplier: formNumber(data, "eiEmployerMultiplier")!,
      reducedEiRateEvidence: formOptional(data, "reducedEiRateEvidence"),
      uniformEmployerAssumptionsConfirmed: formCheck(data, "uniformEmployerAssumptionsConfirmed"),
      ehtEmployerClass: formText(
        data,
        "ehtEmployerClass",
      ) as EmployerSettingsFields["ehtEmployerClass"],
      ehtQualificationEvidence: formOptional(data, "ehtQualificationEvidence"),
      ehtOpeningRemunerationCents: formMoney(
        data,
        "ehtOpeningRemunerationCents",
      )!,
      ehtOpeningThroughDate: formText(data, "ehtOpeningThroughDate"),
      ehtOpeningConfirmed: formCheck(data, "ehtOpeningConfirmed"),
      ehtOpeningSourceReference: formText(data, "ehtOpeningSourceReference"),
      ehtOpeningRepresentedPayRunIds: data
        .getAll("ehtOpeningRepresentedPayRunIds")
        .map(String),
      ehtAssociated: formCheck(data, "ehtAssociated"),
      associatedGroupPermanentEstablishmentDays: formNumber(
        data,
        "associatedGroupPermanentEstablishmentDays",
        true,
      ),
      ehtAssociatedGroupRemunerationCents: formMoney(
        data,
        "ehtAssociatedGroupRemunerationCents",
        true,
      ),
      ehtExemptionAllocationCents: formMoney(
        data,
        "ehtExemptionAllocationCents",
        true,
      ),
      ehtAllocationEvidence: formOptional(data, "ehtAllocationEvidence"),
      ehtPermanentEstablishmentDays: formNumber(
        data,
        "ehtPermanentEstablishmentDays",
      )!,
      ehtLocation: formText(data, "locationId")
        ? {
            id: formText(data, "locationId"),
            evidence: formText(data, "locationEvidence"),
            qualifying: formCheck(data, "locationQualifying"),
          }
        : undefined,
      ehtLocations: readPayrollEhtLocations(data),
      workSafeRatePer100Dollars: formNumber(data, "workSafeRatePer100Dollars")!,
      workSafeAssessableLimitCents: formMoney(
        data,
        "workSafeAssessableLimitCents",
      )!,
      workSafeClassificationCode: formText(data, "workSafeClassificationCode"),
      workSafeRateEvidence: formText(data, "workSafeRateEvidence"),
      employerBenefitsCentsPerPay: formMoney(
        data,
        "employerBenefitsCentsPerPay",
      )!,
      employerPensionPercent: formNumber(data, "employerPensionPercent")!,
      employerPensionBonusEligible: formOptional(data, "employerPensionBonusEligible") === undefined ? undefined : formText(data, "employerPensionBonusEligible") === "true",
      benefitsAlreadyInEarningsCentsPerPay: formMoney(
        data,
        "benefitsAlreadyInEarningsCentsPerPay",
        true,
      ),
      pensionAlreadyInEarningsCentsPerPay: formMoney(
        data,
        "pensionAlreadyInEarningsCentsPerPay",
        true,
      ),
      ledger: Object.fromEntries(
        [
          "wagesExpenseAccountId",
          "employerExpenseAccountId",
          "netPayLiabilityAccountId",
          "deductionsLiabilityAccountId",
          "benefitsLiabilityAccountId",
        ].map((key) => [key, formOptional(data, key)]),
      ),
    };
    await save({ societyId, fields });
    onSaved();
  }
  return (
    <SourceForm title="Employer setup" onSave={onSave} onCancel={onCancel}>
      <p>
        Enter the actual payment calendar and documented employer rates for this
        year. Registered payroll account and provider settings remain in{" "}
        <Link to="/app/payroll?setup=1">Payroll settings</Link>.
      </p>
      <PayrollScheduleFields
        year={current?.year ?? year}
        frequency={current?.payFrequency}
        payDates={current?.payDates}
        schedule={current?.paySchedule}
      />
      <div className="payroll-calculator__form-grid">
        <TextInput
          label="EI employer multiplier"
          name="eiEmployerMultiplier"
          type="number"
          value={current?.eiEmployerMultiplier}
          required
        />
        <TextInput
          label="Reduced EI rate evidence"
          name="reducedEiRateEvidence"
          value={current?.reducedEiRateEvidence}
        />
        <SelectInput
          label="EHT employer class"
          name="ehtEmployerClass"
          value={current?.ehtEmployerClass ?? "ordinary"}
          choices={[
            { value: "ordinary", label: "Ordinary employer" },
            { value: "charitable_nonprofit", label: "Charity or nonprofit" },
          ]}
        />
        <TextInput
          label="EHT qualification evidence"
          name="ehtQualificationEvidence"
          value={current?.ehtQualificationEvidence}
        />
        <TextInput
          label="Permanent establishment days in year"
          name="ehtPermanentEstablishmentDays"
          type="number"
          value={current?.ehtPermanentEstablishmentDays}
          required
        />
        <MoneyInput
          label="EHT opening remuneration"
          name="ehtOpeningRemunerationCents"
          value={current?.ehtOpeningRemunerationCents ?? 0}
        />
        <TextInput
          label="EHT opening covered through"
          name="ehtOpeningThroughDate"
          type="date"
          value={current?.ehtOpeningThroughDate}
          required
        />
        <TextInput
          label="EHT opening source reference"
          name="ehtOpeningSourceReference"
          value={current?.ehtOpeningSourceReference}
        />
        <CheckInput
          label="EHT opening remuneration is complete and confirmed"
          name="ehtOpeningConfirmed"
          checked={current?.ehtOpeningConfirmed}
        />
        <CheckInput
          label="Associated employer group"
          name="ehtAssociated"
          checked={current?.ehtAssociated}
        />
        <TextInput
          label="Associated group permanent establishment days"
          name="associatedGroupPermanentEstablishmentDays"
          type="number"
          value={current?.associatedGroupPermanentEstablishmentDays}
          hint="Union of days when any associated employer had a B.C. establishment; required for a part-year group."
        />
        <MoneyInput
          label="Associated group remuneration"
          name="ehtAssociatedGroupRemunerationCents"
          value={current?.ehtAssociatedGroupRemunerationCents}
        />
        <MoneyInput
          label="Allocated EHT exemption"
          name="ehtExemptionAllocationCents"
          value={current?.ehtExemptionAllocationCents}
        />
        <TextInput
          label="EHT allocation evidence"
          name="ehtAllocationEvidence"
          value={current?.ehtAllocationEvidence}
        />
        <TextInput
          label="Qualifying location identifier"
          name="locationId"
          value={current?.ehtLocation?.id}
        />
        <TextInput
          label="Location qualification evidence"
          name="locationEvidence"
          value={current?.ehtLocation?.evidence}
        />
        <CheckInput
          label="Location qualifies for separate exemption"
          name="locationQualifying"
          checked={current?.ehtLocation?.qualifying}
        />
        <TextInput
          label="WorkSafe rate per $100"
          name="workSafeRatePer100Dollars"
          type="number"
          value={current?.workSafeRatePer100Dollars}
          required
        />
        <MoneyInput
          label="Annual WorkSafe assessable earnings limit"
          name="workSafeAssessableLimitCents"
          value={current?.workSafeAssessableLimitCents}
          hint="WorkSafeBC's maximum assessable earnings for the year, from its rate notice."
          required
        />
        <TextInput
          label="WorkSafe classification code"
          name="workSafeClassificationCode"
          value={current?.workSafeClassificationCode}
          required
        />
        <TextInput
          label="WorkSafe rate evidence"
          name="workSafeRateEvidence"
          value={current?.workSafeRateEvidence}
          required
        />
        <MoneyInput
          label="Employer benefits per pay"
          name="employerBenefitsCentsPerPay"
          value={current?.employerBenefitsCentsPerPay ?? 0}
        />
        <TextInput
          label="Employer pension percent"
          name="employerPensionPercent"
          type="number"
          value={current?.employerPensionPercent ?? 0}
        />
        <SelectInput label="Employer pension plan treatment of actual bonuses" name="employerPensionBonusEligible" value={current?.employerPensionBonusEligible === undefined ? undefined : String(current.employerPensionBonusEligible)} optional choices={[{value:"true",label:"Reviewed plan includes actual bonus earnings"},{value:"false",label:"Reviewed plan excludes actual bonus earnings"}]} />
        <MoneyInput
          label="Benefits already included in earnings per pay"
          name="benefitsAlreadyInEarningsCentsPerPay"
          value={current?.benefitsAlreadyInEarningsCentsPerPay}
        />
        <MoneyInput
          label="Pension already included in earnings per pay"
          name="pensionAlreadyInEarningsCentsPerPay"
          value={current?.pensionAlreadyInEarningsCentsPerPay}
        />
      </div>
      <CheckInput label="Default employer EI, benefits and pension assumptions reviewed for employees without overrides" name="uniformEmployerAssumptionsConfirmed" checked={current?.uniformEmployerAssumptionsConfirmed} />
      <PayrollEhtLocationsFields value={current?.ehtLocations} />
      <details>
        <summary>Recorded runs already represented by EHT opening</summary>
        <p>
          Select only records included in the stated opening; other runs are
          added separately.
        </p>
        <RecordedRunsPicker name="ehtOpeningRepresentedPayRunIds" runs={runs} chosen={current?.ehtOpeningRepresentedPayRunIds ?? []} />
      </details>
      <h3>Ledger accounts for this year</h3>
      <p className="muted">
        Optional. The payroll accounts chosen in Payroll settings come first; these
        fill in any they leave open. Union dues, RRSP, garnishments, vacation pay,
        WorkSafeBC and Employer Health Tax each have their own payable there.
      </p>
      <div className="payroll-calculator__form-grid">
        {(
          [
            ["wagesExpenseAccountId", "Wages and salaries expense"],
            ["employerExpenseAccountId", "Employer payroll costs expense"],
            ["netPayLiabilityAccountId", "Net wages payable"],
            ["deductionsLiabilityAccountId", "CRA source deductions payable"],
            ["benefitsLiabilityAccountId", "Benefits and pension payable"],
          ] as const
        ).map(([key, label]) => (
          <SelectInput
            key={key}
            label={label}
            name={key}
            value={current?.ledger?.[key]}
            optional
            choices={accounts.map((row) => ({
              value: row._id,
              label: `${row.code ?? ""} ${pickerName(row)}`,
            }))}
          />
        ))}
      </div>
    </SourceForm>
  );
}

export function PayrollWorkForm({
  societyId,
  today,
  employees,
  value,
  onSaved,
  onCancel,
}: {
  societyId: string;
  today: string;
  employees: PayrollPickerRow[];
  value?: PayrollRow<WorkDayFields>;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const save = useMutation(api.payrollCalculation.saveWorkDay),
    current = payrollFields(value);
  return (
    <SourceForm
      title="Work day"
      onCancel={onCancel}
      onSave={async (data) => {
        const minutes = formNumber(data, "hours")! * 60,
          rest = formNumber(data, "restHours", true),
          paidLeaveHours = formNumber(data, "paidLeaveHours", true),
          paidVacationHours = formNumber(data, "paidVacationHours", true);
        if (
          !Number.isInteger(minutes) ||
          (rest !== undefined && !Number.isInteger(rest * 60)) ||
          (paidLeaveHours !== undefined &&
            !Number.isInteger(paidLeaveHours * 60)) || (paidVacationHours !== undefined && !Number.isInteger(paidVacationHours * 60))
        )
          throw new Error("Hours must resolve to whole minutes.");
        const fields: WorkDayFields = {
          date: formText(data, "date"),
          minutes,
          holiday: formCheck(data, "holiday"),
          sickLeave: formOptional(
            data,
            "sickLeave",
          ) as WorkDayFields["sickLeave"],
          restPremiumMinutes: rest === undefined ? undefined : rest * 60,
          paidVacationMinutes: paidVacationHours === undefined ? undefined : paidVacationHours * 60,
          salaryVacationSourceReference: formOptional(data, "salaryVacationSourceReference"),
          vacationRequestId: current?.vacationRequestId,
          salaryIncludedHolidayCents: formMoney(
            data,
            "salaryIncludedHolidayCents",
            true,
          ),
          salaryIncludedSickCents: formMoney(
            data,
            "salaryIncludedSickCents",
            true,
          ),
          insurablePaidLeaveMinutes:
            paidLeaveHours === undefined ? undefined : paidLeaveHours * 60,
          historicalNonOvertimeWagesCents: formMoney(
            data,
            "historicalNonOvertimeWagesCents",
            true,
          ),
          workedOrEarned: minutes > 0 || formCheck(data, "workedOrEarned"),
          notes: formOptional(data, "notes"),
        };
        await save({
          societyId,
          id: value?._id,
          employeeId: formText(data, "employeeId"),
          fields,
        });
        onSaved();
      }}
    >
      <p>
        Record full Sunday–Saturday weeks and the required preceding history,
        including days with zero work. Hours worked automatically count as a
        worked day. For zero-hour history, confirm whether wages were earned.
        The engine determines overtime and leave eligibility.
      </p>
      <div className="payroll-calculator__form-grid">
        <EmployeeInput employees={employees} employeeId={value?.employeeId} />
        <TextInput
          label="Work date"
          name="date"
          type="date"
          value={current?.date ?? today}
          required
        />
        <TextInput
          label="Hours worked"
          name="hours"
          type="number"
          value={(current?.minutes ?? 0) / 60}
          required
        />
        <TextInput label="Paid annual vacation hours included in salary" name="paidVacationHours" type="number" value={current?.paidVacationMinutes === undefined ? undefined : current.paidVacationMinutes / 60} hint="Approved annual leave already paid inside fixed salary. These are not worked overtime hours and do not add a second cash payment." />
        <TextInput label="Paid annual vacation source reference" name="salaryVacationSourceReference" value={current?.salaryVacationSourceReference} hint="Reference the approved leave or reviewed source. Use the vacation tracker to create an owned approval link; hourly vacation cash uses the explicit accrued-vacation payout." />
        {current?.vacationRequestId && <p>Linked to an approved vacation request. Payroll records its pay without deducting leave time again.</p>}
        <CheckInput
          label="Statutory holiday"
          name="holiday"
          checked={current?.holiday}
        />
        <SelectInput
          label="Sick leave"
          name="sickLeave"
          value={current?.sickLeave}
          optional
          choices={[
            { value: "paid", label: "Paid sick day" },
            { value: "unpaid", label: "Unpaid sick day" },
          ]}
        />
        <TextInput
          label="Rest period premium hours"
          name="restHours"
          type="number"
          hint="Ordinary minutes during weekly rest requiring 1.5×, excluding time already paid at overtime or holiday premium."
          value={
            current?.restPremiumMinutes === undefined
              ? undefined
              : current.restPremiumMinutes / 60
          }
        />
        <MoneyInput
          label="Holiday pay already included in salary"
          name="salaryIncludedHolidayCents"
          value={current?.salaryIncludedHolidayCents}
          hint="Required for a salaried statutory holiday, including an explicit zero, to avoid duplicate pay."
        />
        <MoneyInput
          label="Sick pay already included in salary"
          name="salaryIncludedSickCents"
          value={current?.salaryIncludedSickCents}
          hint="Required for salaried paid sick leave, including an explicit zero."
        />
        <TextInput
          label="Insurable paid leave hours"
          name="paidLeaveHours"
          type="number"
          value={
            current?.insurablePaidLeaveMinutes === undefined
              ? undefined
              : current.insurablePaidLeaveMinutes / 60
          }
          hint="Document actual insurable paid leave hours separately from hours worked."
        />
        <MoneyInput
          label="Historical non-overtime wages"
          name="historicalNonOvertimeWagesCents"
          value={current?.historicalNonOvertimeWagesCents}
          hint="For historical work/leave context only; this is not a new payment."
        />
        <CheckInput
          label="Earned wages on a zero-work day"
          name="workedOrEarned"
          checked={current?.minutes === 0 && current.workedOrEarned}
        />
        <TextInput label="Work notes" name="notes" value={current?.notes} />
      </div>
    </SourceForm>
  );
}

export const YTD_LABELS: Record<keyof PayrollDeductionYtd, string> = {
  regularTaxableCents: "Regular taxable earnings",
  regularPensionableCents: "Regular pensionable earnings",
  regularInsurableCents: "Regular insurable earnings",
  bonusTaxableCents: "Bonus taxable earnings",
  bonusPensionableCents: "Bonus pensionable earnings",
  bonusInsurableCents: "Bonus insurable earnings",
  cppCents: "Employee CPP",
  cpp2Cents: "Employee CPP2",
  eiCents: "Employee EI",
  employerEiCents: "Employer EI",
  bonusCppCents: "CPP on bonuses",
  bonusEiCents: "EI on bonuses",
  cppAdditionalRegularCents: "Additional CPP on regular earnings",
  cppAdditionalBonusCents: "Additional CPP on bonuses",
  registeredPlanCents: "Registered plan deductions",
  unionDuesCents: "Union dues",
  maintenanceCents: "Maintenance deductions",
  bonusRegisteredPlanCents: "Registered plan on bonuses",
  regularTaxCents: "Regular income tax",
  bonusTaxCents: "Bonus income tax",
  additionalTaxCents: "Additional income tax",
  regularFederalTaxCents: "Regular federal tax component",
  regularProvincialTaxCents: "Regular provincial tax component",
  bonusFederalTaxCents: "Bonus federal tax component",
  bonusProvincialTaxCents: "Bonus provincial tax component",
};
export function PayrollOpeningForm({
  societyId,
  year,
  employees,
  runs,
  value,
  onSaved,
  onCancel,
}: {
  societyId: string;
  year: number;
  employees: PayrollPickerRow[];
  runs: PayrollPickerRow[];
  value?: PayrollRow<OpeningBalanceFields>;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const save = useMutation(api.payrollCalculation.saveOpeningBalance),
    current = payrollFields(value);
  return (
    <SourceForm
      title="Opening balance"
      onCancel={onCancel}
      onSave={async (data) => {
        const ytd = Object.fromEntries(
          Object.keys(YTD_LABELS).map((key) => [
            key,
            formMoney(
              data,
              key,
              key.includes("Federal") || key.includes("Provincial"),
            ),
          ]),
        ) as PayrollDeductionYtd;
        const fields: OpeningBalanceFields = {
          provinceOfEmployment: formOptional(
            data,
            "openingProvinceOfEmployment",
          ),
          employerCppCents: formMoney(data, "employerCppCents", true),
          employerCpp2Cents: formMoney(data, "employerCpp2Cents", true),
          year: formNumber(data, "year")!,
          coveredThroughDate: formText(data, "coveredThroughDate"),
          sameEmployerConfirmed: formCheck(data, "sameEmployerConfirmed"),
          ytd,
          insurableHours: formNumber(data, "insurableHours")!,
          cashPaidCents: formMoney(data, "cashPaidCents")!,
          netPaidCents: formMoney(data, "netPaidCents")!,
          vacationBalanceCents: formMoney(data, "vacationBalanceCents")!,
          workSafeAssessableCents: formMoney(data, "workSafeAssessableCents")!,
          sickPaidDaysUsed: formNumber(data, "sickPaidDaysUsed")!,
          sickUnpaidDaysUsed: formNumber(data, "sickUnpaidDaysUsed")!,
          sourceProvider: formOptional(data, "sourceProvider"),
          sourceReference: formText(data, "sourceReference"),
          representedPayRunIds: data.getAll("representedPayRunIds").map(String),
        };
        await save({
          societyId,
          id: value?._id,
          employeeId: formText(data, "employeeId"),
          fields,
        });
        onSaved();
      }}
    >
      <p>
        These balances belong to this legal employer and payment year. A
        confirmed zero opening is appropriate only when there is no earlier
        payroll for this employer. Unknown federal/provincial splits may be left
        blank; combined tax remains authoritative.
      </p>
      <div className="payroll-calculator__form-grid">
        <EmployeeInput employees={employees} employeeId={value?.employeeId} />
        <TextInput
          label="Opening payment year"
          name="year"
          type="number"
          value={current?.year ?? year}
          required
        />
        <TextInput
          label="Opening covered through"
          name="coveredThroughDate"
          type="date"
          value={current?.coveredThroughDate}
          required
        />
        <TextInput
          label="Opening source provider"
          name="sourceProvider"
          value={current?.sourceProvider}
        />
        <TextInput
          label="Opening source reference"
          name="sourceReference"
          value={current?.sourceReference}
          required
        />
        <CheckInput
          label="Opening is complete for this legal employer and year"
          name="sameEmployerConfirmed"
          checked={current?.sameEmployerConfirmed}
        />
        {Object.entries(YTD_LABELS).map(([key, label]) => (
          <MoneyInput
            key={key}
            label={label}
            name={key}
            value={
              current?.ytd[key as keyof PayrollDeductionYtd] ??
              (key.includes("Federal") || key.includes("Provincial")
                ? undefined
                : 0)
            }
          />
        ))}
        <SelectInput
          label="Opening province of employment"
          name="openingProvinceOfEmployment"
          value={current?.provinceOfEmployment}
          optional
          choices={[
            "BC",
            "AB",
            "SK",
            "MB",
            "ON",
            "QC",
            "NB",
            "NS",
            "PE",
            "NL",
            "YT",
            "NT",
            "NU",
          ]}
        />
        <MoneyInput
          label="Opening employer CPP"
          name="employerCppCents"
          value={current?.employerCppCents}
        />
        <MoneyInput
          label="Opening employer CPP2"
          name="employerCpp2Cents"
          value={current?.employerCpp2Cents}
        />
        <TextInput
          label="Opening insurable hours"
          name="insurableHours"
          type="number"
          value={current?.insurableHours ?? 0}
        />
        <MoneyInput
          label="Opening cash paid"
          name="cashPaidCents"
          value={current?.cashPaidCents ?? 0}
        />
        <MoneyInput
          label="Opening net paid"
          name="netPaidCents"
          value={current?.netPaidCents ?? 0}
        />
        <MoneyInput
          label="Opening vacation balance"
          name="vacationBalanceCents"
          value={current?.vacationBalanceCents ?? 0}
        />
        <MoneyInput
          label="Opening WorkSafe assessable earnings"
          name="workSafeAssessableCents"
          value={current?.workSafeAssessableCents ?? 0}
        />
        <TextInput
          label="Paid sick days already used"
          name="sickPaidDaysUsed"
          type="number"
          value={current?.sickPaidDaysUsed ?? 0}
        />
        <TextInput
          label="Unpaid sick days already used"
          name="sickUnpaidDaysUsed"
          type="number"
          value={current?.sickUnpaidDaysUsed ?? 0}
        />
      </div>
      <h3>Recorded runs already represented by this opening</h3>
      <p>
        Only select existing runs already included above. Unselected runs are
        added separately.
      </p>
      <RecordedRunsPicker name="representedPayRunIds" runs={runs} chosen={current?.representedPayRunIds ?? []} />
    </SourceForm>
  );
}

export function PayrollEarningCodeForm({
  societyId,
  value,
  onSaved,
  onCancel,
}: {
  societyId: string;
  value?: PayrollRow<EarningCodeFields>;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const save = useMutation(api.payrollCalculation.saveEarningCode),
    current = payrollFields(value);
  return (
    <SourceForm
      title="Earning code"
      onCancel={onCancel}
      onSave={async (data) => {
        const classifications = Object.fromEntries(
          [
            "cash",
            "taxable",
            "pensionable",
            "insurable",
            "vacationable",
            "eht",
            "workSafe",
          ].map((key) => [key, formCheck(data, key)]),
        ) as EarningCodeFields["classifications"];
        await save({
          societyId,
          id: value?._id,
          fields: {
            code: formText(data, "code"),
            name: formText(data, "name"),
            paymentKind: formText(
              data,
              "paymentKind",
            ) as EarningCodeFields["paymentKind"],
            classifications,
            classificationEvidence: formText(data, "classificationEvidence"),
            active: formCheck(data, "active"),
          },
        });
        onSaved();
      }}
    >
      <div className="payroll-calculator__form-grid">
        <TextInput
          label="Earning code"
          name="code"
          value={current?.code}
          required
        />
        <TextInput
          label="Earning name"
          name="name"
          value={current?.name}
          required
        />
        <SelectInput
          label="Payment classification"
          name="paymentKind"
          value={current?.paymentKind ?? "regular"}
          choices={[
            "regular",
            "bonus",
            "benefit",
            "reimbursement",
            "vacation",
            "other",
          ]}
        />
        <TextInput
          label="Classification evidence"
          name="classificationEvidence"
          value={current?.classificationEvidence}
          required
        />
        {(
          [
            "cash",
            "taxable",
            "pensionable",
            "insurable",
            "vacationable",
            "eht",
            "workSafe",
          ] as const
        ).map((key) => (
          <CheckInput
            key={key}
            label={
              key === "workSafe"
                ? "WorkSafe assessable"
                : key === "eht"
                  ? "EHT remuneration"
                  : key
            }
            name={key}
            checked={current?.classifications[key]}
          />
        ))}
        <CheckInput
          label="Earning code active"
          name="active"
          checked={current?.active ?? true}
        />
      </div>
      <p>
        A payment label alone does not determine its tax or reporting
        classification. Record the evidence behind these bases.
      </p>
    </SourceForm>
  );
}
