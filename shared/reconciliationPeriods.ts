/**
 * Bank statement reconciliation periods: pure balance arithmetic and the
 * "balances no longer match" check, shared by the portable handlers and UI.
 *
 * A period covers one bank account between statement start and end dates.
 *   cleared balance = beginning balance + cleared deposits − cleared payments
 *   difference      = statement ending balance − cleared balance
 * A transaction is cleared once it is reconciled (matched to a record or
 * marked manually). A period can only be completed when the difference is
 * exactly $0.00. Completion snapshots a fingerprint of every transaction in the
 * period; if a line inside a completed period is later added, edited, removed
 * or unmatched, the fingerprint changes and the period reads out of balance.
 */

/**
 * Why a bank line can't be re-matched, unmatched, split or recoded here: a bill or
 * invoice payment holds it (`matchedKind` "bill" / "invoice"), and only
 * removing that payment puts the line back as it was. Null when it's free.
 */
export function paymentLinkRefusal(matchedKind: unknown, action: "match it to something else" | "unmatch it" | "split it" | "change its category"): string | null {
  if (matchedKind !== "bill" && matchedKind !== "invoice") return null;
  return `This transaction is linked to ${matchedKind === "bill" ? "a bill" : "an invoice"} payment. Remove the payment on the ${matchedKind} to ${action}.`;
}

export function isPaymentLinkKind(matchedKind: unknown): matchedKind is "bill" | "invoice" {
  return matchedKind === "bill" || matchedKind === "invoice";
}

export const PERIOD_STATUSES = ["in_progress", "completed", "auto_reconciled", "out_of_balance"] as const;
export type PeriodStatus = (typeof PERIOD_STATUSES)[number];

export type PeriodTransaction = {
  _id: string;
  accountId?: string | null;
  date: string;
  amountCents: number;
  reconciledAtISO?: string | null;
  /**
   * The date the row is reconciled under when the bank put it on a different
   * statement than its own date suggests ("move to the next statement").
   * Unset means the row's own date.
   */
  reconciliationDate?: string | null;
};

/** The date that decides which statement a bank row belongs to. */
export function statementDateOf(txn: Pick<PeriodTransaction, "date" | "reconciliationDate">): string {
  return typeof txn.reconciliationDate === "string" && txn.reconciliationDate ? txn.reconciliationDate : txn.date;
}

export type PeriodLike = {
  _id: string;
  accountId: string;
  startDate: string;
  endDate: string;
  openingBalanceCents?: number | null;
  endingBalanceCents: number;
  status: string;
  clearedFingerprint?: string | null;
  createdAtISO?: string;
};

export function isCleared(txn: Pick<PeriodTransaction, "reconciledAtISO">): boolean {
  return Boolean(txn.reconciledAtISO);
}

export function transactionsInPeriod<T extends PeriodTransaction>(
  transactions: readonly T[],
  period: Pick<PeriodLike, "accountId" | "startDate" | "endDate">,
): T[] {
  return transactions
    .filter((txn) => {
      if (String(txn.accountId ?? "") !== String(period.accountId)) return false;
      const date = statementDateOf(txn);
      return date >= period.startDate && date <= period.endDate;
    })
    .sort((a, b) => a.date.localeCompare(b.date) || String(a._id).localeCompare(String(b._id)));
}

export type PeriodSummary = {
  beginningBalanceCents: number;
  endingBalanceCents: number;
  clearedDepositsCents: number;
  /** Positive number: total of cleared money-out lines. */
  clearedPaymentsCents: number;
  clearedBalanceCents: number;
  differenceCents: number;
  clearedCount: number;
  unclearedCount: number;
  transactionCount: number;
};

export function summarizePeriod(
  beginningBalanceCents: number,
  endingBalanceCents: number,
  transactions: readonly PeriodTransaction[],
): PeriodSummary {
  let deposits = 0;
  let payments = 0;
  let cleared = 0;
  for (const txn of transactions) {
    if (!isCleared(txn)) continue;
    cleared += 1;
    if (txn.amountCents >= 0) deposits += txn.amountCents;
    else payments += -txn.amountCents;
  }
  const clearedBalanceCents = beginningBalanceCents + deposits - payments;
  return {
    beginningBalanceCents,
    endingBalanceCents,
    clearedDepositsCents: deposits,
    clearedPaymentsCents: payments,
    clearedBalanceCents,
    differenceCents: endingBalanceCents - clearedBalanceCents,
    clearedCount: cleared,
    unclearedCount: transactions.length - cleared,
    transactionCount: transactions.length,
  };
}

/** FNV-1a over a canonical listing; small, deterministic and runtime-neutral. */
function fnv1a(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function periodFingerprint(
  beginningBalanceCents: number,
  endingBalanceCents: number,
  transactions: readonly PeriodTransaction[],
): string {
  const lines = [...transactions]
    .map((txn) => `${txn._id}|${txn.date}|${txn.amountCents}|${isCleared(txn) ? 1 : 0}`)
    .sort();
  const canonical = `${beginningBalanceCents};${endingBalanceCents};${lines.join(";")}`;
  return `${transactions.length}-${fnv1a(canonical)}`;
}

/** Periods of one account in statement order. */
export function orderPeriods<T extends Pick<PeriodLike, "endDate" | "startDate" | "_id">>(periods: readonly T[]): T[] {
  return [...periods].sort((a, b) => a.endDate.localeCompare(b.endDate) || a.startDate.localeCompare(b.startDate) || String(a._id).localeCompare(String(b._id)));
}

/** The first period starts at its stored opening balance; each later period
 * begins at the previous statement's ending balance. */
export function beginningBalanceFor(ordered: readonly PeriodLike[], index: number): number {
  if (index <= 0) return Math.round(ordered[0]?.openingBalanceCents ?? 0);
  return ordered[index - 1].endingBalanceCents;
}

export function isClosedStatus(status: string): boolean {
  return status === "completed" || status === "auto_reconciled" || status === "out_of_balance";
}

/**
 * The status to show. Closed periods whose transactions no longer match the
 * completion snapshot read `out_of_balance`; once the lines match again the
 * period returns to its closed status.
 */
export function effectivePeriodStatus(period: Pick<PeriodLike, "status" | "clearedFingerprint">, currentFingerprint: string): PeriodStatus {
  if (period.status === "in_progress") return "in_progress";
  if (period.clearedFingerprint && period.clearedFingerprint !== currentFingerprint) return "out_of_balance";
  if (period.status === "out_of_balance") return period.clearedFingerprint ? "completed" : "out_of_balance";
  return period.status === "auto_reconciled" ? "auto_reconciled" : "completed";
}

export const PERIOD_STATUS_LABELS: Record<PeriodStatus, string> = {
  in_progress: "In progress",
  completed: "Completed",
  auto_reconciled: "Auto-reconciled",
  out_of_balance: "Balances no longer match",
};

const MONTH_ABBREVIATIONS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** "Mar 1 – Mar 31, 2026" (or "Dec 1, 2025 – Jan 31, 2026"); the same text on the server and in the app. */
export function statementRangeLabel(startDate: string, endDate: string): string {
  const part = (value: string, withYear: boolean) => {
    const [year, month, day] = value.split("-").map(Number);
    const text = `${MONTH_ABBREVIATIONS[(month || 1) - 1] ?? ""} ${day || 1}`;
    return withYear ? `${text}, ${year}` : text;
  };
  const sameYear = startDate.slice(0, 4) === endDate.slice(0, 4);
  return `${part(startDate, !sameYear)} – ${part(endDate, true)}`;
}

/**
 * A statement file whose dates don't follow on from the previous statement:
 * `expectedStart` is the day after the previous statement ended. Null when
 * they follow on, or when there's nothing to compare.
 */
export function statementWindowCheck(expectedStart: string | undefined, fileStart: string | undefined): { kind: "gap" | "overlap"; message: string } | null {
  if (!expectedStart || !fileStart || fileStart === expectedStart) return null;
  const label = (iso: string) => statementRangeLabel(iso, iso).split(" – ")[1];
  if (fileStart > expectedStart) {
    return {
      kind: "gap",
      message: `This statement starts ${label(fileStart)}, but the previous one ended the day before ${label(expectedStart)}. Lines in between wouldn't be on any statement: check that no statement is missing.`,
    };
  }
  return {
    kind: "overlap",
    message: `This statement starts ${label(fileStart)}, before the previous one ended. The reconciliation still starts ${label(expectedStart)}, so lines already on the previous statement aren't counted twice.`,
  };
}

/** The end date, ending balance and start date a statement file (OFX, QFX or QBO) gives, from its first statement with a balance. */
export function statementFileFigures(statements: ReadonlyArray<{ startDate?: string; endDate?: string; ledgerBalanceCents?: number; ledgerBalanceDate?: string; transactions: readonly unknown[] }>): { startDate?: string; endDate?: string; endingBalanceCents?: number; transactionCount: number } | null {
  const statement = statements.find((row) => row.ledgerBalanceCents !== undefined) ?? statements[0];
  if (!statement) return null;
  const endDate = statement.ledgerBalanceDate ?? statement.endDate;
  return {
    ...(statement.startDate ? { startDate: statement.startDate } : {}),
    ...(endDate ? { endDate } : {}),
    ...(statement.ledgerBalanceCents !== undefined ? { endingBalanceCents: statement.ledgerBalanceCents } : {}),
    transactionCount: statement.transactions.length,
  };
}

/** An earlier statement that has to be finished before a later one can be completed. */
export type EarlierStatementBlocker = { periodId: string; startDate: string; endDate: string; status: "in_progress" | "out_of_balance"; message: string };

/**
 * The oldest statement before `index` (in statement order) that is still in
 * progress or whose balances no longer match. A later statement starts from
 * its ending balance, so completing past it would carry the problem forward.
 */
export function earlierStatementBlocker<T extends Pick<PeriodLike, "_id" | "startDate" | "endDate">>(
  described: ReadonlyArray<{ period: T; status: PeriodStatus }>,
  index: number,
): EarlierStatementBlocker | null {
  for (let i = 0; i < Math.min(index, described.length); i += 1) {
    const { period, status } = described[i];
    if (status !== "in_progress" && status !== "out_of_balance") continue;
    const label = statementRangeLabel(period.startDate, period.endDate);
    const message = status === "in_progress"
      ? `Finish the ${label} statement first. It is still in progress, and this statement starts from its ending balance.`
      : `Fix the ${label} statement first. Its balances no longer match, and this statement starts from its ending balance. Reopen it, review its lines and complete it again.`;
    return { periodId: String(period._id), startDate: period.startDate, endDate: period.endDate, status, message };
  }
  return null;
}
