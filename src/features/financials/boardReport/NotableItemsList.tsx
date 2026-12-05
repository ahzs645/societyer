import { Link } from "react-router-dom";
import { AlertTriangle } from "lucide-react";
import { Money } from "../../../components/Money";
import { formatDate, pluralize } from "../../../lib/format";
import type { NotableEntry } from "../../../../shared/boardReport";
import type { LedgerChangeView } from "../../../../shared/functions/ledgerChanges";

/**
 * The board report's notable items: the period's entries much larger than
 * its usual entry (each opens on Journal entries), changes made to closed
 * periods (the change log) and bank accounts behind on reconciliation.
 */
export function NotableItemsList({ entries, changes, moreChanges, unreconciled, currency }: {
  entries: readonly NotableEntry[];
  changes: readonly LedgerChangeView[];
  moreChanges: boolean;
  unreconciled: number;
  currency: string;
}) {
  if (!entries.length && !changes.length && unreconciled === 0) {
    return <p className="muted">Nothing stood out in this period: no entry was much larger than usual, nothing was changed in a closed period and every bank account is reconciled.</p>;
  }
  return (
    <ul className="board-notable">
      {entries.map((entry) => (
        <li key={entry.entryId} className="board-notable__item">
          <span className="board-notable__date">{formatDate(entry.date)}</span>
          <span className="board-notable__text">
            <Link to={`/app/financials/journal-entries?entry=${encodeURIComponent(entry.entryId)}`}>{entry.memo || "Entry with no memo"}</Link>
            <span className="muted"> · {entry.timesMedian} times the period's typical entry</span>
          </span>
          <Money cents={entry.amountCents} currency={currency} trimWholeCents />
        </li>
      ))}
      {changes.map((change) => (
        <li key={change._id} className="board-notable__item">
          <span className="board-notable__date">{formatDate(change.atISO.slice(0, 10))}</span>
          <span className="board-notable__text">
            <AlertTriangle size={12} aria-hidden="true" /> <Link to="/app/financials/change-log">Changed after the books were closed: {change.recordLabel ?? change.summary}</Link>
            <span className="muted"> · {[change.actorName, change.reason].filter(Boolean).join(" · ")}</span>
          </span>
          <span />
        </li>
      ))}
      {moreChanges && <li className="muted board-notable__more"><Link to="/app/financials/change-log">More changes after close in the change log</Link></li>}
      {unreconciled > 0 && (
        <li className="board-notable__item">
          <span className="board-notable__date">Today</span>
          <span className="board-notable__text"><Link to="/app/reconciliation">{pluralize(unreconciled, "bank account")} with months not reconciled</Link></span>
          <span />
        </li>
      )}
    </ul>
  );
}
