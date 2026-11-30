import { useNavigate } from "react-router-dom";
import { Tabs } from "../../../components/primitives";

/** The Financials page's own views (`?tab=`). */
export type FinancialsTab = "overview" | "transactions" | "imported" | "subscriptions";
/** Pages that work on the same transactions, shown as tabs beside them. */
type FinancialsArea = FinancialsTab | "receipts" | "rules" | "tags";

const AREAS: Array<{ id: FinancialsArea; label: string; to: string }> = [
  { id: "overview", label: "Overview", to: "/app/financials" },
  { id: "transactions", label: "Transactions", to: "/app/financials?tab=transactions" },
  { id: "imported", label: "Imported data", to: "/app/financials?tab=imported" },
  { id: "subscriptions", label: "Subscriptions", to: "/app/financials?tab=subscriptions" },
  { id: "receipts", label: "Receipt inbox", to: "/app/financials/receipts" },
  { id: "rules", label: "Rules", to: "/app/transaction-rules" },
  { id: "tags", label: "Tags", to: "/app/financials/tags" },
];

const PAGE_TABS = new Set<FinancialsArea>(["overview", "transactions", "imported", "subscriptions"]);

/**
 * One row of tabs across Financials and the pages that work on its
 * transactions (receipt inbox, categorisation rules, tags), so each is a
 * click from the others and the sidebar needs one row for all of them. On
 * the Financials page its own views switch in place (`onSelectTab`).
 */
export function FinancialsNav({ current, onSelectTab }: {
  current: FinancialsArea;
  onSelectTab?: (tab: FinancialsTab) => void;
}) {
  const navigate = useNavigate();
  return (
    <div className="financials-tabs">
      <Tabs<FinancialsArea>
        value={current}
        ariaLabel="Financials sections"
        onChange={(id) => {
          if (onSelectTab && PAGE_TABS.has(id)) {
            onSelectTab(id as FinancialsTab);
            return;
          }
          navigate(AREAS.find((area) => area.id === id)?.to ?? "/app/financials");
        }}
        items={AREAS.map(({ id, label }) => ({ id, label }))}
      />
    </div>
  );
}
