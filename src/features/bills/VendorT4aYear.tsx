import { useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { useNavigate } from "react-router-dom";
import { FileText } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../convex/_generated/dataModel";
import { FIELD_TYPES, RecordListTable, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import { Badge, EmptyState } from "../../components/ui";
import { Select } from "../../components/Select";
import { Money } from "../../components/Money";
import { formatDate, pluralize } from "../../lib/format";
import { formatMoney } from "../../lib/money";
import { T4A_PAYMENT_KIND_LABELS, T4A_REPORTING_THRESHOLD_CENTS, type T4aPaymentKind, type T4aYearRow } from "../../../shared/t4aSlips";

/** What bills:t4aYear returns. */
export type T4aYearData = {
  year: number;
  thresholdCents: number;
  rows: Array<T4aYearRow & { slip: { fees: string; other: string; commission: string } }>;
};

/** Where "Use for T4A slips" leaves the chosen vendors for the payroll T4A export (ids only, never personal details). */
export function t4aHandoffKey(societyId: string, year: number) {
  return `societyer:t4a-vendors:${societyId}:${year}`;
}

const TABLE = staticRecordTable({
  id: "vendor-t4a-year",
  nameSingular: "t4aVendor",
  namePlural: "t4aVendors",
  labelSingular: "T4A vendor",
  labelPlural: "T4A vendors",
  labelIdentifierFieldName: "name",
  fields: [
    { name: "name", label: "Vendor", fieldType: FIELD_TYPES.TEXT, size: 220, config: { groupable: false } },
    { name: "kindLabel", label: "Reports", fieldType: FIELD_TYPES.TEXT, size: 230 },
    { name: "reportableCents", label: "For the slip", fieldType: FIELD_TYPES.CURRENCY, size: 140, config: { isCents: true } },
    { name: "billCents", label: "Bill payments", fieldType: FIELD_TYPES.CURRENCY, size: 140, config: { isCents: true } },
    { name: "payoutCents", label: "Payouts", fieldType: FIELD_TYPES.CURRENCY, size: 120, config: { isCents: true } },
    { name: "claimCents", label: "Reimbursements (not counted)", fieldType: FIELD_TYPES.CURRENCY, size: 150, isVisible: false, config: { isCents: true } },
    { name: "flags", label: "Check", fieldType: FIELD_TYPES.TEXT, size: 300, config: { groupable: false } },
    { name: "paymentCount", label: "Payments", fieldType: FIELD_TYPES.NUMBER, size: 100, isVisible: false },
  ],
});

type Record_ = {
  _id: string;
  name: string;
  kindLabel: string;
  reportableCents: number;
  billCents: number;
  payoutCents: number;
  claimCents: number;
  flags: string;
  paymentCount: number;
  row: T4aYearData["rows"][number];
};

function flagsOf(row: T4aYearRow): string[] {
  return [
    row.overThreshold ? `Over ${formatMoney(T4A_REPORTING_THRESHOLD_CENTS, { trimWholeCents: true })}` : "",
    row.missingTaxNumber ? (row.vendor.recipientType === "business" ? "No business number" : "No SIN") : "",
    row.missingAddress ? "No slip address" : "",
  ].filter(Boolean);
}

/**
 * The year-end T4A list: each vendor flagged for a slip with what it was paid
 * in the calendar year (bill payments by payment date and confirmed payouts;
 * reimbursements are listed but not counted), marked when over CRA's $500
 * threshold and when the SIN, business number or address is missing.
 * "Use for T4A slips" opens the payroll T4A export with the chosen vendors
 * added to its recipient list for review.
 */
export function VendorT4aYear({ societyId, today, onOpenVendor }: { societyId: string; today: string; onOpenVendor: (id: string) => void }) {
  const navigate = useNavigate();
  const thisYear = Number(today.slice(0, 4));
  // Slips are due at the end of February, so early in the year the list starts on last year.
  const [year, setYear] = useState(Number(today.slice(5, 7)) <= 4 ? thisYear - 1 : thisYear);
  const data = useQuery(api.bills.t4aYear, { societyId: societyId as Id<"societies">, year }) as T4aYearData | undefined;
  const records = useMemo<Record_[]>(() => (data?.rows ?? []).map((row) => ({
    _id: row.vendor._id,
    name: row.vendor.name,
    kindLabel: T4A_PAYMENT_KIND_LABELS[row.vendor.paymentKind as T4aPaymentKind],
    reportableCents: row.reportableCents,
    billCents: row.billCents,
    payoutCents: row.payoutCents,
    claimCents: row.claimCents,
    flags: flagsOf(row).join(", "),
    paymentCount: row.payments.length,
    row,
  })), [data]);
  const over = records.filter((record) => record.row.overThreshold);

  const useForSlips = (ids: string[]) => {
    try {
      window.sessionStorage.setItem(t4aHandoffKey(societyId, year), JSON.stringify(ids));
    } catch {
      // Storage unavailable: the export still offers the vendors itself.
    }
    navigate(`/app/payroll/calculator?tab=filings&t4aVendors=${year}`);
  };

  return (
    <section className="vendor-t4a-year" aria-labelledby="t4a-year-title">
      <div className="vendor-t4a-year__head">
        <div>
          <h2 id="t4a-year-title" className="card__title">T4A slips for {year}</h2>
          <p className="muted">
            Vendors flagged for a T4A, with what they were paid in {year}. CRA expects a slip for more than {formatMoney(T4A_REPORTING_THRESHOLD_CENTS, { trimWholeCents: true })} in the year.
            Reversed payments and vendor credits aren't counted; reimbursements are listed but not counted.
          </p>
        </div>
        <div className="vendor-t4a-year__controls">
          <Select<string> value={String(year)} onChange={(value) => setYear(Number(value))} options={[thisYear, thisYear - 1, thisYear - 2, thisYear - 3].map((value) => ({ value: String(value), label: String(value) }))} aria-label="Calendar year" />
          <button type="button" className="btn btn--accent" disabled={!over.length} onClick={() => useForSlips(over.map((record) => record._id))}>
            <FileText size={12} aria-hidden="true" /> Use {over.length ? pluralize(over.length, "vendor") : "vendors"} over {formatMoney(T4A_REPORTING_THRESHOLD_CENTS, { trimWholeCents: true })} for T4A slips
          </button>
        </div>
      </div>
      <RecordListTable<Record_>
        variant="card"
        table={TABLE}
        tableId={`vendor-t4a-${year}`}
        label={`T4A vendors ${year}`}
        icon={<FileText size={14} />}
        records={records}
        loading={data === undefined}
        onOpen={(record) => onOpenVendor(record._id)}
        bulkActions={[{ id: "t4a-use", label: "Use for T4A slips", icon: <FileText size={12} aria-hidden="true" />, onRun: (ids) => useForSlips(ids) }]}
        bulkSummary={(selected) => <Money cents={selected.reduce((sum, record) => sum + record.reportableCents, 0)} />}
        renderCell={({ record, field }) => {
          if (field.name === "flags") {
            const flags = flagsOf(record.row);
            return flags.length ? <span className="vendor-t4a-year__flags">{flags.map((flag) => <Badge key={flag} tone={flag.startsWith("Over") ? "info" : "warn"}>{flag}</Badge>)}</span> : <span className="muted">Below the threshold</span>;
          }
          return undefined;
        }}
        renderPhoneCard={(record, { open, selecting }) => (
          <RecordTablePhoneCard
            title={<span className="bill-card__head"><span className="bill-card__vendor">{record.name}</span><Money cents={record.reportableCents} />{record.row.overThreshold ? <Badge tone="info">Over $500</Badge> : null}</span>}
            recordName={record.name}
            meta={[record.kindLabel, pluralize(record.paymentCount, "payment")]}
            detail={flagsOf(record.row).filter((flag) => !flag.startsWith("Over"))}
            onOpen={open}
            selecting={selecting}
          />
        )}
        emptyState={
          <EmptyState
            icon={<FileText size={20} />}
            title="No vendors flagged for a T4A"
            description="Open a vendor you pay for services or honoraria and choose Issue a T4A. Their payments for the year are totalled here."
          />
        }
      />
      {records.some((record) => record.row.payments.length) && (
        <details className="vendor-t4a-year__detail">
          <summary>Every payment counted</summary>
          <ul className="batch-files">
            {records.flatMap((record) => record.row.payments.map((payment, index) => (
              <li key={`${record._id}-${index}`}>{record.name} · {formatDate(payment.date)} · {payment.source === "bill" ? payment.label : payment.source === "payout" ? `Payout: ${payment.label}` : `Reimbursement (not counted): ${payment.label}`} · <Money cents={payment.amountCents} /></li>
            )))}
          </ul>
        </details>
      )}
    </section>
  );
}
