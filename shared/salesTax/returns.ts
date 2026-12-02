/**
 * GST/HST return (GST34) and B.C. PST return (FIN 400) worksheets, worked
 * out from the period's tax facts: one row per taxed invoice, bill line,
 * expense claim or bank line (shared/functions/salesTax.ts collects them),
 * plus the revenue the books recorded for line 101.
 *
 * GST34 lines, regular method (RC4022, "Instructions for filling out your
 * GST/HST return > Regular method"):
 *  101 Sales and other revenue: all revenue from supplies, zero-rated and
 *      exempt ones included, and other revenue; no GST/HST or PST. Rounded to
 *      the dollar.
 *  103 GST/HST collected or collectible (paid and unpaid invoices).
 *  104 Adjustments that increase net tax.     105 = 103 + 104.
 *  106 Input tax credits (GST/HST paid or payable for commercial activities).
 *  107 Adjustments that decrease net tax.     108 = 106 + 107.
 *  109 Net tax = 105 − 108.
 *  110 Instalments paid.  111 Rebates claimed with the return (GST66 line 409).
 *  112 = 110 + 111.       113A = 109 − 112.
 *  205 GST/HST on real property bought without it being charged.
 *  405 Other GST/HST to self-assess.          113B = 205 + 405.
 *  113C = 113A + 113B; a negative 113C is the refund (114), a positive one
 *  the amount owing (115).
 *
 * Charities' net tax calculation (RC4082, "Net tax calculation for
 * charities"; GI-066): line 103 is 60% of the GST/HST charged on ordinary
 * taxable supplies (sales of real and capital property, and a few others, at
 * 100% go in as an adjustment), and ITCs are claimed only on real and capital
 * property (an adjustment on line 106 here). Ordinary GST/HST paid goes on the
 * public service bodies' rebate instead, claimed on line 111.
 *
 * FIN 400 boxes (B.C. "PST return guide"):
 *  A total sales (no PST or GST)   B PST collectable   C commission
 *  D = B − C   E taxable purchases made without PST   F PST due on E
 *  G = D + F   J adjustments   K = G − J (the amount to pay).
 * Commission (PST Regulation s. 74): all of the tax up to $22, $22 up to
 * $333.33 of tax, then 6.6% capped at $198; only when the return and payment
 * are on time.
 *
 * Money is integer cents. Pure TypeScript.
 */

export type TaxFactSource = "invoice" | "bill" | "expense_claim" | "bank" | "ledger";

/** One row behind a return line. Amounts are signed: a cancellation or void is negative. */
export type TaxFact = {
  key: string;
  source: TaxFactSource;
  sourceId: string;
  side: "sale" | "purchase" | "revenue";
  date: string;
  reference: string;
  counterparty?: string;
  description?: string;
  accountId?: string;
  accountLabel?: string;
  taxCode?: string;
  /** Before tax. On a revenue row, the revenue the books recorded. */
  netCents: number;
  /** GST, or the federal part of HST. */
  gstCents: number;
  hstProvincialCents: number;
  province?: string;
  pstCents: number;
  selfAssessPstCents: number;
  /** GST/HST claimed back as an input tax credit. */
  itcCents: number;
  /** The original posting accounts when available. */
  gstPostingAccountId?: string;
  pstPostingAccountId?: string;
  itcAccountId?: string;
  /** A cancellation, void or reversal of an earlier row. */
  reversal?: boolean;
};

export type ReturnLine = {
  line: string;
  label: string;
  cents: number;
  /** Keys of the facts behind the line (empty for totals and entered amounts). */
  factKeys: string[];
  /** "computed" from the books, "entered" by hand, or a "total" of other lines. */
  kind: "computed" | "entered" | "total";
  hint?: string;
};

export type ReturnAdjustment = { line: string; cents: number; note?: string };

export const GST_ADJUSTABLE_LINES = ["101", "103", "104", "106", "107", "110", "111", "205", "405"] as const;
export const PST_ADJUSTABLE_LINES = ["A", "B", "E", "F", "H", "I"] as const;

const sum = (facts: readonly TaxFact[], pick: (fact: TaxFact) => number) => facts.reduce((total, fact) => total + pick(fact), 0);
const keys = (facts: readonly TaxFact[], keep: (fact: TaxFact) => boolean) => facts.filter(keep).map((fact) => fact.key);
const entered = (adjustments: readonly ReturnAdjustment[], line: string) => adjustments.filter((row) => row.line === line).reduce((total, row) => total + Math.round(row.cents), 0);

/** Nearest whole dollar, in cents (line 101 is reported in dollars). */
export function roundToDollar(cents: number): number {
  return Math.sign(cents) * Math.round(Math.abs(cents) / 100) * 100;
}

export type GstMethodName = "regular" | "charity_net_tax";

/** Share of GST/HST charged that a charity on the net tax calculation remits (RC4082). */
export const CHARITY_NET_TAX_PERCENT = 60;

export function computeGstReturn(facts: readonly TaxFact[], adjustments: readonly ReturnAdjustment[], method: GstMethodName): ReturnLine[] {
  const sales = facts.filter((fact) => fact.side === "sale");
  const purchases = facts.filter((fact) => fact.side === "purchase");
  const revenue = facts.filter((fact) => fact.side === "revenue");
  const collected = sum(sales, (fact) => fact.gstCents + fact.hstProvincialCents);
  const charity = method === "charity_net_tax";
  const l101 = roundToDollar(sum(revenue, (fact) => fact.netCents) + entered(adjustments, "101"));
  const l103 = (charity ? Math.round(collected * CHARITY_NET_TAX_PERCENT / 100) : collected) + entered(adjustments, "103");
  const l104 = entered(adjustments, "104");
  const l105 = l103 + l104;
  const l106 = (charity ? 0 : sum(purchases, (fact) => fact.itcCents)) + entered(adjustments, "106");
  const l107 = entered(adjustments, "107");
  const l108 = l106 + l107;
  const l109 = l105 - l108;
  const l110 = entered(adjustments, "110");
  const l111 = entered(adjustments, "111");
  const l112 = l110 + l111;
  const l113a = l109 - l112;
  const l205 = entered(adjustments, "205");
  const l405 = entered(adjustments, "405");
  const l113b = l205 + l405;
  const l113c = l113a + l113b;
  const taxedSale = (fact: TaxFact) => fact.side === "sale" && fact.gstCents + fact.hstProvincialCents !== 0;
  return [
    { line: "101", label: "Sales and other revenue", cents: l101, factKeys: keys(revenue, () => true), kind: "computed", hint: "All revenue in the books for the period, before GST/HST and PST, rounded to the dollar. Zero-rated and exempt sales and other revenue count too." },
    { line: "103", label: charity ? "GST/HST collected (60% for charities)" : "GST/HST collected or collectible", cents: l103, factKeys: keys(facts, taxedSale), kind: "computed", hint: charity ? "Charities on the net tax calculation enter 60% of the GST/HST they charged. Some supplies, including taxable real and capital property sales, count in full. Add the remaining tax as a line 103 adjustment." : "GST/HST you charged on invoices and coded deposits dated in the period, paid or not." },
    { line: "104", label: "Adjustments", cents: l104, factKeys: [], kind: "entered", hint: "Amounts that increase the tax you owe, such as a bad debt you recovered." },
    { line: "105", label: "Total GST/HST and adjustments for period", cents: l105, factKeys: [], kind: "total" },
    { line: "106", label: "Input tax credits (ITCs)", cents: l106, factKeys: charity ? [] : keys(purchases, (fact) => fact.itcCents !== 0), kind: charity ? "entered" : "computed", hint: charity ? "Enter eligible ITCs under the charity rules, such as qualifying capital or real property. Review the same purchases on the GST66 worksheet." : "GST/HST paid on purchases for your commercial activities. Enter eligible ITCs missed in earlier periods within the applicable CRA time limit." },
    { line: "107", label: "Adjustments", cents: l107, factKeys: [], kind: "entered", hint: "Amounts that decrease the tax you owe, such as a bad debt you wrote off." },
    { line: "108", label: "Total ITCs and adjustments", cents: l108, factKeys: [], kind: "total" },
    { line: "109", label: "Net tax", cents: l109, factKeys: [], kind: "total" },
    { line: "110", label: "Instalments and other annual filer payments", cents: l110, factKeys: [], kind: "entered", hint: "Only instalments you actually paid for this period." },
    { line: "111", label: "Rebates", cents: l111, factKeys: [], kind: "entered", hint: "Rebates you are claiming with this return, such as the public service bodies' rebate (GST66 line 409)." },
    { line: "112", label: "Total other credits", cents: l112, factKeys: [], kind: "total" },
    { line: "113A", label: "Balance (line 109 minus line 112)", cents: l113a, factKeys: [], kind: "total" },
    { line: "205", label: "GST/HST due on acquisition of taxable real property", cents: l205, factKeys: [], kind: "entered" },
    { line: "405", label: "Other GST/HST to be self-assessed", cents: l405, factKeys: [], kind: "entered", hint: "Such as GST/HST on services bought from outside Canada that aren't used almost all for commercial activities." },
    { line: "113B", label: "Total other debits", cents: l113b, factKeys: [], kind: "total" },
    { line: "113C", label: "Balance (line 113A plus line 113B)", cents: l113c, factKeys: [], kind: "total" },
    { line: "114", label: "Refund claimed", cents: l113c < 0 ? -l113c : 0, factKeys: [], kind: "total" },
    { line: "115", label: "Payment enclosed", cents: l113c > 0 ? l113c : 0, factKeys: [], kind: "total" },
  ];
}

/** B.C. PST commission on the tax collectable (PST Regulation s. 74). */
export function pstCommissionCents(collectableCents: number): number {
  if (collectableCents <= 0) return 0;
  if (collectableCents <= 2200) return collectableCents;
  if (collectableCents <= 33333) return 2200;
  return Math.min(19800, Math.round(collectableCents * 0.066));
}

export function computePstReturn(facts: readonly TaxFact[], adjustments: readonly ReturnAdjustment[], claimCommission = false): ReturnLine[] {
  const sales = facts.filter((fact) => fact.side === "sale");
  const purchases = facts.filter((fact) => fact.side === "purchase");
  const a = sum(sales, (fact) => fact.netCents) + entered(adjustments, "A");
  const grossSales = sales.filter((fact) => !fact.reversal);
  const b = sum(grossSales, (fact) => fact.pstCents) + entered(adjustments, "B");
  const c = claimCommission ? pstCommissionCents(b) : 0;
  const d = b - c;
  const selfAssessed = purchases.filter((fact) => fact.selfAssessPstCents !== 0);
  const e = sum(selfAssessed, (fact) => fact.netCents) + entered(adjustments, "E");
  const f = sum(selfAssessed, (fact) => fact.selfAssessPstCents) + entered(adjustments, "F");
  const g = d + f;
  const h = entered(adjustments, "H");
  const i = entered(adjustments, "I");
  const j = h + i;
  const k = g - j;
  return [
    { line: "A", label: "Total sales", cents: a, factKeys: keys(sales, () => true), kind: "computed", hint: "Canadian sales and leases before PST and GST, including exempt sales. Adjust for sales the books did not identify and any sales outside Canada." },
    { line: "B", label: "PST collectable", cents: b, factKeys: keys(grossSales, (fact) => fact.pstCents !== 0), kind: "computed" },
    { line: "C", label: "Commission", cents: c, factKeys: [], kind: "total", hint: "You keep this only if the return is filed and paid in full on time." },
    { line: "D", label: "PST collectable less commission", cents: d, factKeys: [], kind: "total" },
    { line: "E", label: "Taxable purchases made without paying PST", cents: e, factKeys: keys(selfAssessed, () => true), kind: "computed", hint: "Lines coded \"PST 7% to self-assess\"." },
    { line: "F", label: "PST due on those purchases", cents: f, factKeys: keys(selfAssessed, () => true), kind: "computed" },
    { line: "G", label: "Total PST due", cents: g, factKeys: [], kind: "total" },
    { line: "H", label: "PST on bad debts written off", cents: h, factKeys: [], kind: "entered" },
    { line: "I", label: "PST refunded or credited to customers", cents: i, factKeys: [], kind: "entered", hint: "Enter eligible refunds and credits as a positive amount. Review any voided sales and their credit documentation." },
    { line: "J", label: "Total adjustments", cents: j, factKeys: [], kind: "total" },
    { line: "K", label: "Total to pay", cents: k, factKeys: [], kind: "total" },
  ];
}

export function lineCents(lines: readonly Pick<ReturnLine, "line" | "cents">[], line: string): number {
  return lines.find((row) => row.line === line)?.cents ?? 0;
}

/** Clean the hand-entered amounts: known lines, whole cents, short notes. */
export function cleanAdjustments(value: unknown, allowed: readonly string[]): ReturnAdjustment[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 20).flatMap((raw): ReturnAdjustment[] => {
    const row = raw as { line?: unknown; cents?: unknown; note?: unknown };
    const line = String(row?.line ?? "");
    const cents = Number(row?.cents);
    if (!allowed.includes(line)) throw new Error(`Line ${line} can't be entered by hand.`);
    if (!Number.isSafeInteger(cents) || Math.abs(cents) > 1_000_000_000_00) throw new Error(`Enter line ${line} in whole cents.`);
    if (cents === 0) return [];
    const note = typeof row.note === "string" && row.note.trim() ? row.note.trim().slice(0, 300) : undefined;
    return [{ line, cents, ...(note ? { note } : {}) }];
  });
}
