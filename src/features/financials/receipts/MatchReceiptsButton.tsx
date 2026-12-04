import { useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { Inbox } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { UnmatchedReceiptCount } from "./types";

/**
 * "Match receipts" on the Transactions tab: opens the receipt inbox, with the
 * number of receipts waiting to be matched.
 */
export function MatchReceiptsButton({ societyId }: { societyId: string }) {
  // A bounded count (at most 100 receipts read), not the whole inbox.
  const inbox = useQuery(api.receiptInbox.unmatchedCount, { societyId }) as UnmatchedReceiptCount | undefined;
  const waiting = inbox?.count ?? 0;
  const label = inbox?.more ? "99+" : String(waiting);
  return (
    <div className="match-receipts-entry">
      <Link className="btn btn--sm" to="/app/financials/receipt-inbox">
        <Inbox size={12} aria-hidden="true" /> Match receipts
        {waiting > 0 && <span className="match-receipts-entry__count" aria-label={`${label} waiting`}>{label}</span>}
      </Link>
    </div>
  );
}
