/**
 * Receivables and payables aging as standard reports: what customers owe
 * (open invoices) or what is owed to vendors (open bills) as of a date,
 * grouped by customer or vendor and spread over aging buckets.
 *
 * Buckets are "Current" (not yet due), then `periods` buckets of
 * `periodDays` days each (1–30, 31–60, 61–90 by default), then "Over N".
 * Age counts from the due date (or the document date when `ageBy` is
 * "document"); a document with no due date ages from its document date. A
 * document due exactly on the as-of date is current.
 *
 * The open amount is the document total less every payment, credit and
 * write-off dated on or before the as-of date and not reversed by then
 * (`historicalSettlements`), so partial payments and credits reduce it. A
 * document paid past its total keeps its negative (credit) balance in its
 * bucket so the totals tie to the receivable or payable account.
 *
 * Receivables only: a customer's unapplied credit (money held for them,
 * shared/customerCredits.ts) as of the date is its own negative column,
 * "Unapplied credit", beside the buckets. It isn't aged (it is not owed by
 * anyone), but it is in each customer's total and in the report's total, so
 * the total ties to the books: Accounts receivable less Customer credits and
 * deposits (scripts/check-customer-credit.ts proves it). A customer holding
 * only credit has a row of their own.
 *
 * Pure TypeScript over the projected invoice and bill rows the report builder
 * already loads (`commerceReports.sourcePage`); shared by the Reports page and
 * scripts/check-aging-report.ts.
 */
import { daysBetween } from "./invoicing";
import { documentActiveAt, historicalSettlements } from "./commerceReportSources";
import { agingCredits, type CustomerCreditLike } from "./customerCredits";

export type AgingKind = "receivable" | "payable";
export type AgingAgeBy = "due" | "document";

export const AGING_MIN_PERIODS = 1;
export const AGING_MAX_PERIODS = 12;
export const AGING_DEFAULT_PERIODS = 3;
export const AGING_DEFAULT_PERIOD_DAYS = 30;
export const AGING_MAX_PERIOD_DAYS = 365;

export type AgingBucket = {
  id: string;
  label: string;
  /** Inclusive day range; `min` null for Current, `max` null for the last bucket. */
  min: number | null;
  max: number | null;
  overdue: boolean;
};

export type AgingDocument = {
  id: string;
  number: string;
  partyKey: string;
  partyName: string;
  documentDate: string;
  dueDate: string;
  /** Days past the due date (or since the document date when aging by document date); 0 or less is current. */
  ageDays: number;
  totalCents: number;
  settledCents: number;
  openCents: number;
  bucketId: string;
  href: string;
};

export type AgingPartyRow = {
  key: string;
  name: string;
  values: Record<string, number>;
  /** Open documents less the customer's unapplied credit. */
  totalCents: number;
  overdueCents: number;
  /** The customer's unapplied credit as of the date, negative (receivables only; 0 otherwise). */
  unappliedCreditCents: number;
  /** Share of the whole open amount; null when the whole is zero. */
  share: number | null;
  documents: AgingDocument[];
};

export type AgingReport = {
  kind: AgingKind;
  asOf: string;
  ageBy: AgingAgeBy;
  currency: string;
  currencies: string[];
  buckets: AgingBucket[];
  rows: AgingPartyRow[];
  /** `creditCents`: documents paid past their total; `unappliedCreditCents`: customer credits held (both negative). */
  totals: { values: Record<string, number>; totalCents: number; overdueCents: number; currentCents: number; creditCents: number; unappliedCreditCents: number; documentCount: number };
  /** Whether any customer holds unapplied credit (the report shows its column). */
  hasCredits: boolean;
  /** The open document (positive balance) that has waited longest, if any. */
  oldest: AgingDocument | null;
};

type Row = Record<string, any>;

function clampInt(value: unknown, min: number, max: number, fallback: number) {
  const number = Math.trunc(Number(value));
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

/** Normalise a requested bucket layout to 1–12 periods of 1–365 days. */
export function agingLayout(periods?: unknown, periodDays?: unknown) {
  return {
    periods: clampInt(periods ?? AGING_DEFAULT_PERIODS, AGING_MIN_PERIODS, AGING_MAX_PERIODS, AGING_DEFAULT_PERIODS),
    periodDays: clampInt(periodDays ?? AGING_DEFAULT_PERIOD_DAYS, 1, AGING_MAX_PERIOD_DAYS, AGING_DEFAULT_PERIOD_DAYS),
  };
}

/** Current, then `periods` buckets of `periodDays` days, then "Over N days". */
export function agingBuckets(periods: number, periodDays: number): AgingBucket[] {
  const layout = agingLayout(periods, periodDays);
  const buckets: AgingBucket[] = [{ id: "current", label: "Current", min: null, max: 0, overdue: false }];
  for (let index = 0; index < layout.periods; index += 1) {
    const min = index * layout.periodDays + 1;
    const max = (index + 1) * layout.periodDays;
    buckets.push({ id: `d${min}`, label: `${min}–${max}`, min, max, overdue: true });
  }
  const last = layout.periods * layout.periodDays;
  buckets.push({ id: "over", label: `Over ${last}`, min: last + 1, max: null, overdue: true });
  return buckets;
}

export function bucketForAge(buckets: AgingBucket[], ageDays: number) {
  return buckets.find((bucket) => (bucket.min === null || ageDays >= bucket.min) && (bucket.max === null || ageDays <= bucket.max)) ?? buckets[buckets.length - 1];
}

const isoDate = (value: unknown) => {
  const text = String(value ?? "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : "";
};

function partyOf(row: Row, kind: AgingKind) {
  if (kind === "payable") {
    const name = String(row.vendorName ?? "").trim() || "Unnamed vendor";
    return { key: row.vendorId ? `vendor:${row.vendorId}` : `name:${name.toLowerCase()}`, name };
  }
  const name = String(row.billToName ?? "").trim() || "Unnamed customer";
  const id = row.counterpartyId ?? row.memberId;
  return { key: id ? `party:${id}` : `name:${name.toLowerCase()}`, name };
}

/** The currencies the documents are in, most used first (CAD when there are none). */
export function agingCurrencies(records: Row[]) {
  const counts = new Map<string, number>();
  for (const row of records) if (/^[A-Z]{3}$/.test(String(row.currency ?? ""))) counts.set(row.currency, (counts.get(row.currency) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([code]) => code);
  return ranked.length ? ranked : ["CAD"];
}

/**
 * The open documents as of `asOf`, one per invoice or bill with a balance:
 * issued (or approved, for bills) on or before the date, not voided or
 * cancelled by then, and not a draft.
 */
export function agingDocuments(records: Row[], options: { kind: AgingKind; asOf: string; ageBy?: AgingAgeBy; currency: string; buckets: AgingBucket[]; party?: string }): AgingDocument[] {
  const payable = options.kind === "payable";
  const filters = { asOf: options.asOf, includeDrafts: false };
  const search = String(options.party ?? "").trim().toLowerCase();
  const out: AgingDocument[] = [];
  for (const row of records) {
    if (row.currency !== options.currency || !documentActiveAt(row, filters, payable)) continue;
    const party = partyOf(row, options.kind);
    if (search && !party.name.toLowerCase().includes(search)) continue;
    const totalCents = Math.round(Number(row.totalCents) || 0);
    const settledCents = historicalSettlements(row.payments, options.asOf);
    const openCents = totalCents - settledCents;
    if (!openCents) continue;
    const documentDate = isoDate(payable ? row.billDate : row.issueDate);
    const dueDate = isoDate(row.dueDate) || documentDate;
    const from = options.ageBy === "document" ? documentDate : dueDate;
    const ageDays = from ? daysBetween(from, options.asOf) : 0;
    const bucket = bucketForAge(options.buckets, ageDays);
    out.push({
      id: String(row._id),
      number: String((payable ? row.billNumber : row.number) ?? "").trim() || (payable ? "Bill" : "Invoice"),
      partyKey: party.key,
      partyName: party.name,
      documentDate,
      dueDate,
      ageDays,
      totalCents,
      settledCents,
      openCents,
      bucketId: bucket.id,
      href: payable ? `/app/financials/bills?bill=${encodeURIComponent(String(row._id))}` : `/app/invoices?invoice=${encodeURIComponent(String(row._id))}`,
    });
  }
  return out.sort((a, b) => b.ageDays - a.ageDays || a.number.localeCompare(b.number, undefined, { numeric: true }));
}

/** The aging report: one row per customer or vendor, a totals row and the summary figures. */
export function buildAgingReport(records: Row[], options: { kind: AgingKind; asOf: string; ageBy?: AgingAgeBy; currency?: string | null; periods?: number; periodDays?: number; party?: string; credits?: ReadonlyArray<CustomerCreditLike> }): AgingReport {
  if (!isoDate(options.asOf)) throw new Error("Choose a valid as-of date.");
  const layout = agingLayout(options.periods, options.periodDays);
  const buckets = agingBuckets(layout.periods, layout.periodDays);
  const credits = options.kind === "receivable" ? options.credits ?? [] : [];
  const currencies = agingCurrencies([...records, ...credits]);
  const currency = options.currency && currencies.includes(options.currency) ? options.currency : currencies[0];
  const ageBy: AgingAgeBy = options.ageBy === "document" ? "document" : "due";
  const documents = agingDocuments(records, { kind: options.kind, asOf: options.asOf, ageBy, currency, buckets, party: options.party });
  const zero = () => Object.fromEntries(buckets.map((bucket) => [bucket.id, 0])) as Record<string, number>;
  const overdueIds = new Set(buckets.filter((bucket) => bucket.overdue).map((bucket) => bucket.id));
  const byParty = new Map<string, AgingPartyRow>();
  const totals = { values: zero(), totalCents: 0, overdueCents: 0, currentCents: 0, creditCents: 0, unappliedCreditCents: 0, documentCount: documents.length };
  for (const document of documents) {
    const row = byParty.get(document.partyKey) ?? { key: document.partyKey, name: document.partyName, values: zero(), totalCents: 0, overdueCents: 0, unappliedCreditCents: 0, share: null, documents: [] };
    row.values[document.bucketId] += document.openCents;
    row.totalCents += document.openCents;
    if (overdueIds.has(document.bucketId)) row.overdueCents += document.openCents;
    row.documents.push(document);
    byParty.set(document.partyKey, row);
    totals.values[document.bucketId] += document.openCents;
    totals.totalCents += document.openCents;
    if (overdueIds.has(document.bucketId)) totals.overdueCents += document.openCents;
    else totals.currentCents += document.openCents;
    if (document.openCents < 0) totals.creditCents += document.openCents;
  }
  // Unapplied customer credit: its own negative column, in each customer's total and the report's.
  for (const credit of agingCredits(credits, { asOf: options.asOf, currency, party: options.party })) {
    const row = byParty.get(credit.partyKey) ?? { key: credit.partyKey, name: credit.partyName, values: zero(), totalCents: 0, overdueCents: 0, unappliedCreditCents: 0, share: null, documents: [] };
    row.unappliedCreditCents -= credit.cents;
    row.totalCents -= credit.cents;
    byParty.set(credit.partyKey, row);
    totals.unappliedCreditCents -= credit.cents;
    totals.totalCents -= credit.cents;
  }
  const rows = [...byParty.values()]
    .map((row) => ({ ...row, share: totals.totalCents ? row.totalCents / totals.totalCents : null }))
    .sort((a, b) => b.totalCents - a.totalCents || a.name.localeCompare(b.name));
  const oldest = documents.filter((document) => document.openCents > 0).sort((a, b) => b.ageDays - a.ageDays)[0] ?? null;
  return { kind: options.kind, asOf: options.asOf, ageBy, currency, currencies, buckets, rows, totals, hasCredits: totals.unappliedCreditCents !== 0, oldest };
}

/**
 * The documents behind one cell: a party (or every party, `null`) and a
 * bucket id, "overdue" for every overdue bucket, or `null` for all.
 */
export function agingCellDocuments(report: AgingReport, partyKey: string | null, bucketId: string | null) {
  const overdue = new Set(report.buckets.filter((bucket) => bucket.overdue).map((bucket) => bucket.id));
  const inBucket = (document: AgingDocument) => {
    if (bucketId === null) return true;
    if (bucketId === "overdue") return overdue.has(document.bucketId);
    return document.bucketId === bucketId;
  };
  return report.rows
    .filter((row) => partyKey === null || row.key === partyKey)
    .flatMap((row) => row.documents)
    .filter(inBucket);
}
