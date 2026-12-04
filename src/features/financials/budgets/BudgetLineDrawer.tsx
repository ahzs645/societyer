import { useEffect, useMemo, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@/lib/convexApi";
import { Drawer, Field } from "../../../components/ui";
import { Select } from "../../../components/Select";
import { Segmented } from "../../../components/primitives";
import { Money } from "../../../components/Money";
import { useToast } from "../../../components/Toast";
import { parseMoneyInput } from "../../../lib/money";
import { BUDGET_PHASINGS, PHASING_LABELS, budgetMonths, phaseByPattern, type BudgetPhasing } from "../../../../shared/budgetPhasing";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { BudgetPlanLine, BudgetPageData } from "./types";
import { accountChoiceLabel, pickableAccounts } from "../../../../shared/accountPicker";

type Draft = {
  category: string;
  accountId: string;
  programCode: string;
  fundRestrictionId: string;
  grantId: string;
  annual: string;
  phasing: BudgetPhasing;
  months: string[];
  notes: string;
};

const blankMonths = () => Array.from({ length: 12 }, () => "");

function toDraft(line: BudgetPlanLine | null): Draft {
  if (!line) return { category: "", accountId: "", programCode: "", fundRestrictionId: "", grantId: "", annual: "", phasing: "even", months: blankMonths(), notes: "" };
  const phasing: BudgetPhasing = line.phasing === "pattern" || line.phasing === "monthly" ? line.phasing : "even";
  const months = phasing === "pattern"
    ? (line.phasingWeights ?? []).map((weight) => String(weight))
    : budgetMonths(line).map((cents) => (cents / 100).toFixed(2));
  return {
    category: line.category,
    accountId: line.accountId ?? "",
    programCode: line.programCode ?? "",
    fundRestrictionId: line.fundRestrictionId ?? "",
    grantId: line.grantId ?? "",
    annual: (line.plannedCents / 100).toFixed(2),
    phasing,
    months: months.length === 12 ? months : blankMonths(),
    notes: line.notes ?? "",
  };
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message.replace(/^.*Uncaught Error: /, "").split("\n")[0] : "Try again.";
}

/**
 * Add or edit a budget line: what it's for (a category, or a ledger account
 * with an optional program, fund or grant), the annual amount and how it
 * spreads over the months.
 */
export function BudgetLineDrawer({ open, line, fiscalYear, data, onClose }: { open: boolean; line: BudgetPlanLine | null; fiscalYear: string; data: BudgetPageData; onClose: () => void }) {
  const upsert = useMutation(api.financialHub.upsertBudget);
  const toast = useToast();
  const [draft, setDraft] = useState<Draft>(() => toDraft(line));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setDraft(toDraft(line));
      setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, line?._id]);
  const set = (patch: Partial<Draft>) => {
    setError(null);
    setDraft((current) => ({ ...current, ...patch }));
  };
  const annualCents = draft.phasing === "monthly"
    ? draft.months.reduce((acc, value) => acc + (parseMoneyInput(value) ?? 0), 0)
    : parseMoneyInput(draft.annual) ?? 0;
  const preview = useMemo(() => {
    try {
      if (draft.phasing === "monthly") return draft.months.map((value) => parseMoneyInput(value) ?? 0);
      if (draft.phasing === "pattern") return phaseByPattern(annualCents, draft.months.map((value) => Number(value) || 0));
      return budgetMonths({ plannedCents: annualCents });
    } catch {
      return null;
    }
  }, [annualCents, draft.months, draft.phasing]);
  const needsAccount = Boolean(draft.programCode.trim() || draft.fundRestrictionId || draft.grantId);

  const save = async () => {
    if (!draft.category.trim()) return setError("Give the budget line a name.");
    if (needsAccount && !draft.accountId) return setError("A program, fund or grant budget needs a ledger account to compare with.");
    if (draft.phasing !== "monthly" && parseMoneyInput(draft.annual) == null) return setError("Enter the annual amount.");
    if (draft.phasing === "pattern" && !preview) return setError("Give at least one month a share of the budget.");
    setBusy(true);
    try {
      await upsert({
        id: line?._id as Id<"budgets"> | undefined,
        societyId: data.societyId,
        fiscalYear,
        category: draft.category.trim(),
        plannedCents: annualCents,
        accountId: (draft.accountId || undefined) as Id<"financialAccounts"> | undefined,
        programCode: draft.programCode.trim() || undefined,
        fundRestrictionId: (draft.fundRestrictionId || undefined) as Id<"fundRestrictions"> | undefined,
        grantId: (draft.grantId || undefined) as Id<"grants"> | undefined,
        phasing: draft.phasing,
        monthlyCents: draft.phasing === "monthly" ? draft.months.map((value) => parseMoneyInput(value) ?? 0) : undefined,
        phasingWeights: draft.phasing === "pattern" ? draft.months.map((value) => Number(value) || 0) : undefined,
        notes: draft.notes.trim() || undefined,
      });
      toast.success(line ? "Budget line saved" : "Budget line added");
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  // Archived chart accounts only while this line still uses one (shared/accountPicker.ts).
  const accountOptions = pickableAccounts(data.accounts, draft.accountId).filter((account) => account.accountType === "Income" || account.accountType === "Expense").map((account) => ({ value: account._id, label: accountChoiceLabel(account) }));
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={line ? "Edit budget line" : "New budget line"}
      className="budget-line-drawer"
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn btn--accent" disabled={busy} onClick={() => void save()}>{line ? "Save" : "Add line"}</button></>}
    >
      <Field label="Name" required hint="A category, such as Rent or Program supplies.">
        <input className="input" value={draft.category} onChange={(event) => set({ category: event.target.value })} />
      </Field>
      <Field label="Ledger account" hint="Compared with what's posted to this account. Without one, the name is matched to an account.">
        <Select value={draft.accountId} clearable clearLabel="No account" placeholder="Choose an account" searchable onChange={(accountId) => set({ accountId })} options={accountOptions} aria-label="Ledger account" />
      </Field>
      <div className="budget-line-drawer__row">
        <Field label="Program">
          <input className="input" list="budget-program-codes" value={draft.programCode} placeholder="Any program" onChange={(event) => set({ programCode: event.target.value })} />
          <datalist id="budget-program-codes">{data.programs.map((program) => <option key={program} value={program} />)}</datalist>
        </Field>
        <Field label="Fund">
          <Select value={draft.fundRestrictionId} clearable clearLabel="Unrestricted" placeholder="Unrestricted" onChange={(fundRestrictionId) => set({ fundRestrictionId })} options={data.funds.map((fund) => ({ value: fund._id, label: fund.name }))} aria-label="Fund" />
        </Field>
      </div>
      <Field label="Grant">
        <Select value={draft.grantId} clearable clearLabel="No grant" placeholder="No grant" searchable onChange={(grantId) => set({ grantId })} options={data.grants.map((grant) => ({ value: grant._id, label: grant.title }))} aria-label="Grant" />
      </Field>
      <Field label="Spread over the year">
        <Segmented<BudgetPhasing> value={draft.phasing} onChange={(phasing) => set({ phasing, months: phasing === "pattern" ? Array.from({ length: 12 }, () => "1") : phasing === "monthly" ? (preview ?? []).map((cents) => (cents / 100).toFixed(2)) : draft.months })} items={BUDGET_PHASINGS.map((id) => ({ id, label: PHASING_LABELS[id] }))} />
      </Field>
      {draft.phasing !== "monthly" && (
        <Field label="Annual amount" required>
          <input className="input" inputMode="decimal" placeholder="$0.00" value={draft.annual} onChange={(event) => set({ annual: event.target.value })} />
        </Field>
      )}
      {draft.phasing !== "even" && (
        <fieldset className="budget-line-drawer__months">
          <legend>{draft.phasing === "pattern" ? "Share of the year for each month" : "Amount for each month"}</legend>
          <p className="field__hint">{draft.phasing === "pattern" ? "Relative shares: 2 is twice as much as 1. Use 0 for months with nothing planned." : "The annual amount is the total of the months."}</p>
          <div className="budget-line-drawer__grid">
            {data.monthLabels.map((label, index) => (
              <label key={label} className="budget-line-drawer__month">
                <span>{label}</span>
                <input
                  className="input"
                  inputMode="decimal"
                  aria-label={`${label} ${draft.phasing === "pattern" ? "share" : "amount"}`}
                  value={draft.months[index] ?? ""}
                  onChange={(event) => set({ months: draft.months.map((value, position) => (position === index ? event.target.value : value)) })}
                />
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <div className="budget-line-drawer__preview" aria-label="Monthly budget">
        <div className="budget-line-drawer__preview-head">
          <span>Monthly budget</span>
          <strong><Money cents={annualCents} currency="CAD" /> a year</strong>
        </div>
        {preview ? (
          <ol className="budget-line-drawer__preview-list">
            {data.monthLabels.map((label, index) => (
              <li key={label}><span>{label}</span><Money cents={preview[index] ?? 0} currency="CAD" /></li>
            ))}
          </ol>
        ) : <p className="field__hint">Give at least one month a share to see the spread.</p>}
      </div>
      <Field label="Notes">
        <textarea className="input" rows={2} value={draft.notes} onChange={(event) => set({ notes: event.target.value })} />
      </Field>
      {error && <p className="field__error" role="alert">{error}</p>}
    </Drawer>
  );
}
