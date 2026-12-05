import { CalendarCheck } from "lucide-react";
import { FIELD_TYPES, RecordListTable, RecordTableEmpty, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import type {
  CalculationInput,
  EarningCodeFields,
} from "../../../shared/payrollCalculation";
import { Money } from "../../components/Money";
import { formatDate } from "../../lib/format";
import { PayrollRunForm, type PayrollRecordSummary } from "./PayrollRunForm";
import { PayrollPreview, PayrollSavedReview } from "./PayrollRunReview";
import { PayrollQueryBoundary, type PayrollRow } from "./payrollUi";
import type { PayrollRecurringOverride } from "../../../shared/payrollRecurring";
import type { PayrollPickerRow } from "./PayrollSourceForms";
import { PAYROLL_RUN_TYPE_LABELS, PAYROLL_STATUS, PayrollStatusBadge, payrollRunTypeLabel } from "./payrollStatus";

export function PayrollCalculateView({
  societyId,
  today,
  employees,
  codes,
  records,
  initial,
  input,
  draftId,
  formVersion,
  previewAttempt,
  canWrite,
  onNew,
  onPreview,
  onChanged,
  onRetry,
  onSaved,
  onOverride,
}: {
  societyId: string;
  today: string;
  employees: PayrollPickerRow[];
  codes: PayrollRow<EarningCodeFields>[];
  records: PayrollRecordSummary[];
  initial?: CalculationInput;
  input?: CalculationInput;
  draftId?: string;
  formVersion: number;
  previewAttempt: number;
  canWrite: boolean;
  onNew: () => void;
  onPreview: (input: CalculationInput) => void;
  onChanged: () => void;
  onRetry: () => void;
  onSaved: (id: string) => void;
  /** Skip or change a recurring item for this run only. */
  onOverride?: (next: PayrollRecurringOverride[]) => void;
}) {
  return (
    <>
      <div className="payroll-calculator__actions">
        <button
          type="button"
          className="btn"
          disabled={!canWrite}
          onClick={onNew}
        >
          New calculation
        </button>
        {draftId && <span>Editing a saved draft</span>}
      </div>
      <PayrollRunForm
        key={formVersion}
        societyId={societyId}
        today={today}
        employees={employees}
        codes={codes}
        records={records}
        value={initial}
        canWrite={canWrite}
        onPreview={onPreview}
        onChanged={onChanged}
      />
      {input && (
        <PayrollQueryBoundary
          // A one-run change to a recurring item recalculates in place, so the open breakdown stays open.
          key={`${JSON.stringify({ ...input, recurringOverrides: undefined })}:${previewAttempt}`}
          label="Payroll preview"
          onRetry={onRetry}
        >
          <PayrollPreview
            societyId={societyId}
            input={input}
            draftId={draftId}
            canWrite={canWrite}
            onSaved={onSaved}
            onOverride={onOverride}
          />
        </PayrollQueryBoundary>
      )}
    </>
  );
}

const SAVED_TABLE = staticRecordTable({
  id: "payroll:saved-calculations",
  nameSingular: "payrollCalculation",
  namePlural: "payrollCalculations",
  labelSingular: "Pay run",
  labelPlural: "Pay runs",
  labelIdentifierFieldName: "payDate",
  viewName: "Saved pay runs",
  sorts: [{ field: "payDate", direction: "desc" }],
  fields: [
    { name: "payDate", label: "Pay date", description: "The day employees are paid.", fieldType: FIELD_TYPES.DATE, size: 130 },
    {
      name: "runType",
      label: "Type",
      description: "Regular pay, a bonus, an off-cycle or final pay, or a correction.",
      fieldType: FIELD_TYPES.SELECT,
      size: 140,
      config: { options: Object.entries(PAYROLL_RUN_TYPE_LABELS).map(([value, label]) => ({ value, label, color: "gray" })) },
    },
    { name: "period", label: "Pay period", description: "The work dates this run pays for.", fieldType: FIELD_TYPES.TEXT, size: 200 },
    { name: "people", label: "People", description: "How many employees are paid.", fieldType: FIELD_TYPES.NUMBER, size: 90 },
    { name: "netCents", label: "Net pay", description: "Total take-home pay.", fieldType: FIELD_TYPES.CURRENCY, size: 130, config: { isCents: true } },
    { name: "employerCostCents", label: "Employer cost", description: "Gross plus every employer cost.", fieldType: FIELD_TYPES.CURRENCY, size: 140, config: { isCents: true } },
    {
      name: "status",
      label: "Status",
      description: "Draft, approved, finalized or reversed.",
      fieldType: FIELD_TYPES.SELECT,
      size: 130,
      config: { options: Object.entries(PAYROLL_STATUS).map(([value, entry]) => ({ value, label: entry.label, color: entry.tone === "success" ? "green" : entry.tone === "info" ? "blue" : entry.tone === "danger" ? "red" : "gray" })) },
    },
    { name: "toFix", label: "To fix", description: "Problems that block approval.", fieldType: FIELD_TYPES.NUMBER, size: 90 },
  ],
});

type SavedRecord = {
  _id: string;
  payDate: string;
  runType: string;
  period: string;
  people: number;
  netCents: number | null;
  employerCostCents: number | null;
  status: string;
  toFix: number;
};

export function PayrollRecordsView({
  societyId,
  year,
  today,
  records,
  recordId,
  canWrite,
  onOpen,
  onNew,
  onEdit,
  onReplacement,
}: {
  societyId: string;
  year: number;
  today: string;
  records: PayrollRecordSummary[];
  recordId: string | null;
  canWrite: boolean;
  onOpen: (id?: string) => void;
  onNew?: () => void;
  onEdit: (input: CalculationInput, id: string) => void;
  onReplacement: (input: CalculationInput) => void;
}) {
  const rows: SavedRecord[] = records.map((record) => ({
    _id: record._id,
    payDate: record.payDate,
    runType: record.runType,
    period: `${formatDate(record.periodStart)} to ${formatDate(record.periodEnd)}`,
    people: record.employeeIds.length,
    netCents: record.totals?.netCents ?? null,
    employerCostCents: record.totals?.employerCostCents ?? null,
    status: record.status,
    toFix: record.blockerCount ?? 0,
  }));
  return (
    <section aria-label="Saved calculations">
      <h2>Saved pay runs, {year}</h2>
      {recordId ? (
        <>
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => onOpen()}
          >
            Back to saved pay runs
          </button>
          <PayrollSavedReview
            key={recordId}
            societyId={societyId}
            id={recordId}
            today={today}
            canWrite={canWrite}
            onEdit={onEdit}
            onReplacement={onReplacement}
          />
        </>
      ) : (
        <RecordListTable<SavedRecord>
          variant="card"
          table={SAVED_TABLE}
          tableId="payroll-saved-calculations"
          label="Saved pay runs"
          icon={<CalendarCheck size={14} />}
          records={rows}
          onOpen={(record) => onOpen(record._id)}
          renderCell={({ record, field }) => {
            if (field.name === "status") return <PayrollStatusBadge status={record.status} />;
            if (field.name === "runType") return payrollRunTypeLabel(record.runType);
            if (field.name === "toFix") return record.toFix ? <span className="num">{record.toFix}</span> : <span className="muted">None</span>;
            if (field.name === "netCents" || field.name === "employerCostCents") {
              const value = record[field.name];
              return value === null ? <span className="muted">—</span> : <Money cents={value} currency="CAD" />;
            }
            return undefined;
          }}
          renderPhoneCard={(record, { open, selecting }) => (
            <RecordTablePhoneCard
              title={`${payrollRunTypeLabel(record.runType)}, ${formatDate(record.payDate)}`}
              badge={<PayrollStatusBadge status={record.status} />}
              meta={[
                record.netCents === null ? "" : <>Net <Money key="net" cents={record.netCents} currency="CAD" /></>,
                `${record.people} ${record.people === 1 ? "person" : "people"}`,
              ]}
              detail={[record.period]}
              onOpen={open}
              selecting={selecting}
            />
          )}
          emptyState={
            <RecordTableEmpty
              title={`No saved pay runs in ${year}`}
              description="Calculate a pay run and save it as a draft. It shows here until it is approved and finalized."
              action={canWrite && onNew ? <button type="button" className="btn btn--accent btn--sm" onClick={onNew}>New calculation</button> : undefined}
            />
          }
        />
      )}
    </section>
  );
}
