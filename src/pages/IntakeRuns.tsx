import { DocumentFileInput } from "@/features/paperless/PaperlessPickerContext";
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useAction, useQuery } from "convex/react";
import { AlertTriangle, CheckCircle2, Circle, FileSearch, FolderOpen, Files, Loader2, Lock, ScanText, ScrollText, Sparkles } from "lucide-react";
import { api } from "@/lib/convexApi";
import { useSociety } from "../hooks/useSociety";
import { usePermissions } from "../hooks/usePermissions";
import { usePermissionedMutation } from "../hooks/usePermissionedMutation";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Badge, Banner, Drawer, Field } from "../components/ui";
import { Select } from "../components/Select";
import { useToast } from "../components/Toast";
import { useConfirm } from "../components/Modal";
import { formatDate, formatDateTime, pluralize, relative } from "../lib/format";
import { InfoPopover } from "../components/InfoPopover";
import { isLocalDataRuntime } from "../lib/staticRuntime";
import { getDesktopBridge } from "../lib/desktopBridge";
import { todayDateOnly } from "../../shared/dateOnly";
import {
  desktopIntakeBridge, pickDesktopFolder, pickDirectory, selectionFromFileList, summarizeSelection, supportsDirectoryPicker, type IntakeSelection,
} from "../features/intake/collectFiles";
import { runIntake, type IntakeProgress, type IntakeStageId } from "../features/intake/runIntake";
import { cacheRunOriginals, importPipelineOutput, pipelineOutputFiles, type ImportProgress, type PipelineOutputFiles } from "../features/intake/importPipelineOutput";
import { clearOriginals, originalsUsage } from "../features/intake/originalsCache";
import { deviceIntakeLlm, providerHost, readLlmPrefs, writeLlmPrefs } from "../features/intake/localLlm";
import { DEVICE_AI_SETTINGS_HREF, useDeviceAi } from "../lib/localAi/useDeviceAi";
import { deviceAiDestinationLabel, deviceAiModelLabel } from "../lib/localAi/models";
import { CompactRunPanel } from "../features/intake/CompactRunPanel";
import "../features/intake/intake.css";
import { StatTile } from "../components/StatTile";
import { FIELD_TYPES, RecordListTable, RecordTableEmpty, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";

const STAGES: Array<{ id: IntakeStageId; label: string }> = [
  { id: "inventory", label: "Inventory" },
  { id: "junk", label: "Junk filtered" },
  { id: "extract", label: "Text extracted" },
  { id: "cluster", label: "Clusters" },
  { id: "classify", label: "Classified" },
  { id: "fields", label: "Fields extracted" },
  { id: "stage", label: "Saved" },
];
const STAGE_ORDER: IntakeStageId[] = ["inventory", "junk", "extract", "cluster", "classify", "fields", "stage", "server", "done"];

const STATUS_TONE: Record<string, "success" | "warn" | "danger" | "info" | "neutral"> = { created: "neutral", running: "info", extracted: "warn", reviewing: "info", completed: "success", failed: "danger", cancelled: "neutral" };
const STATUS_LABEL: Record<string, string> = { created: "Created", running: "Running", extracted: "Ready for review", reviewing: "In review", completed: "Completed", failed: "Failed", cancelled: "Cancelled" };

type IntakeRunRow = {
  _id: string;
  name: string;
  status: string;
  createdAtISO: string;
  engine?: { llm?: { provider: string; model: string }; minutes?: string };
  stats?: { files?: number };
  coverage?: { coverage?: number };
  recordGaps?: number;
};
type IntakeRunSummaryRow = { promoted: number; extractions: number; promotedCoverage?: number };
type IntakeFileRow = {
  _id: string;
  path: string;
  disposition: string;
  dispositionReason?: string;
  docClass?: string;
  sensitivity?: string;
  documentId?: string;
  classification?: { bodyLabel?: string; restrictedReason?: string };
};
type IntakeLogRow = {
  _id: string;
  atISO: string;
  stage: string;
  fileKey?: string;
  provider?: string;
  model?: string;
  sentToProvider?: boolean;
  redactions?: Record<string, number>;
  note?: string;
};

const percent = (share: unknown) => (typeof share === "number" ? Math.round(share * 100) : null);

const INTAKE_RUNS_TABLE = staticRecordTable({
  id: "intake:runs",
  nameSingular: "intakeRun",
  namePlural: "intakeRuns",
  labelSingular: "Run",
  labelPlural: "Runs",
  labelIdentifierFieldName: "name",
  viewName: "All runs",
  fields: [
    { name: "name", label: "Run", fieldType: FIELD_TYPES.TEXT, size: 240, config: { groupable: false } },
    {
      name: "status",
      label: "Status",
      fieldType: FIELD_TYPES.SELECT,
      size: 150,
      config: {
        options: [
          { value: "created", label: STATUS_LABEL.created, color: "gray" },
          { value: "running", label: STATUS_LABEL.running, color: "blue" },
          { value: "extracted", label: STATUS_LABEL.extracted, color: "amber" },
          { value: "reviewing", label: STATUS_LABEL.reviewing, color: "blue" },
          { value: "completed", label: STATUS_LABEL.completed, color: "green" },
          { value: "failed", label: STATUS_LABEL.failed, color: "red" },
          { value: "cancelled", label: STATUS_LABEL.cancelled, color: "gray" },
        ],
      },
    },
    { name: "createdAtISO", label: "Started", fieldType: FIELD_TYPES.DATE_TIME, size: 130 },
    { name: "engine", label: "Engine", fieldType: FIELD_TYPES.TEXT, size: 170 },
    { name: "files", label: "Files", fieldType: FIELD_TYPES.NUMBER, size: 90 },
    { name: "reviewed", label: "Reviewed", fieldType: FIELD_TYPES.TEXT, size: 150 },
    { name: "promotedCoverage", label: "Native coverage", fieldType: FIELD_TYPES.NUMBER, size: 140 },
    { name: "extractableCoverage", label: "Extractable", fieldType: FIELD_TYPES.NUMBER, size: 120 },
    { name: "recordGaps", label: "Record gaps", fieldType: FIELD_TYPES.NUMBER, size: 120 },
  ],
});

type IntakeRunRecord = {
  _id: string;
  name: string;
  status: string;
  createdAtISO: string;
  /** The model that read the files, or "deterministic". */
  engine: string;
  files: number | null;
  /** "3/7 promoted"; empty before review. */
  reviewed: string;
  /** Promoted fields ÷ extracted facts, as a whole percent. */
  promotedCoverage: number | null;
  /** Native-mappable share at extraction time, as a whole percent. */
  extractableCoverage: number | null;
  recordGaps: number;
};

function intakeRunRecord(run: IntakeRunRow, summary: IntakeRunSummaryRow | undefined): IntakeRunRecord {
  return {
    _id: String(run._id),
    name: run.name,
    status: run.status,
    createdAtISO: run.createdAtISO,
    engine: run.engine?.llm ? `${run.engine.llm.provider} ${run.engine.llm.model}` : run.engine?.minutes ?? "deterministic",
    files: run.stats?.files ?? null,
    reviewed: summary ? `${summary.promoted}/${summary.extractions} promoted` : "",
    promotedCoverage: percent(summary?.promotedCoverage),
    extractableCoverage: percent(run.coverage?.coverage),
    recordGaps: run.recordGaps || 0,
  };
}

const DISPOSITION_OPTIONS: Array<{ value: string; color: string }> = [
  { value: "extract", color: "green" },
  { value: "catalogue", color: "gray" },
  { value: "junk", color: "amber" },
  { value: "excluded", color: "red" },
  { value: "duplicate", color: "blue" },
  { value: "pending", color: "amber" },
  { value: "restricted", color: "red" },
];

const INTAKE_FILES_TABLE = staticRecordTable({
  id: "intake:run-files",
  nameSingular: "intakeFile",
  namePlural: "intakeFiles",
  labelSingular: "File",
  labelPlural: "Files",
  labelIdentifierFieldName: "path",
  viewName: "All files",
  fields: [
    { name: "path", label: "File", fieldType: FIELD_TYPES.TEXT, size: 320, config: { groupable: false } },
    { name: "disposition", label: "Disposition", fieldType: FIELD_TYPES.SELECT, size: 130, config: { options: DISPOSITION_OPTIONS.map((option) => ({ ...option, label: option.value })) } },
    { name: "docClass", label: "Class", fieldType: FIELD_TYPES.TEXT, size: 150 },
    { name: "bodyLabel", label: "Body", fieldType: FIELD_TYPES.TEXT, size: 150, isVisible: false },
    { name: "reason", label: "Reason", fieldType: FIELD_TYPES.TEXT, size: 260 },
    { name: "restricted", label: "Restricted", fieldType: FIELD_TYPES.BOOLEAN, size: 110, isVisible: false },
  ],
});

type IntakeFileRecord = {
  _id: string;
  path: string;
  disposition: string;
  docClass: string;
  bodyLabel: string;
  reason: string;
  restricted: boolean;
  /** The document the file became, when it was promoted. */
  documentId: string | null;
};

function intakeFileRecord(file: IntakeFileRow): IntakeFileRecord {
  return {
    _id: String(file._id),
    path: file.path,
    disposition: file.disposition,
    docClass: file.docClass ?? "",
    bodyLabel: file.classification?.bodyLabel ?? "",
    reason: file.dispositionReason ?? file.classification?.restrictedReason ?? "",
    restricted: file.sensitivity === "restricted",
    documentId: file.documentId ? String(file.documentId) : null,
  };
}

const INTAKE_LOG_TABLE = staticRecordTable({
  id: "intake:run-log",
  nameSingular: "intakeLogEntry",
  namePlural: "intakeLogEntries",
  labelSingular: "Log entry",
  labelPlural: "Log entries",
  labelIdentifierFieldName: "note",
  viewName: "Processing log",
  fields: [
    { name: "atISO", label: "When", fieldType: FIELD_TYPES.DATE_TIME, size: 100 },
    { name: "stage", label: "Stage", fieldType: FIELD_TYPES.TEXT, size: 130 },
    { name: "file", label: "File", fieldType: FIELD_TYPES.TEXT, size: 240, config: { groupable: false } },
    { name: "provider", label: "Provider", fieldType: FIELD_TYPES.TEXT, size: 180 },
    { name: "sentToProvider", label: "Sent to a provider", fieldType: FIELD_TYPES.BOOLEAN, size: 150, isVisible: false },
    { name: "masked", label: "Masked", fieldType: FIELD_TYPES.TEXT, size: 180, isVisible: false },
    { name: "note", label: "Note", fieldType: FIELD_TYPES.TEXT, size: 320, config: { groupable: false } },
  ],
});

type IntakeLogRecord = {
  _id: string;
  atISO: string;
  stage: string;
  file: string;
  provider: string;
  sentToProvider: boolean;
  /** What was masked before sending ("email 2, phone 1"). */
  masked: string;
  note: string;
};

function intakeLogRecord(entry: IntakeLogRow): IntakeLogRecord {
  return {
    _id: String(entry._id),
    atISO: entry.atISO,
    stage: entry.stage,
    file: entry.fileKey?.replace(/^local:/, "") ?? "",
    provider: entry.provider ? `${entry.provider} ${entry.model ?? ""}`.trim() : "",
    sentToProvider: Boolean(entry.sentToProvider),
    masked: entry.redactions ? Object.entries(entry.redactions).map(([kind, count]) => `${kind} ${count}`).join(", ") : "",
    note: entry.note ?? "",
  };
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * AI-led intake (audit §6, intake design §4.4): choose files or a folder, run
 * the shared pipeline (inventory → junk filter → text/layout → clusters →
 * classification → field extraction) and review the results.
 */
export function IntakeRunsPage() {
  const society = useSociety();
  const { can, loaded } = usePermissions();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const toast = useToast();
  const confirm = useConfirm();
  const canRead = can("settings:read");
  const canWrite = loaded && can("settings:write");
  const hosted = !isLocalDataRuntime();
  const runs = useQuery(api.intake.listRuns, society && canRead ? { societyId: society._id } : "skip") as any[] | undefined;
  const summaries = useQuery(api.intake.runSummaries, society && canRead ? { societyId: society._id } : "skip") as any[] | undefined;
  const aiSettings = useQuery(api.aiSettings.getEffective, society && canRead ? { societyId: society._id } : "skip") as any;
  const createRun = usePermissionedMutation(api.intake.createRun, canWrite);
  const updateRun = usePermissionedMutation(api.intake.updateRun, canWrite);
  const recordFiles = usePermissionedMutation(api.intake.recordFiles, canWrite);
  const saveExtract = usePermissionedMutation(api.intake.saveExtract, canWrite);
  const saveClusters = usePermissionedMutation(api.intake.saveClusters, canWrite);
  const saveExtraction = usePermissionedMutation(api.intake.saveExtraction, canWrite);
  const appendProcessingLog = usePermissionedMutation(api.intake.appendProcessingLog, canWrite);
  const reconcileRun = usePermissionedMutation(api.intake.reconcileRun, canWrite);
  const extractRun = useAction(api.intakeActions.extractRun);

  const [selection, setSelection] = useState<IntakeSelection | null>(null);
  const [name, setName] = useState(() => (params.get("missing") ? `Missing: ${params.get("missing")}` : `Intake ${formatDate(todayDateOnly())}`));
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<IntakeProgress | null>(null);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [detailRunId, setDetailRunId] = useState<string | null>(params.get("run"));
  const [usage, setUsage] = useState<{ files: number; bytes: number } | null>(null);
  const prefs = useMemo(() => readLlmPrefs(), []);
  const [llmEnabled, setLlmEnabled] = useState(prefs.enabled);
  const [budgetTokens, setBudgetTokens] = useState(prefs.budgetTokens);
  // The server, model and key are the device's On-device AI settings.
  const deviceAi = useDeviceAi("intake");
  // OCR of scanned pages runs on this device; the page budget bounds how long a run can take.
  const [ocrEnabled, setOcrEnabled] = useState(() => readOcrPrefs().enabled);
  const [ocrPageBudget, setOcrPageBudget] = useState(() => readOcrPrefs().pageBudget);
  const filesInput = useRef<HTMLInputElement>(null);
  const outputInput = useRef<HTMLInputElement>(null);
  const originalsInput = useRef<HTMLInputElement>(null);
  const [pipelineOutput, setPipelineOutput] = useState<PipelineOutputFiles | null>(null);
  const [pipelineOriginals, setPipelineOriginals] = useState<FileList | null>(null);
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    void originalsUsage().then(setUsage);
  }, []);
  const effective = aiSettings?.effective;

  const summary = useMemo(() => summarizeSelection(selection, { ocr: ocrEnabled }), [selection, ocrEnabled]);
  const desktop = desktopIntakeBridge();
  const summariesById = useMemo(() => new Map((summaries ?? []).map((row: any) => [String(row.runId), row])), [summaries]);

  if (society === undefined) return <PageLoading />;
  if (!society) return <SeedPrompt />;
  if (loaded && !canRead) {
    return <div className="page"><PageHeader title="AI intake" /><Banner tone="info">AI intake runs need settings read access (Owners and Admins run and review intake).</Banner></div>;
  }

  const onFiles = (event: ChangeEvent<HTMLInputElement>, kind: IntakeSelection["sourceKind"]) => {
    const next = selectionFromFileList(event.target.files, kind);
    if (next.files.length) setSelection(next);
    event.target.value = "";
  };
  const chooseFolder = async () => {
    try {
      if (desktop) {
        const picked = await pickDesktopFolder();
        if (picked) setSelection(picked);
        return;
      }
      if (supportsDirectoryPicker()) {
        const picked = await pickDirectory();
        if (picked) setSelection(picked);
        return;
      }
      folderInput.current?.click();
    } catch (error) {
      toast.error("Could not read the folder", error instanceof Error ? error.message : undefined);
    }
  };

  const mutation = async (fn: string, args: Record<string, unknown>) => {
    const table: Record<string, (args: any) => Promise<any>> = {
      "intake:createRun": createRun, "intake:updateRun": updateRun, "intake:recordFiles": recordFiles, "intake:saveExtract": saveExtract,
      "intake:saveClusters": saveClusters, "intake:saveExtraction": saveExtraction, "intake:appendProcessingLog": appendProcessingLog, "intake:reconcileRun": reconcileRun,
    };
    const call = table[fn];
    if (!call) throw new Error(`Unsupported intake call ${fn}.`);
    return call(args);
  };

  const start = async () => {
    if (!selection?.files.length || !canWrite) return;
    let llm;
    if (!hosted && llmEnabled) {
      const device = deviceIntakeLlm({ enabled: true, budgetTokens, concurrency: 2 });
      if (!device.ok) {
        toast.error("Set up on-device AI first", `${device.reason} Turn off AI extraction to use the deterministic extractor only.`);
        return;
      }
      llm = device.config;
      writeLlmPrefs({ enabled: true, budgetTokens, concurrency: 2 });
      const ok = await confirm({
        title: "Send redacted text to an AI provider?",
        message: `Extracted text of up to ${summary.extract} files will be sent to ${providerHost(llm)}${llm.modelId ? ` (${llm.modelId})` : ""} with phone numbers, emails, SIN, account and card numbers and postal codes masked. Restricted files (payroll, banking, contact lists, consent forms) are never sent. Every call is listed in the run's processing log. Budget: ${budgetTokens.toLocaleString()} tokens.`,
        confirmLabel: "Start run",
        tone: "warn",
      });
      if (!ok) return;
    } else if (!hosted) writeLlmPrefs({ enabled: false, budgetTokens, concurrency: 2 });
    setBusy(true);
    abort.current = new AbortController();
    setProgress({ stage: "inventory", done: 0, total: selection.files.length, counts: { files: selection.files.length }, errors: [] });
    try {
      const result = await runIntake(selection, {
        societyId: society._id, name: name.trim() || `Intake ${formatDate(todayDateOnly())}`, hosted, llm, mutation,
        ocr: ocrEnabled ? { pageBudget: ocrPageBudget } : undefined,
        extractRun: hosted ? (args) => extractRun(args) : undefined,
        onRunCreated: setActiveRunId,
        onProgress: setProgress,
        signal: abort.current.signal,
      });
      toast.success("Intake run finished", { description: `${pluralize(result.progress.counts.extractions ?? 0, "document")} ready for review.`, action: { label: "Review", onClick: () => navigate(`/app/intake/${result.runId}/review`) } });
      setSelection(null);
      void originalsUsage().then(setUsage);
    } catch (error) {
      toast.error("Intake run failed", error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
      abort.current = null;
    }
  };

  const onPipelineOutput = (event: ChangeEvent<HTMLInputElement>) => {
    const found = pipelineOutputFiles(event.target.files);
    event.target.value = "";
    if ("error" in found) { toast.error("Not an intake run folder", found.error); return; }
    setPipelineOutput(found);
  };
  const importOutput = async () => {
    if (!pipelineOutput || !canWrite) return;
    setBusy(true);
    try {
      const result = await importPipelineOutput(pipelineOutput, { societyId: society._id, name: name.trim(), mutation, originals: pipelineOriginals, onProgress: setImportProgress });
      toast.success("Run imported", { description: `${pluralize(result.extractions, "document")} ready for review · ${pluralize(result.originalsCached, "original")} cached on this device.`, action: { label: "Review", onClick: () => navigate(`/app/intake/${result.runId}/review`) } });
      setPipelineOutput(null);
      setPipelineOriginals(null);
      setActiveRunId(result.runId);
      void originalsUsage().then(setUsage);
    } catch (error) {
      toast.error("Could not import the run", error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  const stageIndex = progress ? STAGE_ORDER.indexOf(progress.stage) : -1;
  const allRuns = runs ?? [];
  const runRecords = allRuns.map((run: IntakeRunRow) => intakeRunRecord(run, summariesById.get(String(run._id))));

  return (
    <div className="page intake-page">
      <PageHeader
        title="AI intake"
        description="Turn a folder of records into reviewed native records."
        info={<p>Choose a folder of minutes, agendas and records. The intake reads, sorts and extracts them, and every extracted value keeps a locator back to its source for review.</p>}
        actions={<>
          <Link className="btn-action" to="/app/imports" title="Import sessions" aria-label="Import sessions"><FileSearch size={12} /> Import sessions</Link>
          <Link className="btn-action" to="/app/coverage?tab=coverage" title="Coverage & gaps" aria-label="Coverage & gaps"><ScrollText size={12} /> Coverage & gaps</Link>
        </>}
      />

      <div className="intake-grid">
        <section className="card intake-new" aria-labelledby="intake-new-title">
          <div className="card__head">
            <div className="row" style={{ gap: 6, alignItems: "center" }}>
              <h2 className="card__title" id="intake-new-title">New intake run</h2>
              <InfoPopover label="Where files are processed">
                <p>Files are read on this device. {hosted ? "Fields are extracted on the server with the workspace AI settings, with a deterministic fallback." : "Fields are extracted on this device; nothing leaves it unless you turn on an AI provider."}</p>
              </InfoPopover>
            </div>
          </div>
          <div className="card__body col" style={{ gap: 12 }}>
            <Field label="Run name">
              <input className="input" value={name} onChange={(event) => setName(event.target.value)} maxLength={200} />
            </Field>
            <div className="row intake-pickers" style={{ gap: 8, flexWrap: "wrap" }}>
              <button type="button" className="btn" onClick={() => filesInput.current?.click()} disabled={busy || !canWrite}><Files size={14} /> Choose files</button>
              <button type="button" className="btn" onClick={() => void chooseFolder()} disabled={busy || !canWrite}><FolderOpen size={14} /> Choose folder{desktop ? " (desktop)" : ""}</button>
              <DocumentFileInput ref={filesInput} type="file" multiple hidden aria-label="Choose files for intake" data-testid="intake-files-input" onChange={(event) => onFiles(event, "upload")} />
              <input ref={folderInput} type="file" multiple hidden aria-label="Choose a folder for intake" onChange={(event) => onFiles(event, "local_folder")} {...{ webkitdirectory: "", directory: "" }} />
            </div>
            {selection && (
              <div className="intake-selection" aria-live="polite">
                <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
                  <strong>{selection.root}</strong>
                  <button type="button" className="btn btn--sm btn--ghost" onClick={() => setSelection(null)} disabled={busy}>Clear</button>
                </div>
                <div className="muted">{pluralize(summary.files, "file")} · {formatBytes(summary.bytes)}</div>
                <div className="intake-chips">
                  <Badge tone="success">{summary.extract} to extract</Badge>
                  <Badge>{summary.catalogue} catalogue only</Badge>
                  <Badge tone="warn">{summary.junk} junk</Badge>
                  {summary.excluded > 0 && <Badge tone="danger">{summary.excluded} excluded</Badge>}
                  {summary.ocrImages > 0 && <Badge tone="info">{summary.ocrImages} document images (OCR)</Badge>}
                </div>
                <div className="muted intake-ext">{summary.byExtension.slice(0, 8).map(([ext, count]) => `.${ext} ${count}`).join(" · ")}</div>
              </div>
            )}
            <fieldset className="intake-llm" data-testid="intake-ocr-options">
              <legend><ScanText size={13} /> Scanned documents</legend>
              <div className="row" style={{ gap: 6, alignItems: "center", flexWrap: "nowrap" }}>
                <label className="intake-check">
                  <input type="checkbox" checked={ocrEnabled} onChange={(event) => { setOcrEnabled(event.target.checked); writeOcrPrefs({ enabled: event.target.checked, pageBudget: ocrPageBudget }); }} disabled={busy} />
                  Read scanned pages with OCR on this device
                </label>
                <InfoPopover label="About OCR">
                  <p>Scanned PDF pages and document images (signed forms, certificates, letters) are read with the bundled English model on this device; no page is sent anywhere. Values read from low-confidence pages are never bulk-accepted.</p>
                </InfoPopover>
              </div>
              {ocrEnabled && (
                <div className="intake-llm__grid intake-llm__grid--inline">
                  <Field label="Most pages to read by OCR in this run" hint="A page takes a few seconds; pages past the limit stay marked as needing OCR.">
                    <input className="input" style={{ width: 120, maxWidth: "100%" }} type="number" min={1} max={5000} step={10} value={ocrPageBudget} onChange={(event) => { const next = Math.min(5000, Math.max(1, Number(event.target.value) || 1)); setOcrPageBudget(next); writeOcrPrefs({ enabled: true, pageBudget: next }); }} disabled={busy} />
                  </Field>
                </div>
              )}
            </fieldset>
            {!hosted && (
              <fieldset className="intake-llm">
                <legend><Sparkles size={13} /> AI extraction (optional)</legend>
                <div className="row" style={{ gap: 6, alignItems: "center", flexWrap: "nowrap" }}>
                  <label className="intake-check">
                    <input type="checkbox" checked={llmEnabled} onChange={(event) => setLlmEnabled(event.target.checked)} disabled={busy} />
                    Use an AI provider from this device
                  </label>
                  <InfoPopover label="About AI extraction">
                    <p>The deterministic extractor is the fallback. Before any call, phone numbers, emails, SIN, account and card numbers and postal codes are masked; restricted files are never sent; each call is logged.</p>
                    <p>Workspace provider defaults come from <Link to="/app/ai-agents">AI settings</Link>.</p>
                  </InfoPopover>
                </div>
                {llmEnabled && (
                  <div className="intake-llm__grid">
                    <p className="muted" style={{ margin: 0 }} role="status">
                      {deviceAi.ready
                        ? <>On-device AI: {deviceAiModelLabel(deviceAi.config.kind, deviceAi.config.model)}, sent to {deviceAiDestinationLabel(deviceAi.config.kind, deviceAi.config.baseUrl)}. </>
                        : <>{deviceAi.reason ?? "On-device AI is not set up."} </>}
                      <Link to={DEVICE_AI_SETTINGS_HREF}>{deviceAi.ready ? "Change in Settings" : "Set up on-device AI in Settings"}</Link>
                    </p>
                    <Field label="Token budget for this run"><input className="input" type="number" min={10000} step={10000} value={budgetTokens} onChange={(event) => setBudgetTokens(Math.max(10000, Number(event.target.value) || 10000))} /></Field>
                  </div>
                )}
              </fieldset>
            )}
            {hosted && (
              <p className="muted" style={{ margin: 0 }}>
                <Sparkles size={12} /> Server extraction: {effective ? `${effective.label ?? effective.provider} · ${effective.modelId}` : "no AI provider configured — the deterministic extractor is used"}. <Link to="/app/ai-agents">AI settings</Link>
              </p>
            )}
            <div className="row" style={{ gap: 8 }}>
              <button type="button" className="btn btn--accent" onClick={() => void start()} disabled={busy || !canWrite || !summary.extract}>
                {busy ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />} {busy ? "Running…" : "Start intake run"}
              </button>
              {busy && <button type="button" className="btn" onClick={() => abort.current?.abort()}>Cancel</button>}
              {!canWrite && loaded && <span className="muted">Only Owners and Admins can start a run.</span>}
            </div>
            <details className="disclosure intake-import" data-testid="intake-import-output">
              <summary>Import a run processed on another computer</summary>
              <p className="muted" style={{ margin: "6px 0", display: "flex", gap: 6, alignItems: "center" }}>
                Choose the output folder of a run made on a workstation.
                <InfoPopover label="About importing a run">
                  <p>For large archives, run <span className="mono">npm run intake:run</span> on a workstation (legacy .doc/.xls files are converted with LibreOffice there), then choose its output folder (run.json, coverage.json, extracts). Optionally choose the original source folder so the review viewer and promotion can use the original files.</p>
                </InfoPopover>
              </p>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <button type="button" className="btn btn--sm" onClick={() => outputInput.current?.click()} disabled={busy || !canWrite}><FolderOpen size={12} /> Choose run output folder</button>
                <button type="button" className="btn btn--sm" onClick={() => originalsInput.current?.click()} disabled={busy || !canWrite || !pipelineOutput}><FolderOpen size={12} /> Choose originals folder (optional)</button>
                <input ref={outputInput} type="file" multiple hidden aria-label="Choose an intake run output folder" data-testid="intake-output-input" onChange={onPipelineOutput} {...{ webkitdirectory: "", directory: "" }} />
                <input ref={originalsInput} type="file" multiple hidden aria-label="Choose the original source folder" data-testid="intake-originals-input" onChange={(event) => { setPipelineOriginals(event.target.files); }} {...{ webkitdirectory: "", directory: "" }} />
              </div>
              {pipelineOutput && (
                <div className="muted" style={{ marginTop: 6 }} aria-live="polite">
                  run.json · {pipelineOutput.coverage ? "coverage.json · " : ""}{pluralize(pipelineOutput.extracts.length, "extract")}{pipelineOriginals ? ` · ${pluralize(pipelineOriginals.length, "original file")}` : ""}
                </div>
              )}
              {importProgress && importProgress.stage !== "done" && (
                <div style={{ marginTop: 6 }}>
                  <progress className="intake-bar" max={importProgress.total || 1} value={importProgress.done} aria-label="Import progress" />
                  <span className="muted">{importProgress.message}</span>
                </div>
              )}
              <button type="button" className="btn btn--sm btn--accent" style={{ marginTop: 8 }} onClick={() => void importOutput()} disabled={busy || !canWrite || !pipelineOutput} data-testid="intake-import-start">
                {busy && importProgress ? <Loader2 size={12} className="spin" /> : <FileSearch size={12} />} Import run
              </button>
            </details>
          </div>
        </section>

        <section className={`card intake-progress${progress ? "" : " intake-progress--idle"}`} aria-labelledby="intake-progress-title" aria-live="polite">
          <div className="card__head">
            <h2 className="card__title" id="intake-progress-title">Progress</h2>
            {activeRunId && progress?.stage === "done" && <Link className="btn btn--sm btn--accent" to={`/app/intake/${activeRunId}/review`}>Review results</Link>}
          </div>
          <div className="card__body">
            {!progress && <p className="muted">Choose files or a folder and start a run to see each stage here.</p>}
            {progress && (
              <>
                <ol className="intake-stages">
                  {STAGES.map((stage) => {
                    const index = STAGE_ORDER.indexOf(stage.id);
                    const state = progress.stage === "done" || stageIndex > index ? "done" : stageIndex === index ? "active" : "todo";
                    const count = stageCount(stage.id, progress);
                    return (
                      <li key={stage.id} className={`intake-stage intake-stage--${state}`}>
                        {state === "done" ? <CheckCircle2 size={14} aria-hidden /> : state === "active" ? <Loader2 size={14} className="spin" aria-hidden /> : <Circle size={14} aria-hidden />}
                        <span>{stage.label}</span>
                        <span className="intake-stage__count">{count}</span>
                      </li>
                    );
                  })}
                  {hosted && (
                    <li className={`intake-stage intake-stage--${progress.stage === "done" ? "done" : progress.stage === "server" ? "active" : "todo"}`}>
                      {progress.stage === "done" ? <CheckCircle2 size={14} aria-hidden /> : progress.stage === "server" ? <Loader2 size={14} className="spin" aria-hidden /> : <Circle size={14} aria-hidden />}
                      <span>Server field extraction</span>
                    </li>
                  )}
                </ol>
                {progress.stage !== "done" && progress.total > 0 && <progress className="intake-bar" max={progress.total} value={progress.done} aria-label="Stage progress" />}
                {progress.message && <p className="muted">{progress.message}</p>}
                {progress.errors.length > 0 && (
                  <div className="intake-errors">
                    <strong><AlertTriangle size={13} /> {pluralize(progress.errors.length, "error")}</strong>
                    <ul>{progress.errors.slice(0, 8).map((error, index) => <li key={index}><span className="mono">{error.fileKey?.replace(/^local:/, "") ?? "run"}</span>: {error.message}</li>)}</ul>
                  </div>
                )}
              </>
            )}
          </div>
        </section>
      </div>

      <section className="card">
        <div className="card__head">
          <h2 className="card__title">Runs</h2>
          <span className="card__subtitle">{pluralize(allRuns.length, "run")}{usage ? ` · originals cached on this device: ${usage.files} (${formatBytes(usage.bytes)})` : ""}</span>
          {usage && usage.files > 0 && (
            <button type="button" className="btn btn--sm" style={{ marginLeft: "auto" }} onClick={async () => {
              if (!(await confirm({ title: "Forget cached originals?", message: `This removes ${usage.files} original files (${formatBytes(usage.bytes)}) kept in this browser for the review viewer. Extracted text, reviews and promoted records are kept; the viewer falls back to the text view.`, confirmLabel: "Forget originals", tone: "danger" }))) return;
              await clearOriginals();
              setUsage(await originalsUsage());
            }}>Forget cached originals</button>
          )}
        </div>
        <RecordListTable<IntakeRunRecord>
          variant="card"
          table={INTAKE_RUNS_TABLE}
          tableId="intake-runs"
          label="Runs"
          icon={<ScrollText size={14} />}
          records={runRecords}
          loading={runs === undefined}
          onOpen={(record) => setDetailRunId(record._id)}
          renderCell={({ record, field }) => {
            if (field.name === "status") return <Badge tone={STATUS_TONE[record.status] ?? "neutral"}>{STATUS_LABEL[record.status] ?? record.status}</Badge>;
            if (field.name === "createdAtISO") return <span title={formatDateTime(record.createdAtISO)}>{relative(record.createdAtISO)}</span>;
            if (field.name === "files") return <span className="mono">{record.files ?? "—"}</span>;
            if (field.name === "reviewed") return <span className="mono">{record.reviewed || "—"}</span>;
            if (field.name === "promotedCoverage")
              return <span className="mono" title="Reviewed: promoted fields ÷ extracted facts.">{record.promotedCoverage === null ? "—" : `${record.promotedCoverage}%`}</span>;
            if (field.name === "extractableCoverage")
              return <span className="mono" title="Extractable: native-mappable share at extraction time.">{record.extractableCoverage === null ? "—" : `${record.extractableCoverage}%`}</span>;
            if (field.name === "recordGaps") return <span className="mono">{record.recordGaps}</span>;
            return undefined;
          }}
          renderRowActions={(record) => (
            <>
              <Link className="btn btn--sm btn--accent" to={`/app/intake/${record._id}/review`}>Review</Link>
              <button type="button" className="btn btn--sm" onClick={() => setDetailRunId(record._id)}>Details</button>
            </>
          )}
          renderPhoneCard={(record, { open, field, selecting }) => (
            <RecordTablePhoneCard
              title={record.name}
              badge={field("status")}
              meta={[relative(record.createdAtISO), record.engine]}
              detail={[record.files !== null ? pluralize(record.files, "file") : "", record.reviewed]}
              onOpen={open}
              selecting={selecting}
            />
          )}
          emptyState={<RecordTableEmpty title="No intake runs yet" />}
        />
      </section>

      <RunDetailDrawer societyId={society._id} runId={detailRunId} onClose={() => setDetailRunId(null)} />
    </div>
  );
}

function stageCount(stage: IntakeStageId, progress: IntakeProgress): string {
  const c = progress.counts;
  switch (stage) {
    case "inventory": return `${c.files ?? 0}`;
    case "junk": return `${(c.junk ?? 0) + (c.excluded ?? 0)} removed`;
    case "extract": return c.extracted !== undefined ? `${c.extracted}${c.catalogue ? ` · ${c.catalogue} catalogued` : ""}` : progress.stage === "extract" ? `${progress.done}/${progress.total}` : "";
    case "cluster": return c.clusters !== undefined ? `${c.clusters}${c.duplicates ? ` · ${c.duplicates} copies` : ""}` : "";
    case "classify": return c.classified !== undefined ? `${c.classified}${c.restricted ? ` · ${c.restricted} restricted` : ""}` : "";
    case "fields": return progress.stage === "fields" ? `${progress.done}/${progress.total}` : c.extractions !== undefined ? `${c.extractions}` : "";
    case "stage": return progress.stage === "stage" ? `${progress.done}/${progress.total}` : "";
    default: return "";
  }
}

const DISPOSITION_TONE: Record<string, "success" | "warn" | "danger" | "info" | "neutral"> = { extract: "success", catalogue: "neutral", junk: "warn", excluded: "danger", duplicate: "info", pending: "warn", restricted: "danger" };

/** Run details: dispositions and classes, every file with its reason, and the processing log. */
function RunDetailDrawer({ societyId, runId, onClose }: { societyId: string; runId: string | null; onClose: () => void }) {
  const run = useQuery(api.intake.getRun, runId ? { societyId, runId } : "skip") as any;
  const files = useQuery(api.intake.listFiles, runId ? { societyId, runId } : "skip") as any[] | undefined;
  const log = useQuery(api.intake.processingLog, runId ? { societyId, runId } : "skip") as any[] | undefined;
  const [tab, setTab] = useState<"files" | "log" | "gaps">("files");
  const [filter, setFilter] = useState("all");
  const sent = (log ?? []).filter((entry) => entry.sentToProvider);
  const navigate = useNavigate();
  const fileRecords = useMemo(
    () => (files ?? []).filter((file) => filter === "all" || file.disposition === filter).slice(0, 400).map((file: IntakeFileRow) => intakeFileRecord(file)),
    [files, filter],
  );
  const logRecords = useMemo(() => (log ?? []).map((entry: IntakeLogRow) => intakeLogRecord(entry)), [log]);
  const toast = useToast();
  const originalsPicker = useRef<HTMLInputElement>(null);
  const [caching, setCaching] = useState(false);
  const addOriginals = async (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files;
    if (!chosen?.length || !files) return;
    setCaching(true);
    try {
      const result = await cacheRunOriginals(files, Array.from(chosen));
      toast.success(`${pluralize(result.cached, "original file")} cached on this device`, `${result.matched} of ${chosen.length} chosen files matched this run by path and size. The review viewer and promotion use them.`);
    } catch (error) {
      toast.error("Could not cache the originals", error instanceof Error ? error.message : undefined);
    } finally {
      setCaching(false);
      event.target.value = "";
    }
  };
  return (
    <Drawer open={Boolean(runId)} onClose={onClose} title={run?.name ?? "Intake run"} size="wide"
      footer={runId ? <Link className="btn btn--accent" to={`/app/intake/${runId}/review`}>Open review</Link> : undefined}>
      {!run && <p className="muted">Loading…</p>}
      {run && (
        <div className="col" style={{ gap: 12 }}>
          <div className="muted">{formatDateTime(run.createdAtISO)} · {run.sourceKind === "local_folder" ? "Folder" : run.sourceKind === "upload" ? "Uploaded files" : "Drive inventory"} {run.sourceRoot ? <span className="mono">{run.sourceRoot}</span> : null}</div>
          {run.stats?.error && <Banner tone="danger">{run.stats.error}</Banner>}
          <div className="stat-grid">
            <StatTile label="Files" value={run.counts.files} />
            <StatTile label="Extractions" value={run.counts.extractions} />
            <StatTile label="Clusters" value={run.counts.clusters} />
            <StatTile label="Sent to a provider" value={sent.length} />
          </div>
          <div className="intake-chips">
            {Object.entries(run.counts.byDisposition ?? {}).map(([key, count]) => <Badge key={key} tone={DISPOSITION_TONE[key] ?? "neutral"}>{key} {String(count)}</Badge>)}
          </div>
          <div className="intake-chips">
            {Object.entries(run.counts.byClass ?? {}).filter(([key]) => key !== "unknown").map(([key, count]) => <Badge key={key} tone="info">{key} {String(count)}</Badge>)}
          </div>
          {runId && <CompactRunPanel societyId={societyId} runId={runId} />}
          <div className="segmented" role="tablist" aria-label="Run details">
            {(["files", "log", "gaps"] as const).map((id) => (
              <button key={id} type="button" role="tab" aria-selected={tab === id} className={`segmented__btn${tab === id ? " is-active" : ""}`} onClick={() => setTab(id)}>
                {id === "files" ? `Files (${files?.length ?? 0})` : id === "log" ? `Processing log (${log?.length ?? 0})` : `Record gaps (${run.recordGaps?.length ?? 0})`}
              </button>
            ))}
          </div>
          {tab === "files" && (
            <>
              <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <Select aria-label="Filter by disposition" value={filter} onChange={setFilter} options={[{ value: "all", label: "All dispositions" }, ...Object.keys(run.counts.byDisposition ?? {}).map((key) => ({ value: key, label: key }))]} />
                <button type="button" className="btn btn--sm" onClick={() => originalsPicker.current?.click()} disabled={caching || !files} title="Choose the source folder, or any subfolder of it, to keep this run's original files on this device for the viewer and promotion.">
                  {caching ? <Loader2 size={12} className="spin" /> : <FolderOpen size={12} />} Add original files
                </button>
                <input ref={originalsPicker} type="file" multiple hidden aria-label="Choose original source files for this run" data-testid="intake-run-originals-input" onChange={(event) => void addOriginals(event)} {...{ webkitdirectory: "", directory: "" }} />
              </div>
              <RecordListTable<IntakeFileRecord>
                variant="card"
                table={INTAKE_FILES_TABLE}
                tableId="intake-run-files"
                label="Files"
                icon={<Files size={14} />}
                records={fileRecords}
                loading={files === undefined}
                onOpen={(record) => { if (record.documentId) navigate(`/app/documents/${record.documentId}`); }}
                renderCell={({ record, field }) => {
                  if (field.name === "path")
                    return <><span className="mono">{record.path}</span>{record.restricted && <> <Badge tone="danger"><Lock size={10} /> restricted</Badge></>}</>;
                  if (field.name === "disposition") return <Badge tone={DISPOSITION_TONE[record.disposition] ?? "neutral"}>{record.disposition}</Badge>;
                  if (field.name === "docClass") return record.docClass ? <span title={record.bodyLabel || undefined}>{record.docClass}</span> : "—";
                  if (field.name === "reason") return <span className="muted">{record.reason}</span>;
                  return undefined;
                }}
                renderRowActions={(record) => record.documentId ? <Link className="btn btn--sm" to={`/app/documents/${record.documentId}`}>Open document</Link> : null}
                renderPhoneCard={(record, { open, field, selecting }) => (
                  <RecordTablePhoneCard
                    title={record.path}
                    badge={field("disposition")}
                    meta={[record.docClass, record.restricted ? "restricted" : ""]}
                    detail={[record.reason]}
                    onOpen={record.documentId ? open : undefined}
                    selecting={selecting}
                    wrapTitle
                  />
                )}
                emptyState={<RecordTableEmpty title="No files match this disposition" />}
              />
            </>
          )}
          {tab === "log" && (
            <RecordListTable<IntakeLogRecord>
              variant="card"
              table={INTAKE_LOG_TABLE}
              tableId="intake-run-log"
              label="Processing log"
              icon={<ScrollText size={14} />}
              records={logRecords}
              loading={log === undefined}
              renderCell={({ record, field }) => {
                if (field.name === "atISO") return <span className="mono" title={formatDateTime(record.atISO)}>{record.atISO.slice(11, 19)}</span>;
                if (field.name === "stage") return <>{record.stage}{record.sentToProvider && <> <Badge tone="warn">sent</Badge></>}</>;
                if (field.name === "file") return <span className="mono">{record.file || "—"}</span>;
                if (field.name === "provider") return record.provider ? <span title={record.masked ? `masked: ${record.masked}` : undefined}>{record.provider}</span> : "—";
                if (field.name === "note") return <span className="muted">{record.note}</span>;
                return undefined;
              }}
              renderPhoneCard={(record) => (
                <RecordTablePhoneCard
                  title={record.note || record.stage}
                  badge={record.sentToProvider ? <Badge tone="warn">sent</Badge> : undefined}
                  meta={[record.atISO.slice(11, 19), record.stage, record.provider]}
                  detail={[record.file, record.masked ? `masked: ${record.masked}` : ""]}
                />
              )}
              emptyState={<RecordTableEmpty title="Nothing logged for this run yet" />}
            />
          )}
          {tab === "gaps" && (
            <div className="col" style={{ gap: 8 }}>
              {(run.recordGaps ?? []).length === 0 && <p className="muted">No record gaps were found in this run.</p>}
              {(run.recordGaps ?? []).map((gap: any, index: number) => (
                <div key={index} className="coverage-gap-row">
                  <div><strong>{gap.kind?.replace(/_/g, " ")}</strong> {gap.date ?? gap.year ?? ""} <Badge tone={gap.severity === "statutory" ? "danger" : "warn"}>{gap.severity}</Badge><div className="muted">{gap.explanation}</div></div>
                </div>
              ))}
              <Link to="/app/coverage?tab=record">Open record gaps in Coverage & gaps</Link>
            </div>
          )}
          {getDesktopBridge() && <p className="muted">Desktop: legacy .doc/.xls files are converted with LibreOffice when it is installed.</p>}
        </div>
      )}
    </Drawer>
  );
}

const OCR_PREFS_KEY = "societyer.intake.ocr";
function readOcrPrefs(): { enabled: boolean; pageBudget: number } {
  try {
    const stored = JSON.parse(localStorage.getItem(OCR_PREFS_KEY) ?? "null");
    if (stored && typeof stored.enabled === "boolean") return { enabled: stored.enabled, pageBudget: Math.min(5000, Math.max(1, Number(stored.pageBudget) || 200)) };
  } catch {
    // unavailable storage: defaults
  }
  return { enabled: true, pageBudget: 200 };
}
function writeOcrPrefs(prefs: { enabled: boolean; pageBudget: number }) {
  try {
    localStorage.setItem(OCR_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // not remembered
  }
}
