import { formatDateTime } from "../../../lib/format";
import type { ReportSource } from "./useStoredReports";
import type { CompleteBooks } from "./useCompleteBooks";

/**
 * The line above a report saying where its figures come from: the stored
 * monthly totals (live: they follow every posting, no refresh needed), or the
 * complete ledger snapshot downloaded to this browser (with its refresh).
 */
export function ReportSourceNote({
  source,
  snapshot,
  refreshing,
  refreshLabel = "complete report",
}: {
  source: ReportSource;
  snapshot: { books?: CompleteBooks; progress: number; refresh: () => void };
  refreshing?: boolean;
  refreshLabel?: string;
}) {
  if (source === "snapshot") {
    return (
      <div className="financials-snapshot books-report__note" role="status">
        <span className="financials-snapshot__text">
          {snapshot.books
            ? <>Complete source snapshot loaded at {formatDateTime(snapshot.books.loadedAtISO)}.<span className="finance-label-wide"> Refresh after posting or editing entries.</span></>
            : `Loading complete ledger: ${snapshot.progress.toLocaleString()} records…`}
        </span>
        <button className="btn btn--sm" onClick={snapshot.refresh}><span>Refresh<span className="finance-label-wide"> {refreshLabel}</span></span></button>
      </div>
    );
  }
  return (
    <div className="financials-snapshot books-report__note" role="status">
      <span className="financials-snapshot__text">
        {source === "pending" || refreshing
          ? "Updating the figures…"
          : <>From the stored monthly totals.<span className="finance-label-wide"> They follow every posting, so the figures are always current.</span></>}
      </span>
    </div>
  );
}
