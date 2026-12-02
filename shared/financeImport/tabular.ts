/**
 * Plain-text table helpers shared by the bank statement and books imports:
 * a bounded CSV reader (quoted fields, embedded newlines, comma / semicolon /
 * tab), money and date parsing that refuses what it can't read, and a short
 * stable hash for idempotency keys.
 *
 * Everything here sees untrusted files, so it is pure, dependency-free and
 * bounded: callers pass the limits, and anything over them throws a plain
 * message instead of grinding through a huge or hostile file.
 */

export type CsvLimits = { maxChars: number; maxRows: number; maxColumns: number };

export const BANK_FILE_LIMITS: CsvLimits = { maxChars: 5_000_000, maxRows: 50_000, maxColumns: 60 };
export const BOOKS_FILE_LIMITS: CsvLimits = { maxChars: 20_000_000, maxRows: 200_000, maxColumns: 80 };
/** Longest single cell kept; longer text is cut (descriptions, memos). */
export const MAX_CELL_CHARS = 1_000;

/** Strip a UTF-8 byte-order mark and normalise line ends. */
export function cleanText(text: string): string {
  return text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
}

/** The delimiter used by most lines of the first few hundred: comma, semicolon or tab. */
export function detectDelimiter(text: string): "," | ";" | "\t" {
  const sample = text.slice(0, 20_000).split("\n").slice(0, 50);
  const score = (delimiter: string) => {
    let total = 0;
    for (const line of sample) {
      let inQuotes = false;
      for (const char of line) {
        if (char === '"') inQuotes = !inQuotes;
        else if (!inQuotes && char === delimiter) total += 1;
      }
    }
    return total;
  };
  const scores: Array<["," | ";" | "\t", number]> = [[",", score(",")], [";", score(";")], ["\t", score("\t")]];
  scores.sort((a, b) => b[1] - a[1]);
  return scores[0][1] > 0 ? scores[0][0] : ",";
}

/**
 * Read CSV text into rows of trimmed cells. Honours double-quoted fields with
 * embedded delimiters, newlines and doubled quotes. Blank lines are dropped.
 */
export function parseCsv(text: string, limits: CsvLimits = BANK_FILE_LIMITS): string[][] {
  if (typeof text !== "string") throw new Error("The file could not be read as text.");
  if (text.length > limits.maxChars) throw new Error(`The file is too large (over ${Math.round(limits.maxChars / 1_000_000)} MB of text). Export a shorter date range.`);
  const source = cleanText(text);
  if (/\u0000/.test(source.slice(0, 4096))) throw new Error("This is not a text file. Choose the CSV export.");
  const delimiter = detectDelimiter(source);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  const pushCell = () => {
    if (row.length >= limits.maxColumns) throw new Error(`A row has more than ${limits.maxColumns} columns. Check that this is the right file.`);
    row.push(cell.length > MAX_CELL_CHARS ? cell.slice(0, MAX_CELL_CHARS).trim() : cell.trim());
    cell = "";
  };
  const pushRow = () => {
    pushCell();
    if (row.some((value) => value !== "")) {
      if (rows.length >= limits.maxRows) throw new Error(`The file has more than ${limits.maxRows.toLocaleString("en-CA")} rows. Export a shorter date range.`);
      rows.push(row);
    }
    row = [];
  };
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (inQuotes) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQuotes = false;
      } else if (cell.length <= MAX_CELL_CHARS) cell += char;
      continue;
    }
    if (char === '"' && cell.trim() === "") {
      cell = "";
      inQuotes = true;
    } else if (char === delimiter) pushCell();
    else if (char === "\n") pushRow();
    else if (cell.length <= MAX_CELL_CHARS) cell += char;
  }
  if (inQuotes) throw new Error("The file ends inside a quoted value. It may be cut off or not a CSV file.");
  if (cell !== "" || row.length) pushRow();
  return rows;
}

/** Lower-case a header for matching: no punctuation besides `#`, single spaces. */
export function normalizeHeader(value: string): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/^\*/, "")
    .replace(/[^a-z0-9#$/ ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Money text to integer cents. Accepts `1,234.56`, `$1,234.56`, `-12.00`,
 * `(12.00)`, `12.00-`, `12.00 CR` / `DR` and a decimal comma (`1 234,56`).
 * Returns null for anything else (letters, two numbers, empty).
 *
 * `DR`/`CR` read from the account holder's side by default (a statement:
 * DR is money out, so negative). In a ledger (`ledger: true`) amounts are
 * debit-positive, so CR is the negative one.
 */
export function parseMoneyCents(raw: string | number | null | undefined, options: { ledger?: boolean } = {}): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? Math.round(raw * 100) : null;
  let text = String(raw ?? "").trim();
  if (!text) return null;
  let negative = false;
  const crdr = /\s*\b(CR|DR)\.?$/i.exec(text);
  if (crdr) {
    negative = crdr[1].toUpperCase() === (options.ledger ? "CR" : "DR");
    text = text.slice(0, crdr.index).trim();
  }
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1).trim();
  }
  if (/^[-−–]/.test(text)) {
    negative = !negative;
    text = text.slice(1).trim();
  } else if (/[-−–]$/.test(text)) {
    negative = !negative;
    text = text.slice(0, -1).trim();
  }
  text = text.replace(/^(?:CA?\$|US\$|\$|CAD|USD)\s*/i, "").replace(/\s*(?:CAD|USD)$/i, "");
  if (/^[-−–]/.test(text)) {
    negative = !negative;
    text = text.slice(1).trim();
  }
  // Decimal comma: "1 234,56" or "1.234,56".
  if (/^\d{1,3}([ .  ]\d{3})*,\d{1,2}$/.test(text) || /^\d+,\d{1,2}$/.test(text)) {
    text = text.replace(/[ .  ]/g, "").replace(",", ".");
  } else {
    text = text.replace(/[,   ]/g, "");
  }
  if (!/^\d+(\.\d+)?$|^\.\d+$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  if (fraction.length > 2 && /[1-9]/.test(fraction.slice(2))) {
    // More precision than cents: round half away from zero.
    const value = Math.round(Number(`${whole || "0"}.${fraction}`) * 100);
    return Number.isSafeInteger(value) ? (negative ? -value : value) : null;
  }
  const cents = Number(whole || "0") * 100 + Number(fraction.slice(0, 2).padEnd(2, "0"));
  if (!Number.isSafeInteger(cents)) return null;
  return negative && cents !== 0 ? -cents : cents;
}

/** Whether a money cell says credit ("CR"); OFX-less statements use it for deposits. */
export function moneyHasCreditMarker(raw: string): boolean {
  return /\bCR\.?$/i.test(String(raw ?? "").trim());
}

export type DateOrder = "ymd" | "mdy" | "dmy";

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  janv: 1, fevr: 2, fév: 2, févr: 2, mars: 3, avr: 4, mai: 5, juin: 6, juil: 7, août: 8, aout: 8, déc: 12,
};

function validDate(y: number, m: number, d: number): string | null {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function monthNumber(name: string): number | undefined {
  const key = name.toLowerCase();
  return MONTHS[key] ?? MONTHS[key.slice(0, 4)] ?? MONTHS[key.slice(0, 3)];
}

const fullYear = (value: string) => (value.length === 2 ? 2000 + Number(value) : Number(value));

/**
 * A date cell to `YYYY-MM-DD`, or null. Numeric day/month dates follow
 * `order` (default month first, as Canadian bank exports mostly are); names
 * of months, ISO dates and `YYYYMMDD` need no order. Times are ignored.
 */
export function parseDateCell(raw: string, order: DateOrder = "mdy"): string | null {
  const text = String(raw ?? "").trim().replace(/[T ]\d{1,2}:\d{2}(:\d{2})?(\.\d+)?( ?[AP]M)?(Z|[+-]\d{2}:?\d{2})?$/i, "").trim();
  if (!text) return null;
  let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text);
  if (match) return validDate(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^(\d{4})(\d{2})(\d{2})$/.exec(text);
  if (match) return validDate(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^(\d{1,2})[-/. ]([A-Za-zéûè]{3,9})\.?[-/. ,]+(\d{2}|\d{4})$/.exec(text);
  if (match) {
    const month = monthNumber(match[2]);
    return month ? validDate(fullYear(match[3]), month, Number(match[1])) : null;
  }
  match = /^([A-Za-zéûè]{3,9})\.? (\d{1,2}),? (\d{4})$/.exec(text);
  if (match) {
    const month = monthNumber(match[1]);
    return month ? validDate(Number(match[3]), month, Number(match[2])) : null;
  }
  match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(text);
  if (match) {
    const a = Number(match[1]);
    const b = Number(match[2]);
    const y = fullYear(match[3]);
    return order === "dmy" ? validDate(y, b, a) : validDate(y, a, b);
  }
  return null;
}

/**
 * Which numeric date order a column uses: a first part over 12 means day
 * first, a second part over 12 means month first. Undecided columns fall back.
 */
export function inferDateOrder(values: string[], fallback: DateOrder = "mdy"): DateOrder {
  let dayFirst = 0;
  let monthFirst = 0;
  for (const value of values.slice(0, 2000)) {
    const match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})/.exec(String(value ?? "").trim());
    if (!match) {
      if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/.test(String(value ?? "").trim())) return "ymd";
      continue;
    }
    if (Number(match[1]) > 12) dayFirst += 1;
    if (Number(match[2]) > 12) monthFirst += 1;
  }
  if (dayFirst && !monthFirst) return "dmy";
  if (monthFirst && !dayFirst) return "mdy";
  return fallback;
}

/** Whether a cell looks like a date in any supported shape. */
export function looksLikeDate(value: string): boolean {
  return parseDateCell(value, "mdy") !== null || parseDateCell(value, "dmy") !== null;
}

/**
 * A short stable hash (FNV-1a, 64-bit, hex) for idempotency keys. Not for
 * security: it only has to tell different rows apart.
 */
export function stableHash(text: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < text.length; i++) {
    hash ^= BigInt(text.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

/** Description text compared for duplicates: lower case, letters and digits only. */
export function normalizeDescription(value: string | null | undefined): string {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
