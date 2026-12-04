import { useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Download, FileText, Send } from "lucide-react";
import { api } from "@/lib/convexApi";
import { FIELD_TYPES, RecordListTable, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import { Badge } from "../../components/ui";
import { useToast } from "../../components/Toast";
import { useConfirm } from "../../components/Modal";
import { usePermissions } from "../../hooks/usePermissions";
import { formatDate } from "../../lib/format";
import { createStoredZip, triggerBlobDownload } from "../../lib/zip";
import { PAYROLL_RECORD_PERMISSION } from "../../../shared/functions/payrollRecordAccess";
import type { PayrollFilingAddress, PayrollFilingPerson, PayrollT4AnnualRecord, T4AnnualLimits } from "../../../shared/payrollReporting";
import {
  buildT4EmployeeCopies,
  sinLastThree,
  t4CopyFileName,
  t4EmployeeCopyReport,
  uniqueFileNames,
  type T4EmployeeCopy,
} from "../../../shared/payrollSelfService";

type CopyRecord = {
  _id: string;
  employeeId: string;
  name: string;
  province: string;
  status: "ready" | "incomplete";
  problem: string;
  publishedAtISO: string | null;
};

const COPIES_TABLE = staticRecordTable({
  id: "payroll:t4-employee-copies",
  nameSingular: "t4EmployeeCopy",
  namePlural: "t4EmployeeCopies",
  labelSingular: "Employee copy",
  labelPlural: "Employee copies",
  labelIdentifierFieldName: "name",
  viewName: "T4 employee copies",
  fields: [
    { name: "name", label: "Employee", fieldType: FIELD_TYPES.TEXT, size: 200, config: { groupable: false } },
    { name: "province", label: "Province", fieldType: FIELD_TYPES.TEXT, size: 90 },
    {
      name: "status",
      label: "Copy",
      fieldType: FIELD_TYPES.SELECT,
      size: 120,
      config: { options: [{ value: "ready", label: "Ready", color: "green" }, { value: "incomplete", label: "Needs details", color: "amber" }] },
    },
    { name: "publishedAtISO", label: "On pay page", fieldType: FIELD_TYPES.DATE, size: 140 },
    { name: "problem", label: "What's missing", fieldType: FIELD_TYPES.TEXT, size: 320, config: { groupable: false } },
  ],
});

function formattedSin(sin: string) {
  return `${sin.slice(0, 3)} ${sin.slice(3, 6)} ${sin.slice(6)}`;
}

async function copyPdf(copy: T4EmployeeCopy) {
  const { buildBrandedReportPdf } = await import("../financials/reports/reportPdf");
  // The official employee copy: the full SIN, as box 12 requires.
  return buildBrandedReportPdf({
    report: t4EmployeeCopyReport(copy.slip, formattedSin(copy.sin)),
    organization: { name: copy.slip.employerName, address: copy.slip.employerAddressLines.join(", ") },
    includeGraphs: false,
  });
}

/**
 * T4 employee copies (the T4 section of the filing panel). Built from the same
 * reviewed slip data and transient identities as the CRA XML, so the employee
 * sees what was filed. Downloads print the full SIN on the slip; "Add to pay
 * pages" keeps the slip without the SIN (its last three digits only) for the
 * employee's own page.
 */
export function T4EmployeeCopies({
  societyId,
  year,
  records,
  annualLimits,
  identities,
  employer,
  names,
  blocked,
}: {
  societyId: string;
  year: number;
  records: PayrollT4AnnualRecord[];
  annualLimits?: T4AnnualLimits;
  identities: PayrollFilingPerson[];
  employer: { name: string; payrollAccount: string; address: PayrollFilingAddress };
  names: Map<string, string>;
  blocked: boolean;
}) {
  const permissions = usePermissions();
  const canPublish = permissions.loaded && permissions.can(PAYROLL_RECORD_PERMISSION) && permissions.can("financials:read");
  const published = useQuery(api.payrollSelfService.publishedT4Copies, canPublish ? { societyId, year } : "skip") as
    | Array<{ employeeId: string; provinceOfEmployment: string; publishedAtISO: string }>
    | undefined;
  const publish = useMutation(api.payrollSelfService.publishT4Copies);
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);

  const built = useMemo(() => {
    try {
      return buildT4EmployeeCopies({ year, records, annualLimits, identities, employer });
    } catch (error) {
      return { copies: [], problems: [{ employeeId: "", message: error instanceof Error ? error.message : "Review the slip data." }] };
    }
  }, [year, records, annualLimits, identities, employer]);
  const general = built.problems.filter((problem) => !problem.employeeId);
  const provincesFor = (employeeId: string) => records.filter((row) => row.employeeId === employeeId).length;
  const rows: CopyRecord[] = records.map((row) => {
    const key = `${row.employeeId}:${row.provinceOfEmployment}`;
    const ready = built.copies.some((copy) => copy.employeeId === row.employeeId && copy.slip.provinceOfEmployment === row.provinceOfEmployment);
    const problem = built.problems.find((item) => item.employeeId === row.employeeId)?.message ?? general[0]?.message ?? "";
    const on = published?.find((item) => item.employeeId === row.employeeId && item.provinceOfEmployment === row.provinceOfEmployment);
    return { _id: key, employeeId: row.employeeId, name: names.get(row.employeeId) ?? "Employee", province: row.provinceOfEmployment, status: ready ? "ready" : "incomplete", problem: ready ? "" : problem, publishedAtISO: on?.publishedAtISO ?? null };
  });
  const copyFor = (record: CopyRecord) => built.copies.find((copy) => copy.employeeId === record.employeeId && copy.slip.provinceOfEmployment === record.province);
  const fileName = (copy: T4EmployeeCopy) => t4CopyFileName(copy.slip, provincesFor(copy.employeeId) > 1);

  const downloadOne = async (record: CopyRecord) => {
    const copy = copyFor(record);
    if (!copy) return;
    setBusy(record._id);
    try {
      const pdf = await copyPdf(copy);
      triggerBlobDownload(new Blob([pdf.slice().buffer as ArrayBuffer], { type: "application/pdf" }), fileName(copy));
    } catch (error) {
      toast.error("Couldn't make the T4 copy", error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(null);
    }
  };

  const downloadAll = async () => {
    setBusy("all");
    try {
      const files: Record<string, Uint8Array> = {};
      const fileNames = uniqueFileNames(built.copies.map(fileName));
      for (const [index, copy] of built.copies.entries()) files[fileNames[index]] = await copyPdf(copy);
      const zip = createStoredZip(files);
      triggerBlobDownload(new Blob([zip.slice().buffer as ArrayBuffer], { type: "application/zip" }), `T4 employee copies ${year}.zip`);
    } catch (error) {
      toast.error("Couldn't make the ZIP file", error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(null);
    }
  };

  const publishAll = async () => {
    const ok = await confirm({
      title: `Add ${built.copies.length} T4 ${built.copies.length === 1 ? "copy" : "copies"} to pay pages?`,
      message: <p>Each employee will see their own {year} T4 on their personal pay page. The copy there shows only the last three digits of their SIN. Adding a copy again replaces the earlier one.</p>,
      confirmLabel: "Add to pay pages",
    });
    if (!ok) return;
    setBusy("publish");
    try {
      const result = await publish({ societyId, year, copies: built.copies.map((copy) => ({ employeeId: copy.employeeId, slip: copy.slip, sinLast3: sinLastThree(copy.sin) })) });
      toast.success("Added to pay pages", `${result.published} T4 ${result.published === 1 ? "copy" : "copies"}.`);
    } catch (error) {
      toast.error("Couldn't add the copies", error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="payroll-t4-copies" aria-labelledby="t4-employee-copies">
      <h3 id="t4-employee-copies">Employee copies</h3>
      <p className="muted">
        Each employee needs their T4 by the end of February. Copies use the same amounts, codes and identities as the XML above. The PDF prints the full SIN in box 12;
        the copy on an employee's pay page shows only its last three digits.
      </p>
      {blocked && <p className="field__hint">Resolve the source-data blockers above before giving out copies.</p>}
      {general.map((problem) => <p key={problem.message} className="field__hint">{problem.message}</p>)}
      <div className="payroll-statement-run__actions">
        <button type="button" className="btn" disabled={blocked || !built.copies.length || busy !== null} aria-busy={busy === "all" || undefined} onClick={() => void downloadAll()}>
          <Download size={14} aria-hidden="true" /> {busy === "all" ? "Making the ZIP…" : "Download all"}
        </button>
        {canPublish && (
          <button type="button" className="btn btn--accent" disabled={blocked || !built.copies.length || busy !== null} aria-busy={busy === "publish" || undefined} onClick={() => void publishAll()}>
            <Send size={14} aria-hidden="true" /> {busy === "publish" ? "Adding…" : "Add to pay pages"}
          </button>
        )}
      </div>
      {records.length > 0 && (
        <RecordListTable<CopyRecord>
          variant="card"
          table={COPIES_TABLE}
          tableId="payroll-t4-employee-copies"
          label="T4 employee copies"
          icon={<FileText size={14} />}
          records={rows}
          rememberState={false}
          renderCell={({ record, field }) => {
            if (field.name === "status") return <Badge tone={record.status === "ready" ? "success" : "warn"}>{record.status === "ready" ? "Ready" : "Needs details"}</Badge>;
            if (field.name === "publishedAtISO") return record.publishedAtISO ? <span className="num">{formatDate(record.publishedAtISO)}</span> : <span className="muted">Not yet</span>;
            return undefined;
          }}
          renderRowActions={(record) => (
            <button type="button" className="btn btn--sm" disabled={blocked || record.status !== "ready" || busy !== null} onClick={() => void downloadOne(record)} aria-label={`Download ${record.name}'s T4 copy`}>
              <Download size={12} aria-hidden="true" /> {busy === record._id ? "Making…" : "Download"}
            </button>
          )}
          renderPhoneCard={(record, { selecting }) => (
            <RecordTablePhoneCard
              title={record.name}
              badge={<Badge tone={record.status === "ready" ? "success" : "warn"}>{record.status === "ready" ? "Ready" : "Needs details"}</Badge>}
              meta={[record.province, record.publishedAtISO ? `On pay page since ${formatDate(record.publishedAtISO)}` : "Not on pay page yet"]}
              detail={record.problem ? [record.problem] : []}
              selecting={selecting}
            />
          )}
        />
      )}
    </section>
  );
}

/**
 * Mount point in the filing panel's T4 section. `review` returns the editor's
 * reviewed records and annual limits; while a typed amount is incomplete it
 * throws, and the copies wait for it.
 */
export function T4EmployeeCopiesFromEditor({
  review,
  ...props
}: Omit<Parameters<typeof T4EmployeeCopies>[0], "records" | "annualLimits"> & {
  review: () => { records: PayrollT4AnnualRecord[]; annualLimits: T4AnnualLimits };
}) {
  let reviewed: { records: PayrollT4AnnualRecord[]; annualLimits?: T4AnnualLimits } = { records: [] };
  let problem = "";
  try {
    reviewed = review();
  } catch (error) {
    problem = error instanceof Error ? error.message : "Finish the reviewed amounts above.";
  }
  if (problem) {
    return (
      <section className="payroll-t4-copies" aria-labelledby="t4-employee-copies">
        <h3 id="t4-employee-copies">Employee copies</h3>
        <p className="field__hint">Finish the reviewed amounts above first: {problem}</p>
      </section>
    );
  }
  return <T4EmployeeCopies {...props} records={reviewed.records} annualLimits={reviewed.annualLimits} />;
}
