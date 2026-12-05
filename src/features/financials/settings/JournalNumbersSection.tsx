import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { Hash } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Banner } from "../../../components/ui";
import { pluralize } from "../../../lib/format";
import { RuleJobCard, useRecentRuleJobs, useRuleJob } from "../rules/ruleJobs";

type Status = { highest: string | null; unnumbered: number; unnumberedMore: boolean; outside: number; runningJob: { _id: string; kind: string } | null };

/**
 * Books settings: journal entry numbers (shared/journalNumbers.ts). Every new
 * entry is numbered when it is created; entries from before numbering get
 * theirs here, in date order, by a background job that can be run again
 * safely (shared/functions/journalNumberReports.ts).
 */
export function JournalNumbersSection({ societyId, canWrite }: { societyId: Id<"societies">; canWrite: boolean }) {
  const status = useQuery(api.accounting.journalNumberStatus, { societyId }) as Status | undefined;
  const start = useMutation(api.transactionRules.startJournalNumberBackfill);
  const recent = useRecentRuleJobs(societyId);
  const [startedId, setStartedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const latest = recent?.find((job) => job.kind === "number_entries");
  const job = useRuleJob(startedId ?? latest?._id ?? null);
  const otherJob = status?.runningJob && status.runningJob.kind !== "number_entries" ? status.runningJob : null;

  const run = async () => {
    setBusy(true);
    setError("");
    try {
      const result = (await start({ societyId })) as { job: { _id: string } };
      setStartedId(result.job._id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Numbering didn't start. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const unnumbered = status ? (status.unnumberedMore ? "More than 1,000" : status.unnumbered.toLocaleString("en-CA")) : "";
  const running = job?.status === "running";
  return (
    <section className="card settings-section books-settings__card" aria-labelledby="journal-numbers-title" id="journal-numbers">
      <h2 className="settings-section__title" id="journal-numbers-title">
        <Hash size={14} aria-hidden="true" /> Entry numbers
      </h2>
      <p className="settings-section__hint">
        Each journal entry gets the next number (JE-000001, JE-000002, …) when it is created, and keeps it for good: posting,
        voiding and reversing don't change it. A deleted entry's number isn't used again; the{" "}
        <Link to="/app/financials/journal-entries">gaps report on Journal entries</Link> lists any missing numbers and why.
      </p>
      {status === undefined ? (
        <p className="muted" role="status">Loading…</p>
      ) : (
        <div className="journal-numbers-status" role="status" aria-live="polite">
          {status.unnumbered === 0 ? (
            <p>{status.highest ? <>All entries are numbered, up to <span className="journal-number">{status.highest}</span>.</> : "No journal entries yet. The first one will be JE-000001."}</p>
          ) : (
            <p>
              {unnumbered} older {status.unnumbered === 1 && !status.unnumberedMore ? "entry has" : "entries have"} no number yet.
              Numbering gives each the next number in order of entry date{status.highest ? <>, after <span className="journal-number">{status.highest}</span></> : ""}.
              Nothing else about the entries changes.
            </p>
          )}
          {status.outside > 0 && (
            <p className="muted">
              {pluralize(status.outside, "entry", "entries")} {status.outside === 1 ? "keeps" : "keep"} a number given before numbering began; the gaps report lists {status.outside === 1 ? "it" : "them"}.
            </p>
          )}
        </div>
      )}
      {job && (running || startedId) && <RuleJobCard job={job} onDismiss={running ? undefined : () => setStartedId(null)} />}
      {error && <Banner tone="danger">{error}</Banner>}
      {canWrite && status !== undefined && status.unnumbered > 0 && !running && (
        <div className="journal-numbers-status__actions">
          <button type="button" className="btn btn--accent btn--sm" disabled={busy || Boolean(otherJob)} onClick={() => void run()}>
            {busy ? "Starting…" : "Number existing entries"}
          </button>
          {otherJob && <span className="muted">Another batch job is running. Try again when it finishes.</span>}
        </div>
      )}
    </section>
  );
}
