import { useMemo, useState } from "react";
import { Users } from "lucide-react";
import { FIELD_TYPES, RecordListTable, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import type { PayrollCalculationPreview } from "../../../shared/payrollCalculation";
import { payrollPayTable, type PayrollPayTableRow } from "../../../shared/payrollRunSummary";
import { Money } from "../../components/Money";
import { StatTile } from "../../components/StatTile";
import { Badge, Drawer } from "../../components/ui";
import { formatDate, pluralize } from "../../lib/format";
import { PayrollEmployeeDetail } from "./PayrollEmployeeDetail";

const money = (name: string, label: string, description: string, isVisible = true) => ({
  name,
  label,
  description,
  fieldType: FIELD_TYPES.CURRENCY,
  size: 130,
  isVisible,
  aggregate: "sum" as const,
  config: { isCents: true },
});

const PAY_TABLE = staticRecordTable({
  id: "payroll:run-pay-table",
  nameSingular: "payrollPayTableRow",
  namePlural: "payrollPayTableRows",
  labelSingular: "Employee",
  labelPlural: "Employees",
  labelIdentifierFieldName: "name",
  viewName: "Pay table",
  openRecordIn: "drawer",
  fields: [
    { name: "name", label: "Employee", description: "Who is paid in this run. Open a row for the full breakdown.", fieldType: FIELD_TYPES.TEXT, size: 200 },
    { name: "regularHours", label: "Regular hours", description: "Hours worked at the regular rate in the pay period.", fieldType: FIELD_TYPES.NUMBER, size: 110, aggregate: "sum" },
    { name: "overtimeHours", label: "Overtime hours", description: "Hours paid at time and a half or double time.", fieldType: FIELD_TYPES.NUMBER, size: 110, isVisible: false, aggregate: "sum" },
    money("grossCents", "Gross earnings", "Earnings this period before deductions, including vacation and holiday pay."),
    money("cppCents", "CPP", "Employee Canada Pension Plan contributions, including CPP2.", false),
    money("eiCents", "EI", "Employee Employment Insurance premiums.", false),
    money("incomeTaxCents", "Income tax", "Federal and B.C. income tax withheld.", false),
    money("otherDeductionsCents", "Other deductions", "Union dues, registered plans and other amounts withheld.", false),
    money("deductionsCents", "Employee deductions", "Everything withheld from the employee: CPP, EI, income tax and other deductions."),
    money("netCents", "Net pay", "What the employee takes home: gross earnings less deductions."),
    money("employerContributionsCents", "Employer CPP and EI", "The employer's own CPP, CPP2 and EI, paid on top of gross.", false),
    money("employerCostCents", "Employer cost", "Gross plus every employer cost: CPP, EI, WorkSafeBC, EHT, vacation accrued and benefits."),
    { name: "status", label: "Status", description: "Anything to fix before the run can be approved.", fieldType: FIELD_TYPES.TEXT, size: 170 },
  ],
});

type PayTableRecord = Omit<PayrollPayTableRow, "statuses"> & { _id: string; status: string; row: PayrollPayTableRow };

function Statuses({ row }: { row: PayrollPayTableRow }) {
  if (!row.statuses.length) return <span className="muted">Ready</span>;
  return (
    <span className="payroll-pay-table__statuses">
      {row.statuses.map((status) => (
        <span key={status.label} title={status.detail}>
          <Badge tone={status.tone}>{status.label}</Badge>
        </span>
      ))}
    </span>
  );
}

/**
 * The run at a glance: a summary card (period, pay date, people and totals)
 * and a table with one row per employee. A row opens that employee's full
 * breakdown in a side panel (a bottom sheet on phones).
 */
export function PayrollPayTable({
  societyId,
  result,
  frozen,
}: {
  societyId: string;
  result: PayrollCalculationPreview;
  frozen: boolean;
}) {
  const { rows, summary } = useMemo(() => payrollPayTable(result), [result]);
  const records = useMemo<PayTableRecord[]>(
    () => rows.map((row) => ({ ...row, _id: row.employeeId, status: row.statuses.map((status) => status.label).join(", ") || "Ready", row })),
    [rows],
  );
  const [openId, setOpenId] = useState<string | null>(null);
  const employee = openId ? result.employees.find((entry) => entry.employeeId === openId) ?? null : null;
  return (
    <section className="payroll-pay-table" aria-label="Pay table">
      <div className="card payroll-pay-table__summary">
        <div className="card__head">
          <h2 className="card__title">
            Pay period {formatDate(summary.periodStart)} to {formatDate(summary.periodEnd)}
          </h2>
          <span className="card__subtitle">
            Paid {formatDate(summary.payDate)} · {pluralize(summary.people, "person", "people")}
            {summary.needsAttentionCount ? ` · ${summary.needsAttentionCount} need attention` : ""}
          </span>
        </div>
        <div className="card__body stat-grid payroll-pay-table__totals">
          <StatTile compact label="Total gross" value={<Money cents={summary.grossCents} currency="CAD" />} />
          <StatTile compact label="Total deductions" value={<Money cents={summary.deductionsCents} currency="CAD" />} />
          <StatTile compact label="Total net pay" value={<Money cents={summary.netCents} currency="CAD" />} />
          <StatTile compact label="Total employer cost" value={<Money cents={summary.employerCostCents} currency="CAD" />} />
        </div>
        {summary.incompleteCount > 0 && (
          <p className="muted payroll-pay-table__note">
            {pluralize(summary.incompleteCount, "person", "people")} can't be calculated yet, so the totals leave out their deductions and net pay.
          </p>
        )}
      </div>
      <RecordListTable<PayTableRecord>
        variant="card"
        table={PAY_TABLE}
        tableId="payroll-run-pay-table"
        label="Pay table"
        icon={<Users size={14} />}
        records={records}
        showTotals
        onOpen={(record) => setOpenId(record.employeeId)}
        // Rows open the breakdown straight away, not the generic preview first.
        openRecordId={openId}
        renderCell={({ record, field }) => {
          if (field.name === "status") return <Statuses row={record.row} />;
          if (field.name === "regularHours")
            return record.regularHours === null ? <span className="muted">None</span> : <span className="num">{record.regularHours.toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>;
          if (field.name === "overtimeHours") return <span className="num">{record.overtimeHours.toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>;
          if (["deductionsCents", "netCents", "employerContributionsCents", "employerCostCents"].includes(field.name)) {
            const value = record[field.name as "deductionsCents"];
            return value === null ? <span className="muted">Not yet</span> : <Money cents={value} currency="CAD" />;
          }
          return undefined;
        }}
        renderPhoneCard={(record, { open, selecting }) => (
          <RecordTablePhoneCard
            title={record.name}
            badge={record.row.statuses[0] ? <Badge tone={record.row.statuses[0].tone}>{record.row.statuses[0].label}</Badge> : undefined}
            meta={[
              record.netCents === null ? "Net not yet" : <>Net <Money key="net" cents={record.netCents} currency="CAD" /></>,
              <>Gross <Money key="gross" cents={record.grossCents} currency="CAD" /></>,
            ]}
            onOpen={open}
            selecting={selecting}
          />
        )}
        emptyState={<p className="muted">Choose who is paid in this run to see their pay.</p>}
      />
      <Drawer
        open={Boolean(employee)}
        onClose={() => setOpenId(null)}
        title={employee ? employee.employeeName : "Employee pay"}
        size="wide"
      >
        {employee && (
          <PayrollEmployeeDetail
            societyId={societyId}
            result={result}
            employee={employee}
            frozen={frozen}
          />
        )}
      </Drawer>
    </section>
  );
}
