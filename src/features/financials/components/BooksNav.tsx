import { useLocation, useNavigate } from "react-router-dom";
import { Tabs } from "../../../components/primitives";

type BooksArea = "accounting" | "reports" | "journal-entries" | "chart-of-accounts" | "books-settings" | "report-catalog" | "planning" | "budgets" | "year-end-close" | "sales-tax" | "recurring-schedules" | "change-log";

const AREAS: Array<{ id: BooksArea; label: string; to: string }> = [
  { id: "accounting", label: "Workbench", to: "/app/financials/accounting" },
  { id: "budgets", label: "Budgets", to: "/app/financials/budgets" },
  { id: "planning", label: "Cost planning", to: "/app/financials/planning" },
  { id: "report-catalog", label: "Report builder", to: "/app/financials/reports/catalog" },
  { id: "reports", label: "Reports", to: "/app/financials/reports/balance-sheet" },
  { id: "journal-entries", label: "Journal entries", to: "/app/financials/journal-entries" },
  { id: "recurring-schedules", label: "Recurring schedules", to: "/app/financials/recurring-schedules" },
  { id: "chart-of-accounts", label: "Chart of accounts", to: "/app/financials/chart-of-accounts" },
  { id: "sales-tax", label: "Sales tax", to: "/app/financials/sales-tax" },
  { id: "books-settings", label: "Books settings", to: "/app/financials/books-settings" },
  { id: "year-end-close", label: "Year-end close", to: "/app/financials/year-end-close" },
  { id: "change-log", label: "Change log", to: "/app/financials/change-log" },
];

/**
 * One row of tabs across the books pages (the accounting workbench, reports,
 * journal entries, chart of accounts and Books settings), so each is a click
 * from the others.
 */
export function BooksNav() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const current = pathname.endsWith("/reports/catalog") ? "report-catalog" : AREAS.find((area) => pathname.includes(`/financials/${area.id}`))?.id ?? "accounting";
  return (
    <nav className="books-nav" aria-label="Books">
      <Tabs<BooksArea> value={current} onChange={(id) => navigate(AREAS.find((area) => area.id === id)?.to ?? "/app/financials/accounting")} items={AREAS.map(({ id, label }) => ({ id, label }))} />
    </nav>
  );
}
