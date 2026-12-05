import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Gauge, Loader2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import { Banner, Badge } from "../../../components/ui";
import { formatDate } from "../../../lib/format";
import { isLocalDataRuntime } from "../../../lib/staticRuntime";

type RollupStatus = {
  phase: "none" | "building" | "cleaning" | "verifying" | "ready" | "mismatch" | "failed";
  stage?: string;
  ready: boolean;
  running?: boolean;
  linesScanned?: number;
  linesCounted?: number;
  builtAtISO?: string;
  verifiedAtISO?: string;
  differenceCount?: number;
  stampMismatchCount?: number;
  error?: string;
  stale?: boolean;
  /** The stored cash movements the cash flow statement reads. */
  cashFlow?: "ready" | "missing" | "stale" | "mismatch" | "pending";
  autoBuildAtISO?: string;
};

const PHASE_LABEL: Record<RollupStatus["phase"], { label: string; tone: "success" | "warn" | "danger" | "neutral" | "info" }> = {
  none: { label: "Not built", tone: "neutral" },
  building: { label: "Building", tone: "info" },
  cleaning: { label: "Building", tone: "info" },
  verifying: { label: "Checking", tone: "info" },
  ready: { label: "In use", tone: "success" },
  mismatch: { label: "Not in use", tone: "warn" },
  failed: { label: "Stopped", tone: "danger" },
};

/**
 * Books settings: the stored monthly balances that let reports skip reading
 * every journal line (shared/functions/ledgerRollup.ts). Building them reads
 * the books in the background; reports use them only once a check finds they
 * match the journal exactly, and work as before until then.
 */
export function StoredBalancesSection({ societyId, canWrite }: { societyId: string; canWrite: boolean }) {
  const status = useQuery(api.financeSnapshots.rollupStatus, { societyId }) as RollupStatus | undefined;
  const startBuild = useMutation(api.financeSnapshots.startRollupBuild);
  const startVerify = useMutation(api.financeSnapshots.startRollupVerify);
  const resume = useMutation(api.financeSnapshots.continueRollupBuild);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const resumed = useRef(false);

  // A build that stopped part way (the tab closed, the server restarted) picks up where it was.
  useEffect(() => {
    if (!canWrite || !status?.running || !status.stale || resumed.current) return;
    resumed.current = true;
    void resume({ societyId }).catch(() => undefined);
  }, [canWrite, resume, societyId, status?.running, status?.stale]);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const phase = status?.phase ?? "none";
  const badge = PHASE_LABEL[phase];
  const running = Boolean(status?.running) || busy;
  return (
    <section className="card settings-section books-settings__card" aria-labelledby="stored-balances-title">
      <h2 className="settings-section__title stored-balances__title" id="stored-balances-title">
        <Gauge size={14} aria-hidden="true" /> Faster reports
        {status && <Badge tone={badge.tone}>{badge.label}</Badge>}
      </h2>
      <p className="settings-section__hint">
        Keep a running total for each account and month, and of the money in and out of each cash account, so the statements and the trial
        balance don't add up every journal line each time they open. The totals are checked against the journal before any report uses
        them, and kept up to date as entries change.
      </p>
      {status === undefined ? (
        <p className="muted" role="status">Loading…</p>
      ) : (
        <div className="stored-balances" role="status" aria-live="polite">
          {running && (
            <p className="stored-balances__progress">
              <Loader2 size={12} className="spin" aria-hidden="true" />{" "}
              {phase === "verifying" ? "Checking the totals against the journal" : "Adding up the journal"}
              {status.linesScanned ? `: ${status.linesScanned.toLocaleString("en-CA")} lines so far` : "…"}
            </p>
          )}
          {phase === "ready" && status.verifiedAtISO && (
            <p className="muted">
              {status.autoBuildAtISO ? `Built automatically ${formatDate(status.autoBuildAtISO)}, checked ${formatDate(status.verifiedAtISO)}.` : `Checked ${formatDate(status.verifiedAtISO)}.`} Reports use the stored totals.
            </p>
          )}
          {phase === "ready" && status.cashFlow === "missing" && (
            <Banner tone="info">These totals were built before cash movements were kept, so the cash flow statement still adds up every line. Build again to include it.</Banner>
          )}
          {phase === "ready" && status.cashFlow === "stale" && (
            <Banner tone="info">An account with entries became, or stopped being, a cash or bank account, so the cash flow statement adds up every line until the totals are built again.</Banner>
          )}
          {phase === "ready" && status.cashFlow === "mismatch" && (
            <Banner tone="warn">The stored cash totals didn't match the journal, so the cash flow statement adds up every line. Build them again.</Banner>
          )}
          {phase === "mismatch" && (
            <Banner tone="warn">
              The stored totals didn't match the journal{status.differenceCount ? ` (${status.differenceCount.toLocaleString("en-CA")} differences)` : ""}, so reports add up every line as before. Build them again.
            </Banner>
          )}
          {phase === "failed" && <Banner tone="danger">Building stopped: {status.error ?? "unknown problem"}. Build them again.</Banner>}
          {phase === "none" && <p className="muted">Not built yet. Reports add up every journal line, which gets slower as the books grow. They are built in the background the first time someone who can edit the books opens a finance page.</p>}
        </div>
      )}
      {error && <Banner tone="danger">{error}</Banner>}
      {canWrite && status !== undefined && (
        <div className="stored-balances__actions">
          <button type="button" className="btn btn--sm" disabled={running} onClick={() => void run(() => startBuild({ societyId }))}>
            {phase === "none" ? "Build stored totals" : "Build again"}
          </button>
          {(phase === "ready" || phase === "mismatch") && (
            <button type="button" className="btn btn--ghost btn--sm" disabled={running} onClick={() => void run(() => startVerify({ societyId }))}>
              Check again
            </button>
          )}
          {isLocalDataRuntime() && <span className="muted">On this device the totals are built in one go.</span>}
        </div>
      )}
    </section>
  );
}
