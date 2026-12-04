/**
 * T4A slips from what was paid: vendors flagged "issue a T4A", their
 * payments in a calendar year (by payment date, not bill date), and what goes
 * in the slip's boxes.
 *
 * CRA: a T4A is required for fees for services (box 048) and other amounts
 * of more than $500 paid to a person in the year, or where tax was deducted
 * (RC4157, "Deducting income tax on pension and other income, and filing the
 * T4A slip and Summary", "Who has to file a T4A slip"). Honoraria and other
 * income are box 028; self-employed commissions box 020. This view marks the
 * vendors over the threshold and the slips missing a tax number or address;
 * a person decides what is reported.
 *
 * Counted: bill payments not reversed (a payment that came back is out),
 * less vendor refunds; vendor credits and write-offs are not payments.
 * Payouts confirmed against the bank count on the bank line's date.
 * Reimbursement claims are listed but not counted: paying back someone's
 * expenses isn't income to them.
 *
 * Pure TypeScript.
 */

export const T4A_PAYMENT_KINDS = ["fees_for_services", "honorarium", "other_income", "commissions"] as const;
export type T4aPaymentKind = (typeof T4A_PAYMENT_KINDS)[number];

/** The T4A box each kind goes in, as the export names them (PayrollFilingPanel's T4A recipients). */
export const T4A_BOX: Record<T4aPaymentKind, "fees" | "other" | "commission"> = {
  fees_for_services: "fees",
  honorarium: "other",
  other_income: "other",
  commissions: "commission",
};

export const T4A_PAYMENT_KIND_LABELS: Record<T4aPaymentKind, string> = {
  fees_for_services: "Fees for services (box 048)",
  honorarium: "Honorarium (other income, box 028)",
  other_income: "Other income (box 028)",
  commissions: "Self-employed commissions (box 020)",
};

export const T4A_RECIPIENT_TYPES = ["individual", "business"] as const;
export type T4aRecipientType = (typeof T4A_RECIPIENT_TYPES)[number];

/** CRA files a T4A for more than $500 in the year. */
export const T4A_REPORTING_THRESHOLD_CENTS = 500_00;

export function isT4aPaymentKind(value: unknown): value is T4aPaymentKind {
  return (T4A_PAYMENT_KINDS as readonly unknown[]).includes(value);
}

export type T4aAddress = { line1: string; line2?: string; city: string; province: string; country: string; postalCode: string };

export type T4aVendor = {
  _id: string;
  name: string;
  legalName?: string;
  givenName?: string;
  surname?: string;
  paymentKind: T4aPaymentKind;
  recipientType: T4aRecipientType;
  address?: T4aAddress | null;
  taxNumberMasked?: string | null;
};

export type T4aPaymentSource = "bill" | "payout" | "claim";

export type T4aPayment = {
  vendorId: string;
  source: T4aPaymentSource;
  date: string;
  amountCents: number;
  label: string;
};

type BillPaymentLike = { key?: string; kind?: string; date: string; amountCents: number; reversedDate?: string | null; method?: string; reference?: string };

/** A year's bill payments to vendors: payments not reversed, less refunds; credits and write-offs left out. */
export function billPaymentsInYear(bills: ReadonlyArray<{ vendorId?: string | null; billNumber?: string | null; status?: string; payments?: ReadonlyArray<BillPaymentLike> }>, year: number): T4aPayment[] {
  const out: T4aPayment[] = [];
  const prefix = String(year);
  for (const bill of bills) {
    if (!bill.vendorId) continue;
    for (const payment of bill.payments ?? []) {
      if (payment.reversedDate || !payment.date.startsWith(prefix)) continue;
      const kind = payment.kind ?? "payment";
      if (kind === "payment") out.push({ vendorId: bill.vendorId, source: "bill", date: payment.date, amountCents: payment.amountCents, label: `Bill ${bill.billNumber ?? ""}`.trim() });
      else if (kind === "refund") out.push({ vendorId: bill.vendorId, source: "bill", date: payment.date, amountCents: -Math.abs(payment.amountCents), label: `Refund on bill ${bill.billNumber ?? ""}`.trim() });
    }
  }
  return out;
}

/** "Coastal Hydro Inc." and "coastal hydro" are the same payee. */
export function payeeKey(name: string | null | undefined): string {
  return String(name ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").replace(/\b(?:inc|ltd|corp|co|llc)\b/g, " ").replace(/\s+/g, " ").trim();
}

export type T4aYearRow = {
  vendor: T4aVendor;
  billCents: number;
  payoutCents: number;
  /** Reimbursements to the same person: listed, not counted. */
  claimCents: number;
  /** Bill payments and payouts: what the slip reports. */
  reportableCents: number;
  overThreshold: boolean;
  missingTaxNumber: boolean;
  missingAddress: boolean;
  payments: T4aPayment[];
};

export function addressComplete(address: T4aAddress | null | undefined): boolean {
  return Boolean(address && address.line1.trim() && address.city.trim() && address.province.trim() && address.country.trim() && address.postalCode.trim());
}

/** One row per flagged vendor, with the year's payments and what's missing for the slip. */
export function t4aYearRows(vendors: readonly T4aVendor[], payments: readonly T4aPayment[], year: number): T4aYearRow[] {
  const prefix = String(year);
  return vendors.map((vendor) => {
    const own = payments.filter((payment) => payment.vendorId === vendor._id && payment.date.startsWith(prefix)).sort((a, b) => a.date.localeCompare(b.date));
    const sum = (source: T4aPaymentSource) => own.filter((payment) => payment.source === source).reduce((total, payment) => total + payment.amountCents, 0);
    const billCents = sum("bill");
    const payoutCents = sum("payout");
    const reportableCents = Math.max(0, billCents + payoutCents);
    return {
      vendor,
      billCents,
      payoutCents,
      claimCents: sum("claim"),
      reportableCents,
      overThreshold: reportableCents > T4A_REPORTING_THRESHOLD_CENTS,
      missingTaxNumber: !vendor.taxNumberMasked,
      missingAddress: !addressComplete(vendor.address),
      payments: own,
    };
  }).sort((a, b) => b.reportableCents - a.reportableCents || a.vendor.name.localeCompare(b.vendor.name));
}

/** The slip's amounts as the export's recipient fields take them (dollars with cents, as text). */
export function t4aSlipAmounts(row: Pick<T4aYearRow, "vendor" | "reportableCents">): { fees: string; other: string; commission: string } {
  const amount = (row.reportableCents / 100).toFixed(2);
  const box = T4A_BOX[row.vendor.paymentKind];
  return { fees: box === "fees" ? amount : "0.00", other: box === "other" ? amount : "0.00", commission: box === "commission" ? amount : "" };
}

/** "Jane Q. Doe" → given name and surname, when the vendor record doesn't split them. */
export function splitPersonName(name: string): { givenName: string; surname: string } {
  const parts = name.trim().split(/\s+/);
  if (parts.length < 2) return { givenName: parts[0] ?? "", surname: "" };
  return { givenName: parts.slice(0, -1).join(" "), surname: parts[parts.length - 1] };
}

/** A SIN or BN15, masked for screens: only the last three (SIN) or four (BN) characters show. */
export function maskTaxNumber(kind: T4aRecipientType, value: string): string {
  const clean = value.replace(/[\s-]/g, "").toUpperCase();
  return kind === "individual" ? `SIN ••• ••• ${clean.slice(-3)}` : `BN ending ${clean.slice(-4)}`;
}

/** Checks a SIN (9 digits, Luhn) or a BN15 (9 digits, RT/RZ/RP program, 4-digit account). */
export function taxNumberProblem(kind: T4aRecipientType, value: string): string | null {
  const clean = value.replace(/[\s-]/g, "").toUpperCase();
  if (kind === "individual") {
    if (!/^\d{9}$/.test(clean)) return "A SIN is nine digits.";
    let sum = 0;
    for (let index = 0; index < 9; index += 1) {
      let digit = Number(clean[index]);
      if (index % 2 === 1) {
        digit *= 2;
        if (digit > 9) digit -= 9;
      }
      sum += digit;
    }
    return sum % 10 === 0 ? null : "That SIN isn't valid. Check the digits.";
  }
  return /^\d{9}[A-Z]{2}\d{4}$/.test(clean) ? null : "A business number is nine digits, two letters and four digits, like 123456789 RZ0001.";
}
