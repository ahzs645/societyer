/**
 * Sales tax settings and the filed-return lock, kept small so the bill,
 * expense-claim, bank-line and invoice handlers can import them without the
 * whole worksheet module (shared/functions/salesTax.ts).
 *
 * A GST/HST or PST return marked as filed locks its period: anything that
 * would change the figures it was filed with (approving a taxed bill dated in
 * it, changing a bank line's tax, issuing a taxed invoice) is refused until
 * an Owner or Admin reopens the return. Cancelling a bill or voiding an
 * invoice is still allowed: it is dated when it happens, so it lands on the
 * return that is open then, as CRA expects corrections to be reported
 * (RC4022, "Correcting a return" / adjustments on lines 104 and 107).
 */
import type { PortableDoc, PortableQueryCtx } from "../portable/ctx";
import { isGstFrequency, isPstFrequency, type GstFrequency, type PstFrequency } from "../salesTax/periods";
import { computeInvoiceTotals, type InvoiceDiscount, type InvoiceLine } from "../invoicing";
import type { InvoiceMoneyOptions } from "../invoiceMoney";

export const GST_METHODS = ["regular", "charity_net_tax"] as const;
export type GstMethod = (typeof GST_METHODS)[number];

export const PUBLIC_SERVICE_BODIES = ["none", "charity", "qualifying_npo", "npo", "municipality", "university", "public_college", "school_authority", "hospital"] as const;
export type PublicServiceBody = (typeof PUBLIC_SERVICE_BODIES)[number];

export type SalesTaxSettings = {
  gstRegistered: boolean;
  gstFrequency: GstFrequency;
  gstMethod: GstMethod;
  pstRegistered: boolean;
  pstFrequency: PstFrequency;
  publicServiceBody: PublicServiceBody;
  /** False until someone saves the settings. */
  saved: boolean;
};

export type SalesTaxSettingsRow = PortableDoc & {
  societyId: string;
  gstRegistered?: boolean;
  gstFrequency?: string;
  gstMethod?: string;
  pstRegistered?: boolean;
  pstFrequency?: string;
  publicServiceBody?: string;
  fundingYears?: Array<{ fiscalYearEnd: string; governmentFundingCents: number; totalRevenueCents: number }>;
  createdAtISO: string;
  updatedAtISO: string;
};

export type SalesTaxReturnRow = PortableDoc & {
  societyId: string;
  kind: string;
  periodStart: string;
  periodEnd: string;
  status: string;
  filedDate: string;
  reference?: string;
};

export const RETURN_KIND_LABEL: Record<string, string> = { gst_hst: "GST/HST return", bc_pst: "PST return", psb_rebate: "Public service bodies' rebate" };

export async function salesTaxSettingsRow(ctx: PortableQueryCtx, societyId: string): Promise<SalesTaxSettingsRow | null> {
  const rows = await ctx.db.query<SalesTaxSettingsRow>("salesTaxSettings").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  return rows.sort((a, b) => String(b.updatedAtISO ?? "").localeCompare(String(a.updatedAtISO ?? "")))[0] ?? null;
}

/**
 * The settings with defaults: not registered until someone says so (so no
 * input tax credits are taken without a registration), yearly GST/HST
 * returns (CRA assigns annual periods to most small registrants, RC4022
 * "Reporting periods"), the regular method, and quarterly PST.
 */
export function salesTaxSettingsOf(row: SalesTaxSettingsRow | null): SalesTaxSettings {
  return {
    gstRegistered: row?.gstRegistered === true,
    gstFrequency: isGstFrequency(row?.gstFrequency) ? row!.gstFrequency as GstFrequency : "annual",
    gstMethod: row?.gstMethod === "charity_net_tax" ? "charity_net_tax" : "regular",
    pstRegistered: row?.pstRegistered === true,
    pstFrequency: isPstFrequency(row?.pstFrequency) ? row!.pstFrequency as PstFrequency : "quarterly",
    publicServiceBody: (PUBLIC_SERVICE_BODIES as readonly string[]).includes(String(row?.publicServiceBody)) ? row!.publicServiceBody as PublicServiceBody : "none",
    saved: Boolean(row),
  };
}

export async function loadSalesTaxSettings(ctx: PortableQueryCtx, societyId: string): Promise<SalesTaxSettings> {
  return salesTaxSettingsOf(await salesTaxSettingsRow(ctx, societyId));
}

/**
 * Whether GST/HST paid is claimed back as input tax credits: only a
 * registrant claims ITCs (RC4022, "Input tax credits"), and a charity on the
 * net tax calculation claims none on ordinary purchases (RC4082, "Net tax
 * calculation for charities"); its GST/HST paid stays in the cost and can go
 * on the rebate claim instead.
 */
export function claimsItc(settings: Pick<SalesTaxSettings, "gstRegistered" | "gstMethod">): boolean {
  return settings.gstRegistered && settings.gstMethod === "regular";
}

export async function filedTaxReturns(ctx: PortableQueryCtx, societyId: string): Promise<SalesTaxReturnRow[]> {
  const rows = await ctx.db.query<SalesTaxReturnRow>("salesTaxReturns").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  return rows.filter((row) => row.status === "filed");
}

/** The filed return (GST/HST or PST) whose period holds `date`, if any. */
export function lockingReturn(returns: readonly SalesTaxReturnRow[], date: string, kinds: readonly string[] = ["gst_hst", "bc_pst"]): SalesTaxReturnRow | undefined {
  return returns.find((row) => kinds.includes(row.kind) && row.status === "filed" && date >= row.periodStart && date <= row.periodEnd);
}

export function lockedMessage(row: SalesTaxReturnRow, action: string): string {
  const what = RETURN_KIND_LABEL[row.kind] ?? "tax return";
  return `The ${what} for ${row.periodStart} to ${row.periodEnd} is marked as filed, so you can't ${action} dated in it. Date it in a period that is still open (eligible missed input tax credits can be claimed on a later return within the applicable time limit), or ask an Owner or Admin to reopen the return.`;
}

/** Refuse when any of `dates` is inside a filed GST/HST or PST return's period. */
export async function assertTaxPeriodsOpen(ctx: PortableQueryCtx, societyId: string, dates: ReadonlyArray<string | null | undefined>, action: string, kinds?: readonly string[]) {
  const wanted = dates.filter((date): date is string => Boolean(date));
  if (!wanted.length) return;
  const returns = await filedTaxReturns(ctx, societyId);
  for (const date of wanted) {
    const row = lockingReturn(returns, date, kinds);
    if (row) throw new Error(lockedMessage(row, action));
  }
}

type InvoiceTaxShape = { issueDate: string; lines?: InvoiceLine[]; discount?: InvoiceDiscount | null; money?: InvoiceMoneyOptions | null };

/** What an invoice puts on a sales tax return: its date and each tax, or null when it carries none. */
export function invoiceTaxFacts(invoice: InvoiceTaxShape | null | undefined): string | null {
  if (!invoice) return null;
  const taxes = computeInvoiceTotals(invoice.lines ?? [], invoice.discount, invoice.money).taxes.filter((tax) => tax.cents !== 0);
  return taxes.length ? JSON.stringify([invoice.issueDate, taxes.map((tax) => [tax.label, tax.ratePercent, tax.baseCents, tax.cents])]) : null;
}

/**
 * Refuse issuing or editing an invoice when its tax figures would change on a
 * filed return: `before` is the issued invoice as it stands (null for a draft
 * being issued), `after` what it would become.
 */
export async function assertInvoiceTaxPeriodOpen(ctx: PortableQueryCtx, societyId: string, before: InvoiceTaxShape | null, after: InvoiceTaxShape | null) {
  const was = invoiceTaxFacts(before), next = invoiceTaxFacts(after);
  if (was === next) return;
  await assertTaxPeriodsOpen(ctx, societyId, [was ? before!.issueDate : null, next ? after!.issueDate : null], "issue or change an invoice with sales tax");
}
