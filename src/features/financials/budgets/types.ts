import type { Id } from "../../../../convex/_generated/dataModel";

/** A row of `api.financialHub.budgets`. */
export type BudgetPlanLine = {
  _id: string;
  fiscalYear: string;
  category: string;
  plannedCents: number;
  programCode?: string;
  accountId?: string;
  currency?: string;
  notes?: string;
  phasing?: string;
  monthlyCents?: number[];
  phasingWeights?: number[];
  fundRestrictionId?: string;
  grantId?: string;
};

export type BudgetAccountOption = { _id: string; code?: string | null; name: string; accountType: string; archivedAtISO?: string | null };

/** What the budgets page and its drawer share. */
export type BudgetPageData = {
  societyId: Id<"societies">;
  accounts: BudgetAccountOption[];
  funds: Array<{ _id: string; name: string }>;
  grants: Array<{ _id: string; title: string }>;
  programs: string[];
  /** "Apr 2025"… for the fiscal year being edited. */
  monthLabels: string[];
};
