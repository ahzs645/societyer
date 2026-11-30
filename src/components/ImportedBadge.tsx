import { Download } from "lucide-react";
import { Badge } from "./ui";
import { providerLabel } from "../../shared/bills";

/**
 * "Imported from Wave" beside a record's status. `posted={false}` adds that
 * the record was never posted to these books (an imported bill with no
 * journal entry), so readers don't assume it is in the ledger.
 */
export function ImportedBadge({ provider, posted = true, compact = false, iconOnly = false }: { provider: string; posted?: boolean; compact?: boolean; iconOnly?: boolean }) {
  const source = providerLabel(provider) || provider;
  const title = `Imported from ${source}${posted ? "" : " · not posted"}`;
  // Tight table cells: just the icon; the wording is the tooltip and the accessible name.
  if (iconOnly) {
    return (
      <span className="imported-badge imported-badge--icon" title={title} role="img" aria-label={title}>
        <Download size={13} aria-hidden="true" />
      </span>
    );
  }
  return (
    <span className="imported-badge" title={title}>
      <Badge tone="info">
        <Download size={12} aria-hidden="true" /> {compact ? `${source} import` : title}
      </Badge>
    </span>
  );
}
