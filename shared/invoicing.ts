/**
 * Pure invoicing helpers shared by the portable functions, the app and the
 * `test:invoices` gate: totals with per-line tax, status derivation (including
 * overdue against the organisation's local today), payment terms, invoice
 * numbering, recurring-series dates, bank-line payment suggestions and the
 * customers roll-up.
 *
 * Money is always integer cents. Dates are `YYYY-MM-DD` calendar dates.
 */

import { computeInvoiceMoneyTotals, settlementTotals, type InvoiceMoneyOptions } from "./invoiceMoney";
import { humanDate } from "./humanDate";
export * from "./invoiceMoney";

export const INVOICE_TERMS = ["due_on_receipt", "net_14", "net_30", "net_60", "custom"] as const;
// Saved invoices can still carry their original 15-day agreement.
export type InvoiceTerms = (typeof INVOICE_TERMS)[number] | "net_15";

export const INVOICE_TERMS_LABEL: Record<InvoiceTerms, string> = {
  due_on_receipt: "Due on receipt",
  net_14: "Net 14",
  net_15: "Net 15",
  net_30: "Net 30",
  net_60: "Net 60",
  custom: "Custom date",
};

const TERMS_DAYS: Record<Exclude<InvoiceTerms, "custom">, number> = {
  due_on_receipt: 0,
  net_14: 14,
  net_15: 15,
  net_30: 30,
  net_60: 60,
};

export const INVOICE_STATUSES = ["draft", "issued", "sent", "partially_paid", "paid", "overdue", "void"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
/** What is stored; paid / partially paid / overdue are derived. */
export type InvoiceLifecycle = "draft" | "issued" | "sent" | "void";

/** Issuing creates the receivable; sending records a separate external action. */
export function isIssuedInvoice(status: string): boolean {
  return status === "issued" || status === "sent";
}

export type InvoiceIssuerSnapshot = {
  name: string;
  address?: string;
  email?: string;
  registrationNumber?: string;
  logoStorageId?: string;
};

export const INVOICE_DELIVERY_METHODS = ["email", "portal", "post", "hand_delivery", "other"] as const;
export type InvoiceDeliveryMethod = (typeof INVOICE_DELIVERY_METHODS)[number];
export const INVOICE_DELIVERY_METHOD_LABEL: Record<InvoiceDeliveryMethod, string> = {
  email: "Email", portal: "Client portal", post: "Post", hand_delivery: "Hand delivery", other: "Other",
};
export type InvoiceExternalDelivery = {
  sentDate: string;
  method: InvoiceDeliveryMethod;
  source?: "manual" | "automation";
  automationRunId?: string;
  recipient?: string;
  reference?: string;
  note?: string;
  recordedAtISO: string;
  recordedByName?: string;
  recordedByUserId?: string;
};

export const INVOICE_CLIENT_RESPONSES = ["accepted", "changes_requested", "disputed", "declined"] as const;
export type InvoiceClientResponseKind = (typeof INVOICE_CLIENT_RESPONSES)[number];
export const INVOICE_CLIENT_RESPONSE_LABEL: Record<InvoiceClientResponseKind, string> = {
  accepted: "Accepted", changes_requested: "Changes requested", disputed: "Disputed", declined: "Declined",
};
export type InvoiceClientResponse = {
  response: InvoiceClientResponseKind;
  date: string;
  customerName: string;
  note?: string;
  reference?: string;
  idempotencyKey: string;
  recordedAtISO: string;
  recordedByName?: string;
  recordedByUserId?: string;
};

export const INVOICE_STATUS_LABEL: Record<InvoiceStatus, string> = {
  draft: "Draft",
  issued: "Issued",
  sent: "Sent",
  partially_paid: "Partly paid",
  paid: "Paid",
  overdue: "Overdue",
  void: "Void",
};

export const PAYMENT_METHODS = ["e_transfer", "cheque", "cash", "card", "direct_deposit", "other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  e_transfer: "E-transfer",
  cheque: "Cheque",
  cash: "Cash",
  card: "Card",
  direct_deposit: "Direct deposit",
  other: "Other",
};

export const SERIES_FREQUENCIES = ["weekly", "every_2_weeks", "every_4_weeks", "monthly", "quarterly", "annually"] as const;
export type SeriesFrequency = (typeof SERIES_FREQUENCIES)[number];
export const SERIES_FREQUENCY_LABEL: Record<SeriesFrequency, string> = {
  weekly: "Weekly",
  every_2_weeks: "Every 2 weeks",
  every_4_weeks: "Every 4 weeks",
  monthly: "Monthly",
  quarterly: "Quarterly",
  annually: "Annually",
};
const FREQUENCY_MONTHS: Partial<Record<SeriesFrequency, number>> = { monthly: 1, quarterly: 3, annually: 12 };
/** Week-based series step by whole weeks from the start date (same weekday). */
const FREQUENCY_WEEKS: Partial<Record<SeriesFrequency, number>> = { weekly: 1, every_2_weeks: 2, every_4_weeks: 4 };

export type InvoiceLine = {
  /** Versioned, evidenced guidance; collection and exemption are separate decisions. */
  taxAssessment?: import("./tax").TaxAssessment;
  key: string;
  catalogItemId?: string;
  item: string;
  description?: string;
  sku?: string;
  unit?: string;
  taxMode?: "exclusive" | "inclusive";
  rateOverridden?: boolean;
  imageUrl?: string;
  manufacturer?: string;
  partNumber?: string;
  upc?: string;
  ean?: string;
  isbn?: string;
  customField?: string;
  batchNumber?: string;
  serialNumbers?: string[];
  quantity: number;
  unitPriceCents: number;
  /** Optional sales tax on this line, as a percentage (5 = 5%). */
  taxRatePercent?: number;
  /** Shown on the invoice next to the tax, e.g. "GST" or "HST". */
  taxLabel?: string;
  /** Further taxes on the same line, such as PST beside GST. Each is its own amount on the invoice. */
  additionalTaxes?: Array<{ label: string; ratePercent: number }>;
  /** Reporting tags (at most one per tag group), copied onto the revenue line in the books. */
  tagIds?: string[];
};

export type InvoiceDiscount = { kind: "percent" | "amount"; value: number };

export type InvoicePayment = {
  /** customer_credit: paid from the customer's credit balance (shared/customerCredits.ts), no bank line. */
  kind?: "payment" | "credit" | "write_off" | "refund" | "customer_credit";
  /** The customer credit this settlement used (customer_credit) or created (a refund kept as credit). */
  customerCreditId?: string;
  idempotencyKey?: string;
  sourcePaymentKey?: string;
  reversedDate?: string;
  reversedAtISO?: string;
  reversalReason?: string;
  reversalJournalEntryId?: string;
  reversalCashBasisEntryId?: string;
  restoredTransactionJournalEntryId?: string;
  replacedTransactionEntryId?: string;
  bankTransferJournalEntryId?: string;
  fxRateMicros?: number;
  fxSource?: string;
  baseAmountCents?: number;
  bookValueCents?: number;
  fxGainLossCents?: number;
  key: string;
  date: string;
  amountCents: number;
  method: string;
  reference?: string;
  financialTransactionId?: string;
  note?: string;
  recordedAtISO?: string;
  /** Where the payment was deposited in the books (the linked bank line's account otherwise). */
  depositAccountId?: string;
  /** Dr deposit / Cr receivable (basis "both"). */
  journalEntryId?: string;
  /** The cash-basis recognition of the paid share (basis "cash-only"). */
  cashBasisEntryId?: string;
};

export type InvoiceTotals = ReturnType<typeof computeInvoiceMoneyTotals>;

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = DATE_ONLY.exec(value);
  if (!match) return false;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}

function daysInMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + days));
  return `${next.getUTCFullYear()}-${pad2(next.getUTCMonth() + 1)}-${pad2(next.getUTCDate())}`;
}

export function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

/** Adds whole months, clamping to the last day of a shorter month (Jan 31 + 1 → Feb 28). */
export function addMonthsClamped(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const index = y * 12 + (m - 1) + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return `${year}-${pad2(month)}-${pad2(Math.min(d, daysInMonth(year, month)))}`;
}

export function dueDateForTerms(issueDate: string, terms: InvoiceTerms | string, customDueDate?: string): string {
  if (terms === "custom") return customDueDate && isCalendarDate(customDueDate) ? customDueDate : issueDate;
  const days = TERMS_DAYS[terms as Exclude<InvoiceTerms, "custom">];
  return addDays(issueDate, days ?? 0);
}

/** Round half away from zero, the usual rule for sales tax and receipts. */
export function roundCents(value: number): number {
  return Math.sign(value) * Math.round(Math.abs(value));
}

export function lineAmountCents(line: Pick<InvoiceLine, "quantity" | "unitPriceCents">): number {
  return roundCents(Number(line.quantity || 0) * Number(line.unitPriceCents || 0));
}

/**
 * Totals for an invoice. The discount comes off the subtotal before tax and is
 * spread over the lines in proportion to their amounts (largest remainder, so
 * the shares add up exactly). Tax is computed per rate on the discounted base
 * of the lines carrying that rate, and rounded once per rate.
 */
export function computeInvoiceTotals(lines: InvoiceLine[], discount?: InvoiceDiscount | null, options?: InvoiceMoneyOptions | null): InvoiceTotals {
  return computeInvoiceMoneyTotals(lines, discount, options);
}

/** Split `total` across `weights` so the parts sum exactly to `total`. */
export function allocateProportionally(total: number, weights: number[]): number[] {
  const sum = weights.reduce((acc, w) => acc + Math.max(0, w), 0);
  if (!total || !sum) return weights.map(() => 0);
  const raw = weights.map((w) => (Math.max(0, w) * total) / sum);
  const floors = raw.map(Math.floor);
  let remainder = total - floors.reduce((acc, n) => acc + n, 0);
  const order = raw.map((value, index) => ({ index, frac: value - Math.floor(value) })).sort((a, b) => b.frac - a.frac || a.index - b.index);
  for (const { index } of order) {
    if (remainder <= 0) break;
    floors[index] += 1;
    remainder -= 1;
  }
  return floors;
}

export function paidCents(payments: Array<Pick<InvoicePayment, "amountCents" | "kind" | "reversedDate">> | undefined): number {
  return settlementTotals(payments ?? []).settledCents;
}

export type StatusInput = {
  status: InvoiceLifecycle | string;
  dueDate: string;
  totalCents: number;
  payments?: Array<Pick<InvoicePayment, "amountCents">>;
};

/**
 * The status a person sees. `today` must be the organisation's local calendar
 * date (not the UTC date): an invoice due today is not overdue until tomorrow.
 */
export function deriveInvoiceStatus(invoice: StatusInput, today: string): InvoiceStatus {
  if (invoice.status === "void") return "void";
  if (invoice.status === "draft") return "draft";
  const paid = paidCents(invoice.payments);
  const balance = invoice.totalCents - paid;
  if (balance <= 0 && (invoice.totalCents > 0 || paid > 0)) return "paid";
  if (invoice.totalCents <= 0) return "paid";
  if (invoice.dueDate < today) return "overdue";
  if (paid > 0) return "partially_paid";
  return invoice.status === "issued" ? "issued" : "sent";
}

export function daysOverdue(dueDate: string, today: string): number {
  return Math.max(0, daysBetween(dueDate, today));
}

/** True for sent invoices that still have something to collect. */
export function isOpenStatus(status: InvoiceStatus): boolean {
  return status === "issued" || status === "sent" || status === "partially_paid" || status === "overdue";
}

export const DEFAULT_INVOICE_PREFIX = "INV-";
export const INVOICE_NUMBER_PADDING = 4;

export function normalizeInvoicePrefix(prefix: string | undefined | null): string {
  const cleaned = String(prefix ?? "").replace(/[^A-Za-z0-9\-_/.#]/g, "").slice(0, 12);
  return cleaned || DEFAULT_INVOICE_PREFIX;
}

export function formatInvoiceNumber(prefix: string, sequence: number, padding = INVOICE_NUMBER_PADDING): string {
  return `${normalizeInvoicePrefix(prefix)}${String(Math.max(1, Math.floor(sequence))).padStart(padding, "0")}`;
}

/**
 * The next sequence for a workspace: the configured next number, but never
 * one already used (so changing the prefix back, or importing, cannot reuse a
 * number).
 */
export function nextInvoiceSequence(existing: Array<Record<string, any>>, configuredNext?: number | null): number {
  const highest = existing.reduce((max, row) => Math.max(max, Number(row.sequence) || 0), 0);
  return Math.max(highest + 1, Math.floor(Number(configuredNext) || 1));
}

export type SeriesSchedule = {
  frequency: SeriesFrequency | string;
  startDate: string;
  endKind: "never" | "after_count" | "on_date" | string;
  endAfterCount?: number | null;
  endDate?: string | null;
};

/** Issue date of the n-th invoice in a series (0 = the first), anchored to the start date. */
export function seriesOccurrenceDate(schedule: Pick<SeriesSchedule, "frequency" | "startDate">, index: number): string {
  const weeks = FREQUENCY_WEEKS[schedule.frequency as SeriesFrequency];
  if (weeks) return addDays(schedule.startDate, weeks * 7 * index);
  const months = FREQUENCY_MONTHS[schedule.frequency as SeriesFrequency] ?? 1;
  return addMonthsClamped(schedule.startDate, months * index);
}

/** The next issue date after `issuedCount` invoices, or null when the series has ended. */
/** `skippedCount` occurrences were skipped on purpose: they move the date on but don't count toward "after N invoices". */
export function seriesNextIssueDate(schedule: SeriesSchedule, issuedCount: number, skippedCount = 0): string | null {
  if (schedule.endKind === "after_count" && issuedCount >= Math.max(1, Number(schedule.endAfterCount) || 1)) return null;
  const next = seriesOccurrenceDate(schedule, issuedCount + Math.max(0, Math.floor(skippedCount)));
  if (schedule.endKind === "on_date" && schedule.endDate && next > schedule.endDate) return null;
  return next;
}

export function seriesSummary(schedule: SeriesSchedule): string {
  const freq = SERIES_FREQUENCY_LABEL[schedule.frequency as SeriesFrequency] ?? schedule.frequency;
  if (schedule.endKind === "after_count") return `${freq}, ${schedule.endAfterCount} invoices`;
  if (schedule.endKind === "on_date" && schedule.endDate) return `${freq}, until ${humanDate(schedule.endDate)}`;
  return `${freq}, no end date`;
}

export type CandidateTransaction = {
  releasedDate?: string;
  _id: string;
  date: string;
  amountCents: number;
  description?: string;
  counterparty?: string;
  memo?: string;
};

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Whether a bank description, payee or memo quotes this document number the
 * way people type it into an e-Transfer message or a cheque memo: "INV-0042",
 * "inv 42", "#42", "Invoice 0042", "invoice no. 42". Leading zeros don't
 * matter, but the number must stand alone: "#420", "INV-00421" and "1042" do
 * not quote invoice 42. A bare "42" without a label or "#" doesn't count.
 */
export function invoiceNumberMentioned(number: string | undefined, ...texts: Array<string | undefined>): boolean {
  const parsed = /^(.*?)(\d+)$/.exec(String(number ?? "").trim());
  if (!parsed) return false;
  const sequence = Number(parsed[2]);
  if (!Number.isSafeInteger(sequence) || sequence <= 0) return false;
  const prefix = parsed[1].replace(/[^a-z]/gi, "").toLowerCase();
  const words = [...new Set(["invoice", "inv", ...(prefix ? [prefix] : [])])].sort((a, b) => b.length - a.length);
  const label = `(?:${words.map(escapeRegExp).join("|")})`;
  const pattern = new RegExp(`(?:(?<![a-z])${label}\\s*(?:no\\.?|num(?:ber)?\\.?)?\\s*[-#:.]?\\s*|#\\s*)0*(\\d+)(?!\\d)`, "gi");
  for (const text of texts) {
    if (!text) continue;
    for (const match of text.matchAll(pattern)) {
      // "#" or a label must not sit right after another digit ("12#42").
      const before = match.index ? text[match.index - 1] : "";
      if (before && /\d/.test(before)) continue;
      if (Number(match[1]) === sequence) return true;
    }
  }
  return false;
}

/** A receivable or payable that a bank line could settle, in the words the scorer needs. */
export type MatchableDocument = {
  /** What is still owed, positive. */
  balanceCents: number;
  /** The document's full amount, when different from the balance. */
  totalCents?: number;
  /** The due date (or pay date) the payment should be near. */
  dueDate: string;
  /** Payments rarely arrive long before this (the issue date). */
  earliestDate?: string;
  /** The customer or payee name. */
  name?: string;
  /** The document number to look for in the bank text. */
  number?: string;
};

/** A bank line, with the amount as a positive magnitude. */
export type MatchableLine = { amountCents: number; date: string; description?: string; counterparty?: string; memo?: string };

export type BankMatchScore = { score: number; exact: boolean; numberMentioned: boolean; reasons: string[] };

/**
 * How well a bank line fits a document, and why: an exact amount scores
 * highest, then the full total, a close amount, or a part payment; then
 * closeness to the due date, the payer or payee name, and the document number
 * quoted in the bank text (a strong signal, worth about as much as the
 * amount). Null when the line can't be this document's payment (too large
 * without the number quoted, or far before the document existed).
 */
export function scoreBankMatch(line: MatchableLine, doc: MatchableDocument): BankMatchScore | null {
  if (!(line.amountCents > 0) || !(doc.balanceCents > 0)) return null;
  if (doc.earliestDate && line.date < addDays(doc.earliestDate, -7)) return null;
  const reasons: string[] = [];
  const numberMentioned = invoiceNumberMentioned(doc.number, line.description, line.counterparty, line.memo);
  let score = 0;
  if (line.amountCents === doc.balanceCents) { score += 60; reasons.push("Exact amount"); }
  else if (doc.totalCents !== undefined && line.amountCents === doc.totalCents) { score += 45; reasons.push("Matches the full amount"); }
  else if (Math.abs(line.amountCents - doc.balanceCents) <= Math.max(100, doc.balanceCents * 0.02)) { score += 25; reasons.push("Close amount"); }
  else if (line.amountCents < doc.balanceCents) { score += 5; reasons.push("Part of the balance"); }
  else if (numberMentioned) reasons.push("More than the balance");
  else return null;
  const distance = Math.abs(daysBetween(doc.dueDate, line.date));
  score += Math.max(0, 20 - Math.floor(distance / 3));
  if (distance <= 14) reasons.push(distance === 0 ? "On the due date" : `${distance} day${distance === 1 ? "" : "s"} from the due date`);
  const name = (doc.name ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((part) => part.length > 2);
  const haystack = `${line.description ?? ""} ${line.counterparty ?? ""} ${line.memo ?? ""}`.toLowerCase();
  if (name.some((part) => haystack.includes(part))) { score += 20; reasons.push("Name matches"); }
  if (numberMentioned) { score += 40; reasons.push(`${doc.number} quoted in the bank details`); }
  return { score, exact: line.amountCents === doc.balanceCents, numberMentioned, reasons };
}

/**
 * Money-in bank lines that could be this invoice's payment: an exact match on
 * the balance (or the full total) scores highest, then a near amount, then
 * closeness to the issue/due dates, a name match, and the invoice number
 * quoted in the description, payee or memo. Lines already linked to another
 * payment are excluded by the caller.
 */
export function suggestPaymentTransactions(
  invoice: { issueDate: string; dueDate: string; totalCents: number; balanceCents: number; billToName?: string; number?: string },
  transactions: CandidateTransaction[],
  limit = 4,
) {
  const scored = transactions
    .map((txn) => {
      const match = scoreBankMatch(txn, { balanceCents: invoice.balanceCents, totalCents: invoice.totalCents, dueDate: invoice.dueDate, earliestDate: invoice.issueDate, name: invoice.billToName, number: invoice.number });
      return match && match.score >= 30 ? { ...txn, score: match.score, exact: match.exact, reasons: match.reasons } : null;
    })
    .filter((row): row is CandidateTransaction & { score: number; exact: boolean; reasons: string[] } => row !== null);
  return scored.sort((a, b) => b.score - a.score || b.date.localeCompare(a.date)).slice(0, limit);
}

export type PartyLike = {
  partyKind?: string;
  memberId?: string;
  counterpartyId?: string;
  billToName: string;
  billToEmail?: string;
};

export function partyKey(party: PartyLike): string {
  if (party.partyKind === "member" && party.memberId) return `member:${party.memberId}`;
  if (party.partyKind === "organization" && party.counterpartyId) return `organization:${party.counterpartyId}`;
  return `name:${party.billToName.trim().toLowerCase()}`;
}

export type CustomerSummary = {
  key: string;
  name: string;
  email?: string;
  address?: string;
  partyKind: string;
  memberId?: string;
  counterpartyId?: string;
  invoiceCount: number;
  billedCents: number;
  outstandingCents: number;
  overdueCents: number;
  lastIssueDate?: string;
  /** The latest cash payment received from this customer (reversed payments, credits and write-offs don't count). */
  lastPaidDate?: string;
  /** Unused customer credit in the books currency (shared/customerCredits.ts). */
  creditCents?: number;
};

/**
 * Bill-to parties with what they have been billed and still owe (drafts and
 * voids excluded). Saved customers are listed even before their first invoice,
 * and their current record wins over the name printed on older invoices.
 */
export function summarizeCustomers(
  invoices: Array<PartyLike & { status: InvoiceStatus; totalCents: number; balanceCents: number; issueDate: string; billToAddress?: string; payments?: ReadonlyArray<{ date: string; amountCents: number; kind?: string; reversedDate?: string }> }>,
  saved: ReadonlyArray<{ _id: string; name: string; email?: string; address?: string; kind?: string }> = [],
): CustomerSummary[] {
  const map = new Map<string, CustomerSummary>();
  for (const invoice of invoices) {
    if (invoice.status === "draft" || invoice.status === "void") continue;
    const key = partyKey(invoice);
    const row = map.get(key) ?? {
      key,
      name: invoice.billToName,
      email: invoice.billToEmail,
      address: invoice.billToAddress,
      partyKind: invoice.partyKind ?? "custom",
      memberId: invoice.memberId,
      counterpartyId: invoice.counterpartyId,
      invoiceCount: 0,
      billedCents: 0,
      outstandingCents: 0,
      overdueCents: 0,
    };
    row.invoiceCount += 1;
    row.billedCents += invoice.totalCents;
    row.outstandingCents += Math.max(0, invoice.balanceCents);
    if (invoice.status === "overdue") row.overdueCents += Math.max(0, invoice.balanceCents);
    for (const payment of invoice.payments ?? []) {
      if (payment.reversedDate || (payment.kind && payment.kind !== "payment") || payment.amountCents <= 0) continue;
      if (!row.lastPaidDate || payment.date > row.lastPaidDate) row.lastPaidDate = payment.date;
    }
    if (!row.lastIssueDate || invoice.issueDate > row.lastIssueDate) {
      row.lastIssueDate = invoice.issueDate;
      row.name = invoice.billToName;
      row.email = invoice.billToEmail ?? row.email;
      row.address = invoice.billToAddress ?? row.address;
    }
    map.set(key, row);
  }
  for (const party of saved) {
    const key = partyKey({ partyKind: "organization", counterpartyId: party._id, billToName: party.name });
    const row = map.get(key);
    if (row) Object.assign(row, { name: party.name, email: party.email ?? row.email, address: party.address ?? row.address });
    else if (party.kind === "customer") map.set(key, { key, name: party.name, email: party.email, address: party.address, partyKind: "organization", counterpartyId: party._id, invoiceCount: 0, billedCents: 0, outstandingCents: 0, overdueCents: 0 });
  }
  return [...map.values()].sort((a, b) => b.outstandingCents - a.outstandingCents || a.name.localeCompare(b.name));
}

/** First and last calendar day of the month containing `date`. */
export function monthBounds(date: string): { start: string; end: string } {
  const [y, m] = date.split("-").map(Number);
  return { start: `${y}-${pad2(m)}-01`, end: `${y}-${pad2(m)}-${pad2(daysInMonth(y, m))}` };
}

/** Validate a line list from a client; returns the first problem or null. */
export function validateInvoiceLines(lines: InvoiceLine[]): string | null {
  if (!lines.length) return "Add at least one line item.";
  for (const [index, line] of lines.entries()) {
    const label = `Line ${index + 1}`;
    if (!String(line.item ?? "").trim()) return `${label} needs an item name.`;
    if (!Number.isFinite(Number(line.quantity)) || Number(line.quantity) <= 0) return `${label} needs a quantity above zero.`;
    if (!Number.isFinite(Number(line.unitPriceCents)) || Number(line.unitPriceCents) < 0) return `${label} needs a price of zero or more.`;
    const rate = Number(line.taxRatePercent ?? 0);
    if (!Number.isFinite(rate) || rate < 0 || rate > 30) return `${label} has a tax rate outside 0–30%.`;
    if ((line.additionalTaxes ?? []).some((tax) => !Number.isFinite(Number(tax.ratePercent)) || tax.ratePercent <= 0 || tax.ratePercent > 30)) return `${label} has a tax rate outside 0–30%.`;
  }
  return null;
}


/** Signed cash activity uses the original and correction dates, preserving history. */
export function invoiceCashActivity(payments: ReadonlyArray<Pick<InvoicePayment, "kind" | "date" | "amountCents" | "reversedDate"> & { method?: string }> = [], from: string, to: string) {
  let amountCents = 0, hasActivity = false;
  for (const payment of payments) {
    // Cash in and out only: a refund kept as customer credit moves no money.
    if ((payment.kind && payment.kind !== "payment" && payment.kind !== "refund") || payment.method === "customer_credit") continue;
    if (payment.date >= from && payment.date <= to) { amountCents += payment.amountCents; hasActivity = true; }
    if (payment.reversedDate && payment.reversedDate >= from && payment.reversedDate <= to) { amountCents -= payment.amountCents; hasActivity = true; }
  }
  return { amountCents, hasActivity };
}

/** Totals for one currency only; callers must choose a currency before adding amounts. */
export function invoiceCurrencySummary(rows: Array<{ currency: string; status: InvoiceStatus; balanceCents: number; totalCents: number; needsAction?: unknown[]; payments?: InvoicePayment[] }>, currency: string, today: string) {
  const summary = { outstandingCents: 0, outstandingCount: 0, overdueCents: 0, overdueCount: 0, paidLast30Cents: 0, paidLast30Count: 0, draftCents: 0, draftCount: 0, needsActionCount: 0 };
  const since = addDays(today, -30);
  for (const row of rows) {
    if (row.currency !== currency) continue;
    if (row.needsAction?.length) summary.needsActionCount++;
    if (isOpenStatus(row.status)) { summary.outstandingCents += row.balanceCents; summary.outstandingCount++; }
    if (row.status === "overdue") { summary.overdueCents += row.balanceCents; summary.overdueCount++; }
    if (row.status === "draft") { summary.draftCents += row.totalCents; summary.draftCount++; }
    const cash = invoiceCashActivity(row.payments, since, today);
    if (cash.hasActivity) { summary.paidLast30Count++; summary.paidLast30Cents += cash.amountCents; }
  }
  return summary;
}
