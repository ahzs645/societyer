/**
 * The statement PDF's lines against the bank lines already on the account
 * for the reconciliation's dates. A pair is the same date and amount, or the
 * same amount a few days apart (the feed and the statement often date a line
 * differently). What is left over makes three lists: lines on the statement
 * with no bank line (missing from the feed or import), bank lines the
 * statement doesn't have, and lines on the same day whose amounts differ.
 * Nothing here ticks off or changes anything: it only lists.
 */
import { normalizeDescription } from "../financeImport/tabular";

export type ComparableStatementLine = { date: string; description: string; amountCents: number };
export type ComparableBankLine = { _id: string; date: string; description: string; amountCents: number };

export type StatementComparison<S extends ComparableStatementLine = ComparableStatementLine, B extends ComparableBankLine = ComparableBankLine> = {
  matchedCount: number;
  /** On the statement, no bank line for it. */
  missing: S[];
  /** A bank line dated in the period that the statement doesn't have. */
  notOnStatement: B[];
  /** The same day, the same direction, a different amount. */
  amountMismatches: Array<{ statement: S; bank: B; differenceCents: number }>;
};

/** Days a line may be dated apart on the statement and in the feed and still be the same line. */
export const DATE_SLACK_DAYS = 3;

function words(text: string): Set<string> {
  return new Set(normalizeDescription(text).split(/[^a-z0-9]+/).filter((word) => word.length > 2 && !/^\d+$/.test(word)));
}

function similarity(a: string, b: string): number {
  const left = words(a);
  const right = words(b);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / Math.min(left.size, right.size);
}

function daysApart(a: string, b: string): number {
  return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;
}

export function compareStatementLines<S extends ComparableStatementLine, B extends ComparableBankLine>(
  statementLines: readonly S[],
  bankLines: readonly B[],
): StatementComparison<S, B> {
  const leftStatement = new Set(statementLines.map((_, index) => index));
  const leftBank = new Set(bankLines.map((_, index) => index));
  let matchedCount = 0;
  const pair = (score: (s: S, b: B) => number | null) => {
    // Best pairs first, so two coffees on one day pair with their own lines.
    const candidates: Array<{ s: number; b: number; score: number }> = [];
    for (const s of leftStatement) {
      for (const b of leftBank) {
        const value = score(statementLines[s], bankLines[b]);
        if (value !== null) candidates.push({ s, b, score: value });
      }
    }
    candidates.sort((x, y) => y.score - x.score || x.s - y.s || x.b - y.b);
    const pairs: Array<[number, number]> = [];
    for (const candidate of candidates) {
      if (!leftStatement.has(candidate.s) || !leftBank.has(candidate.b)) continue;
      leftStatement.delete(candidate.s);
      leftBank.delete(candidate.b);
      pairs.push([candidate.s, candidate.b]);
    }
    return pairs;
  };
  // Same date and amount.
  matchedCount += pair((s, b) => (s.date === b.date && s.amountCents === b.amountCents ? 10 + similarity(s.description, b.description) : null)).length;
  // Same amount, a few days apart.
  matchedCount += pair((s, b) => {
    if (s.amountCents !== b.amountCents) return null;
    const apart = daysApart(s.date, b.date);
    return apart <= DATE_SLACK_DAYS ? 10 - apart + similarity(s.description, b.description) : null;
  }).length;
  // Same day and direction, different amount: alike descriptions, or the only two left that day.
  const amountMismatches = pair((s, b) => {
    if (s.date !== b.date || Math.sign(s.amountCents) !== Math.sign(b.amountCents)) return null;
    const alike = similarity(s.description, b.description);
    if (alike >= 0.5) return 1 + alike;
    const sameDayStatement = [...leftStatement].filter((index) => statementLines[index].date === s.date && Math.sign(statementLines[index].amountCents) === Math.sign(s.amountCents)).length;
    const sameDayBank = [...leftBank].filter((index) => bankLines[index].date === b.date && Math.sign(bankLines[index].amountCents) === Math.sign(b.amountCents)).length;
    return sameDayStatement === 1 && sameDayBank === 1 ? 0.5 : null;
  }).map(([s, b]) => ({ statement: statementLines[s], bank: bankLines[b], differenceCents: statementLines[s].amountCents - bankLines[b].amountCents }));
  return {
    matchedCount,
    missing: [...leftStatement].sort((a, b) => a - b).map((index) => statementLines[index]),
    notOnStatement: [...leftBank].sort((a, b) => a - b).map((index) => bankLines[index]),
    amountMismatches,
  };
}

/** Statement lines dated inside a reconciliation's dates, and how many fall outside (on a neighbouring statement). */
export function linesInPeriod<S extends ComparableStatementLine>(lines: readonly S[], startDate: string, endDate: string): { inside: S[]; outside: number } {
  const inside = lines.filter((line) => line.date >= startDate && line.date <= endDate);
  return { inside, outside: lines.length - inside.length };
}
