import { useNavigate } from "react-router-dom";
import { Tabs } from "../../../components/primitives";

export type FinanceHomeView = "overview" | "board-report";

const VIEWS: ReadonlyArray<{ id: FinanceHomeView; label: string; to: string }> = [
  { id: "overview", label: "Overview", to: "/app/financials" },
  { id: "board-report", label: "Board report", to: "/app/financials/board-report" },
];

/**
 * The two views of the finance home: the overview a treasurer opens day to
 * day, and the board report for one period that goes to a meeting. Each has
 * its own address; switching starts the other view fresh (no carried-over
 * report period or filters).
 */
export function FinanceHomeTabs({ current }: { current: FinanceHomeView }) {
  const navigate = useNavigate();
  return (
    <div className="financials-tabs finance-home-tabs">
      <Tabs<FinanceHomeView>
        value={current}
        tabRoles
        ariaLabel="Finance home"
        onChange={(id) => navigate(VIEWS.find((view) => view.id === id)?.to ?? "/app/financials")}
        items={VIEWS.map(({ id, label }) => ({ id, label }))}
      />
    </div>
  );
}
