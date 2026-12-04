import { useEffect } from "react";
import { useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Field } from "../../../components/ui";
import { formatDate } from "../../../lib/format";
import type { ReadinessItem } from "../../../../shared/closeReadiness";

type Readiness = { items: ReadinessItem[]; warningCount: number };

/**
 * Ready to close? Each bank or card account's reconciliation through the
 * close date, bank lines not categorized, and draft journal entries, bills and
 * invoices dated in the period, each with a link to where it is fixed.
 * Closing past a warning needs a reason, kept in the books change log.
 * Mount it in any close or lock confirmation (fiscal periods, Books settings).
 */
export function CloseReadinessList({
  societyId,
  startDate,
  endDate,
  reason,
  onReasonChange,
  onWarningsChange,
}: {
  societyId: string;
  /** First day of the period being closed; leave out to check everything up to `endDate`. */
  startDate?: string;
  endDate: string;
  reason: string;
  onReasonChange: (reason: string) => void;
  /** Warning count once loaded (undefined while loading), so the confirm button can wait for a reason. */
  onWarningsChange?: (count: number | undefined) => void;
}) {
  const readiness = useQuery(api.reconciliation.closeReadiness, { societyId: societyId as Id<"societies">, startDate, endDate }) as Readiness | undefined;
  const warningCount = readiness?.warningCount;
  useEffect(() => onWarningsChange?.(warningCount), [warningCount, onWarningsChange]);

  return (
    <section className="close-readiness" aria-label={`Ready to close through ${formatDate(endDate)}`}>
      <h3 className="recon-report__subtitle">Ready to close through {formatDate(endDate)}?</h3>
      {readiness === undefined ? (
        <p className="muted" role="status">Checking reconciliations, bank lines and drafts…</p>
      ) : (
        <>
          <ul className="close-readiness__list">
            {readiness.items.map((item) => (
              <li key={item.key} className={`close-readiness__item ${item.status === "ok" ? "is-ok" : "is-warn"}`}>
                <span className="close-readiness__icon" aria-hidden="true">
                  {item.status === "ok" ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
                </span>
                <span className="close-readiness__text">
                  <span className="sr-only">{item.status === "ok" ? "Done: " : "Needs attention: "}</span>
                  {item.label}
                  {item.detail && <span className="close-readiness__detail">{item.detail}</span>}
                  {item.href && (
                    <Link className="close-readiness__link" to={item.href}>{item.linkLabel ?? "Open"}</Link>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {readiness.warningCount > 0 ? (
            <Field
              label="Reason to close anyway"
              required
              hint="Kept in the books change log with the items above."
            >
              <textarea
                className="input"
                rows={2}
                value={reason}
                onChange={(event) => onReasonChange(event.target.value)}
                placeholder="For example: the card statement hasn't arrived; reconcile it next month."
              />
            </Field>
          ) : (
            <p className="muted">Everything is in order for this close.</p>
          )}
        </>
      )}
    </section>
  );
}
