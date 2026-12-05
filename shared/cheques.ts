/**
 * The cheque register's rules, shared by the portable functions
 * (shared/functions/cheques.ts), the screens and the check script.
 *
 * - A cheque number is digits. "0123" and "123" are the same cheque on one
 *   bank account, so numbers are compared by their value.
 * - The next number on an account is one past the highest recorded there,
 *   written with the same number of digits.
 * - Gaps are the numbers missing between the lowest and highest recorded on
 *   an account (voided and stopped cheques count as recorded: that is why a
 *   spoiled cheque is voided rather than thrown away).
 * - A cheque is stale-dated six months after its date (the usual Canadian
 *   rule: banks may refuse a cheque presented more than six months after its
 *   date), while it is still issued.
 * - Banks write the number into the withdrawal's description in several
 *   ways ("CHQ 0123", "CHEQUE #123", "CK 123", "Chq#000123").
 */
import { addDays, addMonthsClamped } from "./invoicing";

export const CHEQUE_STATUSES = ["issued", "cleared", "void", "stopped"] as const;
export type ChequeStatus = (typeof CHEQUE_STATUSES)[number];
/** What the register shows: a stored status, or "stale" for an issued cheque six months old. */
export type ChequeDisplayStatus = ChequeStatus | "stale";

export const CHEQUE_STATUS_LABEL: Record<ChequeDisplayStatus, string> = {
  issued: "Outstanding",
  stale: "Stale-dated",
  cleared: "Cleared",
  void: "Void",
  stopped: "Stopped",
};

export const CHEQUE_PAYS_KINDS = ["bill", "claim", "payout", "batch_item", "other"] as const;
export type ChequePaysKind = (typeof CHEQUE_PAYS_KINDS)[number];
export const CHEQUE_PAYS_LABEL: Record<ChequePaysKind, string> = {
  bill: "Bill",
  claim: "Expense claim",
  payout: "Payout",
  batch_item: "Payment run",
  other: "Other",
};

/** Months after its date that an outstanding cheque becomes stale-dated. */
export const STALE_AFTER_MONTHS = 6;
/** The most digits a cheque number may have. */
export const CHEQUE_NUMBER_MAX_DIGITS = 12;
/** A gap listing stops after this many missing numbers. */
export const GAP_LIST_LIMIT = 50;
/** Gaps are looked for across at most this many numbers below the highest. */
export const GAP_SCAN_SPAN = 5000;

export type ChequeNumber = { number: string; value: number };

/** A typed cheque number (digits only, leading zeros kept as written), or null. */
export function parseChequeNumber(input: unknown): ChequeNumber | null {
  const text = String(input ?? "").trim();
  if (!new RegExp(`^\\d{1,${CHEQUE_NUMBER_MAX_DIGITS}}$`).test(text)) return null;
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value <= 0) return null;
  return { number: text, value };
}

/** Why a typed cheque number can't be used, or null. */
export function chequeNumberProblem(input: unknown): string | null {
  const text = String(input ?? "").trim();
  if (!text) return "Enter the cheque number.";
  if (!/^\d+$/.test(text)) return "A cheque number is digits only.";
  if (text.length > CHEQUE_NUMBER_MAX_DIGITS) return `A cheque number has at most ${CHEQUE_NUMBER_MAX_DIGITS} digits.`;
  if (!parseChequeNumber(text)) return "A cheque number is above zero.";
  return null;
}

// "CHQ 0123", "CHEQUE #123", "Cheque no. 123", "CK 123", "Chq#000123", "CHECK 123", "CHQ-123".
const BANK_CHEQUE_PATTERN = /(?:^|[^a-z])(?:cheque|check|chq|ck)\s*(?:no\.?|number|nbr|num)?\s*[#:.-]?\s*(\d{1,12})(?!\d)/i;

/** The cheque number a bank wrote into a withdrawal's description or method, or null. */
export function chequeNumberFromText(...texts: Array<string | null | undefined>): ChequeNumber | null {
  for (const text of texts) {
    const match = BANK_CHEQUE_PATTERN.exec(String(text ?? ""));
    if (!match) continue;
    const value = Number(match[1]);
    if (Number.isSafeInteger(value) && value > 0) return { number: match[1], value };
  }
  return null;
}

/** The number a payment reference carries: plain digits, or a bank-style "Cheque 123". */
export function chequeNumberFromReference(reference: unknown): ChequeNumber | null {
  return parseChequeNumber(reference) ?? chequeNumberFromText(String(reference ?? ""));
}

/** One past the highest number recorded on the account, as many digits as that number was written with. */
export function nextChequeNumber(recorded: ReadonlyArray<Pick<ChequeNumber, "number" | "value">>): string {
  if (!recorded.length) return "";
  const highest = recorded.reduce((top, row) => (row.value > top.value ? row : top));
  const next = String(highest.value + 1);
  return next.padStart(highest.number.length, "0");
}

export type ChequeGap = { from: number; to: number; count: number };

/**
 * Numbers missing between the lowest and highest recorded on one account
 * (looked for within the last `GAP_SCAN_SPAN` numbers), as runs, at most
 * `GAP_LIST_LIMIT` numbers listed. `total` counts every missing number found.
 */
export function chequeGaps(values: readonly number[]): { gaps: ChequeGap[]; total: number; listed: number } {
  const unique = [...new Set(values.filter((value) => Number.isSafeInteger(value) && value > 0))].sort((a, b) => a - b);
  if (unique.length < 2) return { gaps: [], total: 0, listed: 0 };
  const highest = unique[unique.length - 1];
  const floor = Math.max(unique[0], highest - GAP_SCAN_SPAN);
  const inRange = unique.filter((value) => value >= floor);
  const gaps: ChequeGap[] = [];
  let total = 0;
  let listed = 0;
  for (let index = 1; index < inRange.length; index += 1) {
    const from = inRange[index - 1] + 1;
    const to = inRange[index] - 1;
    if (to < from) continue;
    const count = to - from + 1;
    total += count;
    if (listed < GAP_LIST_LIMIT) {
      const shown = Math.min(count, GAP_LIST_LIMIT - listed);
      gaps.push({ from, to: from + shown - 1, count: shown });
      listed += shown;
    }
  }
  return { gaps, total, listed };
}

/** "123", "123 to 125". */
export function gapLabel(gap: ChequeGap, width = 0): string {
  const pad = (value: number) => String(value).padStart(width, "0");
  return gap.from === gap.to ? pad(gap.from) : `${pad(gap.from)} to ${pad(gap.to)}`;
}

/** The date an outstanding cheque becomes stale-dated. */
export function staleOn(date: string): string {
  return addMonthsClamped(date, STALE_AFTER_MONTHS);
}

export function isStale(cheque: { status: string; date: string }, today: string): boolean {
  return cheque.status === "issued" && staleOn(cheque.date) <= today;
}

export function chequeDisplayStatus(cheque: { status: string; date: string }, today: string): ChequeDisplayStatus {
  if (isStale(cheque, today)) return "stale";
  return (CHEQUE_STATUSES as readonly string[]).includes(cheque.status) ? (cheque.status as ChequeStatus) : "issued";
}

/** Whether a cheque still counts against the bank balance as an outstanding payment. */
export function isOutstanding(cheque: { status: string }): boolean {
  return cheque.status === "issued";
}

export type BankLineLike = { _id: string; date: string; amountCents: number; description?: string | null; method?: string | null; memo?: string | null };
export type ChequeLike = { _id: string; number: string; numberValue: number; amountCents: number; date: string; status: string };

export type ClearingProposal =
  | { kind: "match"; chequeId: string; transactionId: string }
  | { kind: "amount_differs"; chequeId: string; transactionId: string; chequeCents: number; bankCents: number };

/**
 * Whether a withdrawal looks like an issued cheque clearing: the description
 * carries its number and the amount is the cheque's. A number that matches
 * with another amount is flagged and never matched on its own. A withdrawal
 * dated well before the cheque's date (more than a week) is not proposed.
 */
export function proposeClearing(cheque: ChequeLike, line: BankLineLike): ClearingProposal | null {
  if (cheque.status !== "issued" || !(line.amountCents < 0)) return null;
  const found = chequeNumberFromText(line.description, line.method, line.memo);
  if (!found || found.value !== cheque.numberValue) return null;
  if (line.date < addDays(cheque.date, -7)) return null;
  if (-line.amountCents !== cheque.amountCents) {
    return { kind: "amount_differs", chequeId: cheque._id, transactionId: line._id, chequeCents: cheque.amountCents, bankCents: -line.amountCents };
  }
  return { kind: "match", chequeId: cheque._id, transactionId: line._id };
}

/** Why a cheque can't be voided (or stopped), or null. */
export function voidProblem(cheque: { status: string }, action: "void" | "stop" = "void"): string | null {
  if (cheque.status === "cleared") return action === "void" ? "A cheque that cleared the bank can't be voided. Record a refund or a correcting entry instead." : "A cheque that cleared the bank can't be stopped.";
  if (cheque.status === "void") return "This cheque is already void.";
  if (cheque.status === "stopped") return "Payment on this cheque is already stopped.";
  return null;
}

/** Up to two signing officers, by name (who signed is recorded, not enforced). */
export type ChequeSigner = { name: string; userId?: string; title?: string };

export function cleanSigners(input: ReadonlyArray<Partial<ChequeSigner>> | undefined): ChequeSigner[] {
  const out: ChequeSigner[] = [];
  const seen = new Set<string>();
  for (const row of input ?? []) {
    const name = String(row?.name ?? "").trim().slice(0, 120);
    if (!name) continue;
    const key = row?.userId ? `u:${row.userId}` : `n:${name.toLowerCase()}`;
    if (seen.has(key)) throw new Error("Choose two different signing officers.");
    seen.add(key);
    out.push({ name, ...(row?.userId ? { userId: String(row.userId) } : {}), ...(row?.title ? { title: String(row.title).trim().slice(0, 80) } : {}) });
  }
  if (out.length > 2) throw new Error("A cheque has at most two signers.");
  return out;
}

/** CSV rows of the register (the screen also offers Excel and print). */
export function chequeRegisterCsvRows(rows: ReadonlyArray<{ number: string; date: string; bankAccountName: string; payeeName: string; paysLabel: string; amountCents: number; statusLabel: string; signers: string; clearedDate?: string; memo?: string }>): string[][] {
  return [
    ["Cheque", "Date", "Bank account", "Payee", "Pays", "Amount", "Status", "Signed by", "Cleared", "Memo"],
    ...rows.map((row) => [row.number, row.date, row.bankAccountName, row.payeeName, row.paysLabel, (row.amountCents / 100).toFixed(2), row.statusLabel, row.signers, row.clearedDate ?? "", row.memo ?? ""]),
  ];
}
