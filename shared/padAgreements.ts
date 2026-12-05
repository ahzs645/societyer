/**
 * Pre-authorized debits (PADs): a vendor's written authority to pull money
 * from one of the organization's bank accounts, and the check each money-out
 * bank line gets against it.
 *
 * - A debit from a vendor with an approved agreement is covered when it is
 *   within the agreement's dates, at or under its maximum per debit, and not
 *   more frequent than agreed (a little early is allowed: business days move).
 * - A debit over the maximum, too soon after the previous one, before the
 *   start or after the end is flagged, with each reason.
 * - A debit whose description reads like a pre-authorized debit ("PAD",
 *   "PRE-AUTH", "PREAUTHORIZED DEBIT", "PAP") from a payee with no agreement
 *   on file is flagged too.
 *
 * Under Payments Canada Rule H1 a payer can generally have an unauthorized or
 * non-compliant personal PAD reversed by their bank within 90 calendar days
 * of the debit (business PADs often carry a shorter window). The screens say
 * when a flagged debit is approaching that.
 */
import { addDays } from "./invoicing";

export const PAD_FREQUENCIES = ["weekly", "biweekly", "monthly", "quarterly", "annually", "as_needed"] as const;
export type PadFrequency = (typeof PAD_FREQUENCIES)[number];
export const PAD_FREQUENCY_LABEL: Record<PadFrequency, string> = {
  weekly: "Weekly",
  biweekly: "Every two weeks",
  monthly: "Monthly",
  quarterly: "Quarterly",
  annually: "Yearly",
  as_needed: "As needed (no set schedule)",
};

/** The fewest days between two debits for each frequency: a little early is fine (weekends, holidays). */
const MIN_GAP_DAYS: Record<PadFrequency, number | null> = { weekly: 5, biweekly: 11, monthly: 24, quarterly: 80, annually: 330, as_needed: null };

/** Days a payer generally has to dispute an unauthorized pre-authorized debit with their bank. */
export const PAD_DISPUTE_DAYS = 90;
/** A flagged debit this close to the end of its dispute window is called out. */
export const PAD_DISPUTE_WARNING_DAYS = 21;

export const PAD_REASONS = ["over_limit", "too_frequent", "after_end", "before_start", "no_agreement", "not_approved"] as const;
export type PadReason = (typeof PAD_REASONS)[number];
export const PAD_REASON_LABEL: Record<PadReason, string> = {
  over_limit: "Over the agreed maximum",
  too_frequent: "More often than agreed",
  after_end: "After the agreement ended",
  before_start: "Before the agreement started",
  no_agreement: "Looks like a pre-authorized debit, but no agreement is on file",
  not_approved: "The agreement isn't approved yet",
};

export const PAD_RESOLUTIONS = ["agreement", "one_off", "disputed"] as const;
export type PadResolution = (typeof PAD_RESOLUTIONS)[number];
export const PAD_RESOLUTION_LABEL: Record<PadResolution, string> = {
  agreement: "Covered by an agreement now on file",
  one_off: "Confirmed as an authorized one-off",
  disputed: "Disputed with the bank",
};

export function isPadFrequency(value: unknown): value is PadFrequency {
  return (PAD_FREQUENCIES as readonly unknown[]).includes(value);
}

const PAD_TEXT = /(?:^|[^a-z])(?:pad|pap|pre-?auth(?:ori[sz]ed)?(?:\s+debit)?|preauthori[sz]ed\s+debit|pre-?authori[sz]ed\s+(?:debit|payment))(?:[^a-z]|$)/i;

/** Whether a bank line's text reads like a pre-authorized debit. */
export function looksLikePad(...texts: Array<string | null | undefined>): boolean {
  return texts.some((text) => PAD_TEXT.test(String(text ?? "")));
}

const SUFFIXES = new Set(["inc", "incorporated", "ltd", "limited", "corp", "corporation", "co", "company", "the", "llc", "llp", "lp", "ltee", "society"]);

/** A payee name or bank description reduced to its words, for matching. */
export function payeeWords(text: string | null | undefined): string[] {
  return String(text ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((word) => word.length > 1 && !SUFFIXES.has(word));
}

/**
 * Whether a bank line is from this payee: every significant word of one of
 * the names (the vendor's name, or how it appears on statements) is in the
 * line's description or counterparty.
 */
export function payeeMatches(names: ReadonlyArray<string | null | undefined>, line: { description?: string | null; counterparty?: string | null; memo?: string | null }): boolean {
  const lineWords = new Set([...payeeWords(line.description), ...payeeWords(line.counterparty), ...payeeWords(line.memo)]);
  return names.some((name) => {
    const words = payeeWords(name);
    return words.length > 0 && words.join("").length >= 3 && words.every((word) => lineWords.has(word));
  });
}

export type PadTerms = { maxAmountCents: number; frequency: string; startDate: string; endDate?: string | null };

/**
 * Why a debit falls outside an agreement's terms (empty: it is covered).
 * `previousDates` are the dates of earlier debits this agreement covered.
 */
export function padDebitReasons(terms: PadTerms, debit: { date: string; amountCents: number }, previousDates: readonly string[]): PadReason[] {
  const reasons: PadReason[] = [];
  const amount = Math.abs(debit.amountCents);
  if (amount > terms.maxAmountCents) reasons.push("over_limit");
  if (debit.date < terms.startDate) reasons.push("before_start");
  if (terms.endDate && debit.date > terms.endDate) reasons.push("after_end");
  const gap = isPadFrequency(terms.frequency) ? MIN_GAP_DAYS[terms.frequency] : null;
  if (gap !== null) {
    const earlier = previousDates.filter((date) => date < debit.date).sort().at(-1);
    if (earlier && daysBetween(earlier, debit.date) < gap) reasons.push("too_frequent");
  }
  return reasons;
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** The last day to dispute a debit with the bank, and how close that is. */
export function disputeWindow(debitDate: string, today: string) {
  const deadline = addDays(debitDate, PAD_DISPUTE_DAYS);
  const daysLeft = daysBetween(today, deadline);
  return { deadline, daysLeft, closing: daysLeft >= 0 && daysLeft <= PAD_DISPUTE_WARNING_DAYS, closed: daysLeft < 0 };
}

/** Whether new terms give the vendor more room than the old ones (a raise needs approval again). */
export function raisesTerms(current: PadTerms & { bankAccountId?: string }, next: PadTerms & { bankAccountId?: string }): boolean {
  if (next.maxAmountCents > current.maxAmountCents) return true;
  if (next.startDate < current.startDate) return true;
  if (current.endDate && (!next.endDate || next.endDate > current.endDate)) return true;
  if (next.bankAccountId && current.bankAccountId && next.bankAccountId !== current.bankAccountId) return true;
  const gap = (frequency: string) => (isPadFrequency(frequency) ? MIN_GAP_DAYS[frequency] : null);
  const before = gap(current.frequency);
  const after = gap(next.frequency);
  if (before !== null && (after === null || after < before)) return true;
  return false;
}
