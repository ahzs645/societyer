import { useRecycleRecords } from "@/hooks/useRecycleRecords";
import { recordSaveShortcut } from "@/lib/dialogForm";
import { useDirtyCloseGuard } from "@/hooks/useDirtyCloseGuard";
import { useInterfaceMode } from "@/hooks/useInterfaceMode";
import { ContextHelp } from "@/components/ContextHelp";
import { DocumentFileInput, PaperlessLinkButton, type ChoosePaperlessLinks } from "@/features/paperless/PaperlessPickerContext";
import { DocumentFilePreview } from "../components/DocumentFilePreview";
import { hasErrors, validateDocumentInput, type FieldErrors } from "../../shared/recordValidation";
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useAction, useConvex, useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { useSociety } from "../hooks/useSociety";
import { usePermissions } from "../hooks/usePermissions";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Badge, Drawer, Field } from "../components/ui";
import { FileDropZone, useFileDrop } from "../components/FileDropZone";
import { Tabs } from "../components/primitives";
import { useIsMobile } from "../lib/useIsMobile";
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
import { Select } from "../components/Select";
import { useConfirm } from "../components/Modal";
import { useToast } from "../components/Toast";
import type { MenuSection } from "../components/Menu";
import { Plus, ChevronDown, Trash2, Flag as FlagIcon, Upload, Download, FolderOpen, History, BookOpen, ClipboardCheck, MessageSquare, Copy, Layers, FileSearch, Lock, Link2, ExternalLink, Unlink, RefreshCw } from "lucide-react";
import { formatDate, formatDateTime, pluralize } from "../lib/format";
import { DocumentVersionsDrawer } from "../components/DocumentVersions";
import { useDocumentUpload } from "../hooks/useDocumentUpload";
import { MoreActionsMenu } from "../components/MoreActionsMenu";
import { organizationVocabulary } from "../lib/organizationVocabulary";
import { isCorporation } from "../../shared/organizationDomain";
import { documentHasFile, openDocumentFile } from "../lib/documentOpen";
import {
  documentCategoryFacets,
  documentCategoryGroupKey,
  documentCategoryLabel,
  documentCategoryOptions,
  documentCategoryTone,
} from "../../shared/documentCategories";
import {
  documentReviewStatusLabel,
  documentReviewStatusTone,
} from "../../shared/documentReviewStatus";
import { SOURCE_VERSION_STATUS_LABELS, type SourceVersionStatus } from "../../shared/documentVersioning";
import { LinkExternalDocumentDialog } from "../features/externalDocuments/LinkExternalDocumentDialog";
import { useExternalDocumentActions } from "../features/externalDocuments/useExternalDocumentActions";
import { useOptionalQuery } from "../hooks/useOptionalQuery";

type ShowFilter = "all" | "needs_review" | "duplicates" | "versions";

const SHOW_FILTERS: [ShowFilter, string, ReactNode][] = [
  ["all", "All", undefined],
  ["needs_review", "Needs review", <ClipboardCheck key="r" size={12} />],
  ["duplicates", "Duplicates", <Copy key="d" size={12} />],
  ["versions", "Version groups", <Layers key="v" size={12} />],
];

export function DocumentsPage() {
  const [previewFile, setPreviewFile] = useState<any | null>(null);
  const society = useSociety();
  const permissions = usePermissions();
  const canEdit = permissions.loaded && permissions.can("documents:write");
  const externalActions = useExternalDocumentActions(society?._id);
  const [externalLinkOpen, setExternalLinkOpen] = useState(false);
  const canReviewImports = permissions.loaded && permissions.can("settings:read");
  // Light projection: no content blobs, no per-row queries (findings D-16, D-21).
  const browse = useQuery(api.documents.browse, society ? { societyId: society._id } : "skip");
  const reviewQueues = useQuery(api.documents.reviewQueues, society ? { societyId: society._id } : "skip");
  const pendingImports = useOptionalQuery(api.importSessions.pendingByTarget, society && canReviewImports ? { societyId: society._id } : "skip");
  const create = useMutation(api.documents.create);
  const flag = useMutation(api.documents.flagForDeletion);
  const { moved } = useRecycleRecords();
  const remove = useMutation(api.documents.remove);
  const getDownloadTarget = useAction(api.documentVersions.getDownloadTarget);
  const convex = useConvex();
  const committees = useQuery(api.committees.list, society && permissions.loaded && permissions.can("committees:read") ? { societyId: society._id } : "skip");
  const confirm = useConfirm();
  const toast = useToast();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<any>(null);
  const [prefill, setPrefill] = useState({ title: "", category: "Other" });
  const startDocument = (title = "", category = "Other") => {
    setPrefill({ title, category });
    setForm({ title, category, tagText: "", retentionYears: "10" });
    setFormErrors({});
    setOpen(true);
  };
  const [versionsFor, setVersionsFor] = useState<{ id: any; title: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const sourceOpenGuidanceShown = useRef(false);
  const [formErrors, setFormErrors] = useState<FieldErrors>({});
  const dirty = Boolean(form && (form.title !== prefill.title || form.category !== prefill.category ||
    form.tagText || form.committeeId || form.retentionYears !== "10" || form._file || form._paperless));
  const closeForm = () => { setOpen(false); setForm(null); };
  const discard = useDirtyCloseGuard(dirty, closeForm, "document details");
  const cancel = () => { if (!busy) void discard(); };
  const documentUpload = useDocumentUpload(society?._id);
  const [currentViewId, setCurrentViewId] = useState<Id<"views"> | undefined>(undefined);
  const [filterOpen, setFilterOpen] = useState(false);
  const categoryParam = searchParams.get("category");
  const isMobile = useIsMobile();
  const mode = useInterfaceMode();
  const compactFilters = isMobile || mode === "simple";
  const categoryKey = categoryParam ? documentCategoryGroupKey(categoryParam) : null;
  const show = SHOW_FILTERS.find(([value]) => value === searchParams.get("show"))?.[0] ?? "all";
  const showArchived = searchParams.get("archived") === "1";
  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    setSearchParams(next, { replace: true });
  };

  const tableData = useObjectRecordTableData({
    societyId: society?._id,
    nameSingular: "document",
    viewId: currentViewId,
  });
  const showMetadataWarning = !tableData.loading && !tableData.objectMetadata;
  // Workspaces restored from older backups carry document metadata without the
  // review columns; top it up once (idempotent seed) for people who may.
  const ensureMetadata = useMutation(api.seedRecordTableMetadata.ensureForSociety);
  const metadataUpgradeTried = useRef(false);
  const canSeedMetadata = permissions.loaded && permissions.can("settings:write");
  const missingReviewFields = Boolean(tableData.objectMetadata && !tableData.objectMetadata.fields.some((field: any) => field.name === "reviewStatus"));
  useEffect(() => {
    if (!society || !missingReviewFields || !canSeedMetadata || metadataUpgradeTried.current) return;
    metadataUpgradeTried.current = true;
    void ensureMetadata({ societyId: society._id }).catch(() => undefined);
  }, [society, missingReviewFields, canSeedMetadata, ensureMetadata]);
  // Open the review layout by default when the workspace has it.
  const reviewViewId = tableData.views.find((view) => view.name === "Review and provenance")?._id;
  const effectiveViewId = currentViewId ?? (reviewViewId as Id<"views"> | undefined);
  useEffect(() => {
    if (!currentViewId && reviewViewId) setCurrentViewId(reviewViewId as Id<"views">);
  }, [currentViewId, reviewViewId]);
  const allRows: any[] = useMemo(() => browse?.rows ?? [], [browse]);
  const activeRows = useMemo(() => allRows.filter((row) => showArchived || !row.archivedAtISO), [allRows, showArchived]);
  // Corporations file articles and a certificate of incorporation; societies a constitution and bylaws.
  const corporationAudience = society ? isCorporation(society) : undefined;
  const bcCompanyAudience = society ? organizationVocabulary(society).bcCompany : undefined;
  const categoryAudience = useMemo(
    () => (corporationAudience === undefined ? undefined : { corporation: corporationAudience, bcCompany: bcCompanyAudience }),
    [corporationAudience, bcCompanyAudience],
  );
  const facets = useMemo(() => {
    const options = documentCategoryFacets(activeRows, categoryAudience);
    // A link or an archive change can leave the active filter with zero matches.
    // Keep the selection visible and removable in either view.
    if (categoryParam && categoryKey && !options.some((facet) => facet.key === categoryKey)) {
      options.push({
        key: categoryKey,
        value: categoryParam,
        label: documentCategoryLabel(categoryParam, categoryAudience),
        tone: documentCategoryTone(categoryParam),
        count: 0,
      });
    }
    return options;
  }, [activeRows, categoryAudience, categoryKey, categoryParam]);
  const showCounts = useMemo(() => ({
    all: activeRows.length,
    needs_review: activeRows.filter((row) => row.reviewStatus === "needs_review" || row.reviewStatus === "in_review").length,
    duplicates: activeRows.filter((row) => row.duplicateCount > 1).length,
    versions: activeRows.filter((row) => row.versionKey && row.versionCount > 1).length,
  }), [activeRows]);
  const records = useMemo(
    () => activeRows
      .filter((row) => !categoryKey || row.categoryKey === categoryKey)
      .filter((row) => show === "all"
        || (show === "needs_review" && (row.reviewStatus === "needs_review" || row.reviewStatus === "in_review"))
        || (show === "duplicates" && row.duplicateCount > 1)
        || (show === "versions" && row.versionKey && row.versionCount > 1))
      .map((row) => ({ ...row, flagged: row.flaggedForDeletion ? "Purge" : "" })),
    [activeRows, categoryKey, show],
  );
  // ?intent=new&category=…&title=… (dashboard remediation "Upload evidence")
  // opens the new-document form prefilled instead of a bare list (G-24).
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    if (params.get("intent") !== "new" || !canEdit || !society) return;
    startDocument(params.get("title") ?? "", params.get("category") ?? "Other");
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("intent");
      next.delete("category");
      next.delete("title");
      return next;
    }, { replace: true });
  }, [canEdit, params, setParams, society]);
  const categoryOptions = useMemo(() => documentCategoryOptions(allRows.map((row) => row.category), categoryAudience), [allRows, categoryAudience]);
  // Quick upload: the overflow menu's Upload opens the picker, and a file
  // dropped anywhere on the page becomes a new document. Drags inside a
  // drawer or dialog (Add document, File history) or onto a zone belong to
  // that surface, so the page leaves them alone. Any type, no size cap, no
  // paste, as before.
  // quickUpload is declared after the loading returns; the ref reaches it.
  const quickUploadRef = useRef<((file: File) => Promise<void>) | null>(null);
  const quickDrop = useFileDrop({
    disabled: !documentUpload.canUpload || busy || !canEdit,
    onFiles: ([file]) => { if (file) void quickUploadRef.current?.(file); },
  });
  const onPage = (event: DragEvent<HTMLElement>) => !(event.target instanceof Element && event.target.closest('[role="dialog"], .file-drop'));
  // A file let go elsewhere in a drawer that nothing there took must not
  // open in the tab and drop the user out of the app.
  const swallow = (event: DragEvent<HTMLElement>) => {
    if (event.defaultPrevented || !Array.from(event.dataTransfer?.types ?? []).includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "none";
  };
  const pageDropHandlers = documentUpload.canUpload ? {
    onDragEnter: (event: DragEvent<HTMLElement>) => { if (onPage(event)) quickDrop.rootProps.onDragEnter(event); },
    onDragOver: (event: DragEvent<HTMLElement>) => { if (onPage(event)) quickDrop.rootProps.onDragOver(event); else swallow(event); },
    onDragLeave: (event: DragEvent<HTMLElement>) => { if (onPage(event)) quickDrop.rootProps.onDragLeave(event); },
    onDrop: (event: DragEvent<HTMLElement>) => { if (onPage(event)) quickDrop.rootProps.onDrop(event); else swallow(event); },
  } : {};

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const openNew = () => {
    if (!canEdit) return;
    startDocument();
  };

  const choosePaperless: ChoosePaperlessLinks = ([item]) => {
    setForm({ ...form, _paperless: item, _file: undefined, fileName: item.fileName, title: form.title || item.title });
  };

  const save = async () => {
    if (!canEdit || busy) return;
    const payload = documentPayload(form);
    // An attached file names an otherwise untitled document.
    if (!String(payload.title ?? "").trim() && form._file?.name) payload.title = form._file.name;
    const validation = validateDocumentInput(payload);
    if (form.retentionYears === "") validation.retentionYears = "Enter a retention period in years.";
    setFormErrors(validation);
    if (hasErrors(validation)) return;
    setBusy(true);
    try {
      if (form._paperless) await form._paperless.link(payload);
      else if (form._file) await documentUpload.upload(form._file, payload);
      else await create({ societyId: society._id, ...payload });
      closeForm();
      toast.success("Document saved");
    } catch (error: any) {
      toast.error(error?.message ?? "Document save failed");
    } finally {
      setBusy(false);
    }
  };

  const quickUpload = async (file: File) => {
    if (!canEdit || busy) return;
    setBusy(true);
    try {
      await documentUpload.upload(file, { title: file.name, category: "Other", tags: [], retentionYears: 10 });
      toast.success("Document uploaded");
    } catch (error: any) {
      toast.error(error?.message ?? "Upload failed");
    } finally {
      setBusy(false);
    }
  };
  quickUploadRef.current = quickUpload;

  const openFile = async (row: any) => {
    try {
      const result = await openDocumentFile(row, {
        getDownloadTarget: (args) => getDownloadTarget(args as any),
        getLegacyUrl: (storageId) => convex.query(api.files.getUrl, { storageId }),
        getExternalTarget: externalActions.getExternalTarget,
      });
      if (result === "simulated") toast.info("Demo mode — no real file is stored, so the download is simulated.");
      else if (result === "none") toast.info("No file or link is attached to this document.");
      else if (result === "external" && row.externalReference && !sourceOpenGuidanceShown.current) {
        sourceOpenGuidanceShown.current = true;
        toast.info("Source access checked", "If the source tab did not open, allow pop-ups for Societyer and choose Open at source again.");
      }
    } catch (error: any) {
      toast.error("Could not open the file", error?.message ?? String(error));
    }
  };

  const deleteDocument = async (row: any) => {
    const ok = await confirm({
      title: "Move document to Recycle Bin?",
      message: row.externalReference
        ? `The Societyer record "${row.title}" will move to the Recycle Bin${row.linkedRecordCount ? `, and ${row.linkedRecordCount} linked record${row.linkedRecordCount === 1 ? "" : "s"} will lose this reference` : ""}. The file in its source service will remain.`
        : `"${row.title}" will move to the Recycle Bin${row.linkedRecordCount ? `, and ${row.linkedRecordCount} linked record${row.linkedRecordCount === 1 ? "" : "s"} will lose this source` : ""}${documentHasFile(row) ? ". Its attached file metadata goes with it" : ""}.`,
      confirmLabel: "Move to Recycle Bin",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await moved(await remove({ id: row._id }));
    } catch (error: any) {
      toast.error("Could not move document", error?.message ?? String(error));
    }
  };

  const menuSections = (row: any): MenuSection[] => row.externalReference ? [
    {
      id: "open",
      items: [
        { id: "review", label: "Open review page", icon: <ClipboardCheck size={14} />, onSelect: () => navigate(`/app/documents/${row._id}`) },
        { id: "source", label: "Open at source", icon: <ExternalLink size={14} />, disabled: !externalActions.moduleEnabled || Boolean(externalActions.unavailableReason) || !externalActions.sourceFor(row)?.enabled || Boolean(externalActions.busyDocumentId), onSelect: () => { void openFile(row); } },
        { id: "check", label: "Check link", icon: <RefreshCw size={14} />, disabled: !externalActions.moduleEnabled || Boolean(externalActions.unavailableReason) || !externalActions.sourceFor(row)?.enabled || Boolean(externalActions.busyDocumentId), onSelect: () => { void externalActions.resolve(row).then(() => toast.success("Source access checked", "This document is available to the signed-in Microsoft reader.")).catch(error => toast.error("Could not check link", error instanceof Error ? error.message : String(error))); } },
      ],
    },
    {
      id: "manage",
      items: [
        { id: "unlink", label: "Unlink…", icon: <Unlink size={14} />, disabled: !canEdit || Boolean(externalActions.busyDocumentId), onSelect: () => { void externalActions.unlink(row); } },
        { id: "delete", label: "Move to Recycle Bin", icon: <Trash2 size={14} />, disabled: !canEdit || Boolean(externalActions.busyDocumentId), destructive: true, onSelect: () => { void deleteDocument(row); } },
      ],
    },
  ] : [
    {
      id: "open",
      items: [
        { id: "review", label: "Open review page", icon: <ClipboardCheck size={14} />, onSelect: () => navigate(`/app/documents/${row._id}`) },
        { id: "preview", label: "Preview file", icon: <FileSearch size={14} />, disabled: !documentHasFile(row), onSelect: () => setPreviewFile(row) },
        { id: "file", label: "Download original", icon: <Download size={14} />, disabled: !documentHasFile(row), onSelect: () => { void openFile(row); } },
        { id: "history", label: "File history", icon: <History size={14} />, onSelect: () => setVersionsFor({ id: row._id, title: row.title }) },
      ],
    },
    {
      id: "manage",
      items: [
        { id: "flag", label: row.flaggedForDeletion ? "Unflag for purge" : "Flag for purge", icon: <FlagIcon size={14} />, disabled: !canEdit, onSelect: () => { void flag({ id: row._id, flagged: !row.flaggedForDeletion }).catch((error: any) => toast.error("Could not update document flag", error?.message ?? String(error))); } },
        { id: "delete", label: "Move to Recycle Bin", icon: <Trash2 size={14} />, destructive: true, disabled: !canEdit, onSelect: () => { void deleteDocument(row); } },
      ],
    },
  ];

  const pendingDocumentCandidates = Number(pendingImports?.byKind?.documentCandidate ?? 0);

  return (
    <div className={`page file-drop-target is-${quickDrop.dragState}`} {...pageDropHandlers}>
      {previewFile && <DocumentFilePreview document={previewFile} onClose={() => setPreviewFile(null)} />}
      <PageHeader
        title="Documents"
        icon={<FolderOpen size={16} />}
        iconColor="gray"
        description="Every record and source file the organization keeps."
        info={
          // The 10-year records default follows the society records rules.
          !organizationVocabulary(society).isSociety
            ? <p>{organizationVocabulary(society).governingDocumentsTitle}, minutes, statements, policies, imported sources, and other records.</p>
            : <p>Constitution, bylaws, minutes, statements, policies and imported sources. Keep records at least 10 years; financial records 7 years (CRA).</p>
        }
        actions={
          <>
            {documentUpload.canUpload && (
              <DocumentFileInput {...quickDrop.inputProps} onPaperlessLinks={async ([item]) => {
                await item.link({ category: "Other", tags: [], retentionYears: 10 });
                toast.success("Paperless document linked", item.title);
              }} />
            )}
            <MoreActionsMenu
              items={[
                {
                  id: "library",
                  label: "Library",
                  icon: <BookOpen size={14} />,
                  onSelect: () => navigate("/app/library"),
                },
                {
                  id: "archived",
                  label: showArchived ? "Hide archived and merged copies" : "Show archived and merged copies",
                  icon: <Layers size={14} />,
                  onSelect: () => setParam("archived", showArchived ? null : "1"),
                },
                ...(documentUpload.canUpload
                  ? [
                      {
                        id: "upload",
                        label: documentUpload.destination === "paperless" ? "Upload to Paperless" : "Upload",
                        icon: <Upload size={14} />,
                        disabled: busy || !canEdit,
                        onSelect: quickDrop.open,
                      },
                    ]
                  : []),
              ]}
            />
            {externalActions.moduleEnabled && <button className="btn-action" disabled={busy || !canEdit} onClick={() => setExternalLinkOpen(true)}><Link2 size={12} /> Link existing document</button>}
            <button className="btn-action btn-action--primary" disabled={busy || !canEdit} onClick={openNew}>
              <Plus size={12} /> New document
            </button>
          </>
        }
      />

      {permissions.loaded && !canEdit && <p className="muted">Read only. Creating, uploading, syncing or deleting documents requires edit permission.</p>}

      {reviewQueues && <DocumentQueues queues={reviewQueues} />}

      {(pendingImports?.pending ?? 0) > 0 && (
        <div className="card documents-import-card">
          <div className="card__head">
            <div>
              <h2 className="card__title"><FileSearch size={14} /> Import candidates awaiting review</h2>
              <p className="card__subtitle">
                {pendingImports.pending.toLocaleString()}{pendingImports.truncated ? "+" : ""} staged record{pendingImports.pending === 1 ? "" : "s"}
                {pendingDocumentCandidates ? <> ({pendingDocumentCandidates.toLocaleString()} document candidate{pendingDocumentCandidates === 1 ? "" : "s"})</> : null}
                {" · "}Metadata only until approved.{" "}
                <ContextHelp label="About import review">Reviewers can approve records from all import sessions in this queue.</ContextHelp>
              </p>
            </div>
            <Link className="btn-action btn-action--primary" to="/app/imports">Open review queue</Link>
          </div>
        </div>
      )}

      {browse && compactFilters && (
        <div className="documents-facets-compact" aria-label="Document filters">
          <Select
            size="sm"
            aria-label="Show"
            value={show}
            onChange={(value) => setParam("show", value === "all" ? null : value)}
            options={SHOW_FILTERS
              .filter(([value]) => value === "all" || show === value || showCounts[value] > 0)
              .map(([value, label]) => ({ value, label: `${label} (${showCounts[value].toLocaleString()})` }))}
          />
          <Select
            size="sm"
            aria-label="Category"
            value={facets.find((facet) => facet.key === categoryKey)?.value ?? ""}
            onChange={(value) => setParam("category", value || null)}
            options={[
              { value: "", label: "All categories" },
              ...facets.map((facet) => ({ value: facet.value, label: `${facet.label} (${facet.count.toLocaleString()})` })),
            ]}
          />
          {showArchived && (
            <button type="button" className="chip is-active" aria-pressed="true" onClick={() => setParam("archived", null)}>
              <Layers size={12} /> Including archived ×
            </button>
          )}
        </div>
      )}

      {browse && !compactFilters && (
        <div className="documents-facets documents-facets--single" aria-label="Document filters">
          <div className="documents-facets__row" role="group" aria-label="Show">
            {SHOW_FILTERS
              // Empty queues add nothing to choose from; keep the active one so it can be cleared.
              .filter(([value]) => value === "all" || show === value || showCounts[value] > 0)
              .map(([value, label, icon]) => (
                <button key={value} type="button" className={`chip${show === value ? " is-active" : ""}`} aria-pressed={show === value} onClick={() => setParam("show", value === "all" ? null : value)}>
                  {icon}{label} <span className="chip__count">{showCounts[value].toLocaleString()}</span>
                </button>
              ))}
            {showArchived && (
              <button type="button" className="chip is-active" aria-pressed="true" onClick={() => setParam("archived", null)}>
                <Layers size={12} /> Including archived ×
              </button>
            )}
          </div>
          <span className="documents-facets__divider" aria-hidden="true" />
          <div className="documents-facets__row" role="group" aria-label="Category">
            {facets.map((facet) => (
              <button key={facet.key} type="button" className={`chip${categoryKey === facet.key ? " is-active" : ""}`} aria-pressed={categoryKey === facet.key} onClick={() => setParam("category", categoryKey === facet.key ? null : facet.value)}>
                {facet.label} <span className="chip__count">{facet.count.toLocaleString()}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {showMetadataWarning ? (
        <RecordTableMetadataEmpty societyId={society?._id} objectLabel="document" />
      ) : tableData.objectMetadata ? (
        <RecordTableScope
          tableId="documents"
          objectMetadata={tableData.objectMetadata}
          hydratedView={tableData.hydratedView}
          records={records}
          onRecordClick={(recordId) => navigate(`/app/documents/${recordId}`)}
        >
          <RecordTableViewToolbar
            societyId={society._id}
            objectMetadataId={tableData.objectMetadata._id as Id<"objectMetadata">}
            icon={<FolderOpen size={14} />}
            label="All documents"
            views={tableData.views}
            currentViewId={effectiveViewId ?? tableData.views[0]?._id ?? null}
            onChangeView={(viewId) => setCurrentViewId(viewId as Id<"views">)}
            onOpenFilter={() => setFilterOpen((x) => !x)}
          />
          <RecordTableFilterPopover open={filterOpen} onClose={() => setFilterOpen(false)} />
          <RecordTableFilterChips />
          <RecordTable
            loading={tableData.loading || browse === undefined}
            emptyState={<div className="muted" style={{ padding: 16 }}>No documents match these filters.</div>}
            renderCell={({ record: r, field }) => {
              if (field.name === "title") return <DocumentTitleCell row={r} />;
              if (field.name === "category") return <Badge tone={documentCategoryTone(r.category)}>{documentCategoryLabel(r.category, categoryAudience)}</Badge>;
              if (field.name === "reviewStatus") return <Badge tone={documentReviewStatusTone(r.reviewStatus)}>{documentReviewStatusLabel(r.reviewStatus)}</Badge>;
              if (field.name === "sourceDate") return r.sourceDate ? <span>{r.sourceDate}</span> : <span className="muted">—</span>;
              if (field.name === "sourceSystemLabel") return r.externalReference ? <span>External document</span> : r.sourceSystemLabel ? <span>{r.sourceSystemLabel}</span> : <span className="muted">Added here</span>;
              if (field.name === "sourceVersionStatus") return r.sourceVersionStatus
                ? <Badge tone={r.sourceVersionStatus === "approved" || r.sourceVersionStatus === "signed" ? "success" : r.sourceVersionStatus === "draft" ? "neutral" : "info"}>{SOURCE_VERSION_STATUS_LABELS[r.sourceVersionStatus as SourceVersionStatus] ?? r.sourceVersionStatus}{r.sourceVersionStatusDetected ? "*" : ""}</Badge>
                : <span className="muted">—</span>;
              if (field.name === "linkedRecordCount") return r.linkedRecordCount
                ? <span title={(r.linkedTargets ?? []).join(", ") || undefined}>{r.linkedRecordCount}</span>
                : <span className="muted">0</span>;
              if (field.name === "createdAtISO") return <span>{formatDate(r.createdAtISO)}</span>;
              if (field.name === "retentionYears") return <span className="muted">{r.retentionYears ? `${r.retentionYears}y` : "—"}</span>;
              if (field.name === "tags") return (
                <div className="tag-list">
                  {displayTags(r.tags).map((t: string) => <Badge key={t}>{t}</Badge>)}
                </div>
              );
              if (field.name === "flagged") return r.flaggedForDeletion ? <Badge tone="danger"><FlagIcon size={11} /> Purge</Badge> : null;
              return undefined;
            }}
            rowMenuSections={menuSections}
          />
        </RecordTableScope>
      ) : null}

      <Drawer
        open={open} onClose={cancel} title="Add document"
        footer={<>
          <button className="btn" disabled={busy} onClick={cancel}>Cancel</button>
          <button className="btn btn--accent" {...recordSaveShortcut} disabled={busy || !canEdit} onClick={save}>{busy ? "Saving…" : "Save"}</button>
        </>}
      >
        {form && (
          <fieldset className="form-stack document-create" disabled={busy || !canEdit}>
            <Field label="Title" required={!form._file} error={formErrors.title}><input className="input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
            <Field label="Category" error={formErrors.category}>
              <Select
                value={form.category}
                onChange={(v) => setForm({ ...form, category: v })}
                searchable
                options={categoryOptions}
              />
            </Field>
            {documentUpload.canUpload ? (
              <Field label="Attach file" hint={documentUpload.destination === "paperless" ? "Paperless stores the original. Societyer links to it." : "Upload a file or link an existing Paperless document."}>
                <FileDropZone
                  ariaLabel="Attach file"
                  title="Drop a file here"
                  touchTitle="Attach a file"
                  chooseLabel={documentUpload.chooseLabel}
                  maxBytes={documentUpload.maxBytes}
                  onPaperlessLinks={choosePaperless}
                  onFiles={([file]) => { if (file) setForm({ ...form, _file: file, _paperless: undefined, fileName: file.name }); }}
                />
              </Field>
            ) : (
              <Field label="Attach file" hint="Choose an existing Paperless document when device uploads are unavailable.">
                <PaperlessLinkButton onPaperlessLinks={choosePaperless} />
              </Field>
            )}
            {form.fileName && (
              <div className="btn-row document-create__file">
                <span className="document-file-name">{form.fileName}</span>
                <button type="button" className="btn" onClick={() => setForm({ ...form, _file: undefined, _paperless: undefined, fileName: undefined })}>Remove attachment</button>
              </div>
            )}
            <Field label="Committee (optional)">
              <Select
                value={form.committeeId ?? ""}
                onChange={(v) => setForm({ ...form, committeeId: v || undefined })}
                clearable
                searchable
                options={(committees ?? []).map((c: any) => ({ value: c._id, label: c.name }))}
              />
            </Field>
            <Field label="Tags (comma-separated)">
              <input className="input" value={form.tagText} onChange={(e) => setForm({ ...form, tagText: e.target.value })} />
            </Field>
            <Field label="Retention (years)" required error={formErrors.retentionYears}><input className="input" type="number" min="0" value={form.retentionYears} onChange={(e) => setForm({ ...form, retentionYears: e.target.value })} /></Field>
          </fieldset>
        )}
      </Drawer>

      {externalLinkOpen && <LinkExternalDocumentDialog societyId={society._id} open onClose={() => setExternalLinkOpen(false)} onLinked={(documentId) => { setExternalLinkOpen(false); navigate(`/app/documents/${documentId}`); }} />}

      <DocumentVersionsDrawer
        open={!!versionsFor}
        onClose={() => setVersionsFor(null)}
        documentId={versionsFor?.id ?? null}
        societyId={society._id}
        title={versionsFor?.title ?? ""}
      />
    </div>
  );
}

/** Title, the file name only when it adds something, and duplicate/version markers. */
function DocumentTitleCell({ row }: { row: any }) {
  const showFileName = row.fileName && row.fileName.trim().toLowerCase() !== String(row.title ?? "").trim().toLowerCase();
  const secondary = row.externalReference ? undefined : showFileName ? row.fileName : row.sourcePath;
  return (
    <div className="record-table__identifier-lines document-title-cell">
      <strong className="record-table__identifier-primary" title={row.title}>{row.title}</strong>
      <div className="record-table__identifier-secondary document-title-markers">
        {row.externalReference && <Badge tone="info"><Link2 size={10} /> Linked · latest</Badge>}
        {row.duplicateCount > 1 && (
          <span title={row.isDuplicate ? "Another copy of this file is the canonical record" : "Other copies of this file exist"}>
            <Badge tone={row.isDuplicate ? "warn" : "info"}>
              <Copy size={10} /> {row.isDuplicate ? "Duplicate" : `${row.duplicateCount} copies`}
            </Badge>
          </span>
        )}
        {row.versionKey && row.versionCount > 1 && (
          <span title="Other versions of this record exist (draft, approved, revised…)"><Badge tone="purple"><Layers size={10} /> {row.versionCount} versions</Badge></span>
        )}
        {row.inCameraWithheld && <span title="Holds in-camera content. Owners, Admins and Directors can open it."><Badge tone="warn"><Lock size={10} /> Restricted</Badge></span>}
        {row.archivedAtISO && <Badge>Archived</Badge>}
        {secondary && <span className="mono muted document-title-markers__file" title={secondary}>{secondary}</span>}
      </div>
    </div>
  );
}

type QueueDocument = {
  _id: string;
  title: string;
  category?: string;
  createdAtISO?: string;
  lastOpenedAtISO?: string;
  reviewStatus?: string;
  openCommentCount: number;
  openTaskCount: number;
  signatureCount: number;
  linkedToMeetingPackage: boolean;
};
type DocumentQueueSet = { recent: QueueDocument[]; actionRequired: QueueDocument[]; workInProgress: QueueDocument[] };
type QueueId = "action" | "recent" | "progress";

/**
 * Lead with the register. Keep the action count in view while the queues are
 * closed. A document needing action is omitted from Recent.
 */
function DocumentQueues({ queues }: { queues: DocumentQueueSet }) {
  const isMobile = useIsMobile();
  const actionIds = new Set(queues.actionRequired.map((doc) => String(doc._id)));
  const recent = queues.recent.filter((doc) => !actionIds.has(String(doc._id)));
  const recentEmpty = queues.recent.length > 0 ? "Your recent documents are all under Action required." : "No recent document activity.";
  const lists: Record<QueueId, { title: string; tab: string; icon: ReactNode; documents: QueueDocument[]; empty: string }> = {
    action: { title: "Action required", tab: "Action required", icon: <MessageSquare size={14} />, documents: queues.actionRequired, empty: "No document actions waiting." },
    recent: { title: "Recent documents", tab: "Recent", icon: <History size={14} />, documents: recent, empty: recentEmpty },
    progress: { title: "Work in progress", tab: "In progress", icon: <ClipboardCheck size={14} />, documents: queues.workInProgress, empty: "Nothing awaiting review." },
  };
  const [chosen, setChosen] = useState<QueueId | null>(null);
  const ids: QueueId[] = ["action", "recent", "progress"];
  const populated = ids.filter((id) => lists[id].documents.length);
  if (!populated.length) return null;
  const active = chosen ?? populated[0];
  const current = lists[active];

  return (
    <details className="document-quick-access">
      <summary>
        <strong>Quick access</strong>
        {(isMobile ? populated.slice(0, 1) : populated).map((id) => (
          <Badge key={id} tone={id === "action" ? "warn" : "neutral"}>{lists[id].tab} {lists[id].documents.length}</Badge>
        ))}
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      {isMobile ? (
        <section className="card document-queue-card document-queues-tabs" aria-label="Quick access">
          <Tabs<QueueId>
            tabRoles
            ariaLabel="Quick access"
            value={active}
            onChange={setChosen}
            items={ids.map((id) => ({ id, label: lists[id].tab, count: lists[id].documents.length || null }))}
          />
          <DocumentQueueList key={active} documents={current.documents} empty={current.empty} panelLabel={current.title} />
        </section>
      ) : (
        <div className="document-queues-grid">
          {populated.map((id) => (
            <DocumentQueueCard key={id} title={lists[id].title} icon={lists[id].icon} documents={lists[id].documents} empty={lists[id].empty} />
          ))}
        </div>
      )}
    </details>
  );
}

function DocumentQueueCard({
  title,
  icon,
  documents,
  empty,
}: {
  title: string;
  icon: ReactNode;
  documents: QueueDocument[];
  empty: string;
}) {
  return (
    <div className="card document-queue-card">
      <div className="card__head">
        <h2 className="card__title">{icon} {title}</h2>
        {documents.length > 0 && <Badge>{documents.length}</Badge>}
      </div>
      <DocumentQueueList documents={documents} empty={empty} />
    </div>
  );
}

function DocumentQueueList({ documents, empty, panelLabel }: { documents: QueueDocument[]; empty: string; panelLabel?: string }) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? documents : documents.slice(0, 3);
  return (
    <div className="card__body col document-queue-list" style={{ gap: 8 }} role={panelLabel ? "tabpanel" : undefined} aria-label={panelLabel}>
      {shown.map((doc) => (
        <Link key={doc._id} to={`/app/documents/${doc._id}`} className="col document-queue-link">
          <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
            <strong className="document-queue-link__title">{doc.title}</strong>
            {doc.reviewStatus && doc.reviewStatus !== "none" && <Badge tone={documentReviewStatusTone(doc.reviewStatus)}>{documentReviewStatusLabel(doc.reviewStatus)}</Badge>}
          </div>
          <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>
            {doc.lastOpenedAtISO ? `Opened ${formatDateTime(doc.lastOpenedAtISO)}` : `Added ${formatDate(doc.createdAtISO)}`} · {documentCategoryLabel(doc.category)}
          </div>
          <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
            {doc.openCommentCount > 0 && <Badge tone="warn">{pluralize(doc.openCommentCount, "comment")}</Badge>}
            {doc.openTaskCount > 0 && <Badge tone="warn">{pluralize(doc.openTaskCount, "task")}</Badge>}
            {doc.linkedToMeetingPackage && <Badge tone="info">Meeting packet</Badge>}
            {doc.signatureCount > 0 && <Badge tone="success">{doc.signatureCount} signed</Badge>}
          </div>
        </Link>
      ))}
      {documents.length > 3 && (
        <button type="button" className="btn btn--ghost btn--sm" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Show less" : `Show ${documents.length - shown.length} more`}
        </button>
      )}
      {documents.length === 0 && <div className="muted">{empty}</div>}
    </div>
  );
}

function documentPayload(form: any) {
  const {
    _file,
    _paperless,
    tagText,
    fileName,
    mimeType,
    fileSizeBytes,
    storageId,
    ...rest
  } = form;
  void _file;
  void fileName;
  void mimeType;
  void fileSizeBytes;
  void storageId;
  return {
    ...rest,
    // Keep delimiters intact while typing. Normalize only the submitted copy.
    tags: uniqueTags(tagText.split(",")),
    retentionYears: Number(rest.retentionYears),
  };
}

function uniqueTags(tags: unknown) {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of tags) {
    const value = String(tag ?? "").trim();
    const key = value.toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

/** Tags a person reads: drop raw source ids (shown as Source) and import bookkeeping. */
function displayTags(tags: unknown) {
  return uniqueTags(tags).filter((tag) => !/^(google-drive|paperless|onedrive|drive):/i.test(tag) && !/^(import-candidate|google-drive-import|transposed-source)$/i.test(tag));
}
