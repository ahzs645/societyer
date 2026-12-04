import { ledgerSet, type AccountingBasis, type LedgerSetInput } from "../../../../shared/booksReports";
import { accountSection } from "../../../../shared/accountHierarchy";
import { budgetFiscalYear, budgetFiscalYearLabelFor, type FiscalYearWindow } from "../../../../shared/budgetPhasing";

/**
 * The fiscal years the overview's ledger figures can show: the one holding
 * today first, then the `count - 1` before it. Labels name the year the
 * fiscal year ends in ("2026"), as budgets and statements do.
 */
export function fiscalYearChoices(today: string, fiscalYearEnd: string | null | undefined, count = 5): FiscalYearWindow[] {
  const current = Number(budgetFiscalYearLabelFor(today, fiscalYearEnd));
  const out: FiscalYearWindow[] = [];
  for (let offset = 0; offset < count; offset += 1) {
    const window = budgetFiscalYear(String(current - offset), fiscalYearEnd);
    if (window) out.push(window);
  }
  return out;
}

export type LedgerYearTotals = {
  revenueCents: number;
  expenseCents: number;
  netCents: number;
  /** Posted lines counted in the window (none: the ledger has nothing for that year). */
  lineCount: number;
  currency: string;
};

/**
 * Revenue, expenses and their net from posted journal lines dated inside the
 * window, on the books' basis (an invoice counts once) and in one currency;
 * the year-end closing entry is left out as the statements do.
 */
export function ledgerTotalsForWindow(input: Omit<LedgerSetInput, "filter">, window: { start: string; end: string }): LedgerYearTotals {
  const set = ledgerSet(input);
  let revenueCents = 0;
  let expenseCents = 0;
  let lineCount = 0;
  for (const row of set.all) {
    const date = String(row.entry.date);
    if (date < window.start || date > window.end) continue;
    const section = accountSection(row.account.accountType);
    if (section === "income") revenueCents -= row.signed;
    else if (section === "expenses") expenseCents += row.signed;
    else continue;
    lineCount += 1;
  }
  return { revenueCents, expenseCents, netCents: revenueCents - expenseCents, lineCount, currency: set.currency };
}

/** Asset, bank and credit balances from every posted line to date (a balance has no period). */
export function ledgerAssetsToDate(input: Omit<LedgerSetInput, "filter">, today: string): number {
  const set = ledgerSet(input);
  let cents = 0;
  for (const row of set.all) {
    if (String(row.entry.date) > today) continue;
    if (["Asset", "Bank", "Credit"].includes(String(row.account.accountType))) cents += row.signed;
  }
  return cents;
}

export type { AccountingBasis, FiscalYearWindow };
