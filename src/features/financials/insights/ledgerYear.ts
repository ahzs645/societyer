import type { AccountingBasis } from "../../../../shared/booksReports";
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

// Revenue, expenses and assets for a window: shared with the server (shared/boardReport.ts).
export { ledgerAssetsToDate, ledgerTotalsForWindow, type LedgerYearTotals } from "../../../../shared/boardReport";

export type { AccountingBasis, FiscalYearWindow };
