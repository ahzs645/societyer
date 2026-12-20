import { useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Link, useSearchParams } from "react-router-dom";
import { PiggyBank, Plus, Table2 } from "lucide-react";
import { BudgetGridDrawer } from "../components/BudgetGridDrawer";
import { api } from "@/lib/convexApi";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { useSociety } from "../../../hooks/useSociety";
import { PageHeader, PageLoading, SeedPrompt } from "../../../pages/_helpers";
import { EmptyState } from "../../../components/ui";
import { FIELD_TYPES, RecordListTable, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import { Select } from "../../../components/Select";
import { Money } from "../../../components/Money";
import { useConfirm } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { formatMoney } from "../../../lib/money";
import type { Id } from "../../../../convex/_generated/dataModel";
import { PHASING_LABELS, budgetFiscalYear, budgetFiscalYearLabelFor, budgetMonths, fiscalMonthLabels, isBudgetPhasing } from "../../../../shared/budgetPhasing";
import { BooksNav } from "../components/BooksNav";
import { BudgetLineDrawer } from "../budgets/BudgetLineDrawer";
import type { BudgetAccountOption, BudgetPageData, BudgetPlanLine } from "../budgets/types";
import type { BooksSettingsView, FundOption } from "../reports/types";

type GrantOption = { _id: string; title: string };

const todayISO = () => new Date().toISOString().slice(0, 10);

/**
 * Budgets (/app/financials/budgets): a fiscal year's budget lines, each with
 * an annual amount spread over the months (evenly, by a pattern or month by
 * month) and optionally tied to an account, program, fund or grant. Budget vs
 * actual and the statement of operations read these lines.
 */
export function BudgetsPage() {
  const society = useSociety();
  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;
  return <BudgetsView societyId={society._id} />;
}

function BudgetsView({ societyId }: { societyId: Id<"societies"> }) {
  const { canWrite } = useFinancePermissions();
  const settings = useQuery(api.accounting.booksSettings, { societyId }) as BooksSettingsView | undefined;
  const all = useQuery(api.financialHub.budgets, { societyId }) as BudgetPlanLine[] | undefined;
  const accounts = useQuery(api.accounting.chartAccounts, { societyId }) as BudgetAccountOption[] | undefined;
  const funds = useQuery(api.accounting.fundRestrictions, { societyId }) as FundOption[] | undefined;
  const grants = useQuery(api.grants.list, { societyId }) as GrantOption[] | undefined;
  const removeBudget = useMutation(api.financialHub.removeBudget);
  const confirm = useConfirm();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [editing, setEditing] = useState<{ line: BudgetPlanLine | null } | null>(null);
  const [gridOpen, setGridOpen] = useState(false);

  const fiscalYearEnd = settings?.fiscalYearEnd ?? null;
  const currentYear = budgetFiscalYearLabelFor(todayISO(), fiscalYearEnd);
  const years = useMemo(() => {
    const labels = new Set((all ?? []).map((line) => line.fiscalYear));
    labels.add(currentYear);
    labels.add(String(Number(currentYear) + 1));
    return [...labels].sort((a, b) => b.localeCompare(a));
  }, [all, currentYear]);
  const year = params.get("year") && years.includes(params.get("year") ?? "") ? String(params.get("year")) : currentYear;
  const fy = budgetFiscalYear(year, fiscalYearEnd);
  const lines = useMemo(() => (all ?? []).filter((line) => line.fiscalYear === year).sort((a, b) => a.category.localeCompare(b.category)), [all, year]);

  const accountById = useMemo(() => new Map((accounts ?? []).map((account) => [account._id, account])), [accounts]);
  const fundById = useMemo(() => new Map((funds ?? []).map((fund) => [String(fund._id), fund.name])), [funds]);
  const grantById = useMemo(() => new Map((grants ?? []).map((grant) => [grant._id, grant.title])), [grants]);
  const programs = useMemo(() => [...new Set((all ?? []).map((line) => line.programCode).filter((code): code is string => Boolean(code)))].sort(), [all]);
  const data: BudgetPageData = {
    societyId,
    accounts: accounts ?? [],
    funds: (funds ?? []).filter((fund) => fund.status !== "released").map((fund) => ({ _id: String(fund._id), name: fund.name })),
    grants: grants ?? [],
    programs,
    monthLabels: fy ? fiscalMonthLabels(fy) : Array.from({ length: 12 }, (_, index) => `Month ${index + 1}`),
  };

  const totals = useMemo(() => {
    let income = 0;
    let expense = 0;
    let other = 0;
    for (const line of lines) {
      const type = line.accountId ? accountById.get(line.accountId)?.accountType : undefined;
      if (type === "Income") income += line.plannedCents;
      else if (type === "Expense") expense += line.plannedCents;
      else other += line.plannedCents;
    }
    return { income, expense, other };
  }, [accountById, lines]);

  const remove = async (line: BudgetPlanLine) => {
    const ok = await confirm({
      title: "Delete budget line?",
      message: `${line.category} (${formatMoney(line.plannedCents, { currency: line.currency ?? "CAD" })}) will be removed from the ${year} budget. Posted amounts aren't affected.`,
      confirmLabel: "Delete line",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await removeBudget({ id: line._id as Id<"budgets"> });
      toast.success("Budget line deleted", line.category);
    } catch (error) {
      toast.error("Could not delete the line", error instanceof Error ? error.message : undefined);
    }
  };

  const setYear = (next: string) => setParams((current) => {
    const out = new URLSearchParams(current);
    if (next === currentYear) out.delete("year");
    else out.set("year", next);
    return out;
  }, { replace: true });

  return (
    <div className="page budgets-page">
      <PageHeader
        title="Budgets"
        icon={<PiggyBank size={16} />}
        iconColor="green"
        description="Plan each year by account, program, fund or grant, and how it spreads over the months."
        info={
          <>
            <p>
              Each line has an annual amount. Spread it evenly, by a pattern (for example more in summer), or enter each month.
              Reports use the monthly amounts, so a month or a year to date compares fairly.
            </p>
            <p>
              Tie a line to a ledger account to compare it with what's posted there. Add a program, fund or grant to budget just
              that part of the account.
            </p>
          </>
        }
        actions={
          <>
            {/* The grid editor moved here from the Financials overview's old budget card. */}
            <button className="btn-action" type="button" onClick={() => setGridOpen(true)}>
              <Table2 size={12} aria-hidden="true" /> Edit as grid
            </button>
            <button className="btn-action btn-action--primary" type="button" disabled={!canWrite} onClick={() => setEditing({ line: null })}>
              <Plus size={12} aria-hidden="true" /> New line
            </button>
          </>
        }
      />
      <BudgetGridDrawer open={gridOpen} onClose={() => setGridOpen(false)} societyId={societyId} fiscalYear={year} canWrite={canWrite} />
      <BooksNav />
      <div className="budgets-page__toolbar">
        <label className="budgets-page__year">
          <span>Fiscal year</span>
          <Select size="sm" value={year} onChange={setYear} options={years.map((label) => ({ value: label, label: `FY ${label}` }))} aria-label="Fiscal year" />
        </label>
        {fy && <span className="budgets-page__window">{data.monthLabels[0]} to {data.monthLabels[11]}</span>}
        <Link className="btn btn--sm budgets-page__compare" to={`/app/financials/reports/budget?bmode=ytd`}>Budget vs actual</Link>
      </div>

      {all === undefined ? (
        <div className="card"><div className="card__body"><div className="record-table__loading">{Array.from({ length: 3 }).map((_, i) => <div key={i} className="record-table__loading-row" />)}</div></div></div>
      ) : lines.length === 0 ? (
        <div className="card">
          <div className="card__body">
            <EmptyState
              icon={<PiggyBank size={20} />}
              title={`No budget for FY ${year} yet`}
              description="Add a line for each kind of income or spending you plan, such as grants, rent or program supplies."
              action={<button className="btn btn--accent" type="button" disabled={!canWrite} onClick={() => setEditing({ line: null })}><Plus size={12} aria-hidden="true" /> Add a line</button>}
            />
          </div>
        </div>
      ) : (
        <>
          <dl className="budgets-page__totals">
            <div><dt>Income planned</dt><dd><Money cents={totals.income} currency="CAD" /></dd></div>
            <div><dt>Spending planned</dt><dd><Money cents={totals.expense} currency="CAD" /></dd></div>
            <div><dt>Difference</dt><dd><Money cents={totals.income - totals.expense} currency="CAD" /></dd></div>
            {totals.other !== 0 && <div><dt>Lines without an account</dt><dd><Money cents={totals.other} currency="CAD" /></dd></div>}
          </dl>
          <BudgetLinesTable
            year={year}
            lines={lines}
            chipsFor={(line) => budgetLineChips(line, line.accountId ? accountById.get(line.accountId) : undefined, line.fundRestrictionId ? fundById.get(line.fundRestrictionId) ?? "Fund" : null, line.grantId ? grantById.get(line.grantId) ?? "Grant" : null)}
            monthLabels={data.monthLabels}
            canWrite={canWrite}
            onEdit={(line) => setEditing({ line })}
            onDelete={(line) => void remove(line)}
          />
        </>
      )}
      <BudgetLineDrawer open={editing !== null} line={editing?.line ?? null} fiscalYear={year} data={data} onClose={() => setEditing(null)} />
    </div>
  );
}


/** What a line is tied to: its account, program, fund and grant. */
function budgetLineChips(line: BudgetPlanLine, account: BudgetAccountOption | undefined, fundName: string | null, grantName: string | null): string[] {
  return [
    account ? `${account.code ? `${account.code} ` : ""}${account.name}` : null,
    line.programCode ? `Program: ${line.programCode}` : null,
    fundName ? `Fund: ${fundName}` : null,
    grantName ? `Grant: ${grantName}` : null,
  ].filter((chip): chip is string => Boolean(chip));
}

const BUDGET_LINES_TABLE = staticRecordTable({
  id: "budget-lines",
  nameSingular: "budgetLine",
  namePlural: "budgetLines",
  labelSingular: "Budget line",
  labelPlural: "Budget lines",
  labelIdentifierFieldName: "category",
  fields: [
    { name: "category", label: "Line", fieldType: FIELD_TYPES.TEXT, size: 220 },
    { name: "tiedTo", label: "Tied to", fieldType: FIELD_TYPES.TEXT, size: 300, config: { groupable: false, shrinkToFit: true } },
    { name: "phasing", label: "Spread", fieldType: FIELD_TYPES.TEXT, size: 250 },
    { name: "plannedCents", label: "Planned", fieldType: FIELD_TYPES.CURRENCY, size: 140, config: { isCents: true }, aggregate: "sum" },
  ],
});

type BudgetLineRecord = { _id: string; category: string; tiedTo: string; chips: string[]; phasing: string; plannedCents: number; currency: string; line: BudgetPlanLine };

/** A fiscal year's budget lines on the shared record table: search, sort, a total, and cards on phones. */
function BudgetLinesTable({ year, lines, chipsFor, monthLabels, canWrite, onEdit, onDelete }: {
  year: string;
  lines: BudgetPlanLine[];
  chipsFor: (line: BudgetPlanLine) => string[];
  monthLabels: string[];
  canWrite: boolean;
  onEdit: (line: BudgetPlanLine) => void;
  onDelete: (line: BudgetPlanLine) => void;
}) {
  const records: BudgetLineRecord[] = lines.map((line) => {
    const chips = chipsFor(line);
    return {
      _id: String(line._id),
      category: line.category,
      tiedTo: chips.join(" · "),
      chips,
      phasing: PHASING_LABELS[isBudgetPhasing(line.phasing) ? line.phasing : "even"],
      plannedCents: line.plannedCents,
      currency: line.currency ?? "CAD",
      line,
    };
  });
  const chipList = (record: BudgetLineRecord) => record.chips.length
    ? <span className="budget-lines__meta">{record.chips.map((chip) => <span key={chip} className="budget-lines__chip">{chip}</span>)}</span>
    : <span className="budget-lines__chip budget-lines__chip--muted">No account: matched by name</span>;
  const spread = (record: BudgetLineRecord) => {
    const months = budgetMonths(record.line);
    const peak = Math.max(1, ...months.map((cents) => Math.abs(cents)));
    return (
      <span className="budget-lines__spread">
        <span className="budget-lines__bars" aria-hidden="true">
          {months.map((cents, index) => <span key={index} style={{ height: `${Math.max(6, Math.round((Math.abs(cents) / peak) * 100))}%` }} title={`${monthLabels[index]}: ${formatMoney(cents, { currency: "CAD" })}`} />)}
        </span>
        <span className="budget-lines__phasing">{record.phasing}</span>
      </span>
    );
  };
  return (
    <RecordListTable<BudgetLineRecord>
      table={BUDGET_LINES_TABLE}
      tableId="budget-lines"
      label={`FY ${year} budget lines`}
      icon={<PiggyBank size={14} />}
      records={records}
      onOpen={canWrite ? (record) => onEdit(record.line) : undefined}
      renderCell={({ record, field }) => {
        if (field.name === "tiedTo") return chipList(record);
        if (field.name === "phasing") return spread(record);
        if (field.name === "plannedCents") return <Money cents={record.plannedCents} currency={record.currency} />;
        return undefined;
      }}
      renderRowActions={(record) => canWrite ? (
        <span className="budget-lines__actions">
          <button type="button" className="btn btn--sm" onClick={(event) => { event.stopPropagation(); onEdit(record.line); }} aria-label={`Edit ${record.category}`}>Edit</button>
          <button type="button" className="btn btn--sm btn--ghost" onClick={(event) => { event.stopPropagation(); onDelete(record.line); }} aria-label={`Delete ${record.category}`}>Delete</button>
        </span>
      ) : null}
      renderPhoneCard={(record) => (
        <RecordTablePhoneCard
          title={<span className="bill-card__head"><span className="bill-card__vendor">{record.category}</span><Money cents={record.plannedCents} currency={record.currency} /></span>}
          recordName={record.category}
          meta={[record.phasing]}
          detail={[chipList(record)]}
        />
      )}
    />
  );
}
