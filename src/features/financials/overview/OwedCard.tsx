import { Link } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { InfoPopover } from "../../../components/InfoPopover";
import { Money } from "../../../components/Money";
import { pluralize } from "../../../lib/format";
import type { NeedsYouAmount, NeedsYouResult } from "../../../../shared/financeNeedsYou";

/** The first currency's amount (the card names any others). */
function first(amounts: readonly NeedsYouAmount[] | undefined) {
  return amounts?.[0];
}

function OwedLine({ label, amount, count, noun, to, tone }: { label: string; amount: NeedsYouAmount | undefined; count: number; noun: string; to: string; tone?: "danger" | "warn" }) {
  return (
    <Link className={`owed-card__line${tone ? ` owed-card__line--${tone}` : ""}`} to={to}>
      <span className="owed-card__label">
        {label}
        <span className="owed-card__count muted">{count > 0 ? pluralize(count, noun) : `No ${noun}s`}</span>
      </span>
      <span className="owed-card__amount">{amount ? <Money cents={amount.cents} currency={amount.currency} trimWholeCents /> : <Money cents={0} trimWholeCents />}</span>
      <ChevronRight size={14} className="owed-card__chevron" aria-hidden="true" />
    </Link>
  );
}

/**
 * What is owed to the organization and what it owes, as of today: sent
 * invoices not yet paid (and the overdue part), approved and scheduled bills
 * not yet paid (and the overdue and due-soon parts). The figures come from
 * the "Needs you" counts, so they cost no extra read. Each line opens the
 * filtered list behind it.
 */
export function OwedCard({ result, loading }: { result: NeedsYouResult | undefined; loading: boolean }) {
  const receivables = result?.receivables;
  const payables = result?.payables;
  const counts = result?.counts;
  const partial = Boolean(receivables?.partial || payables?.partial);
  const otherCurrencies = [...new Set([...(receivables?.outstanding ?? []), ...(payables?.outstanding ?? [])].map((row) => row.currency))].slice(1);
  return (
    <section className="card overview-card owed-card" aria-labelledby="owed-card-title" aria-busy={loading || undefined}>
      <div className="card__head">
        <div>
          <h2 className="card__title" id="owed-card-title">Owed to you and by you</h2>
          <span className="card__subtitle">As of today, from sent invoices and approved bills.</span>
        </div>
        <InfoPopover label="About what is owed">
          <p>
            Owed to you is what is left to pay on invoices you have sent; owed by you is what is left to pay on bills that
            were approved or scheduled. Drafts and bills still waiting for approval are not counted. For the age of each
            amount, see the receivables and payables aging under Financial reports.
          </p>
          {partial && <p>Only the most recent invoices and bills were added up, so the totals may be short.</p>}
        </InfoPopover>
      </div>
      <div className="card__body owed-card__body">
        {loading && !result ? (
          <div className="owed-card__loading" role="status" aria-label="Loading what is owed">
            {Array.from({ length: 4 }).map((_, index) => <span key={index} className="skeleton skeleton--text" />)}
          </div>
        ) : (
          <>
            <div className="owed-card__group" role="group" aria-label="Owed to you">
              <h3 className="owed-card__heading">Owed to you</h3>
              <OwedLine label="Open invoices" amount={first(receivables?.outstanding)} count={receivables?.outstandingCount ?? 0} noun="invoice" to="/app/invoices?tab=outstanding" />
              <OwedLine label="Overdue" amount={first(receivables?.overdue)} count={receivables?.overdueCount ?? 0} noun="invoice" to="/app/invoices?tab=overdue" tone={(receivables?.overdueCount ?? 0) > 0 ? "danger" : undefined} />
            </div>
            <div className="owed-card__group" role="group" aria-label="Owed by you">
              <h3 className="owed-card__heading">Owed by you</h3>
              <OwedLine label="Unpaid bills" amount={first(payables?.outstanding)} count={payables?.outstandingCount ?? 0} noun="bill" to="/app/bills?filter=outstanding" />
              <OwedLine label="Overdue" amount={first(counts?.billsOverdue?.amounts)} count={counts?.billsOverdue?.count ?? 0} noun="bill" to="/app/bills?tab=overdue" tone={(counts?.billsOverdue?.count ?? 0) > 0 ? "danger" : undefined} />
              <OwedLine label="Due in the next 7 days" amount={first(counts?.billsDueSoon?.amounts)} count={counts?.billsDueSoon?.count ?? 0} noun="bill" to="/app/bills?filter=due_soon" tone={(counts?.billsDueSoon?.count ?? 0) > 0 ? "warn" : undefined} />
            </div>
            <div className="owed-card__foot">
              {otherCurrencies.length > 0 && <span className="muted">Amounts in {otherCurrencies.join(", ")} are on the invoices and bills pages.</span>}
              <Link to="/app/financials/reports/receivables-aging">Aging reports</Link>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
