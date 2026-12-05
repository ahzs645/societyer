// The payment list styles (.batch-items) shared with payment batches.
import "../automation/financeWorkflow.css";
import { useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { api } from "@/lib/convexApi";
import { Money } from "@/components/Money";
import { StatusPill } from "@/components/StatusPill";
import { formatDate } from "@/lib/format";
import { AGREEMENT_STAGE_LABEL, AGREEMENT_STAGE_MEANING, agreementStage, padHref, type PadAgreement } from "./types";

/**
 * The vendor drawer's "Pre-authorized debits" section: the vendor's
 * agreements (limit, how often, status) and a link to record one.
 */
export function VendorPadSection({ vendorId, vendorName, today, canWrite }: { vendorId: string; vendorName: string; today: string; canWrite: boolean }) {
  const agreements = useQuery(api.padAgreements.forVendor, { vendorId }) as PadAgreement[] | undefined;
  return (
    <section className="claim-drawer__section" aria-labelledby="vendor-pad">
      <h3 id="vendor-pad" className="claim-drawer__section-title">Pre-authorized debits</h3>
      {agreements === undefined ? (
        <p className="muted">Loading…</p>
      ) : agreements.length ? (
        <ul className="batch-items">
          {agreements.map((row) => {
            const stage = agreementStage(row, today);
            return (
              <li key={row._id} className="batch-items__item">
                <div className="batch-items__head">
                  <span className="batch-items__payee"><Link to={padHref({ tab: "agreements", agreement: row._id })}>Up to <Money cents={row.maxAmountCents} />, {row.frequencyLabel.toLowerCase()}</Link></span>
                  <StatusPill meaning={AGREEMENT_STAGE_MEANING[stage]}>{AGREEMENT_STAGE_LABEL[stage]}</StatusPill>
                </div>
                <div className="batch-items__meta muted"><span>{row.bankAccountName}</span><span>From {formatDate(row.startDate)}{row.endDate ? ` until ${formatDate(row.endDate)}` : ""}</span></div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted">{vendorName} has no pre-authorized debit agreement on file. A debit from them that reads like one is flagged for checking.</p>
      )}
      {canWrite && <Link className="btn btn--sm" to={padHref({ tab: "agreements", new: vendorId })}>Record an agreement</Link>}
    </section>
  );
}
