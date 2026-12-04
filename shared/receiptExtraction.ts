/**
 * Reading a receipt or bill: vendor, date, invoice number, currency,
 * subtotal, GST, HST, PST and total from its text, each with a confidence.
 *
 * Text comes from (in this order of trust) the workspace's Paperless-ngx OCR,
 * a PDF's own text layer, the body of a forwarded email, or plain text. This
 * reader is rules only and works offline; an optional AI reading (off unless
 * a workspace turns it on, text only, never the file) is merged in as one
 * more source. The file name prefill (shared/receiptMatching.ts) is the
 * weakest source.
 *
 * Confidence is 0..1:
 *   0.8+   read clearly (a labelled line, or totals that add up)
 *   0.55+  worth a check
 *   lower  a guess
 * When the subtotal plus taxes equals the total, every amount involved is
 * raised to at least 0.92. Card numbers are masked before anything is read
 * or stored, and are never extracted.
 *
 * Pure TypeScript: no Convex, DOM or Node imports.
 */
import { parseDateOnly } from "./dateOnly";
import { findDates } from "./intake/parse";
import { redact, ALWAYS_REDACT } from "./intake/privacy";
import { parseReceiptFilename } from "./receiptMatching";

export const RECEIPT_SOURCES = ["manual", "paperless", "pdf-text", "email", "text", "ai", "file-name"] as const;
export type ReceiptSource = (typeof RECEIPT_SOURCES)[number];

/** Sources a person's browser (or the local runtime) may submit text for. */
export const TEXT_SOURCES = ["paperless", "pdf-text", "email", "text"] as const;
export type ReceiptTextSource = (typeof TEXT_SOURCES)[number];

export type ExtractedField<T> = { value: T; confidence: number; source: ReceiptSource };

export const RECEIPT_TEXT_FIELDS = ["vendor", "date", "invoiceNumber", "currency"] as const;
export const RECEIPT_AMOUNT_FIELDS = ["subtotalCents", "gstCents", "hstCents", "pstCents", "totalCents"] as const;
export type ReceiptTextField = (typeof RECEIPT_TEXT_FIELDS)[number];
export type ReceiptAmountField = (typeof RECEIPT_AMOUNT_FIELDS)[number];
export type ReceiptFieldKey = ReceiptTextField | ReceiptAmountField;

export type ReceiptFields = { [K in ReceiptTextField]?: ExtractedField<string> } & { [K in ReceiptAmountField]?: ExtractedField<number> };

/** Plain values, as a person confirms or corrects them. */
export type ReceiptValues = { [K in ReceiptTextField]?: string } & { [K in ReceiptAmountField]?: number };

export type ReceiptReading = {
  fields: ReceiptFields;
  /** The total already includes the taxes listed ("GST included"). */
  taxIncluded: boolean;
  /** Subtotal plus taxes equals the total. */
  balanced: boolean;
  notes: string[];
};

export const RECEIPT_FIELD_LABELS: Record<ReceiptFieldKey, string> = {
  vendor: "Vendor",
  date: "Date",
  invoiceNumber: "Invoice or receipt number",
  currency: "Currency",
  subtotalCents: "Subtotal",
  gstCents: "GST",
  hstCents: "HST",
  pstCents: "PST",
  totalCents: "Total",
};

/** Longest text kept or read: a receipt is short; anything longer is a statement or a book. */
export const MAX_RECEIPT_TEXT = 20_000;

export type ConfidenceLevel = "high" | "medium" | "low";
export function confidenceLevel(confidence: number): ConfidenceLevel {
  return confidence >= 0.8 ? "high" : confidence >= 0.55 ? "medium" : "low";
}

const clamp = (value: number) => Math.max(0, Math.min(1, Math.round(value * 100) / 100));

/** Masks card, account and SIN numbers and trims the text to the size a receipt needs. */
export function prepareReceiptText(raw: string): string {
  const text = String(raw ?? "").replace(/\r\n?/g, "\n").replace(/ /g, " ").slice(0, MAX_RECEIPT_TEXT);
  return redact(text, ALWAYS_REDACT).text;
}

/* ---------------------------------------------------------------- money */

type Money = { cents: number; index: number; text: string };

/**
 * Money on one line: "12.34", "$1,234.56", "CA$ 12.34", "-3.00", "12,34 $"
 * (French) and "$12" (whole dollars only with a $ sign). Percentages,
 * quantities without cents and long digit runs are not money.
 */
export function moneyOnLine(line: string): Money[] {
  const out: Money[] = [];
  const pattern = /(?<![\w.,])(-|\()?\s?(?:(?:CA|C|US|CDN|CAD|USD)\s?)?(\$)?\s?(\d{1,3}(?:[, ]\d{3})+|\d{1,7})(?:([.,])(\d{2}))?(?!\d)(?!\s?%)(?![.,]\d)/gi;
  for (const match of line.matchAll(pattern)) {
    const [whole, negative, dollar, integer, separator, decimals] = match;
    if (decimals === undefined && !dollar) continue;
    // "1,234" read as thousands, not as 1 dollar 23; "12,34" (two decimals) is French.
    if (separator === "," && /[, ]\d{3}/.test(integer) && !integer.includes(" ")) continue;
    const units = Number(integer.replace(/[, ]/g, ""));
    if (!Number.isFinite(units)) continue;
    const cents = units * 100 + Number(decimals ?? 0);
    if (cents > 10_000_000_000) continue;
    out.push({ cents: negative ? -cents : cents, index: match.index ?? 0, text: whole.trim() });
  }
  return out;
}

function lastMoney(line: string): Money | undefined {
  const found = moneyOnLine(line).filter((money) => money.cents >= 0);
  return found[found.length - 1];
}

/* ---------------------------------------------------------------- lines */

const SUBTOTAL = /\b(?:sub[\s-]?total|sous[\s-]?total|total\s+before\s+tax(?:es)?|net\s+amount|amount\s+before\s+tax(?:es)?|pre-?tax\s+total)\b/i;
const TOTAL_LABELS: Array<{ re: RegExp; rank: number }> = [
  { re: /\b(?:grand\s+total|invoice\s+total|total\s+(?:due|amount|payable|cad|usd|\(cad\)|\(usd\))|amount\s+due|balance\s+due|total\s+à\s+payer|montant\s+total)\b/i, rank: 3 },
  { re: /\btotal\b/i, rank: 2 },
  { re: /\b(?:amount\s+paid|total\s+paid|paid|amount|montant)\b/i, rank: 1 },
];
const NOT_TOTAL = /\b(?:sub[\s-]?total|sous[\s-]?total|total\s+(?:tax|taxes|gst|hst|pst|savings|saved|discount|items?|qty|quantity|units?|before)|tax\s+total|you\s+saved|tip|gratuity|change|points)\b/i;
const INCLUDED = /\b(?:incl(?:\.|udes|uded|uding)?|inclus(?:e|es)?|comprise?s?)\b[^\n]*?\b(?:gst|hst|pst|qst|tps|tvq|tvh|tax(?:es)?)\b|\b(?:gst|hst|pst|tax(?:es)?)\s+(?:incl(?:\.|uded)?|inclus(?:e|es)?)\b|\bprices?\s+include\b/i;
const HST_LINE = /(?<!\/)\b(?:hst|tvh)\b/i;
const GST_LINE = /\b(?:gst|tps)\b/i;
const PST_LINE = /\b(?:pst|qst|tvq|rst|provincial\s+sales\s+tax|bc\s+sales\s+tax)\b/i;
const GENERIC_TAX = /\b(?:tax|taxes|sales\s+tax)\b/i;
const REGISTRATION = /\b(?:reg(?:istration)?\.?|registered|#|no\.?|number|bn)\s*[:#]?\s*\d{5,}|\bRT\s?\d{4}\b|\b\d{9}\s?RT\b/i;

function rateOnLine(line: string): number | undefined {
  const match = /(\d{1,2}(?:[.,]\d{1,3})?)\s?%/.exec(line);
  return match ? Number(match[1].replace(",", ".")) : undefined;
}

type TaxKind = "gst" | "hst" | "pst";

/** The tax a line names, by label first and then by its rate. */
function taxKindOf(line: string): TaxKind | undefined {
  const rate = rateOnLine(line);
  if (/\bgst\s*\/\s*hst\b|\btps\s*\/\s*tvh\b/i.test(line)) return rate !== undefined && rate >= 12 ? "hst" : "gst";
  if (HST_LINE.test(line)) return "hst";
  if (PST_LINE.test(line)) return "pst";
  if (GST_LINE.test(line)) return "gst";
  return undefined;
}

/** A generic "Tax" line: named by its rate, or by how it compares with the subtotal. */
function genericTaxKind(line: string, amount: number, subtotal: number | undefined): TaxKind | undefined {
  const rate = rateOnLine(line) ?? (subtotal && subtotal > 0 ? Math.round((amount / subtotal) * 1000) / 10 : undefined);
  if (rate === undefined) return undefined;
  const near = (target: number) => Math.abs(rate - target) <= 0.15;
  if (near(5)) return "gst";
  if (near(13) || near(15) || near(14)) return "hst";
  if (near(7) || near(6) || near(9.975) || near(10)) return "pst";
  return undefined;
}

/* ---------------------------------------------------------------- dates */

type DateHit = { iso: string; confidence: number };

/** "10/12/26" and "10-12-2026": read month first (North American tills) at low confidence. */
function ambiguousNumericDate(line: string): DateHit | undefined {
  const match = /(?<![\d/.-])(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?![\d/.-])/.exec(line);
  if (!match) return undefined;
  const first = Number(match[1]);
  const second = Number(match[2]);
  const year = match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3]);
  const [month, day, confidence] = first > 12 ? [second, first, 0.6] : second > 12 ? [first, second, 0.6] : [first, second, 0.4];
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1990 || year > 2100) return undefined;
  const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const check = new Date(`${iso}T00:00:00Z`);
  if (!Number.isFinite(check.getTime()) || check.toISOString().slice(0, 10) !== iso) return undefined;
  return { iso, confidence: match[3].length === 2 ? confidence - 0.1 : confidence };
}

function dateOnLine(line: string): DateHit | undefined {
  const found = findDates(line)[0];
  if (found && found.precision === "day") return { iso: found.iso, confidence: 1 };
  return ambiguousNumericDate(line);
}

/* --------------------------------------------------------------- vendor */

const VENDOR_LABEL = /^\s*(?:vendor|merchant|supplier|sold\s+by|billed?\s+by|from|payee|company|store|business(?:\s+name)?|seller|issued\s+by)\s*:\s*(.{2,120})$/i;
const NOT_VENDOR = /\b(?:receipt|invoice|facture|reçu|tax\s+invoice|statement|order\s+confirmation|welcome|thank|merci|cashier|server|table|terminal|trans(?:action)?|auth|approval|approved|customer\s+copy|merchant\s+copy|date|time|tel|phone|fax|www\.|https?:|gst|hst|pst|qty|subject|to:|sent:|forwarded|page\s+\d)\b|@|\d{3}[-. ]\d{3}[-. ]\d{4}/i;
const ADDRESS = /^\s*\d+[\w-]*\s+[\w .'-]+\b(?:st|street|ave|avenue|rd|road|blvd|boulevard|way|dr|drive|hwy|highway|cres|crescent|pl|place|lane|ln|ct|court)\b|\b[A-Z]\d[A-Z]\s?\d[A-Z]\d\b|^\s*(?:unit|suite|ste)\b/i;

// "Terms: Net 30", "Invoice #: 118": a label and its value, never a letterhead.
const LABELLED_LINE = /^\s*[A-Za-zÀ-ÿ][\wÀ-ÿ .#/'-]{0,30}:\s*\S/;

/**
 * The organization's name, when this line of the top of a bill is its
 * letterhead. A PDF's text layer often runs the name and the address
 * together ("Northshore Plumbing Co. 12 Lonsdale Ave, ... V7M 2E4"): the
 * name is then what comes before the street number.
 */
function letterheadName(line: string): string | undefined {
  if (!/[A-Za-zÀ-ÿ]{3}/.test(line) || LABELLED_LINE.test(line) || NOT_VENDOR.test(line) || moneyOnLine(line).length) return undefined;
  if (!ADDRESS.test(line)) return line.length <= 60 ? line : undefined;
  const lead = /^(.{3,60}?)\s+\d+[A-Za-z-]?\s+[A-Za-zÀ-ÿ]/.exec(line)?.[1];
  if (!lead || ADDRESS.test(lead) || !/[A-Za-zÀ-ÿ]{3}/.test(lead)) return undefined;
  return lead;
}

function cleanVendor(raw: string): string | undefined {
  let value = raw
    .replace(/<[^>]*>/g, " ")
    .replace(/["“”]/g, "")
    .replace(/\b(?:no-?reply|do-?not-?reply|receipts?|billing|invoices?|notifications?)\b/gi, " ")
    .replace(/[|*=_~]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[-–—:,.\s]+|[-–—:,\s]+$/g, "");
  if (value.length > 80) value = value.slice(0, 80).trim();
  if (value.replace(/[^A-Za-zÀ-ÿ]/g, "").length < 2) return undefined;
  if (value === value.toUpperCase() && /[A-Z]{4}/.test(value)) {
    value = value.toLowerCase().replace(/\b([a-zà-ÿ])([a-zà-ÿ']*)/g, (_, first: string, rest: string) => first.toUpperCase() + rest);
  }
  return value;
}

/* --------------------------------------------------------------- reader */

type Candidate = { cents: number; confidence: number; line: number };

/**
 * Read one receipt's text. `fileName` adds the weakest prefill (date and
 * merchant from a name like `2026-10-12_Coastal-Hydro_161.38.pdf`).
 */
export function readReceiptText(raw: string, options: { source?: ReceiptSource; fileName?: string } = {}): ReceiptReading {
  const source = options.source ?? "text";
  const text = prepareReceiptText(raw);
  const lines = text.split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
  const fields: ReceiptFields = {};
  const notes: string[] = [];
  const set = <K extends ReceiptFieldKey>(key: K, value: K extends ReceiptAmountField ? number : string, confidence: number) => {
    const current = fields[key];
    if (current && current.confidence >= confidence) return;
    (fields as Record<string, ExtractedField<string | number>>)[key] = { value, confidence: clamp(confidence), source };
  };

  let taxIncluded = false;
  let subtotal: Candidate | undefined;
  const totals: Array<Candidate & { rank: number }> = [];
  const taxes: Record<TaxKind, Candidate[]> = { gst: [], hst: [], pst: [] };
  const genericTaxes: Array<{ cents: number; line: number; text: string }> = [];

  lines.forEach((line, index) => {
    if (INCLUDED.test(line)) {
      taxIncluded = true;
      const kind = taxKindOf(line) ?? "gst";
      const money = lastMoney(line);
      if (money && money.cents > 0 && !REGISTRATION.test(line.replace(money.text, ""))) taxes[kind].push({ cents: money.cents, confidence: 0.8, line: index });
      return;
    }
    const money = lastMoney(line);
    if (!money) return;
    if (SUBTOTAL.test(line)) {
      if (!subtotal) subtotal = { cents: money.cents, confidence: 0.85, line: index };
      return;
    }
    const kind = taxKindOf(line);
    if (kind) {
      // "GST Reg # 123456789 RT0001" carries no amount with cents, so it never gets here.
      taxes[kind].push({ cents: money.cents, confidence: 0.85, line: index });
      return;
    }
    if (!NOT_TOTAL.test(line)) {
      const label = TOTAL_LABELS.find((candidate) => candidate.re.test(line));
      if (label) {
        totals.push({ cents: money.cents, confidence: label.rank === 3 ? 0.85 : label.rank === 2 ? 0.8 : 0.55, line: index, rank: label.rank });
        return;
      }
    }
    if (GENERIC_TAX.test(line) && !/\b(?:before|excl|excluding|pre)\b/i.test(line)) genericTaxes.push({ cents: money.cents, line: index, text: line });
  });

  if (subtotal) set("subtotalCents", subtotal.cents, subtotal.confidence);
  for (const tax of genericTaxes) {
    const kind = genericTaxKind(tax.text, tax.cents, subtotal?.cents);
    if (kind && !taxes[kind].length) taxes[kind].push({ cents: tax.cents, confidence: 0.6, line: tax.line });
  }
  const taxKeys: Record<TaxKind, ReceiptAmountField> = { gst: "gstCents", hst: "hstCents", pst: "pstCents" };
  for (const kind of ["gst", "hst", "pst"] as const) {
    // A receipt repeats a tax in its summary; the same amount twice is one tax. Different amounts on several lines add up (per-item tax lines are rare; summary lines are the norm).
    const amounts = [...new Set(taxes[kind].map((tax) => tax.cents))];
    if (!amounts.length) continue;
    const confidence = Math.min(...taxes[kind].map((tax) => tax.confidence)) - (amounts.length > 1 ? 0.25 : 0);
    set(taxKeys[kind], amounts.length > 1 ? Math.max(...amounts) : amounts[0], confidence);
  }

  if (totals.length) {
    const bestRank = Math.max(...totals.map((candidate) => candidate.rank));
    const ranked = totals.filter((candidate) => candidate.rank === bestRank);
    // The largest of the best-labelled lines: a later "Total" after a discount line is smaller, but a tip makes a later one larger; prefer what balances.
    const taxSum = (fields.gstCents?.value ?? 0) + (fields.hstCents?.value ?? 0) + (fields.pstCents?.value ?? 0);
    const balancing = subtotal ? ranked.find((candidate) => Math.abs(subtotal!.cents + taxSum - candidate.cents) <= 1) : undefined;
    const chosen = balancing ?? ranked.reduce((best, candidate) => (candidate.cents > best.cents ? candidate : best));
    set("totalCents", chosen.cents, chosen.confidence - (ranked.length > 1 && !balancing && new Set(ranked.map((candidate) => candidate.cents)).size > 1 ? 0.15 : 0));
  }

  // Do the amounts add up?
  const taxSum = (fields.gstCents?.value ?? 0) + (fields.hstCents?.value ?? 0) + (fields.pstCents?.value ?? 0);
  const hasTax = Boolean(fields.gstCents || fields.hstCents || fields.pstCents);
  let balanced = false;
  if (fields.subtotalCents && fields.totalCents) {
    if (fieldsBalance(fields, taxIncluded)) {
      balanced = true;
      for (const key of ["subtotalCents", "gstCents", "hstCents", "pstCents", "totalCents"] as const) {
        const field = fields[key];
        if (field) field.confidence = Math.max(field.confidence, 0.92);
      }
    } else {
      notes.push("The subtotal and taxes don't add up to the total. Check the amounts.");
      if (fields.totalCents) fields.totalCents.confidence = Math.min(fields.totalCents.confidence, 0.7);
    }
  } else if (fields.totalCents && hasTax && !fields.subtotalCents) {
    if (taxSum < fields.totalCents.value) set("subtotalCents", fields.totalCents.value - taxSum, 0.6);
    if (taxIncluded) notes.push("Taxes are included in the total; the subtotal is the total less those taxes.");
  } else if (!fields.totalCents && fields.subtotalCents && hasTax && !taxIncluded) {
    set("totalCents", fields.subtotalCents.value + taxSum, 0.55);
    notes.push("No total line was found; the total is the subtotal plus taxes.");
  } else if (!fields.totalCents) {
    const all = lines.flatMap((line) => moneyOnLine(line)).filter((money) => money.cents > 0);
    if (all.length) {
      set("totalCents", Math.max(...all.map((money) => money.cents)), 0.3);
      notes.push("No total line was found; the largest amount is a guess.");
    }
  }

  // Currency: stated, or Canadian because a Canadian tax is charged.
  const joined = lines.join("\n");
  if (/\bUSD\b|\bUS\s?\$|\bU\.S\.\s*dollars?\b/i.test(joined)) set("currency", "USD", 0.85);
  else if (/\bCAD\b|\bCDN\b|\bC\s?\$|\bCA\$|\bcanadian\s+dollars?\b/i.test(joined)) set("currency", "CAD", 0.85);
  else if (/€|\bEUR\b/.test(joined)) set("currency", "EUR", 0.8);
  else if (/£|\bGBP\b/.test(joined)) set("currency", "GBP", 0.8);
  else if (hasTax) set("currency", "CAD", 0.7);

  // Date: a labelled line first (not a due date), then the first date near the top.
  for (const [index, line] of lines.entries()) {
    if (/\bdue\b|\bexpir|\bvalid\s+(?:until|thru|through)\b|\bpaid\s+through\b|\bmember\s+since\b/i.test(line)) continue;
    const hit = dateOnLine(line);
    if (!hit) continue;
    const labelled = /\b(?:date|dated|issued|purchased?|transaction|invoice\s+date|sale|le)\b/i.test(line);
    const base = labelled ? 0.85 : index < 15 ? 0.7 : 0.5;
    set("date", hit.iso, base * hit.confidence);
    if (labelled && hit.confidence === 1) break;
  }

  // Invoice or receipt number.
  for (const line of lines) {
    const match = /\b(invoice|inv|bill|facture|receipt|order|transaction|trans|txn|ref(?:erence)?|folio|confirmation)\s*(?:#|no\.?|number|num|n°|id)?\s*[:#.]?\s*#?\s*([A-Z0-9][A-Z0-9/-]{2,30})\b/i.exec(line);
    if (!match) continue;
    const value = match[2];
    if (!/\d/.test(value) || findDates(value).length || /^(?:date|total|amount)$/i.test(value)) continue;
    // "Invoice 12" without a number sign or label word is too loose to trust much.
    const labelled = /#|\bno\.?\b|\bnumber\b|\bnum\b|n°|:/i.test(line.slice(match.index, match.index + match[0].length));
    const strong = /^(?:invoice|inv|bill|facture)$/i.test(match[1]);
    set("invoiceNumber", value.toUpperCase(), (strong ? 0.8 : 0.6) - (labelled ? 0 : 0.2));
    if (strong && labelled) break;
  }

  // Vendor: a labelled line, then the letterhead (first plain name line).
  for (const line of lines.slice(0, 60)) {
    const match = VENDOR_LABEL.exec(line);
    if (!match) continue;
    const vendor = cleanVendor(match[1]);
    if (vendor) {
      set("vendor", vendor, 0.75);
      break;
    }
  }
  if (!fields.vendor) {
    const letterhead = lines.slice(0, 6).map(letterheadName).find((name): name is string => Boolean(name));
    const vendor = letterhead ? cleanVendor(letterhead) : undefined;
    if (vendor) set("vendor", vendor, 0.55);
  }

  if (options.fileName) mergeInto(fields, fileNameFields(options.fileName));
  return { fields, taxIncluded, balanced, notes };
}

/** The file name's date, merchant and amount as the weakest source. */
export function fileNameFields(fileName: string): ReceiptFields {
  const prefill = /\.eml$/i.test(fileName) ? {} : parseReceiptFilename(fileName);
  const fields: ReceiptFields = {};
  if (prefill.merchant) fields.vendor = { value: prefill.merchant, confidence: 0.4, source: "file-name" };
  if (prefill.date) fields.date = { value: prefill.date, confidence: 0.5, source: "file-name" };
  if (prefill.amountCents) fields.totalCents = { value: prefill.amountCents, confidence: 0.45, source: "file-name" };
  return fields;
}

const SOURCE_RANK: Record<ReceiptSource, number> = { manual: 0, paperless: 1, "pdf-text": 2, email: 3, text: 4, ai: 5, "file-name": 6 };

function mergeInto(target: ReceiptFields, layer: ReceiptFields) {
  for (const key of [...RECEIPT_TEXT_FIELDS, ...RECEIPT_AMOUNT_FIELDS] as const) {
    const next = layer[key];
    if (!next) continue;
    const current = target[key];
    const better = !current
      || next.source === "manual"
      || (current.source !== "manual" && (next.confidence > current.confidence || (next.confidence === current.confidence && SOURCE_RANK[next.source] < SOURCE_RANK[current.source])));
    if (better) (target as Record<string, ExtractedField<string | number>>)[key] = { ...next };
  }
}

/** Field by field, the most confident reading wins; what a person confirmed always wins. */
export function mergeReceiptFields(...layers: ReceiptFields[]): ReceiptFields {
  const out: ReceiptFields = {};
  for (const layer of layers) mergeInto(out, layer);
  return out;
}

/** Confirmed values as a layer that outranks every reading. */
export function manualFields(values: ReceiptValues): ReceiptFields {
  const fields: ReceiptFields = {};
  for (const key of RECEIPT_TEXT_FIELDS) {
    const value = values[key];
    if (typeof value === "string" && value.trim()) fields[key] = { value: value.trim(), confidence: 1, source: "manual" };
  }
  for (const key of RECEIPT_AMOUNT_FIELDS) {
    const value = values[key];
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) fields[key] = { value, confidence: 1, source: "manual" };
  }
  return fields;
}

/** Whether merged amounts add up (for fields from several sources). */
export function fieldsBalance(fields: ReceiptFields, taxIncluded = false): boolean {
  if (!fields.subtotalCents || !fields.totalCents) return false;
  const taxes = (fields.gstCents?.value ?? 0) + (fields.hstCents?.value ?? 0) + (fields.pstCents?.value ?? 0);
  const difference = fields.totalCents.value - fields.subtotalCents.value;
  return Math.abs(difference - taxes) <= 1 || (taxIncluded && Math.abs(difference) <= 1);
}

/** Plain values of a set of fields. */
export function fieldValues(fields: ReceiptFields): ReceiptValues {
  const out: ReceiptValues = {};
  for (const key of RECEIPT_TEXT_FIELDS) if (fields[key]) out[key] = fields[key]!.value;
  for (const key of RECEIPT_AMOUNT_FIELDS) if (fields[key]) out[key] = fields[key]!.value;
  return out;
}

/** Checks and normalises values a person typed (or a model returned). Throws a plain message. */
export function cleanReceiptValues(input: Partial<Record<ReceiptFieldKey, unknown>>): ReceiptValues {
  const out: ReceiptValues = {};
  const text = (key: ReceiptTextField, max: number) => {
    const value = input[key];
    if (value === undefined || value === null || value === "") return;
    if (typeof value !== "string") throw new Error(`${RECEIPT_FIELD_LABELS[key]} must be text.`);
    const trimmed = value.replace(/\s+/g, " ").trim();
    if (trimmed.length > max) throw new Error(`Keep the ${RECEIPT_FIELD_LABELS[key].toLowerCase()} under ${max} characters.`);
    if (trimmed) out[key] = trimmed;
  };
  text("vendor", 200);
  text("invoiceNumber", 60);
  text("date", 10);
  text("currency", 3);
  if (out.date && !parseDateOnly(out.date)) throw new Error("Enter the date as YYYY-MM-DD.");
  if (out.currency) {
    out.currency = out.currency.toUpperCase();
    if (!/^[A-Z]{3}$/.test(out.currency)) throw new Error("Enter a three-letter currency code, such as CAD or USD.");
  }
  for (const key of RECEIPT_AMOUNT_FIELDS) {
    const value = input[key];
    if (value === undefined || value === null || value === "") continue;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 10_000_000_000) {
      throw new Error(`Enter the ${RECEIPT_FIELD_LABELS[key].toLowerCase()} as an amount of zero or more.`);
    }
    out[key] = value;
  }
  return out;
}

/* ------------------------------------------------------------ AI reading */

/** JSON schema for the optional AI reading (text in, these fields out). */
export const RECEIPT_AI_JSON_SCHEMA = {
  name: "receipt_fields",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["vendor", "date", "invoiceNumber", "currency", "subtotal", "gst", "hst", "pst", "total", "taxIncluded"],
    properties: {
      vendor: { type: ["string", "null"], description: "Business that issued the receipt or bill" },
      date: { type: ["string", "null"], description: "Purchase or invoice date, YYYY-MM-DD" },
      invoiceNumber: { type: ["string", "null"] },
      currency: { type: ["string", "null"], description: "Three-letter code, e.g. CAD" },
      subtotal: { type: ["number", "null"], description: "Amount before taxes, in dollars" },
      gst: { type: ["number", "null"], description: "GST (5% federal) in dollars" },
      hst: { type: ["number", "null"], description: "HST in dollars" },
      pst: { type: ["number", "null"], description: "PST, QST or RST in dollars" },
      total: { type: ["number", "null"], description: "Total paid or owing, in dollars" },
      taxIncluded: { type: "boolean", description: "True when prices already include the taxes" },
    },
  },
} as const;

export function receiptAiMessages(text: string): Array<{ role: "system" | "user"; content: string }> {
  return [
    {
      role: "system",
      content:
        "You read Canadian receipts and vendor bills. Return only the JSON object described. Use null for anything not printed on the receipt; never guess. Amounts are in dollars with cents. GST is the 5% federal tax; HST is the harmonized tax (13% or 15%); PST covers provincial taxes (BC PST, QST, RST). Masked numbers (#### or xxxx) are hidden on purpose; ignore them.",
    },
    { role: "user", content: `Receipt text:\n\n${text}` },
  ];
}

const AI_CONFIDENCE = 0.7;

/** Reads a model's JSON reply into fields (source "ai"), dropping anything malformed. */
export function parseAiReceiptReply(raw: unknown): { fields: ReceiptFields; taxIncluded: boolean } {
  const fields: ReceiptFields = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { fields, taxIncluded: false };
  const record = raw as Record<string, unknown>;
  const text = (key: ReceiptTextField, value: unknown, valid: (value: string) => boolean) => {
    if (typeof value !== "string") return;
    const trimmed = value.replace(/\s+/g, " ").trim().slice(0, 200);
    if (trimmed && valid(trimmed)) fields[key] = { value: trimmed, confidence: AI_CONFIDENCE, source: "ai" };
  };
  text("vendor", record.vendor, () => true);
  text("date", record.date, (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(new Date(`${value}T00:00:00Z`).getTime()));
  text("invoiceNumber", record.invoiceNumber, (value) => value.length <= 60);
  text("currency", typeof record.currency === "string" ? record.currency.toUpperCase() : undefined, (value) => /^[A-Z]{3}$/.test(value));
  const amount = (key: ReceiptAmountField, value: unknown) => {
    const number = typeof value === "number" ? value : typeof value === "string" ? Number(value.replace(/[$,\s]/g, "")) : NaN;
    if (!Number.isFinite(number) || number < 0 || number > 100_000_000) return;
    fields[key] = { value: Math.round(number * 100), confidence: AI_CONFIDENCE, source: "ai" };
  };
  amount("subtotalCents", record.subtotal);
  amount("gstCents", record.gst);
  amount("hstCents", record.hst);
  amount("pstCents", record.pst);
  amount("totalCents", record.total);
  return { fields, taxIncluded: record.taxIncluded === true };
}
