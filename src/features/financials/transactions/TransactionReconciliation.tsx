import { useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { CircleCheck, CircleDashed } from "lucide-react";
import { api } from "@/lib/convexApi";
import { formatDateTime } from "../../../lib/format";
import { needsStatementReview } from "../../../../shared/transactionAttention";
import type { MatchedRecordLink } from "../../../../shared/functions/recordLinks";
import { employeeHref, payRunHref } from "../../businessRegisters/payrollLinks";

/** The record a bank line is matched to, in the panel's words. */
const MATCH_LABELS: Record<string, string> = {
  filing: "a filing",
  receipt: "a receipt",
  payroll: "a payroll run",
  manual: "the bank statement",
  invoice: "an invoice",
  claim: "an expense claim",
  bill: "a bill payment",
};

/** The fields of a transactions-table row the reconciliation section reads. */
export type ReconciliationRecord = {
  _id: string;
  reconciledAtISO?: string;
  reconciledByName?: string;
  matchedKind?: string;
  matchedId?: string;
  reconciliationNote?: string;
};

/** Where a matched record opens. */
function matchedHref(matched: MatchedRecordLink) {
  if (matched.kind === "bill") return `/app/bills?bill=${encodeURIComponent(matched.id)}`;
  if (matched.kind === "payRun") return payRunHref(matched.id);
  return employeeHref(matched.id);
}

/**
 * The transaction panel's Reconciliation section: whether the line is
 * reconciled and by whom, the record it is matched to (a bill or pay run,
 * linked), and the reconciliation note, called out when a statement import
 * flagged the line for review.
 */
export function ReconciliationSection({ record }: { record: ReconciliationRecord }) {
  const linkable = Boolean(record.matchedId && (record.matchedKind === "bill" || record.matchedKind === "payroll"));
  const links = useQuery(api.recordLinks.transactionLinks, linkable ? { id: record._id } : "skip") as { matched: MatchedRecordLink | null } | undefined;
  const matched = links?.matched ?? null;
  const flagged = needsStatementReview(record);
  return (
    <section className="transaction-panel__section" aria-labelledby="txn-panel-recon">
      <h3 className="transaction-panel__heading" id="txn-panel-recon">Reconciliation</h3>
      {record.reconciledAtISO ? (
        <div className="transaction-panel__recon is-matched">
          <CircleCheck size={16} aria-hidden="true" />
          <div>
            <div>Matched to {MATCH_LABELS[record.matchedKind ?? "manual"] ?? "a record"}</div>
            <div className="transaction-panel__meta">
              {formatDateTime(record.reconciledAtISO)}
              {record.reconciledByName ? ` by ${record.reconciledByName}` : ""}
            </div>
          </div>
        </div>
      ) : (
        <div className="transaction-panel__recon">
          <CircleDashed size={16} aria-hidden="true" />
          <div>
            <div>{record.matchedKind && record.matchedKind !== "manual" ? `Matched to ${MATCH_LABELS[record.matchedKind] ?? "a record"}, not reconciled yet` : "Not reconciled yet"}</div>
            <div className="transaction-panel__meta">It is matched when its statement period is reconciled.</div>
          </div>
        </div>
      )}
      {matched && (
        <ul className="record-links">
          <li>
            <span className="muted">{matched.kind === "bill" ? "Bill" : matched.kind === "payRun" ? "Pay run" : "Employee"}</span>
            <Link to={matchedHref(matched)}>{matched.label}</Link>
            {matched.kind === "bill" && matched.imported && <span className="muted">Imported, not posted</span>}
          </li>
        </ul>
      )}
      {record.reconciliationNote && (
        <p className={`transaction-panel__meta${flagged ? " transaction-panel__review-note" : ""}`}>
          {flagged ? <strong>Needs review: </strong> : null}{record.reconciliationNote}
        </p>
      )}
    </section>
  );
}

