/**
 * Payables matching: which money-out bank lines paid which imported items.
 *
 * Pure and deterministic, so the hosted query, the local runtime and the
 * check script (scripts/check-payables-matching.ts) all agree.
 *
 * Signals, strongest first:
 *  1. Reference: the bank or Interac reference the service recorded for its
 *     payment appears on the bank line. Certain, whatever the amounts say.
 *  2. Payee + exact amount: the payee's name (or e-transfer address) is on
 *     the bank line and the amount equals one item, one payment group from
 *     the service, or a combination of that payee's open items.
 *  3. Payee + smaller amount: a part payment, shown with the difference.
 *  4. Amount alone: one open item with exactly that amount and no other
 *     candidate. Shown, never trusted.
 *
 * Each bank line and each item is suggested at most once; the best-scoring
 * pairing wins. A pairing a person rejected is never suggested again.
 */
import { addDays, daysBetween } from "../invoicing";

export type MatchItem = {
  id: string;
  payeeKey: string;
  payeeName: string;
  payeeEmail?: string;
  amountCents: number;
  currency?: string;
  /** earnedOn, else paidOn. Items without either match on name and amount only, with no window. */
  date?: string;
  paidOn?: string;
  paymentReference?: string;
  paymentGroupId?: string;
};

export type MatchTransaction = {
  id: string;
  date: string;
  /** Signed as stored: money out is negative. */
  amountCents: number;
  currency?: string;
  description: string;
  counterparty?: string;
  memo?: string;
  externalId?: string;
};

export type MatchKind = "reference" | "group" | "single" | "combined" | "partial" | "amount_only";
export type MatchConfidence = "high" | "medium" | "low";

export type MatchSuggestion = {
  transactionId: string;
  itemIds: string[];
  kind: MatchKind;
  confidence: MatchConfidence;
  score: number;
  /** Bank amount (positive) and the items' total; equal unless kind is partial or a reference match disagrees. */
  paidCents: number;
  itemsCents: number;
  reasons: string[];
};

/** Bank lines this many days before the earliest item are not considered (a batch is paid after it's made). */
export const MATCH_DAYS_BEFORE = 3;
/** ...nor this many days after the latest item. Contributors are often paid an issue or two later. */
export const MATCH_DAYS_AFTER = 120;
/** When the service gives a paid date, the bank line must be this close to it. */
export const MATCH_PAID_ON_DAYS = 7;
/** Most open items of one payee considered for a combination. */
export const MATCH_COMBINATION_ITEMS = 24;

const SCORES: Record<MatchKind, number> = { reference: 100, group: 90, single: 80, combined: 75, partial: 45, amount_only: 35 };

/** The key a rejection is stored under: the bank line and the sorted item ids. */
export function matchKey(transactionId: string, itemIds: readonly string[]): string {
  return `${transactionId}|${[...itemIds].sort().join(",")}`;
}

/* --------------------------------------------------------------- text */

function fold(value: string): string {
  return value.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

function words(value: string): string[] {
  return fold(value).split(/[^a-z0-9]+/).filter(Boolean);
}

function transactionText(txn: MatchTransaction): string {
  return [txn.description, txn.counterparty ?? "", txn.memo ?? ""].join(" ");
}

/** Reference-like tokens on a bank line: 6+ letters/digits with at least one digit, upper-cased. */
export function referenceTokens(txn: MatchTransaction): string[] {
  const text = [txn.description, txn.memo ?? "", txn.counterparty ?? "", (txn.externalId ?? "").replace(/^[a-z]+:/i, "")].join(" ");
  return [...new Set((text.match(/[A-Za-z0-9]{6,}/g) ?? []).filter((token) => /\d/.test(token)).map((token) => token.toUpperCase()))];
}

export function normalizeReference(value: string | undefined): string {
  return (value ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
}

function referenceMatches(reference: string, tokens: readonly string[]): boolean {
  if (reference.length < 6) return false;
  return tokens.some((token) => token === reference || (reference.length >= 8 && token.length >= 8 && (token.includes(reference) || reference.includes(token))));
}

/**
 * 1 when every part of the payee's name (or their e-transfer address) is on
 * the bank line, 0.5 when the surname or another long part is, else 0.
 */
const textCache = new WeakMap<MatchTransaction, { text: string; haystack: Set<string> }>();

function lineText(txn: MatchTransaction): { text: string; haystack: Set<string> } {
  let cached = textCache.get(txn);
  if (!cached) {
    const raw = transactionText(txn);
    cached = { text: fold(raw), haystack: new Set(words(raw)) };
    textCache.set(txn, cached);
  }
  return cached;
}

export function payeeNameScore(item: Pick<MatchItem, "payeeName" | "payeeEmail">, txn: MatchTransaction): number {
  const { text, haystack } = lineText(txn);
  const email = item.payeeEmail ? fold(item.payeeEmail) : "";
  if (email && text.includes(email)) return 1;
  const parts = words(item.payeeName).filter((part) => part.length >= 2);
  if (!parts.length) return 0;
  const hits = parts.filter((part) => haystack.has(part));
  if (hits.length === parts.length) return 1;
  const surname = parts[parts.length - 1];
  if (haystack.has(surname) && surname.length >= 3) return 0.5;
  if (hits.some((part) => part.length >= 4)) return 0.5;
  // An e-transfer address's name part ("jsmith" from jsmith@…) written as one word on the line.
  const local = email.split("@")[0]?.replace(/[^a-z]/g, "") ?? "";
  if (local.length >= 5 && haystack.has(local)) return 0.5;
  return 0;
}

/* ------------------------------------------------------------- windows */

function inWindow(items: readonly MatchItem[], txnDate: string): boolean {
  const paid = items.map((item) => item.paidOn).filter((date): date is string => Boolean(date));
  if (paid.length && paid.every((date) => Math.abs(daysBetween(date, txnDate)) <= MATCH_PAID_ON_DAYS)) return true;
  const dated = items.map((item) => item.date).filter((date): date is string => Boolean(date)).sort();
  if (!dated.length) return true;
  return txnDate >= addDays(dated[0], -MATCH_DAYS_BEFORE) && txnDate <= addDays(dated[dated.length - 1], MATCH_DAYS_AFTER);
}

/** 0..10: how close the bank date is to the items' paid date or, failing that, their latest date. */
function dateScore(items: readonly MatchItem[], txnDate: string): number {
  const anchor = items.map((item) => item.paidOn ?? item.date).filter((date): date is string => Boolean(date)).sort().pop();
  if (!anchor) return 0;
  const gap = Math.abs(daysBetween(anchor, txnDate));
  return Math.max(0, 10 - Math.floor(gap / 7));
}

/* -------------------------------------------------------- combinations */

/**
 * The smallest set of items whose amounts add up to exactly `target`, or
 * null. Items are tried oldest first so ties prefer settling older work.
 */
export function exactCombination(items: readonly MatchItem[], target: number): MatchItem[] | null {
  const pool = [...items].sort((a, b) => (a.date ?? "").localeCompare(b.date ?? "") || a.id.localeCompare(b.id)).slice(0, MATCH_COMBINATION_ITEMS);
  type Step = { count: number; prev: number; index: number };
  const reach = new Map<number, Step>([[0, { count: 0, prev: -1, index: -1 }]]);
  for (let index = 0; index < pool.length; index += 1) {
    const amount = pool[index].amountCents;
    for (const [sum, step] of [...reach.entries()]) {
      const next = sum + amount;
      if (next > target) continue;
      const existing = reach.get(next);
      if (!existing || existing.count > step.count + 1) reach.set(next, { count: step.count + 1, prev: sum, index });
    }
    if (reach.size > 50_000) break;
  }
  const end = reach.get(target);
  if (!end || target === 0) return null;
  const chosen: MatchItem[] = [];
  let cursor: Step | undefined = end;
  let sum = target;
  while (cursor && cursor.index >= 0) {
    chosen.push(pool[cursor.index]);
    sum = cursor.prev;
    cursor = reach.get(sum);
  }
  return chosen.reverse();
}

/** Oldest items first until the amount is used up: a part payment's likely coverage. */
function partialCoverage(items: readonly MatchItem[], amount: number): MatchItem[] {
  const chosen: MatchItem[] = [];
  let left = amount;
  for (const item of [...items].sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""))) {
    if (left <= 0) break;
    chosen.push(item);
    left -= item.amountCents;
  }
  return chosen;
}

/* ------------------------------------------------------------ suggest */

type Candidate = Omit<MatchSuggestion, "confidence"> & { nameScore: number; contested: boolean };

function sum(items: readonly MatchItem[]): number {
  return items.reduce((total, item) => total + item.amountCents, 0);
}

function candidate(txn: MatchTransaction, items: readonly MatchItem[], kind: MatchKind, nameScore: number, reasons: string[]): Candidate {
  const paidCents = -txn.amountCents;
  return {
    transactionId: txn.id,
    itemIds: items.map((item) => item.id),
    kind,
    score: SCORES[kind] + Math.round(nameScore * 10) + dateScore(items, txn.date),
    paidCents,
    itemsCents: sum(items),
    reasons,
    nameScore,
    contested: false,
  };
}

type Referenced = { item: MatchItem; reference: string };

function candidatesFor(txn: MatchTransaction, items: readonly MatchItem[], byPayee: ReadonlyMap<string, MatchItem[]>, withReference: readonly Referenced[]): Candidate[] {
  const paid = -txn.amountCents;
  const out: Candidate[] = [];
  const sharesCurrency = (item: MatchItem) => !txn.currency || !item.currency || item.currency === txn.currency;

  // 1. A recorded reference on the bank line.
  const tokens = referenceTokens(txn);
  const referenced = tokens.length ? withReference.filter(({ item, reference }) => sharesCurrency(item) && referenceMatches(reference, tokens)).map(({ item }) => item) : [];
  if (referenced.length) {
    const total = sum(referenced);
    out.push(candidate(txn, referenced, "reference", 1, [
      "The payment reference is on the bank line",
      total === paid ? "Same amount" : `Amounts differ by ${((paid - total) / 100).toFixed(2)}`,
    ]));
  }

  // 2–3. The payee is named on the line.
  for (const payeeItems of byPayee.values()) {
    const nameScore = payeeNameScore(payeeItems[0], txn);
    if (nameScore === 0) continue;
    const open = payeeItems.filter((item) => sharesCurrency(item) && inWindow([item], txn.date));
    if (!open.length) continue;
    const nameReason = nameScore === 1 ? "Payee named on the bank line" : "Payee's name partly on the bank line";
    const groups = new Map<string, MatchItem[]>();
    for (const item of open) if (item.paymentGroupId) groups.set(item.paymentGroupId, [...(groups.get(item.paymentGroupId) ?? []), item]);
    let exact = false;
    for (const group of groups.values()) {
      if (sum(group) === paid) {
        out.push(candidate(txn, group, "group", nameScore, [nameReason, `Same amount as one payment of ${group.length} item${group.length === 1 ? "" : "s"}`]));
        exact = true;
      }
    }
    for (const item of open) {
      if (item.amountCents === paid) {
        out.push(candidate(txn, [item], "single", nameScore, [nameReason, "Same amount"]));
        exact = true;
      }
    }
    if (!exact) {
      const combo = exactCombination(open, paid);
      if (combo && combo.length > 1) {
        out.push(candidate(txn, combo, "combined", nameScore, [nameReason, `Adds up to ${combo.length} items exactly`]));
        exact = true;
      }
    }
    if (!exact && paid < sum(open)) {
      const cover = partialCoverage(open, paid);
      out.push(candidate(txn, cover, "partial", nameScore, [nameReason, `Pays ${(paid / 100).toFixed(2)} of ${(sum(cover) / 100).toFixed(2)}`]));
    }
  }

  // 4. Amount alone, only when nothing better exists for this line.
  if (!out.length) {
    const same = items.filter((item) => sharesCurrency(item) && item.amountCents === paid && inWindow([item], txn.date));
    if (same.length === 1) out.push(candidate(txn, same, "amount_only", 0, ["Same amount", "The payee isn't named on the bank line"]));
  }
  return out;
}

function confidenceOf(chosen: Candidate): MatchConfidence {
  if (chosen.kind === "reference") return chosen.paidCents === chosen.itemsCents ? "high" : "medium";
  if ((chosen.kind === "group" || chosen.kind === "single" || chosen.kind === "combined") && chosen.nameScore === 1 && !chosen.contested) return "high";
  if (chosen.kind === "group" || chosen.kind === "single" || chosen.kind === "combined") return "medium";
  return "low";
}

/**
 * Suggested pairings of open items with money-out bank lines, best first.
 * `items` carry the remaining balance and `transactions` exclude lines already confirmed;
 * `rejected` holds matchKey()s a person turned down.
 */
export function suggestPayableMatches(
  items: readonly MatchItem[],
  transactions: readonly MatchTransaction[],
  rejected: ReadonlySet<string> = new Set(),
): MatchSuggestion[] {
  const byPayee = new Map<string, MatchItem[]>();
  for (const item of items) {
    const key = `${item.payeeKey}|${item.currency ?? ""}`;
    byPayee.set(key, [...(byPayee.get(key) ?? []), item]);
  }

  const withReference = items
    .map((item) => ({ item, reference: normalizeReference(item.paymentReference) }))
    .filter((entry) => entry.reference.length >= 6);

  const all: Candidate[] = [];
  for (const txn of transactions) {
    if (txn.amountCents >= 0) continue;
    for (const found of candidatesFor(txn, items, byPayee, withReference)) {
      if (!rejected.has(matchKey(found.transactionId, found.itemIds))) all.push(found);
    }
  }

  // The same item set claimed by two bank lines with equal strength is contested: neither is "high".
  const linesByItems = new Map<string, Set<string>>();
  const itemsKey = (found: Candidate) => [...found.itemIds].sort().join(",");
  for (const found of all) {
    if (found.kind === "reference") continue;
    const lines = linesByItems.get(itemsKey(found)) ?? new Set<string>();
    lines.add(found.transactionId);
    linesByItems.set(itemsKey(found), lines);
  }
  for (const found of all) found.contested = found.kind !== "reference" && (linesByItems.get(itemsKey(found))?.size ?? 0) > 1;

  all.sort((a, b) => b.score - a.score || a.itemIds.length - b.itemIds.length || a.transactionId.localeCompare(b.transactionId));
  const usedTxns = new Set<string>();
  const usedItems = new Set<string>();
  const result: MatchSuggestion[] = [];
  for (const found of all) {
    if (usedTxns.has(found.transactionId) || found.itemIds.some((id) => usedItems.has(id))) continue;
    usedTxns.add(found.transactionId);
    for (const id of found.itemIds) usedItems.add(id);
    result.push({
      transactionId: found.transactionId,
      itemIds: found.itemIds,
      kind: found.kind,
      confidence: confidenceOf(found),
      score: found.score,
      paidCents: found.paidCents,
      itemsCents: found.itemsCents,
      reasons: found.reasons,
    });
  }
  return result;
}

/** Bank lines worth loading for a set of items: the widest window any item allows. */
export function matchDateRange(items: readonly Pick<MatchItem, "date" | "paidOn">[], today: string): { from: string; to: string } | null {
  const dates = items.flatMap((item) => [item.date, item.paidOn]).filter((date): date is string => Boolean(date)).sort();
  if (!dates.length) return null;
  const to = addDays(dates[dates.length - 1], MATCH_DAYS_AFTER);
  return { from: addDays(dates[0], -Math.max(MATCH_DAYS_BEFORE, MATCH_PAID_ON_DAYS)), to: to < today ? to : today };
}
