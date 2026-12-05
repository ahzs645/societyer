/**
 * The tab rows across the finance pages, as data (FinancialsNav and BooksNav
 * draw them; scripts/check-finance-navigation.ts checks them). The sidebar's
 * finance sections list every page; a tab row holds only the few sibling
 * pages that belong together, so it fits a 1440 px desktop and scrolls on a
 * phone with the current tab in view.
 */

/**
 * The Financials page's own views. The overview and the board report are the
 * finance home (one tab row of their own, FinanceHomeTabs); the rest are the
 * bank-line views (BANKING_TABS).
 */
export type FinancialsTab = "overview" | "board-report" | "transactions" | "imported" | "subscriptions";
export const FINANCIALS_TABS = ["overview", "board-report", "transactions", "imported", "subscriptions"] as const satisfies readonly FinancialsTab[];

/**
 * Each view's own address, so the sidebar highlights the one a person is on
 * (Banking › Transactions, Banking › Imported data). The overview is the page
 * itself; older `?tab=` links move to these (`usePathTab`).
 */
export const FINANCIALS_VIEW_PATHS: Partial<Record<FinancialsTab, string>> = {
  "board-report": "/app/financials/board-report",
  transactions: "/app/financials/transactions",
  subscriptions: "/app/financials/subscriptions",
  imported: "/app/financials/imported",
};

export type BankingArea = Exclude<FinancialsTab, "overview" | "board-report"> | "rules" | "tags";

/** Pages that work on the same bank lines, shown as tabs beside each other. */
export const BANKING_TABS: ReadonlyArray<{ id: BankingArea; label: string; to: string }> = [
  { id: "transactions", label: "Transactions", to: "/app/financials/transactions" },
  { id: "subscriptions", label: "Subscriptions", to: "/app/financials/subscriptions" },
  { id: "rules", label: "Rules", to: "/app/transaction-rules" },
  { id: "tags", label: "Tags", to: "/app/financials/tags" },
  { id: "imported", label: "Imported data", to: "/app/financials/imported" },
];

export type PaymentsArea = "payment-batches" | "cheques";

/**
 * Money out's payment pages that belong together: the batches that pay
 * several bills and claims at once, and the register of every cheque
 * written. The sidebar row is Payment batches; the register is its tab.
 */
export const PAYMENTS_TABS: ReadonlyArray<{ id: PaymentsArea; label: string; to: string }> = [
  { id: "payment-batches", label: "Payment batches", to: "/app/financials/payment-batches" },
  { id: "cheques", label: "Cheque register", to: "/app/financials/cheques" },
];

export type BooksArea =
  | "accounting"
  | "reports"
  | "report-catalog"
  | "journal-entries"
  | "recurring-schedules"
  | "chart-of-accounts"
  | "budgets"
  | "planning"
  | "sales-tax"
  | "books-settings"
  | "change-log"
  | "year-end-close"
  | "year-end";

export type BooksTab = {
  id: BooksArea;
  label: string;
  to: string;
  /** Address prefix that marks this tab current. */
  path: string;
};

export type BooksTabGroup = { id: string; label: string; tabs: readonly BooksTab[] };

/**
 * The books pages in small groups of siblings: the two kinds of reports,
 * journal entries with their recurring schedules and the accounts they post
 * to, budgets with cost planning, the books' settings, and the two halves of
 * the year end.
 */
export const BOOKS_TAB_GROUPS: readonly BooksTabGroup[] = [
  {
    id: "reports",
    label: "Reports",
    tabs: [
      { id: "reports", label: "Statements", to: "/app/financials/reports/balance-sheet", path: "/app/financials/reports" },
      { id: "report-catalog", label: "Report builder", to: "/app/financials/reports/catalog", path: "/app/financials/reports/catalog" },
    ],
  },
  {
    id: "ledger",
    label: "Ledger",
    tabs: [
      { id: "journal-entries", label: "Journal entries", to: "/app/financials/journal-entries", path: "/app/financials/journal-entries" },
      { id: "recurring-schedules", label: "Recurring schedules", to: "/app/financials/recurring-schedules", path: "/app/financials/recurring-schedules" },
      { id: "chart-of-accounts", label: "Chart of accounts", to: "/app/financials/chart-of-accounts", path: "/app/financials/chart-of-accounts" },
      { id: "accounting", label: "Accounting", to: "/app/financials/accounting", path: "/app/financials/accounting" },
    ],
  },
  {
    id: "planning",
    label: "Planning",
    tabs: [
      { id: "budgets", label: "Budgets", to: "/app/financials/budgets", path: "/app/financials/budgets" },
      { id: "planning", label: "Cost planning", to: "/app/financials/planning", path: "/app/financials/planning" },
    ],
  },
  {
    id: "settings",
    label: "Books settings",
    tabs: [
      { id: "books-settings", label: "Books settings", to: "/app/financials/books-settings", path: "/app/financials/books-settings" },
      { id: "sales-tax", label: "Sales tax", to: "/app/financials/sales-tax", path: "/app/financials/sales-tax" },
      { id: "change-log", label: "Change log", to: "/app/financials/change-log", path: "/app/financials/change-log" },
    ],
  },
  {
    id: "year-end",
    label: "Year-end",
    tabs: [
      { id: "year-end-close", label: "Year-end close", to: "/app/financials/year-end-close", path: "/app/financials/year-end-close" },
      { id: "year-end", label: "Year-end reports", to: "/app/financials/year-end", path: "/app/financials/year-end" },
    ],
  },
];

function pathMatches(pathname: string, path: string) {
  return pathname === path || pathname.startsWith(`${path}/`);
}

/** The group and tab for a pathname: the tab whose address is the longest match. */
export function booksTabForPath(pathname: string): { group: BooksTabGroup; tab: BooksTab } | null {
  const clean = pathname.toLowerCase().replace(/\/+$/, "");
  let best: { group: BooksTabGroup; tab: BooksTab } | null = null;
  for (const group of BOOKS_TAB_GROUPS) {
    for (const tab of group.tabs) {
      if (pathMatches(clean, tab.path) && (!best || tab.path.length > best.tab.path.length)) best = { group, tab };
    }
  }
  return best;
}
