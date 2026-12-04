import { useMemo, useCallback } from "react";
import { useCompleteBooks } from "./useCompleteBooks";
import { useCompleteBankTransactions } from "./useCompleteBankTransactions";
import { financeSourceSummary } from "../../../../shared/financeSourceSummary";
import { todayDateOnly } from "../../../lib/format";

export function useFinanceSources(societyId?: string, enabled = true, options: { watchTransactionIds?: readonly string[] } = {}) {
  const books = useCompleteBooks(societyId ?? "", enabled);
  const bank = useCompleteBankTransactions(societyId, enabled, options.watchTransactionIds);
  const refresh = useCallback(() => {
    books.refresh();
    bank.refresh();
  }, [books.refresh, bank.refresh]);
  return {
    books: books.books,
    transactions: bank.transactions,
    progress: books.progress + bank.progress,
    error: books.error || bank.error,
    refresh,
  };
}

export type FinanceSources = ReturnType<typeof useFinanceSources>;

export function useCompleteFinanceSummary({ books, transactions }: FinanceSources, fiscalYearEnd?: string, selectedCurrency?: string) {
  const currencies = useMemo(() => {
    const codes = books?.accounts.map(account => account.currency).filter((code): code is string => Boolean(code));
    return [...new Set(codes)].sort();
  }, [books]);
  const defaultCurrency = currencies.includes("CAD") ? "CAD" : currencies[0] ?? "CAD";
  const currency = selectedCurrency && currencies.includes(selectedCurrency) ? selectedCurrency : defaultCurrency;
  const summary = useMemo(() => {
    if (!books || !transactions) return undefined;
    return financeSourceSummary({
      accounts: books.accounts as Record<string, any>[],
      entries: books.entries as Record<string, any>[],
      lines: books.lines as Record<string, any>[],
      budgets: books.budgets,
      transactions,
      currency,
      fiscalYearEnd,
      today: todayDateOnly(),
    });
  }, [books, transactions, currency, fiscalYearEnd]);
  return { summary, currencies, currency };
}
