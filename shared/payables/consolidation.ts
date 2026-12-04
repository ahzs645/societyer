/**
 * Payables consolidation: per payee and month, what the outside service says
 * is owed and paid against what the bank shows, and the disagreements worth
 * a person's attention. Pure; used by the payables workspace query.
 */
import { daysBetween } from "../invoicing";
import { humanDate } from "../humanDate";
import type { PayableSourceStatus } from "./contract";
import { MATCH_PAID_ON_DAYS } from "./matching";

export type ConsolidationItem = {
  id: string;
  payeeKey: string;
  payeeName: string;
  amountCents: number;
  earnedOn?: string;
  paidOn?: string;
  sourceStatus: PayableSourceStatus;
};

export type ConsolidationMatch = {
  id: string;
  transactionId: string;
  transactionDate: string;
  itemIds: readonly string[];
  paidCents: number;
  itemsCents: number;
  allocations?: readonly PayableAllocation[];
};

export type PayableAllocation = { itemId: string; amountCents: number };

/** Use the oldest selected balances first, as in partial match suggestions. */
export function allocatePayablePayment(items: readonly { id: string; earnedOn?: string; amountCents: number }[], paidCents: number): PayableAllocation[] {
  let remaining = paidCents;
  const allocations: PayableAllocation[] = [];
  const ordered = [...items].sort((a, b) => (a.earnedOn ?? "").localeCompare(b.earnedOn ?? "") || a.id.localeCompare(b.id));
  for (const item of ordered) {
    const amountCents = Math.min(item.amountCents, remaining);
    if (amountCents <= 0) continue;
    allocations.push({ itemId: item.id, amountCents });
    remaining -= amountCents;
  }
  return allocations;
}

/** Older links stored only the bank amount and item ids. Derive their splits
 * from that amount, while preserving the allocations recorded by newer links. */
export function payableSettlement(items: readonly Pick<ConsolidationItem, "id" | "amountCents" | "earnedOn">[], matches: readonly Pick<ConsolidationMatch, "id" | "itemIds" | "paidCents" | "allocations">[]) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const paidByItem = new Map<string, number>();
  const allocationsByMatch = new Map<string, readonly PayableAllocation[]>();
  const record = (id: string, allocations: readonly PayableAllocation[]) => {
    allocationsByMatch.set(id, allocations);
    for (const { itemId, amountCents } of allocations) {
      paidByItem.set(itemId, (paidByItem.get(itemId) ?? 0) + amountCents);
    }
  };
  for (const match of matches) {
    if (match.allocations) record(match.id, match.allocations);
  }
  for (const match of matches) {
    if (match.allocations) continue;
    const outstanding = match.itemIds.flatMap((id) => {
      const item = byId.get(id);
      return item ? [{ ...item, amountCents: item.amountCents - (paidByItem.get(id) ?? 0) }] : [];
    });
    record(match.id, allocatePayablePayment(outstanding, match.paidCents));
  }
  return { allocationsByMatch, paidByItem };
}

export type PayeePeriodRow = {
  key: string;
  payeeKey: string;
  payeeName: string;
  /** YYYY-MM, or "" when no item has a date. */
  period: string;
  itemCount: number;
  owedCents: number;
  sourcePaidCents: number;
  bankPaidCents: number;
  /** owedCents − bankPaidCents, never below zero. */
  openCents: number;
  issueCount: number;
};

export type PayableIssueKind = "paid_in_source_only" | "paid_in_bank_only" | "amount_differs" | "void_but_paid" | "long_unpaid";

export type PayableIssue = {
  kind: PayableIssueKind;
  payeeKey: string;
  payeeName: string;
  itemIds: string[];
  transactionId?: string;
  amountCents: number;
  message: string;
};

/** An owed item with no bank payment after this many days is flagged. */
export const LONG_UNPAID_DAYS = 60;

export const PAYABLE_ISSUE_LABEL: Record<PayableIssueKind, string> = {
  paid_in_source_only: "Paid there, not found in the bank",
  paid_in_bank_only: "Paid from the bank, still unpaid there",
  amount_differs: "Amount differs",
  void_but_paid: "Cancelled there, but paid",
  long_unpaid: "Unpaid for a while",
};

function period(item: ConsolidationItem): string {
  return (item.earnedOn ?? item.paidOn ?? "").slice(0, 7);
}

export function consolidatePayables(
  items: readonly ConsolidationItem[],
  matches: readonly ConsolidationMatch[],
  today: string,
  sourceName = "the other app",
): { rows: PayeePeriodRow[]; issues: PayableIssue[]; totals: { owedCents: number; bankPaidCents: number; openCents: number } } {
  const byId = new Map(items.map((item) => [item.id, item]));
  const { allocationsByMatch, paidByItem } = payableSettlement(items, matches);

  const issues: PayableIssue[] = [];
  for (const match of matches) {
    const matched = match.itemIds.map((id) => byId.get(id)).filter((item): item is ConsolidationItem => Boolean(item));
    if (!matched.length) continue;
    const first = matched[0];
    const amounts = new Map(allocationsByMatch.get(match.id)?.map(({ itemId, amountCents }) => [itemId, amountCents]));
    const gap = match.paidCents - match.itemsCents;
    const outstanding = matched.reduce((sum, item) => sum + Math.max(0, item.amountCents - (paidByItem.get(item.id) ?? 0)), 0);
    if (gap > 0 || (gap < 0 && outstanding > 0)) {
      const difference = gap > 0 ? gap : Math.min(-gap, outstanding);
      issues.push({
        kind: "amount_differs", payeeKey: first.payeeKey, payeeName: first.payeeName, itemIds: matched.map((item) => item.id), transactionId: match.transactionId,
        amountCents: difference,
        message: gap < 0 ? `${(difference / 100).toFixed(2)} remains open after the bank payments linked to these items.` : `The bank payment is ${(difference / 100).toFixed(2)} more than the items it covers.`,
      });
    }
    const stillOwed = matched.filter((item) => item.sourceStatus === "owed" && amounts.has(item.id));
    if (stillOwed.length) {
      issues.push({
        kind: "paid_in_bank_only", payeeKey: first.payeeKey, payeeName: first.payeeName, itemIds: stillOwed.map((item) => item.id), transactionId: match.transactionId,
        amountCents: stillOwed.reduce((sum, item) => sum + (amounts.get(item.id) ?? 0), 0),
        message: `Paid from the bank on ${match.transactionDate}, but ${sourceName} still shows ${stillOwed.length === 1 ? "it" : `${stillOwed.length} items`} as unpaid.`,
      });
    }
    const voided = matched.filter((item) => item.sourceStatus === "void" && amounts.has(item.id));
    if (voided.length) {
      issues.push({
        kind: "void_but_paid", payeeKey: first.payeeKey, payeeName: first.payeeName, itemIds: voided.map((item) => item.id), transactionId: match.transactionId,
        amountCents: voided.reduce((sum, item) => sum + (amounts.get(item.id) ?? 0), 0),
        message: `Cancelled in ${sourceName}, but a bank payment is linked to it.`,
      });
    }
  }
  for (const item of items) {
    if (paidByItem.has(item.id) || item.sourceStatus === "void") continue;
    if (item.sourceStatus === "paid") {
      // Give the bank feed a few days to catch up with a fresh payment.
      if (item.paidOn && daysBetween(item.paidOn, today) <= MATCH_PAID_ON_DAYS) continue;
      issues.push({
        kind: "paid_in_source_only", payeeKey: item.payeeKey, payeeName: item.payeeName, itemIds: [item.id], amountCents: item.amountCents,
        message: `${sourceName.charAt(0).toUpperCase()}${sourceName.slice(1)} says this was paid${item.paidOn ? ` on ${humanDate(item.paidOn)}` : ""}, but no bank payment is linked.`,
      });
    } else if (item.earnedOn && daysBetween(item.earnedOn, today) > LONG_UNPAID_DAYS) {
      issues.push({
        kind: "long_unpaid", payeeKey: item.payeeKey, payeeName: item.payeeName, itemIds: [item.id], amountCents: item.amountCents,
        message: `Owed since ${item.earnedOn} with no payment found.`,
      });
    }
  }

  const issueCountByItem = new Map<string, number>();
  for (const issue of issues) for (const id of issue.itemIds) issueCountByItem.set(id, (issueCountByItem.get(id) ?? 0) + 1);

  const rows = new Map<string, PayeePeriodRow>();
  for (const item of items) {
    const bankPaidCents = paidByItem.get(item.id) ?? 0;
    if (item.sourceStatus === "void" && !bankPaidCents) continue;
    const key = `${item.payeeKey}|${period(item)}`;
    const row = rows.get(key) ?? {
      key, payeeKey: item.payeeKey, payeeName: item.payeeName, period: period(item),
      itemCount: 0, owedCents: 0, sourcePaidCents: 0, bankPaidCents: 0, openCents: 0, issueCount: 0,
    };
    row.itemCount += 1;
    if (item.sourceStatus !== "void") row.owedCents += item.amountCents;
    if (item.sourceStatus === "paid") row.sourcePaidCents += item.amountCents;
    row.bankPaidCents += bankPaidCents;
    if (item.sourceStatus !== "void") row.openCents += Math.max(0, item.amountCents - bankPaidCents);
    row.issueCount += issueCountByItem.get(item.id) ?? 0;
    rows.set(key, row);
  }
  const list = [...rows.values()];
  list.sort((a, b) => b.period.localeCompare(a.period) || a.payeeName.localeCompare(b.payeeName));
  const totals = list.reduce((sum, row) => ({ owedCents: sum.owedCents + row.owedCents, bankPaidCents: sum.bankPaidCents + row.bankPaidCents, openCents: sum.openCents + row.openCents }), { owedCents: 0, bankPaidCents: 0, openCents: 0 });
  return { rows: list, issues, totals };
}
