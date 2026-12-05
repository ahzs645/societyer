import { CircleCheck, CircleDashed } from "lucide-react";
import { formatDateTime } from "../../../lib/format";
import { needsStatementReview } from "../../../../shared/transactionAttention";
import { TransactionMatchSection } from "./TransactionMatchSection";
import { TransactionChequeSection } from "../cheques/TransactionChequeSection";
import { TransactionDebitCheck } from "../preauthorizedDebits/TransactionDebitCheck";

/** The record a bank line is matched to, in the panel's words. */
const MATCH_LABELS: Record<string, string> = {
  filing: "a filing",
  receipt: "a receipt",
  payroll: "a payroll run",
  payroll_remittance: "a payroll remittance",
  manual: "the bank statement",
  invoice: "an invoice",
  claim: "an expense claim",
  bill: "a bill payment",
  payment_batch: "a payment batch",
  journal: "an entry in the books",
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

/**
 * The transaction panel's Reconciliation section: whether the line is
 * reconciled and by whom, the records it is matched to (each linked, with
 * Unmatch) and "Match to…" for an unmatched amount (TransactionMatchSection),
 * and the reconciliation note, called out when a statement import flagged
 * the line for review.
 *
 * Linking a deposit to an invoice still marks the line reconciled, as it did
 * before matching from the bank side existed; how matches should interact
 * with statement reconciliation is an open question for that area.
 */
export function ReconciliationSection({ record, societyId }: { record: ReconciliationRecord; societyId: string }) {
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
      {/* What is known about the line itself (a cheque it clears, a debit to check) comes before matching it, so
          a withdrawal that names a cheque or may not be authorized is read first; "Match to…" with its one
          primary button ends the section. */}
      <TransactionChequeSection transactionId={record._id} societyId={societyId} />
      <TransactionDebitCheck transactionId={record._id} societyId={societyId} />
      <TransactionMatchSection transactionId={record._id} societyId={societyId} />
      {record.reconciliationNote && (
        <p className={`transaction-panel__meta${flagged ? " transaction-panel__review-note" : ""}`}>
          {flagged ? <strong>Needs review: </strong> : null}{record.reconciliationNote}
        </p>
      )}
    </section>
  );
}
