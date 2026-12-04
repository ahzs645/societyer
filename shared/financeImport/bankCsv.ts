/**
 * Bank and credit-card CSV downloads: a column mapping (which column is the
 * date, the description, the amount or money in / money out), the layouts of
 * the Canadian banks people use most (Vancity, TD, RBC, Scotiabank, BMO,
 * CIBC), and spotting which one a file is from its header row or, for banks
 * whose download has no header, from the shape of its first rows.
 *
 * A layout someone maps by hand is saved per workspace (bankCsvMappings) under
 * the file's signature, so the next download from that bank maps itself.
 * Pure and bounded: the file is untrusted.
 */
import { BANK_FILE_LIMITS, inferDateOrder, normalizeHeader, parseCsv, parseDateCell, parseMoneyCents, type DateOrder } from "./tabular";

export type AmountMode = "signed" | "split" | "typed";

export type BankCsvMapping = {
  /** Lines to skip before the header (or the first data row). */
  skipRows: number;
  hasHeaderRow: boolean;
  dateColumn: number;
  /** "auto" reads the order from the column itself, falling back to month first. */
  dateOrder: DateOrder | "auto";
  /** Joined with " · " for the description. */
  descriptionColumns: number[];
  amountMode: AmountMode;
  /** signed: one signed amount. typed: an unsigned amount plus a debit/credit column. */
  amountColumn?: number;
  /** Used when `amountColumn` is empty on a row (RBC's CAD$ / USD$). */
  fallbackAmountColumn?: number;
  /** split: money out and money in columns. */
  debitColumn?: number;
  creditColumn?: number;
  /** typed: the column saying Debit / Credit (or DR / CR, Withdrawal / Deposit). */
  typeColumn?: number;
  /** Card downloads that show purchases as positive numbers. */
  invertSign?: boolean;
  /** A cheque number or bank reference, kept on the line and used to tell lines apart. */
  referenceColumn?: number;
};

export type BankCsvRow = { date: string; description: string; amountCents: number; reference?: string; sourceRow: number };

export type BankCsvParse = { rows: BankCsvRow[]; skipped: Array<{ row: number; reason: string }>; dateOrder: DateOrder };

export type KnownBankLayout = {
  id: string;
  institution: string;
  label: string;
  mapping: BankCsvMapping;
};

export type BankCsvDetection = {
  /** A known bank layout, a saved mapping, a guess from header names, or nothing. */
  source: "known" | "saved" | "header" | "none";
  layoutId?: string;
  savedMappingId?: string;
  label: string;
  institution?: string;
  mapping: BankCsvMapping | null;
  signature: string;
  header: string[] | null;
  sample: string[][];
  columnCount: number;
};

export type SavedBankCsvMapping = { _id: string; name: string; institution?: string; signature: string; mapping: BankCsvMapping };

const isMoney = (value: string | undefined) => value !== undefined && value.trim() !== "" && parseMoneyCents(value) !== null;
const isEmpty = (value: string | undefined) => value === undefined || value.trim() === "";
const isDate = (value: string | undefined) => value !== undefined && (parseDateCell(value, "mdy") !== null || parseDateCell(value, "dmy") !== null);

function headerIndex(header: string[], ...needles: string[]): number {
  const normalized = header.map(normalizeHeader);
  for (const needle of needles) {
    const exact = normalized.indexOf(needle);
    if (exact >= 0) return exact;
  }
  return -1;
}

type LayoutDefinition = KnownBankLayout & {
  /** Header-based layouts: every listed header must be present (normalised). */
  headers?: string[];
  /** Header-less layouts: whether the first data rows have this shape. */
  shape?: (row: string[]) => boolean;
  /** Build the mapping from the header row (header layouts). */
  fromHeader?: (header: string[], skipRows: number) => BankCsvMapping | null;
};

const LAYOUTS: LayoutDefinition[] = [
  {
    id: "rbc",
    institution: "RBC Royal Bank",
    label: "RBC download",
    headers: ["account type", "transaction date", "description 1", "cad$"],
    mapping: { skipRows: 0, hasHeaderRow: true, dateColumn: 2, dateOrder: "mdy", descriptionColumns: [4, 5], amountMode: "signed", amountColumn: 6, fallbackAmountColumn: 7, referenceColumn: 3 },
    fromHeader: (header, skipRows) => ({
      skipRows,
      hasHeaderRow: true,
      dateColumn: headerIndex(header, "transaction date"),
      dateOrder: "mdy",
      descriptionColumns: [headerIndex(header, "description 1"), headerIndex(header, "description 2")].filter((index) => index >= 0),
      amountMode: "signed",
      amountColumn: headerIndex(header, "cad$"),
      fallbackAmountColumn: headerIndex(header, "usd$") >= 0 ? headerIndex(header, "usd$") : undefined,
      referenceColumn: headerIndex(header, "cheque number") >= 0 ? headerIndex(header, "cheque number") : undefined,
    }),
  },
  {
    id: "scotiabank",
    institution: "Scotiabank",
    label: "Scotiabank download",
    headers: ["date", "description", "type of transaction", "amount"],
    mapping: { skipRows: 0, hasHeaderRow: true, dateColumn: 1, dateOrder: "auto", descriptionColumns: [2, 3], amountMode: "typed", amountColumn: 6, typeColumn: 5 },
    fromHeader: (header, skipRows) => ({
      skipRows,
      hasHeaderRow: true,
      dateColumn: headerIndex(header, "date"),
      dateOrder: "auto",
      descriptionColumns: [headerIndex(header, "description"), headerIndex(header, "sub description")].filter((index) => index >= 0),
      amountMode: "typed",
      amountColumn: headerIndex(header, "amount"),
      typeColumn: headerIndex(header, "type of transaction"),
    }),
  },
  {
    id: "bmo",
    institution: "BMO",
    label: "BMO download",
    headers: ["transaction type", "date posted", "transaction amount", "description"],
    mapping: { skipRows: 0, hasHeaderRow: true, dateColumn: 2, dateOrder: "ymd", descriptionColumns: [4], amountMode: "signed", amountColumn: 3 },
    fromHeader: (header, skipRows) => ({
      skipRows,
      hasHeaderRow: true,
      dateColumn: headerIndex(header, "date posted"),
      dateOrder: "ymd",
      descriptionColumns: [headerIndex(header, "description")],
      amountMode: "signed",
      amountColumn: headerIndex(header, "transaction amount"),
    }),
  },
  {
    id: "vancity",
    institution: "Vancity",
    label: "Vancity download (no column names)",
    // Account, date (12-Mar-2026), description, cheque number, withdrawal, deposit, balance; no header.
    shape: (row) =>
      row.length >= 6 && row.length <= 8 && /^[\d-]{4,}$/.test(row[0]) && /^\d{1,2}[-/ ][A-Za-z]{3}[-/ ]\d{2,4}$/.test(row[1]) && (isMoney(row[4]) || isMoney(row[5])),
    mapping: { skipRows: 0, hasHeaderRow: false, dateColumn: 1, dateOrder: "dmy", descriptionColumns: [2], amountMode: "split", debitColumn: 4, creditColumn: 5, referenceColumn: 3 },
  },
  {
    id: "vancity-header",
    institution: "Vancity",
    label: "Vancity download (with column names)",
    headers: ["date", "description", "withdrawals", "deposits"],
    mapping: { skipRows: 0, hasHeaderRow: true, dateColumn: 0, dateOrder: "auto", descriptionColumns: [1], amountMode: "split", debitColumn: 2, creditColumn: 3 },
    fromHeader: (header, skipRows) => ({
      skipRows,
      hasHeaderRow: true,
      dateColumn: headerIndex(header, "date"),
      dateOrder: "auto",
      descriptionColumns: [headerIndex(header, "description")],
      amountMode: "split",
      debitColumn: headerIndex(header, "withdrawals"),
      creditColumn: headerIndex(header, "deposits"),
      referenceColumn: headerIndex(header, "cheque", "cheque number", "cheque #") >= 0 ? headerIndex(header, "cheque", "cheque number", "cheque #") : undefined,
    }),
  },
  {
    id: "td",
    institution: "TD Canada Trust",
    label: "TD download",
    // Date (03/14/2026), description, withdrawal, deposit, balance; no header.
    shape: (row) => row.length >= 4 && row.length <= 6 && /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(row[0]) && !isMoney(row[1]) && (isMoney(row[2]) || isMoney(row[3])) && (isEmpty(row[2]) || isEmpty(row[3])),
    mapping: { skipRows: 0, hasHeaderRow: false, dateColumn: 0, dateOrder: "mdy", descriptionColumns: [1], amountMode: "split", debitColumn: 2, creditColumn: 3 },
  },
  {
    id: "scotiabank-legacy",
    institution: "Scotiabank",
    label: "Scotiabank download (older layout)",
    // Date, signed amount, "-", description, sub-description; no header.
    shape: (row) => row.length >= 4 && row.length <= 6 && isDate(row[0]) && isMoney(row[1]) && /^-?$/.test(row[2]) && !isMoney(row[3]),
    mapping: { skipRows: 0, hasHeaderRow: false, dateColumn: 0, dateOrder: "mdy", descriptionColumns: [3, 4], amountMode: "signed", amountColumn: 1 },
  },
  {
    id: "cibc",
    institution: "CIBC",
    label: "CIBC download",
    // Date (2026-03-14), description, debit, credit[, card number]; no header.
    shape: (row) => row.length >= 4 && row.length <= 5 && /^\d{4}-\d{2}-\d{2}$/.test(row[0]) && !isMoney(row[1]) && (isMoney(row[2]) || isMoney(row[3])) && (isEmpty(row[2]) || isEmpty(row[3])),
    mapping: { skipRows: 0, hasHeaderRow: false, dateColumn: 0, dateOrder: "ymd", descriptionColumns: [1], amountMode: "split", debitColumn: 2, creditColumn: 3 },
  },
];

/** The bank layouts Societyer knows, for the "Bank" picker. */
export const KNOWN_BANK_LAYOUTS: KnownBankLayout[] = LAYOUTS.map(({ id, institution, label, mapping }) => ({ id, institution, label, mapping }));

/** The row holding column names: the first of the first 15 rows with a "date" header beside other text. */
export function findHeaderRow(rows: string[][]): number {
  for (let index = 0; index < Math.min(rows.length, 15); index++) {
    const row = rows[index];
    const normalized = row.map(normalizeHeader);
    const hasDate = normalized.some((cell) => /\bdate\b/.test(cell) || cell.startsWith("posted"));
    const texty = row.filter((cell) => cell && !isMoney(cell) && !isDate(cell)).length;
    if (hasDate && texty >= 2 && !row.some((cell) => isDate(cell))) return index;
  }
  return -1;
}

/**
 * What a file is keyed by when its mapping is saved: its column names, or,
 * without a header, its column count and the columns holding dates and amounts.
 */
export function bankCsvSignature(rows: string[][]): string {
  const headerAt = findHeaderRow(rows);
  if (headerAt >= 0) return `header:${rows[headerAt].map(normalizeHeader).join("|")}`;
  const first = rows.find((row) => row.some((cell) => isDate(cell))) ?? rows[0] ?? [];
  const pattern = first.map((cell) => (isDate(cell) ? "d" : isMoney(cell) ? "m" : isEmpty(cell) ? "_" : "t")).join("");
  return `shape:${first.length}:${pattern.replace(/[m_]/g, "a")}`;
}

/** A best guess from common header names (date, description / payee, amount or debit + credit). */
export function guessMappingFromHeader(header: string[], skipRows: number): BankCsvMapping | null {
  const normalized = header.map(normalizeHeader);
  const find = (test: (cell: string) => boolean, except: number[] = []) => normalized.findIndex((cell, index) => !except.includes(index) && test(cell));
  const dateColumn = find((cell) => cell === "date" || cell.includes("transaction date") || cell.includes("posted") || cell.endsWith(" date") || cell.startsWith("date"));
  if (dateColumn < 0) return null;
  const descriptionColumn = find((cell) => /description|memo|payee|details|narrative|^name$|merchant|transaction$/.test(cell), [dateColumn]);
  const debitColumn = find((cell) => /debit|withdrawal|money out|paid out|^out$|charges?/.test(cell) && !/type/.test(cell));
  const creditColumn = find((cell) => /credit|deposit|money in|paid in|^in$|payments?$/.test(cell) && !/type|card/.test(cell));
  const amountColumn = find((cell) => /amount|value|cad\$|^cad$/.test(cell), [debitColumn, creditColumn]);
  const referenceColumn = find((cell) => /cheque|check|reference|ref/.test(cell), [dateColumn, descriptionColumn]);
  const base = { skipRows, hasHeaderRow: true, dateColumn, dateOrder: "auto" as const, descriptionColumns: descriptionColumn >= 0 ? [descriptionColumn] : [], ...(referenceColumn >= 0 ? { referenceColumn } : {}) };
  if (amountColumn >= 0) {
    const typeColumn = find((cell) => /debit credit|dr cr|transaction type|^type$/.test(cell), [amountColumn, dateColumn, descriptionColumn]);
    return typeColumn >= 0 && !/transaction type/.test(normalized[typeColumn])
      ? { ...base, amountMode: "typed", amountColumn, typeColumn }
      : { ...base, amountMode: "signed", amountColumn };
  }
  if (debitColumn >= 0 || creditColumn >= 0) return { ...base, amountMode: "split", ...(debitColumn >= 0 ? { debitColumn } : {}), ...(creditColumn >= 0 ? { creditColumn } : {}) };
  return null;
}

/**
 * Read a CSV download and say what it is: a saved mapping for this
 * signature first, then a known bank layout, then a guess from the header.
 */
export function detectBankCsv(text: string, saved: SavedBankCsvMapping[] = []): BankCsvDetection & { rows: string[][] } {
  const rows = parseCsv(text, BANK_FILE_LIMITS);
  if (!rows.length) throw new Error("The file is empty.");
  const signature = bankCsvSignature(rows);
  const headerAt = findHeaderRow(rows);
  const header = headerAt >= 0 ? rows[headerAt] : null;
  const columnCount = Math.max(...rows.slice(0, 50).map((row) => row.length));
  const dataStart = headerAt >= 0 ? headerAt + 1 : rows.findIndex((row) => row.some((cell) => isDate(cell)));
  const sample = rows.slice(Math.max(dataStart, 0), Math.max(dataStart, 0) + 8);
  const base = { signature, header, sample, columnCount, rows };
  const savedMatch = saved.find((entry) => entry.signature === signature);
  if (savedMatch) return { ...base, source: "saved", savedMappingId: savedMatch._id, label: savedMatch.name, institution: savedMatch.institution, mapping: { ...savedMatch.mapping, skipRows: headerAt >= 0 && savedMatch.mapping.hasHeaderRow ? headerAt : savedMatch.mapping.skipRows } };
  if (header) {
    const normalized = header.map(normalizeHeader);
    for (const layout of LAYOUTS) {
      if (!layout.headers || !layout.fromHeader) continue;
      if (!layout.headers.every((needle) => normalized.includes(needle))) continue;
      const mapping = layout.fromHeader(header, headerAt);
      if (mapping && validateBankCsvMapping(mapping, columnCount).length === 0) return { ...base, source: "known", layoutId: layout.id, label: layout.label, institution: layout.institution, mapping };
    }
    const guess = guessMappingFromHeader(header, headerAt);
    return { ...base, source: guess ? "header" : "none", label: guess ? "Columns read from the header row" : "Unknown layout", mapping: guess };
  }
  const dataRows = rows.slice(Math.max(dataStart, 0), Math.max(dataStart, 0) + 5);
  for (const layout of LAYOUTS) {
    if (!layout.shape || !dataRows.length) continue;
    if (dataRows.filter((row) => layout.shape!(row)).length >= Math.ceil(dataRows.length * 0.6)) {
      return { ...base, source: "known", layoutId: layout.id, label: layout.label, institution: layout.institution, mapping: { ...layout.mapping, skipRows: Math.max(dataStart, 0) } };
    }
  }
  return { ...base, source: "none", label: "Unknown layout", mapping: null };
}

/** Problems with a mapping, in plain words; empty when it can be used. */
export function validateBankCsvMapping(mapping: BankCsvMapping, columnCount: number): string[] {
  const errors: string[] = [];
  const inRange = (index: number | undefined) => index === undefined || (Number.isInteger(index) && index >= 0 && index < Math.max(columnCount, 1));
  if (!Number.isInteger(mapping.skipRows) || mapping.skipRows < 0 || mapping.skipRows > 50) errors.push("Choose how many lines to skip (0 to 50).");
  if (!inRange(mapping.dateColumn) || mapping.dateColumn < 0) errors.push("Choose the date column.");
  if (!["auto", "ymd", "mdy", "dmy"].includes(mapping.dateOrder)) errors.push("Choose how dates are written.");
  if (!Array.isArray(mapping.descriptionColumns) || mapping.descriptionColumns.length > 4 || !mapping.descriptionColumns.every((index) => inRange(index))) errors.push("Choose the description column.");
  if (mapping.amountMode === "signed" || mapping.amountMode === "typed") {
    if (mapping.amountColumn === undefined || !inRange(mapping.amountColumn) || mapping.amountColumn < 0) errors.push("Choose the amount column.");
    if (mapping.fallbackAmountColumn !== undefined && (!inRange(mapping.fallbackAmountColumn) || mapping.fallbackAmountColumn < 0)) errors.push("Choose a valid second amount column.");
    if (mapping.amountMode === "typed" && (mapping.typeColumn === undefined || !inRange(mapping.typeColumn) || mapping.typeColumn < 0)) errors.push("Choose the column that says debit or credit.");
  } else if (mapping.amountMode === "split") {
    const debit = mapping.debitColumn ?? -1;
    const credit = mapping.creditColumn ?? -1;
    if (debit < 0 && credit < 0) errors.push("Choose the money out and money in columns.");
    if ((debit >= 0 && !inRange(debit)) || (credit >= 0 && !inRange(credit))) errors.push("Choose valid money out and money in columns.");
  } else errors.push("Choose how amounts are shown.");
  if (mapping.referenceColumn !== undefined && (!inRange(mapping.referenceColumn) || mapping.referenceColumn < 0)) errors.push("Choose a valid reference column.");
  return errors;
}

/** Normalise an untrusted mapping (from a client or a saved row) to the fields above. */
export function cleanBankCsvMapping(input: BankCsvMapping): BankCsvMapping {
  const index = (value: number | undefined) => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined);
  return {
    skipRows: Math.max(0, Math.floor(Number(input.skipRows) || 0)),
    hasHeaderRow: input.hasHeaderRow === true,
    dateColumn: index(input.dateColumn) ?? -1,
    dateOrder: (["auto", "ymd", "mdy", "dmy"] as const).find((order) => order === input.dateOrder) ?? "auto",
    descriptionColumns: (Array.isArray(input.descriptionColumns) ? input.descriptionColumns : []).map(index).filter((value): value is number => value !== undefined).slice(0, 4),
    amountMode: (["signed", "split", "typed"] as const).find((mode) => mode === input.amountMode) ?? "signed",
    ...(index(input.amountColumn) !== undefined ? { amountColumn: index(input.amountColumn) } : {}),
    ...(index(input.fallbackAmountColumn) !== undefined ? { fallbackAmountColumn: index(input.fallbackAmountColumn) } : {}),
    ...(index(input.debitColumn) !== undefined ? { debitColumn: index(input.debitColumn) } : {}),
    ...(index(input.creditColumn) !== undefined ? { creditColumn: index(input.creditColumn) } : {}),
    ...(index(input.typeColumn) !== undefined ? { typeColumn: index(input.typeColumn) } : {}),
    ...(input.invertSign === true ? { invertSign: true } : {}),
    ...(index(input.referenceColumn) !== undefined ? { referenceColumn: index(input.referenceColumn) } : {}),
  };
}

const CREDIT_WORDS = /^(cr|credit|deposit|money in|in|payment|refund)/i;
const DEBIT_WORDS = /^(dr|debit|withdrawal|money out|out|purchase|charge|fee)/i;

/** Apply a mapping to the file's rows. Rows without a readable date or amount are listed, not guessed. */
export function applyBankCsvMapping(rows: string[][], mapping: BankCsvMapping): BankCsvParse {
  const errors = validateBankCsvMapping(mapping, Math.max(0, ...rows.slice(0, 50).map((row) => row.length)));
  if (errors.length) throw new Error(errors[0]);
  const start = mapping.skipRows + (mapping.hasHeaderRow ? 1 : 0);
  const data = rows.slice(start);
  const dateOrder: DateOrder = mapping.dateOrder === "auto" ? inferDateOrder(data.map((row) => row[mapping.dateColumn] ?? "")) : mapping.dateOrder;
  const parsed: BankCsvRow[] = [];
  const skipped: BankCsvParse["skipped"] = [];
  data.forEach((row, offset) => {
    const sourceRow = start + offset + 1;
    const rawDate = row[mapping.dateColumn] ?? "";
    const date = parseDateCell(rawDate, dateOrder);
    if (!date) {
      // Totals, balances carried forward and footers have no date: skip quietly unless the row has money in it.
      if (row.some((cell) => isMoney(cell)) && rawDate.trim()) skipped.push({ row: sourceRow, reason: `“${rawDate.slice(0, 40)}” is not a date` });
      return;
    }
    let cents: number | null = null;
    if (mapping.amountMode === "split") {
      const out = mapping.debitColumn !== undefined ? parseMoneyCents(row[mapping.debitColumn] ?? "") : null;
      const into = mapping.creditColumn !== undefined ? parseMoneyCents(row[mapping.creditColumn] ?? "") : null;
      if (out !== null || into !== null) cents = Math.abs(into ?? 0) - Math.abs(out ?? 0);
    } else {
      const primary = mapping.amountColumn !== undefined ? row[mapping.amountColumn] ?? "" : "";
      const raw = primary.trim() === "" && mapping.fallbackAmountColumn !== undefined ? row[mapping.fallbackAmountColumn] ?? "" : primary;
      cents = parseMoneyCents(raw);
      if (cents !== null && mapping.amountMode === "typed") {
        const kind = String(row[mapping.typeColumn ?? -1] ?? "").trim();
        if (CREDIT_WORDS.test(kind)) cents = Math.abs(cents);
        else if (DEBIT_WORDS.test(kind)) cents = -Math.abs(cents);
        else {
          skipped.push({ row: sourceRow, reason: `“${kind.slice(0, 30) || "blank"}” doesn't say debit or credit` });
          return;
        }
      }
    }
    if (cents === null) {
      skipped.push({ row: sourceRow, reason: "no amount" });
      return;
    }
    if (mapping.invertSign) cents = -cents;
    const description = mapping.descriptionColumns.map((index) => String(row[index] ?? "").trim()).filter(Boolean).join(" · ").slice(0, 500) || "Bank transaction";
    const reference = mapping.referenceColumn !== undefined ? String(row[mapping.referenceColumn] ?? "").trim().slice(0, 100) : "";
    parsed.push({ date, description, amountCents: cents, ...(reference ? { reference } : {}), sourceRow });
  });
  return { rows: parsed, skipped, dateOrder };
}
