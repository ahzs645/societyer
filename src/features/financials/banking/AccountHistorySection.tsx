import { useMemo } from "react";
import { useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { FileText, Scale } from "lucide-react";
import { api } from "@/lib/convexApi";
import { FlowBarChart, Sparkline } from "../../../components/charts";
import { Badge } from "../../../components/ui";
import { Money } from "../../../components/Money";
import { formatDate, pluralize } from "../../../lib/format";
import { formatMoney } from "../../../lib/money";
import { monthEndBalances, type AccountHistory } from "../../../../shared/functions/financeHome";
import type { BankAccountRow } from "./types";

const PERIOD_STATUS: Record<string, { label: string; tone: "success" | "warn" | "danger" | "neutral" }> = {
  completed: { label: "Reconciled", tone: "success" },
  auto_reconciled: { label: "Reconciled automatically", tone: "success" },
  in_progress: { label: "In progress", tone: "warn" },
  out_of_balance: { label: "Out of balance", tone: "danger" },
};

function monthLabel(month: string, style: "short" | "long" = "short") {
  return formatDate(`${month}-01`, style === "short" ? "MMM" : "MMMM yyyy");
}

/**
 * The account panel's history: the month-end balance over the last year,
 * money in and out each month, the statements imported into the account and
 * its reconciliations (each opening that month on Reconciliation).
 */
export function AccountHistorySection({ account, societyId }: { account: BankAccountRow; societyId: string }) {
  const history = useQuery(api.financeHome.accountHistory, { societyId, accountId: account._id }) as AccountHistory | undefined;
  const view = useMemo(() => {
    if (!history) return null;
    const balances = monthEndBalances(account.balanceCents, history.months);
    const first = balances.find((_, index) => history.months.slice(0, index + 1).some((month) => month.count > 0)) ?? balances[0];
    const thisMonth = history.months[history.months.length - 1];
    return {
      balances,
      first,
      thisMonth,
      active: history.months.some((month) => month.count > 0),
      rows: history.months.map((month) => ({ key: month.month, label: monthLabel(month.month), tooltipLabel: monthLabel(month.month, "long"), inflow: month.inCents, outflow: month.outCents })),
    };
  }, [account.balanceCents, history]);
  const currency = account.currency;
  const money = (cents: number) => formatMoney(cents, { currency, trimWholeCents: true });

  if (history === undefined) {
    return (
      <section className="claim-drawer__section" aria-busy="true" aria-label="Account history">
        <span className="skeleton skeleton--line" style={{ height: 56 }} />
      </section>
    );
  }

  return (
    <>
      {view && view.active && (
        <section className="claim-drawer__section account-history" aria-labelledby="account-history-balance">
          <h3 id="account-history-balance" className="claim-drawer__section-title">Balance over the last year</h3>
          <div className="account-history__balance">
            <Sparkline
              values={view.balances.map((row) => row.balanceCents)}
              curve="step"
              height={56}
              ariaLabel={`Month-end balance from ${monthLabel(view.first.month, "long")} (${money(view.first.balanceCents)}) to today (${money(account.balanceCents)})`}
            />
            <p className="muted account-history__note">
              {monthLabel(view.first.month, "long")}: {money(view.first.balanceCents)} · today: {money(account.balanceCents)}
            </p>
          </div>
          <h3 className="claim-drawer__section-title">Money in and out by month</h3>
          <p className="muted account-history__note">
            This month: <Money cents={view.thisMonth.inCents} currency={currency} tone="in" /> in · <Money cents={-view.thisMonth.outCents} currency={currency} tone="out" /> out
          </p>
          <FlowBarChart rows={view.rows} showNet height={140} ariaLabel={`Money in and out of ${account.name} each month for the last year`} formatValue={(value) => money(value)} />
          {history.truncated && <p className="muted account-history__note">Only the account's most recent lines are counted.</p>}
        </section>
      )}

      <section className="claim-drawer__section" aria-labelledby="account-history-recon">
        <div className="bank-account-detail__section-head">
          <h3 id="account-history-recon" className="claim-drawer__section-title">Statements and reconciliations</h3>
          {!account.mergedInto && (
            <Link className="btn btn--ghost btn--sm" to={`/app/reconciliation?account=${encodeURIComponent(account._id)}`}>Open reconciliation</Link>
          )}
        </div>
        {history.reconciliations.length === 0 && history.statements.length === 0 ? (
          <p className="muted">No statements yet. Import a statement for this account, then reconcile it month by month.</p>
        ) : (
          <ul className="account-history__list">
            {history.reconciliations.map((period) => {
              const status = PERIOD_STATUS[period.status] ?? { label: period.status, tone: "neutral" as const };
              return (
                <li key={period._id}>
                  <Link to={`/app/reconciliation?account=${encodeURIComponent(account._id)}&period=${encodeURIComponent(period._id)}`} className="account-history__row">
                    <Scale size={14} aria-hidden="true" />
                    <span className="account-history__what">
                      <span>{formatDate(period.startDate)} – {formatDate(period.endDate)}</span>
                      <span className="muted">Statement balance {money(period.endingBalanceCents)}{period.completedByName ? ` · by ${period.completedByName}` : ""}</span>
                    </span>
                    <Badge tone={status.tone}>{status.label}</Badge>
                  </Link>
                </li>
              );
            })}
            {history.statements.map((statement) => (
              <li key={statement._id} className="account-history__row account-history__row--static">
                <FileText size={14} aria-hidden="true" />
                <span className="account-history__what">
                  <span>{statement.fileName}</span>
                  <span className="muted">
                    {statement.firstDate && statement.lastDate ? `${formatDate(statement.firstDate)} – ${formatDate(statement.lastDate)} · ` : ""}
                    {pluralize(statement.inserted, "line")} imported {formatDate(statement.createdAtISO)}
                    {typeof statement.statementBalanceCents === "number" ? ` · closing balance ${money(statement.statementBalanceCents)}` : ""}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
