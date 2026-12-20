import { useInterfaceMode } from "@/hooks/useInterfaceMode";
import { ProviderCard } from "../components/FinancialDashboardCards";

/** The overview's "Connect a bookkeeping source" card, shown while no feed is connected. */
export function ConnectSourceCard({ live, demoAvailable, busy, onConnect }: {
  live: boolean;
  demoAvailable: boolean;
  busy: boolean;
  /** Absent for people who can't manage integrations. */
  onConnect?: () => void;
}) {
  const advanced = useInterfaceMode() === "advanced";
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="card__head">
        <h2 className="card__title">Connect a bookkeeping source</h2>
        <span className="card__subtitle">
          {live ? (
            <>Live sync uses your configured Wave credentials.</>
          ) : demoAvailable ? (
            <>Demo mode loads fictional books.</>
          ) : (
            <>Your workspace stores the Wave access token in the access vault.</>
          )}
        </span>
      </div>
      <div className="card__body" style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <ProviderCard
          name="Wave"
          desc="Sync balances, transactions and restricted funds."
          status={live ? "live" : demoAvailable ? "demo" : "setup"}
          onConnect={onConnect}
          setupHref="/app/browser-connectors?connector=wave"
          busy={busy}
        />
        {advanced && (
          <>
            <ProviderCard name="QuickBooks" desc="Planned connection via OAuth." status="planned" />
            <ProviderCard name="Xero" desc="For organizations using multiple currencies." status="planned" />
          </>
        )}
      </div>
    </div>
  );
}
