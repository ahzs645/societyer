import { useState } from "react";
import { Banner, Field } from "../../../components/ui";
import { Select } from "../../../components/Select";
import { Money } from "../../../components/Money";
import { formatDate } from "../../../lib/format";
import { ReturnWorksheet } from "./ReturnWorksheet";
import { RETURN_TITLE, type ReturnKind, type SalesTaxOverview } from "./useSalesTax";

type Period = { start: string; end: string; label: string };
const keyOf = (period: Pick<Period, "start" | "end">) => `${period.start}:${period.end}`;

export function ReturnPeriods({ societyId, overview, kind, canFile, canReopen, openSettings }: {
  societyId: string;
  overview: SalesTaxOverview;
  kind: ReturnKind;
  canFile: boolean;
  canReopen: boolean;
  openSettings: () => void;
}) {
  const [selected, setSelected] = useState("");
  const periods = overview.periods[kind];
  const history = overview.returns.filter((row) => row.kind === kind);
  const choices = new Map<string, Period>(periods.map((period) => [keyOf(period), period]));
  for (const row of history) {
    const period = { start: row.periodStart, end: row.periodEnd, label: `${formatDate(row.periodStart)} – ${formatDate(row.periodEnd)}` };
    if (!choices.has(keyOf(period))) choices.set(keyOf(period), period);
  }
  const active = choices.get(selected) ?? periods.find((period) => !period.current) ?? periods[0];
  const registered = kind === "gst_hst" ? overview.settings.gstRegistered : overview.settings.pstRegistered;
  return (
    <>
      <section className="card sales-tax-period">
        <h2>{RETURN_TITLE[kind]}</h2>
        <Field label={kind === "psb_rebate" ? "Claim period" : "Reporting period"}>
          <Select
            aria-label={kind === "psb_rebate" ? "Claim period" : "Reporting period"}
            value={keyOf(active)}
            onChange={setSelected}
            options={[...choices].sort(([a], [b]) => b.localeCompare(a)).map(([value, period]) => ({
              value, label: period.label,
              hint: history.some((row) => row.status === "filed" && row.periodStart === period.start && row.periodEnd === period.end) ? "Filed" : undefined,
            }))}
          />
        </Field>
      </section>
      {kind !== "psb_rebate" && !registered && (
        <Banner tone="info">
          {kind === "gst_hst" ? "GST/HST registration is off. You can review the worksheet here." : "B.C. PST registration is off. Use FIN 405 for any casual remittance you owe."}{" "}
          <button type="button" className="btn btn--sm" onClick={openSettings}>Sales tax settings</button>
        </Banner>
      )}
      <ReturnWorksheet
        key={keyOf(active)}
        societyId={societyId}
        overview={overview}
        kind={kind}
        period={active}
        canFile={canFile && (registered || kind === "psb_rebate")}
        canReopen={canReopen}
      />
      {history.length > 0 && (
        <section className="card sales-tax-history">
          <h2>Filing history</h2>
          <ul>
            {history.map((row) => (
              <li key={row._id}>
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => setSelected(keyOf({ start: row.periodStart, end: row.periodEnd }))}>
                  {formatDate(row.periodStart)} – {formatDate(row.periodEnd)}
                </button>
                <span>{row.status === "filed" ? "Filed" : "Reopened"} {formatDate(row.filedDate)}{row.reference ? ` · ${row.reference}` : ""}{row.reopenReason ? ` · ${row.reopenReason}` : ""}</span>
                <Money cents={row.amountCents} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
