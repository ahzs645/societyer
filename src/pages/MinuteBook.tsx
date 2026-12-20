import { RecordFormDrawer } from "../components/RecordFormDrawer";
import { meetingRecordKind } from "../../shared/meetingRecordKind";
import { usePermissionedMutation } from "../hooks/usePermissionedMutation";
import { LegalRecordsRequirements } from "../components/LegalRecordsRequirements";
/* eslint-disable max-lines-per-function */
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { usePermissions } from "../hooks/usePermissions";
import { useSociety } from "../hooks/useSociety";
import { organizationVocabulary } from "../lib/organizationVocabulary";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Badge, Button, Field } from "../components/ui";
import { Select } from "../components/Select";
import { DatePicker } from "../components/DatePicker";
import { OptionSelect } from "../components/OptionSelect";
import { useConfirm } from "../components/Modal";
import { useToast } from "../components/Toast";
import { MoreActionsMenu } from "../components/MoreActionsMenu";
import { BookOpen, Download, Plus, Trash2 } from "lucide-react";
import { formatDate } from "../lib/format";
import { optionLabel } from "../lib/orgHubOptions";
import { humanizeKey } from "../../shared/documentProvenance";
import { MarkdownEditor } from "../components/MarkdownEditor";
import { RecordTableMetadataEmpty } from "../components/RecordTableMetadataEmpty";
import {
  FIELD_TYPES,
  RecordListTable,
  RecordTableEmpty,
  RecordTablePhoneCard,
  staticRecordTable,
  RecordTable,
  RecordTableScope,
  RecordTableViewToolbar,
  RecordTableFilterChips,
  RecordTableFilterPopover,
  useObjectRecordTableData,
} from "@/platform/record-engine";
import type { Id } from "../../convex/_generated/dataModel";
import {
  downloadMinuteBookHtml,
  downloadMinuteBookCsv,
  type MinuteBookExportInput,
} from "../features/meetings/lib/minuteBookExport";
import { StatStrip, StatTile } from "../components/StatTile";
import { MobileFold } from "../components/MobileFold";

export function MinuteBookPage() {
  const society = useSociety();
  const { loaded, can } = usePermissions();
  const canWrite = loaded && can("minutes:write");
  const detail = useQuery(api.minuteBook.overview, society ? { societyId: society._id } : "skip");
  const upsert = usePermissionedMutation(api.minuteBook.upsert, canWrite);
  const remove = usePermissionedMutation(api.minuteBook.remove, canWrite);
  const confirm = useConfirm();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<any>(null);
  const [params, setParams] = useSearchParams();
  const [currentViewId, setCurrentViewId] = useState<Id<"views"> | undefined>(undefined);
  const [filterOpen, setFilterOpen] = useState(false);
  const tableData = useObjectRecordTableData({
    societyId: society?._id,
    nameSingular: "minuteBookItem",
    viewId: currentViewId,
  });

  const maps = useMemo(() => {
    const d = detail ?? {};
    return {
      documents: new Map<string, any>((d.documents ?? []).map((row: any) => [row._id, row])),
      meetings: new Map<string, any>((d.meetings ?? []).map((row: any) => [row._id, row])),
      minutes: new Map<string, any>((d.minutes ?? []).map((row: any) => [row._id, row])),
      filings: new Map<string, any>((d.filings ?? []).map((row: any) => [row._id, row])),
      policies: new Map<string, any>((d.policies ?? []).map((row: any) => [row._id, row])),
      workflowPackages: new Map<string, any>((d.workflowPackages ?? []).map((row: any) => [row._id, row])),
      writtenResolutions: new Map<string, any>((d.writtenResolutions ?? []).map((row: any) => [row._id, row])),
    };
  }, [detail]);

  const exportInput = useMemo<MinuteBookExportInput>(() => ({
    society: society ? { name: society.name, incorporationNumber: society.incorporationNumber ?? null } : undefined,
    items: Array.isArray(detail) ? [] : detail?.items ?? [],
    recordBundles: safeRows(detail, "recordBundles"),
    maps,
  }), [society, detail, maps]);

  const canExport = loaded && can("exports:download");
  const runExport = (format: "html" | "csv") => {
    if (!canExport) return;
    if (!detail) {
      toast.info("Minute book export", "Records are still loading. Try again in a moment.");
      return;
    }
    if (format === "csv") {
      downloadMinuteBookCsv(exportInput);
    } else {
      downloadMinuteBookHtml(exportInput);
    }
    toast.success(
      "Minute book export ready",
      format === "csv" ? "CSV index downloaded." : "Printable HTML index downloaded — open it and print to PDF.",
    );
  };

  useEffect(() => {
    if (!society || params.get("intent") !== "export" || !canExport) return;
    if (!detail) return;
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("intent");
      return next;
    }, { replace: true });
    runExport("html");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, setParams, society, detail, canExport]);

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const openNew = () => {
    if (!canWrite) return;
    setDraft({
      title: "",
      recordType: "minute_book_record",
      status: "NeedsReview",
    });
    setOpen(true);
  };

  // The picker edits the record's first document; any further linked documents
  // stay on the record (listed under the picker) unless removed there.
  const openRecord = (row: Record<string, unknown>) => {
    const [documentId, ...otherDocumentIds] = Array.isArray(row.documentIds) ? row.documentIds.map(String) : [];
    setDraft({ ...row, documentId, otherDocumentIds });
    setOpen(true);
  };

  const save = async () => {
    if (!canWrite) return;
    if (!draft) return;
    if (!String(draft.title ?? "").trim()) {
      toast.error("Record not saved", "Give the minute-book record a title.");
      return;
    }
    try {
    await upsert({
      id: draft._id,
      societyId: society._id,
      title: draft.title.trim(),
      recordType: draft.recordType || "minute_book_record",
      effectiveDate: draft.effectiveDate || undefined,
      status: draft.status || "NeedsReview",
      documentIds: draftDocumentIds(draft),
      meetingId: draft.meetingId || undefined,
      minutesId: draft.minutesId || undefined,
      filingId: draft.filingId || undefined,
      policyId: draft.policyId || undefined,
      workflowPackageId: draft.workflowPackageId || undefined,
      writtenResolutionId: draft.writtenResolutionId || undefined,
      signatureIds: draft.signatureIds ?? [],
      sourceEvidenceIds: draft.sourceEvidenceIds ?? [],
      archivedAtISO: draft.archivedAtISO || undefined,
      notes: draft.notes || undefined,
    });
    setOpen(false);
    setDraft(null);
    toast.success("Minute book record saved");
    } catch (error) {
      toast.error("Record not saved", error instanceof Error ? error.message : String(error));
    }
  };

  const confirmDelete = async (row: any) => {
    if (!canWrite) return;
    const ok = await confirm({
      title: "Delete minute book record?",
      message: `"${row.title}" will be removed from the minute book spine.`,
      confirmLabel: "Delete",
      tone: "danger",
    });
    if (!ok) return;
    await remove({ id: row._id });
    toast.success("Minute book record deleted");
  };

  const items = Array.isArray(detail) ? [] : detail?.items ?? [];
  const checks = safeRows(detail, "checks");
  const partial = Boolean(detail?.restrictedResources?.length || detail?.documentCoverageLimited);
  const recordBundles = safeRows(detail, "recordBundles");
  const openCheckCount = checks.filter((check: any) => check.status !== "unknown" && !check.ok).length;
  const bundleGapCount = recordBundles.reduce((count: number, row: any) => count + actionableGaps(row.gaps).length, 0);
  const recordSpineRecords = items.map((row: Record<string, unknown>) => ({
    ...row,
    linkedSource: linkSummary(row, maps, true),
  }));
  const showMetadataWarning = !tableData.loading && !tableData.objectMetadata;

  return (
    <div className="page page--wide">
      <PageHeader
        title="Minute book"
        icon={<BookOpen size={16} />}
        iconColor="purple"
        description={`Your ${organizationVocabulary(society).organizationNoun}'s legal records and the evidence behind them.`}
        info={<p>A legal record spine tying documents, meetings, minutes, resolutions, filings, signatures, policies, and workflow packages together.</p>}
        actions={
          <>
            <MoreActionsMenu
              items={[
                { id: "export-html", disabled: !canExport, label: "Export HTML", icon: <Download size={14} />, onSelect: () => runExport("html") },
                { id: "export-csv", disabled: !canExport, label: "Export CSV", icon: <Download size={14} />, onSelect: () => runExport("csv") },
              ]}
            />
            <button className="btn-action btn-action--primary" disabled={!canWrite} onClick={openNew}><Plus size={12} /> New record</button>
          </>
        }
      />

      {detail?.restrictedResources?.length > 0 && <p className="muted" role="status">Your role limits access to these record sections: {detail.restrictedResources.join(", ")}. Accessible records remain available.</p>}

      {detail?.documentCoverageLimited && <p className="muted" role="status">Some supporting documents are unavailable to your role. Document completeness is unknown.</p>}

      <StatStrip className="stat-strip--fit" ariaLabel="Minute book summary">
        <StatTile label="Connected records" value={recordBundles.length} />
        <StatTile label="Documents" value={detail?.restrictedResources?.includes("documents") ? "Restricted" : safeCount(detail, "documents")} />
        <StatTile label="Record gaps" value={bundleGapCount} tone={bundleGapCount ? "warn" : undefined} />
        <StatTile label="Open checks" value={openCheckCount} tone={openCheckCount ? "warn" : undefined} />
      </StatStrip>

      <RecordBundlesCard rows={recordBundles} partial={partial} />
      <MobileFold title="Required records and retention" summary="What to keep, who may see it, and for how long">
        <LegalRecordsRequirements organization={society} />
      </MobileFold>

      <MobileFold
        title={partial ? "Accessible evidence checks" : "Configured evidence checks"}
        summary={openCheckCount ? `${openCheckCount} of ${checks.length} need attention` : partial ? "Access limited" : `All ${checks.length} clear`}
      >
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card__head">
          <h2 className="card__title">{partial ? "Accessible evidence checks" : "Configured evidence checks"}</h2>
          <Badge tone={openCheckCount ? "warn" : partial ? "neutral" : "success"}>{openCheckCount ? `${openCheckCount} visible open` : partial ? "Access limited" : "No configured gaps"}</Badge>
        </div>
        <div className="card__body">
          <div className="grid two">
            {checks.map((check: any) => (
              <div key={check.key} className="row" style={{ alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
                <div>
                  <strong>{check.label}</strong>
                  <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>{check.detail}</div>
                </div>
                <Badge tone={check.ok ? "success" : check.severity === "danger" ? "danger" : check.severity === "warn" ? "warn" : "info"}>
                  {check.status === "unknown" ? "Unknown" : check.count}
                </Badge>
              </div>
            ))}
          </div>
        </div>
      </div>
      </MobileFold>

      {showMetadataWarning ? (
        <RecordTableMetadataEmpty societyId={society?._id} objectLabel="minute book record" />
      ) : tableData.objectMetadata ? (
        <RecordTableScope
          tableId="minuteBookItems"
          objectMetadata={tableData.objectMetadata}
          hydratedView={tableData.hydratedView}
          records={recordSpineRecords}
          onRecordClick={(_recordId, row) => openRecord(row)}
        >
          <RecordTableViewToolbar
            societyId={society._id}
            objectMetadataId={tableData.objectMetadata._id as Id<"objectMetadata">}
            icon={<BookOpen size={14} />}
            label="Record spine"
            views={tableData.views}
            currentViewId={currentViewId ?? tableData.views[0]?._id ?? null}
            onChangeView={(viewId) => setCurrentViewId(viewId as Id<"views">)}
            onOpenFilter={() => setFilterOpen((value) => !value)}
          />
          <RecordTableFilterPopover open={filterOpen} onClose={() => setFilterOpen(false)} />
          <RecordTableFilterChips />
          <RecordTable
            loading={tableData.loading || detail === undefined}
            emptyState={
              <div className="record-table__empty">
                <div className="record-table__empty-title">No manual minute book records yet.</div>
              </div>
            }
            renderCell={({ record, field }) => {
              if (field.name === "title") {
                return (
                  <div>
                    <strong>{record.title}</strong>
                    <div className="muted">{optionLabel("minuteBookRecordTypes", record.recordType)}</div>
                  </div>
                );
              }
              if (field.name === "linkedSource") return linkSummary(record, maps);
              if (field.name === "effectiveDate") {
                return record.effectiveDate ? <span>{formatDate(record.effectiveDate)}</span> : <span className="muted">—</span>;
              }
              if (field.name === "status") {
                return <Badge tone={toneForStatus(record.status)}>{optionLabel("minuteBookStatuses", record.status)}</Badge>;
              }
              return undefined;
            }}
            renderRowActions={(row) => (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => openRecord(row)}
                >
                  {canWrite ? "Edit" : "View"}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<Trash2 size={12} />}
                  iconOnly
                  aria-label="Delete minute book record"
                  disabled={!canWrite} onClick={() => confirmDelete(row)}
                />
              </>
            )}
          />
        </RecordTableScope>
      ) : (
        <div className="record-table__loading">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="record-table__loading-row" />
          ))}
        </div>
      )}

      <div className="spacer-4" />

      <MobileFold
        title="Linked records"
        summary={`${safeCount(detail, "documents")} documents · ${safeCount(detail, "meetings")} meetings · ${safeCount(detail, "filings")} filings · ${safeCount(detail, "policies") + safeCount(detail, "workflowPackages")} policies and packages`}
      >
      <div className="grid two minute-book-linked">
        <LinkedList restricted={detail?.restrictedResources?.includes("documents")} title="Canonical documents" rows={safeRows(detail, "documents")} getTitle={(row: any) => row.title} getMeta={(row: any) => row.category} />
        <LinkedList restricted={detail?.restrictedResources?.includes("meetings")} title="Meetings and minutes" rows={safeRows(detail, "meetings")} getTitle={(row: any) => <Link to={meetingRecordLink(row)}>{row.title}</Link>} getMeta={(row: any) => `${row.type === "AGM" ? organizationVocabulary(society).annualMeetingTitle : row.type} - ${row.scheduledAt ? formatDate(row.scheduledAt) : "unscheduled"}`} />
        <LinkedList restricted={detail?.restrictedResources?.includes("filings")} title="Filings" rows={safeRows(detail, "filings")} getTitle={(row: any) => humanize(row.kind)} getMeta={(row: any) => `${humanize(row.status)} - ${row.dueDate ? formatDate(row.dueDate) : "no due date"}`} />
        <LinkedList restricted={detail?.restrictedResources?.some((resource: string) => ["documents", "tasks"].includes(resource))} title="Policies and workflow packages" rows={[...safeRows(detail, "policies"), ...safeRows(detail, "workflowPackages")]} getTitle={(row: any) => row.policyName ?? row.packageName} getMeta={(row: any) => humanize(row.status ?? row.eventType)} />
      </div>
      </MobileFold>

      <RecordFormDrawer
        open={open}
        onClose={() => { setOpen(false); setDraft(null); }}
        title={draft?._id ? `${canWrite ? "Edit" : "View"} minute book record` : "New minute book record"}
        draft={draft}
        onSave={canWrite ? save : undefined}
      >
        {draft && (
          <fieldset disabled={!canWrite} style={{ border: 0, margin: 0, padding: 0 }}>
            <Field label="Title"><input className="input" value={draft.title ?? ""} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></Field>
            <div className="row" style={{ gap: 12 }}>
              <OptionSelect label="Record type" setName="minuteBookRecordTypes" value={draft.recordType ?? ""} onChange={(value) => setDraft({ ...draft, recordType: value })} />
              <OptionSelect label="Status" setName="minuteBookStatuses" value={draft.status ?? ""} onChange={(value) => setDraft({ ...draft, status: value })} />
            </div>
            <div className="row mobile-pair" style={{ gap: 12 }}>
              <Field label="Effective date"><DatePicker value={draft.effectiveDate ?? ""} onChange={(value) => setDraft({ ...draft, effectiveDate: value })} /></Field>
              <Field label="Archived date"><DatePicker value={draft.archivedAtISO ?? ""} onChange={(value) => setDraft({ ...draft, archivedAtISO: value })} /></Field>
            </div>
            <RecordSelect label="Document" value={draft.documentId} rows={safeRows(detail, "documents")} onChange={(value) => setDraft({ ...draft, documentId: value })} getLabel={(row: any) => row.title} />
            {draft.otherDocumentIds?.length > 0 && (
              <Field label="Also linked">
                <ul className="minute-book-linked-documents">
                  {(draft.otherDocumentIds as string[]).map((documentId) => {
                    const documentTitle: string = maps.documents.get(documentId)?.title ?? "Linked document";
                    return (
                      <li key={documentId}>
                        <span>{documentTitle}</span>
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<Trash2 size={12} />}
                          iconOnly
                          aria-label={`Unlink ${documentTitle}`}
                          onClick={() => setDraft({ ...draft, otherDocumentIds: (draft.otherDocumentIds as string[]).filter((id) => id !== documentId) })}
                        />
                      </li>
                    );
                  })}
                </ul>
              </Field>
            )}
            <RecordSelect label="Meeting" value={draft.meetingId} rows={safeRows(detail, "meetings")} onChange={(value) => setDraft({ ...draft, meetingId: value })} getLabel={(row: any) => row.title} />
            <RecordSelect label="Minutes" value={draft.minutesId} rows={safeRows(detail, "minutes")} onChange={(value) => setDraft({ ...draft, minutesId: value })} getLabel={(row: any) => `${row.heldAt ?? "Minutes"} - ${row.status ?? ""}`} />
            <RecordSelect label="Filing" value={draft.filingId} rows={safeRows(detail, "filings")} onChange={(value) => setDraft({ ...draft, filingId: value })} getLabel={(row: any) => row.kind} />
            <RecordSelect label="Policy" value={draft.policyId} rows={safeRows(detail, "policies")} onChange={(value) => setDraft({ ...draft, policyId: value })} getLabel={(row: any) => row.policyName} />
            <RecordSelect label="Workflow package" value={draft.workflowPackageId} rows={safeRows(detail, "workflowPackages")} onChange={(value) => setDraft({ ...draft, workflowPackageId: value })} getLabel={(row: any) => row.packageName} />
            <RecordSelect label="Written resolution" value={draft.writtenResolutionId} rows={safeRows(detail, "writtenResolutions")} onChange={(value) => setDraft({ ...draft, writtenResolutionId: value })} getLabel={(row: any) => row.title} />
            <Field label="Notes"><MarkdownEditor readOnly={!canWrite} rows={4} value={draft.notes ?? ""} onChange={(markdown) => setDraft({ ...draft, notes: markdown })} /></Field>
          </fieldset>
        )}
      </RecordFormDrawer>
    </div>
  );
}

type BundleGap = { key: string; label: string; severity?: string };
type BundleLink = { kind?: string; label?: string; href: string };
type RecordBundle = {
  key: string;
  type: string;
  title?: string;
  date?: string;
  status?: string;
  href?: string;
  badges?: Array<{ label?: string; tone?: string }>;
  gaps?: BundleGap[];
  counts?: Record<string, number>;
  links?: BundleLink[];
};
type BundleRecord = {
  _id: string;
  title: string;
  type: string;
  date: string | null;
  evidence: string;
  counts: string;
  gaps: string;
  status: string;
  bundle: RecordBundle;
};

const BUNDLE_TYPES = ["meeting", "filing", "policy", "written_resolution", "bylaw_amendment", "financials", "workflow_package", "archive"];

const BUNDLES_TABLE = staticRecordTable({
  id: "minute-book-bundles",
  nameSingular: "minuteBookBundle",
  namePlural: "minuteBookBundles",
  labelSingular: "Connected record",
  labelPlural: "Connected records",
  labelIdentifierFieldName: "title",
  density: "comfortable",
  fields: [
    { name: "title", label: "Record", fieldType: FIELD_TYPES.TEXT, size: 300, config: { groupable: false } },
    {
      name: "type",
      label: "Type",
      fieldType: FIELD_TYPES.SELECT,
      size: 150,
      isVisible: false,
      config: { options: BUNDLE_TYPES.map((type) => ({ value: type, label: labelize(type), color: "gray" })) },
    },
    { name: "date", label: "Date", fieldType: FIELD_TYPES.DATE, size: 120, isVisible: false },
    { name: "evidence", label: "Connected evidence", fieldType: FIELD_TYPES.TEXT, size: 260, config: { groupable: false } },
    { name: "counts", label: "Counts", fieldType: FIELD_TYPES.TEXT, size: 200, config: { groupable: false } },
    { name: "gaps", label: "Gaps", fieldType: FIELD_TYPES.TEXT, size: 240, config: { groupable: false } },
    { name: "status", label: "Status", fieldType: FIELD_TYPES.TEXT, size: 140 },
  ],
});

function RecordBundlesCard({ rows, partial }: { rows: RecordBundle[]; partial?: boolean }) {
  const annualMeetingTitle = organizationVocabulary(useSociety()).annualMeetingTitle;
  const navigate = useNavigate();
  const gapCount = rows.reduce((count, row) => count + actionableGaps(row.gaps).length, 0);
  const records = useMemo<BundleRecord[]>(
    () =>
      rows
        .slice()
        .sort((a, b) => {
          const gapDifference = gapScore(b.gaps) - gapScore(a.gaps);
          if (gapDifference !== 0) return gapDifference;
          return String(b.date ?? "").localeCompare(String(a.date ?? ""));
        })
        .map((row) => ({
          _id: row.key,
          title: bundleTitle(row),
          type: row.type,
          date: row.date ?? null,
          evidence: (row.links ?? []).map((link) => link.kind).filter(Boolean).join(", "),
          counts: Object.entries(row.counts ?? {}).filter(([, value]) => Number(value) > 0).map(([key, value]) => `${COUNT_LABELS[key] ?? humanizeKey(key)} ${value}`).join(", "),
          gaps: actionableGaps(row.gaps).map((gap) => gap.label).join(", "),
          status: sentenceCase(humanize(row.status)),
          bundle: row,
        })),
    [rows],
  );

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="card__head">
        <h2 className="card__title">Connected records</h2>
        <Badge tone={gapCount ? "warn" : partial ? "neutral" : "success"}>{gapCount ? `${gapCount} visible gaps` : partial ? "Access limited" : `${rows.length} records`}</Badge>
      </div>
      <RecordListTable<BundleRecord>
        variant="card"
        table={BUNDLES_TABLE}
        tableId="minute-book-bundles"
        label="Connected records"
        icon={<BookOpen size={14} />}
        records={records}
        onOpen={(record) => { if (record.bundle.href) navigate(record.bundle.href); }}
        renderCell={({ record, field }) => {
          const row = record.bundle;
          if (field.name === "title")
            return (
              <span>
                <strong>{record.title}</strong>
                <span className="row" style={{ gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                  {bundleChips(row, annualMeetingTitle).map((chip) => <Badge key={`${row.key}:${chip.label}`} tone={chip.tone}>{chip.label}</Badge>)}
                </span>
              </span>
            );
          if (field.name === "evidence") return <BundleLinks links={row.links ?? []} partial={partial} />;
          if (field.name === "counts") return <CountBadges counts={row.counts ?? {}} partial={partial} />;
          if (field.name === "gaps") return <GapBadges gaps={row.gaps ?? []} partial={partial} />;
          if (field.name === "status") return <Badge tone={toneForStatus(row.status)}>{record.status || "-"}</Badge>;
          return undefined;
        }}
        renderPhoneCard={(record, { open, selecting }) => {
          const row = record.bundle;
          const gaps = actionableGaps(row.gaps);
          const kinds = Array.from(new Set((row.links ?? []).map((link) => String(link.kind ?? "")).filter(Boolean)));
          return (
            <RecordTablePhoneCard
              title={record.title}
              badge={<Badge tone={toneForStatus(row.status)}>{record.status || "-"}</Badge>}
              meta={[bundleChips(row, annualMeetingTitle).map((chip) => chip.label).join(" · ")]}
              detail={[
                kinds.length ? `Linked: ${kinds.join(", ")}` : partial ? "No accessible linked evidence" : "No linked evidence",
                gaps.length ? `${gaps.length} ${gaps.length === 1 ? "gap" : "gaps"}` : "",
              ]}
              onOpen={row.href ? open : undefined}
              selecting={selecting}
            />
          );
        }}
        emptyState={<RecordTableEmpty title="No connected record bundles yet" />}
      />
    </div>
  );
}

function BundleLinks({ links, partial }: { links: any[]; partial?: boolean }) {
  if (!links.length) return <span className="muted">{partial ? "No accessible linked evidence" : "No linked evidence"}</span>;
  return (
    <div style={{ display: "grid", gap: 4 }}>
      {links.slice(0, 5).map((link) => (
        <div key={`${link.kind}:${link.label}`} style={{ fontSize: "var(--fs-sm)" }}>
          <Link to={link.href}>{link.kind}</Link>
          <span className="muted"> · {link.kind === "Filing" ? sentenceCase(String(link.label ?? "")) : singularizeOne(String(link.label ?? ""))}</span>
        </div>
      ))}
      {links.length > 5 && <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>+{links.length - 5} more links</div>}
    </div>
  );
}

function CountBadges({ counts, partial }: { counts: Record<string, number>; partial?: boolean }) {
  const entries = Object.entries(counts).filter(([, value]) => Number(value) > 0);
  if (!entries.length) return <span className="muted">{partial ? "No accessible counts" : "No counts"}</span>;
  return (
    <div className="minute-book-counts">
      {entries.map(([key, value]) => <span key={key}>{COUNT_LABELS[key] ?? humanizeKey(key)} <strong>{value}</strong></span>)}
    </div>
  );
}

function GapBadges({ gaps, partial }: { gaps: any[]; partial?: boolean }) {
  const visibleGaps = actionableGaps(gaps);
  if (!visibleGaps.length) return <Badge tone={partial ? "neutral" : "success"}>{partial ? "Access limited" : "No gaps"}</Badge>;
  return (
    <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
      {visibleGaps.slice(0, 4).map((gap) => (
        <Badge key={gap.key} tone={gap.severity === "danger" ? "danger" : gap.severity === "warn" ? "warn" : "info"}>{gap.label}</Badge>
      ))}
      {visibleGaps.length > 4 && <Badge tone="warn">+{visibleGaps.length - 4}</Badge>}
    </div>
  );
}

function actionableGaps(gaps: any[] = []) {
  return gaps.filter((gap) => gap.severity === "warn" || gap.severity === "danger");
}

function gapScore(gaps: any[] = []) {
  return gaps.reduce((score, gap) => {
    if (gap.severity === "danger") return score + 3;
    if (gap.severity === "warn") return score + 2;
    return score;
  }, 0);
}

function LinkedList({ title, rows, getTitle, getMeta, restricted }: any) {
  return (
    <div className="card">
      <div className="card__head">
        <h2 className="card__title">{title}</h2>
        <Badge>{restricted ? "Access limited" : rows.length}</Badge>
      </div>
      <div className="card__body">
        {rows.slice(0, 8).map((row: any) => (
          <div key={row._id} className="row" style={{ justifyContent: "space-between", gap: 12, padding: "6px 0" }}>
            <span>{getTitle(row)}</span>
            <span className="muted">{getMeta(row)}</span>
          </div>
        ))}
        {rows.length === 0 && <div className="muted">{restricted ? "This section requires additional access." : "No records yet."}</div>}
      </div>
    </div>
  );
}

/** The document links a save writes: the picked document first, then the record's
 * other linked documents. Clearing the picker drops only that first link. */
function draftDocumentIds(draft: { documentId?: string; otherDocumentIds?: string[] }): string[] {
  return [...new Set([draft.documentId, ...(draft.otherDocumentIds ?? [])].filter((id): id is string => Boolean(id)))];
}

function RecordSelect({ label, value, rows, onChange, getLabel }: any) {
  return (
    <Field label={label}>
      <Select
        value={value ?? ""}
        onChange={(value) => onChange(value || undefined)}
        options={[
          { value: "", label: `No ${label.toLowerCase()}` },
          ...rows.map((row: any) => ({ value: row._id, label: getLabel(row) })),
        ]}
      />
    </Field>
  );
}

function meetingRecordLink(meeting: any) {
  const kind = meetingRecordKind(meeting);
  return `/app/meetings/${meeting._id}?tab=${kind === "meeting" ? "overview" : kind}`;
}

function linkSummary(row: any, maps: any, textOnly = false) {
  const document = row.documentIds?.[0] ? maps.documents.get(row.documentIds[0]) : null;
  if (document) return textOnly ? document.title : <Link to={`/app/documents/${document._id}`}>{document.title}</Link>;
  const minutes = row.minutesId ? maps.minutes.get(row.minutesId) : null;
  const meeting = maps.meetings.get(minutes?.meetingId ?? row.meetingId);
  if (minutes) {
    const label = [meeting?.title || minutes.heldAt || "Minutes", minutes.approvedAt ? "Approved" : "Draft",
      minutes.adoptedRevision && "Revision " + minutes.adoptedRevision].filter(Boolean).join(" · ");
    return textOnly || !minutes.meetingId ? label : <Link to={`/app/meetings/${minutes.meetingId}?tab=minutes`}>{label}</Link>;
  }
  if (meeting) return textOnly ? meeting.title : <Link to={meetingRecordLink(meeting)}>{meeting.title}</Link>;
  const filing = row.filingId ? maps.filings.get(row.filingId) : null;
  if (filing) return textOnly ? filing.kind : <Link to="/app/filings">{filing.kind}</Link>;
  const policy = row.policyId ? maps.policies.get(row.policyId) : null;
  if (policy) return textOnly ? policy.policyName : <Link to="/app/policies">{policy.policyName}</Link>;
  const workflowPackage = row.workflowPackageId ? maps.workflowPackages.get(row.workflowPackageId) : null;
  if (workflowPackage) return textOnly ? workflowPackage.packageName : <Link to="/app/workflow-packages">{workflowPackage.packageName}</Link>;
  const writtenResolution = row.writtenResolutionId ? maps.writtenResolutions.get(row.writtenResolutionId) : null;
  if (writtenResolution) return textOnly ? writtenResolution.title : <Link to="/app/written-resolutions">{writtenResolution.title}</Link>;
  return textOnly ? "Not linked" : <span className="muted">Not linked</span>;
}

function safeRows(detail: any, key: string) {
  if (!detail || Array.isArray(detail)) return [];
  return detail[key] ?? [];
}

function safeCount(detail: any, key: string) {
  return safeRows(detail, key).length;
}

function labelize(value?: string) {
  const text = String(value ?? "-").replace(/_/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const COUNT_LABELS: Record<string, string> = {
  documents: "Documents",
  agendas: "Agendas",
  agendaItems: "Agenda items",
  materials: "Materials",
  attendance: "Attendance",
  motions: "Motions",
  signatures: "Signatures",
  notices: "Notices",
  tasks: "Tasks",
  amendments: "Amendments",
  required: "Signatures required",
  manualRecords: "Manual records",
  sourceEvidence: "Source evidence",
  signers: "Signers",
  parts: "Parts",
  filings: "Filings",
  meetings: "Meetings",
  archiveAccessions: "Archive accessions",
  restrictedSources: "Restricted sources",
  recordsLocations: "Records locations",
};

/**
 * "Change Of Directors" / "In Progress" → "Change of directors" / "In progress".
 * Only plain capitalised words are lowered, so acronyms (AGM, PIPA) and codes
 * (T3010) keep their case.
 */
function sentenceCase(value: string) {
  const words = value.split(" ");
  return words
    .map((word, index) => (index > 0 && /^[A-Z][a-z]+$/.test(word) ? word.toLowerCase() : word))
    .join(" ")
    .replace(/^./, (letter) => letter.toUpperCase());
}

/** Server labels read "1 tasks", "1 meeting materials"; a count of one takes the singular. */
function singularizeOne(label: string) {
  const match = /^1 ([^/]+?)(ies|s)$/.exec(label);
  if (!match) return label;
  return `1 ${match[1]}${match[2] === "ies" ? "y" : ""}`;
}

function bundleTitle(row: any) {
  const title = humanize(row.title);
  // Filing titles come from the filing kind ("ChangeOfDirectors"), not a person's wording.
  return row.type === "filing" ? sentenceCase(title) : title;
}

/** Type chip plus the server's badges, capitalised and without case-only duplicates ("filing"/"Filing"). */
function bundleChips(row: any, annualMeetingTitle = "AGM"): { label: string; tone?: any }[] {
  const chips: { label: string; tone?: any }[] = [{ label: labelize(row.type) }];
  // A meeting's type is stored as "AGM"; a corporation calls it an annual meeting.
  for (const badge of (row.badges ?? []).slice(0, 3)) chips.push({ label: badge.label === "AGM" ? annualMeetingTitle : sentenceCase(String(badge.label ?? "")), tone: badge.tone });
  // The Status column already shows the status; don't repeat it as a chip.
  const seen = new Set<string>([sentenceCase(humanize(row.status)).toLowerCase()]);
  return chips.filter((chip) => {
    const key = chip.label.toLowerCase();
    if (!chip.label || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Some connected records (filings, policy statuses) come through as raw
 * PascalCase identifiers (e.g. "ChangeOfDirectors", "ReviewDue") rather than
 * human-authored titles. Insert spaces before internal capitals so they read
 * as words; leave anything that already contains a space untouched so real
 * titles ("2025 annual general meeting agenda") pass through unchanged.
 */
function humanize(value?: string) {
  const raw = String(value ?? "");
  if (!raw || raw.includes(" ")) return raw;
  const spaced = raw.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function toneForStatus(status?: string) {
  const value = String(status ?? "").toLowerCase();
  if (value.includes("current") || value.includes("active") || value.includes("approved") || value.includes("verified") || value.includes("filed") || value.includes("complete") || value.includes("carried") || value.includes("ready")) return "success" as const;
  if (value.includes("review") || value.includes("draft") || value.includes("pending") || value.includes("circulating") || value.includes("collecting")) return "warn" as const;
  if (value.includes("archiv") || value.includes("reject") || value.includes("failed") || value.includes("cancelled") || value.includes("superseded") || value.includes("ceased")) return "danger" as const;
  return "neutral" as const;
}
