import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "convex/react";
import { AlertTriangle, BookOpen, FileSpreadsheet, Printer, RefreshCw } from "lucide-react";
import { api } from "@/lib/convexApi";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Money } from "../../../components/Money";
import { ReportTable, type ReportColumn, type ReportRow } from "../../../components/ReportTable";
import { useToast } from "../../../components/Toast";
import { EmptyState } from "../../../components/ui";
import { formatDate, formatDateTime, pluralize } from "../../../lib/format";
import { useIsMobile } from "../../../lib/useIsMobile";
import { downloadXlsx } from "../../../lib/xlsx";
import {
  COMPARISON_CURRENT,
  COMPARISON_PRIOR,
  buildBooksReport,
  buildComparisonReport,
  singlePeriod,
  type AccountingBasis,
} from "../../../../shared/booksReports";
import { buildBudgetVsActual, type BudgetLineRow } from "../../../../shared/budgetVsActual";
import { buildAgingReport } from "../../../../shared/agingReport";
import { cashPositionByAccount, claimsByPerson, fundMovement, notableEntries, type ClaimForReport } from "../../../../shared/boardReport";
import type { LedgerChangeView } from "../../../../shared/functions/ledgerChanges";
import { useNeedsYou } from "../insights/NeedsYouCard";
import { budgetTableColumns, budgetTableRows } from "../reports/budgetReportTable";
import { ReportDrilldown, type DrillTarget } from "../reports/ReportDrilldown";
import { ReportPdfDownload } from "../reports/ReportPdfDownload";
import { BASIS_LABELS } from "../reports/reportFilters";
import { COMPARE_MODES, REPORT_PRESETS, booksFiscalCalendar, comparisonRange, compareParam, formatPeriodRange, rangeProblem, readCompareMode, shownRange, type CompareMode } from "../reports/reportPeriods";
import { ComparisonControl, PeriodControl, ReportToolbar } from "../reports/ReportToolbar";
import { useCompleteBooks } from "../reports/useCompleteBooks";
import { useCompleteDocuments } from "../reports/useCompleteDocuments";
import { useReportState } from "../reports/useReportState";
import type { BooksSettingsView, FundOption, ReportContext } from "../reports/types";
import { useFinanceTags } from "../transactions/useFinanceTags";
import { BoardReportPrintProvider, BoardReportSection } from "./BoardReportSection";
import { boardReportPdf, boardReportWorkbook, type NotableItem } from "./boardReportExport";
import { agingTable, cashTable, claimsTable, forPhone, fundTable, fundingMixTable, grantTable, statementTable, type BoardTable, type DrillMeta, type FundingRollup, type GrantRow } from "./boardReportTables";
import { FundingRegisters } from "./FundingRegisters";

const FALLBACK_SETTINGS: BooksSettingsView = { accountingBasis: "accrual", fiscalStartMonth: 1, firstEntryDate: null };

type Society = { _id: Id<"societies">; name: string; fiscalYearEnd?: string | null };
type ChangeLogPage = { rows: LedgerChangeView[]; nextCursor: string | null };

/** The line under a section's title in the downloads. */
const periodNote = (text: string) => [`${text}.`];

/**
 * The board's compare choice. The board report compares with the previous
 * period unless told otherwise, so "No comparison" is written to the URL as
 * `compare=none` (the Reports page has no comparison by default).
 */
function useBoardCompare(): [CompareMode, (mode: CompareMode) => void] {
  const [params, setParams] = useSearchParams();
  const raw = params.get("compare");
  const mode: CompareMode = raw === null ? "previous-period" : raw === "none" ? "none" : readCompareMode(raw);
  const set = (next: CompareMode) => setParams((current) => {
    const out = new URLSearchParams(current);
    if (next === "previous-period") out.delete("compare");
    else out.set("compare", compareParam(next) ?? "none");
    return out;
  }, { replace: true });
  return [mode, set];
}

function Loading({ label }: { label: string }) {
  return <div className="board-section__loading" role="status" aria-label={label}>{Array.from({ length: 4 }).map((_, index) => <span key={index} className="skeleton skeleton--text" />)}</div>;
}

function BoardTableView({ table, loading, empty, onDrilldown, defaultCollapsed }: {
  table: BoardTable | undefined;
  loading: boolean;
  empty: string;
  onDrilldown?: (row: ReportRow<DrillMeta>, column: ReportColumn, table: BoardTable) => void;
  defaultCollapsed?: boolean;
}) {
  const isMobile = useIsMobile();
  if (!table) return loading ? <Loading label="Loading" /> : <p className="muted">{empty}</p>;
  return (
    <ReportTable<DrillMeta>
      ariaLabel={table.title}
      labelHeader={table.labelHeader}
      columns={forPhone(table, isMobile)}
      rows={table.rows}
      currency={table.currency}
      comparison={table.comparison}
      onDrilldown={onDrilldown ? (row, column) => onDrilldown(row, column, table) : undefined}
      maxHeight="none"
      defaultCollapsed={defaultCollapsed}
      empty={empty}
    />
  );
}

/**
 * Financials › Board report: what a treasurer takes to a meeting, for one
 * period chosen with the reports' period control. The statement of
 * operations beside the previous period (or the same period last year), the
 * budget against actual, the balance sheet, cash by account, the movement in
 * each fund and restricted grants, what is owed to and by the organization,
 * expense claims by person, notable items and the funding registers. Every
 * statement comes from the shared report builders the Reports page uses, over
 * the same complete ledger snapshot; nothing loads until this view is open.
 * One branded PDF, one Excel workbook and a print layout carry it all.
 */
export function BoardReportView({ society, isSociety, today }: { society: Society; isSociety: boolean; today: string }) {
  return (
    <BoardReportPrintProvider>
      <BoardReportBody society={society} societyId={society._id} isSociety={isSociety} today={today} />
    </BoardReportPrintProvider>
  );
}

function BoardReportBody({ society, societyId, isSociety, today }: { society: Society; societyId: Id<"societies">; isSociety: boolean; today: string }) {
  const { canWrite, canExport } = useFinancePermissions();
  const toast = useToast();
  const settings = useQuery(api.accounting.booksSettings, { societyId }) as BooksSettingsView | undefined;
  const funds = useQuery(api.accounting.fundRestrictions, { societyId }) as FundOption[] | undefined;
  const tags = useFinanceTags(societyId);
  const loadedSettings = settings ?? FALLBACK_SETTINGS;
  const fiscal = useMemo(() => booksFiscalCalendar(loadedSettings), [loadedSettings]);
  const [state, actions] = useReportState("statement", fiscal, loadedSettings.accountingBasis, today);
  const [compare, setCompare] = useBoardCompare();
  const basis: AccountingBasis = loadedSettings.accountingBasis;
  const problem = rangeProblem(state.range);
  const shown = useMemo(() => shownRange(state.range, state.today), [state.range, state.today]);
  const prior = useMemo(() => (compare === "none" || problem ? null : comparisonRange(state.range, compare, state.today)), [compare, problem, state.range, state.today]);
  const periodText = formatPeriodRange(shown.from, shown.to);
  const priorText = prior ? formatPeriodRange(prior.from, prior.to) : null;
  const basisText = `${BASIS_LABELS[basis]} basis`;

  const complete = useCompleteBooks(societyId);
  const receivables = useCompleteDocuments(societyId, "receivable");
  const payables = useCompleteDocuments(societyId, "payable");
  const claims = useQuery(api.expenseReports.list, { societyId }) as ClaimForReport[] | undefined;
  const grants = useQuery(api.treasury.restrictedFunds, { societyId }) as GrantRow[] | undefined;
  // The funding section's own subscription (Convex shares it), here for the downloads.
  const funding = useQuery(api.fundingSources.rollup, problem ? "skip" : { societyId, from: shown.from, to: shown.to }) as FundingRollup | undefined;
  const changes = useQuery(api.ledgerChanges.log, problem ? "skip" : { societyId, from: shown.from, to: shown.to, afterCloseOnly: true, pageSize: 10 }) as ChangeLogPage | undefined;
  const needsYou = useNeedsYou(societyId);
  const [drill, setDrill] = useState<DrillTarget | null>(null);

  const books = complete.books;
  const ledger = useMemo(() => (books ? { accounts: books.accounts, entries: books.entries, lines: books.lines, basis, currency: state.currency ?? undefined } : null), [books, basis, state.currency]);
  const currency = useMemo(() => (ledger ? buildBooksReport("operations", { ...ledger, periods: [] }).currency : state.currency ?? "CAD"), [ledger, state.currency]);

  const operations = useMemo(() => {
    if (!ledger || problem) return undefined;
    const report = prior
      ? buildComparisonReport("operations", ledger, singlePeriod(COMPARISON_CURRENT, periodText, shown.from, shown.to), singlePeriod(COMPARISON_PRIOR, priorText ?? "", prior.from, prior.to))
      : buildBooksReport("operations", { ...ledger, periods: [singlePeriod(COMPARISON_CURRENT, periodText, shown.from, shown.to)] });
    return { report, table: statementTable("operations", "Statement of operations", report, periodNote(`${periodText}${priorText ? `, compared with ${priorText}` : ""}; posted entries, ${basisText.toLowerCase()}`), false) };
  }, [ledger, problem, prior, shown.from, shown.to, periodText, priorText, basisText]);

  const balanceSheet = useMemo(() => {
    if (!ledger || problem) return undefined;
    const report = prior
      ? buildComparisonReport("balance_sheet", ledger, singlePeriod(COMPARISON_CURRENT, formatDate(shown.to), shown.from, shown.to), singlePeriod(COMPARISON_PRIOR, formatDate(prior.to), prior.from, prior.to))
      : buildBooksReport("balance_sheet", { ...ledger, periods: [singlePeriod(COMPARISON_CURRENT, formatDate(shown.to), shown.from, shown.to)] });
    return statementTable("balance-sheet", "Balance sheet", report, periodNote(`As at ${formatDate(shown.to)}${prior ? `, compared with ${formatDate(prior.to)}` : ""}; posted entries, ${basisText.toLowerCase()}`), true);
  }, [ledger, problem, prior, shown.from, shown.to, basisText]);

  const budget = useMemo(() => {
    if (!books || !ledger || problem) return undefined;
    const ranges = [{ id: "range", label: periodText, start: shown.from, end: shown.to }];
    const report = buildBudgetVsActual({ ...ledger, budgets: books.budgets as BudgetLineRow[], fiscalYearEnd: settings?.fiscalYearEnd ?? society.fiscalYearEnd ?? null, ranges });
    const columns = budgetTableColumns(report, ranges);
    const table: BoardTable = {
      id: "budget",
      title: "Budget against actual",
      labelHeader: "Account",
      columns,
      phoneColumns: ["range:actual", "range:budget", "range:diff"],
      rows: budgetTableRows(report.rows, report.columns),
      comparison: null,
      currency: report.currency,
      notes: periodNote(`${periodText}; each budget line's share of these months, against posted entries, ${basisText.toLowerCase()}. A difference is positive when it is good news`),
    };
    return { report, table };
  }, [books, ledger, problem, periodText, shown.from, shown.to, settings?.fiscalYearEnd, society.fiscalYearEnd, basisText]);

  const cash = useMemo(() => (ledger && !problem ? cashTable(cashPositionByAccount(ledger, shown.from, shown.to), shown, periodNote(`${periodText}; cash and bank accounts in the books, posted entries`)) : undefined), [ledger, problem, shown, periodText]);
  const fundTableData = useMemo(() => {
    if (!ledger || !funds || problem) return undefined;
    const movement = fundMovement({ ...ledger, funds, from: shown.from, to: shown.to });
    return fundTable(movement.rows, movement.totals, currency, periodNote(`${periodText}; net assets of each fund from posted entries tagged to it, ${basisText.toLowerCase()}`));
  }, [ledger, funds, problem, shown.from, shown.to, currency, periodText, basisText]);
  const grantTableData = useMemo(() => (grants ? grantTable(grants, ["Received and spent since each grant began, from the transactions linked to it (to date, not only this period)."]) : undefined), [grants]);
  const agingAsOf = shown.to;
  const receivablesTable = useMemo(() => (receivables.documents ? agingTable(buildAgingReport(receivables.documents.rows, { kind: "receivable", asOf: agingAsOf, currency }), periodNote(`As of ${formatDate(agingAsOf)}; sent invoices not yet paid, aged by due date`)) : undefined), [receivables.documents, agingAsOf, currency]);
  const payablesTable = useMemo(() => (payables.documents ? agingTable(buildAgingReport(payables.documents.rows, { kind: "payable", asOf: agingAsOf, currency }), periodNote(`As of ${formatDate(agingAsOf)}; approved bills not yet paid, aged by due date`)) : undefined), [payables.documents, agingAsOf, currency]);
  const claimsData = useMemo(() => (claims && !problem ? claimsByPerson(claims, shown.from, shown.to) : undefined), [claims, problem, shown.from, shown.to]);
  const claimsTableData = useMemo(() => (claimsData ? claimsTable(claimsData.rows, claimsData.currencies.includes(currency) ? currency : claimsData.currencies[0] ?? currency, periodNote(`Waiting and approved as of today; paid between ${periodText}`)) : undefined), [claimsData, currency, periodText]);
  const notableEntriesList = useMemo(() => (ledger && !problem ? notableEntries(ledger, shown.from, shown.to) : undefined), [ledger, problem, shown.from, shown.to]);
  const unreconciled = needsYou.result?.counts.accountsUnreconciled;

  const notable = useMemo<NotableItem[]>(() => [
    ...(notableEntriesList ?? []).map((entry) => ({
      key: `entry:${entry.entryId}`,
      date: entry.date,
      title: `Large entry: ${entry.memo || "No memo"}${entry.entryNumber ? ` (${entry.entryNumber})` : ""}`,
      detail: `${entry.timesMedian} times the period's typical entry`,
      amountCents: entry.amountCents,
    })),
    ...(changes?.rows ?? []).map((change) => ({
      key: `change:${change._id}`,
      date: change.atISO.slice(0, 10),
      title: `Changed after the books were closed: ${change.recordLabel ?? change.summary}`,
      detail: [change.actorName, change.reason ?? change.summary].filter(Boolean).join(" · "),
      amountCents: null,
    })),
    ...(unreconciled && unreconciled.count > 0 ? [{
      key: "unreconciled",
      date: "",
      title: `${pluralize(unreconciled.count, "bank account")} with months not reconciled`,
      detail: "As of today",
      amountCents: null,
    }] : []),
  ], [notableEntriesList, changes, unreconciled]);

  const fundingTable = useMemo(() => (funding ? fundingMixTable(funding, periodNote(`${periodText}; from the funding registers, grants, billing and receipts`)) : undefined), [funding, periodText]);
  const tables = [operations?.table, budget?.table, balanceSheet, cash, fundTableData, grantTableData, receivablesTable, payablesTable, claimsTableData, fundingTable].filter((table): table is BoardTable => Boolean(table));
  const allLoaded = Boolean(operations && budget && balanceSheet && cash && fundTableData && grantTableData && receivablesTable && payablesTable && claimsTableData && fundingTable && changes);
  const heading = [society.name, "Board report", periodText, ...(priorText ? [`Compared with ${priorText}`] : []), `${basisText} · ${currency}`];
  const pdf = useMemo(
    () => (allLoaded ? boardReportPdf({ title: "Board report", subtitle: periodText, summary: [...heading.slice(3), "Source: posted journal entries, invoices, bills, expense claims and the funding registers."], tables, notable, currency }) : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allLoaded, periodText, priorText, tables.length, notable, currency, operations, budget, balanceSheet, cash, fundTableData, grantTableData, receivablesTable, payablesTable, claimsTableData, fundingTable],
  );
  const fileName = `Board report ${shown.from} to ${shown.to}`;
  const downloadExcel = async () => {
    try {
      await downloadXlsx(fileName, boardReportWorkbook({ title: "Board report", heading, tables, notable, currency }));
      toast.success("Downloaded", `${fileName}.xlsx`);
    } catch (error: unknown) {
      toast.error("Download failed", error instanceof Error ? error.message : undefined);
    }
  };

  const context = useMemo<ReportContext>(
    () => ({ societyId, societyName: society.name, funds: funds ?? [], fundNames: new Map((funds ?? []).map((fund) => [String(fund._id), fund.name])), tags, canExport }),
    [societyId, society.name, funds, tags, canExport],
  );

  const openDrill = (row: ReportRow<DrillMeta>, column: ReportColumn, table: BoardTable) => {
    const target = row.meta?.drill;
    if (!target) return;
    const title = `${row.code ? `${row.code} · ` : ""}${row.title ?? String(row.label)}`;
    const totalCents = row.values?.[column.id] ?? null;
    if (table.id === "cash") {
      const balance = column.id === "opening" || column.id === "closing";
      const to = column.id === "opening" ? new Date(Date.parse(`${shown.from}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10) : shown.to;
      setDrill({ accountIds: target.accountIds, scope: balance ? "balance" : "period", from: balance ? undefined : shown.from, to, title, columnLabel: String(column.label), totalCents });
      return;
    }
    const period = column.id === COMPARISON_PRIOR && prior ? prior : shown;
    setDrill({ accountIds: target.accountIds, scope: target.scope, from: target.scope === "balance" ? undefined : period.from, to: period.to, title, columnLabel: typeof column.label === "string" ? column.label : period === prior ? priorText ?? "" : periodText, totalCents });
  };

  const opsTotals = operations?.report.rows.find((row) => row.kind === "total")?.values?.[COMPARISON_CURRENT];
  const cashClosing = cash?.rows.find((row) => row.id === "total")?.values?.closing ?? cash?.rows[0]?.values?.closing;
  const owedToUs = receivablesTable?.rows.find((row) => row.id === "total")?.values?.total;
  const owedByUs = payablesTable?.rows.find((row) => row.id === "total")?.values?.total;

  return (
    <div className="board-report">
      <div className="board-report__toolbar">
        <ReportToolbar label="Report period">
          <PeriodControl presets={REPORT_PRESETS} preset={state.preset} range={state.range} onPreset={actions.setPreset} onRange={actions.setRange} />
          <ComparisonControl value={compare} onChange={(value) => setCompare(COMPARE_MODES.includes(value) ? value : "previous-period")} />
        </ReportToolbar>
        <div className="board-report__actions" role="group" aria-label="Download or print the board report">
          {canExport && <ReportPdfDownload societyId={societyId} report={pdf} filename={fileName} label="Download PDF" disabled={!pdf} />}
          {canExport && (
            <button type="button" className="btn btn--sm" disabled={!allLoaded} onClick={() => void downloadExcel()}>
              <FileSpreadsheet size={14} aria-hidden="true" /> Excel
            </button>
          )}
          {/* Printing is a copy of the books, like the downloads: export access, as on the reconciliation report. */}
          {canExport && (
            <button type="button" className="btn btn--sm" onClick={() => window.print()}>
              <Printer size={14} aria-hidden="true" /> Print
            </button>
          )}
        </div>
      </div>
      <div className="board-report__print-head" aria-hidden="true">
        <strong>{society.name}</strong> · Board report · {periodText}{priorText ? ` · compared with ${priorText}` : ""} · {basisText}
      </div>
      <div className="financials-snapshot board-report__status" role="status">
        <span className="financials-snapshot__text">
          {complete.error
            ? <span className="field__error">{complete.error}</span>
            : books
              ? <>Figures from the books as loaded at {formatDateTime(books.loadedAtISO)}.<span className="finance-label-wide"> Refresh after posting or editing entries.</span></>
              : `Loading the books: ${complete.progress.toLocaleString()} records…`}
        </span>
        <button type="button" className="btn btn--sm" onClick={() => { complete.refresh(); receivables.refresh(); payables.refresh(); }}>
          <RefreshCw size={12} aria-hidden="true" /> Refresh
        </button>
      </div>

      {problem ? (
        <p className="books-report__note books-report__note--warn" role="alert">{problem}</p>
      ) : (
        <>
          {operations && operations.report.postedLineCount === 0 && (
            <EmptyState
              icon={<BookOpen size={20} />}
              title="Nothing posted for this period"
              description="The statements come from posted journal entries. Choose another period, or post bank transactions and bills to the books."
              action={<Link className="btn btn--sm" to="/app/financials/journal-entries">Journal entries</Link>}
            />
          )}
          {(operations?.report.warnings ?? []).map((warning) => (
            <p key={warning} className="books-report__note books-report__note--warn" role="alert">{warning}</p>
          ))}

          <BoardReportSection
            id="board-operations"
            title="Statement of operations"
            openOnPhone
            basis={<>{periodText}{priorText ? <> beside {priorText}</> : null} · posted entries, {basisText.toLowerCase()} · {currency}</>}
            summary={opsTotals === undefined ? undefined : <>Excess (deficiency) <Money cents={opsTotals} currency={currency} trimWholeCents signDisplay="exceptZero" /></>}
          >
            <BoardTableView table={operations?.table} loading={!books} empty="Nothing posted in this period." onDrilldown={openDrill} />
          </BoardReportSection>

          <BoardReportSection
            id="board-budget"
            title="Budget against actual"
            basis={<>{periodText} · each budget line's share of these months · {basisText.toLowerCase()}</>}
            summary={budget ? `${pluralize(budget.report.budgetLineCount, "budget line")}` : undefined}
            actions={<Link className="btn btn--sm btn--ghost" to="/app/financials/budgets">Budgets</Link>}
          >
            {budget && budget.report.budgetLineCount === 0 ? (
              <p className="muted">No budget covers {periodText}. <Link to="/app/financials/budgets">Set a budget</Link> to compare it with the books.</p>
            ) : (
              <BoardTableView table={budget?.table} loading={!books} empty="Nothing budgeted or posted in this period." onDrilldown={openDrill} />
            )}
          </BoardReportSection>

          <BoardReportSection
            id="board-balance-sheet"
            title="Balance sheet"
            basis={<>As at {formatDate(shown.to)}{prior ? <> beside {formatDate(prior.to)}</> : null} · posted entries, {basisText.toLowerCase()}</>}
            summary="Assets, liabilities and net assets"
          >
            <BoardTableView table={balanceSheet} loading={!books} empty="Nothing posted by this date." onDrilldown={openDrill} defaultCollapsed />
          </BoardReportSection>

          <BoardReportSection
            id="board-cash"
            title="Cash position by account"
            openOnPhone
            basis={<>{periodText} · cash and bank accounts in the books</>}
            summary={cashClosing === undefined ? undefined : <>At the end <Money cents={cashClosing} currency={currency} trimWholeCents /></>}
            actions={<Link className="btn btn--sm btn--ghost" to="/app/reconciliation">Reconciliation</Link>}
          >
            <BoardTableView table={cash} loading={!books} empty="No cash or bank account has a balance or movement in the books." onDrilldown={openDrill} />
          </BoardReportSection>

          <BoardReportSection
            id="board-funds"
            title="Restricted funds and grants"
            basis={<>{periodText} · net assets by fund from the books; grants to date</>}
            summary={fundTableData ? `${pluralize(fundTableData.rows.filter((row) => row.id !== "total" && row.id !== "unrestricted").length, "restricted fund")} · ${pluralize(grants?.length ?? 0, "restricted grant")}` : undefined}
            actions={<Link className="btn btn--sm btn--ghost" to="/app/financials/reports/funds">Statements by fund</Link>}
          >
            <h3 className="board-section__subhead">Net assets by fund</h3>
            <BoardTableView table={fundTableData} loading={!books || !funds} empty="Nothing is posted to a fund." />
            <h3 className="board-section__subhead">Restricted grants</h3>
            <BoardTableView table={grantTableData} loading={grants === undefined} empty="No awarded or active grant has a restricted purpose." />
            <p className="board-report__note muted">
              Fund net assets count posted entries tagged to each fund; restricted grants count the transactions linked to each grant; restricted bank
              accounts (on the overview) count the balance of accounts flagged as restricted. They measure different things and need not agree.
            </p>
          </BoardReportSection>

          <BoardReportSection
            id="board-owed"
            title="Owed to you and by you"
            basis={<>As of {formatDate(agingAsOf)} · sent invoices and approved bills not yet paid, by how long they are overdue</>}
            summary={owedToUs === undefined && owedByUs === undefined ? undefined : <>Owed to you <Money cents={owedToUs ?? 0} currency={currency} trimWholeCents /> · by you <Money cents={owedByUs ?? 0} currency={currency} trimWholeCents /></>}
            actions={<Link className="btn btn--sm btn--ghost" to="/app/financials/reports/receivables-aging">Aging reports</Link>}
          >
            {(receivables.error || payables.error) && <p className="field__error" role="alert">{receivables.error || payables.error}</p>}
            <h3 className="board-section__subhead">Receivables</h3>
            <BoardTableView table={receivablesTable} loading={!receivables.documents} empty="Nothing is owed to you on sent invoices." />
            <h3 className="board-section__subhead">Payables</h3>
            <BoardTableView table={payablesTable} loading={!payables.documents} empty="You owe nothing on approved bills." />
          </BoardReportSection>

          <BoardReportSection
            id="board-claims"
            title="Expense claims by person"
            basis={<>Waiting for approval and approved as of today · paid {periodText}</>}
            summary={claimsData ? `${pluralize(claimsData.rows.length, "person", "people")} with claims outstanding or paid` : undefined}
            actions={<Link className="btn btn--sm btn--ghost" to="/app/approvals">Claims and approvals</Link>}
          >
            <BoardTableView table={claimsTableData} loading={claims === undefined} empty="No claims are waiting, approved or paid in this period." />
            {claimsData && claimsData.currencies.length > 1 && <p className="board-report__note muted">Claims in {claimsData.currencies.filter((code) => code !== claimsTableData?.currency).join(", ")} are on Claims and approvals.</p>}
          </BoardReportSection>

          <BoardReportSection
            id="board-notable"
            title="Notable items"
            basis={<>{periodText} · large entries, changes to closed periods, reconciliation</>}
            summary={notable.length ? pluralize(notable.length, "item") : "Nothing stood out"}
          >
            {!notableEntriesList || changes === undefined ? <Loading label="Loading notable items" /> : notable.length === 0 ? (
              <p className="muted">Nothing stood out in this period: no entry was much larger than usual, nothing was changed in a closed period and every bank account is reconciled.</p>
            ) : (
              <ul className="board-notable">
                {(notableEntriesList ?? []).map((entry) => (
                  <li key={entry.entryId} className="board-notable__item">
                    <span className="board-notable__date">{formatDate(entry.date)}</span>
                    <span className="board-notable__text">
                      <Link to={`/app/financials/journal-entries?entry=${encodeURIComponent(entry.entryId)}`}>{entry.memo || "Entry with no memo"}</Link>
                      <span className="muted"> · {entry.timesMedian} times the period's typical entry</span>
                    </span>
                    <Money cents={entry.amountCents} currency={currency} trimWholeCents />
                  </li>
                ))}
                {(changes?.rows ?? []).map((change) => (
                  <li key={change._id} className="board-notable__item">
                    <span className="board-notable__date">{formatDate(change.atISO.slice(0, 10))}</span>
                    <span className="board-notable__text">
                      <AlertTriangle size={12} aria-hidden="true" /> <Link to="/app/financials/change-log">Changed after the books were closed: {change.recordLabel ?? change.summary}</Link>
                      <span className="muted"> · {[change.actorName, change.reason].filter(Boolean).join(" · ")}</span>
                    </span>
                    <span />
                  </li>
                ))}
                {changes?.nextCursor && <li className="muted board-notable__more"><Link to="/app/financials/change-log">More changes after close in the change log</Link></li>}
                {unreconciled && unreconciled.count > 0 && (
                  <li className="board-notable__item">
                    <span className="board-notable__date">Today</span>
                    <span className="board-notable__text"><Link to="/app/reconciliation">{pluralize(unreconciled.count, "bank account")} with months not reconciled</Link></span>
                    <span />
                  </li>
                )}
              </ul>
            )}
          </BoardReportSection>

          <FundingRegisters societyId={societyId} societyName={society.name} from={shown.from} to={shown.to} today={state.today} canWrite={canWrite} isSociety={isSociety} basis={periodText} />
        </>
      )}

      <p className="board-report__foot muted">Any amount in a statement, the budget or cash opens the journal lines behind it.</p>
      <ReportDrilldown books={books} context={context} target={drill} basis={basis} filter={undefined} filterText={null} currency={currency} onClose={() => setDrill(null)} />
    </div>
  );
}
