import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery } from "convex/react";
import { AlertTriangle, CheckCircle2, Loader2, RotateCcw, Undo2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useToast } from "../../../components/Toast";
import { Money } from "../../../components/Money";
import { formatDate, pluralize } from "../../../lib/format";
import { booksLockedNote, joinNotes } from "../transactions/booksLockNote";
import { notifyTransactionsReloaded } from "../transactions/transactionSnapshotSync";
import type { RuleJob } from "./types";

/** A server job not heard from for this long can be resumed (matches JOB_STALE_MS on the server). */
const STALE_MS = 90_000;

const count = (n: number) => new Intl.NumberFormat("en-CA").format(n);

/** One job, live. */
export function useRuleJob(jobId: string | null | undefined): RuleJob | null | undefined {
  return useQuery(api.transactionRules.job, jobId ? { jobId: jobId as Id<"transactionBatchJobs"> } : "skip") as RuleJob | null | undefined;
}

/** The workspace's latest jobs (the running one first). */
export function useRecentRuleJobs(societyId: string | undefined, limit = 5): RuleJob[] | undefined {
  return useQuery(api.transactionRules.recentJobs, societyId ? { societyId: societyId as Id<"societies">, limit } : "skip") as RuleJob[] | undefined;
}

/**
 * Keeps a job moving from this screen when it must: the local runtimes have
 * no scheduler, so the screen following a job continues it (`driver`
 * "client"); a hosted job that stopped reporting can be resumed by hand.
 */
export function useRuleJobDriver(job: RuleJob | null | undefined) {
  const continueJob = useMutation(api.transactionRules.continueJob);
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const inFlight = useRef(false);
  const [now, setNow] = useState(() => Date.now());
  const running = job?.status === "running";

  // One call at a time; each new step (the job row changing) asks for the next.
  useEffect(() => {
    if (!running || job?.driver !== "client" || inFlight.current) return;
    inFlight.current = true;
    void continueJob({ jobId: job._id as Id<"transactionBatchJobs"> })
      .catch((error: unknown) => toastRef.current.error("The job stopped", error instanceof Error ? error.message : undefined))
      .finally(() => {
        inFlight.current = false;
      });
  }, [continueJob, job?._id, job?.driver, job?.step, running]);

  // Re-check staleness while a server job runs.
  useEffect(() => {
    if (!running || job?.driver !== "server") return;
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [job?.driver, running]);

  const stalled = Boolean(running && job?.driver === "server" && now - Date.parse(job.heartbeatAtISO) > STALE_MS);
  const resume = useCallback(async () => {
    if (!job) return;
    try {
      await continueJob({ jobId: job._id as Id<"transactionBatchJobs"> });
      setNow(Date.now());
    } catch (error) {
      toast.error("Could not resume", error instanceof Error ? error.message : undefined);
    }
  }, [continueJob, job, toast]);
  return { stalled, resume };
}

/** "320 of 1,150 updated", or the counting message, for a running job. */
export function jobProgressText(job: RuleJob): string {
  if (job.phase === "count") {
    if (job.kind === "number_entries") return `Reading the journal (${count(job.scanned)} entries so far)…`;
    return job.kind === "undo_import" ? `Checking the lines this import added (${count(job.scanned)} so far)…` : `Counting the lines to change (${count(job.scanned)} read)…`;
  }
  switch (job.kind) {
    case "apply_rules":
      return `${count(job.processed)} of ${count(job.total)} updated`;
    case "undo_rules":
      return `${count(job.processed)} of ${count(job.total)} restored`;
    case "suggest":
      return `${count(job.processed)} of ${count(job.total)} checked · ${pluralize(job.changed, "suggestion")}`;
    case "undo_import":
      return `${count(job.changed)} of ${count(job.total)} removed`;
    case "cite_documents":
      return `${count(job.scanned)} records checked`;
    case "number_entries":
      return `${count(job.processed)} of ${count(job.total)} numbered`;
    default:
      return "";
  }
}

/** The finished job in words: a title and an optional note. */
export function jobResultText(job: RuleJob): [string, string | undefined] {
  const skippedRules = job.skippedRules.length === 0
    ? undefined
    : job.skippedRules.length === 1
      ? `Skipped ${job.skippedRules[0].name}: ${job.skippedRules[0].problem}.`
      : `Skipped ${pluralize(job.skippedRules.length, "rule")} that need attention: ${job.skippedRules.map((rule) => rule.name).join(", ")}.`;
  const locked = booksLockedNote(job.skippedLocked);
  switch (job.kind) {
    case "apply_rules":
      return job.changed === 0
        ? ["No transactions were left for the rules to categorize", joinNotes(skippedRules, locked)]
        : [`Categorized ${pluralize(job.changed, "transaction")}`, joinNotes(job.byRule.length > 1 ? job.byRule.map((rule) => `${rule.name}: ${count(rule.count)}`).join(" · ") : undefined, skippedRules, locked)];
    case "undo_rules":
      return [`Restored ${pluralize(job.changed, "transaction")}`, locked];
    case "suggest":
      return job.changed === 0
        ? ["No new suggestions", "No uncategorized payee has a clear usual account yet."]
        : [`Suggested categories for ${pluralize(job.changed, "line")}`, "Accept them in the Category column of the transactions table."];
    case "undo_import":
      if (job.status === "blocked") {
        return [
          job.error ?? `Nothing was removed: ${pluralize(job.blockedCount, "line")} can't be removed`,
          "Fix or unmatch the lines below, then undo the import again.",
        ];
      }
      return [`Removed ${pluralize(job.changed, "line")}`, undefined];
    case "cite_documents":
      return [`Linked documents on ${pluralize(job.changed, "record")}`, "Finance seats can open the receipts and attachments these records cite."];
    case "number_entries":
      return [
        job.processed === 0 ? "Every entry already had a number" : `Numbered ${pluralize(job.processed, "entry", "entries")}`,
        job.skippedLocked > 0 ? `${pluralize(job.skippedLocked, "entry", "entries")} keep a number given before numbering began; the gaps report on Journal entries lists them.` : undefined,
      ];
    default:
      return ["Done", undefined];
  }
}

/**
 * A job's progress or result as a card: a progress bar while it runs
 * (with Resume when a server job stopped), then what it did, and Undo for a
 * finished rule run. Used on the rules page and in the import history.
 */
export function RuleJobCard({ job, onUndo, onDismiss, extra }: { job: RuleJob; onUndo?: () => void; onDismiss?: () => void; extra?: ReactNode }) {
  const { stalled, resume } = useRuleJobDriver(job);
  const running = job.status === "running";
  const percent = job.phase === "write" && job.total > 0 ? Math.min(100, Math.round(((job.kind === "undo_import" ? job.changed : job.processed) / job.total) * 100)) : undefined;
  const [title, note] = running ? [job.label, undefined] : jobResultText(job);
  const blocked = job.status === "blocked";
  return (
    <div className={`rule-job${blocked ? " rule-job--blocked" : ""}`} role="status" aria-live="polite">
      <div className="rule-job__head">
        {running ? (
          <Loader2 size={14} aria-hidden="true" className="rule-job__spin" />
        ) : blocked || job.status === "failed" ? (
          <AlertTriangle size={14} aria-hidden="true" className="rule-job__warn" />
        ) : (
          <CheckCircle2 size={14} aria-hidden="true" className="rule-job__ok" />
        )}
        <strong className="rule-job__title">{title}</strong>
        <span className="rule-job__actions">
          {running && stalled && (
            <button type="button" className="btn btn--sm" onClick={() => void resume()}>
              <RotateCcw size={12} aria-hidden="true" /> Resume
            </button>
          )}
          {!running && onUndo && (
            <button type="button" className="btn btn--sm" onClick={onUndo}>
              <Undo2 size={12} aria-hidden="true" /> Undo
            </button>
          )}
          {!running && onDismiss && (
            <button type="button" className="btn btn--ghost btn--sm" onClick={onDismiss}>Dismiss</button>
          )}
        </span>
      </div>
      {running && (
        <>
          <div className="rule-job__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={job.label}>
            <span style={percent === undefined ? undefined : { width: `${percent}%` }} className={percent === undefined ? "is-indeterminate" : undefined} />
          </div>
          <p className="rule-job__text">
            {jobProgressText(job)}
            {stalled ? " · This stopped. Resume carries on where it left off." : ""}
          </p>
        </>
      )}
      {!running && note && <p className="rule-job__text">{note}</p>}
      {blocked && job.blockers.length > 0 && (
        <ul className="rule-job__blockers">
          {job.blockers.map((line) => (
            <li key={line.transactionId}>
              <span className="rule-job__blocker-main">
                <span className="rule-job__blocker-desc">{line.description}</span>
                <span className="muted"> · {formatDate(line.date)}</span>
              </span>
              <Money cents={line.amountCents} tone={line.amountCents < 0 ? "out" : "in"} signDisplay="exceptZero" />
              <span className="rule-job__blocker-reason">{line.reason}</span>
            </li>
          ))}
          {job.blockedCount > job.blockers.length && <li className="muted">and {pluralize(job.blockedCount - job.blockers.length, "more line")}</li>}
        </ul>
      )}
      {extra}
    </div>
  );
}

const RuleJobsContext = createContext<((jobId: string, title?: string) => void) | null>(null);

/**
 * Hosts the job toasts for a page (the rules page, the Financials rule editor).
 * Inside another provider it adds nothing: jobs follow the outermost one, so a
 * job keeps its toast (and, on the local runtimes, keeps moving) when the
 * notice or drawer that started it goes away.
 */
export function RuleJobsProvider({ societyId, children }: { societyId: string | undefined; children: ReactNode }) {
  const outer = useContext(RuleJobsContext);
  if (outer) return <>{children}</>;
  return <OwnRuleJobsProvider societyId={societyId}>{children}</OwnRuleJobsProvider>;
}

function OwnRuleJobsProvider({ societyId, children }: { societyId: string | undefined; children: ReactNode }) {
  const { track, element } = useRuleJobToasts(societyId);
  return (
    <RuleJobsContext.Provider value={track}>
      {children}
      {element}
    </RuleJobsContext.Provider>
  );
}

/** Follow a job started here with an updating toast (inside a RuleJobsProvider). */
export function useTrackRuleJob(): (jobId: string, title?: string) => void {
  const track = useContext(RuleJobsContext);
  const toast = useToast();
  return useCallback(
    (jobId: string, title?: string) => {
      if (track) track(jobId, title);
      else toast.info(title ?? "Working on it", "This carries on in the background. Rules shows its progress.");
    },
    [toast, track],
  );
}

/**
 * Follows jobs started from this screen with a toast that updates in place:
 * "Applying rules · 320 of 1,150 updated", then the result with Undo. Render
 * `element` once on the page.
 */
export function useRuleJobToasts(societyId: string | undefined) {
  const [tracked, setTracked] = useState<Array<{ jobId: string; title?: string }>>([]);
  const track = useCallback((jobId: string, title?: string) => {
    setTracked((list) => (list.some((entry) => entry.jobId === jobId) ? list : [...list, { jobId, title }]));
  }, []);
  const forget = useCallback((jobId: string) => setTracked((list) => list.filter((entry) => entry.jobId !== jobId)), []);
  const element = (
    <>
      {tracked.map((entry) => (
        <JobToast key={entry.jobId} societyId={societyId} jobId={entry.jobId} title={entry.title} onSettled={forget} track={track} />
      ))}
    </>
  );
  return { track, element };
}

function JobToast({ societyId, jobId, title, onSettled, track }: { societyId: string | undefined; jobId: string; title?: string; onSettled: (jobId: string) => void; track: (jobId: string, title?: string) => void }) {
  const job = useRuleJob(jobId);
  useRuleJobDriver(job);
  const toast = useToast();
  const undoBatch = useMutation(api.transactionRules.undoBatch);
  const dedupeKey = `rule-job:${jobId}`;
  useEffect(() => {
    if (!job) return;
    if (job.status === "running") {
      toast.info(job.label, { description: jobProgressText(job), duration: 120_000, dedupeKey });
      return;
    }
    const [resultTitle, note] = jobResultText(job);
    const canUndo = job.kind === "apply_rules" && job.changed > 0 && !job.undoneByJobId && societyId;
    const show = job.status === "done" ? toast.success : toast.error;
    show(title && job.kind === "apply_rules" && job.changed > 0 ? title : resultTitle, {
      description: note,
      duration: 10_000,
      dedupeKey,
      ...(canUndo
        ? {
            action: {
              label: "Undo",
              onClick: () => {
                void undoBatch({ societyId: societyId as Id<"societies">, jobId: job._id as Id<"transactionBatchJobs"> })
                  .then((result) => track(String((result as { jobId: string }).jobId)))
                  .catch((error: unknown) => toast.error("Could not undo", error instanceof Error ? error.message : undefined));
              },
            },
          }
        : {}),
    });
    onSettled(jobId);
    // Each change of status or progress updates the one toast.
  }, [job?.status, job?.step]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

/**
 * When a batch job that changed bank lines finishes (a rule run or its undo,
 * suggestions for existing lines, an import undone), the transactions
 * snapshot reloads so the table and the review queue show the result
 * (transactions/transactionSnapshotSync.ts). Jobs already finished when the
 * screen opened are left alone.
 */
export function useReloadTransactionsAfterJobs(societyId: string | undefined) {
  const jobs = useRecentRuleJobs(societyId, 5);
  const known = useRef<{ societyId: string | undefined; statuses: Map<string, string> } | null>(null);
  useEffect(() => {
    if (!jobs) return;
    const current = known.current;
    const previous = current && current.societyId === societyId ? current.statuses : null;
    known.current = { societyId, statuses: new Map(jobs.map((job) => [job._id, job.status])) };
    if (!previous) return;
    const finished = jobs.some((job) => job.status !== "running" && previous.get(job._id) !== job.status && job.changed > 0);
    if (finished) notifyTransactionsReloaded(societyId);
  }, [jobs, societyId]);
}
