import { useMemo } from "react";
import { Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { useSociety } from "../../../hooks/useSociety";
import { Tabs } from "../../../components/primitives";
import { SkeletonRows } from "../../../components/ui";
import { PageHeader, PageLoading, SeedPrompt } from "../../../pages/_helpers";
import type { Id } from "../../../../convex/_generated/dataModel";
import { BooksNav } from "../components/BooksNav";
import { FinanceCreateMenu } from "../components/FinanceCreateMenu";
import { GeneralLedgerReport } from "../reports/GeneralLedgerReport";
import { MultiPeriodReport } from "../reports/MultiPeriodReport";
import { BudgetVsActualReport } from "../reports/BudgetVsActualReport";
import { FundStatementsReport } from "../reports/FundStatementsReport";
import { AgingReport } from "../reports/AgingReport";
import { TrialBalanceTab } from "../reports/TrialBalanceTab";
import { organizationTodayISO } from "../../../lib/dateRanges";
import { REPORT_SLUGS, REPORT_TITLES, isReportSlug, type ReportSlug } from "../reports/reportFilters";
import { useReportState } from "../reports/useReportState";
import { booksFiscalCalendar } from "../reports/reportPeriods";
import { useFinanceTags } from "../transactions/useFinanceTags";
import type { BooksSettingsView, ChartAccountOption, FundOption, ReportContext } from "../reports/types";

const REPORT_TABS = REPORT_SLUGS.map((id) => ({ id, label: REPORT_TITLES[id] }));
const FALLBACK_SETTINGS: BooksSettingsView = { accountingBasis: "accrual", fiscalStartMonth: 1, firstEntryDate: null };

/**
 * Financial reports (/app/financials/reports/:report): the balance sheet,
 * statement of operations and cash flow with a column per period, and the
 * general ledger. Every figure comes from posted journal entries.
 */
export function BooksReportsPage() {
  const society = useSociety();
  const { report } = useParams();
  if (!isReportSlug(report)) return <Navigate to="/app/financials/reports/balance-sheet" replace />;
  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;
  return <BooksReportsView societyId={society._id} societyName={society.name} today={organizationTodayISO(society)} slug={report} />;
}

function BooksReportsView({ societyId, societyName, today, slug }: { societyId: Id<"societies">; societyName: string; today: string; slug: ReportSlug }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { canExport } = useFinancePermissions();
  const settings = useQuery(api.accounting.booksSettings, { societyId }) as BooksSettingsView | undefined;
  const funds = useQuery(api.accounting.fundRestrictions, { societyId }) as FundOption[] | undefined;
  const accounts = useQuery(api.accounting.chartAccounts, slug === "general-ledger" ? { societyId } : "skip") as ChartAccountOption[] | undefined;
  const tags = useFinanceTags(societyId);
  const loadedSettings = settings ?? FALLBACK_SETTINGS;
  // Fiscal years and quarters resolve by date from the fiscal-period records, else the year end (shared/fiscalYearWindow.ts).
  const fiscal = useMemo(() => booksFiscalCalendar(loadedSettings), [loadedSettings]);
  const [state, actions] = useReportState(slug === "general-ledger" ? "ledger" : "statement", fiscal, loadedSettings.accountingBasis, today);

  const context = useMemo<ReportContext>(
    () => ({
      societyId,
      societyName,
      funds: funds ?? [],
      fundNames: new Map((funds ?? []).map((fund) => [String(fund._id), fund.name])),
      tags,
      canExport,
    }),
    [canExport, funds, societyId, societyName, tags],
  );

  const switchReport = (next: ReportSlug) => navigate({ pathname: `/app/financials/reports/${next}`, search: location.search });

  return (
    <div className="page page--wide books-reports">
      <PageHeader
        title="Financial reports"
        description="Statements, trial balance, budget vs actual, statements by fund, the general ledger and what is owed to and by you."
        actions={<FinanceCreateMenu />}
        info={
          <>
            <p>
              Every figure comes from posted journal entries, on the books' accounting basis unless you switch it here.
              Drafts and voided entries are left out.
            </p>
            <p>
              With a program, fund or tag filter, the cash flow shows only the filtered activity. Bank and cash lines carry no
              program, fund or tag, so cash at the start is the whole cash balance and cash at the end is that plus the
              filtered net change.
            </p>
            <p>
              Budget vs actual compares each budget line's monthly spread with what's posted. By fund shows the statements with
              a column for each kind of fund and a total, as not-for-profit standards (ASNPO) present them.
            </p>
            <p>
              The statements can be compared with the previous period or the same period last year, with the change in
              dollars and percent.
            </p>
            <p>
              Receivables and payables aging list unpaid invoices and bills as of a date, by how long they have waited.
            </p>
            <p>Click any amount to see the journal lines or documents behind it. Downloads include the organization name, basis, range and filters.</p>
          </>
        }
      />
      <BooksNav />
      <div className="books-reports__switcher">
        <Tabs<ReportSlug> value={slug} onChange={switchReport} items={REPORT_TABS} ariaLabel="Report" />
      </div>
      {settings === undefined ? (
        <SkeletonRows rows={8} columns={5} />
      ) : slug === "general-ledger" ? (
        accounts === undefined ? <SkeletonRows rows={8} columns={7} /> : <GeneralLedgerReport context={context} accounts={accounts} settings={settings} state={state} actions={actions} />
      ) : slug === "receivables-aging" || slug === "payables-aging" ? (
        <AgingReport key={slug} kind={slug === "payables-aging" ? "payable" : "receivable"} context={context} today={today} />
      ) : slug === "trial-balance" ? (
        <TrialBalanceTab context={context} state={state} actions={actions} />
      ) : slug === "budget" ? (
        <BudgetVsActualReport context={context} settings={settings} state={state} actions={actions} />
      ) : slug === "funds" ? (
        <FundStatementsReport context={context} state={state} actions={actions} />
      ) : (
        <MultiPeriodReport key={slug} slug={slug} context={context} settings={settings} state={state} actions={actions} />
      )}
    </div>
  );
}
