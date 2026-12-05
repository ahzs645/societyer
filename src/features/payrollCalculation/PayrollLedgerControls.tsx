import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { BookOpen } from "lucide-react";
import { api } from "@/lib/convexApi";
import { Badge, InspectorNote } from "../../components/ui";
import { Money } from "../../components/Money";
import { useToast } from "../../components/Toast";
import { PayrollRunSignoff } from "./PayrollRunSignoff";
import "./payroll-controls.scss";
import { JournalEntryLink } from "../financials/components/JournalNumber";

function errorText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n")[0].replace(/^.*Uncaught Error:\s*/, "").replace(/^\[CONVEX[^\]]*\]\s*/, "");
}

type Readiness = { ready: boolean; cadBooks: boolean; missingCore: string[] };
type LedgerStatus = { runs: Record<string, string>; calculations: Record<string, string>; readiness: Readiness };
type RegisterPosting = {
  canPost: boolean;
  reason: string | null;
  posted: string | null;
  imported: boolean;
  lines: Array<{ role: string; accountName: string; newAccount: boolean; side: "debit" | "credit"; amountCents: number }>;
  risks: Array<{ kind: string; message: string }>;
};

const PAYROLL_ACCOUNTS_HREF = "/app/payroll?setup=1";

function yearOf(payDate: string | undefined) {
  const year = Number(String(payDate ?? "").slice(0, 4));
  return Number.isInteger(year) && year > 2000 ? year : undefined;
}

/**
 * Whether a calculated run in this pay date's year posts to the ledger by
 * default: CAD books and the core payroll accounts chosen. Undefined while loading.
 */
export function usePayrollPostingReadiness(societyId: string, payDate: string | undefined): Readiness | undefined {
  const status = useQuery(api.payroll.ledgerStatus, { societyId, ...(yearOf(payDate) ? { year: yearOf(payDate) } : {}) }) as LedgerStatus | undefined;
  return status?.readiness;
}

/** "Post to the ledger" on finalizing: on by default when the payroll accounts are chosen. */
export function PayrollPostingToggle({
  checked,
  onChange,
  readiness,
  disabled,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  readiness: Readiness | undefined;
  disabled?: boolean;
}) {
  return (
    <div className="payroll-posting">
      <label className="payroll-posting__toggle">
        <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} disabled={disabled || readiness?.cadBooks === false} />
        <span>
          Post this run to the ledger
          <span className="muted"> · wages, employer costs and one payable for each party owed</span>
        </span>
      </label>
      {readiness && !readiness.cadBooks && <p className="muted">Payroll posts only to books kept in Canadian dollars.</p>}
      {readiness?.cadBooks && !readiness.ready && (
        <p className="muted">
          Off by default until the payroll accounts are chosen ({readiness.missingCore.map((name) => name.replace(/^(?!CRA\b)./, (letter) => letter.toLowerCase())).join(", ")} not chosen yet).{" "}
          <Link to={PAYROLL_ACCOUNTS_HREF}>Choose payroll accounts</Link>. If you post anyway, accounts with those names are added to your chart of accounts.
        </p>
      )}
      {!checked && readiness?.cadBooks && (
        <p className="muted">The run won't be in the books until it's posted. You can post it from the finished run later.</p>
      )}
    </div>
  );
}

/**
 * On a finished calculated run: whether it's in the books, and "Post to
 * ledger" when it was finalized without its journal.
 */
export function PayrollCalculationLedgerStatus({
  societyId,
  calculationId,
  status,
  journalEntryIds,
  hasPayments,
  canWrite,
}: {
  societyId: string;
  calculationId: string;
  status: string;
  journalEntryIds?: string[];
  hasPayments: boolean;
  canWrite: boolean;
}) {
  const toast = useToast();
  const postToLedger = useMutation(api.payrollCalculation.postToLedger);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (status !== "finalized" && status !== "reversed") return null;
  const entry = journalEntryIds?.[0];
  if (entry)
    return (
      <p className="payroll-posting__actions">
        <Badge tone="success">In the books</Badge>
        <JournalEntryLink entryId={entry} prefix="Payroll journal" fallback="Open the payroll journal" />
      </p>
    );
  if (status === "reversed") return <p className="muted">This run was reversed before it was posted, so it isn't in the books.</p>;
  const post = async () => {
    setBusy(true);
    setError("");
    try {
      await postToLedger({ societyId, id: calculationId });
      toast.success("Pay run posted", "Its payroll journal is in the books on the pay date.");
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="payroll-posting">
      <InspectorNote tone="warn" title="This run isn't in the books">
        It was finalized without posting, so your ledger doesn't show its wages, employer costs or what's owed to the CRA and others.
        {hasPayments && " Its bank payment was recorded without a journal, so after posting, categorize that bank line to net wages payable."}
      </InspectorNote>
      <div className="payroll-posting__actions">
        <button type="button" className="btn btn--accent" disabled={!canWrite || busy} onClick={() => void post()}>
          <BookOpen size={14} aria-hidden="true" /> {busy ? "Posting…" : "Post to ledger"}
        </button>
      </div>
      {error && <p role="alert" className="payroll-posting__error">{error}</p>}
    </div>
  );
}

/** The register's pay run drawer: sign-off and ledger status for any kind of run. */
export function PayRunLedgerPanel({
  societyId,
  run,
  canWrite,
}: {
  societyId: string;
  run: { _id: string; calculationId?: string; source: string; payDate: string; paidNetCents?: number } | null;
  canWrite: boolean;
}) {
  if (!run) return null;
  return (
    <section className="register-section payroll-posting" aria-label="Sign-off and books">
      <h3 className="register-section__title">Sign-off and books</h3>
      {run.calculationId ? <CalculatedRunLedger societyId={societyId} run={run} calculationId={run.calculationId} canWrite={canWrite} /> : <RegisterRunLedger societyId={societyId} runId={run._id} canWrite={canWrite} />}
    </section>
  );
}

function CalculatedRunLedger({ societyId, run, calculationId, canWrite }: { societyId: string; run: { source: string; paidNetCents?: number }; calculationId: string; canWrite: boolean }) {
  const status = useQuery(api.payroll.ledgerStatus, { societyId }) as LedgerStatus | undefined;
  if (run.source === "native_reversal") return <p className="muted">This reversal undoes a calculated run. Its journal mirrors the original's.</p>;
  return (
    <>
      <PayrollRunSignoff societyId={societyId} calculationId={calculationId} />
      {status === undefined ? (
        <p className="muted" role="status">Checking the books…</p>
      ) : (
        <PayrollCalculationLedgerStatus
          societyId={societyId}
          calculationId={calculationId}
          status="finalized"
          journalEntryIds={status.calculations[calculationId] ? [status.calculations[calculationId]] : []}
          hasPayments={Boolean(run.paidNetCents)}
          canWrite={canWrite}
        />
      )}
      <p><Link to={`/app/payroll/calculator?tab=records&calculation=${encodeURIComponent(calculationId)}`}>Open the payroll calculation</Link></p>
    </>
  );
}

function RegisterRunLedger({ societyId, runId, canWrite }: { societyId: string; runId: string; canWrite: boolean }) {
  const toast = useToast();
  const preview = useQuery(api.payroll.registerRunPosting, { societyId, id: runId }) as RegisterPosting | undefined;
  const postRun = useMutation(api.payroll.postRegisterRun);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (preview === undefined) return <p className="muted" role="status">Checking the books…</p>;
  if (preview.posted)
    return (
      <p className="payroll-posting__actions">
        <Badge tone="success">In the books</Badge>
        <JournalEntryLink entryId={preview.posted} prefix="Payroll journal" fallback="Open the payroll journal" />
      </p>
    );
  const needsConfirmation = preview.risks.length > 0;
  const post = async () => {
    setBusy(true);
    setError("");
    try {
      await postRun({ societyId, id: runId, ...(needsConfirmation ? { confirmNotInBooks: confirmed } : {}) });
      toast.success("Pay run posted", "Its payroll journal is in the books on the pay date.");
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <p>
        <Badge tone="warn">Not in the books</Badge>{" "}
        <span className="muted">
          {preview.imported
            ? "Imported runs are never posted automatically."
            : "Entered runs aren't posted until you post them."}
        </span>
      </p>
      {preview.reason && <InspectorNote tone="warn" title="Can't post yet">{preview.reason}</InspectorNote>}
      {preview.risks.length > 0 && (
        <InspectorNote tone="warn" title="Check it isn't already in the books">
          <ul className="payroll-posting__accounts">
            {preview.risks.map((risk) => <li key={risk.kind}>{risk.message}</li>)}
          </ul>
        </InspectorNote>
      )}
      {preview.lines.length > 0 && (
        <details>
          <summary>What posting records</summary>
          <ul className="payroll-posting__accounts">
            {preview.lines.map((line, index) => (
              <li key={`${line.role}-${index}`}>
                {line.side === "debit" ? "Debit" : "Credit"} {line.accountName}{line.newAccount ? " (new account)" : ""}: <Money cents={line.amountCents} />
              </li>
            ))}
          </ul>
        </details>
      )}
      {needsConfirmation && preview.canPost && (
        <label className="payroll-posting__toggle">
          <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} disabled={!canWrite} />
          <span>I've checked: this run isn't already in the books through its bank payment or imported books.</span>
        </label>
      )}
      <div className="payroll-posting__actions">
        <button type="button" className="btn btn--accent" disabled={!canWrite || busy || !preview.canPost || (needsConfirmation && !confirmed)} onClick={() => void post()}>
          <BookOpen size={14} aria-hidden="true" /> {busy ? "Posting…" : "Post to ledger"}
        </button>
      </div>
      {error && <p role="alert" className="payroll-posting__error">{error}</p>}
    </>
  );
}
