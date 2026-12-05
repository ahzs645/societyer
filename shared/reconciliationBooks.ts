/**
 * A bank statement compared with the books: the bank reconciliation an
 * accountant expects, for one statement of one bank account whose
 * transactions post to a ledger account.
 *
 *   statement ending balance
 *   − outstanding payments (in the books, not yet through the bank)
 *   + deposits in transit (in the books, not yet through the bank)
 *   = adjusted bank balance
 *   book balance = posted ledger lines on the ledger account up to the statement end
 *   difference = adjusted bank balance − book balance        (must be $0.00 to complete)
 *
 * A book line has cleared the bank as of a statement when:
 * - it is linked to a bank row (`financialTransactionId`) that belongs to this
 *   statement or an earlier one (a bank row's statement is decided by its
 *   statement date: its own date, or the date it was moved to);
 * - it is a system reclassification of a bank row's earlier posting (a bill or
 *   invoice payment that took over a bank line, a payroll mirror), which nets
 *   out with that posting and clears with the same bank row;
 * - it was marked cleared on this statement or an earlier one, for an item the
 *   bank feed doesn't carry; or
 * - it is dated before the account's first statement (or is the opening
 *   balance entry on that date), so the first statement's opening balance
 *   already holds it.
 * Everything else posted to the ledger account up to the statement end is an
 * outstanding item and carries forward from statement to statement until a
 * bank row clears it.
 *
 * A bank row up to the statement end that the books don't carry (or carry for
 * a different amount, or only on a later date) is listed as "not recorded in
 * the books"; it is the usual reason for a difference.
 */

import { statementDateOf } from "./reconciliationPeriods";

export type BookLine = {
  _id: string;
  journalEntryId: string;
  /** The journal entry's date. */
  date: string;
  side: string;
  amountCents: number;
  financialTransactionId?: string | null;
  source?: string | null;
  memo?: string | null;
  description?: string | null;
  entryNumber?: string | null;
  reference?: string | null;
};

export type BankRowLike = {
  _id: string;
  date: string;
  reconciliationDate?: string | null;
  amountCents: number;
  description?: string | null;
  counterparty?: string | null;
};

export type BookComparisonStatement = {
  _id: string;
  startDate: string;
  endDate: string;
  endingBalanceCents: number;
};

/** Book lines marked cleared on a statement (no bank row), with that statement's end date. */
export type ManualClearing = { journalLineId: string; periodId: string; periodEndDate: string };

export type OutstandingItem = {
  journalLineId: string;
  journalEntryId: string;
  date: string;
  description: string;
  /** Signed, as the bank sees it: money out is negative. */
  amountCents: number;
  kind: "payment" | "deposit";
  source?: string;
  /** The journal entry's number ("JE-000123"), when it has one. */
  entryNumber?: string;
  /** The bank row that will clear it, when the books already link one dated after this statement. */
  clearingTransactionId?: string;
  clearingDate?: string;
};

export type NotRecordedRow = {
  transactionId: string;
  date: string;
  statementDate: string;
  description: string;
  amountCents: number;
  /** The part of the bank amount the books don't carry by the statement end. */
  unrecordedCents: number;
  reason: "not_recorded" | "recorded_later" | "amount_differs";
  /** False when the row belongs to an earlier statement and is still unrecorded. */
  inThisStatement: boolean;
};

export type BookComparison = {
  statementEndingBalanceCents: number;
  outstandingPaymentsCents: number;
  depositsInTransitCents: number;
  adjustedBankBalanceCents: number;
  bookBalanceCents: number;
  differenceCents: number;
  notRecordedCents: number;
  outstanding: OutstandingItem[];
  notRecorded: NotRecordedRow[];
  /** Book lines marked cleared on this statement (not on an earlier one). */
  clearedHereIds: string[];
  /** The same lines in full, to list and undo. */
  clearedHere: OutstandingItem[];
  /** Changes when any figure or item above would; stored at completion to notice later changes. */
  fingerprint: string;
};

/** Sources whose bank lines are genuine book items, never a system reclassification. */
const HUMAN_SOURCES = new Set(["manual", "adjustment", "opening_balance"]);

export function signedLineCents(line: Pick<BookLine, "side" | "amountCents">): number {
  return line.side === "debit" ? line.amountCents : -line.amountCents;
}

function lineDescription(line: BookLine): string {
  const memo = String(line.memo ?? "").trim();
  const description = String(line.description ?? "").trim();
  const text = description && description !== memo ? (memo ? `${memo} · ${description}` : description) : memo;
  return text || "Journal entry";
}

function fnv1a(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * Which bank row each book line clears with: its own link, or, for a system
 * reclassification line with no link, the bank row whose linked lines carry
 * more than the bank amount by exactly that line's amount.
 */
export function bankRowForLines(lines: readonly BookLine[], rows: readonly BankRowLike[]): Map<string, string> {
  const rowById = new Map(rows.map((row) => [String(row._id), row]));
  const owner = new Map<string, string>();
  const linkedTotal = new Map<string, number>();
  const earliestLinked = new Map<string, string>();
  for (const line of lines) {
    const rowId = line.financialTransactionId ? String(line.financialTransactionId) : "";
    if (!rowId || !rowById.has(rowId)) continue;
    owner.set(line._id, rowId);
    linkedTotal.set(rowId, (linkedTotal.get(rowId) ?? 0) + signedLineCents(line));
    const earliest = earliestLinked.get(rowId);
    if (!earliest || line.date < earliest) earliestLinked.set(rowId, line.date);
  }
  const free = lines
    .filter((line) => !owner.has(line._id) && !HUMAN_SOURCES.has(String(line.source ?? "")))
    .sort((a, b) => a.date.localeCompare(b.date) || a._id.localeCompare(b._id));
  const taken = new Set<string>();
  for (const [rowId, total] of [...linkedTotal.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const row = rowById.get(rowId)!;
    const excess = total - row.amountCents;
    if (excess === 0) continue;
    const since = earliestLinked.get(rowId) ?? "";
    const mirror = free.find((line) => !taken.has(line._id) && line.date >= since && signedLineCents(line) === -excess);
    if (!mirror) continue;
    taken.add(mirror._id);
    owner.set(mirror._id, rowId);
  }
  return owner;
}

/**
 * Compare one statement with the books. `lines` are the posted lines on the
 * ledger account (any date; those after the statement end are ignored),
 * `rows` the bank account's rows (any date).
 */
export function compareStatementWithBooks(input: {
  statement: BookComparisonStatement;
  firstStatementStart: string;
  lines: readonly BookLine[];
  rows: readonly BankRowLike[];
  manualClearings: readonly ManualClearing[];
}): BookComparison {
  const { statement, firstStatementStart } = input;
  const end = statement.endDate;
  const rowById = new Map(input.rows.map((row) => [String(row._id), row]));
  const owner = bankRowForLines(input.lines, input.rows);
  const clearedManually = new Map<string, ManualClearing>();
  for (const clearing of input.manualClearings) {
    if (clearing.periodEndDate > end) continue;
    const current = clearedManually.get(clearing.journalLineId);
    if (!current || clearing.periodEndDate < current.periodEndDate) clearedManually.set(clearing.journalLineId, clearing);
  }

  let bookBalance = 0;
  const outstanding: OutstandingItem[] = [];
  const clearedHere: OutstandingItem[] = [];
  const item = (line: BookLine, signed: number): OutstandingItem => ({
    journalLineId: line._id,
    journalEntryId: String(line.journalEntryId),
    date: line.date,
    description: lineDescription(line),
    amountCents: signed,
    kind: signed < 0 ? "payment" : "deposit",
    ...(line.source ? { source: String(line.source) } : {}),
    ...(line.entryNumber ? { entryNumber: String(line.entryNumber) } : {}),
  });
  const recordedByEnd = new Map<string, number>();
  const recordedLater = new Set<string>();
  for (const line of input.lines) {
    const rowId = owner.get(line._id);
    if (line.date > end) {
      if (rowId) recordedLater.add(rowId);
      continue;
    }
    const signed = signedLineCents(line);
    bookBalance += signed;
    if (rowId) {
      recordedByEnd.set(rowId, (recordedByEnd.get(rowId) ?? 0) + signed);
      const row = rowById.get(rowId)!;
      if (statementDateOf(row) <= end) continue;
      outstanding.push({ ...item(line, signed), clearingTransactionId: rowId, clearingDate: statementDateOf(row) });
      continue;
    }
    const manual = clearedManually.get(line._id);
    if (manual) {
      if (manual.periodId === statement._id) clearedHere.push(item(line, signed));
      continue;
    }
    const broughtForward = line.date < firstStatementStart || (String(line.source ?? "") === "opening_balance" && line.date <= firstStatementStart);
    if (broughtForward) continue;
    outstanding.push(item(line, signed));
  }

  const notRecorded: NotRecordedRow[] = [];
  for (const row of input.rows) {
    const statementDate = statementDateOf(row);
    if (statementDate < firstStatementStart || statementDate > end) continue;
    const recorded = recordedByEnd.get(String(row._id)) ?? 0;
    if (recorded === row.amountCents) continue;
    const reason: NotRecordedRow["reason"] = recordedByEnd.has(String(row._id))
      ? "amount_differs"
      : recordedLater.has(String(row._id))
        ? "recorded_later"
        : "not_recorded";
    notRecorded.push({
      transactionId: String(row._id),
      date: row.date,
      statementDate,
      description: String(row.description ?? row.counterparty ?? "").trim() || "Bank transaction",
      amountCents: row.amountCents,
      unrecordedCents: row.amountCents - recorded,
      reason,
      inThisStatement: statementDate >= statement.startDate,
    });
  }

  outstanding.sort((a, b) => a.date.localeCompare(b.date) || a.journalLineId.localeCompare(b.journalLineId));
  notRecorded.sort((a, b) => a.statementDate.localeCompare(b.statementDate) || a.transactionId.localeCompare(b.transactionId));
  const outstandingPayments = outstanding.filter((item) => item.amountCents < 0).reduce((sum, item) => sum - item.amountCents, 0);
  const depositsInTransit = outstanding.filter((item) => item.amountCents > 0).reduce((sum, item) => sum + item.amountCents, 0);
  const adjusted = statement.endingBalanceCents - outstandingPayments + depositsInTransit;
  clearedHere.sort((a, b) => a.date.localeCompare(b.date) || a.journalLineId.localeCompare(b.journalLineId));
  const clearedHereIds = clearedHere.map((row) => row.journalLineId).sort();
  const canonical = [
    statement.endingBalanceCents,
    bookBalance,
    outstanding.map((item) => `${item.journalLineId}:${item.amountCents}:${item.date}`).join(","),
    notRecorded.map((row) => `${row.transactionId}:${row.unrecordedCents}`).join(","),
    clearedHereIds.join(","),
  ].join(";");
  return {
    statementEndingBalanceCents: statement.endingBalanceCents,
    outstandingPaymentsCents: outstandingPayments,
    depositsInTransitCents: depositsInTransit,
    adjustedBankBalanceCents: adjusted,
    bookBalanceCents: bookBalance,
    differenceCents: adjusted - bookBalance,
    notRecordedCents: notRecorded.reduce((sum, row) => sum + row.unrecordedCents, 0),
    outstanding,
    notRecorded,
    clearedHereIds,
    clearedHere,
    fingerprint: `${outstanding.length}-${notRecorded.length}-${fnv1a(canonical)}`,
  };
}

/** Plain-language reason a bank row is listed as not recorded in the books. */
export const NOT_RECORDED_REASONS: Record<NotRecordedRow["reason"], string> = {
  not_recorded: "Not in the books yet",
  recorded_later: "In the books after this statement ends",
  amount_differs: "In the books for a different amount",
};
