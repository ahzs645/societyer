import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useIsMobile } from "../../../lib/useIsMobile";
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
export function FinancialsNav({ current, onSelectTab, aside }: {
  current: FinancialsTab | "rules" | "tags";
  onSelectTab?: (tab: FinancialsTab) => void;
  /**
   * A short notice for this row ("11 match your rules · Apply"): at the tab
   * row's right end on wider screens, a slim line under it on phones, so it
   * never takes a row of its own above the table on a desktop.
   */
  aside?: ReactNode;
}) {
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  if (current === "overview" || current === "board-report") return null;
  return (
    <div className="financials-tabs">
      <Tabs<BankingArea>
        trailing={aside && !isMobile ? aside : undefined}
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
      {aside && isMobile && <div className="financials-tabs__aside">{aside}</div>}
    </div>
  );
}
