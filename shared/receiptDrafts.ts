/**
 * Turning what was read from a receipt or bill into drafts people finish.
 *
 * A bill draft (`billDraftFromReading`) suggests, from the document:
 * - the vendor, matched on its name (normalised: "Coastal Hydro Inc." is
 *   "coastal hydro"), GST/HST number, email address or domain and earlier
 *   bills, with the reason; or the name on the bill to create a vendor from;
 * - the bill number, bill date, printed due date and payment terms;
 * - the lines: the bill's own line items when they add up, otherwise one
 *   line for the total, each with the purchase tax code the GST, HST and PST
 *   read imply (shared/salesTax/taxCodes.ts), so approving the bill records
 *   the input tax credit;
 * - the account, from what this vendor's earlier bills used, then the
 *   vendor's default, then the suggestion from rules and earlier payments;
 * - checks: the amounts read are compared with the printed total and with
 *   what the tax code works out to, and a mismatch is a visible warning.
 *
 * Nothing here saves anything: the bill editor shows the draft as
 * suggestions and the person saves.
 *
 * Pure TypeScript: no Convex, DOM or Node imports.
 */
import type { ReceiptValues } from "./receiptExtraction";
import type { ReceiptCategorySuggestion } from "./receiptSuggestions";
import { merchantSimilarity } from "./receiptMatching";
import { businessNumberDigits, type BillDocumentDetails } from "./billReading";
import { splitLineTax, type SalesTaxCodeId } from "./salesTax/taxCodes";

function money(cents: number, currency?: string): string {
  const sign = cents < 0 ? "-" : "";
  const body = `${sign}$${(Math.abs(cents) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
  return currency && currency !== "CAD" ? `${body} ${currency}` : body;
}

/** "From the receipt: Subtotal $44.98, GST $2.25, PST $3.15." or "" when no amounts were read. */
export function receiptTaxNote(values: ReceiptValues | undefined, fallbackCurrency?: string): string {
  if (!values) return "";
  const currency = values.currency ?? fallbackCurrency;
  const parts = ([["subtotalCents", "Subtotal"], ["gstCents", "GST"], ["hstCents", "HST"], ["pstCents", "PST"]] as const)
    .filter(([key]) => values[key] !== undefined)
    .map(([key, label]) => `${label} ${money(values[key]!, currency)}`);
  return parts.length ? `From the receipt: ${parts.join(", ")}.` : "";
}

/* ------------------------------------------------------------- vendors */

export type DraftVendor = {
  _id: string;
  name: string;
  defaultAccountId?: string;
  defaultTerms?: string;
  email?: string;
  taxIdentifier?: string;
};

/** An earlier bill, for matching the vendor and suggesting the account. */
export type DraftBillHistory = {
  _id?: string;
  vendorId?: string | null;
  billDate: string;
  totalCents: number;
  lifecycle?: string;
  lines: ReadonlyArray<{ accountId?: string | null }>;
};

export type VendorMatch = {
  vendorId: string;
  vendorName: string;
  /** "strong": a number or address matched, or the exact name; "partial": only a similar name. */
  strength: "strong" | "partial";
  reasons: string[];
};

/** Free mail providers: the same domain says nothing about who sent the bill. */
const SHARED_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "hotmail.ca", "live.com", "live.ca", "msn.com", "yahoo.com", "yahoo.ca",
  "icloud.com", "me.com", "mac.com", "aol.com", "protonmail.com", "proton.me", "shaw.ca", "telus.net", "rogers.com", "sympatico.ca", "bell.net",
]);

const COMPANY_WORDS = /\b(?:the|inc|incorporated|ltd|limited|corp|corporation|co|company|llc|llp|lp|plc|ltee|ltée|enr|society|association)\b/g;

/** "Coastal Hydro Inc." and "COASTAL HYDRO" are the same name. */
export function normalizeVendorName(name: string | null | undefined): string {
  return String(name ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(COMPANY_WORDS, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function emailDomain(email: string | null | undefined): string | undefined {
  const domain = String(email ?? "").trim().toLowerCase().split("@")[1];
  return domain && domain.includes(".") ? domain : undefined;
}

const liveBills = (bills: readonly DraftBillHistory[], vendorId: string) => bills.filter((bill) => bill.vendorId === vendorId && bill.lifecycle !== "canceled");

/**
 * The vendor on file that best fits what the document says, with the reasons,
 * or null. A match on the GST number or the email address is strong on its
 * own; a similar name alone is only partial.
 */
export function matchVendor(
  read: { name?: string; gstNumber?: string; email?: string; totalCents?: number },
  vendors: readonly DraftVendor[],
  bills: readonly DraftBillHistory[] = [],
): VendorMatch | null {
  const name = normalizeVendorName(read.name);
  const bn = businessNumberDigits(read.gstNumber);
  const email = read.email?.trim().toLowerCase();
  const domain = emailDomain(email);
  let best: (VendorMatch & { score: number }) | null = null;
  for (const vendor of vendors) {
    let score = 0;
    const reasons: string[] = [];
    if (bn && businessNumberDigits(vendor.taxIdentifier) === bn) {
      score += 100;
      reasons.push("same GST/HST number");
    }
    const vendorEmail = vendor.email?.trim().toLowerCase();
    if (email && vendorEmail === email) {
      score += 80;
      reasons.push("same email address");
    } else if (domain && !SHARED_MAIL_DOMAINS.has(domain) && emailDomain(vendorEmail) === domain) {
      score += 60;
      reasons.push(`same email domain (${domain})`);
    }
    const vendorName = normalizeVendorName(vendor.name);
    if (name && vendorName && name === vendorName) {
      score += 70;
      reasons.push("same name");
    } else if (name && vendorName) {
      const similarity = merchantSimilarity(name, vendorName);
      if (similarity >= 0.8) {
        score += 40;
        reasons.push("similar name");
      } else if (similarity >= 0.5 && score > 0) {
        score += 10;
        reasons.push("partly the same name");
      }
    }
    if (score > 0) {
      const earlier = liveBills(bills, vendor._id);
      if (read.totalCents && earlier.some((bill) => bill.totalCents === read.totalCents)) {
        score += 15;
        reasons.push("billed before for the same amount");
      } else if (earlier.length) {
        score += 5;
        reasons.push(`${earlier.length} earlier bill${earlier.length === 1 ? "" : "s"}`);
      }
    }
    if (score < 35) continue;
    if (!best || score > best.score) {
      best = { vendorId: vendor._id, vendorName: vendor.name, strength: score >= 60 ? "strong" : "partial", reasons, score };
    }
  }
  if (!best) return null;
  const { score: _score, ...match } = best;
  return match;
}

/**
 * The account this vendor's earlier bills used most (latest first on a tie),
 * among the accounts a bill line may use.
 */
export function accountFromVendorBills(vendorId: string, bills: readonly DraftBillHistory[], lineAccountIds: ReadonlySet<string>): { accountId: string; billCount: number } | null {
  const counts = new Map<string, { count: number; latest: string }>();
  for (const bill of liveBills(bills, vendorId)) {
    for (const accountId of new Set(bill.lines.map((line) => line.accountId).filter((id): id is string => Boolean(id && lineAccountIds.has(id))))) {
      const row = counts.get(accountId) ?? { count: 0, latest: "" };
      row.count += 1;
      if (bill.billDate > row.latest) row.latest = bill.billDate;
      counts.set(accountId, row);
    }
  }
  const [top] = [...counts.entries()].sort((a, b) => b[1].count - a[1].count || b[1].latest.localeCompare(a[1].latest));
  return top ? { accountId: top[0], billCount: top[1].count } : null;
}

/* ---------------------------------------------------------------- taxes */

/**
 * The purchase tax code the taxes read imply: GST and PST together, GST
 * alone, PST alone, or HST at the rate it works out to. None for a bill in
 * another currency, or with no Canadian tax read.
 */
export function taxCodeForAmounts(values: ReceiptValues): SalesTaxCodeId | undefined {
  if (values.currency && values.currency !== "CAD") return undefined;
  const gst = values.gstCents ?? 0;
  const hst = values.hstCents ?? 0;
  const pst = values.pstCents ?? 0;
  if (hst > 0) {
    const base = values.subtotalCents ?? (values.totalCents ? values.totalCents - hst : 0);
    const rate = base > 0 ? (hst / base) * 100 : 13;
    if (Math.abs(rate - 14) < 0.5) return "HST_NS";
    if (Math.abs(rate - 15) < 0.5) return "HST_NB";
    return "HST_ON";
  }
  if (gst > 0 && pst > 0) return "GST_PST_BC";
  if (gst > 0) return "GST";
  if (pst > 0) return "PST_BC";
  return undefined;
}

/**
 * A B.C. bill where GST is on the whole subtotal but PST only on part of it
 * (services and goods together): the part that carried PST (PST / 7%) and
 * the rest. Null unless the GST is 5% of the subtotal, the PST base is a
 * clear part of it, and the two lines with their taxes come to the total.
 */
export function pstOnPartSplit(values: ReceiptValues): { withPstCents: number; gstOnlyCents: number } | null {
  const { subtotalCents, gstCents, pstCents, totalCents } = values;
  if (!subtotalCents || !gstCents || !pstCents || !totalCents) return null;
  if (Math.abs(Math.round(subtotalCents * 0.05) - gstCents) > 1) return null;
  const withPstCents = Math.round(pstCents / 0.07);
  const gstOnlyCents = subtotalCents - withPstCents;
  if (gstOnlyCents <= 100 || withPstCents <= 0) return null;
  const gross = splitLineTax(withPstCents, "GST_PST_BC", false).grossCents + splitLineTax(gstOnlyCents, "GST", false).grossCents;
  return Math.abs(gross - totalCents) <= 2 ? { withPstCents, gstOnlyCents } : null;
}

/* ---------------------------------------------------------------- drafts */

export type BillDraftLine = { key: string; amountCents: number; accountId?: string; memo?: string; taxCode?: string; taxIncluded?: boolean };

export type BillDraftCheck = {
  kind: "total" | "tax" | "lines" | "due_date";
  message: string;
};

export type BillDraftTerms = "due_on_receipt" | "net_15" | "net_30" | "net_60" | "custom";

/** Which parts of the draft came from the document. */
export type BillDraftRead = Partial<Record<"vendor" | "billNumber" | "billDate" | "dueDate" | "terms" | "lines" | "tax" | "account", true>>;

export type BillDraft = {
  vendorId?: string;
  vendorMatch?: VendorMatch;
  /** The vendor's name as printed, when no vendor on file matched strongly. */
  vendorNameOnBill?: string;
  /** What the document says about the vendor, for creating one. */
  vendorDetails?: { email?: string; gstNumber?: string };
  billNumber?: string;
  billDate: string;
  terms?: BillDraftTerms;
  dueDate?: string;
  currency?: string;
  lines: BillDraftLine[];
  /** Why the account was suggested. */
  accountReason?: string;
  notes?: string;
  checks: BillDraftCheck[];
  read: BillDraftRead;
};

const TERMS_BY_DAYS: Record<number, BillDraftTerms> = { 0: "due_on_receipt", 15: "net_15", 30: "net_30", 60: "net_60" };

function addDaysTo(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

export type BillDraftInput = {
  values: ReceiptValues;
  /** Due date, terms, GST number, email and line items read from the text (shared/billReading.ts). */
  details?: BillDocumentDetails | null;
  /** Whether the reading said the total includes the taxes. */
  taxIncluded?: boolean;
  suggestion: ReceiptCategorySuggestion | null;
  vendors: readonly DraftVendor[];
  bills?: readonly DraftBillHistory[];
  /** Accounts a bill line may use (expense and non-cash asset accounts). */
  lineAccountIds: ReadonlySet<string>;
  today: string;
};

/**
 * A bill draft from a reading. Anything not read stays empty for the person
 * to fill in; every value read is a suggestion shown in the bill editor.
 */
export function billDraftFromReading(input: BillDraftInput): BillDraft {
  const { values, details, suggestion, vendors, lineAccountIds, today } = input;
  const bills = input.bills ?? [];
  const read: BillDraftRead = {};
  const checks: BillDraftCheck[] = [];
  const currency = values.currency;

  // Vendor.
  const match = matchVendor({ name: values.vendor, gstNumber: details?.gstNumber, email: details?.email, totalCents: values.totalCents }, vendors, bills);
  const vendor = match?.strength === "strong" ? vendors.find((row) => row._id === match.vendorId) : undefined;
  if (vendor) read.vendor = true;
  const vendorNameOnBill = !vendor && values.vendor ? values.vendor.slice(0, 120) : undefined;

  // Dates and terms.
  const printedDate = values.date ?? details?.issueDate;
  const billDate = printedDate ?? today;
  if (printedDate) read.billDate = true;
  let terms: BillDraftTerms | undefined;
  let dueDate: string | undefined;
  if (details?.dueDate) {
    if (details.dueDate < billDate) {
      checks.push({ kind: "due_date", message: `The due date printed on the bill (${details.dueDate}) is before the bill date, so it was left out. Check both dates.` });
    } else {
      dueDate = details.dueDate;
      terms = details.termsDays !== undefined && TERMS_BY_DAYS[details.termsDays] && addDaysTo(billDate, details.termsDays) === dueDate ? TERMS_BY_DAYS[details.termsDays] : "custom";
      read.dueDate = true;
      if (details.termsDays !== undefined) read.terms = true;
    }
  } else if (details?.termsDays !== undefined) {
    terms = TERMS_BY_DAYS[details.termsDays] ?? "custom";
    dueDate = addDaysTo(billDate, details.termsDays);
    read.terms = true;
    read.dueDate = true;
  }

  // Account.
  let accountId: string | undefined;
  let accountReason: string | undefined;
  const fromHistory = vendor ? accountFromVendorBills(vendor._id, bills, lineAccountIds) : null;
  if (fromHistory) {
    accountId = fromHistory.accountId;
    accountReason = `Used on ${fromHistory.billCount === 1 ? "an earlier bill" : `${fromHistory.billCount} earlier bills`} from ${vendor!.name}.`;
  } else if (vendor?.defaultAccountId && lineAccountIds.has(vendor.defaultAccountId)) {
    accountId = vendor.defaultAccountId;
    accountReason = `${vendor.name}'s default account.`;
  } else if (suggestion?.accountingAccountId && lineAccountIds.has(suggestion.accountingAccountId)) {
    accountId = suggestion.accountingAccountId;
    accountReason = suggestion.reason || "Suggested from your rules and earlier payments.";
  }
  if (accountId) read.account = true;

  // Lines and tax.
  const taxCode = taxCodeForAmounts(values);
  const taxes = (values.gstCents ?? 0) + (values.hstCents ?? 0) + (values.pstCents ?? 0);
  const lines: BillDraftLine[] = [];
  const base = { ...(accountId ? { accountId } : {}), ...(taxCode ? { taxCode } : {}) };
  const items = details?.lineItems ?? [];
  const split = taxCode === "GST_PST_BC" ? pstOnPartSplit(values) : null;
  if (items.length > 1 && values.subtotalCents && Math.abs(items.reduce((sum, item) => sum + item.amountCents, 0) - values.subtotalCents) <= 1 && !split) {
    // The bill's own lines are before tax; the tax code adds the tax on top.
    items.forEach((item, index) => lines.push({ key: `read-${index + 1}`, amountCents: item.amountCents, memo: item.description, ...base, ...(taxCode ? { taxIncluded: false } : {}) }));
  } else if (split) {
    // GST on everything but PST on only part of it: one line for what carried PST, one for the rest.
    lines.push({ key: "read-1", amountCents: split.withPstCents, memo: "Items charged GST and PST", ...base, taxCode: "GST_PST_BC", taxIncluded: false });
    lines.push({ key: "read-2", amountCents: split.gstOnlyCents, memo: "Items charged GST only", ...base, taxCode: "GST", taxIncluded: false });
  } else if (values.totalCents && values.totalCents > 0) {
    lines.push({ key: "read-1", amountCents: values.totalCents, memo: items.length === 1 ? items[0].description : vendorNameOnBill ? `Total from ${vendorNameOnBill}` : "Total from the bill", ...base, ...(taxCode ? { taxIncluded: true } : {}) });
  } else if (values.subtotalCents && values.subtotalCents > 0) {
    lines.push({ key: "read-1", amountCents: values.subtotalCents, memo: "Subtotal from the bill", ...base, ...(taxCode ? { taxIncluded: false } : {}) });
  }
  if (lines.length) read.lines = true;
  if (taxCode && lines.length) read.tax = true;

  // Do the amounts read add up?
  if (values.subtotalCents !== undefined && values.totalCents !== undefined && taxes > 0) {
    const sum = values.subtotalCents + taxes;
    const included = input.taxIncluded && Math.abs(values.totalCents - values.subtotalCents) <= 1;
    if (!included && Math.abs(sum - values.totalCents) > 1) {
      checks.push({ kind: "total", message: `The subtotal (${money(values.subtotalCents, currency)}) and taxes (${money(taxes, currency)}) add up to ${money(sum, currency)}, but the bill's total is ${money(values.totalCents, currency)}. Check the amounts before saving.` });
    }
  }
  if (lines.length) {
    const splits = lines.map((line) => splitLineTax(line.amountCents, line.taxCode, line.taxIncluded !== false));
    const tolerance = Math.max(1, lines.length);
    const draftTotal = splits.reduce((sum, split) => sum + split.grossCents, 0);
    if (values.totalCents !== undefined && Math.abs(draftTotal - values.totalCents) > tolerance) {
      checks.push({ kind: "lines", message: `The lines come to ${money(draftTotal, currency)} with tax, but the bill's total is ${money(values.totalCents, currency)}. Check each line's amount and tax code.` });
    }
    if (taxCode) {
      const worked = {
        gst: splits.reduce((sum, split) => sum + split.gstCents, 0),
        hst: splits.reduce((sum, split) => sum + split.gstCents + split.hstProvincialCents, 0),
        pst: splits.reduce((sum, split) => sum + split.pstCents, 0),
      };
      const compare: Array<[string, number | undefined, number]> = taxCode.startsWith("HST")
        ? [["HST", values.hstCents, worked.hst]]
        : [["GST", values.gstCents, worked.gst], ["PST", values.pstCents, worked.pst]];
      for (const [label, printed, computed] of compare) {
        if (printed === undefined || printed === 0) continue;
        if (Math.abs(printed - computed) > tolerance) {
          checks.push({ kind: "tax", message: `The bill shows ${label} of ${money(printed, currency)}, but the tax code works out to ${money(computed, currency)}. Some lines may carry a different tax; check each line's tax code.` });
        }
      }
    }
  }

  const notes = vendorNameOnBill ? `Vendor on the bill: ${vendorNameOnBill}.` : undefined;
  return {
    ...(vendor ? { vendorId: vendor._id } : {}),
    ...(match ? { vendorMatch: match } : {}),
    ...(vendorNameOnBill ? { vendorNameOnBill } : {}),
    ...(details?.email || details?.gstNumber ? { vendorDetails: { ...(details.email ? { email: details.email } : {}), ...(details.gstNumber ? { gstNumber: details.gstNumber } : {}) } } : {}),
    ...(values.invoiceNumber ? { billNumber: values.invoiceNumber.slice(0, 60) } : {}),
    billDate,
    ...(terms ? { terms } : {}),
    ...(dueDate ? { dueDate } : {}),
    ...(currency ? { currency } : {}),
    lines,
    ...(accountReason ? { accountReason } : {}),
    ...(notes ? { notes } : {}),
    checks,
    read: { ...read, ...(values.invoiceNumber ? { billNumber: true } : {}) },
  };
}
