import { useMemo } from "react";
import { Link } from "react-router-dom";
import { InfoPopover } from "../../../components/InfoPopover";
import { Money } from "../../../components/Money";
import { useIsMobile } from "../../../lib/useIsMobile";
import { formatDate } from "../../../lib/format";
import { largestBudgetDifferences } from "../../../../shared/boardReport";
import type { AccountingBasis } from "../../../../shared/booksReports";
import type { FiscalYearWindow } from "../insights/ledgerYear";
import { useBudgetVsActualReport } from "../reports/useStoredReports";

const RANGE = "ytd";
const NO_NAMES = {};

/**
 * Budget against actual for one fiscal year, in one compact card: revenue and
 * expenses so far against the budget for the same months (each line's
 * monthly phasing), the year's full budget, and the lines furthest from
 * their budget. The figures are the Reports page's budget against actual
 * (shared/budgetVsActual.ts) on the books' basis, through the same hook
 * (the stored totals, or the books snapshot), so the two always agree.
 * Budgets are added and changed on the Budgets page.
 */
export function BudgetSummaryCard({ societyId, year, today, basis, currency, fiscalYearEnd }: {
  societyId: string;
  year: FiscalYearWindow | undefined;
  today: string;
  basis: AccountingBasis;
  currency: string;
  fiscalYearEnd: string | null | undefined;
}) {
  const isMobile = useIsMobile();
  const end = year ? (today < year.end && today >= year.start ? today : year.end) : "";
  const ranges = useMemo(() => (year ? [{ id: RANGE, label: `FY ${year.label} to date`, start: year.start, end }] : []), [year, end]);
  const annual = useMemo(() => (year ? { start: year.start, end: year.end, label: `FY ${year.label}` } : null), [year]);
  const { report } = useBudgetVsActualReport({ societyId, ranges, annual, groupBy: "none", basis, currency, filter: undefined, fiscalYearEnd: fiscalYearEnd ?? null, names: NO_NAMES, enabled: Boolean(year) });
  const largest = useMemo(() => (report ? largestBudgetDifferences(report, RANGE, 4) : []), [report]);
  const total = (id: string, measure: string) => report?.rows.find((row) => row.id === id)?.values?.[`${measure}`] ?? 0;
  const inProgress = Boolean(year && end !== year.end);
  const reportHref = year ? `/app/financials/reports/budget?preset=custom&from=${year.start}&to=${end}` : "/app/financials/reports/budget";
  const title = year ? `Budget against actual · FY ${year.label}` : "Budget against actual";
  const period = year ? `${formatDate(year.start, "MMM d, yyyy")} – ${formatDate(end, "MMM d, yyyy")}${inProgress ? " (to date)" : ""}` : "";

  return (
    <section className="card overview-card budget-summary" aria-labelledby="budget-summary-title" aria-busy={!report || undefined}>
      <div className="card__head">
        <div>
          <h2 className="card__title" id="budget-summary-title">{title}</h2>
          <span className="card__subtitle">{period ? `${period}, from posted entries on the ${basis} basis.` : "From posted entries."}</span>
        </div>
        <InfoPopover label="About budget against actual">
          <p>
            Actual is what is posted to each budgeted account{inProgress ? " so far this year" : ""}. Budget is each line's
            share of the same months, from its monthly spread. A difference is positive when it is good news: revenue above
            budget, or spending under it.
          </p>
          <p>The same figures, with every line, are in Financial reports › Budget vs actual. Budgets are set on the Budgets page.</p>
        </InfoPopover>
      </div>
      <div className="card__body">
        {!report ? (
          <div className="owed-card__loading" role="status" aria-label="Loading the budget">
            {Array.from({ length: 4 }).map((_, index) => <span key={index} className="skeleton skeleton--text" />)}
          </div>
        ) : report.budgetLineCount === 0 ? (
          <div className="overview-card__empty">
            <p className="muted">No budget for FY {year?.label}. A budget lets this card show how the year is going against plan.</p>
            <Link className="btn btn--sm" to="/app/financials/budgets">Set a budget</Link>
          </div>
        ) : (
          <>
            <dl className="budget-summary__totals">
              {(["revenue", "expense"] as const).map((kind) => {
                const id = `subtotal:${kind}`;
                const diff = total(id, `${RANGE}:diff`);
                return (
                  <div key={kind} className="budget-summary__total">
                    <dt>{kind === "revenue" ? "Revenue" : "Expenses"}</dt>
                    <dd>
                      <Money cents={total(id, `${RANGE}:actual`)} currency={report.currency} trimWholeCents />
                      <span className="muted budget-summary__of">of <Money cents={total(id, `${RANGE}:budget`)} currency={report.currency} trimWholeCents />{inProgress ? " budgeted to date" : " budgeted"}</span>
                    </dd>
                    <dd className="budget-summary__diff">
                      <Money cents={diff} currency={report.currency} trimWholeCents signDisplay="exceptZero" tone={diff === 0 ? "auto" : diff > 0 ? "favourable" : "unfavourable"} />
                      <span className="muted"> {diff === 0 ? "on budget" : kind === "revenue" ? (diff > 0 ? "above budget" : "below budget") : diff > 0 ? "under budget" : "over budget"}</span>
                    </dd>
                  </div>
                );
              })}
            </dl>
            {largest.length > 0 && (
              <details className="disclosure" open={!isMobile}>
                <summary className="budget-summary__heading">Largest differences ({largest.length})</summary>
                <ul className="budget-summary__list">
                  {largest.map((row) => (
                    <li key={row.id} className="budget-summary__row">
                      <span className="budget-summary__name">{row.label}</span>
                      <span className="budget-summary__actual muted">
                        <Money cents={row.actualCents} currency={report.currency} trimWholeCents /> of <Money cents={row.budgetCents} currency={report.currency} trimWholeCents />
                      </span>
                      <Money cents={row.differenceCents} currency={report.currency} trimWholeCents signDisplay="exceptZero" tone={row.differenceCents === 0 ? "auto" : row.differenceCents > 0 ? "favourable" : "unfavourable"} />
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <div className="owed-card__foot">
              <Link to="/app/financials/budgets">Budgets</Link>
              <Link to={reportHref}>All budget lines</Link>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
