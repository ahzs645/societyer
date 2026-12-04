import { useMemo, useState } from "react";
import { ChartCard, RankedBars, formatRange, type DateRange, type RankedBarRow } from "../../../components/charts";
import { formatMoney as baseFormatMoney, type MoneyFormatOptions } from "../../../lib/money";
import type { FinanceTxn } from "./series";
import { flowChanges, formatFlowChange, topFlows, type FlowDirection, type FlowGrouping } from "./topFlows";
import { transactionFilterHref } from "./transactionFilterLink";

const DIRECTIONS: Array<{ id: FlowDirection; label: string }> = [
  { id: "out", label: "Money out" },
  { id: "in", label: "Money in" },
];

const COPY: Record<FlowGrouping, { title: string; noun: string; plural: string }> = {
  payee: { title: "Top payees", noun: "payee", plural: "payees" },
  category: { title: "Top categories", noun: "category", plural: "categories" },
};

const count = (n: number, one: string, many: string) => `${n.toLocaleString("en-CA")} ${n === 1 ? one : many}`;

/**
 * The five largest payees or categories for money out (or in) in the range
 * chosen above the charts. Each row opens the Transactions tab filtered to
 * it, with the same dates and direction.
 */
export function TopFlowsCard({ grouping, txns, range, loading, currency = "CAD", comparison = null, comparisonLabel = "the comparison period" }: {
  currency?: string;
  grouping: FlowGrouping;
  txns: FinanceTxn[];
  range: DateRange;
  loading: boolean;
  /** With "Compare to" on: the period each row's Change is measured against. */
  comparison?: DateRange | null;
  comparisonLabel?: string;
}) {
  const formatMoney = (value: number, options?: MoneyFormatOptions) => baseFormatMoney(value, { ...options, currency });
  const [direction, setDirection] = useState<FlowDirection>("out");
  const copy = COPY[grouping];
  const flows = useMemo(() => topFlows(txns, range, grouping, direction), [direction, grouping, range, txns]);
  const changes = useMemo(
    () => (comparison ? flowChanges(flows.rows, topFlows(txns, comparison, grouping, direction, Number.MAX_SAFE_INTEGER).rows) : null),
    [comparison, direction, flows.rows, grouping, txns],
  );
  const verb = direction === "out" ? "payment" : "deposit";
  const rows: RankedBarRow[] = flows.rows.map((row) => ({
    key: row.key,
    label: row.label,
    value: row.cents,
    share: row.share,
    detail: changes ? `${count(row.count, verb, `${verb}s`)} · ${formatFlowChange(changes.get(row.key) ?? null)}` : count(row.count, verb, `${verb}s`),
    href: transactionFilterHref({ field: row.filter.field, value: row.filter.value, flow: direction, from: range.start, to: range.end }),
  }));
  const directionWords = direction === "out" ? "money out" : "money in";
  const others = flows.groupCount - flows.rows.length;

  return (
    <ChartCard
      title={copy.title}
      subtitle={`Largest ${directionWords} by ${copy.noun} in this range, not counting transfers between your own accounts.`}
      loading={loading}
      height={200}
      empty={!loading && flows.rows.length === 0}
      emptyMessage={`No ${directionWords} in this range.`}
      actions={
        <div className="segmented segmented--compact" role="group" aria-label={`${copy.title}: direction`}>
          {DIRECTIONS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`segmented__btn${direction === item.id ? " is-active" : ""}`}
              aria-pressed={direction === item.id}
              onClick={() => setDirection(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      }
      table={{
        caption: `${copy.title}, ${directionWords}, ${formatRange(range.start, range.end)}`,
        columns: [
          { key: "label", label: grouping === "payee" ? "Payee" : "Category" },
          { key: "count", label: direction === "out" ? "Payments" : "Deposits", numeric: true },
          { key: "amount", label: "Amount", numeric: true },
          { key: "share", label: "Share", numeric: true },
          ...(changes ? [{ key: "change", label: `Change vs ${comparisonLabel}`, numeric: true }] : []),
        ],
        rows: flows.rows.map((row) => ({
          label: row.label,
          count: row.count,
          amount: formatMoney(row.cents),
          share: `${Math.round(row.share * 100)}%`,
          ...(changes ? { change: formatFlowChange(changes.get(row.key) ?? null) } : {}),
        })),
      }}
      footer={others > 0 ? (
        <span className="muted">
          {count(others, `other ${copy.noun}`, `other ${copy.plural}`)}: {formatMoney(flows.otherCents, { trimWholeCents: true })} of {formatMoney(flows.total, { trimWholeCents: true })}
        </span>
      ) : undefined}
    >
      <RankedBars
        formatValue={(value) => formatMoney(value)}
        rows={rows}
        tone={direction}
        ariaLabel={`${copy.title} by ${directionWords}`}
        linkLabel={(row) => `${row.label}: ${formatMoney(row.value, { trimWholeCents: true })}. Show these transactions`}
      />
    </ChartCard>
  );
}
