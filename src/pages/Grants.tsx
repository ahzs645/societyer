import { recordSaveShortcut } from "@/lib/dialogForm";
import { useDirtyCloseGuard } from "@/hooks/useDirtyCloseGuard";
import { DocumentFileInput } from "@/features/paperless/PaperlessPickerContext";
import { usePermissions } from "@/hooks/usePermissions";
import { useDeploymentCapabilities } from "../components/DeploymentCapabilities";
import { authenticatedFetch } from "@/lib/authToken";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { useSociety } from "../hooks/useSociety";
import { useCurrentUserId } from "../hooks/useCurrentUser";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Badge, Drawer, Field } from "../components/ui";
import { DatePicker } from "../components/DatePicker";
import { Select } from "../components/Select";
import { RecordTableMetadataEmpty } from "../components/RecordTableMetadataEmpty";
import {
  RecordTable,
  RecordTableScope,
  RecordTableViewToolbar,
  RecordTableFilterChips,
  RecordTableFilterPopover,
  useObjectRecordTableData,
} from "@/platform/record-engine";
import type { Id } from "../../convex/_generated/dataModel";
import { ArrowLeft, BadgeDollarSign, ExternalLink, FileText, Pencil, Plus, Save, Trash2, Inbox, Upload } from "lucide-react";
import { useToast } from "../components/Toast";
import { centsToDollarInput, formatDate } from "../lib/format";
import { formatMoney } from "../lib/money";
import { Money } from "../components/Money";
import { Tabs } from "../components/primitives";
import { useUrlTab } from "../hooks/useUrlTab";
import { useIsMobile } from "../lib/useIsMobile";
import {
  buildGrantPayload,
  buildReportPayload,
  buildTransactionPayload,
  grantToDraft,
  newGrantDraft,
  requirementSummary,
} from "../features/grants/lib/grantDrafts";
import {
  GrantEditorForm,
  GrantReadPanel,
} from "../features/grants/components/GrantPanels";
import { GrantSummaryStats } from "../features/grants/components/GrantSummaryStats";
import { buildCsjOrientationEmailBody } from "../features/grants/lib/csjOrientationEmail";
import { enrichGcosNormalizedGrant, readGcosExportFile } from "../lib/gcosExportImport";
import { MarkdownEditor } from "../components/MarkdownEditor";
import { MoreActionsMenu } from "../components/MoreActionsMenu";
import { useConfirm, usePrompt } from "../components/Modal";
import { GrantRemoveDialog } from "../features/grants/components/GrantRemoveDialog";
import {
  hasErrors,
  validateGrantInput,
  validateGrantReportInput,
  validateGrantTransactionInput,
  type FieldErrors,
} from "../../shared/recordValidation";
import { todayDateOnly } from "../../shared/dateOnly";
import { GrantFundingCardLazy } from "../features/grants/insights/lazy";

const GRANT_TABS = ["applications", "pipeline", "ledger", "reports"] as const;
type GrantTab = (typeof GRANT_TABS)[number];

// All three register editors share a draft lifecycle. Keep the original
// snapshot until the user saves or explicitly discards changes.
function useGrantDrawer(what: string) {
  const toast = useToast();
  const [draft, update] = useState<any | null>(null);
  const [initial, setInitial] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saving, setSaving] = useState(false);
  const close = useDirtyCloseGuard(!!draft && JSON.stringify(draft) !== initial, () => update(null), what);
  const cancel = () => { if (!saving) void close(); };
  const begin = (value: any) => {
    setInitial(JSON.stringify(value));
    setErrors({});
    update(value);
  };
  const save = async (validation: FieldErrors, commit: () => Promise<unknown>, message: string) => {
    if (saving || !draft) return;
    setErrors(validation);
    if (hasErrors(validation)) {
      toast.error("Check the highlighted fields", Object.values(validation)[0]);
      return;
    }
    setSaving(true);
    try {
      await commit();
      toast.success(message);
      update(null);
    } catch (error: any) {
      toast.error("Could not save " + what, error?.data?.message ?? error?.message);
    } finally {
      setSaving(false);
    }
  };
  return { draft, update, errors, begin, cancel, save, saving };
}

export function GrantsPage() {
  const { loaded, can } = usePermissions();
  const canWrite = loaded && can("grants:write");
  // Phones: a record preview gives these tables cards, with row actions behind
  // "…", instead of columns with the status and actions off-screen.
  const isMobile = useIsMobile();
  const society = useSociety();
  const capabilities = useDeploymentCapabilities();
  const navigate = useNavigate();
  const gcosInputRef = useRef<HTMLInputElement>(null);
  const actingUserId = useCurrentUserId() ?? undefined;
  const toast = useToast();
  const confirm = useConfirm();
  const prompt = usePrompt();
  const [selectedGrant, setSelectedGrant] = useState<any | null>(null);
  const [removingGrant, setRemovingGrant] = useState<any | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const grantForm = useGrantDrawer("grant");
  const txnForm = useGrantDrawer("ledger entry");
  const reportForm = useGrantDrawer("grant report");
  const { draft: grantDraft, update: setGrantDraft, errors: grantErrors } = grantForm;
  const { draft: txnDraft, update: setTxnDraft, errors: txnErrors } = txnForm;
  const { draft: reportDraft, update: setReportDraft, errors: reportErrors } = reportForm;
  const [loadLowerSections, setLoadLowerSections] = useState(false);
  const [loadSupportData, setLoadSupportData] = useState(false);
  const [applicationsViewId, setApplicationsViewId] = useState<Id<"views"> | undefined>(undefined);
  const [applicationsFilterOpen, setApplicationsFilterOpen] = useState(false);
  const [pipelineViewId, setPipelineViewId] = useState<Id<"views"> | undefined>(undefined);
  const [pipelineFilterOpen, setPipelineFilterOpen] = useState(false);
  const [ledgerViewId, setLedgerViewId] = useState<Id<"views"> | undefined>(undefined);
  const [ledgerFilterOpen, setLedgerFilterOpen] = useState(false);
  const [reportsViewId, setReportsViewId] = useState<Id<"views"> | undefined>(undefined);
  const [reportsFilterOpen, setReportsFilterOpen] = useState(false);
  const [tab, setTab] = useUrlTab<GrantTab>(GRANT_TABS, "pipeline");
  const societyId = society?._id;
  const supportDataNeeded = loadSupportData || !!selectedGrant || !!grantDraft || !!txnDraft || !!reportDraft;
  const grantDetailDataNeeded = !!selectedGrant;

  useEffect(() => {
    setLoadLowerSections(false);
    setLoadSupportData(false);
    if (!societyId) return;

    const lowerSectionsTimer = window.setTimeout(() => setLoadLowerSections(true), 250);
    const supportDataTimer = window.setTimeout(() => setLoadSupportData(true), 800);

    return () => {
      window.clearTimeout(lowerSectionsTimer);
      window.clearTimeout(supportDataTimer);
    };
  }, [societyId]);

  const summary = useQuery(
    api.grants.summary,
    society ? { societyId: society._id } : "skip",
  );
  const grants = useQuery(
    api.grants.list,
    society ? { societyId: society._id } : "skip",
  );
  const applications = useQuery(
    api.grants.applications,
    society ? { societyId: society._id } : "skip",
  );
  const ledger = useQuery(
    api.grants.transactions,
    society && (loadLowerSections || tab === "ledger" || !!txnDraft) ? { societyId: society._id } : "skip",
  );
  const reports = useQuery(
    api.grants.reports,
    society && (loadLowerSections || tab === "reports" || !!selectedGrant || !!grantDraft || !!reportDraft) ? { societyId: society._id } : "skip",
  );
  const committees = useQuery(
    api.committees.list,
    society && loaded && can("committees:read") && supportDataNeeded ? { societyId: society._id } : "skip",
  );
  const users = useQuery(
    api.users.list,
    society && loaded && can("users:read") && supportDataNeeded ? { societyId: society._id } : "skip",
  );
  const accounts = useQuery(
    api.financialHub.accounts,
    society && loaded && can("financials:read") && supportDataNeeded ? { societyId: society._id } : "skip",
  );
  const documents = useQuery(
    api.documents.list,
    society && supportDataNeeded ? { societyId: society._id } : "skip",
  );
  const employees = useQuery(
    api.employees.list,
    society && loaded && can("employees:read") && grantDetailDataNeeded ? { societyId: society._id } : "skip",
  );
  const employeeLinks = useQuery(
    api.grants.employeeLinks,
    society && grantDetailDataNeeded ? { societyId: society._id } : "skip",
  );
  const secretVaultItems = useQuery(
    api.secrets.list,
    society && loaded && can("settings:read") && grantDetailDataNeeded ? { societyId: society._id } : "skip",
  );
  const upsertGrant = useMutation(api.grants.upsertGrant);
  const upsertEmployeeLink = useMutation(api.grants.upsertEmployeeLink);
  const removeEmployeeLink = useMutation(api.grants.removeEmployeeLink);
  const createEmployee = useMutation(api.employees.create);
  const createPendingEmail = useMutation(api.pendingEmails.create);
  const createSecret = useMutation(api.secrets.create);
  const reviewApplication = useMutation(api.grants.reviewApplication);
  const convertApplication = useMutation(api.grants.convertApplication);
  const upsertReport = useMutation(api.grants.upsertReport);
  const removeReport = useMutation(api.grants.removeReport);
  const upsertTransaction = useMutation(api.grants.upsertTransaction);
  const removeTransaction = useMutation(api.grants.removeTransaction);

  const applicationsTable = useObjectRecordTableData({ societyId: society?._id, nameSingular: "grantApplication", viewId: applicationsViewId });
  const pipelineTable = useObjectRecordTableData({ societyId: society?._id, nameSingular: "grant", viewId: pipelineViewId });
  const ledgerTable = useObjectRecordTableData({ societyId: society?._id, nameSingular: "grantTransaction", viewId: ledgerViewId });
  const reportsTable = useObjectRecordTableData({ societyId: society?._id, nameSingular: "grantReport", viewId: reportsViewId });

  const committeeById = useMemo(
    () => new Map<string, any>((committees ?? []).map((row) => [String(row._id), row])),
    [committees],
  );
  const grantById = useMemo(
    () => new Map<string, any>((grants ?? []).map((row) => [String(row._id), row])),
    [grants],
  );
  const accountById = useMemo(
    () => new Map<string, any>((accounts ?? []).map((row) => [String(row._id), row])),
    [accounts],
  );

  const reportRows = useMemo(
    () =>
      (reports ?? []).map((report) => ({
        ...report,
        grantTitle: grantById.get(String(report.grantId))?.title ?? "Unknown grant",
      })),
    [reports, grantById],
  );
  const ledgerRows = useMemo(
    () =>
      (ledger ?? []).map((row: any) => ({
        ...row,
        grantTitle: grantById.get(String(row.grantId))?.title ?? "Unknown grant",
      })),
    [ledger, grantById],
  );
  const archivedGrantCount = useMemo(() => (grants ?? []).filter((row: any) => row.archivedAtISO).length, [grants]);
  const pipelineRows = useMemo(
    () => (grants ?? []).filter((row: any) => showArchived || !row.archivedAtISO),
    [grants, showArchived],
  );
  const applicationRows = useMemo(
    () =>
      (applications ?? []).map((row: any) => ({
        ...row,
        program: grantById.get(String(row.grantId))?.title ?? "General",
      })),
    [applications, grantById],
  );

  const importGcosGrantFile = async (file: File | undefined) => {
    if (!file) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10_000);
    try {
      const text = await readGcosExportFile(file);
      const parsed = JSON.parse(text);
      const snapshot = parsed?.snapshot ?? parsed;
      const response = await authenticatedFetch("/api/v1/browser-connectors/connectors/gcos/import-exported-snapshot", {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: controller.signal,
      body: JSON.stringify({
        societyId: society?._id,
        snapshot,
        normalizedGrant: enrichGcosNormalizedGrant(snapshot, parsed?.normalizedGrant),
      }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.message ?? payload?.error ?? `Import failed with ${response.status}`);
      const imported = payload.data?.import;
      toast.success(imported?.created ? "GCOS grant imported" : "GCOS grant updated", payload.data?.normalizedGrant?.title ?? imported?.grantId);
    } catch (error: any) {
      const aborted = error?.name === "AbortError";
      toast.error(aborted ? "Societyer API did not respond. Make sure the local API server is running for this app URL." : error?.message ?? "Could not import GCOS export");
    } finally {
      window.clearTimeout(timeout);
    }
  };

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  return (
    <div className="page">
      <PageHeader
        title="Grants"
        icon={<BadgeDollarSign size={16} />}
        iconColor="green"
        description="Grant pipeline, public intake, reporting deadlines, and restricted-fund ledger tracking."
        actions={
          <>
            <DocumentFileInput
              ref={gcosInputRef}
              type="file"
              accept="application/json,application/zip,.json,.zip"
              onChange={(event) => {
                void importGcosGrantFile(event.target.files?.[0]);
                event.currentTarget.value = "";
              }}
              style={{ display: "none" }}
            />
            <MoreActionsMenu
              items={[
                {
                  id: "review-imports",
                  label: "Review imports",
                  icon: <FileText size={14} />,
                  onSelect: () => navigate("/app/imports"),
                },
                {
                  id: "source-library",
                  label: "Source library",
                  icon: <FileText size={14} />,
                  onSelect: () => navigate("/app/grants/sources"),
                },
                // The GCOS file import is processed by the API gateway.
                ...(capabilities.gatewayApi ? [{ disabled: !canWrite,
                  id: "import-gcos",
                  label: "Import GCOS",
                  icon: <Upload size={14} />,
                  onSelect: () => gcosInputRef.current?.click(),
                }] : []),
                { disabled: !canWrite,
                  id: "ledger-entry",
                  label: "Ledger entry",
                  icon: <FileText size={14} />,
                  onSelect: () =>
                    txnForm.begin({
                      societyId: society._id,
                      grantId: grants?.length === 1 ? grants[0]._id : "",
                      date: todayDateOnly(),
                      direction: "outflow",
                      amountDollars: "",
                      description: "",
                    }),
                },
                { disabled: !canWrite,
                  id: "new-report",
                  label: "New report",
                  icon: <FileText size={14} />,
                  onSelect: () =>
                    reportForm.begin({
                      societyId: society._id,
                      grantId: grants?.length === 1 ? grants[0]._id : "",
                      title: "",
                      dueAtISO: todayDateOnly(),
                      status: "Upcoming",
                    }),
                },
              ]}
            />
            <button
              className="btn-action btn-action--primary"
              onClick={() => grantForm.begin(newGrantDraft(society._id))} disabled={!canWrite}
            >
              <Plus size={12} /> New grant
            </button>
          </>
        }
      />

      <GrantSummaryStats summary={summary} />
      <GrantFundingCardLazy societyId={society._id} />

      <div className="grants-tabs">
        <Tabs<GrantTab>
          value={tab}
          onChange={setTab}
          ariaLabel="Grant sections"
          tabRoles
          items={[
            { id: "applications", label: "Applications", count: applications ? applicationRows.length : null },
            { id: "pipeline", label: "Pipeline", count: grants ? pipelineRows.length : null },
            { id: "ledger", label: "Restricted ledger", count: ledger ? ledgerRows.length : null },
            { id: "reports", label: "Reports", count: reports ? reportRows.length : null },
          ]}
        />
      </div>

      {tab === "applications" && (!applicationsTable.loading && !applicationsTable.objectMetadata ? (
        <RecordTableMetadataEmpty societyId={society?._id} objectLabel="grant application" />
      ) : applicationsTable.objectMetadata ? (
        <RecordTableScope
          tableId="grantApplications"
          objectMetadata={applicationsTable.objectMetadata}
          hydratedView={applicationsTable.hydratedView}
          records={applicationRows}
          recordPreview={isMobile}
        >
          <RecordTableViewToolbar
            societyId={society._id}
            objectMetadataId={applicationsTable.objectMetadata._id as Id<"objectMetadata">}
            icon={<Inbox size={14} />}
            label="Applications"
            views={applicationsTable.views}
            currentViewId={applicationsViewId ?? applicationsTable.views[0]?._id ?? null}
            onChangeView={(viewId) => setApplicationsViewId(viewId as Id<"views">)}
            onOpenFilter={() => setApplicationsFilterOpen((v) => !v)}
          />
          <RecordTableFilterPopover open={applicationsFilterOpen} onClose={() => setApplicationsFilterOpen(false)} />
          <RecordTableFilterChips />
          <RecordTable
            loading={applicationsTable.loading || applications === undefined}
            renderCell={({ record, field }) => {
              if (field.name === "projectTitle") return (
                <div className="record-table__identifier-lines">
                  <strong className="record-table__identifier-primary">{record.projectTitle}</strong>
                  <div className="record-table__identifier-secondary muted">{record.applicantName}</div>
                </div>
              );
              if (field.name === "program") return <span>{record.program}</span>;
              if (field.name === "amountRequestedCents") return <Money cents={record.amountRequestedCents} />;
              if (field.name === "status") return <Badge tone={record.status === "Converted" ? "success" : record.status === "Declined" ? "danger" : "warn"}>{record.status}</Badge>;
              if (field.name === "submittedAtISO") return <span>{formatDate(record.submittedAtISO)}</span>;
              return undefined;
            }}
            renderRowActions={(row) => (
              <>
                {row.status === "Submitted" && (
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={async () => {
                      await reviewApplication({ id: row._id, status: "Reviewing" });
                      toast.success("Application moved to review");
                    }} disabled={!canWrite}
                  >
                    Review
                  </button>
                )}
                {!["Converted", "Declined"].includes(row.status) && (
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={async () => {
                      await convertApplication({
                        id: row._id,
                        funder: grantById.get(String(row.grantId))?.funder ?? "Public intake",
                        program: grantById.get(String(row.grantId))?.program ?? undefined,
                      });
                      toast.success("Application converted into grant pipeline item");
                    }} disabled={!canWrite}
                  >
                    Convert
                  </button>
                )}
                {!["Declined", "Converted"].includes(row.status) && (
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={async () => {
                      const reason = await prompt({
                        title: `Decline "${row.projectTitle || "application"}"?`,
                        message: `${row.applicantName || "The applicant"}'s application will be marked Declined. Record the reason for the file.`,
                        placeholder: "Reason, e.g. outside the funding criteria",
                        required: true,
                        multiline: true,
                        confirmLabel: "Decline application",
                      });
                      if (reason === null) return;
                      if (!reason.trim()) {
                        toast.error("A decline reason is required");
                        return;
                      }
                      await reviewApplication({ id: row._id, status: "Declined", notes: [row.notes, `Declined: ${reason.trim()}`].filter(Boolean).join("\n") });
                      toast.success("Application declined");
                    }} disabled={!canWrite}
                  >
                    Decline
                  </button>
                )}
              </>
            )}
          />
        </RecordTableScope>
      ) : null)}

      {tab === "pipeline" && (!pipelineTable.loading && !pipelineTable.objectMetadata ? (
        <RecordTableMetadataEmpty societyId={society?._id} objectLabel="grant" />
      ) : pipelineTable.objectMetadata ? (
        <RecordTableScope
          tableId="grants"
          objectMetadata={pipelineTable.objectMetadata}
          hydratedView={pipelineTable.hydratedView}
          records={pipelineRows as any[]}
          onRecordClick={(_recordId, record) => setSelectedGrant(record)}
        >
          <RecordTableViewToolbar
            societyId={society._id}
            objectMetadataId={pipelineTable.objectMetadata._id as Id<"objectMetadata">}
            icon={<BadgeDollarSign size={14} />}
            label="Grant pipeline"
            views={pipelineTable.views}
            currentViewId={pipelineViewId ?? pipelineTable.views[0]?._id ?? null}
            onChangeView={(viewId) => setPipelineViewId(viewId as Id<"views">)}
            onOpenFilter={() => setPipelineFilterOpen((v) => !v)}
          />
          {archivedGrantCount > 0 && (
            <label className="checkbox muted grants-archived-toggle">
              <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
              Show {archivedGrantCount} archived grant{archivedGrantCount === 1 ? "" : "s"}
            </label>
          )}
          <RecordTableFilterPopover open={pipelineFilterOpen} onClose={() => setPipelineFilterOpen(false)} />
          <RecordTableFilterChips />
          <RecordTable
            loading={pipelineTable.loading || grants === undefined}
            renderCell={({ record: row, field }) => {
              if (field.name === "title") return (
                <div className="record-table__identifier-lines">
                  <strong className="record-table__identifier-primary">{row.title}{row.archivedAtISO ? <> <Badge tone="neutral">Archived</Badge></> : null}</strong>
                  <div className="record-table__identifier-secondary muted">{row.funder}{row.program ? ` · ${row.program}` : ""}</div>
                </div>
              );
              if (field.name === "status") return <Badge tone={row.status === "Active" || row.status === "Awarded" ? "success" : row.status === "Declined" ? "danger" : "warn"}>{row.status}</Badge>;
              if (field.name === "readiness") {
                const readiness = requirementSummary(row.requirements);
                return readiness.total > 0 ? (
                  <div>
                    <Badge tone={readiness.percent === 100 ? "success" : readiness.percent >= 50 ? "warn" : "info"}>
                      {readiness.percent}%
                    </Badge>
                    <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                      {readiness.complete}/{readiness.total} ready
                    </div>
                  </div>
                ) : (
                  <Badge tone="info">Not set</Badge>
                );
              }
              if (field.name === "amountAwardedCents") return <Money cents={row.amountAwardedCents} />;
              if (field.name === "nextAction") return row.nextAction ? <span>{row.nextAction}</span> : <span className="muted">—</span>;
              if (field.name === "applicationDueDate") return <span>{row.applicationDueDate ? formatDate(row.applicationDueDate) : "—"}</span>;
              if (field.name === "sources") return row.sourceExternalIds?.length ? (
                <Link to="/app/grants/sources" onClick={(e) => e.stopPropagation()}>
                  <Badge tone="info">{row.sourceExternalIds.length}</Badge>
                </Link>
              ) : (
                <>—</>
              );
              if (field.name === "publicIntake") return <Badge tone={row.allowPublicApplications ? "success" : "info"}>{row.allowPublicApplications ? "Open" : "Internal"}</Badge>;
              if (field.name === "committee") {
                const committee = committeeById.get(String(row.committeeId));
                return committee ? (
                  <Link to={`/app/committees/${row.committeeId}`} onClick={(e) => e.stopPropagation()}>
                    {committee.name}
                  </Link>
                ) : (
                  <>—</>
                );
              }
              return undefined;
            }}
            renderRowActions={(row) => (
              <>
                {canWrite && <Link
                  className="btn btn--ghost btn--sm"
                  to={`/app/grants/${row._id}/edit`}
                  onClick={(e) => e.stopPropagation()}
                >
                  Edit
                </Link>}
                <button
                  className="btn btn--ghost btn--sm btn--icon"
                  aria-label={`${row.archivedAtISO ? "Restore or delete" : "Archive or delete"} grant ${row.title}`}
                  title={row.archivedAtISO ? "Restore or delete" : "Archive or delete"}
                  onClick={(e) => {
                    e.stopPropagation();
                    setRemovingGrant(row);
                  }} disabled={!canWrite}
                >
                  <Trash2 size={12} />
                </button>
              </>
            )}
          />
        </RecordTableScope>
      ) : null)}

      {tab === "ledger" && (!ledgerTable.loading && !ledgerTable.objectMetadata ? (
        <RecordTableMetadataEmpty societyId={society?._id} objectLabel="ledger entry" />
      ) : ledgerTable.objectMetadata ? (
        <RecordTableScope
          tableId="grantTransactions"
          objectMetadata={ledgerTable.objectMetadata}
          hydratedView={ledgerTable.hydratedView}
          records={ledgerRows}
          recordPreview={isMobile}
        >
          <RecordTableViewToolbar
            societyId={society._id}
            objectMetadataId={ledgerTable.objectMetadata._id as Id<"objectMetadata">}
            icon={<FileText size={14} />}
            label="Restricted-fund ledger"
            views={ledgerTable.views}
            currentViewId={ledgerViewId ?? ledgerTable.views[0]?._id ?? null}
            onChangeView={(viewId) => setLedgerViewId(viewId as Id<"views">)}
            onOpenFilter={() => setLedgerFilterOpen((v) => !v)}
          />
          <RecordTableFilterPopover open={ledgerFilterOpen} onClose={() => setLedgerFilterOpen(false)} />
          <RecordTableFilterChips />
          <RecordTable
            loading={ledgerTable.loading || ledger === undefined}
            renderCell={({ record: row, field }) => {
              if (field.name === "grantTitle") return <strong>{row.grantTitle}</strong>;
              if (field.name === "date") return <span>{formatDate(row.date)}</span>;
              if (field.name === "direction") return <span className="cell-tag">{row.direction === "inflow" ? "Inflow" : row.direction === "outflow" ? "Outflow" : row.direction}</span>;
              if (field.name === "amountCents") return <Money cents={row.amountCents} tone={row.direction === "inflow" ? "in" : "auto"} />;
              return undefined;
            }}
            renderRowActions={(row) => (
              <>
                <button className="btn btn--ghost btn--sm" onClick={() => txnForm.begin({ ...row, id: row._id, amountDollars: centsToDollarInput(row.amountCents) })} disabled={!canWrite}>
                  Edit
                </button>
                <button
                  className="btn btn--ghost btn--sm btn--icon"
                  aria-label={`Delete ledger entry for ${row.description}`}
                  onClick={async () => {
                    const approved = await confirm({
                      title: "Delete ledger entry?",
                      message: `"${row.description || "Untitled entry"}" (${formatMoney(row.amountCents)} ${row.direction}, ${formatDate(row.date)}) will be permanently removed from the ${row.grantTitle} restricted-fund ledger.`,
                      confirmLabel: "Delete entry",
                      tone: "danger",
                    });
                    if (!approved) return;
                    try {
                      await removeTransaction({ id: row._id });
                      toast.success("Ledger entry removed");
                    } catch (error: any) {
                      toast.error("Could not delete ledger entry", error?.message);
                    }
                  }} disabled={!canWrite}
                >
                  <Trash2 size={12} />
                </button>
              </>
            )}
          />
        </RecordTableScope>
      ) : null)}

      {tab === "reports" && (!reportsTable.loading && !reportsTable.objectMetadata ? (
        <RecordTableMetadataEmpty societyId={society?._id} objectLabel="grant report" />
      ) : reportsTable.objectMetadata ? (
        <RecordTableScope
          tableId="grantReports"
          objectMetadata={reportsTable.objectMetadata}
          hydratedView={reportsTable.hydratedView}
          records={reportRows}
          recordPreview={isMobile}
        >
          <RecordTableViewToolbar
            societyId={society._id}
            objectMetadataId={reportsTable.objectMetadata._id as Id<"objectMetadata">}
            icon={<FileText size={14} />}
            label="Grant reports"
            views={reportsTable.views}
            currentViewId={reportsViewId ?? reportsTable.views[0]?._id ?? null}
            onChangeView={(viewId) => setReportsViewId(viewId as Id<"views">)}
            onOpenFilter={() => setReportsFilterOpen((v) => !v)}
          />
          <RecordTableFilterPopover open={reportsFilterOpen} onClose={() => setReportsFilterOpen(false)} />
          <RecordTableFilterChips />
          <RecordTable
            loading={reportsTable.loading || (loadLowerSections && reports === undefined)}
            renderCell={({ record: row, field }) => {
              if (field.name === "grantTitle") return <strong>{row.grantTitle}</strong>;
              if (field.name === "status") return <Badge tone={row.status === "Submitted" ? "success" : row.status === "Overdue" ? "danger" : "warn"}>{row.status}</Badge>;
              if (field.name === "dueAtISO") return <span>{formatDate(row.dueAtISO)}</span>;
              if (field.name === "submittedAtISO") return <span>{row.submittedAtISO ? formatDate(row.submittedAtISO) : "—"}</span>;
              if (field.name === "spendingToDateCents") return <Money cents={row.spendingToDateCents} />;
              return undefined;
            }}
            renderRowActions={(row) => (
              <>
                <button className="btn btn--ghost btn--sm" onClick={() => reportForm.begin({ ...row, id: row._id, spendingToDateDollars: centsToDollarInput(row.spendingToDateCents) })} disabled={!canWrite}>
                  Edit
                </button>
                <button
                  className="btn btn--ghost btn--sm btn--icon"
                  aria-label={`Delete report ${row.title}`}
                  onClick={async () => {
                    const approved = await confirm({
                      title: "Delete grant report?",
                      message: `"${row.title || "Untitled report"}" for ${row.grantTitle} (due ${formatDate(row.dueAtISO)}) will be permanently removed.`,
                      confirmLabel: "Delete report",
                      tone: "danger",
                    });
                    if (!approved) return;
                    try {
                      await removeReport({ id: row._id });
                      toast.success("Report removed");
                    } catch (error: any) {
                      toast.error("Could not delete report", error?.message);
                    }
                  }} disabled={!canWrite}
                >
                  <Trash2 size={12} />
                </button>
              </>
            )}
          />
        </RecordTableScope>
      ) : null)}

      <GrantRemoveDialog
        grant={removingGrant}
        onClose={() => setRemovingGrant(null)}
        onRemoved={(outcome) => {
          if (outcome === "deleted" && selectedGrant && String(selectedGrant._id) === String(removingGrant?._id)) setSelectedGrant(null);
        }}
      />

      <Drawer
        open={!!selectedGrant}
        onClose={() => setSelectedGrant(null)}
        title={selectedGrant?.title ?? "Grant details"}
        size="wide"
        footer={
          <>
            <button className="btn" onClick={() => setSelectedGrant(null)}>Close</button>
            {selectedGrant && (
              <>
                <Link className="btn" to={`/app/grants/${selectedGrant._id}`}>
                  <ExternalLink size={12} /> Open full screen
                </Link>
                {canWrite && <Link className="btn btn--accent" to={`/app/grants/${selectedGrant._id}/edit`}>
                  <Pencil size={12} /> Edit
                </Link>}
              </>
            )}
          </>
        }
      >
        {selectedGrant && (
          <GrantReadPanel
            grant={selectedGrant}
            documents={documents ?? []}
            reports={reports ?? []}
            employees={employees ?? []}
            employeeLinks={employeeLinks ?? []}
            secretVaultItems={secretVaultItems ?? []}
            committee={committeeById.get(String(selectedGrant.committeeId))}
            owner={(users ?? []).find((user) => String(user._id) === String(selectedGrant.boardOwnerUserId))}
            account={accountById.get(String(selectedGrant.linkedFinancialAccountId))}
            onLinkEmployee={async (employeeId, patch = {}) => {
              await upsertEmployeeLink({
                societyId: society._id,
                grantId: selectedGrant._id,
                employeeId,
                patch: { status: "eed_pending", source: "manual", ...patch },
              });
              toast.success("Employee linked to grant");
            }}
            onUnlinkEmployee={async (linkId) => {
              await removeEmployeeLink({ id: linkId });
              toast.success("Employee unlinked from grant");
            }}
            onCreateEmployee={async (draft) => {
              const employeeId = await createEmployee({
                societyId: society._id,
                firstName: String(draft.firstName ?? ""),
                lastName: String(draft.lastName ?? ""),
                email: draft.email ? String(draft.email) : undefined,
                phone: draft.phone ? String(draft.phone) : undefined,
                birthDate: draft.birthDate ? String(draft.birthDate) : undefined,
                addressLine1: draft.addressLine1 ? String(draft.addressLine1) : undefined,
                addressLine2: draft.addressLine2 ? String(draft.addressLine2) : undefined,
                city: draft.city ? String(draft.city) : undefined,
                province: draft.province ? String(draft.province) : undefined,
                postalCode: draft.postalCode ? String(draft.postalCode) : undefined,
                country: draft.country ? String(draft.country) : undefined,
                sinSecretVaultItemId: draft.sinSecretVaultItemId ? (draft.sinSecretVaultItemId as any) : undefined,
                role: String(draft.role ?? ""),
                startDate: String(draft.startDate ?? ""),
                endDate: draft.endDate ? String(draft.endDate) : undefined,
                employmentType: String(draft.employmentType ?? "FullTime"),
                hourlyWageCents: typeof draft.hourlyWageCents === "number" ? draft.hourlyWageCents : undefined,
                annualSalaryCents: typeof draft.annualSalaryCents === "number" ? draft.annualSalaryCents : undefined,
                worksafeBCNumber: draft.worksafeBCNumber ? String(draft.worksafeBCNumber) : undefined,
                cppExempt: Boolean(draft.cppExempt),
                eiExempt: Boolean(draft.eiExempt),
                notes: draft.notes ? String(draft.notes) : undefined,
              });
              toast.success("Employee created");
              return employeeId;
            }}
            onQueueEmployeeOrientationEmail={async (employee, grant) => {
              await createPendingEmail({
                societyId: society._id,
                nodeKey: "csj_remote_worker_orientation.queue_orientation_email",
                fromName: "Over the Edge",
                fromEmail: "ote@unbc.ca",
                to: String(employee.email ?? ""),
                subject: "Canada Summer Jobs remote work orientation resources",
                body: buildCsjOrientationEmailBody(employee),
                status: "ready",
                notes: `System workflow: CSJ remote worker orientation. Grant: ${grant.title}. Evidence for GCOS Young Workers/EED attestation.`,
              });
              toast.success("Orientation email queued in Outbox");
            }}
            onCreateSinVaultRecord={async (draft) => {
              const id = await createSecret({
                societyId: society._id,
                name: String(draft.name ?? "SIN - funded employee"),
                service: "Employee SIN",
                credentialType: "Social Insurance Number",
                ownerRole: "Employer",
                custodianPersonName: draft.custodianPersonName ? String(draft.custodianPersonName) : undefined,
                custodianEmail: draft.custodianEmail ? String(draft.custodianEmail) : undefined,
                storageMode: draft.secretValue ? "stored_encrypted" : "external_reference",
                externalLocation: draft.externalLocation ? String(draft.externalLocation) : undefined,
                secretValue: draft.secretValue ? String(draft.secretValue) : undefined,
                revealPolicy: "owner_admin_custodian",
                status: "Active",
                sensitivity: "high",
                accessLevel: "restricted",
                sourceExternalIds: [`grant:${String(selectedGrant._id)}`],
                notes: draft.notes ? String(draft.notes) : undefined,
              });
              toast.success("SIN vault record created");
              return id;
            }}
          />
        )}
      </Drawer>

      <Drawer
        open={!!grantDraft}
        onClose={grantForm.cancel}
        title="New grant"
        footer={
          <>
            <button type="button" className="btn" disabled={grantForm.saving} onClick={grantForm.cancel}>Cancel</button>
            <button
              type="button"
              className="btn btn--accent"
              {...recordSaveShortcut}
              disabled={!canWrite || grantForm.saving}
              onClick={() => {
                const payload = buildGrantPayload(grantDraft, society._id, actingUserId);
                void grantForm.save(validateGrantInput(payload), () => upsertGrant(payload), "Grant saved");
              }}
            >
              {grantForm.saving ? "Saving…" : "Save"}
            </button>
          </>
        }
      >
        {grantDraft && (
          <GrantEditorForm
            grantDraft={grantDraft}
            setGrantDraft={setGrantDraft}
            errors={grantErrors}
            committees={committees ?? []}
            users={users ?? []}
            accounts={accounts ?? []}
            documents={documents ?? []}
            reports={reports ?? []}
            accountById={accountById}
          />
        )}
      </Drawer>

      <Drawer
        open={!!txnDraft}
        onClose={txnForm.cancel}
        title={txnDraft?.id ? "Edit ledger entry" : "New ledger entry"}
        footer={
          <>
            <button type="button" className="btn" disabled={txnForm.saving} onClick={txnForm.cancel}>Cancel</button>
            <button
              type="button"
              className="btn btn--accent"
              {...recordSaveShortcut}
              disabled={!canWrite || txnForm.saving}
              onClick={() => {
                const payload = buildTransactionPayload(txnDraft, society._id, actingUserId);
                void txnForm.save(validateGrantTransactionInput(payload), () => upsertTransaction(payload), "Ledger entry saved");
              }}
            >
              {txnForm.saving ? "Saving…" : "Save"}
            </button>
          </>
        }
      >
        {txnDraft && (
          <div>
            <Field label="Grant" required error={txnErrors.grantId}>
              <Select placeholder="Choose a grant" value={txnDraft.grantId ?? ""} onChange={(value) => setTxnDraft({ ...txnDraft, grantId: value })}
                options={(grants ?? []).map((grant) => ({ value: grant._id, label: grant.title }))} />
            </Field>
            <div className="row mobile-pair" style={{ gap: 12 }}>
              <Field label="Date" required error={txnErrors.date}><DatePicker value={txnDraft.date ?? ""} onChange={(value) => setTxnDraft({ ...txnDraft, date: value })} /></Field>
              <Field label="Direction">
                <Select value={txnDraft.direction} onChange={(value) => setTxnDraft({ ...txnDraft, direction: value })}
                  options={[
                    { value: "inflow", label: "Inflow" },
                    { value: "outflow", label: "Outflow" },
                    { value: "commitment", label: "commitment" },
                    { value: "adjustment", label: "adjustment" },
                  ]} />
              </Field>
            </div>
            <Field label="Amount" hint="Dollars" required error={txnErrors.amountCents}><input className="input" type="number" inputMode="decimal" min="0" step="0.01" value={txnDraft.amountDollars ?? ""} onChange={(e) => setTxnDraft({ ...txnDraft, amountDollars: e.target.value })} /></Field>
            <Field label="Description" required error={txnErrors.description}><input className="input" value={txnDraft.description ?? ""} onChange={(e) => setTxnDraft({ ...txnDraft, description: e.target.value })} /></Field>
            <Field label="Evidence document">
              <Select value={txnDraft.documentId ?? ""} onChange={(value) => setTxnDraft({ ...txnDraft, documentId: value })}
                options={[{ value: "", label: "None" }, ...(documents ?? []).map((document) => ({ value: document._id, label: document.title }))]} />
            </Field>
            <Field label="Notes"><MarkdownEditor rows={4} value={txnDraft.notes ?? ""} onChange={(markdown) => setTxnDraft({ ...txnDraft, notes: markdown })} /></Field>
          </div>
        )}
      </Drawer>

      <Drawer
        open={!!reportDraft}
        onClose={reportForm.cancel}
        title={reportDraft?.id ? "Edit report" : "New report"}
        footer={
          <>
            <button type="button" className="btn" disabled={reportForm.saving} onClick={reportForm.cancel}>Cancel</button>
            <button
              type="button"
              className="btn btn--accent"
              {...recordSaveShortcut}
              disabled={!canWrite || reportForm.saving}
              onClick={() => {
                const payload = buildReportPayload(reportDraft, society._id, actingUserId);
                void reportForm.save(validateGrantReportInput(payload), () => upsertReport(payload), "Grant report saved");
              }}
            >
              {reportForm.saving ? "Saving…" : "Save"}
            </button>
          </>
        }
      >
        {reportDraft && (
          <div>
            <Field label="Grant" required error={reportErrors.grantId}>
              <Select placeholder="Choose a grant" value={reportDraft.grantId ?? ""} onChange={(value) => setReportDraft({ ...reportDraft, grantId: value })}
                options={(grants ?? []).map((grant) => ({ value: grant._id, label: grant.title }))} />
            </Field>
            <Field label="Title" required error={reportErrors.title}><input className="input" value={reportDraft.title} onChange={(e) => setReportDraft({ ...reportDraft, title: e.target.value })} /></Field>
            <div className="row mobile-pair" style={{ gap: 12 }}>
              <Field label="Status">
                <Select value={reportDraft.status} onChange={(value) => setReportDraft({ ...reportDraft, status: value })}
                  options={[
                    { value: "Upcoming", label: "Upcoming" },
                    { value: "Due", label: "Due" },
                    { value: "Submitted", label: "Submitted" },
                    { value: "Overdue", label: "Overdue" },
                  ]} />
              </Field>
              <Field label="Due" required error={reportErrors.dueAtISO}><DatePicker value={reportDraft.dueAtISO ?? ""} onChange={(value) => setReportDraft({ ...reportDraft, dueAtISO: value })} /></Field>
            </div>
            <Field label="Submitted"><DatePicker value={reportDraft.submittedAtISO ?? ""} onChange={(value) => setReportDraft({ ...reportDraft, submittedAtISO: value })} /></Field>
            <Field label="Spending to date" hint="Dollars" error={reportErrors.spendingToDateCents}><input className="input" type="number" inputMode="decimal" min="0" step="0.01" value={reportDraft.spendingToDateDollars ?? ""} onChange={(e) => setReportDraft({ ...reportDraft, spendingToDateDollars: e.target.value })} /></Field>
            <Field label="Outcome summary"><MarkdownEditor rows={4} value={reportDraft.outcomeSummary ?? ""} onChange={(markdown) => setReportDraft({ ...reportDraft, outcomeSummary: markdown })} /></Field>
            <Field label="Report document">
              <Select value={reportDraft.documentId ?? ""} onChange={(value) => setReportDraft({ ...reportDraft, documentId: value })}
                options={[{ value: "", label: "None" }, ...(documents ?? []).map((document) => ({ value: document._id, label: document.title }))]} />
            </Field>
            <Field label="Notes"><MarkdownEditor rows={4} value={reportDraft.notes ?? ""} onChange={(markdown) => setReportDraft({ ...reportDraft, notes: markdown })} /></Field>
          </div>
        )}
      </Drawer>
    </div>
  );
}
