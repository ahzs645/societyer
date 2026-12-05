/**
 * Where a finance record opens, by its table: the page and the address
 * parameter that opens its panel. For screens that name another record (the
 * books change log, a payout's bank line) so the name is a link, not text
 * or an id. Null when the record has no page of its own.
 */
export function financeRecordHref(table: string | null | undefined, id: string | null | undefined): string | null {
  if (!table || !id) return null;
  const encoded = encodeURIComponent(id);
  switch (table) {
    case "journalEntries": return `/app/financials/journal-entries?entry=${encoded}`;
    case "bills": return `/app/bills?bill=${encoded}`;
    case "invoices": return `/app/invoices?invoice=${encoded}`;
    case "financialTransactions": return `/app/financials/transactions?transaction=${encoded}`;
    // The chart opens accounts in a drawer of its own; the general ledger shows the account by address.
    case "financialAccounts": return `/app/financials/reports/general-ledger?account=${encoded}`;
    case "paymentBatches": return `/app/financials/payment-batches?batch=${encoded}`;
    case "cheques": return `/app/financials/cheques?cheque=${encoded}`;
    case "padAgreements": return `/app/financials/pre-authorized-debits?agreement=${encoded}`;
    case "expenseReports": return `/app/approvals?claim=${encoded}`;
    case "reconciliationPeriods": return `/app/reconciliation?period=${encoded}`;
    case "payRuns": return `/app/payroll?tab=runs&run=${encoded}`;
    case "payrollCalculations": return `/app/payroll/calculator?tab=records&calculation=${encoded}`;
    case "adjustingEntries":
    case "yearEndCloses": return "/app/financials/year-end-close";
    case "booksSettings":
    case "accountingFiscalPeriods": return "/app/financials/books-settings";
    case "documents": return `/app/documents/${encoded}`;
    default: return null;
  }
}
