import { Fragment, useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { Download, FileSpreadsheet, FileText } from "lucide-react";
import { api } from "@/lib/convexApi";
import {
  buildEmployeeRoster,
  buildEmployerCostReport,
  buildPayrollRegister,
  buildPayrollSummary,
  buildSourceDeductionsReport,
  payrollReportTextRows,
  type PayrollCalculationCosts,
  type PayrollReport,
  type PayrollReportCell,
  type PayrollReportColumn,
  type PayrollReportEmployee,
  type PayrollReportId,
  type PayrollReportRateChange,
  type PayrollReportRange,
} from "../../../shared/payrollReports";
import type { EmployeeProfileFields } from "../../../shared/payrollCalculation";
import { PAYROLL_PEOPLE_REPORT_REFUSAL, payrollReportListsPeople } from "../../../shared/payrollPeopleAccess";
import { Menu } from "../../components/Menu";
import { Money } from "../../components/Money";
import { Select } from "../../components/Select";
import { useToast } from "../../components/Toast";
import { Banner, EmptyState, SkeletonRows } from "../../components/ui";
import { Segmented } from "../../components/primitives";
import { usePermissions } from "../../hooks/usePermissions";
import { formatDate } from "../../lib/format";
import { useIsMobile } from "../../lib/useIsMobile";
import { downloadTableExport, rememberExportFormat, type TableExportFormat } from "../../lib/tableExport";
import type { XlsxColumn, XlsxRowInput, XlsxSheet } from "../../lib/xlsx/types";
import type { BrandedReportData } from "../financials/reports/brandedReportTypes";
import { ReportPdfDownload } from "../financials/reports/ReportPdfDownload";
import { ReportControl } from "../financials/components/FinanceReportControls";
import { PeriodControl } from "../financials/reports/ReportToolbar";
import { presetRange, type RangePreset } from "../financials/reports/reportPeriods";
import type { PayrollWorkspace } from "../businessRegisters/types";
import type { PayrollRecordSummary } from "./PayrollRunForm";
import { usePayrollPages, type PayrollRow } from "./payrollUi";

/**
 * The shared period control's presets that suit payroll. Payroll runs on the
 * calendar year (T4 slips, CPP and EI maximums), so quarters and years here
 * are calendar ones, whatever the books' fiscal year.
 */
const PAYROLL_PERIOD_PRESETS: readonly RangePreset[] = ["this-month", "last-month", "this-quarter", "last-quarter", "ytd", "last-year", "last-12", "custom"];
const CALENDAR_YEAR = 1;

const REPORTS: Array<{ id: PayrollReportId; label: string; description: string }> = [
  { id: "register", label: "Payroll register", description: "Every pay run and what each person was paid and had withheld." },
  { id: "summary", label: "Payroll summary", description: "Totals by employee, with the T4 box amounts; a full calendar year is compared with the T4 slips." },
  { id: "deductions", label: "Source deductions", description: "CPP, EI and income tax, employee and employer shares, to check a CRA remittance against." },
  { id: "employer_costs", label: "Employer costs", description: "What payroll cost the employer: CPP, EI, EHT, WorkSafeBC, vacation and benefits." },
  { id: "roster", label: "Employee roster", description: "Who was employed in the period, hires, departures and pay rates." },
];

const yearsIn = (range: PayrollReportRange) => {
  const first = Number(range.from.slice(0, 4)), last = Number(range.to.slice(0, 4));
  return Number.isInteger(first) && Number.isInteger(last) && last >= first && last - first < 3 ? Array.from({ length: last - first + 1 }, (_, index) => first + index) : [];
};

function cellText(column: PayrollReportColumn, value: PayrollReportCell | undefined) {
  if (value === null || value === undefined || value === "") return "";
  if (column.kind === "money" && typeof value === "number") return new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(value / 100);
  if (column.kind === "date" && typeof value === "string") return formatDate(value);
  return String(value);
}

function CellValue({ column, value }: { column: PayrollReportColumn; value: PayrollReportCell | undefined }) {
  if (value === null || value === undefined || value === "") return <span className="muted">—</span>;
  if (column.kind === "money" && typeof value === "number") return <Money cents={value} currency="CAD" />;
  if (column.kind === "date" && typeof value === "string") return <>{formatDate(value)}</>;
  return <>{typeof value === "number" ? value.toLocaleString("en-CA") : value}</>;
}

function reportSheet(report: PayrollReport, title: string[]): XlsxSheet {
  const columns: XlsxColumn[] = report.columns.map((column) =>
    column.kind === "money" ? { header: column.label, type: "accounting", cents: true, currency: "CAD" } : column.kind === "date" ? { header: column.label, type: "date" } : column.kind === "number" ? { header: column.label, type: "number" } : { header: column.label },
  );
  const rows: XlsxRowInput[] = report.rows.map((row) => {
    const cells = report.columns.map((column) => {
      const value = row.cells[column.key];
      return value === undefined || value === "" ? null : value;
    });
    return row.kind === "data" ? cells : { cells, style: row.kind };
  });
  return { name: report.title.slice(0, 31), columns, rows, title };
}

function reportPdf(report: PayrollReport, filterSummary: string[]): BrandedReportData {
  return {
    title: report.title,
    subtitle: report.subtitle,
    currency: "CAD",
    filterSummary,
    columns: report.columns.map((column, index) => ({ key: column.key, label: column.label, align: column.kind === "money" || column.kind === "number" ? "right" as const : "left" as const, width: index === 0 ? 2 : undefined })),
    rows: report.rows.map((row) => ({ key: row.key, kind: row.kind, cells: report.columns.map((column) => cellText(column, row.cells[column.key])) })),
    warnings: report.notes,
  };
}

function ExportMenu({ report, fileName, title }: { report: PayrollReport; fileName: string; title: string[] }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async (format: TableExportFormat) => {
    if (busy) return;
    setBusy(true);
    try {
      const name = await downloadTableExport(fileName, format, { title: title[0], textRows: () => payrollReportTextRows(report), sheet: () => reportSheet(report, title) });
      rememberExportFormat(format);
      toast.success("Downloaded", name);
    } catch (error) {
      toast.error("Download failed", error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Menu
      align="right"
      trigger={
        <button type="button" className="btn btn--sm" disabled={busy} aria-busy={busy || undefined} aria-label={`Download ${report.title.toLowerCase()}`}>
          <Download size={14} aria-hidden="true" /> Download
        </button>
      }
      sections={[{ id: "download", items: [
        { id: "xlsx", label: "Excel (.xlsx)", icon: <FileSpreadsheet size={14} />, onSelect: () => void run("xlsx") },
        { id: "csv", label: "CSV", icon: <FileText size={14} />, onSelect: () => void run("csv") },
      ] }]}
    />
  );
}

function ReportTable({ report }: { report: PayrollReport }) {
  return (
    <div className="payroll-report__scroll" role="region" aria-label={`${report.title} table`} tabIndex={0}>
      <table className="table table--report payroll-report__table">
        <thead>
          <tr>
            {report.columns.map((column) => (
              <th key={column.key} scope="col" className={column.kind === "money" || column.kind === "number" ? "num" : undefined} title={column.description}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {report.rows.map((row) =>
            row.kind === "section" ? (
              <tr key={row.key} className="payroll-report__section">
                <th scope="colgroup" colSpan={report.columns.length}>{row.cells.label}</th>
              </tr>
            ) : (
              <tr key={row.key} className={row.kind === "data" ? undefined : `payroll-report__${row.kind}`}>
                {report.columns.map((column, index) =>
                  index === 0 ? (
                    <th key={column.key} scope="row">{row.cells[column.key]}</th>
                  ) : (
                    <td key={column.key} className={column.kind === "money" || column.kind === "number" ? "num" : undefined}>
                      <CellValue column={column} value={row.cells[column.key]} />
                    </td>
                  ),
                )}
              </tr>
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}

/** Phones: each row is a card with its name and main amount; the rest open beneath it. */
function ReportCards({ report }: { report: PayrollReport }) {
  const primary = report.columns.find((column) => column.key === report.primaryKey);
  // Every column opens beneath the card, the headline amount too, so it is named.
  const rest = report.columns.slice(1);
  return (
    <div className="payroll-report__cards">
      {report.rows.map((row) =>
        row.kind === "section" ? (
          <h3 key={row.key} className="payroll-report__card-section">{row.cells.label}</h3>
        ) : (
          <details key={row.key} className={`payroll-report__card payroll-report__card--${row.kind}`}>
            <summary>
              <span className="payroll-report__card-label">{row.cells.label}</span>
              {primary && (
                <span className="payroll-report__card-amount">
                  <CellValue column={primary} value={row.cells[primary.key]} />
                </span>
              )}
            </summary>
            <dl>
              {rest.map((column) => (
                <Fragment key={column.key}>
                  <dt>{column.label}</dt>
                  <dd className={column.kind === "money" || column.kind === "number" ? "num" : undefined}>
                    <CellValue column={column} value={row.cells[column.key]} />
                  </dd>
                </Fragment>
              ))}
            </dl>
          </details>
        ),
      )}
    </div>
  );
}

type Employee = PayrollReportEmployee & { _id: string };

/**
 * Payroll reports for a period: register, summary (T4), source deductions,
 * employer costs and the employee roster, each on screen and as CSV, Excel
 * and a branded PDF. Built from the payroll register's runs that the page
 * already loaded; employer costs and pay-rate history add the calculated
 * runs' summaries and payroll profiles, read only for the report that needs
 * them.
 */
export function PayrollReportsPanel({ societyId, workspace }: { societyId: string; workspace: PayrollWorkspace | undefined }) {
  const permissions = usePermissions();
  const canReadPeople = permissions.can("employees:read");
  const isMobile = useIsMobile();
  const today = workspace?.today ?? "";
  const [reportId, setReportId] = useState<PayrollReportId>("register");
  const [preset, setPreset] = useState<RangePreset>("last-month");
  const [custom, setCustom] = useState<PayrollReportRange>({ from: "", to: "" });
  const [registerBy, setRegisterBy] = useState<"run" | "employee">("run");
  const [deductionsBy, setDeductionsBy] = useState<"period" | "run">("period");
  const range = useMemo<PayrollReportRange | null>(() => {
    if (!today) return null;
    if (preset !== "custom") return presetRange(preset, today, CALENDAR_YEAR);
    return /^\d{4}-\d{2}-\d{2}$/.test(custom.from) && /^\d{4}-\d{2}-\d{2}$/.test(custom.to) && custom.from <= custom.to ? custom : null;
  }, [custom, preset, today]);
  const years = range ? yearsIn(range) : [];
  // Calculated runs' extra employer costs, only for that report (at most two years).
  const wantsCosts = reportId === "employer_costs" && canReadPeople;
  const costsYearA = usePayrollPages<PayrollRecordSummary>(wantsCosts && years[0] ? { societyId, collection: "calculations", year: years[0] } : undefined, "Calculated pay runs");
  const costsYearB = usePayrollPages<PayrollRecordSummary>(wantsCosts && years[1] ? { societyId, collection: "calculations", year: years[1] } : undefined, "Calculated pay runs");
  const profiles = usePayrollPages<PayrollRow<EmployeeProfileFields>>(reportId === "roster" && canReadPeople ? { societyId, collection: "profiles" } : undefined, "Pay rates");
  const employees = useQuery(api.employees.list, reportId === "roster" && canReadPeople ? { societyId } : "skip") as Employee[] | undefined;

  const costs = useMemo(() => {
    const map = new Map<string, PayrollCalculationCosts>();
    for (const row of [...costsYearA.rows, ...costsYearB.rows]) if (row.employerCosts && row.status === "finalized") map.set(row._id, row.employerCosts);
    return map;
  }, [costsYearA.rows, costsYearB.rows]);
  const rateChanges = useMemo<PayrollReportRateChange[]>(
    () => profiles.rows.filter((row) => row.employeeId).map((row) => ({ employeeId: row.employeeId!, effectiveFrom: row.effectiveFrom, compensation: row.compensation, rateCents: row.rateCents })),
    [profiles.rows],
  );

  const waiting =
    !workspace ||
    (reportId === "employer_costs" && wantsCosts && !(costsYearA.ready && costsYearB.ready)) ||
    (reportId === "roster" && canReadPeople && (employees === undefined || !profiles.ready));
  const report = useMemo<PayrollReport | null>(() => {
    if (!workspace || !range || waiting) return null;
    switch (reportId) {
      case "register":
        return buildPayrollRegister(workspace.runs, range, registerBy);
      case "summary":
        return buildPayrollSummary(workspace.runs, range, workspace.slips);
      case "deductions":
        return buildSourceDeductionsReport(workspace.runs, workspace.remittances, range, deductionsBy);
      case "employer_costs":
        return buildEmployerCostReport(workspace.runs, costs, range);
      case "roster":
        return canReadPeople ? buildEmployeeRoster(employees ?? [], workspace.runs, range, rateChanges) : null;
    }
  }, [canReadPeople, costs, deductionsBy, employees, range, rateChanges, registerBy, reportId, waiting, workspace]);
  const meta = REPORTS.find((entry) => entry.id === reportId)!;
  // Reports that list people are refused without employee access: the server
  // sends such a reader totals only (shared/payrollPeopleAccess.ts), and the
  // screen says so rather than showing an empty or partial table.
  const refusal = report?.refused ?? (!canReadPeople && payrollReportListsPeople(reportId, registerBy) ? PAYROLL_PEOPLE_REPORT_REFUSAL : null);
  const hasRows = !refusal && Boolean(report?.rows.some((row) => row.kind === "data"));
  const periodText = range ? `${formatDate(range.from)} to ${formatDate(range.to)}` : "";
  const title = report ? [`${report.title}: ${report.subtitle}`, periodText] : [];
  const fileName = report && range ? `${report.title} ${range.from} to ${range.to}` : "Payroll report";
  const loadError = costsYearA.error || costsYearB.error || profiles.error;

  return (
    <section className="payroll-report" aria-label="Payroll reports">
      {costsYearA.loader}
      {costsYearB.loader}
      {profiles.loader}
      <div className="payroll-report__controls">
        <ReportControl label="Report">
          <Select size="sm" value={reportId} onChange={(value) => setReportId(value as PayrollReportId)} options={REPORTS.map((entry) => ({ value: entry.id, label: entry.label }))} />
        </ReportControl>
        <PeriodControl
          presets={PAYROLL_PERIOD_PRESETS}
          preset={preset}
          range={preset === "custom" ? custom : range ?? custom}
          onPreset={(next) => {
            // Custom starts from the range shown, so the pickers aren't blank.
            if (next === "custom" && range) setCustom(range);
            setPreset(next);
          }}
          onRange={setCustom}
        />
        {reportId === "register" && (
          <Segmented<"run" | "employee"> aria-label="Group the register" value={registerBy} onChange={setRegisterBy} items={[{ id: "run", label: "By pay run" }, { id: "employee", label: "By employee" }]} />
        )}
        {reportId === "deductions" && (
          <Segmented<"period" | "run"> aria-label="Group source deductions" value={deductionsBy} onChange={setDeductionsBy} items={[{ id: "period", label: "By remitting period" }, { id: "run", label: "By pay run" }]} />
        )}
        {report && hasRows && (
          <div className="payroll-report__downloads">
            <ExportMenu report={report} fileName={fileName} title={title} />
            <ReportPdfDownload societyId={societyId} report={reportPdf(report, [periodText])} filename={fileName} label="Download PDF" />
          </div>
        )}
      </div>
      <p className="muted payroll-report__description">
        {meta.description}
        {range ? ` ${periodText}.` : ""}
      </p>
      {loadError && <Banner tone="danger" title="Couldn't load everything this report needs">{loadError}</Banner>}
      {refusal && (
        <Banner tone="info" title="This report needs access to employee records">
          {refusal}
        </Banner>
      )}
      {reportId === "employer_costs" && !canReadPeople && (
        <Banner tone="info" title="Some employer costs need access to employee records">
          EHT, WorkSafeBC and benefit costs come from the calculated pay runs, which need employee access. Ask an owner or admin.
        </Banner>
      )}
      {preset === "custom" && !range && <p className="muted">Choose a start and end date, with the start first.</p>}
      {range && waiting && !loadError && <SkeletonRows rows={6} columns={4} />}
      {report && !hasRows && !refusal && (
        <EmptyState
          title="Nothing in this period"
          description={reportId === "roster" ? "No one was employed in this period. Add staff under Employees." : "No pay runs were paid in this period. Choose another period, or add a pay run from the Pay runs tab."}
        />
      )}
      {report && hasRows && (
        <>
          <h2 className="payroll-report__title">
            {report.title} <span className="muted">· {report.subtitle}</span>
          </h2>
          {isMobile ? <ReportCards report={report} /> : <ReportTable report={report} />}
          {report.notes.length > 0 && (
            <ul className="payroll-report__notes">
              {report.notes.map((note) => <li key={note}>{note}</li>)}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
