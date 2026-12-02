/**
 * Sales tax codes for money going out (bills, expense claims, bank lines) and
 * money coming in outside invoices (coded bank deposits).
 *
 * Invoices keep their own tax picks (shared/invoiceMoney.ts,
 * INVOICE_TAX_CHOICES); this module reuses the same tax arithmetic
 * (`computeInvoiceMoneyTotals`) so a line taxed "GST 5% + PST 7%" splits the
 * same way on a bill as it does on an invoice: every tax is worked out on the
 * pre-tax amount, never tax on tax, and a tax-included amount has the taxes
 * taken out together and split by rate.
 *
 * Rules (sources in docs/finance/gst-purchases-and-returns.md):
 * - GST is 5%. HST is the federal part (5%) plus a provincial part:
 *   Ontario 13%, Nova Scotia 14% (from April 1, 2025), New Brunswick,
 *   Newfoundland and Labrador and Prince Edward Island 15%.
 *   CRA, "GST/HST rates": https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/gst-hst-businesses/charge-collect-which-rate/calculator.html
 * - GST/HST paid on purchases for commercial activities can be claimed back
 *   as input tax credits (ITCs) by a registrant (RC4022, "Input tax credits").
 *   An exempt purchase or a zero-rated purchase carries no GST/HST, so there
 *   is nothing to claim.
 * - B.C. PST (7%) is not recoverable: it is part of what the purchase costs.
 *   Taxable goods, software and related services bought without PST being
 *   charged must be self-assessed and paid to the province
 *   (B.C. Bulletin PST 001 / "Self-assess PST" guidance).
 *
 * Money is integer cents. Pure TypeScript.
 */
import { allocateMoney, computeInvoiceMoneyTotals, type InvoiceLineTax } from "../invoiceMoney";

export type TaxPart = "gst" | "hst" | "pst";

export type TaxCodeComponent = {
  /** The label used on invoices too ("GST", "HST", "PST"). */
  label: "GST" | "HST" | "PST";
  ratePercent: number;
  part: TaxPart;
};

export type SalesTaxCodeId =
  | "GST"
  | "GST_PST_BC"
  | "PST_BC"
  | "HST_ON"
  | "HST_NS"
  | "HST_NB"
  | "HST_NL"
  | "HST_PE"
  | "ZERO_RATED"
  | "EXEMPT"
  | "OUT_OF_SCOPE"
  | "PST_SELF_ASSESS_BC";

export type SalesTaxCode = {
  id: SalesTaxCodeId;
  /** Plain label for pickers. */
  label: string;
  /** A short line for the picker's hint. */
  hint: string;
  /** What kind of supply this is on a GST/HST return. */
  supply: "taxable" | "zero_rated" | "exempt" | "out_of_scope";
  components: readonly TaxCodeComponent[];
  /** The HST province, for the provincial part of HST (and the rebate's provincial part). */
  province?: "ON" | "NS" | "NB" | "NL" | "PE";
  /** B.C. PST the organization owes on this purchase itself (none was charged). */
  selfAssessPstPercent?: number;
  /** Which sides of the books this code is offered on. */
  sides: ReadonlyArray<"purchase" | "sale">;
};

/** Federal part of HST, and the GST rate (Excise Tax Act s. 165(1); RC4022 "Rates"). */
export const FEDERAL_RATE_PERCENT = 5;
/** B.C. PST general rate (Provincial Sales Tax Act; B.C. Bulletin PST 001). */
export const BC_PST_RATE_PERCENT = 7;

export const SALES_TAX_CODES: readonly SalesTaxCode[] = [
  { id: "GST", label: "GST 5%", hint: "Most B.C. purchases of services.", supply: "taxable", components: [{ label: "GST", ratePercent: 5, part: "gst" }], sides: ["purchase", "sale"] },
  { id: "GST_PST_BC", label: "GST 5% + PST 7%", hint: "Most goods and software bought in B.C.", supply: "taxable", components: [{ label: "GST", ratePercent: 5, part: "gst" }, { label: "PST", ratePercent: 7, part: "pst" }], sides: ["purchase", "sale"] },
  { id: "PST_BC", label: "PST 7% only", hint: "A supplier that charged PST but no GST.", supply: "taxable", components: [{ label: "PST", ratePercent: 7, part: "pst" }], sides: ["purchase", "sale"] },
  { id: "HST_ON", label: "HST 13% (Ontario)", hint: "Use when Ontario is the place of supply.", supply: "taxable", province: "ON", components: [{ label: "HST", ratePercent: 13, part: "hst" }], sides: ["purchase", "sale"] },
  { id: "HST_NS", label: "HST 14% (Nova Scotia)", hint: "Use for supplies subject to the 14% Nova Scotia rate from April 1, 2025.", supply: "taxable", province: "NS", components: [{ label: "HST", ratePercent: 14, part: "hst" }], sides: ["purchase", "sale"] },
  { id: "HST_NB", label: "HST 15% (New Brunswick)", hint: "Use when New Brunswick is the place of supply.", supply: "taxable", province: "NB", components: [{ label: "HST", ratePercent: 15, part: "hst" }], sides: ["purchase", "sale"] },
  { id: "HST_NL", label: "HST 15% (Newfoundland and Labrador)", hint: "Use when Newfoundland and Labrador is the place of supply.", supply: "taxable", province: "NL", components: [{ label: "HST", ratePercent: 15, part: "hst" }], sides: ["purchase", "sale"] },
  { id: "HST_PE", label: "HST 15% (Prince Edward Island)", hint: "Use when Prince Edward Island is the place of supply.", supply: "taxable", province: "PE", components: [{ label: "HST", ratePercent: 15, part: "hst" }], sides: ["purchase", "sale"] },
  { id: "ZERO_RATED", label: "Zero-rated (0%)", hint: "Taxable at 0%, such as basic groceries or exports.", supply: "zero_rated", components: [], sides: ["purchase", "sale"] },
  { id: "EXEMPT", label: "Exempt (no GST)", hint: "Such as most rent on homes, bank fees and insurance.", supply: "exempt", components: [], sides: ["purchase", "sale"] },
  { id: "OUT_OF_SCOPE", label: "Not a sale (no GST)", hint: "Donations, grants, wages and transfers.", supply: "out_of_scope", components: [], sides: ["purchase", "sale"] },
  { id: "PST_SELF_ASSESS_BC", label: "PST 7% to self-assess", hint: "Taxable goods or software bought without PST, such as from outside B.C.", supply: "taxable", components: [], selfAssessPstPercent: 7, sides: ["purchase"] },
];

const BY_ID = new Map<string, SalesTaxCode>(SALES_TAX_CODES.map((code) => [code.id, code]));

export function salesTaxCode(id: string | null | undefined): SalesTaxCode | undefined {
  return id ? BY_ID.get(id) : undefined;
}

export function isSalesTaxCodeId(value: unknown): value is SalesTaxCodeId {
  return typeof value === "string" && BY_ID.has(value);
}

/** Throws on an unknown code; returns undefined for an empty one. */
export function cleanTaxCode(value: unknown, side: "purchase" | "sale" = "purchase"): SalesTaxCodeId | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const code = salesTaxCode(String(value));
  if (!code) throw new Error("Choose a tax code from the list.");
  if (!code.sides.includes(side)) throw new Error(`${code.label} can't be used on money coming in.`);
  return code.id;
}

export function taxCodesFor(side: "purchase" | "sale"): SalesTaxCode[] {
  return SALES_TAX_CODES.filter((code) => code.sides.includes(side));
}

/** One line's taxes, in cents. Every amount has the line's sign. */
export type LineTaxSplit = {
  code: SalesTaxCodeId | null;
  supply: SalesTaxCode["supply"] | null;
  /** What was paid (or received), tax charged included. */
  grossCents: number;
  /** Before any tax. */
  netCents: number;
  /** GST charged, or the federal part of HST. */
  gstCents: number;
  /** The provincial part of HST. */
  hstProvincialCents: number;
  province?: SalesTaxCode["province"];
  /** B.C. PST charged by the supplier. */
  pstCents: number;
  /** B.C. PST the organization must self-assess (not included in gross). */
  selfAssessPstCents: number;
  /** All tax charged: gst + hstProvincial + pst. */
  taxCents: number;
};

const sign = (value: number) => (value < 0 ? -1 : 1);

/**
 * Split one amount by its tax code. `taxIncluded` says the amount already
 * contains the tax (a receipt total, a bank line); otherwise the tax is added
 * on top. A line without a code is all net, with no tax.
 */
export function splitLineTax(amountCents: number, codeId: string | null | undefined, taxIncluded = true): LineTaxSplit {
  if (!Number.isSafeInteger(amountCents)) throw new Error("Amounts must be whole cents.");
  const code = salesTaxCode(codeId);
  const empty: LineTaxSplit = { code: code?.id ?? null, supply: code?.supply ?? null, grossCents: amountCents, netCents: amountCents, gstCents: 0, hstProvincialCents: 0, pstCents: 0, selfAssessPstCents: 0, taxCents: 0 };
  if (!code) return empty;
  const s = sign(amountCents);
  const absolute = Math.abs(amountCents);
  if (code.selfAssessPstPercent) {
    const totals = computeInvoiceMoneyTotals([{ quantity: 1, unitPriceCents: absolute, taxRatePercent: code.selfAssessPstPercent, taxLabel: "PST", taxMode: "exclusive" }]);
    return { ...empty, selfAssessPstCents: s * totals.taxCents };
  }
  if (!code.components.length) return empty;
  const [first, ...rest] = code.components;
  const totals = computeInvoiceMoneyTotals([{
    quantity: 1,
    unitPriceCents: absolute,
    taxRatePercent: first.ratePercent,
    taxLabel: first.label,
    additionalTaxes: rest.map((tax): InvoiceLineTax => ({ label: tax.label, ratePercent: tax.ratePercent })),
    taxMode: taxIncluded ? "inclusive" : "exclusive",
  }]);
  const cents = (label: string) => totals.taxes.filter((tax) => tax.label === label).reduce((sum, tax) => sum + tax.cents, 0);
  const hst = cents("HST");
  const hstComponent = code.components.find((component) => component.part === "hst");
  // The federal part of HST is 5 points of the combined rate; the rest is the provincial part.
  const [hstFederal, hstProvincial] = hst && hstComponent ? allocateMoney(hst, [FEDERAL_RATE_PERCENT, hstComponent.ratePercent - FEDERAL_RATE_PERCENT]) : [0, 0];
  const gst = cents("GST") + hstFederal;
  const pst = cents("PST");
  const net = totals.lineNetCents[0];
  return {
    ...empty,
    grossCents: s * (net + gst + hstProvincial + pst),
    netCents: s * net,
    gstCents: s * gst,
    hstProvincialCents: s * hstProvincial,
    ...(code.province ? { province: code.province } : {}),
    pstCents: s * pst,
    taxCents: s * (gst + hstProvincial + pst),
  };
}

/** GST/HST on the line (federal and provincial parts together). */
export function gstHstCents(split: Pick<LineTaxSplit, "gstCents" | "hstProvincialCents">): number {
  return split.gstCents + split.hstProvincialCents;
}

/**
 * How a purchase line lands in the books: the cost (everything not claimed
 * back, PST included) and the input tax credit. `claimItc` is false when the
 * organization isn't a GST/HST registrant, uses the charities' net tax
 * method, or the purchase is for exempt activities (RC4022 "Input tax
 * credits"; RC4082 "Net tax calculation for charities").
 */
export function purchaseCostAndItc(split: LineTaxSplit, claimItc: boolean): { costCents: number; itcCents: number } {
  const itcCents = claimItc ? gstHstCents(split) : 0;
  return { costCents: split.grossCents - itcCents, itcCents };
}

/** A line as stored on a bill, bank split or claim. */
export type TaxedLine = { amountCents: number; taxCode?: string | null; taxIncluded?: boolean | null };

/** The line's total with tax (tax-excluded lines add their tax on top). */
export function lineGrossCents(line: TaxedLine): number {
  if (!line.taxCode) return Math.round(Number(line.amountCents) || 0);
  return splitLineTax(Math.round(Number(line.amountCents) || 0), line.taxCode, line.taxIncluded !== false).grossCents;
}

/** "GST 5%", or "" without a code. */
export function taxCodeLabel(id: string | null | undefined): string {
  return salesTaxCode(id)?.label ?? "";
}
