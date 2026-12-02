import { Select, type SelectOption } from "../../../components/Select";
import { Money } from "../../../components/Money";
import { salesTaxCode, splitLineTax, taxCodesFor, type SalesTaxCodeId } from "../../../../shared/salesTax/taxCodes";

/** The tax codes as select options for money going out (purchases) or coming in (sales). */
export function taxCodeOptions(side: "purchase" | "sale"): SelectOption<SalesTaxCodeId>[] {
  return taxCodesFor(side).map((code) => ({ value: code.id, label: code.label, hint: code.hint, keywords: code.id.replace(/_/g, " ") }));
}

/** "GST $5.00 · PST $7.00" for a line, or nothing when the code carries no tax. */
export function TaxBreakdown({ amountCents, taxCode, taxIncluded }: { amountCents: number; taxCode: string; taxIncluded: boolean }) {
  if (!taxCode || !amountCents) return null;
  // Shown as positive amounts: money in or out is clear from where the line sits.
  const split = splitLineTax(Math.abs(amountCents), taxCode, taxIncluded);
  const parts: Array<{ label: string; cents: number }> = [];
  if (split.hstProvincialCents) parts.push({ label: "HST", cents: split.gstCents + split.hstProvincialCents });
  else if (split.gstCents) parts.push({ label: "GST", cents: split.gstCents });
  if (split.pstCents) parts.push({ label: "PST", cents: split.pstCents });
  if (split.selfAssessPstCents) parts.push({ label: "PST to self-assess", cents: split.selfAssessPstCents });
  if (!parts.length) return null;
  return (
    <span className="tax-breakdown muted">
      {parts.map((part, index) => (
        <span key={part.label}>
          {index > 0 && " · "}
          {part.label} <Money cents={part.cents} />
        </span>
      ))}
      {!taxIncluded && split.taxCents > 0 && (
        <span>
          {" · "}total <Money cents={split.grossCents} />
        </span>
      )}
    </span>
  );
}

/**
 * The tax on one line: the code, whether the amount already includes the tax,
 * and what that works out to. Used by bill lines, expense claims and bank
 * transaction splits.
 */
export function TaxCodeControls({
  side,
  taxCode,
  taxIncluded,
  amountCents,
  onChange,
  disabled,
  label,
  showIncluded = true,
  noItc,
}: {
  side: "purchase" | "sale";
  taxCode: string;
  taxIncluded: boolean;
  amountCents: number;
  onChange: (patch: { taxCode?: string; taxIncluded?: boolean; noItc?: boolean }) => void;
  disabled?: boolean;
  /** Accessible name of the select, e.g. "Tax for line 2". */
  label: string;
  /** Offer "Amount includes tax" (bank amounts always include it). */
  showIncluded?: boolean;
  noItc?: boolean;
}) {
  return (
    <span className="tax-controls">
      <span className="tax-controls__code">
        <Select<SalesTaxCodeId>
          value={(taxCode || "") as SalesTaxCodeId | ""}
          onChange={(value) => onChange({ taxCode: value, ...(!value ? { noItc: false } : {}) })}
          options={taxCodeOptions(side)}
          placeholder="No tax code"
          clearable
          clearLabel="No tax code"
          size="sm"
          menuMinWidth={260}
          disabled={disabled}
          aria-label={label}
          sheetTitle="Tax"
        />
      </span>
      {showIncluded && taxCode && (
        <label className="tax-controls__included">
          <input type="checkbox" checked={taxIncluded} disabled={disabled} onChange={(event) => onChange({ taxIncluded: event.target.checked })} />
          <span>Amount includes tax</span>
        </label>
      )}
      {side === "purchase" && noItc !== undefined && salesTaxCode(taxCode)?.components.some((part) => part.part !== "pst") && (
        <label className="tax-controls__included">
          <input type="checkbox" checked={noItc} disabled={disabled} onChange={(event) => onChange({ noItc: event.target.checked })} />
          <span>Exclude from input tax credits</span>
        </label>
      )}
      <TaxBreakdown amountCents={amountCents} taxCode={taxCode} taxIncluded={showIncluded ? taxIncluded : true} />
    </span>
  );
}
