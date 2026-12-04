import { useMemo } from "react";
import { ChartCard, TimeSeriesChart, formatMonth, formatMonthLong, type ChartSeries } from "../../components/charts";
import { formatMoney } from "../../lib/money";
import { payrollMonthlyCost } from "../../../shared/payrollReports";
import type { PayRunRow } from "../businessRegisters/types";

const SERIES: ChartSeries[] = [{ key: "total", label: "Total payroll cost", color: "var(--dv-cat-1)", variant: "area" }];

/** Total payroll cost (gross plus employer CPP and EI) per month, last twelve months. */
export function PayrollCostChart({ runs, today, loading }: { runs: PayRunRow[]; today: string; loading: boolean }) {
  const months = useMemo(() => {
    if (!today) return [];
    const withCurrent = payrollMonthlyCost(runs, today);
    if (withCurrent[withCurrent.length - 1]?.runs) return withCurrent;
    // Nothing paid yet this month: end at last month, or the line would read as a drop to zero.
    const lastMonthEnd = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, 0)).toISOString().slice(0, 10);
    return payrollMonthlyCost(runs, lastMonthEnd);
  }, [runs, today]);
  const total = months.reduce((sum, month) => sum + month.totalCents, 0);
  return (
    <ChartCard
      title="Payroll cost by month"
      subtitle="Gross pay plus employer CPP and EI, last 12 months"
      headingLevel={3}
      height={180}
      loading={loading}
      empty={!loading && total === 0}
      emptyMessage="No pay runs in the last 12 months yet."
      table={{
        caption: "Payroll cost by month",
        columns: [
          { key: "month", label: "Month" },
          { key: "gross", label: "Gross pay", numeric: true },
          { key: "employer", label: "Employer CPP and EI", numeric: true },
          { key: "total", label: "Total", numeric: true },
        ],
        rows: months.map((month) => ({ month: formatMonthLong(month.date), gross: formatMoney(month.grossCents), employer: formatMoney(month.employerCents), total: formatMoney(month.totalCents) })),
      }}
    >
      <TimeSeriesChart
        data={months.map((month) => ({ date: month.date, total: month.totalCents }))}
        series={SERIES}
        height={180}
        includeZero
        formatDate={(date) => formatMonth(date, true)}
        ariaLabel={`Total payroll cost per month for the last 12 months, ${formatMoney(total)} in all`}
      />
    </ChartCard>
  );
}
