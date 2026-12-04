import { useState, type ReactNode } from "react";
import { Check, ChevronDown, SlidersHorizontal, X } from "lucide-react";
import { Menu, type MenuSection } from "../../../components/Menu";
import { Select, type SelectOption } from "../../../components/Select";
import { useIsMobile } from "../../../lib/useIsMobile";
import { LEDGER_SOURCE_KINDS, LEDGER_SOURCE_LABELS, type LedgerSourceKind } from "../../../../shared/booksReports";
import { ReportControl } from "../components/FinanceReportControls";
import { useInReportOptions } from "./ReportToolbar";

const ADD = "";

/** Chosen values as removable chips, plus a searchable picker that adds one more. */
function ChipPicker({ label, addLabel, options, value, onChange }: {
  label: string;
  addLabel: string;
  options: SelectOption[];
  value: string[];
  onChange: (next: string[]) => void;
}) {
  const chosen = new Set(value);
  const names = new Map(options.map((option) => [option.value, String(option.label)]));
  const remaining = options.filter((option) => !chosen.has(option.value));
  return (
    <div className="books-report-toolbar__group ledger-chips" role="group" aria-label={label}>
      <span className="finance-report-control__label">{label}</span>
      {value.map((id) => (
        <span key={id} className="ledger-chips__chip">
          <span className="ledger-chips__name">{names.get(id) ?? "Removed"}</span>
          <button type="button" className="ledger-chips__remove" aria-label={`Remove ${names.get(id) ?? "this choice"}`} onClick={() => onChange(value.filter((other) => other !== id))}>
            <X size={12} aria-hidden="true" />
          </button>
        </span>
      ))}
      {remaining.length > 0 && (
        <Select
          size="sm"
          searchable
          value={ADD}
          placeholder={value.length ? "Add another" : addLabel}
          onChange={(next) => next && onChange([...value, next])}
          options={remaining}
          menuMinWidth={260}
          aria-label={addLabel}
        />
      )}
    </div>
  );
}

/** Source filter: invoices, bills, payroll, bank, manual entries, other. */
function SourceControl({ value, onChange }: { value: LedgerSourceKind[]; onChange: (next: LedgerSourceKind[]) => void }) {
  const chosen = new Set(value);
  const sections: MenuSection[] = [
    ...(value.length ? [{ id: "clear", items: [{ id: "clear", label: "Every source", icon: <X size={12} aria-hidden="true" />, onSelect: () => onChange([]) }] }] : []),
    {
      id: "sources",
      items: LEDGER_SOURCE_KINDS.map((kind) => ({
        id: kind,
        label: LEDGER_SOURCE_LABELS[kind],
        icon: chosen.has(kind) ? <Check size={12} aria-hidden="true" /> : <span className="ledger-chips__blank" aria-hidden="true" />,
        onSelect: () => onChange(chosen.has(kind) ? value.filter((other) => other !== kind) : [...value, kind]),
      })),
    },
  ];
  const summary = value.length === 0 ? "Every source" : value.length === 1 ? LEDGER_SOURCE_LABELS[value[0]] : `${LEDGER_SOURCE_LABELS[value[0]]} +${value.length - 1}`;
  return (
    <div className="books-report-toolbar__group">
      <span className="finance-report-control__label" id="ledger-source-label">Source</span>
      <Menu
        label="Source filter"
        sheetTitle="Filter by source"
        minWidth={220}
        sections={sections}
        trigger={
          <button type="button" className="btn btn--sm books-report-toolbar__tags" aria-labelledby="ledger-source-label ledger-source-value">
            <span id="ledger-source-value">{summary}</span> <ChevronDown size={12} aria-hidden="true" />
          </button>
        }
      />
    </div>
  );
}

function centsFromText(text: string): number | null {
  const cleaned = text.replace(/[$,\s]/g, "");
  if (!cleaned) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) : null;
}

const textFromCents = (cents: number | null) => (cents == null ? "" : (cents / 100).toFixed(2).replace(/\.00$/, ""));

/** Dollar box that applies on blur or Enter. */
function AmountInput({ label, value, onChange }: { label: string; value: number | null; onChange: (cents: number | null) => void }) {
  const [text, setText] = useState(textFromCents(value));
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    setText(textFromCents(value));
  }
  const commit = () => {
    const cents = centsFromText(text);
    setText(textFromCents(cents));
    if (cents !== value) onChange(cents);
  };
  return (
    <ReportControl label={label}>
      <input
        className="input input--money ledger-amount"
        inputMode="decimal"
        placeholder={label === "Min amount" ? "0.00" : "Any"}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
        }}
      />
    </ReportControl>
  );
}

export type LedgerFilterValues = {
  accountIds: string[];
  counterpartyIds: string[];
  sources: LedgerSourceKind[];
  minAmountCents: number | null;
  maxAmountCents: number | null;
};

/**
 * The general ledger's own filters: accounts (several), vendor or customer,
 * source and an amount range. On phones they fold into one Filters button so
 * the ledger stays near the top.
 */
export function LedgerFilterControls({ accounts, counterparties, values, onAccounts, onCounterparties, onSources, onAmount, extra }: {
  accounts: SelectOption[];
  counterparties: SelectOption[];
  values: LedgerFilterValues;
  onAccounts: (next: string[]) => void;
  onCounterparties: (next: string[]) => void;
  onSources: (next: LedgerSourceKind[]) => void;
  onAmount: (min: number | null, max: number | null) => void;
  extra?: ReactNode;
}) {
  const isMobile = useIsMobile();
  const inOptions = useInReportOptions();
  const controls = (
    <>
      <ChipPicker label="Accounts" addLabel="All accounts" options={accounts} value={values.accountIds} onChange={onAccounts} />
      {(counterparties.length > 0 || values.counterpartyIds.length > 0) && (
        <ChipPicker label="Vendor or customer" addLabel="Any vendor or customer" options={counterparties} value={values.counterpartyIds} onChange={onCounterparties} />
      )}
      <SourceControl value={values.sources} onChange={onSources} />
      <AmountInput label="Min amount" value={values.minAmountCents} onChange={(cents) => onAmount(cents, values.maxAmountCents)} />
      <AmountInput label="Max amount" value={values.maxAmountCents} onChange={(cents) => onAmount(values.minAmountCents, cents)} />
      {extra}
    </>
  );
  const active = values.accountIds.length + values.counterpartyIds.length + values.sources.length + (values.minAmountCents != null ? 1 : 0) + (values.maxAmountCents != null ? 1 : 0);
  return (
    <div className="books-report-toolbar" role="group" aria-label="Ledger filters">
      {isMobile && !inOptions ? (
        <details className="books-report-filters">
          <summary className="btn btn--sm">
            <SlidersHorizontal size={12} aria-hidden="true" /> Accounts and lines{active > 0 && <span className="books-report-filters__count">{active}</span>}
          </summary>
          <div className="books-report-filters__body">{controls}</div>
        </details>
      ) : controls}
    </div>
  );
}
