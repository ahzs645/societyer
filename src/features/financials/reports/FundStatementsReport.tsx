import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Landmark } from "lucide-react";
import { ReportTable, type ReportColumn, type ReportRow } from "../../../components/ReportTable";
import { EmptyState } from "../../../components/ui";
import { Segmented } from "../../../components/primitives";
import { Select } from "../../../components/Select";
import { formatDate, formatDateTime } from "../../../lib/format";
import { buildFundStatement, type FundColumnMode, type FundStatement, type FundStatementKind } from "../../../../shared/fundStatements";
import type { BooksReportRow } from "../../../../shared/booksReports";
import { ReportControl } from "../components/FinanceReportControls";
import { useCompleteBooks } from "./useCompleteBooks";
import { ReportDrilldown, type DrillTarget } from "./ReportDrilldown";
import { BASIS_LABELS } from "./reportFilters";
import { REPORT_PRESETS, formatPeriodRange, rangeProblem } from "./reportPeriods";
import { BasisControl, PeriodControl, ReportOptions, ReportToolbar } from "./ReportToolbar";
import { useIsMobile } from "../../../lib/useIsMobile";
import { InterfundTransfersCard } from "./InterfundTransfersCard";
import type { ReportState, ReportStateActions } from "./useReportState";
import type { ReportContext } from "./types";

type Meta = { drill?: BooksReportRow["drill"] };

const STATEMENTS: Array<{ value: FundStatementKind; label: string }> = [
  { value: "operations", label: "Statement of operations" },
  { value: "position", label: "Statement of financial position" },
  { value: "changes", label: "Changes in net assets" },
  { value: "functional", label: "Expenses by function" },
];
const MODES: Array<{ id: FundColumnMode; label: string }> = [
  { id: "class", label: "Kinds of fund" },
  { id: "fund", label: "Each fund" },
];
const isStatement = (value: unknown): value is FundStatementKind => STATEMENTS.some((option) => option.value === value);

function toRows(rows: BooksReportRow[]): ReportRow<Meta>[] {
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    label: row.label,
    title: row.title,
    code: row.code,
    values: row.values,
    note: row.note,
    calculated: row.calculated,
    favourable: row.favourable,
    drilldown: row.drill ? row.drilldown : false,
    meta: { drill: row.drill },
    children: row.children ? toRows(row.children) : undefined,
  }));
}

function toColumns(statement: FundStatement): ReportColumn[] {
  return [
    ...statement.columns.map((column) => ({ id: column.id, label: column.label, title: column.title })),
    { id: statement.totalColumn, label: "Total", title: "All funds", emphasis: true },
  ];
}

/**
 * Statements by fund (/app/financials/reports/funds): operations, financial
 * position and changes in net assets with a column per kind of fund (or per
 * fund) and a total, expenses by function, and the transfers between funds.
 */
export function FundStatementsReport({ context, state, actions }: { context: ReportContext; state: ReportState; actions: ReportStateActions }) {
  const [params, setParams] = useSearchParams();
  const kind: FundStatementKind = isStatement(params.get("statement")) ? (params.get("statement") as FundStatementKind) : "operations";
  const mode: FundColumnMode = params.get("columns") === "fund" ? "fund" : "class";
  const isMobile = useIsMobile();
  const setParam = (key: string, value: string | null) => setParams((current) => {
    const next = new URLSearchParams(current);
    if (value) next.set(key, value);
    else next.delete(key);
    return next;
  }, { replace: true });
  const complete = useCompleteBooks(context.societyId);
  const problem = rangeProblem(state.range);
  const statement = useMemo(() => complete.books && !problem ? buildFundStatement(kind, {
    accounts: complete.books.accounts,
    entries: complete.books.entries,
    lines: complete.books.lines,
    funds: context.funds,
    mode,
    from: state.range.from,
    to: state.range.to,
    basis: state.basis,
    currency: state.currency,
  }) : undefined, [complete.books, problem, kind, context.funds, mode, state.range.from, state.range.to, state.basis, state.currency]);
  const [drill, setDrill] = useState<DrillTarget | null>(null);
  const [drillFilter, setDrillFilter] = useState("all");
  const columns = useMemo(() => (statement ? toColumns(statement) : []), [statement]);
  const rows = useMemo(() => (statement ? toRows(statement.rows) : []), [statement]);
  const currency = statement?.currency ?? state.currency ?? "CAD";
  const title = STATEMENTS.find((option) => option.value === kind)?.label ?? "By fund";
  const rangeText = kind === "position" ? `As at ${formatDate(state.range.to)}` : formatPeriodRange(state.range.from, state.range.to);
  // A fund column drills into that fund's lines; the total into every line. Kinds of fund group several funds, so they don't drill.
  const drillFund = (columnId: string) => (columnId === statement?.totalColumn ? "all" : columnId.startsWith("fund:") ? columnId.slice(5) : null);
  const openDrill = (row: ReportRow<Meta>, column: ReportColumn) => {
    const target = row.meta?.drill;
    const fund = drillFund(column.id);
    if (!target || !fund || kind === "changes") return;
    setDrill({
      accountIds: target.accountIds,
      scope: target.scope,
      from: target.scope === "balance" ? undefined : state.range.from,
      to: state.range.to,
      title: `${row.code ? `${row.code} · ` : ""}${row.title ?? String(row.label)}`,
      columnLabel: String(column.label),
      totalCents: row.values?.[column.id] ?? null,
    });
    setDrillFilter(fund);
  };

  const secondary = (
    <>
      {kind !== "functional" && (
        <div className="books-report-toolbar__group" role="group" aria-label="Columns">
          <Segmented<FundColumnMode> value={mode} onChange={(next) => setParam("columns", next === "class" ? null : next)} items={MODES} />
        </div>
      )}
      <BasisControl basis={state.basis} defaultBasis={state.defaultBasis} onChange={actions.setBasis} />
    </>
  );

  return (
    <section className="books-report fund-report" aria-label="Statements by fund">
      <ReportToolbar label="Statement">
        <ReportControl label="Statement">
          <Select<FundStatementKind> size="sm" value={kind} onChange={(next) => setParam("statement", next === "operations" ? null : next)} options={STATEMENTS} aria-label="Statement" />
        </ReportControl>
        <PeriodControl presets={REPORT_PRESETS} preset={state.preset} range={state.range} onPreset={actions.setPreset} onRange={actions.setRange} />
        {!isMobile && secondary}
      </ReportToolbar>
      <ReportOptions active={(state.basis === state.defaultBasis ? 0 : 1) + (kind !== "functional" && mode !== "class" ? 1 : 0)}>
      {isMobile && <ReportToolbar label="Columns and basis">{secondary}</ReportToolbar>}
      <div className="financials-snapshot books-report__note" role="status">
        <span className="financials-snapshot__text">
          {complete.books
            ? <>Complete source snapshot loaded at {formatDateTime(complete.books.loadedAtISO)}.<span className="finance-label-wide"> Refresh after posting entries.</span></>
            : `Loading complete ledger: ${complete.progress.toLocaleString()} records…`}
        </span>
        <button className="btn btn--sm" onClick={complete.refresh}><span>Refresh<span className="finance-label-wide"> report</span></span></button>
      </div>
      </ReportOptions>
      {complete.error && <p className="field__error" role="alert">{complete.error}</p>}
      {problem ? (
        <p className="books-report__note books-report__note--warn" role="alert">{problem}</p>
      ) : statement && statement.postedLineCount === 0 ? (
        <EmptyState
          icon={<Landmark size={20} />}
          title="Nothing posted yet"
          description="Statements by fund are built from posted journal entries. Tag lines with a fund to see them in its column."
          action={<Link className="btn btn--sm" to="/app/financials/accounting">Open the workbench</Link>}
        />
      ) : (
        <>
          {statement?.warnings.map((warning) => <p key={warning} className="books-report__note books-report__note--warn" role="alert">{warning}</p>)}
          <p className="books-report__note">
            {kind === "functional"
              ? "Expenses by program, administration and fundraising. A program named Administration or Fundraising counts as that function."
              : "Lines without a fund are unrestricted. A fund's kind (internally restricted, externally restricted or endowment) is set in the fund register on the workbench."}
          </p>
          <ReportTable<Meta>
            key={`${kind}:${mode}`}
            ariaLabel={title}
            columns={columns}
            rows={rows}
            currency={currency}
            loading={statement === undefined}
            onDrilldown={openDrill}
            drillColumn={statement?.totalColumn}
            maxHeight="none"
            empty="Nothing to report for this range."
            download={context.canExport ? {
              fileName: `${title} ${state.range.from} to ${state.range.to}`,
              sheetName: title.slice(0, 30),
              title: [context.societyName, title, `${BASIS_LABELS[state.basis]} basis · ${currency}`, rangeText],
            } : undefined}
          />
        </>
      )}
      <InterfundTransfersCard context={context} />
      <ReportDrilldown
        books={complete.books}
        context={context}
        target={drill}
        basis={state.basis}
        filter={drillFilter === "all" ? undefined : { fund: drillFilter }}
        filterText={drillFilter === "all" ? null : `Fund: ${drillFilter === "unrestricted" ? "Unrestricted" : context.fundNames.get(drillFilter) ?? "Fund"}`}
        currency={currency}
        onClose={() => setDrill(null)}
      />
    </section>
  );
}
