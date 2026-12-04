import { useNavigate } from "react-router-dom";
import { Tabs } from "../../../components/primitives";
import { BANKING_TABS, type BankingArea, type FinancialsTab } from "./financeTabs";

export { FINANCIALS_TABS, FINANCIALS_VIEW_PATHS, type FinancialsTab } from "./financeTabs";

const PAGE_TABS = new Set<BankingArea>(["transactions", "imported", "subscriptions"]);

/**
 * The few views that work on the same bank lines: transactions, the
 * subscriptions found in them, the rules and tags that sort them and the
 * imported data they came from (BANKING_TABS). The sidebar's Banking section
 * holds the rest, so this row fits a desktop and scrolls on a phone with the
 * current tab in view. The Financials overview has no tab row: it is its own
 * page in the sidebar. On the Financials page its own views switch through
 * `onSelectTab`.
 */
export function FinancialsNav({ current, onSelectTab }: {
  current: FinancialsTab | "rules" | "tags";
  onSelectTab?: (tab: FinancialsTab) => void;
}) {
  const navigate = useNavigate();
  if (current === "overview") return null;
  return (
    <div className="financials-tabs">
      <Tabs<BankingArea>
        value={current}
        ariaLabel="Bank transactions"
        onChange={(id) => {
          if (onSelectTab && PAGE_TABS.has(id)) {
            onSelectTab(id as FinancialsTab);
            return;
          }
          navigate(BANKING_TABS.find((tab) => tab.id === id)?.to ?? "/app/financials/transactions");
        }}
        items={BANKING_TABS.map(({ id, label }) => ({ id, label }))}
      />
    </div>
  );
}
