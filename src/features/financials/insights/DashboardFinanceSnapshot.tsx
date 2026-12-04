import { useMemo, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { Sparkline, addMonths, endOfMonth, formatMonthLong, startOfMonth } from "../../../components/charts";
import { usePermissions } from "../../../hooks/usePermissions";
import { todayDateOnly } from "../../../lib/format";
import { formatMoney } from "../../../lib/money";
import { Money } from "../../../components/Money";
import { balanceLookup, flowTotals, type FinanceTxn } from "./series";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { Skeleton } from "../../../components/ui";
import type { DashboardSnapshot } from "../../../../shared/functions/financeSnapshots";
import { useFinanceSources } from "../reports/useCompleteFinanceSummary";
import { useFinanceInsightsData } from "./useFinanceInsightsData";
import { NeedsYouCompact, useNeedsYou } from "./NeedsYouCard";

/** Months the in / out comparison averages over (whole months before this one). */
const AVERAGE_MONTHS = 3;

/**
 * "−12% vs a usual first 4 days (avg $1,234)": this month so far
 * against the same days of the last three months, so the 4th of the month
 * is not compared with three whole months. Amounts go through <Money>, so
 * "Hide amounts" masks them.
 */
function versusAverage(current: number, average: number, currency: string, day: number): ReactNode {
  if (average <= 0) return null;
  const change = Math.round(((current - average) / average) * 100);
  const span = day === 1 ? "a usual 1st of the month" : `a usual first ${day} days`;
  const avg = <Money cents={average} currency={currency} trimWholeCents />;
  if (change === 0) return <>Same as {span} (avg {avg})</>;
  return <>{change > 0 ? "+" : "−"}{Math.abs(change)}% vs {span} (avg {avg})</>;
}

/**
 * Compact finance snapshot for the dashboard: bank balance, a 12-month
 * month-end sparkline, money in / out this month against the average of the
 * last three months, invoices still owed (and the overdue part), and the
 * first few "Needs you" items. Renders nothing unless the viewer can read
 * financials and there is something to show.
 */
export function DashboardFinanceSnapshot({ society }: { society: { _id: string } }) {
  const { loaded, can } = usePermissions();
  const allowed = loaded && can("financials:read");
  const today = todayDateOnly();
  // The card's numbers from the stored balances and twelve months of bank
  // lines. Until a workspace's stored balances are built and checked, the
  // card reads the shared books snapshot (financeSnapshotStore.ts) instead.
  const stored = useQuery(api.financeSnapshots.dashboard, allowed ? { societyId: society._id, today } : "skip") as DashboardSnapshot | undefined;
  const sources = useFinanceSources(society._id, allowed && stored !== undefined && !stored.available);
  const full = useFinanceInsightsData(sources);
  const data = stored?.available
    ? { loading: false, txns: stored.txns as FinanceTxn[], currentBalance: stored.currentBalance, bankAccountCount: stored.bankAccountCount, currency: stored.currency }
    : { ...full, loading: full.loading || stored === undefined };
  const needsYou = useNeedsYou(society._id);

  const view = useMemo(() => {
    const balanceAt = balanceLookup(data.txns, data.currentBalance);
    const monthStart = startOfMonth(today);
    const months = Array.from({ length: 12 }, (_, i) => addMonths(monthStart, i - 11));
    const values = months.map((m, i) => (i === 11 ? data.currentBalance : balanceAt(endOfMonth(m))));
    const firstKnown = values.findIndex((v) => v != null);
    const thisMonth = flowTotals(data.txns, { start: monthStart, end: today });
    // The same days of each earlier month (to its last day when it is shorter).
    const day = Number(today.slice(8, 10));
    const previous = Array.from({ length: AVERAGE_MONTHS }, (_, i) => {
      const start = addMonths(monthStart, -(i + 1));
      const last = endOfMonth(start);
      const end = `${start.slice(0, 8)}${String(Math.min(day, Number(last.slice(8, 10)))).padStart(2, "0")}`;
      return flowTotals(data.txns, { start, end });
    });
    const average = {
      inflow: Math.round(previous.reduce((sum, row) => sum + row.inflow, 0) / AVERAGE_MONTHS),
      outflow: Math.round(previous.reduce((sum, row) => sum + row.outflow, 0) / AVERAGE_MONTHS),
    };
    const trend = firstKnown >= 0 && firstKnown < 11
      ? `Month-end bank balance from ${formatMonthLong(months[firstKnown])} (${formatMoney(values[firstKnown]!, { currency: data.currency, trimWholeCents: true })}) to today (${formatMoney(data.currentBalance, { currency: data.currency, trimWholeCents: true })})`
      : undefined;
    return { values, thisMonth, average, trend, day };
  }, [data.currency, data.currentBalance, data.txns, today]);

  const receivables = needsYou.result?.receivables;
  const owed = receivables?.outstanding.find((row) => row.currency === data.currency) ?? receivables?.outstanding[0];
  const overdue = receivables?.overdue.find((row) => row.currency === owed?.currency);
  const hasBank = !data.loading && data.bankAccountCount > 0;
  const hasTodos = Boolean(needsYou.lines && needsYou.lines.length > 0);
  if (allowed && data.loading && !hasTodos) {
    // Keeps the card's place while the numbers load, instead of an empty space.
    return (
      <section className="card finance-snapshot" aria-labelledby="finance-snapshot-title" aria-busy="true">
        <div className="card__head">
          <h2 className="card__title" id="finance-snapshot-title">Finances</h2>
        </div>
        <div className="card__body finance-snapshot__body" role="status" aria-label="Loading finances">
          <div className="finance-snapshot__balance">
            <div>
              <Skeleton variant="text" width={88} />
              <Skeleton variant="text" width={140} height={28} />
            </div>
            <Skeleton variant="block" width="100%" height={36} />
          </div>
          <Skeleton variant="line" />
        </div>
      </section>
    );
  }
  if (!allowed || (!hasBank && !hasTodos && !(receivables && receivables.outstandingCount > 0))) return null;

  const inVsAverage = versusAverage(view.thisMonth.inflow, view.average.inflow, data.currency, view.day);
  const outVsAverage = versusAverage(view.thisMonth.outflow, view.average.outflow, data.currency, view.day);

  return (
    <section className="card finance-snapshot" aria-labelledby="finance-snapshot-title">
      <div className="card__head">
        <h2 className="card__title" id="finance-snapshot-title">Finances{hasBank ? ` · ${data.currency}` : ""}</h2>
        <Link to="/app/financials" className="card__subtitle row" style={{ marginLeft: "auto" }}>
          Open financials <ArrowRight size={12} aria-hidden="true" />
        </Link>
      </div>
      <div className="card__body finance-snapshot__body">
        {hasBank && (
          <>
            <div className="finance-snapshot__balance">
              <div>
                <div className="finance-snapshot__label">Bank balance</div>
                <div className="finance-snapshot__value"><Money cents={data.currentBalance} currency={data.currency} trimWholeCents /></div>
              </div>
              <div className="finance-snapshot__spark">
                <Sparkline values={view.values} curve="step" ariaLabel={view.trend} />
              </div>
            </div>
            <dl className="finance-snapshot__flows" aria-label="This month">
              <div className="finance-snapshot__flow">
                <dt><span className="chart-swatch chart-swatch--bar" style={{ "--swatch": "var(--dv-in)" } as React.CSSProperties} aria-hidden="true" />In this month</dt>
                <dd><Money cents={view.thisMonth.inflow} currency={data.currency} trimWholeCents /></dd>
                {inVsAverage && <dd className="finance-snapshot__compare">{inVsAverage}</dd>}
              </div>
              <div className="finance-snapshot__flow">
                <dt><span className="chart-swatch chart-swatch--bar" style={{ "--swatch": "var(--dv-out)" } as React.CSSProperties} aria-hidden="true" />Out this month</dt>
                <dd><Money cents={view.thisMonth.outflow} currency={data.currency} trimWholeCents /></dd>
                {outVsAverage && <dd className="finance-snapshot__compare">{outVsAverage}</dd>}
              </div>
            </dl>
          </>
        )}
        {owed && receivables && receivables.outstandingCount > 0 && (
          <Link className="finance-snapshot__receivables" to={overdue && overdue.cents > 0 ? "/app/invoices?tab=overdue" : "/app/invoices?tab=outstanding"}>
            <span className="finance-snapshot__label">Invoices owed to you</span>
            <span>
              <strong><Money cents={owed.cents} currency={owed.currency} trimWholeCents /></strong>
              {" "}open{receivables.partial ? " (recent invoices)" : ""}
              {overdue && overdue.cents > 0 ? <> · <span className="finance-snapshot__overdue"><Money cents={overdue.cents} currency={overdue.currency} trimWholeCents /> overdue</span></> : null}
            </span>
            <ArrowRight size={12} aria-hidden="true" />
          </Link>
        )}
        <NeedsYouCompact societyId={society._id} />
      </div>
    </section>
  );
}
