/**
 * The transaction table of a statement. A heading line names the columns
 * (date, description, withdrawals / deposits or one amount column, balance);
 * each amount on a row is placed in the column it sits under, so a
 * two-column withdrawal / deposit table and a single signed-amount table read
 * the same way. Rows without a date take the previous row's (banks print the
 * date once per day), descriptions may run over several lines, the table may
 * continue on the next page with or without its heading, and an opening or
 * closing balance printed as a row of the table is read beside its label.
 * Where a running balance is printed, each line is checked against it.
 */
import { balanceFromToken, findAmounts, isNegativeMarker, type AmountToken } from "./amounts";
import { foldText, leadingDates, numericOrder, resolveDate, type DateToken, type YearContext } from "./dates";
import { labelledAmounts, labelsOn, type LabelKind } from "./recognizers";
import { displayLine, spanX, type PositionedLine } from "./text";
import type { ReadValue, StatementKind, StatementPdfLine } from "./types";

export type ColumnRole = "date" | "postDate" | "description" | "withdrawal" | "deposit" | "amount" | "balance";
type Column = { role: ColumnRole; x0: number; x1: number };
export type TableLayout = { columns: Column[]; postDateIndex: number | null; descriptionX: number };

/** The role a column heading names, in English or French. */
export function columnRole(text: string): ColumnRole | null {
  const folded = foldText(text).replace(/\(\$\)|\$/g, " ").replace(/\s+/g, " ").trim();
  if (/\bdate\b/.test(folded)) return /\b(?:post|posted|posting|inscription|comptabilis\w*|report)\b/.test(folded) ? "postDate" : "date";
  if (/\b(?:balance|solde)\b/.test(folded)) return "balance";
  if (/\b(?:withdrawals?|debits?|cheques? (?:and|&) debits?|money out|paid out|retraits?|cheques et debits|charges)\b/.test(folded)) return "withdrawal";
  if (/\b(?:deposits?|credits?|money in|paid in|depots?|payments? (?:and|&) credits?)\b/.test(folded)) return "deposit";
  if (/\b(?:amount|montant)\b/.test(folded)) return "amount";
  if (/\b(?:description|details?|transactions?|particulars|libelle|activity|merchant|operations?|reference|nature)\b/.test(folded)) return "description";
  return null;
}

/** A heading row: at least a date column and an amount column, and no amounts of its own. */
export function tableHeader(line: PositionedLine): TableLayout | null {
  if (findAmounts(line.text).length) return null;
  const columns: Column[] = [];
  for (const cell of line.cells) {
    const role = columnRole(cell.text);
    if (role) columns.push({ role, x0: cell.x0, x1: cell.x1 });
  }
  const roles = new Set(columns.map((column) => column.role));
  if (!roles.has("date") && !roles.has("postDate")) return null;
  if (!roles.has("amount") && !roles.has("withdrawal") && !roles.has("deposit")) return null;
  const dateColumns = columns.filter((column) => column.role === "date" || column.role === "postDate");
  const postDateIndex = dateColumns.length > 1 ? dateColumns.findIndex((column) => column.role === "postDate") : null;
  const description = columns.find((column) => column.role === "description");
  const firstAmount = Math.min(...columns.filter((column) => column.role !== "date" && column.role !== "postDate" && column.role !== "description").map((column) => column.x0));
  const descriptionX = description?.x0 ?? Math.min(firstAmount, Math.max(...dateColumns.map((column) => column.x1)) + 4);
  return { columns, postDateIndex: postDateIndex !== null && postDateIndex >= 0 ? postDateIndex : null, descriptionX };
}

const AMOUNT_ROLES = new Set<ColumnRole>(["withdrawal", "deposit", "amount", "balance"]);

/** The amount column a token sits under (amounts are right-aligned, headings often centred). */
function columnFor(layout: TableLayout, x0: number, x1: number): Column | null {
  let best: { column: Column; distance: number } | null = null;
  const centre = (x0 + x1) / 2;
  for (const column of layout.columns) {
    if (!AMOUNT_ROLES.has(column.role)) continue;
    const overlap = Math.min(x1, column.x1) - Math.max(x0, column.x0);
    const distance = overlap > 0 ? 0 : Math.min(Math.abs(x1 - column.x1), Math.abs(centre - (column.x0 + column.x1) / 2), Math.abs(x0 - column.x0));
    if (!best || distance < best.distance) best = { column, distance };
  }
  return best && best.distance <= 70 ? best.column : null;
}

type RowAmounts = Partial<Record<"withdrawal" | "deposit" | "amount" | "balance", AmountToken>> & { conflict: boolean; spans: Array<[number, number]> };

function rowAmounts(layout: TableLayout, line: PositionedLine): RowAmounts {
  const out: RowAmounts = { conflict: false, spans: [] };
  for (const token of findAmounts(line.text)) {
    const { x0, x1 } = spanX(line, token.start, token.end);
    if (x0 < layout.descriptionX - 2) continue;
    const column = columnFor(layout, x0, x1);
    if (!column || column.role === "date" || column.role === "postDate" || column.role === "description") continue;
    const role = column.role as "withdrawal" | "deposit" | "amount" | "balance";
    if (out[role]) out.conflict = true;
    out[role] = token;
    out.spans.push([token.start, token.end]);
  }
  return out;
}

export type TableRead = {
  lines: StatementPdfLine[];
  /** Lines the table used (heading, rows, its balance and total rows). */
  consumed: Set<PositionedLine>;
  opening?: ReadValue<number>;
  closing?: ReadValue<number>;
  depositsTotal?: ReadValue<number>;
  withdrawalsTotal?: ReadValue<number>;
  /** Dates in the table could not be given a year (no statement period). */
  undated: number;
  notes: string[];
};

type Draft = {
  date: string | null;
  description: string[];
  amounts: RowAmounts | null;
  lines: PositionedLine[];
};

const TOTAL_ROW = /^(?:totals?|closing totals|totaux|total des operations|sous-total|subtotal)\b/;

/** An undated row about the account rather than a transaction ("Available balance", "Credit limit"). */
const NOT_A_TRANSACTION = /\b(?:balance|solde|available|disponible|totals?|subtotal|limit|limite|minimum payment|paiement minimum)\b/;

/** Whether a row's text is only a balance label, perhaps with "on" and a date ("Opening balance on Nov 1"). */
function labelOnly(description: string): boolean {
  let rest = foldText(description);
  for (const hit of labelsOn({ text: rest })) rest = `${rest.slice(0, hit.start)}${" ".repeat(hit.end - hit.start)}${rest.slice(hit.end)}`;
  const words = rest.replace(/[^a-z0-9' ]+/g, " ").split(/\s+/).filter((word) => word && !/^(?:on|at|as of|au|le|du|de|the|for)$/.test(word));
  return words.length <= 2;
}

/**
 * Every transaction row of the statement's tables. `context` gives row dates
 * their year; `kind` sets the sign convention (a card's plain amount is a
 * purchase).
 */
export function readTransactions(lines: readonly PositionedLine[], kind: StatementKind, context: YearContext): TableRead {
  const consumed = new Set<PositionedLine>();
  const notes: string[] = [];
  const drafts: Draft[] = [];
  const result: TableRead = { lines: [], consumed, undated: 0, notes };
  let layout: TableLayout | null = null;
  let current: Draft | null = null;
  let pending: { text: string; line: PositionedLine }[] = [];
  let lastDate: string | null = null;
  let previous: PositionedLine | null = null;
  let sawRow = false;
  const dayFirst = numericOrder(lines.map((line) => line.text)) === "day-first";

  const complete = (draft: Draft) => {
    drafts.push(draft);
    current = null;
  };
  const flushPending = () => {
    const last = drafts[drafts.length - 1];
    if (last && pending.length) {
      for (const entry of pending.slice(0, 3)) {
        last.description.push(entry.text);
        last.lines.push(entry.line);
      }
    }
    pending = [];
  };
  const closeTable = () => {
    if (current) notes.push(`A row on page ${current.lines[0].page} had a date but no amount and was left out.`);
    current = null;
    flushPending();
    layout = null;
  };

  for (const line of lines) {
    const header = tableHeader(line);
    if (header) {
      if (current || pending.length) flushPending();
      current = null;
      layout = header;
      consumed.add(line);
      previous = line;
      continue;
    }
    if (!layout) continue;
    const table: TableLayout = layout;
    const labels = labelsOn(line);
    const labelled = labelledAmounts(line, labels);
    const labelKinds = new Set<LabelKind>(labels.map((hit) => hit.kind));
    const folded = foldText(line.text.replace(/\t/g, " ")).trim();
    const amounts = rowAmounts(table, line);

    const dates: DateToken[] = leadingDates(line.text).filter((token) => spanX(line, token.start, token.end).x0 < table.descriptionX - 2);
    const dateToken = dates.length > 1 && table.postDateIndex !== null ? dates[Math.min(table.postDateIndex, dates.length - 1)] : dates[0];
    const hasAmount = Boolean(amounts.withdrawal || amounts.deposit || amounts.amount);
    const cut = [...(dates.length ? [[dates[0].start, dates[dates.length - 1].end] as [number, number]] : []), ...amounts.spans].sort((a, b) => a[0] - b[0]);
    let description = "";
    let at = 0;
    for (const [start, end] of cut) {
      description += ` ${line.text.slice(at, start)}`;
      at = Math.max(at, end);
    }
    description = `${description} ${line.text.slice(at)}`.replace(/\s+/g, " ").trim();
    const near = previous !== null && previous.page === line.page && previous.y - line.y <= Math.max(previous.h, line.h) * 2.6;
    // A label is the whole row ("Opening balance", "Balance forward on Nov 1"), not part of a description ("New Balance Athletics").
    const labelIsRow = labels.length > 0 && labelOnly(description);

    // Balance and total rows printed inside the table.
    if (labelKinds.has("carry") && labelIsRow) {
      consumed.add(line);
      previous = line;
      continue;
    }
    if ((labelKinds.has("opening") || labelKinds.has("closing")) && (labelIsRow || !hasAmount)) {
      consumed.add(line);
      const kindHit = labelKinds.has("closing") ? "closing" : "opening";
      const token = amounts.balance ?? labelled.find((hit) => hit.kind === kindHit)?.token ?? amounts.amount ?? null;
      if (token) {
        const value: ReadValue<number> = { value: balanceFromToken(token, kind), text: displayLine(line), page: line.page, confidence: 0.9 };
        if (kindHit === "opening" && !sawRow && !result.opening) result.opening = value;
        if (kindHit === "closing") result.closing = value;
      }
      if (kindHit === "closing") closeTable();
      else previous = line;
      continue;
    }
    if (!dateToken && (TOTAL_ROW.test(folded) || labelKinds.has("deposits") || labelKinds.has("withdrawals"))) {
      consumed.add(line);
      const source = displayLine(line);
      const withdrawal = amounts.withdrawal ?? labelled.find((hit) => hit.kind === "withdrawals")?.token;
      const deposit = amounts.deposit ?? labelled.find((hit) => hit.kind === "deposits")?.token;
      if (withdrawal) result.withdrawalsTotal = { value: withdrawal.cents, text: source, page: line.page, confidence: 0.85 };
      if (deposit) result.depositsTotal = { value: deposit.cents, text: source, page: line.page, confidence: 0.85 };
      previous = line;
      continue;
    }

    if (dateToken) {
      const date = resolveDate(dateToken, context, dayFirst);
      if (!date) result.undated += 1;
      flushPending();
      if (current) notes.push(`A row on page ${(current as Draft).lines[0].page} had a date but no amount and was left out.`);
      const draft: Draft = { date, description: description ? [description] : [], amounts: hasAmount ? amounts : null, lines: [line] };
      if (hasAmount) complete(draft);
      else current = draft;
      if (date) lastDate = date;
      sawRow = true;
      consumed.add(line);
      previous = line;
      continue;
    }
    if (hasAmount && NOT_A_TRANSACTION.test(foldText(description))) {
      closeTable();
      continue;
    }
    if (hasAmount) {
      sawRow = true;
      consumed.add(line);
      const open = current as Draft | null;
      if (open) {
        if (description) open.description.push(description);
        open.amounts = amounts;
        open.lines.push(line);
        complete(open);
      } else if (description) {
        flushPending();
        complete({ date: lastDate, description: [description], amounts, lines: [line] });
      } else {
        const texts = pending.map((entry) => entry.text);
        const owners = pending.map((entry) => entry.line);
        pending = [];
        complete({ date: lastDate, description: texts, amounts, lines: [...owners, line] });
      }
      if (!lastDate) result.undated += 1;
      previous = line;
      continue;
    }
    // Text only: more description, if it sits in the description column just under the last row.
    const x0 = line.cells[0]?.x0 ?? 0;
    if (description && near && x0 >= table.descriptionX - 15) {
      consumed.add(line);
      const open = current as Draft | null;
      if (open) {
        open.description.push(description);
        open.lines.push(line);
      } else pending.push({ text: description, line });
      previous = line;
      continue;
    }
    closeTable();
  }
  closeTable();

  // Single amount column: a bank that marks deposits "CR" prints withdrawals plain.
  const singleTokens = drafts.map((draft) => draft.amounts?.amount).filter((token): token is AmountToken => Boolean(token));
  const plainIsDebit = kind === "card" || (singleTokens.some((token) => token.marker === "cr") && !singleTokens.some((token) => isNegativeMarker(token.marker)));

  for (const draft of drafts) {
    const amounts = draft.amounts;
    if (!amounts || !draft.date) continue;
    let amountCents: number;
    let confidence = amounts.conflict ? 0.5 : 0.8;
    if (amounts.withdrawal && amounts.deposit) {
      amountCents = amounts.deposit.cents - amounts.withdrawal.cents;
      confidence = 0.4;
    } else if (amounts.withdrawal) {
      amountCents = isNegativeMarker(amounts.withdrawal.marker) ? amounts.withdrawal.cents : -amounts.withdrawal.cents;
    } else if (amounts.deposit) {
      amountCents = isNegativeMarker(amounts.deposit.marker) ? -amounts.deposit.cents : amounts.deposit.cents;
    } else if (amounts.amount) {
      const token = amounts.amount;
      const credit = token.marker === "cr";
      const negative = isNegativeMarker(token.marker);
      if (kind === "card") amountCents = credit || negative ? token.cents : -token.cents;
      else amountCents = negative ? -token.cents : credit ? token.cents : plainIsDebit ? -token.cents : token.cents;
    } else continue;
    if (amountCents === 0) continue;
    const description = draft.description.join(" ").replace(/\s+/g, " ").trim() || "Bank transaction";
    result.lines.push({
      date: draft.date,
      description: description.slice(0, 300),
      amountCents,
      ...(amounts.balance ? { balanceCents: balanceFromToken(amounts.balance, kind) } : {}),
      text: draft.lines.map(displayLine).join(" / ").slice(0, 400),
      page: draft.lines[0].page,
      confidence,
    });
  }
  checkRunningBalances(result, notes);
  return result;
}

/**
 * Lines checked against the printed running balance: a group of lines that
 * ends at a printed balance must change the balance by their sum. A single
 * line whose change is exactly its amount the other way round was placed in
 * the wrong column, and is flipped (said in the notes).
 */
function checkRunningBalances(result: TableRead, notes: string[]) {
  let balance = result.opening?.value;
  let group: StatementPdfLine[] = [];
  const flipped: StatementPdfLine[] = [];
  for (const line of result.lines) {
    group.push(line);
    if (line.balanceCents === undefined) continue;
    if (balance !== undefined) {
      const change = line.balanceCents - balance;
      const sum = group.reduce((total, entry) => total + entry.amountCents, 0);
      if (change === sum) for (const entry of group) entry.confidence = Math.max(entry.confidence, 0.95);
      else if (group.length === 1 && change === -line.amountCents) {
        line.amountCents = -line.amountCents;
        line.confidence = 0.85;
        flipped.push(line);
      } else for (const entry of group) entry.confidence = Math.min(entry.confidence, 0.45);
    }
    balance = line.balanceCents;
    group = [];
  }
  if (flipped.length === 1) notes.push(`The ${flipped[0].description} line on page ${flipped[0].page} was read as ${flipped[0].amountCents < 0 ? "money out" : "money in"} from its running balance.`);
  else if (flipped.length > 1) notes.push(`${flipped.length} lines were read as money in or out from their running balance rather than their column.`);
}
