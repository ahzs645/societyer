/**
 * What a reconciliation keeps of the statement PDF it was started from
 * (`reconciliationPeriods.statementRead`): the figures as the person
 * confirmed them, the arithmetic check, and the transaction lines only when
 * they passed it. The server re-runs the check on what it is sent, so a
 * line list that doesn't add up is never stored or compared. Account and
 * card numbers in descriptions are cut to their last four digits.
 */
import { isDateOnly } from "../dateOnly";
import { compareStatementLines, linesInPeriod, type ComparableBankLine } from "./compare";
import { checkStatementArithmetic } from "./read";
import { maskAccountNumbers } from "./recognizers";
import type { StatementCheckStatus, StatementKind } from "./types";

export const MAX_STORED_STATEMENT_LINES = 2000;

export type StoredStatementLine = { date: string; description: string; amountCents: number; balanceCents?: number };

export type StoredStatementRead = {
  fileName: string;
  readAtISO: string;
  kind: StatementKind;
  institution?: string;
  accountDigits?: string;
  periodStart?: string;
  periodEnd?: string;
  openingBalanceCents?: number;
  closingBalanceCents?: number;
  depositsTotalCents?: number;
  withdrawalsTotalCents?: number;
  checkStatus: StatementCheckStatus;
  checkDifferenceCents?: number;
  lineCount: number;
  lines?: StoredStatementLine[];
};

/** What the browser sends with "Start reconciliation" (the server decides the check and what is kept). */
export type StatementReadInput = Omit<StoredStatementRead, "checkStatus" | "checkDifferenceCents" | "lineCount" | "lines" | "readAtISO" | "kind"> & {
  kind: string;
  lines?: StoredStatementLine[];
};

const text = (value: unknown, max: number) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined);
const cents = (value: unknown, label: string) => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new Error(`The statement's ${label} isn't a valid amount.`);
  return value;
};
const date = (value: unknown, label: string) => {
  if (value === undefined || value === null || value === "") return undefined;
  if (!isDateOnly(value)) throw new Error(`The statement's ${label} isn't a valid date.`);
  return value;
};

/** The statement read as it is stored, checked again here. */
export function cleanStatementRead(input: StatementReadInput, nowISO: string): StoredStatementRead {
  const kind: StatementKind = input.kind === "card" ? "card" : "bank";
  const rawLines = Array.isArray(input.lines) ? input.lines : [];
  if (rawLines.length > MAX_STORED_STATEMENT_LINES) throw new Error(`A statement of more than ${MAX_STORED_STATEMENT_LINES.toLocaleString("en-CA")} lines can't be kept with the reconciliation.`);
  const lines: StoredStatementLine[] = rawLines.map((line) => {
    if (!isDateOnly(line.date)) throw new Error("A statement line has no valid date.");
    const amountCents = cents(line.amountCents, "line amount");
    if (amountCents === undefined || amountCents === 0) throw new Error("A statement line has no valid amount.");
    const balanceCents = cents(line.balanceCents, "running balance");
    return {
      date: line.date,
      description: maskAccountNumbers(text(line.description, 200) ?? "Bank transaction"),
      amountCents,
      ...(balanceCents !== undefined ? { balanceCents } : {}),
    };
  });
  const periodStart = date(input.periodStart, "start date");
  const periodEnd = date(input.periodEnd, "end date");
  if (periodStart && periodEnd && periodStart > periodEnd) throw new Error("The statement's start date is after its end date.");
  const figures = {
    openingBalanceCents: cents(input.openingBalanceCents, "opening balance"),
    closingBalanceCents: cents(input.closingBalanceCents, "closing balance"),
    depositsTotalCents: cents(input.depositsTotalCents, "deposits total"),
    withdrawalsTotalCents: cents(input.withdrawalsTotalCents, "withdrawals total"),
  };
  const check = checkStatementArithmetic({ ...figures, lines }, kind);
  const digits = text(input.accountDigits, 40)?.replace(/\D/g, "").slice(-4);
  const stored: StoredStatementRead = {
    fileName: text(input.fileName, 200) ?? "statement.pdf",
    readAtISO: nowISO,
    kind,
    checkStatus: check.status,
    lineCount: lines.length,
  };
  const institution = text(input.institution, 120);
  if (institution) stored.institution = institution;
  if (digits) stored.accountDigits = digits;
  if (periodStart) stored.periodStart = periodStart;
  if (periodEnd) stored.periodEnd = periodEnd;
  for (const [key, value] of Object.entries(figures) as Array<[keyof typeof figures, number | undefined]>) if (value !== undefined) stored[key] = value;
  if (check.differenceCents !== undefined) stored.checkDifferenceCents = check.differenceCents;
  if (check.status === "balanced") stored.lines = lines;
  return stored;
}

export type StatementPdfComparisonView = {
  /** Statement lines dated in the reconciliation's dates, compared with its bank lines. */
  compared: number;
  /** Statement lines dated outside the reconciliation (on a neighbouring statement), not compared. */
  outside: number;
  bankLineCount: number;
  matchedCount: number;
  missing: StoredStatementLine[];
  notOnStatement: ComparableBankLine[];
  amountMismatches: Array<{ statement: StoredStatementLine; bank: ComparableBankLine; differenceCents: number }>;
};

/** The stored lines against the reconciliation's bank lines; null unless the lines passed the check. */
export function compareStoredStatement(
  stored: Pick<StoredStatementRead, "checkStatus" | "lines">,
  period: { startDate: string; endDate: string },
  bankLines: readonly ComparableBankLine[],
): StatementPdfComparisonView | null {
  if (stored.checkStatus !== "balanced" || !stored.lines) return null;
  const { inside, outside } = linesInPeriod(stored.lines, period.startDate, period.endDate);
  const result = compareStatementLines(inside, bankLines);
  return {
    compared: inside.length,
    outside,
    bankLineCount: bankLines.length,
    matchedCount: result.matchedCount,
    missing: result.missing,
    notOnStatement: result.notOnStatement,
    amountMismatches: result.amountMismatches,
  };
}
