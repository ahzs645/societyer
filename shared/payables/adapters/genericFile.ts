/**
 * The "any service" adapter: a CSV or JSON file with one row per thing owed.
 * Columns are found by name, so most spreadsheet exports work as they are.
 * A service with no API can always be connected this way.
 */
import { parseCsv } from "../../businessRegisters";
import {
  centsFromDollars,
  cleanText,
  dateOnlyFrom,
  payableItemFingerprint,
  payeeKeyFromName,
  type PayableItem,
  type PayableParseResult,
  type PayableSkippedRow,
  type PayableSourceAdapter,
  type PayableSourceStatus,
} from "../contract";

type Field =
  | "externalId" | "payeeKey" | "payeeName" | "payeeEmail" | "amount" | "amountCents" | "currency" | "description"
  | "group" | "earnedOn" | "status" | "paid" | "paidOn" | "paymentReference" | "paymentGroupId";

/** Accepted column names per field, compared after lower-casing and dropping spaces, dashes and underscores. */
export const GENERIC_FILE_COLUMNS: Record<Field, readonly string[]> = {
  externalId: ["id", "externalid", "itemid", "rowid", "lineid", "articleid", "invoicenumber", "invoiceid", "entryid"],
  payeeKey: ["payeeid", "authorid", "contributorid", "workerid", "vendorid", "personid", "recipientid"],
  payeeName: ["payee", "payeename", "name", "contributor", "author", "recipient", "recipientname", "vendor", "worker", "person"],
  payeeEmail: ["email", "payeeemail", "etransferemail", "recipientemail", "interacemail"],
  amount: ["amount", "total", "amountdue", "payment", "pay", "fee", "amountcad"],
  amountCents: ["amountcents", "totalcents"],
  currency: ["currency"],
  description: ["description", "title", "item", "memo", "article", "articletitle", "details", "notes", "work"],
  group: ["group", "issue", "period", "project", "publication", "category"],
  earnedOn: ["date", "earnedon", "approvedon", "approved", "approvedat", "submitted", "submittedat", "published", "publishedat", "workdate"],
  status: ["status", "paymentstatus", "state"],
  paid: ["paid", "ispaid"],
  paidOn: ["paidon", "paiddate", "paymentdate", "datepaid", "paidat"],
  paymentReference: ["reference", "paymentreference", "bankreference", "interacreference", "confirmation", "confirmationnumber", "referencenumber"],
  paymentGroupId: ["paymentid", "batchid", "paymentbatch", "payoutid"],
};

function columnKey(name: string): string {
  return name.toLowerCase().replace(/[\s_\-().$#]+/g, "");
}

function fieldFor(header: string): Field | null {
  const key = columnKey(header);
  for (const [field, names] of Object.entries(GENERIC_FILE_COLUMNS) as Array<[Field, readonly string[]]>) {
    if (names.includes(key)) return field;
  }
  return null;
}

function statusFrom(status: string, paid: string, paidOn: string | undefined): PayableSourceStatus {
  const text = status.toLowerCase();
  if (/(void|cancel|reject|declin|withdrawn)/.test(text)) return "void";
  if (/\bunpaid\b|not paid|owing|owed|due|pending|approved|open/.test(text)) return paidOn ? "paid" : "owed";
  if (/paid|sent|complete|settled/.test(text)) return "paid";
  if (/^(y|yes|true|1|paid)$/i.test(paid)) return "paid";
  if (paidOn) return "paid";
  return "owed";
}

type RowValues = Partial<Record<Field, string>>;

function itemFromValues(values: RowValues, ref: string, defaultCurrency: string): { item?: PayableItem; skip?: PayableSkippedRow; synthesizedId?: boolean } {
  const payeeName = cleanText(values.payeeName);
  if (!payeeName) return { skip: { ref, reason: "No payee name" } };
  let amountCents: number | null = null;
  if (values.amountCents !== undefined && cleanText(values.amountCents)) {
    const cents = Number(cleanText(values.amountCents));
    amountCents = Number.isSafeInteger(cents) ? cents : null;
  } else {
    amountCents = centsFromDollars(values.amount);
  }
  if (amountCents === null) return { skip: { ref, reason: "No readable amount" } };
  if (amountCents <= 0) return { skip: { ref, reason: "Amount is zero or negative" } };
  const paidOn = dateOnlyFrom(values.paidOn);
  const status = statusFrom(cleanText(values.status), cleanText(values.paid), paidOn);
  const currency = (cleanText(values.currency) || defaultCurrency).toUpperCase();
  const base: PayableItem = {
    externalId: cleanText(values.externalId),
    payeeKey: cleanText(values.payeeKey) || payeeKeyFromName(payeeName),
    payeeName: payeeName.slice(0, 120),
    payeeEmail: cleanText(values.payeeEmail).toLowerCase() || undefined,
    amountCents,
    currency,
    description: cleanText(values.description).slice(0, 500),
    group: cleanText(values.group) || undefined,
    earnedOn: dateOnlyFrom(values.earnedOn),
    status,
    paidOn,
    paymentReference: cleanText(values.paymentReference) || undefined,
    paymentGroupId: cleanText(values.paymentGroupId) || undefined,
  };
  if (base.externalId) return { item: base };
  // No id column: the row's own content is its identity. An edited row then
  // arrives as a new item, which the import summary warns about.
  return { item: { ...base, externalId: `row:${payableItemFingerprint({ ...base, externalId: "", status: "owed", paidOn: undefined, paymentReference: undefined })}` }, synthesizedId: true };
}

function finish(rows: Array<{ values: RowValues; ref: string }>, headersFound: Set<Field>, defaultCurrency = "CAD"): PayableParseResult {
  const items: PayableItem[] = [];
  const skipped: PayableSkippedRow[] = [];
  const warnings: string[] = [];
  const seen = new Map<string, number>();
  let synthesized = 0;
  if (!headersFound.has("payeeName")) warnings.push("No payee column was found. Name it “Payee”, “Name”, “Contributor” or “Author”.");
  if (!headersFound.has("amount") && !headersFound.has("amountCents")) warnings.push("No amount column was found. Name it “Amount”.");
  for (const { values, ref } of rows) {
    const { item, skip, synthesizedId } = itemFromValues(values, ref, defaultCurrency);
    if (skip) { skipped.push(skip); continue; }
    if (!item) continue;
    if (synthesizedId) synthesized += 1;
    const count = (seen.get(item.externalId) ?? 0) + 1;
    seen.set(item.externalId, count);
    // Two identical rows without ids are two separate payments, not one.
    items.push(count > 1 ? { ...item, externalId: `${item.externalId}#${count}` } : item);
  }
  if (synthesized) warnings.push(`${synthesized} row${synthesized === 1 ? " has" : "s have"} no id column, so an edited row will import as a new one. Add an “ID” column if the service has one.`);
  const undated = items.filter((item) => !item.earnedOn && !item.paidOn).length;
  if (undated) warnings.push(`${undated} row${undated === 1 ? " has" : "s have"} no date, so ${undated === 1 ? "it" : "they"} can only be matched by amount and name.`);
  return { items, skipped, warnings };
}

export function parseGenericCsv(text: string): PayableParseResult {
  const table = parseCsv(text.replace(/^﻿/, ""));
  if (table.length < 2) return { items: [], skipped: [], warnings: ["The file has no rows under its header."] };
  const header = table[0].map(fieldFor);
  const found = new Set(header.filter((field): field is Field => field !== null));
  const rows = table.slice(1).map((cells, index) => {
    const values: RowValues = {};
    header.forEach((field, column) => {
      if (field && values[field] === undefined) values[field] = cells[column] ?? "";
    });
    return { values, ref: `Row ${index + 2}` };
  });
  return finish(rows, found);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseGenericJson(text: string): PayableParseResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { items: [], skipped: [], warnings: ["The file isn't valid JSON."] };
  }
  const list = Array.isArray(data) ? data : isRecord(data) && Array.isArray(data.items) ? data.items : null;
  if (!list) return { items: [], skipped: [], warnings: ["Expected a list of rows, or an object with an “items” list."] };
  const found = new Set<Field>();
  const rows = list.map((entry, index) => {
    const values: RowValues = {};
    if (isRecord(entry)) {
      for (const [key, value] of Object.entries(entry)) {
        const field = fieldFor(key);
        if (!field || values[field] !== undefined) continue;
        found.add(field);
        values[field] = typeof value === "number" || typeof value === "boolean" ? String(value) : cleanText(value);
      }
    }
    return { values, ref: `Item ${index + 1}` };
  });
  return finish(rows, found);
}

export const genericFileAdapter: PayableSourceAdapter = {
  id: "generic-file",
  label: "Spreadsheet or JSON file",
  summary: "Any app that can export a list of what's owed: one row per item with a payee and an amount.",
  delivery: ["file"],
  fileHelp: "Export a CSV or JSON list with columns such as ID, Payee, Amount, Date, Status and Reference. Column names are matched for you.",
  accept: ".csv,.json,text/csv,application/json",
  parseFile: (text, fileName) => (/\.json$/i.test(fileName) || /^\s*[[{]/.test(text) ? parseGenericJson(text) : parseGenericCsv(text)),
};
