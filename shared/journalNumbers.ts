/**
 * Journal entry numbers: one continuous sequence per workspace, JE-000001,
 * JE-000002, …, for the life of the books.
 *
 * Why one run and not one per fiscal year ("JE-2026-0001"): an entry can be
 * dated into an earlier year long after that year's numbers were handed out,
 * a fiscal year need not be a calendar year and its end can be changed, and a
 * number must never change once given. A per-year number would either be out
 * of order inside its year or name the wrong year; a single run has neither
 * problem, and an auditor reads gaps in it directly.
 *
 * The number is given by the ledger writer when an entry is first inserted
 * (shared/functions/journalNumbering.ts) and never changes after: a draft that
 * is posted, an entry that is voided or reversed, all keep theirs (a reversal
 * gets its own). A deleted entry's number is not used again; the deletion is
 * recorded in the books change log so the gap can be explained.
 *
 * Stored on the entry as `entryNumber` (what people see) and `entrySequence`
 * (its place in the run). Entries numbered before this existed (the old demo
 * data's "JE-1001", "OB-2025") keep the number they show.
 */

export const JOURNAL_NUMBER_PREFIX = "JE-";
const DIGITS = 6;

/** "JE-000123" for 123; more digits once the run passes 999,999. */
export function formatJournalNumber(sequence: number): string {
  return `${JOURNAL_NUMBER_PREFIX}${String(Math.trunc(sequence)).padStart(DIGITS, "0")}`;
}

/** The place in the run of a number someone typed ("JE-000123", "JE-123", "je 123", "#123"), or null. */
export function parseJournalNumber(text: unknown, options: { allowBareDigits?: boolean } = {}): number | null {
  const value = String(text ?? "").trim();
  if (!value) return null;
  const prefixed = /^(?:#\s*|je\s*[-#:]?\s*)0*(\d{1,12})$/i.exec(value);
  const bare = options.allowBareDigits ? /^0*(\d{1,12})$/.exec(value) : null;
  const digits = prefixed?.[1] ?? bare?.[1];
  if (digits === undefined) return null;
  const sequence = Number(digits);
  return Number.isSafeInteger(sequence) && sequence > 0 ? sequence : null;
}

/** Whether a search text is a journal number ("JE-12", "#12"), not a word or an amount. */
export function looksLikeJournalNumber(text: unknown): boolean {
  return parseJournalNumber(text) !== null;
}

type Numbered = { entryNumber?: string | null };

/** The number an entry shows, or null while it has none (until the workspace's existing entries are numbered). */
export function journalNumberOf(entry: Numbered | null | undefined): string | null {
  const value = typeof entry?.entryNumber === "string" ? entry.entryNumber.trim() : "";
  return value || null;
}

/** "JE-000123 Accrue audit fee", or the memo alone for an entry with no number yet. */
export function journalEntryLabel(entry: Numbered & { memo?: string | null }, fallback = "Journal entry"): string {
  const memo = String(entry.memo ?? "").trim() || fallback;
  const number = journalNumberOf(entry);
  return number ? `${number} ${memo}` : memo;
}

/** Text a search box matches an entry's number against: its number and the run position without padding. */
export function journalNumberSearchText(entry: Numbered & { entrySequence?: number | null }): string {
  const number = journalNumberOf(entry);
  if (!number) return "";
  const sequence = typeof entry.entrySequence === "number" ? entry.entrySequence : parseJournalNumber(number);
  return sequence ? `${number} JE-${sequence} #${sequence}` : number;
}

/** Numbers missing from a run of present ones, inside [from, to]. */
export function missingNumbers(present: Iterable<number>, from: number, to: number): number[] {
  const seen = new Set(present);
  const out: number[] = [];
  for (let sequence = from; sequence <= to; sequence++) if (!seen.has(sequence)) out.push(sequence);
  return out;
}
