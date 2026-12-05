/**
 * Reading a bank or card statement PDF's text layer: who issued it, the
 * account's last digits, the period, the opening and closing balances, the
 * printed totals and the transaction lines, each with the text it was read
 * from and a confidence. A field the reader can't find is "could not read",
 * never a guess, and a balance counts only when printed beside its label.
 *
 * The reader then checks its own arithmetic: the opening balance plus the
 * lines read must equal the closing balance (and the printed totals, when
 * there are any, must equal the lines'). Only lines that pass are offered
 * for comparison with the account's bank lines.
 *
 * Pure TypeScript: no Convex, DOM or Node imports. The browser gets the text
 * layer with pdf.js (src/features/financials/reconciliation/statementPdfText.ts);
 * scripts/check-statement-pdf.ts feeds it text extractions.
 */
import { formatStatementCents } from "./amounts";
import { leadingDates } from "./dates";
import {
  dateInLabel,
  detectKind,
  labelledAmounts,
  labelledBalance,
  labelledTotal,
  labelsOn,
  plainLabelOn,
  readAccountDigits,
  readInstitution,
  readPeriod,
  type LabelledAmount,
} from "./recognizers";
import { furnitureLines, pageLines, type PositionedLine } from "./text";
import { readTransactions, tableHeader } from "./transactions";
import type { ReadValue, StatementCheck, StatementFieldKey, StatementFields, StatementKind, StatementPageInput, StatementPdfLine, StatementReading } from "./types";

export type ReadStatementOptions = {
  /** Read as this kind whatever the text says. */
  kind?: StatementKind;
  /**
   * The kind of account chosen for the statement: used when the text doesn't
   * say whether it is a card or a bank statement, and noted when it says otherwise
   * (a bank statement's lines read as a card's would all come out the wrong way round).
   */
  accountKind?: StatementKind;
};

const UNREAD: Record<StatementFieldKey, string> = {
  institution: "No bank or credit union name was recognized.",
  accountDigits: "No account or card number was printed beside an account label.",
  periodStart: "No statement period was found.",
  periodEnd: "No statement period or end date was found.",
  openingBalanceCents: "No opening or previous balance was printed beside its label.",
  closingBalanceCents: "No closing or new balance was printed beside its label.",
  depositsTotalCents: "No total was printed.",
  withdrawalsTotalCents: "No total was printed.",
};

/** Two reads of one balance (the summary and the table): agreeing raises confidence, disagreeing lowers it. */
function mergeBalance(summary: ReadValue<number> | undefined, table: ReadValue<number> | undefined, label: string, notes: string[]): ReadValue<number> | undefined {
  if (summary && table) {
    if (summary.value === table.value) return { ...summary, confidence: Math.max(summary.confidence, 0.97) };
    notes.push(`The ${label} differs between the summary (${formatStatementCents(summary.value)}) and the transaction table (${formatStatementCents(table.value)}).`);
    return { ...summary, confidence: 0.5 };
  }
  return summary ?? table;
}

export function checkStatementArithmetic(
  input: { openingBalanceCents?: number; closingBalanceCents?: number; depositsTotalCents?: number; withdrawalsTotalCents?: number; lines: ReadonlyArray<Pick<StatementPdfLine, "amountCents">> },
  kind: StatementKind,
): StatementCheck {
  const depositsCents = input.lines.reduce((sum, line) => sum + Math.max(0, line.amountCents), 0);
  const withdrawalsCents = input.lines.reduce((sum, line) => sum + Math.max(0, -line.amountCents), 0);
  const balance = (cents: number) => (kind === "card" ? `${formatStatementCents(Math.abs(cents))} ${cents <= 0 ? "owed" : "in credit"}` : formatStatementCents(cents));
  const moneyIn = kind === "card" ? "payments and credits" : "deposits";
  const moneyOut = kind === "card" ? "purchases and charges" : "withdrawals";
  if (!input.lines.length) {
    return { status: "no_lines", depositsCents, withdrawalsCents, message: "No transaction lines could be read, so there is nothing to compare with the bank lines." };
  }
  if (input.openingBalanceCents === undefined || input.closingBalanceCents === undefined) {
    return {
      status: "no_balances",
      depositsCents,
      withdrawalsCents,
      message: `Without both an opening and a closing balance the ${input.lines.length} lines read can't be checked, so they won't be compared with the bank lines.`,
    };
  }
  const computedClosingCents = input.openingBalanceCents + depositsCents - withdrawalsCents;
  const differenceCents = input.closingBalanceCents - computedClosingCents;
  const totalsOff: string[] = [];
  if (input.depositsTotalCents !== undefined && input.depositsTotalCents !== depositsCents) totalsOff.push(`the ${moneyIn} printed (${formatStatementCents(input.depositsTotalCents)}) differ from the lines read (${formatStatementCents(depositsCents)})`);
  if (input.withdrawalsTotalCents !== undefined && input.withdrawalsTotalCents !== withdrawalsCents) totalsOff.push(`the ${moneyOut} printed (${formatStatementCents(input.withdrawalsTotalCents)}) differ from the lines read (${formatStatementCents(withdrawalsCents)})`);
  if (differenceCents === 0 && !totalsOff.length) {
    return {
      status: "balanced",
      depositsCents,
      withdrawalsCents,
      computedClosingCents,
      differenceCents: 0,
      message: `The opening balance plus ${formatStatementCents(depositsCents)} of ${moneyIn} less ${formatStatementCents(withdrawalsCents)} of ${moneyOut} equals the closing balance of ${balance(input.closingBalanceCents)}.`,
    };
  }
  const parts = differenceCents !== 0
    ? [`the opening balance plus the ${input.lines.length} lines read comes to ${balance(computedClosingCents)}, ${formatStatementCents(Math.abs(differenceCents))} away from the closing balance of ${balance(input.closingBalanceCents)}`]
    : [];
  parts.push(...totalsOff);
  return {
    status: "off",
    depositsCents,
    withdrawalsCents,
    computedClosingCents,
    differenceCents,
    message: `${parts.join("; ").replace(/^./, (first) => first.toUpperCase())}. The period and balances can still be used, but the lines won't be compared with the bank lines.`,
  };
}

/** Labelled balances and totals outside the transaction table, first appearance of each. */
function summaryValues(lines: readonly PositionedLine[], kind: StatementKind) {
  const found: Partial<Record<"opening" | "closing" | "deposits" | "withdrawals", LabelledAmount>> = {};
  for (const line of lines) {
    const hits = labelsOn(line);
    const values = labelledAmounts(line, hits);
    const plain = !hits.length && !leadingDates(line.text).length ? plainLabelOn(line) : null;
    if (plain) {
      const single = labelledAmounts(line, [plain]);
      if (single.length === 1 && single[0].amountsOnLine === 1) values.push(single[0]);
    }
    for (const value of values) {
      if (value.kind === "carry" || found[value.kind]) continue;
      found[value.kind] = value;
    }
  }
  const confidence = (hit: LabelledAmount) => (hit.amountsOnLine === 1 ? 0.9 : 0.75);
  return {
    hits: found,
    opening: found.opening ? labelledBalance(found.opening, kind, confidence(found.opening)) : undefined,
    closing: found.closing ? labelledBalance(found.closing, kind, confidence(found.closing)) : undefined,
    deposits: found.deposits ? labelledTotal(found.deposits, confidence(found.deposits)) : undefined,
    withdrawals: found.withdrawals ? labelledTotal(found.withdrawals, confidence(found.withdrawals)) : undefined,
  };
}

export function readStatementPdf(pages: readonly StatementPageInput[], options: ReadStatementOptions = {}): StatementReading {
  const notes: string[] = [];
  const all = pages.flatMap(pageLines);
  const furniture = furnitureLines(all, (line) => Boolean(tableHeader(line)));
  const lines = all.filter((line) => !furniture.has(line));
  const detectedKind = detectKind(lines) ?? undefined;
  const kind: StatementKind = options.kind ?? detectedKind ?? options.accountKind ?? "bank";
  const scanned = pages.length > 0 && !all.length;
  const fields: StatementFields = {};

  const institution = readInstitution(lines);
  if (institution) fields.institution = institution;
  const digits = readAccountDigits(lines);
  if (digits) fields.accountDigits = digits;
  const period = readPeriod(lines);
  if (period.start) fields.periodStart = period.start;
  if (period.end) fields.periodEnd = period.end;

  const table = readTransactions(lines, kind, { start: period.start?.value, end: period.end?.value });
  notes.push(...table.notes);
  const outside = lines.filter((line) => !table.consumed.has(line));
  const summary = summaryValues(outside, kind);
  const opening = mergeBalance(summary.opening, table.opening, "opening balance", notes);
  const closing = mergeBalance(summary.closing, table.closing, "closing balance", notes);
  if (opening) fields.openingBalanceCents = opening;
  if (closing) fields.closingBalanceCents = closing;
  const deposits = summary.deposits ?? table.depositsTotal;
  const withdrawals = summary.withdrawals ?? table.withdrawalsTotal;
  if (deposits) fields.depositsTotalCents = deposits;
  if (withdrawals) fields.withdrawalsTotalCents = withdrawals;

  // "Opening balance on Nov 1, 2026" dates the period when no period line did.
  const context = { start: fields.periodStart?.value, end: fields.periodEnd?.value };
  if (!fields.periodEnd && summary.hits.closing) {
    const end = dateInLabel(summary.hits.closing, context);
    if (end) fields.periodEnd = { value: end, text: summary.closing!.text, page: summary.closing!.page, confidence: 0.75 };
  }
  if (!fields.periodStart && summary.hits.opening) {
    const start = dateInLabel(summary.hits.opening, { ...context, end: fields.periodEnd?.value });
    if (start && (!fields.periodEnd || start <= fields.periodEnd.value)) fields.periodStart = { value: start, text: summary.opening!.text, page: summary.opening!.page, confidence: 0.75 };
  }

  let statementLines = table.lines;
  if (table.undated) {
    notes.push(`${table.undated} line${table.undated === 1 ? "" : "s"} had a date without a year and no statement period to take it from, so ${table.undated === 1 ? "it was" : "they were"} left out.`);
  }
  // A transaction table read on a statement whose dates fell back to the label dates is read again with them.
  if (table.undated && fields.periodEnd && !period.end) {
    const again = readTransactions(lines, kind, { start: fields.periodStart?.value, end: fields.periodEnd.value });
    if (!again.undated) {
      statementLines = again.lines;
      notes.pop();
    }
  }

  const check = checkStatementArithmetic({
    openingBalanceCents: fields.openingBalanceCents?.value,
    closingBalanceCents: fields.closingBalanceCents?.value,
    depositsTotalCents: fields.depositsTotalCents?.value,
    withdrawalsTotalCents: fields.withdrawalsTotalCents?.value,
    lines: statementLines,
  }, kind);

  const unread: StatementReading["unread"] = {};
  for (const key of Object.keys(UNREAD) as StatementFieldKey[]) {
    if (fields[key]) continue;
    unread[key] = scanned ? "This PDF is a scan with no text layer to read." : key === "periodStart" && fields.periodEnd ? "The statement prints only its end date." : UNREAD[key];
  }
  if (scanned) notes.push("This PDF has no text layer (it is a scanned image), so nothing could be read from it. Type the figures from the statement.");
  const chosen = options.kind ?? options.accountKind;
  if (detectedKind && chosen && detectedKind !== chosen) {
    notes.push(detectedKind === "card" ? "This looks like a credit card statement, but the account chosen is a bank account." : "This looks like a bank account statement, but the account chosen is a credit card.");
  }
  return {
    kind,
    ...(detectedKind ? { detectedKind } : {}),
    fields,
    unread,
    lines: statementLines,
    check,
    linesReliable: check.status === "balanced",
    notes: [...new Set(notes)],
    pageCount: pages.length,
    scanned,
  };
}
