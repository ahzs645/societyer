import { useState } from "react";
import { useAction, useQuery } from "convex/react";
import { Download, Mail } from "lucide-react";
import { api } from "@/lib/convexApi";
import { isLocalDataRuntime } from "@/lib/staticRuntime";
import { FIELD_TYPES, RecordListTable, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import { useConfirm } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { Badge } from "../../components/ui";
import { formatDate, formatDateTime } from "../../lib/format";
import { createStoredZip, triggerBlobDownload } from "../../lib/zip";
import { useFinancePermissions } from "../../hooks/useFinancePermissions";
import { usePermissions } from "../../hooks/usePermissions";
import { PAYROLL_RECORD_PERMISSION } from "../../../shared/functions/payrollRecordAccess";
import { payrollStatementReport, type PayrollStatement } from "../../../shared/payrollReporting";
import { statementFileName, uniqueFileNames } from "../../../shared/payrollSelfService";
import type { runStatementsPortable, RunDelivery } from "../../../shared/functions/payrollSelfService";
import type { InvoiceTemplate } from "../../../shared/invoiceCommerce";
import type { InvoiceOrganization } from "../invoicing/types";

export type RunStatements = Awaited<ReturnType<typeof runStatementsPortable>>;
type TemplateWorkspace = { organization: InvoiceOrganization; templates: Array<{ _id: string; config: InvoiceTemplate; active: boolean }>; defaultTemplateId: string | null };

type DeliveryRecord = {
  _id: string;
  name: string;
  status: "sent" | "not_sent" | "failed" | "queued" | "none";
  to: string;
  sentAtISO: string | null;
  note: string;
};

const STATUS_LABELS: Record<DeliveryRecord["status"], string> = {
  sent: "Sent",
  not_sent: "Not sent",
  failed: "Failed",
  queued: "Sending",
  none: "Not sent yet",
};

const DELIVERIES_TABLE = staticRecordTable({
  id: "payroll:statement-deliveries",
  nameSingular: "statementDelivery",
  namePlural: "statementDeliveries",
  labelSingular: "Statement",
  labelPlural: "Statements",
  labelIdentifierFieldName: "name",
  viewName: "Statement deliveries",
  fields: [
    { name: "name", label: "Employee", fieldType: FIELD_TYPES.TEXT, size: 200, config: { groupable: false } },
    {
      name: "status",
      label: "Status",
      fieldType: FIELD_TYPES.SELECT,
      size: 130,
      config: {
        options: [
          { value: "sent", label: STATUS_LABELS.sent, color: "green" },
          { value: "not_sent", label: STATUS_LABELS.not_sent, color: "amber" },
          { value: "failed", label: STATUS_LABELS.failed, color: "red" },
          { value: "queued", label: STATUS_LABELS.queued, color: "gray" },
          { value: "none", label: STATUS_LABELS.none, color: "gray" },
        ],
      },
    },
    { name: "to", label: "Sent to", fieldType: FIELD_TYPES.EMAIL, size: 220 },
    { name: "sentAtISO", label: "Sent", fieldType: FIELD_TYPES.DATE_TIME, size: 170 },
    { name: "note", label: "Note", fieldType: FIELD_TYPES.TEXT, size: 320, config: { groupable: false } },
  ],
});

function deliveryRecord(person: RunStatements["employees"][number]): DeliveryRecord {
  const delivery: RunDelivery | null = person.delivery;
  return {
    _id: person.employeeId,
    name: person.name,
    status: delivery?.status ?? "none",
    to: delivery?.to ?? person.email ?? "",
    sentAtISO: delivery?.sentAtISO ?? null,
    note: delivery?.reason ?? (delivery?.includedNewLink ? "Included a new pay page link." : !person.email ? "No email address on file." : ""),
  };
}

const STATUS_TONE: Record<DeliveryRecord["status"], "success" | "warn" | "danger" | "neutral"> = {
  sent: "success",
  not_sent: "warn",
  failed: "danger",
  queued: "neutral",
  none: "neutral",
};

/** One ZIP of every statement in the run, a PDF per employee named by person and pay date. */
async function downloadAllStatements(statements: PayrollStatement[], payDate: string, branding: TemplateWorkspace | undefined) {
  const { buildBrandedReportPdf } = await import("../financials/reports/reportPdf");
  const template = branding?.templates.find((item) => item._id === branding.defaultTemplateId)?.config;
  const names = uniqueFileNames(statements.map(statementFileName));
  const files: Record<string, Uint8Array> = {};
  for (const [index, statement] of statements.entries()) {
    files[names[index]] = await buildBrandedReportPdf({
      // The copies handed to employees: the plain wage statement.
      report: payrollStatementReport(statement, { audience: "employee" }),
      template,
      organization: { ...branding?.organization, name: statement.employer.name, address: statement.employer.address },
      includeGraphs: false,
    });
  }
  const zip = createStoredZip(files);
  triggerBlobDownload(new Blob([zip.slice().buffer as ArrayBuffer], { type: "application/zip" }), `Pay statements ${payDate}.zip`);
}

/**
 * Run-level statement actions for a finalized calculation: download every
 * statement in one ZIP, email each employee a notice that their statement is
 * on their pay page, and see per employee when and where it went. The email
 * never carries the statement or any pay figure.
 */
export function PayrollRunStatementActions({ societyId, calculationId, data }: { societyId: string; calculationId: string; data: RunStatements }) {
  const { canExport } = useFinancePermissions();
  const branding = useQuery(api.invoices.documentTemplates, { societyId }) as TemplateWorkspace | undefined;
  const sendStatements = useAction(api.payrollSelfServiceActions.sendStatements);
  const confirm = useConfirm();
  const toast = useToast();
  const [busy, setBusy] = useState<"zip" | "send" | null>(null);
  const local = isLocalDataRuntime();
  const statements = data.employees.flatMap((person) => (person.statement ? [person.statement] : []));
  const records = data.employees.filter((person) => person.statement).map(deliveryRecord);
  const sendable = records.filter((record) => record.status !== "sent").length;

  const onDownload = async () => {
    setBusy("zip");
    try {
      await downloadAllStatements(statements, data.payDate, branding);
      toast.success("Statements downloaded", `${statements.length} PDF${statements.length === 1 ? "" : "s"} in one ZIP file.`);
    } catch (error) {
      toast.error("Couldn't make the ZIP file", error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(null);
    }
  };

  const onSend = async () => {
    const ok = await confirm({
      title: "Send pay statements?",
      message: (
        <p>
          Each employee with an email address gets a notice that their statement for {formatDate(data.payDate)} is on their pay page.
          The email doesn't include the statement or any amounts. Employees without a working pay page link get a new one in the same email.
        </p>
      ),
      confirmLabel: `Send to ${sendable} ${sendable === 1 ? "employee" : "employees"}`,
    });
    if (!ok) return;
    setBusy("send");
    try {
      const result = await sendStatements({ societyId, calculationId });
      const parts = [`${result.sent} sent`, result.notSent ? `${result.notSent} not sent` : "", result.failed ? `${result.failed} failed` : ""].filter(Boolean);
      if (result.failed) toast.warn("Some notices weren't sent", parts.join(" · "));
      else toast.success("Statement notices sent", parts.join(" · "));
    } catch (error) {
      toast.error("Couldn't send the statements", error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="card payroll-statement-run" aria-labelledby={`run-statements-${calculationId}`}>
      <div className="card__head">
        <h2 className="card__title" id={`run-statements-${calculationId}`}>Pay statements for {formatDate(data.payDate)}</h2>
      </div>
      <div className="card__body payroll-statement-run__body">
        <p className="muted payroll-statement-run__intro">
          British Columbia requires a wage statement for each employee every payday. Download them all, or let each employee know their statement is ready on their personal pay page.
        </p>
        <div className="payroll-statement-run__actions">
          <button type="button" className="btn" disabled={!canExport || !statements.length || busy !== null} aria-busy={busy === "zip" || undefined} onClick={() => void onDownload()}>
            <Download size={14} aria-hidden="true" /> {busy === "zip" ? "Making the ZIP…" : "Download all statements"}
          </button>
          <button type="button" className="btn btn--accent" disabled={local || !sendable || busy !== null} aria-busy={busy === "send" || undefined} onClick={() => void onSend()}>
            <Mail size={14} aria-hidden="true" /> {busy === "send" ? "Sending…" : "Send statements"}
          </button>
        </div>
        {local && (
          <p className="field__hint">
            Email isn't available in this workspace. Download the statements and give each person their own, or invite them to their pay page from the Employees page.
          </p>
        )}
        {!statements.length ? (
          <p className="muted">This run has no calculated statements.</p>
        ) : (
          <RecordListTable<DeliveryRecord>
            variant="card"
            table={DELIVERIES_TABLE}
            tableId="payroll-statement-deliveries"
            label="Statement deliveries"
            icon={<Mail size={14} />}
            records={records}
            rememberState={false}
            renderCell={({ record, field }) => {
              if (field.name === "status") return <Badge tone={STATUS_TONE[record.status]}>{STATUS_LABELS[record.status]}</Badge>;
              if (field.name === "sentAtISO") return record.sentAtISO ? <span className="num">{formatDateTime(record.sentAtISO)}</span> : <span className="muted">—</span>;
              if (field.name === "to") return record.to ? <span>{record.to}</span> : <span className="muted">No email</span>;
              return undefined;
            }}
            renderPhoneCard={(record, { selecting }) => (
              <RecordTablePhoneCard
                title={record.name}
                badge={<Badge tone={STATUS_TONE[record.status]}>{STATUS_LABELS[record.status]}</Badge>}
                meta={[record.to || "No email address", record.sentAtISO ? formatDateTime(record.sentAtISO) : ""].filter(Boolean)}
                detail={record.note ? [record.note] : []}
                selecting={selecting}
              />
            )}
          />
        )}
      </div>
    </section>
  );
}

/**
 * The run-level statement panel for a finalized calculation, loading its own
 * data: mounted once at the top of the finished run's review. Hidden from
 * people who can't read payroll records (Owners and Admins can).
 */
export function PayrollRunStatementsPanel({ societyId, calculationId }: { societyId: string; calculationId: string }) {
  const permissions = usePermissions();
  const payrollAdmin = permissions.loaded && permissions.can("financials:read") && permissions.can(PAYROLL_RECORD_PERMISSION);
  const data = useQuery(api.payrollSelfService.runStatements, payrollAdmin ? { societyId, calculationId } : "skip") as RunStatements | undefined;
  if (!payrollAdmin) return null;
  if (data === undefined) return <p className="muted" role="status">Loading pay statements…</p>;
  return <PayrollRunStatementActions societyId={societyId} calculationId={calculationId} data={data} />;
}
