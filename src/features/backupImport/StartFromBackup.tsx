import { useMemo, useRef, useState, type ReactNode } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import { useNavigate } from "react-router-dom";
import { Archive, Database, FileJson, KeyRound, Link2, Plug, Upload } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../convex/_generated/dataModel";
import { Banner, Field } from "../../components/ui";
import { StatTile } from "../../components/StatTile";
import { useConfirm } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { useAuth } from "../../auth/AuthProvider";
import { setStoredSocietyId } from "../../hooks/useSociety";
import {
  abortBackupImport, connectionChecklist, openCopiedImport, readBackupForImport, restoreBackupSecrets, runServerBackupImport, serverCopyFits, serverProgress,
  type BackupImportPreview, type BackupImportProgress, type BackupImportResult, type BackupImportRun, type RestoreSecretsOutcome,
} from "../../lib/backupImport";
import { BackupWorkspaceChoiceError } from "../../../shared/workspaceTransfer/appBackup";
import { checkSealedSecretsPassword, secretsFileNeedsPassword } from "../../../shared/sealedSecrets";

type Person = { userId: string; email: string; displayName: string; role: string; status: string; invited: boolean };
type SecretsState = { kind: "none" } | { kind: "outcome"; outcome: RestoreSecretsOutcome } | { kind: "failed"; message: string };

const number = (value: number) => new Intl.NumberFormat().format(value);
const megabytes = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
const message = (error: unknown, fallback: string) => error instanceof Error && error.message ? error.message : fallback;

function progressLabel(progress: BackupImportProgress | null) {
  if (!progress) return "";
  switch (progress.phase) {
    case "start": return "Creating the workspace…";
    case "upload": return `Uploading the backup: ${number(progress.done)} of ${number(progress.total)} parts`;
    case "queued": return "Waiting for the server to start the copy…";
    case "read": return "The server is reading the backup…";
    case "files": return `Copying files: ${number(progress.done)} of ${number(progress.total)}`;
    case "insert": return `Copying records: ${number(progress.done)} of ${number(progress.total)}`;
    case "rewrite": return `Linking records: ${number(progress.done)} of ${number(progress.total)}`;
    case "verify": return "Checking the copy…";
    case "finalize": return "Opening the workspace…";
  }
}

function progressPercent(progress: BackupImportProgress | null) {
  if (!progress) return 0;
  const weights = {
    start: [0, 2], upload: [2, 10], queued: [12, 1], read: [13, 2], files: [15, 15], insert: [30, 32], rewrite: [62, 26], verify: [88, 10], finalize: [98, 2],
  } as const;
  const [base, span] = weights[progress.phase];
  return Math.min(100, base + (progress.total ? (progress.done / progress.total) * span : 0));
}

/**
 * "Start from a backup": a new workspace, owned by the signed-in person,
 * populated from a Data export ZIP. It never writes into an existing workspace.
 */
export function StartFromBackup() {
  const convex = useConvex();
  const auth = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const runs = useQuery(api.workspaceImport.mine, {}) as BackupImportRun[] | undefined;
  const [file, setFile] = useState<File | null>(null);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState("");
  const [choices, setChoices] = useState<Array<{ id: string; name: string }>>([]);
  const [preview, setPreview] = useState<BackupImportPreview | null>(null);
  const [workspaceName, setWorkspaceName] = useState("");
  const [password, setPassword] = useState("");
  const [passwordCheck, setPasswordCheck] = useState<{ ok: true; count: number } | { ok: false; message: string } | null>(null);
  const [checkingPassword, setCheckingPassword] = useState(false);
  const verifiedPassword = useRef("");
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<BackupImportProgress | null>(null);
  const [runError, setRunError] = useState("");
  const [result, setResult] = useState<BackupImportResult | null>(null);
  const [secrets, setSecrets] = useState<SecretsState>({ kind: "none" });
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);

  const unfinished = (runs ?? []).filter((run) => run.status !== "finalized");
  const matchingRun = preview ? unfinished.find((run) => run.planDigest === preview.plan.report.planDigest) : undefined;

  const inspect = async (chosen: File, sourceSocietyId?: string) => {
    setReading(true);
    setReadError("");
    setPreview(null);
    setPasswordCheck(null);
    setPassword("");
    verifiedPassword.current = "";
    setResult(null);
    setRunError("");
    try {
      const next = await readBackupForImport(chosen, sourceSocietyId ? { sourceSocietyId } : {});
      setChoices([]);
      setPreview(next);
      setWorkspaceName(next.plan.report.sourceSocietyName);
    } catch (error) {
      if (error instanceof BackupWorkspaceChoiceError) setChoices(error.choices);
      else setReadError(message(error, "The backup could not be read."));
    } finally {
      setReading(false);
    }
  };

  const checkPassword = async () => {
    if (!preview?.sealed || !password) return;
    setCheckingPassword(true);
    setPasswordCheck(null);
    try {
      // Opened on this device to prove the password; nothing is shown or kept but the count.
      const checked = await checkSealedSecretsPassword(preview.sealed, password);
      verifiedPassword.current = password;
      setPasswordCheck({ ok: true, count: checked.count });
    } catch (error) {
      verifiedPassword.current = "";
      setPasswordCheck({ ok: false, message: message(error, "The password could not be checked.") });
    } finally {
      setCheckingPassword(false);
    }
  };

  const create = async () => {
    if (!preview || !file) return;
    setRunning(true);
    setRunError("");
    try {
      // The ZIP goes up and the server copies it (a backup too large for that is copied from here).
      const done = await runServerBackupImport(convex, preview, { workspaceName, onProgress: setProgress, file });
      setResult(done);
      // A backup exported without a password restores its values without one.
      if (preview.sealed && (verifiedPassword.current || !secretsFileNeedsPassword(preview.sealed))) {
        try {
          setSecrets({ kind: "outcome", outcome: await restoreBackupSecrets(convex, done.runId, preview.sealed, verifiedPassword.current) });
        } catch (error) {
          setSecrets({ kind: "failed", message: message(error, "The passwords and tokens could not be restored.") });
        }
      }
      verifiedPassword.current = "";
      setPassword("");
      // Memberships are refreshed when the workspace is opened: refreshing here
      // reloads the app shell and would unmount this checklist.
    } catch (error) {
      setRunError(message(error, "The import stopped."));
    } finally {
      setRunning(false);
    }
  };

  const cancel = async (run: { runId: string; workspaceName: string }) => {
    if (!await confirm({
      title: "Cancel this import?",
      message: `Remove the partly created workspace "${run.workspaceName}" and everything copied into it so far? Your backup file isn't changed.`,
      confirmLabel: "Cancel import", tone: "danger",
    })) return;
    setCancelling(run.runId);
    try {
      await abortBackupImport(convex, run.runId);
      if (matchingRun?.runId === run.runId) setRunError("");
      toast.success("Import cancelled", "The partly created workspace was removed.");
    } catch (error) {
      toast.error("Could not cancel the import", message(error, "Please try again."));
    } finally {
      setCancelling(null);
    }
  };

  /** Opens a workspace the server finished copying while this page was closed. */
  const openCopied = async (run: BackupImportRun) => {
    setOpening(run.runId);
    try {
      const done = await openCopiedImport(convex, run.runId);
      setStoredSocietyId(done.societyId as Id<"societies">);
      auth.refreshMembership(done.societyId as Id<"societies">);
      navigate("/app");
    } catch (error) {
      toast.error("Could not open the workspace", message(error, "Please try again."));
    } finally {
      setOpening(null);
    }
  };

  const busy = reading || running || cancelling !== null || opening !== null;
  const serverCopy = preview ? serverCopyFits(preview) : false;
  const report = preview?.plan.report;
  // Two groups: what needs someone after the import, and what is fine as it is.
  const notImported = useMemo(() => {
    const needsYou: string[] = [];
    const noAction: string[] = [];
    if (!report) return { needsYou, noAction };
    needsYou.push("Logins: sign-ins don't travel in a backup. Everyone comes across as a member with their role; invite them from the checklist when the workspace opens.");
    const entries = preview?.connections?.entries ?? [];
    const plugins = entries.filter((entry) => entry.provider === "plugin");
    const reconnect = entries.filter((entry) => entry.needsReentry && entry.provider !== "plugin");
    if (reconnect.length) needsYou.push(`Connect again: ${reconnect.map((entry) => entry.label.charAt(0).toUpperCase() + entry.label.slice(1)).join(", ")}. Their sign-ins or keys aren't in this backup; everything they already brought in comes across.`);
    if (preview?.sealed && secretsFileNeedsPassword(preview.sealed) && !passwordCheck?.ok) needsYou.push("Passwords and tokens: sealed in this backup; they come across only with the backup password.");
    if (!preview?.sealed) needsYou.push("Passwords and tokens: not in this backup (or not usable); enter them again.");
    const links = preview?.fileLinks;
    if (links?.unavailable) needsYou.push(`${number(links.unavailable)} files were missing when the backup was made; their records come across without them.`);
    const dropped = report.findings.filter((finding) => finding.severity === "warning" && finding.code.endsWith("_DROPPED")).reduce((sum, finding) => sum + finding.count, 0);
    if (dropped) needsYou.push(`${number(dropped)} records can't be brought in as they are (links to records the backup doesn't hold, or work still running when it was made).`);

    if (links?.inPaperless) noAction.push(`${number(links.inPaperless)} documents are kept in Paperless, not in this ZIP. Their links come across and open whenever you're on the network Paperless is on.`);
    if (links?.otherLinks) noAction.push(`${number(links.otherLinks)} documents are web links; they come across as links.`);
    if (!links && preview?.plan.missingFiles.length) noAction.push(`${number(preview.plan.missingFiles.length)} files are kept outside the ZIP (Paperless, SharePoint or web links); their links come across.`);
    for (const plugin of plugins) noAction.push(`${plugin.label}: an add-on installed on the old server, so it isn't copied. Install it again from Integrations if you use it.`);
    const skipped = report.findings.filter((finding) => finding.code === "TABLE_NOT_IMPORTED").map((finding) => finding.table).filter(Boolean);
    if (skipped.length) noAction.push(`${number(skipped.length)} kinds of server-only data (cached copies from connected services, the AI model list, sign-in sessions and this server's own settings) are left behind and rebuild on their own.`);
    return { needsYou, noAction };
  }, [preview, report, passwordCheck]);
  const blocking = report?.findings.filter((finding) => finding.severity === "blocking") ?? [];

  if (result && preview) {
    return <FinishChecklist preview={preview} result={result} secrets={secrets} workspaceName={workspaceName} onOpen={() => {
      setStoredSocietyId(result.societyId as Id<"societies">);
      auth.refreshMembership(result.societyId as Id<"societies">);
      navigate("/app");
    }} />;
  }

  return (
    <section className="card society-create__card backup-import">
      <div className="card__head">
        <div>
          <h2 className="card__title">Start from a backup</h2>
          <span className="card__subtitle">A new workspace, filled from a Societyer backup ZIP.</span>
        </div>
      </div>
      <div className="card__body" style={{ display: "grid", gap: 12 }}>
        <p className="muted" style={{ margin: 0 }}>
          Choose the ZIP from <strong>Data export → Export ZIP</strong>. Societyer creates a new workspace from it and makes you its Owner.
          Nothing is written into a workspace you already have.
        </p>
        {unfinished.filter((run) => !(running && run.runId === matchingRun?.runId)).map((run) => (
          <UnfinishedImport key={run.runId} run={run} busy={busy} cancelling={cancelling === run.runId} opening={opening === run.runId}
            onCancel={() => void cancel(run)} onOpen={() => void openCopied(run)} />
        ))}
        <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <label className={`btn btn--accent${busy ? " is-disabled" : ""}`} style={{ cursor: "pointer" }}>
            <Upload size={14} /> {reading ? "Checking backup…" : preview ? "Choose another file" : "Choose backup ZIP"}
            <input
              className="sr-only"
              type="file"
              accept="application/zip,.zip"
              disabled={busy}
              aria-label="Backup ZIP"
              onChange={(event) => {
                const chosen = event.target.files?.[0];
                event.target.value = "";
                if (chosen) { setFile(chosen); void inspect(chosen); }
              }}
            />
          </label>
          {file && <span className="muted" style={{ fontSize: "var(--fs-sm)", minWidth: 0, overflowWrap: "anywhere" }}>{file.name}</span>}
        </div>
        {readError && <Banner tone="danger">{readError}</Banner>}
        {choices.length > 0 && file && (
          <Banner tone="info" title="This backup holds several organizations">
            <div>Choose the one to start the new workspace from.</div>
            <div className="row" style={{ gap: 6, flexWrap: "wrap", marginTop: 6 }}>
              {choices.map((choice) => (
                <button key={choice.id} type="button" className="btn btn--sm" disabled={busy} onClick={() => void inspect(file, choice.id)}>{choice.name}</button>
              ))}
            </div>
          </Banner>
        )}

        {preview && report && (
          <>
            <div className="stat-grid stat-grid--3">
              <StatTile label="Source" value={report.sourceSocietyName || "Unnamed"} icon={<FileJson size={14} />} sub={preview.fileName} />
              <StatTile label="Records" value={number(report.rows)} icon={<Database size={14} />} sub={`${number(Object.values(report.tables).filter((table) => table.copied > 0).length)} kinds of record`} />
              <StatTile label="Files" value={number(report.files.count)} icon={<Archive size={14} />} sub={report.files.count ? `${megabytes(report.files.bytes)}, checksums checked on upload` : "No saved files"} />
              {preview.connections && <StatTile label="Connections" value={number(preview.connections.total)} icon={<Plug size={14} />} sub={`${number(preview.connections.needsReentry)} need a credential entered again`} />}
              {preview.fileLinks
                ? <StatTile label="Kept outside the ZIP" value={number(preview.fileLinks.inPaperless + preview.fileLinks.otherLinks + preview.fileLinks.unavailable)} icon={<Link2 size={14} />} sub={`${number(preview.fileLinks.inPaperless)} in Paperless · ${number(preview.fileLinks.otherLinks)} web links · ${number(preview.fileLinks.unavailable)} missing`} />
                : preview.externalFiles && <StatTile label="External files" value={number(preview.externalFiles.total)} icon={<Link2 size={14} />} sub={`${number(preview.externalFiles.paperless)} Paperless · ${number(preview.externalFiles.sharepoint)} SharePoint · ${number(preview.externalFiles.unavailable)} unavailable`} />}
              {(preview.sealed || preview.sealedError) && (
                <StatTile label="Passwords and tokens" value={preview.sealed ? `${number(preview.sealed.count)} ${secretsFileNeedsPassword(preview.sealed) ? "sealed" : "included"}` : "Not usable"} icon={<KeyRound size={14} />}
                  sub={preview.sealed ? (secretsFileNeedsPassword(preview.sealed) ? "Restored only with the backup password" : "No password: restored automatically") : preview.sealedError} />
              )}
            </div>
            {blocking.length > 0 && (
              <Banner tone="danger" title="This backup can't be imported">
                <ul style={{ margin: 0, paddingLeft: 18 }}>{blocking.map((finding) => <li key={`${finding.code}-${finding.table ?? ""}`}>{finding.message}</li>)}</ul>
              </Banner>
            )}
            <div>
              <strong>Needs you after the import</strong>
              <ul className="muted" style={{ margin: "4px 0 0", paddingLeft: 18, display: "grid", gap: 2, fontSize: "var(--fs-sm)" }}>
                {notImported.needsYou.map((line) => <li key={line}>{line}</li>)}
              </ul>
              {notImported.noAction.length > 0 && <>
                <strong style={{ display: "block", marginTop: 10 }}>No action needed</strong>
                <ul className="muted" style={{ margin: "4px 0 0", paddingLeft: 18, display: "grid", gap: 2, fontSize: "var(--fs-sm)" }}>
                  {notImported.noAction.map((line) => <li key={line}>{line}</li>)}
                </ul>
              </>}
            </div>
            <div style={{ display: "grid", gap: 10, maxWidth: 420 }}>
              <Field label="Workspace name" hint="You can change it later in the organization profile.">
                <input className="input" value={workspaceName} disabled={busy} maxLength={200} onChange={(event) => setWorkspaceName(event.target.value)} />
              </Field>
              {preview.sealed && !secretsFileNeedsPassword(preview.sealed) && (
                <Banner tone="warn">This backup's passwords and tokens were exported without a password, so anyone with the file can read them. They're restored automatically.</Banner>
              )}
              {preview.sealed && secretsFileNeedsPassword(preview.sealed) && (
                <>
                  <Field label="Backup password (optional)" hint="Checked on this device first. Without it, passwords and tokens are entered again later.">
                    <input
                      className="input" type="password" autoComplete="off" value={password} disabled={busy || checkingPassword}
                      onChange={(event) => { setPassword(event.target.value); setPasswordCheck(null); verifiedPassword.current = ""; }}
                      onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void checkPassword(); } }}
                    />
                  </Field>
                  <div><button type="button" className="btn" disabled={!password || checkingPassword || busy} onClick={() => void checkPassword()}>{checkingPassword ? "Checking…" : "Check password"}</button></div>
                  {passwordCheck && (
                    <Banner tone={passwordCheck.ok ? "success" : "danger"}>
                      {passwordCheck.ok ? `The password works: ${number(passwordCheck.count)} ${passwordCheck.count === 1 ? "password or token" : "passwords and tokens"} will be restored.` : passwordCheck.message}
                    </Banner>
                  )}
                </>
              )}
            </div>
            {matchingRun && !running && <Banner tone="info">This backup's import was started before. Continuing picks up where it stopped.</Banner>}
            {(running || progress) && (
              <div role="status" aria-live="polite" style={{ display: "grid", gap: 6 }}>
                <span>{progressLabel(progress)}</span>
                <div className="progress" aria-hidden="true"><div className="progress__fill" style={{ width: `${progressPercent(progress)}%` }} /></div>
                {running && serverCopy && progress && progress.phase !== "start" && progress.phase !== "upload" && progress.phase !== "finalize" && (
                  <span className="muted" style={{ fontSize: "var(--fs-sm)" }}>The backup is uploaded and the server is copying it. You can close this page; come back here to open the workspace when it's done.</span>
                )}
              </div>
            )}
            {runError && (
              <Banner tone="danger" title="The import stopped">
                <div>{runError}</div>
                <div>Choose "Continue" to pick up where it stopped, or cancel to remove the partly created workspace.</div>
              </Banner>
            )}
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <button type="button" className="btn btn--accent" disabled={busy || blocking.length > 0 || !workspaceName.trim()} onClick={() => void create()}>
                {running ? "Creating…" : runError || matchingRun ? "Continue" : "Create workspace"}
              </button>
              {runError && matchingRun && (
                <button type="button" className="btn" disabled={busy} onClick={() => void cancel(matchingRun)}>Cancel import</button>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}

/** An import that hasn't been opened yet, with where its server-side copy is. */
function UnfinishedImport({ run, busy, cancelling, opening, onCancel, onOpen }: {
  run: BackupImportRun; busy: boolean; cancelling: boolean; opening: boolean; onCancel: () => void; onOpen: () => void;
}) {
  const job = run.job;
  const name = run.workspaceName || run.sourceName;
  const cancelButton = (
    <button type="button" className="btn btn--sm" disabled={busy} onClick={onCancel}>{cancelling ? "Cancelling…" : "Cancel import"}</button>
  );
  if (job?.state === "ready") {
    return (
      <Banner tone="success" title={`Ready to open: ${name}`}>
        <div>The server finished copying this backup. Open it now, or first choose the same backup file to see its checklist{run.sealedSecrets ? " and restore its passwords and tokens" : ""}.</div>
        <div className="row" style={{ gap: 8, flexWrap: "wrap", marginTop: 8 }}>
          <button type="button" className="btn btn--sm btn--accent" disabled={busy} onClick={onOpen}>{opening ? "Opening…" : "Open the workspace"}</button>
          {cancelButton}
        </div>
      </Banner>
    );
  }
  if (job?.state === "queued" || job?.state === "running") {
    const progress = serverProgress(run);
    return (
      <Banner tone="info" title={`Copying on the server: ${name}`}>
        <div style={{ display: "grid", gap: 6 }}>
          <span>{progressLabel(progress)}</span>
          <div className="progress" aria-hidden="true"><div className="progress__fill" style={{ width: `${progressPercent(progress)}%` }} /></div>
          <span className="muted" style={{ fontSize: "var(--fs-sm)" }}>This continues with the page closed. Come back here to open the workspace when it's done.</span>
        </div>
        <div style={{ marginTop: 8 }}>{cancelButton}</div>
      </Banner>
    );
  }
  return (
    <Banner tone={job?.state === "failed" ? "danger" : "warn"} title={`${job?.state === "failed" ? "Import stopped" : "Unfinished import"}: ${name}`}>
      {job?.state === "failed" && job.error && <div style={{ marginBottom: 4 }}>{job.error}</div>}
      <div>{number(run.insertedRows)} of {number(run.plannedRows)} records and {number(run.uploadedFiles)} of {number(run.plannedFiles)} files copied. Choose the same backup file to continue, or cancel it.</div>
      <div style={{ marginTop: 8 }}>{cancelButton}</div>
    </Banner>
  );
}

function FinishChecklist({ preview, result, secrets, workspaceName, onOpen }: { preview: BackupImportPreview; result: BackupImportResult; secrets: SecretsState; workspaceName: string; onOpen: () => void }) {
  const toast = useToast();
  const people = useQuery(api.workspaceImport.people, { runId: result.runId }) as Person[] | undefined;
  const invite = useMutation(api.invitations.create);
  const [inviting, setInviting] = useState<string | null>(null);
  const secretsRestored = secrets.kind === "outcome" && secrets.outcome.status === "restored";
  const reconnect = connectionChecklist(preview.backup.sidecars.connections, secretsRestored);
  const links = preview.fileLinks;
  // Files kept in Paperless or behind links are fine; only list files that were really missing.
  const missing = preview.plan.missingFiles.filter((file) => !/external service/i.test(file.reason));
  const sendInvite = async (person: Person) => {
    if (!person.email || person.email.endsWith(".local")) { toast.error("No email address", `Add an email for ${person.displayName || "this person"} on the Users page first.`); return; }
    setInviting(person.userId);
    try {
      await invite({ societyId: result.societyId, email: person.email, role: person.role, targetUserId: person.userId });
      toast.success("Invitation sent", `${person.displayName || person.email} can now sign in to this workspace.`);
    } catch (error) {
      toast.error("Could not send the invitation", message(error, "Please try again."));
    } finally {
      setInviting(null);
    }
  };
  const uninvited = (people ?? []).filter((person) => !person.invited && person.status === "Active");

  return (
    <section className="card society-create__card backup-import">
      <div className="card__head"><h2 className="card__title">Workspace created</h2></div>
      <div className="card__body" style={{ display: "grid", gap: 14 }}>
        <Banner tone="success">
          {workspaceName.trim() || preview.plan.report.sourceSocietyName || "Your backup"} is now a workspace you own ({result.ownerMembership === "imported" ? "your membership from the backup, with your email, became the Owner" : "you were added as its Owner"}).
          {result.publicSlugDropped ? ` Its public page address "${result.publicSlugDropped}" is used by another workspace; choose a new one in settings.` : ""}
        </Banner>
        {secrets.kind === "outcome" && secrets.outcome.status === "vault-unavailable" && (
          <Banner tone="warn" title="Passwords and tokens weren't restored">Secrets can't be restored on this server yet; the workspace was created without them. Enter them again, or ask your administrator to set up the vault and enter them then.</Banner>
        )}
        {secrets.kind === "outcome" && secrets.outcome.status === "restored" && (
          <Banner tone="success">{number(secrets.outcome.restored)} of {number(secrets.outcome.sealed)} passwords and tokens restored.</Banner>
        )}
        {secrets.kind === "failed" && <Banner tone="warn" title="Passwords and tokens weren't restored">{secrets.message}</Banner>}

        <ChecklistSection title="Connections" empty="This backup lists no connections." count={reconnect.entries.length}>
          {reconnect.entries.map((entry, index) => (
            <li key={`${entry.label}-${index}`}><strong>{entry.label}</strong>: <span className="muted">{entry.reconnect}</span></li>
          ))}
        </ChecklistSection>
        <ChecklistSection title="Enter credentials again" empty="Nothing to re-enter." count={reconnect.credentials.length}>
          {reconnect.credentials.map((name) => <li key={name}>{name}</li>)}
        </ChecklistSection>
        <ChecklistSection title="Invite people" empty={people === undefined ? "Loading…" : "Everyone from the backup already has access or an invitation."} count={uninvited.length}>
          {uninvited.map((person) => (
            <li key={person.userId} className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ minWidth: 0, overflowWrap: "anywhere" }}><strong>{person.displayName || person.email}</strong> <span className="muted">{person.email} · {person.role}</span></span>
              <button type="button" className="btn btn--sm" disabled={inviting !== null} onClick={() => void sendInvite(person)}>{inviting === person.userId ? "Inviting…" : "Invite"}</button>
            </li>
          ))}
        </ChecklistSection>
        {links && (links.inPaperless > 0 || links.otherLinks > 0) && (
          <ChecklistSection title="Files kept elsewhere" empty="" count={1}>
            {links.inPaperless > 0 && <li className="muted">{number(links.inPaperless)} documents are kept in Paperless. Their links came across; they open whenever you're on the network Paperless is on.</li>}
            {links.otherLinks > 0 && <li className="muted">{number(links.otherLinks)} documents are web links; they came across as links.</li>}
          </ChecklistSection>
        )}
        <ChecklistSection title="Missing files" empty="No files were missing; every saved file came across." count={missing.length}>
          {missing.slice(0, 25).map((file, index) => (
            <li key={`${file.fileName}-${index}`}><span style={{ overflowWrap: "anywhere" }}>{file.fileName}</span>: <span className="muted">{file.reason}</span></li>
          ))}
          {missing.length > 25 && <li className="muted">and {number(missing.length - 25)} more (listed in the backup's external-files.json)</li>}
        </ChecklistSection>
        <div><button type="button" className="btn btn--accent" onClick={onOpen}>Open the workspace</button></div>
      </div>
    </section>
  );
}

function ChecklistSection({ title, empty, count, children }: { title: string; empty: string; count: number; children: ReactNode }) {
  return (
    <div>
      <strong>{title}</strong>
      {count ? <ul style={{ margin: "4px 0 0", paddingLeft: 18, display: "grid", gap: 4 }}>{children}</ul> : <p className="muted" style={{ margin: "4px 0 0" }}>{empty}</p>}
    </div>
  );
}
