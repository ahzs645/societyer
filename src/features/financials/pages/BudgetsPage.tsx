import { useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Link, useSearchParams } from "react-router-dom";
import { PiggyBank, Plus } from "lucide-react";
import { api } from "@/lib/convexApi";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { useSociety } from "../../../hooks/useSociety";
import { PageHeader, PageLoading, SeedPrompt } from "../../../pages/_helpers";
import { EmptyState } from "../../../components/ui";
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
        subtitle="Plan each year by account, program, fund or grant, and how it spreads over the months."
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
          <button className="btn-action btn-action--primary" type="button" disabled={!canWrite} onClick={() => setEditing({ line: null })}>
            <Plus size={12} aria-hidden="true" /> New line
          </button>
        }
      />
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
          <ul className="budget-lines" aria-label={`FY ${year} budget lines`}>
            {lines.map((line) => (
              <BudgetLineItem
                key={line._id}
                line={line}
                account={line.accountId ? accountById.get(line.accountId) : undefined}
                fundName={line.fundRestrictionId ? fundById.get(line.fundRestrictionId) ?? "Fund" : null}
                grantName={line.grantId ? grantById.get(line.grantId) ?? "Grant" : null}
                monthLabels={data.monthLabels}
                canWrite={canWrite}
                onEdit={() => setEditing({ line })}
                onDelete={() => void remove(line)}
              />
            ))}
          </ul>
        </>
      )}
      <BudgetLineDrawer open={editing !== null} line={editing?.line ?? null} fiscalYear={year} data={data} onClose={() => setEditing(null)} />
    </div>
  );
}

function BudgetLineItem({ line, account, fundName, grantName, monthLabels, canWrite, onEdit, onDelete }: {
  line: BudgetPlanLine;
  account: BudgetAccountOption | undefined;
  fundName: string | null;
  grantName: string | null;
  monthLabels: string[];
  canWrite: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const months = budgetMonths(line);
  const peak = Math.max(1, ...months.map((cents) => Math.abs(cents)));
  const phasing = PHASING_LABELS[isBudgetPhasing(line.phasing) ? line.phasing : "even"];
  const chips = [
    account ? `${account.code ? `${account.code} ` : ""}${account.name}` : null,
    line.programCode ? `Program: ${line.programCode}` : null,
    fundName ? `Fund: ${fundName}` : null,
    grantName ? `Grant: ${grantName}` : null,
  ].filter((chip): chip is string => Boolean(chip));
  return (
    <li className="budget-lines__item">
      <div className="budget-lines__main">
        <strong className="budget-lines__name">{line.category}</strong>
        <span className="budget-lines__meta">
          {chips.length ? chips.map((chip) => <span key={chip} className="budget-lines__chip">{chip}</span>) : <span className="budget-lines__chip budget-lines__chip--muted">No account: matched by name</span>}
        </span>
      </div>
      <div className="budget-lines__spread">
        <span className="budget-lines__bars" aria-hidden="true">
          {months.map((cents, index) => <span key={index} style={{ height: `${Math.max(6, Math.round((Math.abs(cents) / peak) * 100))}%` }} title={`${monthLabels[index]}: ${formatMoney(cents, { currency: "CAD" })}`} />)}
        </span>
        <span className="budget-lines__phasing">{phasing}</span>
      </div>
      <Money className="budget-lines__amount" cents={line.plannedCents} currency={line.currency ?? "CAD"} />
      <div className="budget-lines__actions">
        <button type="button" className="btn btn--sm" disabled={!canWrite} onClick={onEdit} aria-label={`Edit ${line.category}`}>Edit</button>
        <button type="button" className="btn btn--sm btn--ghost" disabled={!canWrite} onClick={onDelete} aria-label={`Delete ${line.category}`}>Delete</button>
      </div>
    </li>
  );
}
