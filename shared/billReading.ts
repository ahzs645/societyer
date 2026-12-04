/**
 * What a vendor bill says beyond a receipt's vendor, date, number and
 * amounts (shared/receiptExtraction.ts): the printed due date and payment
 * terms, the vendor's GST/HST registration number and email address, and
 * the bill's own line items.
 *
 * Read from the text already kept with the reading (a PDF's text layer,
 * Paperless OCR or an email body), on read, so nothing new is stored. Every
 * value is a suggestion: the bill editor shows it and the person keeps or
 * changes it before anything is saved.
 *
 * Line items are kept only when they add up to the subtotal (or, with no
 * taxes, the total), so a stray amount never becomes a line.
 *
 * Pure TypeScript: no Convex, DOM or Node imports.
 */
import { findDates } from "./intake/parse";
import { moneyOnLine } from "./receiptExtraction";

export type BillLineItem = { description: string; amountCents: number };

export type BillDocumentDetails = {
  /** The invoice date when it shares a line with the due date (the receipt reader skips those lines). */
  issueDate?: string;
  /** The printed due date, YYYY-MM-DD. */
  dueDate?: string;
  /** Printed payment terms in days ("Net 30" is 30, "due on receipt" is 0). */
  termsDays?: number;
  /** GST/HST registration number as printed ("123456789 RT0001"). */
  gstNumber?: string;
  /** An email address printed on the bill. */
  email?: string;
  /** The bill's own lines, only when they add up. */
  lineItems?: BillLineItem[];
};

const MAX_LINE_ITEMS = 50;
const DUE = /\b(?:due|payable\s+by|pay\s+by|échéance)\b/i;
const NOT_DUE_DATE = /\b(?:amount|balance|total|past)\s+due\b(?!\s*(?:date|on|by))/i;
const ITEM_STOP = /\b(?:sub[\s-]?total|sous[\s-]?total|total|amount\s+due|balance|gst|hst|pst|qst|tps|tvq|tax|taxes|discount|deposit|paid|payment|credit|previous|tip|gratuity|change|shipping\s+tax|rounding|account|invoice|bill|date|terms|due|page)\b/i;

/** A date in `text`, the first one written out in full. */
function firstDate(text: string): string | undefined {
  return findDates(text).find((match) => match.precision === "day")?.iso;
}

/** The dates on a line, in the order they appear. */
function datesOn(text: string): string[] {
  return findDates(text)
    .filter((match) => match.precision === "day")
    .sort((a, b) => a.index - b.index)
    .map((match) => match.iso);
}

function readDueDate(lines: readonly string[]): string | undefined {
  for (const [index, line] of lines.entries()) {
    const due = DUE.exec(line);
    if (!due || NOT_DUE_DATE.test(line)) continue;
    const after = firstDate(line.slice(due.index));
    if (after) return after;
    // A header row ("Invoice date   Due date") above a row of dates: take the date in the same place.
    const next = lines[index + 1];
    if (!next) continue;
    const dates = datesOn(next);
    if (!dates.length) continue;
    // One label per column: "due date" and "invoice date" each count once.
    const labels = [...line.matchAll(/\b(?:due\s+date|payment\s+due|due|invoice\s+date|bill\s+date|date|dated|issued)\b/gi)].map((label) => label[0]);
    const column = labels.findIndex((label) => /due/i.test(label));
    if (column < 0 || labels.length !== dates.length) continue;
    return dates[column];
  }
  return undefined;
}

/** "Invoice date: 2026-11-20   Due date: 2026-12-20": the date before the due label. */
function readIssueDate(lines: readonly string[]): string | undefined {
  for (const line of lines) {
    const due = DUE.exec(line);
    if (!due) continue;
    const before = line.slice(0, due.index);
    if (!/\b(?:invoice|bill|issue[d]?|statement)?\s*date\b|\bdated\b/i.test(before)) continue;
    const date = firstDate(before);
    if (date) return date;
  }
  return undefined;
}

function readTermsDays(text: string): number | undefined {
  if (/\b(?:due|payable)\s+(?:up)?on\s+receipt\b|\bupon\s+receipt\b|\bdue\s+immediately\b/i.test(text)) return 0;
  const net = /\bnet\s*[-:]?\s*(\d{1,3})\b/i.exec(text);
  if (net) return Number(net[1]);
  const days = /\bterms?\b[^\n]{0,30}?\b(\d{1,3})\s+days\b/i.exec(text) ?? /\b(?:due|payable)\s+(?:with)?in\s+(\d{1,3})\s+days\b/i.exec(text);
  if (days) return Number(days[1]);
  return undefined;
}

/** "123456789 RT0001" (or just the nine digits when that is all that is printed beside a GST/HST label). */
export function readGstNumber(text: string): string | undefined {
  const full = /\b(\d{9})\s?-?\s?RT\s?-?\s?(\d{4})\b/i.exec(text);
  if (full) return `${full[1]} RT${full[2]}`;
  const labelled = /\b(?:gst|hst|tps|tvh|business\s+number|bn)\b[^\n\d]{0,25}(\d{3}\s?\d{3}\s?\d{3})\b/i.exec(text);
  return labelled ? labelled[1].replace(/\s/g, "") : undefined;
}

/** The nine-digit business number in a GST/HST number, for comparing two of them. */
export function businessNumberDigits(value: string | null | undefined): string | undefined {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits.length >= 9 ? digits.slice(0, 9) : undefined;
}

function readEmail(text: string): string | undefined {
  const found = text.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}\b/g) ?? [];
  // Mail the bill was forwarded from (no-reply, notifications) says little about who sent it.
  const useful = found.map((email) => email.toLowerCase()).find((email) => !/^(?:no-?reply|do-?not-?reply|notifications?|mailer-daemon)@/.test(email));
  return useful;
}

function readLineItems(lines: readonly string[], target: number | undefined): BillLineItem[] | undefined {
  if (!target || target <= 0) return undefined;
  const items: BillLineItem[] = [];
  for (const line of lines) {
    if (ITEM_STOP.test(line)) continue;
    const money = moneyOnLine(line).filter((amount) => amount.cents > 0);
    if (!money.length) continue;
    const last = money[money.length - 1];
    const description = line
      .slice(0, money[0].index)
      .replace(/\b\d+(?:\.\d+)?\s*(?:x|@|ea\.?|each)\s*$/i, "")
      .replace(/[\s:.\-–—|$]+$/g, "")
      .trim();
    if (description.replace(/[^A-Za-zÀ-ÿ]/g, "").length < 3) continue;
    items.push({ description: description.slice(0, 200), amountCents: last.cents });
    if (items.length > MAX_LINE_ITEMS) return undefined;
  }
  if (!items.length) return undefined;
  const sum = items.reduce((total, item) => total + item.amountCents, 0);
  return Math.abs(sum - target) <= 1 ? items : undefined;
}

/**
 * Read a bill's text. `amounts` are the subtotal and total already read, so
 * line items are kept only when they add up to one of them.
 */
export function readBillDocument(raw: string, amounts: { subtotalCents?: number; totalCents?: number; hasTax?: boolean } = {}): BillDocumentDetails {
  const text = String(raw ?? "").replace(/\r\n?/g, "\n").slice(0, 20_000);
  const lines = text.split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
  const details: BillDocumentDetails = {};
  const dueDate = readDueDate(lines);
  if (dueDate) details.dueDate = dueDate;
  const issueDate = readIssueDate(lines);
  if (issueDate) details.issueDate = issueDate;
  const termsDays = readTermsDays(text);
  if (termsDays !== undefined && termsDays <= 365) details.termsDays = termsDays;
  const gstNumber = readGstNumber(text);
  if (gstNumber) details.gstNumber = gstNumber;
  const email = readEmail(text);
  if (email) details.email = email;
  const target = amounts.subtotalCents ?? (amounts.hasTax ? undefined : amounts.totalCents);
  const lineItems = readLineItems(lines, target);
  if (lineItems) details.lineItems = lineItems;
  return details;
}
