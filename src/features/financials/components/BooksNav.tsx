import { useLocation, useNavigate } from "react-router-dom";
import { Tabs } from "../../../components/primitives";
import { booksTabForPath, type BooksArea } from "./financeTabs";
import { StoredTotalsStarter } from "../settings/StoredTotalsStarter";

/**
 * The row of sibling books pages for the page being shown (BOOKS_TAB_GROUPS):
 * journal entries with recurring schedules, budgets with cost planning, and
 * so on. The sidebar's Books and Year-end sections list every page, so this
 * row stays short; on a phone it scrolls with the current tab in view.
 */
export function BooksNav() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const found = booksTabForPath(pathname);
  // Every books page starts the stored totals' first build for someone who may write (once).
  if (!found) return <StoredTotalsStarter />;
  return (
    <nav className="books-nav" aria-label={found.group.label}>
      <StoredTotalsStarter />
      <Tabs<BooksArea>
        value={found.tab.id}
        onChange={(id) => navigate(found.group.tabs.find((tab) => tab.id === id)?.to ?? "/app/financials/accounting")}
        items={found.group.tabs.map(({ id, label }) => ({ id, label }))}
      />
    </nav>
  );
}
