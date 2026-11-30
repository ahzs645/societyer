/**
 * A payroll provider's bank draw for a pay run. Providers that run payroll and
 * remit source deductions (Wave Payroll, for one) pull the whole run from the
 * bank in one debit: the gross pay plus the employer's CPP, CPP2 and EI. The
 * employee deductions are part of the gross, so the draw is the run's total
 * employer cost. (Checked against Wave: each run's "cost" equals its
 * withdrawal.)
 *
 * These helpers find that debit among bank lines: the exact negative amount,
 * dated from shortly before the period ends to two weeks after the pay date,
 * not already matched to something else, and not bounced (a draw the bank
 * returned shows as an equal credit a few days later). Bank and card accounts, and
 * descriptions naming the provider or "payroll"/"PYRL", rank first; a tie is
 * left for a person to pick.
 */
import { addDaysToDateOnly } from "./dateOnly";

export type DrawRun = {
  grossCents: number;
  cppEmployerCents: number;
  cpp2EmployerCents?: number | null;
  eiEmployerCents: number;
  periodEnd: string;
  payDate: string;
  providerName?: string | null;
};

export type DrawCandidate = {
  _id: string;
  amountCents: number;
  date: string;
  description?: string | null;
  counterparty?: string | null;
  accountId?: string | null;
  /** The account's type (Bank, Credit, Asset…), when known. */
  accountType?: string | null;
  matchedKind?: string | null;
  matchedId?: string | null;
};

/** Days before the period end and after the pay date a draw may fall. */
export const DRAW_DAYS_BEFORE_PERIOD_END = 10;
export const DRAW_DAYS_AFTER_PAY_DATE = 14;

/** What the provider pulls from the bank for the run: gross plus employer CPP, CPP2 and EI. */
export function payRunDrawCents(run: Pick<DrawRun, "grossCents" | "cppEmployerCents" | "cpp2EmployerCents" | "eiEmployerCents">): number {
  return run.grossCents + run.cppEmployerCents + (run.cpp2EmployerCents ?? 0) + run.eiEmployerCents;
}

/** The dates a run's draw may fall on, inclusive. */
export function drawWindow(run: Pick<DrawRun, "periodEnd" | "payDate">): { start: string; end: string } {
  const earliest = run.periodEnd < run.payDate ? run.periodEnd : run.payDate;
  return {
    start: addDaysToDateOnly(earliest, -DRAW_DAYS_BEFORE_PERIOD_END) ?? earliest,
    end: addDaysToDateOnly(run.payDate, DRAW_DAYS_AFTER_PAY_DATE) ?? run.payDate,
  };
}

const PAYROLL_WORDS = /\b(payroll|pyrl|pyroll)\b/i;
const BANK_TYPES = new Set(["bank", "credit"]);

/** Whether the line is free to link to this run (unmatched, or already this run's). */
export function availableForRun(candidate: Pick<DrawCandidate, "matchedKind" | "matchedId">, runId: string): boolean {
  if (!candidate.matchedKind) return true;
  return candidate.matchedKind === "payroll" && candidate.matchedId === runId;
}

/** A rank for a candidate bank draw, or null when it can't be this run's draw. */
export function drawScore(candidate: DrawCandidate, run: DrawRun, runId: string): number | null {
  const draw = payRunDrawCents(run);
  if (draw <= 0 || candidate.amountCents !== -draw) return null;
  const window = drawWindow(run);
  if (candidate.date < window.start || candidate.date > window.end) return null;
  if (!availableForRun(candidate, runId)) return null;
  const text = `${candidate.description ?? ""} ${candidate.counterparty ?? ""}`;
  const provider = (run.providerName ?? "").trim().toLowerCase();
  let score = 0;
  if (BANK_TYPES.has(String(candidate.accountType ?? "").toLowerCase())) score += 4;
  if (provider && text.toLowerCase().includes(provider.split(/\s+/)[0])) score += 2;
  if (PAYROLL_WORDS.test(text)) score += 1;
  return score;
}

export type DrawPick<T extends DrawCandidate> = { kind: "match"; candidate: T } | { kind: "ambiguous"; candidates: T[] } | { kind: "none" };

/** Days after a draw within which an equal credit on the same account means the bank returned it. */
export const RETURNED_DRAW_DAYS = 5;

/** A debit the bank returned: an equal credit on the same account within a few days. */
export function isReturnedDraw(candidate: DrawCandidate, lines: readonly DrawCandidate[]): boolean {
  if (candidate.amountCents >= 0) return false;
  const until = addDaysToDateOnly(candidate.date, RETURNED_DRAW_DAYS) ?? candidate.date;
  return lines.some((line) => line._id !== candidate._id && line.accountId === candidate.accountId && line.amountCents === -candidate.amountCents && line.date >= candidate.date && line.date <= until);
}

/**
 * The run's draw among `lines` (every line in the window, so returned draws
 * can be recognised): the single best-ranked one, or ambiguous on a tie.
 */
export function pickDraw<T extends DrawCandidate>(lines: readonly T[], run: DrawRun, runId: string): DrawPick<T> {
  const ranked = lines
    .filter((candidate) => !isReturnedDraw(candidate, lines))
    .map((candidate) => ({ candidate, score: drawScore(candidate, run, runId) }))
    .filter((entry): entry is { candidate: T; score: number } => entry.score !== null)
    .sort((a, b) => b.score - a.score);
  if (!ranked.length) return { kind: "none" };
  const top = ranked.filter((entry) => entry.score === ranked[0].score);
  if (top.length > 1) return { kind: "ambiguous", candidates: top.map((entry) => entry.candidate) };
  return { kind: "match", candidate: ranked[0].candidate };
}

/**
 * Entries in the payroll clearing account that belong to the run: the
 * provider records the draw coming in and the run clearing it out, each for
 * the run's draw amount (either sign) within the same window.
 */
export function isClearingEntryForRun(candidate: DrawCandidate, run: DrawRun, runId: string): boolean {
  const draw = payRunDrawCents(run);
  if (draw <= 0 || Math.abs(candidate.amountCents) !== draw) return false;
  const window = drawWindow(run);
  if (candidate.date < window.start || candidate.date > window.end) return false;
  return availableForRun(candidate, runId);
}
