import { ProviderCard } from "../components/FinancialDashboardCards";

/** The overview's "Connect a bookkeeping source" card, shown while no feed is connected. */
export function ConnectSourceCard({ live, demoAvailable, busy, onConnect }: {
  live: boolean;
  demoAvailable: boolean;
  busy: boolean;
  /** Absent for people who can't manage integrations. */
  onConnect?: () => void;
}) {
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="card__head">
        <h2 className="card__title">Connect a bookkeeping source</h2>
        <span className="card__subtitle">
          Pull balances, transactions and restricted-fund splits from Wave.{" "}
          {live ? (
            <>Live mode — sync uses configured Wave API credentials.</>
          ) : demoAvailable ? (
            <>Demo mode — connecting seeds a fictional book so the dashboard lights up.</>
          ) : (
            <>Connect with this workspace's own Wave access token. It's kept in the access vault.</>
          )}
        </span>
      </div>
      <div className="card__body" style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <ProviderCard
          name="Wave"
          desc="Free bookkeeping, REST + GraphQL API."
          status={live ? "live" : demoAvailable ? "demo" : "setup"}
          onConnect={onConnect}
          setupHref="/app/browser-connectors?connector=wave"
          busy={busy}
        />
        <ProviderCard name="QuickBooks" desc="Coming soon — OAuth flow planned." status="planned" />
        <ProviderCard name="Xero" desc="Coming soon — for multi-currency orgs." status="planned" />
      </div>
    </div>
  );
}
