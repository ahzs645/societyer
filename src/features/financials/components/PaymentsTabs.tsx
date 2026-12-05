import { useNavigate } from "react-router-dom";
import { Tabs } from "../../../components/primitives";
import { PAYMENTS_TABS, type PaymentsArea } from "./financeTabs";

/**
 * Payment batches and the cheque register side by side: a run of cheques is
 * written from a batch, and every cheque (from a batch, a bill, a claim or
 * entered by hand) is in the register. Money out keeps one sidebar row,
 * Payment batches, which stays highlighted on both (PAYMENTS_TABS).
 */
export function PaymentsTabs({ current }: { current: PaymentsArea }) {
  const navigate = useNavigate();
  return (
    <div className="financials-tabs">
      <Tabs<PaymentsArea>
        value={current}
        ariaLabel="Payments"
        onChange={(id) => navigate(PAYMENTS_TABS.find((tab) => tab.id === id)?.to ?? "/app/financials/payment-batches")}
        items={PAYMENTS_TABS.map(({ id, label }) => ({ id, label }))}
      />
    </div>
  );
}
