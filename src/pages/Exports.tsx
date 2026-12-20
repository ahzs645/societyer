import { DocumentFileInput } from "@/features/paperless/PaperlessPickerContext";
import { preflightWorkspaceBackupFile } from "../lib/workspaceArchive";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useConvex, useQuery } from "convex/react";
import { CheckCircle2, Database, Download, FileJson, Archive, KeyRound, Link2, Plug, ShieldAlert, Upload } from "lucide-react";
import { api } from "@/lib/convexApi";
import { useSociety } from "../hooks/useSociety";
import { usePermissions } from "../hooks/usePermissions";
import { Badge, EmptyState, Field } from "../components/ui";
import { Select } from "../components/Select";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { MoreActionsMenu } from "../components/MoreActionsMenu";
import { InfoPopover } from "../components/InfoPopover";
import { humanizeKey } from "../../shared/documentProvenance";
import { useToast } from "../components/Toast";
import { escapeCsvCell } from "../lib/csv";
import { buildWorkspaceArchive, readWorkspaceArchiveFile, archiveDatabaseSnapshot, type ArchiveManifest } from "../lib/workspaceArchive";
import { isLocalDataRuntime } from "../lib/staticRuntime";
import {
  BACKUP_PASSWORD_MIN_LENGTH, SEALED_SECRETS_FILE, backupPasswordProblem, checkSealedSecretsPassword, parseSealedSecretsFile, secretsFileNeedsPassword,
  type SealSecretsResult, type SealedSecretsFile,
} from "../../shared/sealedSecrets";
import {
  CONNECTIONS_MANIFEST_FILE, EXTERNAL_FILES_MANIFEST_FILE, createExternalFilesCollector, summarizeConnectionsManifest, summarizeExternalFileLinks, summarizeExternalFilesManifest,
  type ConnectionsManifest,
} from "../../shared/exportManifests";
import { collectWorkspaceFiles, type AttachmentDownload } from "../lib/workspaceArchiveFiles";
import { triggerBlobDownload } from "../lib/zip";
import { localWorkspaceRestoreSupported, restoreLocalWorkspaceBackup } from "../lib/localWorkspaceExport";
import { useConfirm } from "../components/Modal";
import { setStoredSocietyId } from "../hooks/useSociety";
import { todayDateOnly } from "../../shared/dateOnly";
import { StatTile } from "../components/StatTile";

type TableSummary = {
  name: string;
  rowCount: number | null;
  exportable: boolean;
};

type Format = "csv" | "json";

const REDACTED_FIELD_LABELS: Record<string, string> = {
  secretEncrypted: "encrypted secrets",
  tokenHash: "API token hashes",
  storageId: "file storage IDs",
};

function redactedFieldLabel(field: string) {
  return REDACTED_FIELD_LABELS[field] ?? humanizeKey(field).toLowerCase();
}

type ImportPreview = {
  fileName: string;
  kind: string;
  societyName: string;
  tableCount: number;
  exportedTableCount: number;
  totalRows: number;
  nonEmptyTables: number;
  binaryFilesIncluded: boolean;
  recoverySecretsIncluded: boolean;
  redactedFields: string[];
  issues: string[];
  archive?: ArchiveManifest;
  connections?: ReturnType<typeof summarizeConnectionsManifest>;
  externalFiles?: ReturnType<typeof summarizeExternalFilesManifest>;
  fileLinks?: ReturnType<typeof summarizeExternalFileLinks>;
  /** The sealed secrets file, structurally checked; opened only to verify a password. */
  sealed?: SealedSecretsFile;
  sealedError?: string;
};

type PasswordCheck = { ok: true; count: number } | { ok: false; message: string };

function newExportId() {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function ExportsPage() {
  const society = useSociety();
  const { loaded, can } = usePermissions();
  const canDownload = loaded && can("exports:download");
  // Sealing reveals every stored vault value: Owners only, and only where a server vault exists.
  const canSealSecrets = loaded && can("settings:manage") && !isLocalDataRuntime();
  const convex = useConvex();
  const toast = useToast();
  const confirm = useConfirm();
  const [format, setFormat] = useState<Format>("csv");
  const [busy, setBusy] = useState<string | null>(null);
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const [countBusy, setCountBusy] = useState(false);
  const [tableCounts, setTableCounts] = useState<Record<string, number>>({});
  const [searchText, setSearchText] = useState("");
  const [hideEmpty, setHideEmpty] = useState(false);
  const [includeSealedSecrets, setIncludeSealedSecrets] = useState(false);
  const [backupPassword, setBackupPassword] = useState("");
  const [backupPasswordConfirm, setBackupPasswordConfirm] = useState("");
  const [checkPassword, setCheckPassword] = useState("");
  const [passwordCheck, setPasswordCheck] = useState<PasswordCheck | null>(null);
  const [checkBusy, setCheckBusy] = useState(false);
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [importError, setImportError] = useState("");
  const [progress, setProgress] = useState("");
  const [lastArchive, setLastArchive] = useState<ArchiveManifest | null>(null);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);

  const tableSummaries = useQuery(
    api.exports.listExportableTables,
    society && canDownload ? { societyId: society._id } : "skip",
  ) as TableSummary[] | undefined;
  const validation = useQuery(
    api.exports.validateCurrentDatabase,
    society && canDownload ? { societyId: society._id } : "skip",
  ) as any;

  const visibleTables = useMemo(() => {
    const query = searchText.trim().toLowerCase();
    return (tableSummaries ?? []).filter((table) => {
      const matchesSearch = !query || table.name.toLowerCase().includes(query);
      const count = tableCounts[table.name] ?? table.rowCount;
      const matchesEmpty = !hideEmpty || count == null || Number(count) > 0;
      return matchesSearch && matchesEmpty;
    });
  }, [hideEmpty, searchText, tableCounts, tableSummaries]);

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;
  if (!loaded) return <PageLoading />;
  if (!canDownload) return (
    <div className="page">
      <PageHeader title="Data export" icon={<Database size={16} />} iconColor="blue" />
      <p role="status">Your workspace role does not include export downloads. Ask an Owner or Admin for access.</p>
    </div>
  );

  const download = async (table: string) => {
    setBusy(table);
    try {
      const rows = await fetchTableRows(table);
      const body = format === "csv" ? toCsv(rows) : JSON.stringify(rows, null, 2);
      const mime = format === "csv" ? "text/csv" : "application/json";
      downloadBlob(body, mime, `${slug(society.name)}-${table}-${today()}.${format}`);
    } catch (error) {
      toast.error("Could not export table", error instanceof Error ? error.message : "Please try again.");
    } finally {
      setBusy(null);
    }
  };

  const downloadWorkspace = async (archive = true) => {
    const sealing = archive && includeSealedSecrets && canSealSecrets;
    if (sealing) {
      // The password is optional: without one the values are written as readable text.
      const problem = backupPassword || backupPasswordConfirm ? backupPasswordProblem(backupPassword, backupPasswordConfirm) : null;
      if (problem) { toast.error("Check the backup password", problem); return; }
    }
    setWorkspaceBusy(true);
    setLastArchive(null);
    setProgress("Preparing records…");
    try {
      const exportId = newExportId();
      const externalFiles = createExternalFilesCollector();
      const tables: Record<string, Array<Record<string, unknown>>> = {};
      const summaries: TableSummary[] = [];
      let totalRows = 0;

      for (const table of tableSummaries ?? []) {
        setProgress(`Records: ${summaries.length + 1} of ${tableSummaries?.length} tables · ${table.name}`);
        setBusy(table.name);
        const rows = await fetchTableRows(table.name);
        externalFiles.observe(table.name, rows);
        tables[table.name] = rows;
        summaries.push({ ...table, rowCount: rows.length });
        totalRows += rows.length;
      }

      const bundle = {
        kind: "societyer.workspaceExport",
        version: validation?.version ?? 2,
        generatedAtISO: new Date().toISOString(),
        society: tables.societies?.[0] ?? society,
        manifest: {
          societyId: society._id,
          societyName: society.name,
          exportId,
          sealedSecretsIncluded: sealing,
          tableCount: tableSummaries?.length ?? 0,
          exportedTableCount: Object.keys(tables).length,
          totalRows,
          redactedFields: ["secretEncrypted", "tokenHash", "storageId"],
          recoverySecretsIncluded: false,
          binaryFilesIncluded: false,
          tables: summaries,
        },
        validation: {
          ok: true,
          version: validation?.version ?? 2,
          tableCount: tableSummaries?.length ?? 0,
          nonEmptyTableCount: summaries.filter((table) => Number(table.rowCount) > 0).length,
          totalRows,
          redactedFields: ["secretEncrypted", "tokenHash", "storageId"],
          recoverySecretsIncluded: false,
          issues: [],
        },
        tables,
      };
      if (archive) {
        // Sealed once the records are in hand, so a failed export doesn't reveal values for nothing.
        let sealedResult: SealSecretsResult | null = null;
        if (sealing) {
          setProgress("Sealing passwords and tokens…");
          // The server decrypts and re-seals under the password; only the sealed blob comes back.
          // Without a password it returns the values as they are, at the Owner's choice.
          sealedResult = await convex.action(api.exportsActions.sealSecrets, { societyId: society._id, exportId, ...(backupPassword ? { password: backupPassword } : {}) }) as SealSecretsResult;
          // The password has done its job; don't keep it in the page.
          setBackupPassword("");
          setBackupPasswordConfirm("");
        }
        setProgress("Listing connections…");
        const connections = await convex.query(api.exports.connectionsManifest, {
          societyId: society._id,
          ...(sealedResult ? { sealedVaultItemIds: sealedResult.sealedVaultItemIds } : {}),
        }) as ConnectionsManifest;
        const attachments: AttachmentDownload[] = [];
        for (const source of ["documentVersions", "documents"] as const) {
          let cursor: string | null = null;
          const seen = new Set<string>();
          do {
            const result: any = await convex.query(api.exports.exportAttachmentPage, { societyId: society._id, source, paginationOpts: { cursor, numItems: 100 } });
            attachments.push(...result.page);
            cursor = result.isDone ? null : result.continueCursor;
            if (cursor && seen.has(cursor)) throw new Error("The file listing did not advance.");
            if (cursor) seen.add(cursor);
          } while (cursor);
        }
        const result = await buildWorkspaceArchive(
          bundle,
          add => collectWorkspaceFiles(tables, attachments, add, (done, total, name) => setProgress(`Files: ${done} of ${total} · ${name}`)),
          percent => setProgress(`Creating ZIP: ${Math.round(percent)}%`),
          {
            sidecars: async (files) => [
              { path: CONNECTIONS_MANIFEST_FILE, kind: connections.kind, value: connections },
              { path: EXTERNAL_FILES_MANIFEST_FILE, kind: "societyer.externalFilesManifest", value: externalFiles.build(files) },
              ...(sealedResult ? [{ path: SEALED_SECRETS_FILE, kind: sealedResult.sealed.format, value: sealedResult.sealed }] : []),
            ],
          },
        );
        setLastArchive(result.manifest);
        triggerBlobDownload(result.blob, `${slug(society.name)}-workspace-${today()}${result.manifest.completeStoredFiles ? "" : "-incomplete"}.zip`);
        const sealedNote = !sealedResult ? "" : secretsFileNeedsPassword(sealedResult.sealed)
          ? ` ${sealedResult.sealedVaultItemIds.length} passwords and tokens sealed with your backup password.`
          : ` ${sealedResult.sealedVaultItemIds.length} passwords and tokens included without a password: anyone with this ZIP can read them.`;
        if (result.manifest.completeStoredFiles) toast.success("ZIP export downloaded", `${totalRows.toLocaleString()} records and ${result.manifest.includedFiles} saved files.${sealedNote}`);
        else toast.warn("Export downloaded with missing files", `${result.manifest.unavailableFiles} saved files are unavailable. Their details are in manifest.json.${sealedNote}`);
        if (sealedResult?.failed.length) toast.warn("Some values couldn't be sealed", `${sealedResult.failed.map((item) => item.name).join(", ")} could not be read on this deployment; re-enter them after restoring.`);
      } else downloadBlob(
        JSON.stringify(bundle, null, 2),
        "application/json",
        `${slug(society.name)}-workspace-export-${today()}.json`,
      );
    } catch (error) {
      toast.error("Could not export workspace", error instanceof Error ? error.message : "Please try again.");
    } finally {
      if (sealing) {
        setBackupPassword("");
        setBackupPasswordConfirm("");
      }
      setBusy(null);
      setWorkspaceBusy(false);
      setProgress("");
    }
  };

  const validateCounts = async () => {
    setCountBusy(true);
    try {
      for (const table of tableSummaries ?? []) {
        setBusy(table.name);
        const count = await countTableRows(table.name);
        setTableCounts((current) => ({ ...current, [table.name]: count }));
      }
    } catch (error) {
      toast.error("Could not validate rows", error instanceof Error ? error.message : "Please try again.");
    } finally {
      setBusy(null);
      setCountBusy(false);
    }
  };

  const fetchTableRows = async (table: string) => {
    const rows: Array<Record<string, unknown>> = [];
    let cursor: string | null = null;
    do {
      const result = await convex.query(api.exports.exportTablePage, {
        societyId: society._id,
        table,
        paginationOpts: { cursor, numItems: pageSizeFor(table) },
      });
      rows.push(...((result.page ?? []) as Array<Record<string, unknown>>));
      cursor = result.isDone ? null : result.continueCursor;
    } while (cursor);
    setTableCounts((current) => ({ ...current, [table]: rows.length }));
    return rows;
  };

  const countTableRows = async (table: string) => {
    let count = 0;
    let cursor: string | null = null;
    do {
      const result = await convex.query(api.exports.countTablePage, {
        societyId: society._id,
        table,
        paginationOpts: { cursor, numItems: pageSizeFor(table) },
      });
      count += Number(result.count ?? 0);
      cursor = result.isDone ? null : result.continueCursor;
    } while (cursor);
    return count;
  };

  const validationOk = validation?.ok === true;
  const countedRows = Object.values(tableCounts).reduce((sum, value) => sum + value, 0);
  const tablesReady = Boolean(tableSummaries?.length);
  const allTablesCounted = Boolean(tableSummaries?.length) && tableSummaries!.every((table) => tableCounts[table.name] != null);
  const totalRows = validation?.totalRows ?? (allTablesCounted ? countedRows : null);
  const nonEmptyTableCount = allTablesCounted ? Object.values(tableCounts).filter(count => count > 0).length : validation?.nonEmptyTableCount;
  const redactedFields = ["secretEncrypted", "tokenHash", "storageId"];
  // Shown once the second field is being filled, not while the first is still being typed.
  const backupPasswordError = includeSealedSecrets && backupPassword && backupPasswordConfirm
    ? backupPasswordProblem(backupPassword, backupPasswordConfirm.length >= backupPassword.length ? backupPasswordConfirm : undefined)
    : null;

  const inspectImportFile = async (file: File | undefined) => {
    setImportError("");
    setImportPreview(null);
    setRestoreFile(null);
    setPasswordCheck(null);
    setCheckPassword("");
    if (!file) return;
    setPreviewBusy(true);
    try {
      const { database, manifest, sidecars } = await readWorkspaceArchiveFile(file);
      archiveDatabaseSnapshot(database);
      const preview = inspectWorkspaceExport(database, file.name);
      if (manifest) {
        preview.binaryFilesIncluded = manifest.includedFiles > 0;
        preview.issues = preview.issues.filter(issue => !issue.includes("document binaries"));
        if (manifest.unavailableFiles) preview.issues.push(`${manifest.unavailableFiles} saved files were unavailable when exported.`);
        if (manifest.externalFiles) preview.issues.push(`${manifest.externalFiles} files are external links; their bytes are not bundled.`);
      }
      preview.connections = summarizeConnectionsManifest(sidecars[CONNECTIONS_MANIFEST_FILE]);
      preview.externalFiles = summarizeExternalFilesManifest(sidecars[EXTERNAL_FILES_MANIFEST_FILE]);
      preview.fileLinks = summarizeExternalFileLinks(sidecars[EXTERNAL_FILES_MANIFEST_FILE]);
      if (sidecars[SEALED_SECRETS_FILE] !== undefined) {
        try {
          preview.sealed = parseSealedSecretsFile(sidecars[SEALED_SECRETS_FILE]);
          // Passwords and tokens travel sealed, so the record redaction no longer means they are lost.
          preview.issues = preview.issues.filter((issue) => !/redacted|cannot fully restore stored secrets/.test(issue));
        } catch (error) {
          preview.sealedError = error instanceof Error ? error.message : "The sealed passwords and tokens can't be read.";
        }
      }
      setImportPreview({ ...preview, archive: manifest });
      setRestoreFile(file);
    } catch (error) {
      setImportError(error instanceof Error ? error.message : "Could not read export file.");
    } finally { setPreviewBusy(false); }
  };

  const restorePreview = async () => {
    if (!restoreFile) return;
    try {
      await preflightWorkspaceBackupFile(restoreFile);
    } catch (error) {
      toast.error("This file can't be restored", error instanceof Error ? error.message : "Choose a Societyer ZIP or JSON backup.");
      return;
    }
    if (!await confirm({ title: "Restore this backup?", message: `Replace this device's current local workspace with "${restoreFile.name}"? Export its current records first if you need to keep them.`, confirmLabel: "Restore", tone: "danger" })) return;
    setRestoreBusy(true);
    try {
      const summary = await restoreLocalWorkspaceBackup(restoreFile);
      if (summary.preferredSocietyId) setStoredSocietyId(summary.preferredSocietyId as any);
      toast.success("Backup restored", `${summary.rowCount} records and ${summary.includedFiles} saved files.`);
    } catch (error) { toast.error("Restore failed", error instanceof Error ? error.message : "Please try again."); }
    finally { setRestoreBusy(false); }
  };

  const verifyBackupPassword = async () => {
    if (!importPreview?.sealed || !checkPassword) return;
    setCheckBusy(true);
    setPasswordCheck(null);
    try {
      // Decrypted on this device to prove the password; only the count is kept.
      const result = await checkSealedSecretsPassword(importPreview.sealed, checkPassword);
      setPasswordCheck({ ok: true, count: result.count });
    } catch (error) {
      setPasswordCheck({ ok: false, message: error instanceof Error ? error.message : "The password could not be checked." });
    } finally {
      setCheckPassword("");
      setCheckBusy(false);
    }
  };

  return (
    <div className="page page--wide">
      <PageHeader
        title="Data export"
        icon={<Database size={16} />}
        iconColor="blue"
        description="Export your records and files, or inspect a backup."
        info={<>
          <p>Export this organization's records and saved files, or inspect a backup before restoring it.</p>
          <p>The ZIP includes every accessible record table, embedded source images, uploaded files, saved originals, a file inventory, what to reconnect, and restore instructions.</p>
          <p>Files kept in Paperless, SharePoint or behind external links are listed, not copied. Any saved file that cannot be read is clearly marked unavailable. For a full backup of every organization on this device and its retained change journal, use Settings → Workspace storage.</p>
        </>}
        actions={
          <>
            <MoreActionsMenu
              items={[
                { id: "validate", label: countBusy ? "Validating…" : "Validate row counts", icon: <CheckCircle2 size={14} />, disabled: countBusy || workspaceBusy || busy !== null || !tablesReady, onSelect: () => void validateCounts() },
                { id: "records-json", label: "Records JSON", icon: <FileJson size={14} />, disabled: workspaceBusy || countBusy || busy !== null || !tablesReady, onSelect: () => void downloadWorkspace(false) },
              ]}
            />
            <button className="btn-action btn-action--primary" disabled={workspaceBusy || countBusy || busy !== null || !tablesReady || (includeSealedSecrets && canSealSecrets && Boolean(backupPassword || backupPasswordConfirm) && backupPasswordProblem(backupPassword, backupPasswordConfirm) !== null)} onClick={() => void downloadWorkspace()}>
              <Archive size={12} /> {workspaceBusy ? "Exporting…" : "Export ZIP"}
            </button>
          </>
        }
      />
      {progress && <div className="notice" role="status" aria-live="polite">{progress}</div>}
      {lastArchive && <div className={`notice ${lastArchive.completeStoredFiles ? "notice--success" : "notice--warning"}`} role="status">
        <strong>{lastArchive.completeStoredFiles ? "ZIP export ready" : "ZIP export has missing saved files"}</strong>
        <div>{lastArchive.rowCount.toLocaleString()} records · {lastArchive.tableCount} tables · {lastArchive.includedFiles} saved files · {lastArchive.externalFiles} external links · {lastArchive.unavailableFiles} unavailable files.</div>
        <div>Saved files include their checksum-verified bytes. External links remain in the records. The ZIP manifest lists every file's status.</div>
      </div>}

      <div className="stat-grid">
        <StatTile
          label="Record coverage"
          value={validation ? (validationOk ? "Ready" : "Review") : "..."}
          icon={validationOk ? <CheckCircle2 size={14} /> : <ShieldAlert size={14} />}
          sub={validation ? `${validation.tableCount} available tables; saved files are checked during ZIP export` : "checking database coverage"}
        />
        <StatTile
          label="Export rows"
          value={totalRows == null ? "Pending" : formatNumber(totalRows)}
          icon={<Database size={14} />}
          sub={
            totalRows == null
              ? "validate or export to count rows"
              : `${formatNumber(nonEmptyTableCount ?? 0)} non-empty tables for this organization`
          }
        />
      </div>

      <div className="card">
        <div className="card__head">
          <h2 className="card__title">What's included</h2>
          <InfoPopover label="About what's included">
            <p>connections.json lists each connection's settings and what it takes to reconnect it. Credentials kept in the deployment's environment (such as PAPERLESS_NGX_TOKEN) are named, never included.</p>
            <p>external-files.json lists every file whose bytes aren't in the ZIP, with the record it belongs to.</p>
            <p>Passwords and tokens are sealed with PBKDF2-SHA256 and AES-256-GCM under your backup password. Societyer never stores that password.</p>
          </InfoPopover>
        </div>
        <div className="card__body">
          <ul className="exports-included" style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>
            <li><strong>Inside the ZIP:</strong> every record you can see, and the saved files: uploads, saved originals and generated documents, with checksums.</li>
            <li><strong>Listed, not copied:</strong> files kept in Paperless, SharePoint or behind external links. The ZIP says where each one is and which record it belongs to.</li>
            <li><strong>Never moved:</strong> logins. On another deployment, people are invited again.</li>
            <li><strong>Passwords and tokens:</strong> only if you include them below: locked with a backup password, or readable without one. Otherwise each connection is listed with what to re-enter.</li>
          </ul>
          {canSealSecrets && (
            <div style={{ marginTop: 14 }}>
              <label className="row row--nowrap" style={{ gap: 8, alignItems: "flex-start", flexWrap: "nowrap" }}>
                <input
                  type="checkbox"
                  checked={includeSealedSecrets}
                  disabled={workspaceBusy || countBusy || busy !== null}
                  onChange={(event) => {
                    setIncludeSealedSecrets(event.target.checked);
                    setBackupPassword("");
                    setBackupPasswordConfirm("");
                  }}
                  style={{ marginTop: 3, flex: "none" }}
                />
                <span style={{ minWidth: 0 }}>
                  <strong>Include passwords and tokens</strong>
                  <span className="muted" style={{ display: "block", fontSize: "var(--fs-sm)" }}>
                    Puts the access vault's stored values into the ZIP, so connections can be restored on another deployment. Each one is recorded as revealed.
                  </span>
                </span>
              </label>
              {includeSealedSecrets && (
                <div style={{ marginTop: 10, display: "grid", gap: 10, maxWidth: 420 }}>
                  {backupPassword ? (
                    <div className="notice notice--warning" role="note">
                      Write this password down somewhere safe. If it's lost, nobody can open the passwords and tokens in this backup. Societyer can't recover it.
                    </div>
                  ) : (
                    <div className="notice notice--danger" role="note">
                      <strong>No backup password:</strong> the passwords and tokens are saved as readable text in this ZIP. Anyone who gets the file can use them, so keep it somewhere private, or add a password to lock them.
                    </div>
                  )}
                  <Field label="Backup password (optional)" hint={`At least ${BACKUP_PASSWORD_MIN_LENGTH} characters. Leave empty to include them without a password.`}>
                    <input
                      className="input"
                      type="password"
                      autoComplete="new-password"
                      value={backupPassword}
                      disabled={workspaceBusy}
                      onChange={(event) => setBackupPassword(event.target.value)}
                    />
                  </Field>
                  <Field label="Type it again" error={backupPasswordError ?? undefined}>
                    <input
                      className="input"
                      type="password"
                      autoComplete="new-password"
                      value={backupPasswordConfirm}
                      disabled={workspaceBusy}
                      onChange={(event) => setBackupPasswordConfirm(event.target.value)}
                    />
                  </Field>
                </div>
              )}
            </div>
          )}
          <div className="muted" style={{ marginTop: 10, fontSize: "var(--fs-sm)" }}>
            Left out of the records: {redactedFields.map(redactedFieldLabel).join(", ")}
          </div>
          {localWorkspaceRestoreSupported() && <Link className="btn-action" style={{ marginTop: 10 }} to="/app/settings?tab=runtime">Open full device backup</Link>}
        </div>
      </div>

      {validation && !validation.ok && (
        <div className="card">
          <div className="card__head">
            <h2 className="card__title">Validation issues</h2>
            <Badge tone="danger">{validation.issues.length}</Badge>
          </div>
          <div className="card__body">
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {validation.issues.map((issue: string) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <div className="card">
        <div className="card__head">
          <h2 className="card__title">Import preview</h2>
          <InfoPopover label="About import preview">
            <p>Choose a ZIP or JSON backup to inspect records, saved files, and recovery settings. ZIP checksums are verified before restore.</p>
          </InfoPopover>
        </div>
        <div className="card__body">
          <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <label className={`btn-action${previewBusy || restoreBusy || workspaceBusy ? " is-disabled" : ""}`} style={{ cursor: "pointer" }}>
              <Upload size={12} /> Choose backup file
              <DocumentFileInput
                className="sr-only"
                type="file"
                accept="application/json,application/zip,.json,.zip"
                disabled={previewBusy || restoreBusy || workspaceBusy}
                onChange={(event) => { void inspectImportFile(event.target.files?.[0]); event.target.value = ""; }}
                aria-label="Workspace backup ZIP or JSON"
              />
            </label>
            <span className="muted" style={{ fontSize: "var(--fs-sm)" }}>{importPreview?.fileName ?? restoreFile?.name ?? "ZIP or JSON"}</span>
          </div>
          {previewBusy && <p role="status">Checking backup and saved-file checksums…</p>}
          {importPreview?.archive && <p>{importPreview.archive.includedFiles} saved files · {importPreview.archive.externalFiles} external links · {importPreview.archive.unavailableFiles} unavailable files.</p>}
          {restoreFile && localWorkspaceRestoreSupported() && <button className="btn" disabled={restoreBusy || previewBusy} onClick={() => void restorePreview()}>{restoreBusy ? "Restoring…" : "Restore on this device"}</button>}
          {importError && (
            <div className="notice notice--danger" style={{ marginTop: 12 }}>
              {importError}
            </div>
          )}
          {importPreview && (
            <div className="stat-grid stat-grid--3" style={{ marginTop: 14 }}>
              <StatTile label="Source" value={importPreview.societyName} icon={<FileJson size={14} />} sub={importPreview.fileName} />
              <StatTile label="Rows" value={formatNumber(importPreview.totalRows)} icon={<Database size={14} />} sub={`${formatNumber(importPreview.exportedTableCount)} tables, ${formatNumber(importPreview.nonEmptyTables)} non-empty`} />
              <StatTile
                label="Recovery"
                value={importPreview.recoverySecretsIncluded ? "Secrets" : "Redacted"}
                icon={<ShieldAlert size={14} />}
                sub={importPreview.archive ? `${importPreview.archive.includedFiles} saved files verified` : "JSON records only"}
              />
              {importPreview.connections && (
                <StatTile
                  label="Connections"
                  value={formatNumber(importPreview.connections.total)}
                  icon={<Plug size={14} />}
                  sub={`${formatNumber(importPreview.connections.needsReentry)} need a credential entered again`}
                />
              )}
              {importPreview.fileLinks ? (
                <StatTile
                  label="Kept outside the ZIP"
                  value={formatNumber(importPreview.fileLinks.inPaperless + importPreview.fileLinks.otherLinks + importPreview.fileLinks.unavailable)}
                  icon={<Link2 size={14} />}
                  sub={`${formatNumber(importPreview.fileLinks.inPaperless)} in Paperless · ${formatNumber(importPreview.fileLinks.otherLinks)} web links · ${formatNumber(importPreview.fileLinks.unavailable)} missing`}
                />
              ) : importPreview.externalFiles && (
                <StatTile
                  label="External files"
                  value={formatNumber(importPreview.externalFiles.total)}
                  icon={<Link2 size={14} />}
                  sub={`${formatNumber(importPreview.externalFiles.paperless)} Paperless · ${formatNumber(importPreview.externalFiles.sharepoint)} SharePoint · ${formatNumber(importPreview.externalFiles.unavailable)} unavailable`}
                />
              )}
              {(importPreview.sealed || importPreview.sealedError) && (
                <StatTile
                  label="Passwords and tokens"
                  value={importPreview.sealed ? `${formatNumber(importPreview.sealed.count)} ${secretsFileNeedsPassword(importPreview.sealed) ? "sealed" : "included"}` : "Unreadable"}
                  icon={<KeyRound size={14} />}
                  sub={importPreview.sealed ? (secretsFileNeedsPassword(importPreview.sealed) ? "Open only with the backup password" : "No password: readable in this ZIP") : importPreview.sealedError}
                />
              )}
              {importPreview.issues.length > 0 && (
                <div className="notice notice--warning" style={{ gridColumn: "1 / -1" }}>
                  {importPreview.issues.join(" ")}
                </div>
              )}
            </div>
          )}
          {importPreview?.connections && importPreview.connections.total > 0 && (
            <details style={{ marginTop: 12 }}>
              <summary><strong>Connections to reconnect</strong> ({importPreview.connections.total})</summary>
              <ul style={{ margin: "8px 0 0", paddingLeft: 18, display: "grid", gap: 4 }}>
                {importPreview.connections.entries.map((entry, index) => (
                  <li key={`${entry.provider}-${index}`}>
                    <strong>{entry.label}</strong>{entry.needsReentry ? "" : " (ready)"}: <span className="muted">{entry.reconnect}</span>
                  </li>
                ))}
              </ul>
              {importPreview.connections.envNames.length > 0 && (
                <p className="muted" style={{ fontSize: "var(--fs-sm)", marginBottom: 0 }}>
                  Set by the deployment operator, not in this backup: {importPreview.connections.envNames.join(", ")}.
                </p>
              )}
            </details>
          )}
          {importPreview?.sealed && !secretsFileNeedsPassword(importPreview.sealed) && (
            <div className="notice notice--warning" role="note" style={{ marginTop: 12 }}>
              This backup's passwords and tokens were exported without a password, so anyone with the file can read them. They restore without a password.
            </div>
          )}
          {importPreview?.sealed && secretsFileNeedsPassword(importPreview.sealed) && (
            <div style={{ marginTop: 12, display: "grid", gap: 8, maxWidth: 420 }}>
              <Field label="Backup password" hint="Checked on this device. No password or token is shown.">
                <input
                  className="input"
                  type="password"
                  autoComplete="off"
                  value={checkPassword}
                  disabled={checkBusy}
                  onChange={(event) => { setCheckPassword(event.target.value); setPasswordCheck(null); }}
                  onKeyDown={(event) => { if (event.key === "Enter") void verifyBackupPassword(); }}
                />
              </Field>
              <div>
                <button className="btn" disabled={!checkPassword || checkBusy} onClick={() => void verifyBackupPassword()}>
                  {checkBusy ? "Checking…" : "Check password"}
                </button>
              </div>
              {passwordCheck && (
                <div className={`notice ${passwordCheck.ok ? "notice--success" : "notice--danger"}`} role="status">
                  {passwordCheck.ok
                    ? `The password works: ${formatNumber(passwordCheck.count)} ${passwordCheck.count === 1 ? "password or token" : "passwords and tokens"} can be restored.`
                    : passwordCheck.message}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <details className="card exports-tables">
        <summary className="card__head">
          <h2 className="card__title">Technical details: individual tables</h2>
          <InfoPopover label="About individual tables">
            <p>One file per table. Row counts fill in as validation or exports page through the current database.</p>
          </InfoPopover>
        </summary>
        <div className="card__body exports-tables__toolbar">
          <Select<Format>
            value={format}
            onChange={setFormat}
            aria-label="Table format"
            disabled={workspaceBusy || busy !== null}
            style={{ width: "auto" }}
            options={[
              { value: "csv", label: "CSV" },
              { value: "json", label: "JSON" },
            ]}
          />
          <input
            className="input"
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
            placeholder="Search tables"
            aria-label="Search tables"
            style={{ width: 220, maxWidth: "100%" }}
          />
          <label className="row row--nowrap muted" style={{ gap: 6, alignItems: "center", fontSize: "var(--fs-sm)", flexWrap: "nowrap" }}>
            <input type="checkbox" checked={hideEmpty} onChange={(event) => setHideEmpty(event.target.checked)} />
            Non-empty only
          </label>
        </div>
        <div className="card__body">
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 240px), 1fr))",
              gap: 8,
            }}
          >
            {visibleTables.map((table) => (
              (() => {
                const count = tableCounts[table.name] ?? table.rowCount;
                return (
              <button
                key={table.name}
                className="btn"
                disabled={busy !== null || workspaceBusy || countBusy}
                onClick={() => download(table.name)}
                title={table.name}
                style={{ justifyContent: "space-between", gap: 8 }}
              >
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{humanizeKey(table.name)}</span>
                <span className="row row--nowrap" style={{ gap: 6, flex: "none" }}>
                  {count != null && (
                    <Badge tone={Number(count) > 0 ? "info" : "neutral"}>{formatNumber(Number(count))}</Badge>
                  )}
                  {busy === table.name ? <span className="muted">...</span> : <Download size={14} />}
                </span>
              </button>
                );
              })()
            ))}
            {visibleTables.length === 0 && (
              <EmptyState
                variant="filtered"
                size="sm"
                description="No tables match this filter."
                onClearFilters={() => { setSearchText(""); setHideEmpty(false); }}
              />
            )}
          </div>
        </div>
      </details>
    </div>
  );
}

function toCsv(rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) return "";
  const columns = Array.from(
    rows.reduce<Set<string>>((set, row) => {
      Object.keys(row).forEach((key) => set.add(key));
      return set;
    }, new Set()),
  );
  const header = columns.map(escapeCsvCell).join(",");
  const body = rows
    .map((row) => columns.map((col) => escapeCsvCell(serializeCell(row[col]))).join(","))
    .join("\n");
  return `${header}\n${body}`;
}

function serializeCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

function downloadBlob(body: string, mime: string, filename: string) {
  const blob = new Blob([body], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function slug(value: string) {
  return value.replace(/\s+/g, "_").toLowerCase();
}

function today() {
  return todayDateOnly();
}

function formatNumber(value: number) {
  return new Intl.NumberFormat().format(value);
}

function pageSizeFor(table: string) {
  return table === "documents" || table === "sourceEvidence" ? 25 : 100;
}

function inspectWorkspaceExport(value: any, fileName: string): ImportPreview {
  if (!value || typeof value !== "object") {
    throw new Error("The selected file is not a workspace export JSON object.");
  }
  if (!["societyer.workspaceExport", "societyer.localWorkspaceSnapshot"].includes(value.kind)) {
    throw new Error("The selected file is not a Societyer workspace export.");
  }

  const manifest = value.manifest ?? {};
  const validation = value.validation ?? {};
  const tables = value.tables && typeof value.tables === "object" ? value.tables : {};
  const exportedTableCount = Number(manifest.exportedTableCount ?? Object.keys(tables).length ?? 0);
  const totalRows =
    Number(manifest.totalRows) ||
    Object.values(tables).reduce((sum: number, rows: any) => sum + (Array.isArray(rows) ? rows.length : 0), 0);
  const nonEmptyTables =
    Number(validation.nonEmptyTableCount) ||
    Object.values(tables).filter((rows: any) => Array.isArray(rows) && rows.length > 0).length;
  const redactedFields = Array.isArray(manifest.redactedFields)
    ? manifest.redactedFields.map(String)
    : Array.isArray(validation.redactedFields)
      ? validation.redactedFields.map(String)
      : [];
  const issues: string[] = [];

  if (!manifest.binaryFilesIncluded) {
    issues.push("This JSON does not include document binaries.");
  }
  if (value.kind !== "societyer.localWorkspaceSnapshot" && !manifest.recoverySecretsIncluded) {
    issues.push("Encrypted secret values and API token hashes are redacted.");
  }
  if (redactedFields.includes("secretEncrypted") || redactedFields.includes("tokenHash")) {
    issues.push("This export cannot fully restore stored secrets or API tokens.");
  }
  if (!value.tables || typeof value.tables !== "object") {
    issues.push("No table payloads were found.");
  }

  return {
    fileName,
    kind: value.kind,
    societyName: String(manifest.societyName ?? value.society?.name ?? value.tables?.societies?.map((row: any) => row.name).join(", ") ?? "Unknown society"),
    tableCount: Number(manifest.tableCount ?? validation.tableCount ?? exportedTableCount),
    exportedTableCount,
    totalRows,
    nonEmptyTables,
    binaryFilesIncluded: manifest.binaryFilesIncluded === true,
    recoverySecretsIncluded: value.kind === "societyer.localWorkspaceSnapshot" || manifest.recoverySecretsIncluded === true,
    redactedFields,
    issues,
  };
}
