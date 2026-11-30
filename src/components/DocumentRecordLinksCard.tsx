import { useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { Link2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import { Money } from "./Money";
import { formatDate } from "../lib/format";
import { employeeHref, payRunHref } from "../features/businessRegisters/payrollLinks";
import type { PayStubLink, ReceiptTransactionLink } from "../../shared/functions/recordLinks";

/** What this document is attached to: the bank lines it is the receipt for, and a pay stub's pay run and employee. */
export function DocumentRecordLinksCard({ documentId }: { documentId: string }) {
  const data = useQuery(api.recordLinks.documentLinks, { id: documentId }) as
    | { transactions: ReceiptTransactionLink[]; moreTransactions: boolean; payStubs: PayStubLink[] }
    | undefined;
  if (!data || (!data.transactions.length && !data.payStubs.length)) return null;
  return (
    <div className="card">
      <div className="card__head">
        <h2 className="card__title"><Link2 size={14} /> Attached to</h2>
        <span className="card__subtitle">The records this document supports</span>
      </div>
      <div className="card__body col" style={{ gap: 12 }}>
        {data.transactions.length > 0 && (
          <ul className="record-links" aria-label="Bank transactions">
            {data.transactions.map((txn) => (
              <li key={txn._id}>
                <span className="muted">Bank transaction</span>
                <Link to={`/app/financials?tab=transactions&transactionId=${encodeURIComponent(txn._id)}`}>{txn.payee}</Link>
                <span className="muted">{[formatDate(txn.date), txn.method].filter(Boolean).join(" · ")}</span>
                <Money cents={txn.amountCents} tone={txn.amountCents > 0 ? "in" : "out"} signDisplay="exceptZero" />
              </li>
            ))}
            {data.moreTransactions && <li className="muted">More bank transactions use this receipt.</li>}
          </ul>
        )}
        {data.payStubs.map((stub) => (
          <ul key={stub._id} className="record-links" aria-label="Pay statement">
            <li>
              <span className="muted">Pay statement</span>
              <span>{stub.provider} · {formatDate(stub.periodStart)} to {formatDate(stub.periodEnd)}, paid {formatDate(stub.payDate)}</span>
              <Money cents={stub.netCents} />
            </li>
            {stub.payRun && <li><span className="muted">Pay run</span><Link to={payRunHref(stub.payRun._id)}>{stub.payRun.label}</Link></li>}
            {stub.employee && <li><span className="muted">Employee</span><Link to={employeeHref(stub.employee._id)}>{stub.employee.name}</Link></li>}
          </ul>
        ))}
      </div>
    </div>
  );
}
