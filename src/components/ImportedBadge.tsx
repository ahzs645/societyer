import { Download } from "lucide-react";
import { Badge } from "./ui";
import { providerLabel } from "../../shared/bills";

/**
 * "Imported from Wave" beside a record's status. `posted={false}` adds that
 * the record was never posted to these books (an imported bill with no
 * journal entry), so readers don't assume it is in the ledger.
 */
export function ImportedBadge({ provider, posted = true, compact = false }: { provider: string; posted?: boolean; compact?: boolean }) {
  const source = providerLabel(provider) || provider;
  const title = `Imported from ${source}${posted ? "" : " · not posted"}`;
  return (
    <span className="imported-badge" title={title}>
      <Badge tone="info">
        <Download size={12} aria-hidden="true" /> {compact ? `${source} import` : title}
      </Badge>
    </span>
  );
}
