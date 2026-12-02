/**
 * Books exports from QuickBooks Online, Xero and Wave, read into journal
 * entries for the books import:
 *
 * - QuickBooks Online: the General Ledger report and the Journal report
 *   (CSV, or XLSX read into rows first).
 * - Xero: the General Ledger (Detail) report and the Journal report.
 * - Wave: the Account Transactions export (one row per journal line with a
 *   transaction id, debit and credit columns).
 * - Chart of accounts lists: QuickBooks' Account List and Xero's Chart of
 *   Accounts export.
 *
 * Two layouts cover them: a *journal* layout (an account column on every
 * line; lines grouped by transaction id or by consecutive rows) and a
 * *sectioned* layout (an account name row, its transactions, a total row;
 * each transaction appears once per account and lines are grouped back
 * together by date, type, number and name). Amounts are debit and credit
 * columns, or one amount column whose sign convention is worked out from
 * which reading balances the entries.
 *
 * Pure and bounded; the files are untrusted. Nothing is guessed silently:
 * rows that can't be read are listed with their row number.
 */
import { inferDateOrder, normalizeHeader, parseDateCell, parseMoneyCents, stableHash, type DateOrder } from "./tabular";

export type BooksSystem = "quickbooks" | "xero" | "wave";
export const BOOKS_SYSTEM_LABELS: Record<BooksSystem, string> = { quickbooks: "QuickBooks Online", xero: "Xero", wave: "Wave" };

/** The account types of Societyer's chart (Bank and Credit are money accounts). */
export type ChartSection = "Asset" | "Bank" | "Liability" | "Credit" | "Equity" | "Income" | "Expense";
export const CHART_SECTIONS: ChartSection[] = ["Asset", "Bank", "Liability", "Credit", "Equity", "Income", "Expense"];
export const DEBIT_NORMAL: ReadonlySet<ChartSection> = new Set<ChartSection>(["Asset", "Bank", "Expense"]);

export type SourceAccount = {
  /** Stable key within the file: the account label as written. */
  key: string;
  name: string;
  code?: string;
  /** The exporter's type text ("Other Current Assets", "Expense", "Cash and Bank"). */
  typeLabel?: string;
  section?: ChartSection;
  lineCount: number;
};

export type RawLedgerLine = {
  accountKey: string;
  /** Debit-positive when the file had debit and credit columns. */
  debitCents?: number;
  creditCents?: number;
  /** One-column amount, sign convention resolved later. */
  amountCents?: number;
  description?: string;
  contact?: string;
  currency?: string;
  row: number;
};

export type RawLedgerEntry = {
  key: string;
  date: string;
  type?: string;
  reference?: string;
  memo: string;
  lines: RawLedgerLine[];
};

export type RawOpeningBalance = { accountKey: string; date?: string; debitCents?: number; creditCents?: number; amountCents?: number; row: number };

export type LedgerFileParse = {
  kind: "ledger";
  systemGuess?: BooksSystem;
  layout: "journal" | "sectioned";
  amountStyle: "debit_credit" | "amount";
  /** Amounts already in the books currency even when a currency column exists. */
  homeCurrencyAmounts: boolean;
  accounts: SourceAccount[];
  entries: RawLedgerEntry[];
  openingBalances: RawOpeningBalance[];
  firstDate?: string;
  lastDate?: string;
  dateOrder: DateOrder;
  skipped: Array<{ row: number; reason: string }>;
  warnings: string[];
};

export type ChartFileParse = { kind: "chart"; systemGuess?: BooksSystem; accounts: SourceAccount[]; skipped: Array<{ row: number; reason: string }>; warnings: string[] };

export const MAX_LEDGER_ENTRIES = 25_000;
export const MAX_SOURCE_ACCOUNTS = 2_000;

/* ------------------------------------------------------------ column roles */

type Roles = {
  date: number;
  account: number;
  accountCode: number;
  accountType: number;
  accountGroup: number;
  txId: number;
  num: number;
  type: number;
  descriptions: number[];
  contacts: number[];
  debit: number;
  credit: number;
  amount: number;
  balance: number;
  currency: number;
  exchangeRate: number;
};

const has = (cell: string, ...needles: string[]) => needles.some((needle) => cell === needle);

function findRoles(header: string[]): Roles {
  const cells = header.map(normalizeHeader);
  const pick = (test: (cell: string) => boolean, taken: number[] = []) => cells.findIndex((cell, index) => !taken.includes(index) && test(cell));
  const date = pick((cell) => has(cell, "date", "transaction date", "txn date", "journal date", "posting date", "trans date", "date posted"));
  const accountCode = pick((cell) => has(cell, "account code", "account number", "account no", "account #", "acct num", "acct no", "acct #", "code", "account num"));
  const account = pick((cell) => has(cell, "account", "account name", "distribution account", "account full name", "full name", "account title"), [accountCode]);
  const accountGroup = pick((cell) => has(cell, "account group", "account class", "account category", "class"));
  const accountType = pick((cell) => has(cell, "account type", "type of account", "account subtype"), [accountGroup]);
  const txId = pick((cell) => has(cell, "transaction id", "journal number", "journal no", "journal #", "journal id", "transaction no", "transaction number", "txn id", "trans #", "trans no", "journal"));
  const num = pick((cell) => has(cell, "num", "no", "#", "reference", "ref", "ref no", "reference number", "reference no", "check no", "cheque no", "document number", "invoice number"), [txId]);
  const type = pick((cell) => has(cell, "transaction type", "type", "source", "source type", "txn type", "trans type"), [accountType, accountGroup]);
  const descriptions = cells
    .map((cell, index) => (has(cell, "memo/description", "memo description", "transaction line description", "line description", "description", "transaction description", "memo", "narration", "notes / memo", "notes memo", "details", "particulars") ? index : -1))
    .filter((index) => index >= 0);
  const contacts = cells.map((cell, index) => (has(cell, "name", "contact", "customer", "vendor", "payee", "customer/vendor", "customer vendor", "supplier", "contact name") ? index : -1)).filter((index) => index >= 0);
  const debit = pick((cell) => /\bdebits?\b/.test(cell) && !/credit/.test(cell) && !/before|tax/.test(cell));
  const credit = pick((cell) => /\bcredits?\b/.test(cell) && !/debit|credit card/.test(cell) && !/before|tax/.test(cell));
  const amount = pick((cell) => /^amount\b|^net amount$|^net$|^home amount|^amount \(one column\)/.test(cell) && !/before|tax|foreign|open/.test(cell));
  const balance = pick((cell) => /balance/.test(cell) && !/open balance/.test(cell));
  const currency = pick((cell) => has(cell, "currency", "currency code", "ccy"));
  const exchangeRate = pick((cell) => /exchange rate|fx rate|^rate$/.test(cell));
  return { date, account, accountCode, accountType, accountGroup, txId, num, type, descriptions, contacts, debit, credit, amount, balance, currency, exchangeRate };
}

/** The header row: within the first 40 rows, one with a date column and amounts (or an account and type, for a chart list). */
function findLedgerHeader(rows: string[][]): number {
  for (let index = 0; index < Math.min(rows.length, 40); index++) {
    const roles = findRoles(rows[index]);
    if (roles.date >= 0 && (roles.amount >= 0 || roles.debit >= 0 || roles.credit >= 0)) return index;
  }
  return -1;
}

function findChartHeader(rows: string[][]): number {
  for (let index = 0; index < Math.min(rows.length, 40); index++) {
    const cells = rows[index].map(normalizeHeader);
    const name = cells.some((cell) => has(cell, "name", "account", "account name", "full name"));
    const type = cells.some((cell) => has(cell, "type", "account type"));
    const date = cells.some((cell) => cell === "date" || cell === "transaction date");
    if (name && type && !date) return index;
  }
  return -1;
}

/** Guess the exporting system from header names and the lines above them. */
export function guessBooksSystem(rows: string[][], headerAt: number): BooksSystem | undefined {
  const header = (rows[headerAt] ?? []).map(normalizeHeader).join("|");
  const preamble = rows.slice(0, Math.max(headerAt, 0)).flat().join(" ").toLowerCase();
  if (/two column approach|one column|account group/.test(header)) return "wave";
  if (/memo\/description|\|split\||\|num\||distribution account|transaction type/.test(`|${header}|`)) return "quickbooks";
  if (/running balance|\|source\||\|gross\|/.test(`|${header}|`)) return "xero";
  if (/quickbooks|intuit/.test(preamble)) return "quickbooks";
  if (/xero/.test(preamble)) return "xero";
  if (/wave/.test(preamble)) return "wave";
  return undefined;
}

/* ------------------------------------------------------------ accounts */

/**
 * Split an account label into code and name: "Business Bank Account (090)"
 * (Xero), "1000 Chequing" or "1000 · Chequing" (QuickBooks with account
 * numbers). `leadingCodes` is decided per file, so "2026 Grant" stays a name
 * when most labels have no number in front.
 */
export function splitAccountLabel(label: string, leadingCodes: boolean): { code?: string; name: string } {
  const text = label.trim();
  const trailing = /^(.*\S)\s*\(([A-Za-z0-9][A-Za-z0-9.-]{0,11})\)$/.exec(text);
  if (trailing && /\d/.test(trailing[2])) return { code: trailing[2], name: trailing[1].trim() };
  if (leadingCodes) {
    const leading = /^([0-9][0-9.-]{1,11})\s*(?:[-·:]\s*)?(\S.*)$/.exec(text);
    if (leading) return { code: leading[1].replace(/[.-]$/, ""), name: leading[2].trim() };
  }
  return { name: text };
}

const TYPE_RULES: Array<[RegExp, ChartSection]> = [
  [/credit card|creditcard/, "Credit"],
  [/^bank$|cash and bank|cash on hand|^bank account/, "Bank"],
  [/payable|liabilit|currliab|termliab|paygliab|loan|line of credit|sales tax|taxes on sales|due for|due to|customer prepayments|deferred|unearned|accrued/, "Liability"],
  [/equity|retained|^capital|owner|net assets|drawings|shareholder|business owner contribution/, "Equity"],
  [/depreciat|expense|\bloss|cost of goods|cogs|direct ?costs?|overhead|operating|wage|payroll exp/, "Expense"],
  [/income|revenue|^sales$|^sales\b|otherincome|gain/, "Income"],
  [/receivable|asset|inventory|prepay|^current$|^fixed$|noncurrent|non-current|expected payments|money in transit|property|equipment|investment/, "Asset"],
];

/** An exporter's account type text to a chart section, or undefined when it isn't recognised. */
export function sectionForTypeLabel(label: string | undefined): ChartSection | undefined {
  const text = String(label ?? "").toLowerCase().replace(/[_]+/g, " ").trim();
  if (!text) return undefined;
  for (const [pattern, section] of TYPE_RULES) if (pattern.test(text)) return section;
  return undefined;
}

const NAME_RULES: Array<[RegExp, ChartSection]> = [
  [/\b(visa|mastercard|amex|american express|credit card)\b/, "Credit"],
  [/\b(chequing|checking|savings|bank|cash on hand|petty cash|e-?transfers?)\b/, "Bank"],
  [/\b(payable|gst|hst|pst|qst|loan|accrued|deferred|unearned|due to|wages payable|vacation payable|source deductions|remittance)\b/, "Liability"],
  [/\b(equity|retained earnings|net assets|capital|drawings|owner|opening balance)\b/, "Equity"],
  [/\b(revenue|income|sales|donations?|grants? received|grant revenue|memberships?|dues|fees earned|interest earned|sponsorships?)\b/, "Income"],
  [/\b(receivable|prepaid|deposits? paid|equipment|furniture|inventory|undeposited|computer|vehicle|building|land|investments?)\b/, "Asset"],
  [/\b(expenses?|fees|supplies|rent|wages|salaries|insurance|utilities|advertising|meals|travel|repairs|software|subscriptions?|bank charges|interest expense|depreciation|honoraria)\b/, "Expense"],
];

/** A section from an account's name or a 4-digit code, as a last resort. */
export function sectionFromNameOrCode(name: string, code?: string): ChartSection | undefined {
  const lower = name.toLowerCase();
  for (const [pattern, section] of NAME_RULES) if (pattern.test(lower)) return section;
  const digits = /^(\d)\d{3}$/.exec(String(code ?? ""));
  if (digits) return ({ "1": "Asset", "2": "Liability", "3": "Equity", "4": "Income" } as Record<string, ChartSection>)[digits[1]] ?? "Expense";
  return undefined;
}

class AccountBook {
  private byKey = new Map<string, SourceAccount>();
  private leadingCodes = false;
  touch(label: string, extra: { code?: string; typeLabel?: string } = {}): string {
    const key = label.trim().replace(/\s+/g, " ");
    const existing = this.byKey.get(key);
    if (existing) {
      existing.lineCount += 1;
      if (!existing.typeLabel && extra.typeLabel) existing.typeLabel = extra.typeLabel;
      if (!existing.code && extra.code) existing.code = extra.code;
      return key;
    }
    if (this.byKey.size >= MAX_SOURCE_ACCOUNTS) throw new Error(`The file has more than ${MAX_SOURCE_ACCOUNTS.toLocaleString("en-CA")} accounts.`);
    this.byKey.set(key, { key, name: key, ...(extra.code ? { code: extra.code } : {}), ...(extra.typeLabel ? { typeLabel: extra.typeLabel } : {}), lineCount: 1 });
    return key;
  }
  list(): SourceAccount[] {
    const accounts = [...this.byKey.values()];
    const withNumbers = accounts.filter((account) => /^[0-9][0-9.-]{1,11}\s+\S/.test(account.key)).length;
    this.leadingCodes = accounts.length > 0 && withNumbers >= accounts.length * 0.6;
    return accounts.map((account) => {
      const split = splitAccountLabel(account.key, this.leadingCodes);
      const code = account.code ?? split.code;
      const section = sectionForTypeLabel(account.typeLabel) ?? sectionFromNameOrCode(split.name, code);
      return { ...account, name: split.name, ...(code ? { code } : {}), ...(section ? { section } : {}) };
    });
  }
}

/* ------------------------------------------------------------ rows */

const TOTAL_ROW = /^(total\b|total for\b|closing balance|ending balance|net movement|net change|grand total|balance carried|movement$)/i;
const OPENING_ROW = /^(beginning|opening) balance(\s+(as (of|at)|at|on)\b.*|\s*:.*)?$/i;
const cell = (row: string[], index: number) => (index >= 0 ? String(row[index] ?? "").trim() : "");
const money = (row: string[], index: number) => (index >= 0 ? parseMoneyCents(cell(row, index), { ledger: true }) : null);

function joinText(values: string[]): string {
  const out: string[] = [];
  for (const value of values) if (value && !out.some((existing) => existing.toLowerCase() === value.toLowerCase())) out.push(value);
  return out.join(" · ").slice(0, 500);
}

function lineAmounts(row: string[], roles: Roles): Pick<RawLedgerLine, "debitCents" | "creditCents" | "amountCents"> | null {
  if (roles.debit >= 0 || roles.credit >= 0) {
    const debit = money(row, roles.debit);
    const credit = money(row, roles.credit);
    if (debit === null && credit === null) {
      const amount = money(row, roles.amount);
      return amount === null ? null : { amountCents: amount };
    }
    // A negative debit is a credit and the other way round (some exports net them).
    const net = (debit ?? 0) - (credit ?? 0);
    return net >= 0 ? { debitCents: net, creditCents: 0 } : { debitCents: 0, creditCents: -net };
  }
  const amount = money(row, roles.amount);
  return amount === null ? null : { amountCents: amount };
}

function entryKey(entry: Omit<RawLedgerEntry, "key">, txId?: string): string {
  if (txId) return `tx:${txId}`;
  const lines = entry.lines
    .map((line) => `${line.accountKey}|${line.debitCents ?? ""}|${line.creditCents ?? ""}|${line.amountCents ?? ""}`)
    .sort()
    .join("\n");
  return `h:${entry.date}:${stableHash(`${entry.date}|${entry.type ?? ""}|${entry.reference ?? ""}|${lines}`)}`;
}

/** Read a general ledger, journal or transactions export (rows from CSV or XLSX). */
export function parseLedgerRows(rows: string[][]): LedgerFileParse {
  const headerAt = findLedgerHeader(rows);
  if (headerAt < 0) throw new Error("No header row with a date and debit/credit or amount columns was found. Export the General Ledger, Journal or Account Transactions report.");
  const header = rows[headerAt];
  const roles = findRoles(header);
  const layout: LedgerFileParse["layout"] = roles.account >= 0 || roles.accountCode >= 0 ? "journal" : "sectioned";
  const amountStyle: LedgerFileParse["amountStyle"] = roles.debit >= 0 || roles.credit >= 0 ? "debit_credit" : "amount";
  const data = rows.slice(headerAt + 1);
  const dateOrder = inferDateOrder(data.map((row) => cell(row, roles.date)), "mdy");
  const accounts = new AccountBook();
  const skipped: LedgerFileParse["skipped"] = [];
  const warnings: string[] = [];
  const openingBalances: RawOpeningBalance[] = [];
  const homeCurrencyAmounts = roles.currency < 0 || roles.exchangeRate >= 0;

  type Group = { header: { date: string; type?: string; reference?: string; contact?: string }; txId?: string; lines: RawLedgerLine[]; descriptions: string[] };
  const groups = new Map<string, Group>();
  const order: string[] = [];
  let sequence = 0;
  let current: Group | null = null;
  let currentAccount: string | null = null;
  let currentKey = "";
  const balanced = (group: Group) => {
    let total = 0;
    for (const line of group.lines) total += (line.debitCents ?? line.amountCents ?? 0) - (line.creditCents ?? 0);
    return group.lines.length >= 2 && total === 0;
  };

  data.forEach((row, offset) => {
    const rowNumber = headerAt + offset + 2;
    const first = row.find((value) => value.trim() !== "") ?? "";
    const rawDate = cell(row, roles.date);
    const date = rawDate ? parseDateCell(rawDate, dateOrder) : null;
    const textCells = row.map((value) => value.trim()).filter(Boolean);
    if (textCells.some((value) => OPENING_ROW.test(value))) {
      const accountLabel = layout === "journal" ? cell(row, roles.account) || cell(row, roles.accountCode) : currentAccount;
      if (!accountLabel) return;
      const amounts = lineAmounts(row, roles);
      const balance = money(row, roles.balance);
      const opening = amounts && ((amounts.debitCents ?? 0) || (amounts.creditCents ?? 0) || (amounts.amountCents ?? 0)) ? amounts : balance !== null ? { amountCents: balance } : null;
      if (opening) openingBalances.push({ accountKey: accounts.touch(accountLabel), ...(date ? { date } : {}), ...opening, row: rowNumber });
      return;
    }
    if (TOTAL_ROW.test(first) || textCells.every((value) => /^total\b/i.test(value) || parseMoneyCents(value, { ledger: true }) !== null)) {
      if (layout === "journal") current = null;
      return;
    }
    if (!date) {
      if (layout === "sectioned") {
        const moneyCells = row.filter((value) => value.trim() && parseMoneyCents(value, { ledger: true }) !== null).length;
        if (first && moneyCells === 0 && textCells.length <= 2) {
          currentAccount = first.replace(/\s+/g, " ").trim();
          return;
        }
      } else if (current && (cell(row, roles.account) || cell(row, roles.accountCode))) {
        // A continuation line of the transaction above (QuickBooks' Journal report leaves the date blank).
        const amounts = lineAmounts(row, roles);
        if (amounts) {
          const label = cell(row, roles.account) || cell(row, roles.accountCode);
          current.lines.push({ accountKey: accounts.touch(label, { code: cell(row, roles.accountCode) || undefined, typeLabel: cell(row, roles.accountType) || cell(row, roles.accountGroup) || undefined }), ...amounts, ...lineText(row, roles), row: rowNumber });
          return;
        }
      }
      if (rawDate && textCells.some((value) => parseMoneyCents(value, { ledger: true }) !== null)) skipped.push({ row: rowNumber, reason: `“${rawDate.slice(0, 40)}” is not a date` });
      else if (layout === "journal" && (cell(row, roles.account) || cell(row, roles.accountCode)) && lineAmounts(row, roles)) skipped.push({ row: rowNumber, reason: "no date" });
      return;
    }
    const amounts = lineAmounts(row, roles);
    if (!amounts) {
      skipped.push({ row: rowNumber, reason: "no amount" });
      return;
    }
    if (!(amounts.debitCents || amounts.creditCents || amounts.amountCents)) return; // zero line
    const accountLabel = layout === "journal" ? cell(row, roles.account) || cell(row, roles.accountCode) : currentAccount;
    if (!accountLabel) {
      skipped.push({ row: rowNumber, reason: "no account" });
      return;
    }
    const accountKey = accounts.touch(accountLabel, { code: layout === "journal" && roles.account >= 0 ? cell(row, roles.accountCode) || undefined : undefined, typeLabel: cell(row, roles.accountType) || cell(row, roles.accountGroup) || undefined });
    const type = cell(row, roles.type) || undefined;
    const reference = cell(row, roles.num) || undefined;
    const contact = joinText(roles.contacts.map((index) => cell(row, index))) || undefined;
    const txId = cell(row, roles.txId) || undefined;
    const line: RawLedgerLine = { accountKey, ...amounts, ...lineText(row, roles), row: rowNumber };
    if (!homeCurrencyAmounts) {
      const currency = cell(row, roles.currency).toUpperCase();
      if (/^[A-Z]{3}$/.test(currency)) line.currency = currency;
    }
    let groupKey: string;
    if (txId) groupKey = `tx:${txId}`;
    else if (layout === "sectioned") {
      const parts = [type, reference, contact].filter(Boolean);
      groupKey = `s:${date}|${parts.length ? parts.join("|") : joinText(roles.descriptions.map((index) => cell(row, index)))}`;
    } else {
      const same = current && current.header.date === date && (current.header.type ?? "") === (type ?? "") && (current.header.reference ?? "") === (reference ?? "");
      if (current && same && !balanced(current)) groupKey = currentKey;
      else groupKey = `j:${++sequence}`;
    }
    let group = groups.get(groupKey);
    if (!group) {
      group = { header: { date, ...(type ? { type } : {}), ...(reference ? { reference } : {}), ...(contact ? { contact } : {}) }, ...(txId ? { txId } : {}), lines: [], descriptions: [] };
      groups.set(groupKey, group);
      order.push(groupKey);
      if (order.length > MAX_LEDGER_ENTRIES) throw new Error(`The file has more than ${MAX_LEDGER_ENTRIES.toLocaleString("en-CA")} transactions. Export one year at a time.`);
    }
    group.lines.push(line);
    if (line.description) group.descriptions.push(line.description);
    current = group;
    currentKey = groupKey;
  });

  const entries: RawLedgerEntry[] = [];
  let firstDate: string | undefined;
  let lastDate: string | undefined;
  for (const key of order) {
    const group = groups.get(key)!;
    if (!group.lines.length) continue;
    const memo = group.descriptions[0] || joinText([group.header.type ?? "", group.header.reference ?? "", group.header.contact ?? ""]) || "Imported entry";
    const base = { date: group.header.date, ...(group.header.type ? { type: group.header.type } : {}), ...(group.header.reference ? { reference: group.header.reference } : {}), memo: memo.slice(0, 500), lines: group.lines };
    entries.push({ ...base, key: entryKey(base, group.txId) });
    if (!firstDate || base.date < firstDate) firstDate = base.date;
    if (!lastDate || base.date > lastDate) lastDate = base.date;
  }
  // Two transactions that look the same (same date, type, number and lines) keep distinct keys.
  const seen = new Map<string, number>();
  for (const entry of entries) {
    const count = (seen.get(entry.key) ?? 0) + 1;
    seen.set(entry.key, count);
    if (count > 1) entry.key = `${entry.key}#${count}`;
  }
  if (layout === "sectioned" && roles.txId < 0) warnings.push("Lines are matched across accounts by date, type, number and name. Check the entries that don't balance.");
  if (!homeCurrencyAmounts) warnings.push("The file has a currency column. Lines in another currency are converted with the Bank of Canada rate for their date.");
  return {
    kind: "ledger",
    systemGuess: guessBooksSystem(rows, headerAt),
    layout,
    amountStyle,
    homeCurrencyAmounts,
    accounts: accounts.list(),
    entries,
    openingBalances,
    firstDate,
    lastDate,
    dateOrder,
    skipped,
    warnings,
  };
}

function lineText(row: string[], roles: Roles): Pick<RawLedgerLine, "description" | "contact"> {
  const description = joinText(roles.descriptions.map((index) => cell(row, index)));
  const contact = joinText(roles.contacts.map((index) => cell(row, index)));
  return { ...(description ? { description } : {}), ...(contact ? { contact } : {}) };
}

/** Read a chart of accounts list (QuickBooks Account List, Xero Chart of Accounts). */
export function parseChartRows(rows: string[][]): ChartFileParse {
  const headerAt = findChartHeader(rows);
  if (headerAt < 0) throw new Error("No header row with account name and type columns was found.");
  const cells = rows[headerAt].map(normalizeHeader);
  const find = (...names: string[]) => cells.findIndex((value) => names.includes(value));
  const code = find("code", "account code", "account #", "account number", "number", "acct num", "account no");
  const name = find("name", "account name", "full name", "account");
  const type = find("type", "account type");
  const detail = find("detail type", "detail", "subtype", "account subtype");
  const skipped: ChartFileParse["skipped"] = [];
  const book = new AccountBook();
  rows.slice(headerAt + 1).forEach((row, offset) => {
    const label = cell(row, name);
    if (!label || TOTAL_ROW.test(label)) return;
    if (label.length > 200) {
      skipped.push({ row: headerAt + offset + 2, reason: "account name too long" });
      return;
    }
    const typeLabel = [cell(row, type), cell(row, detail)].filter(Boolean).join(" · ");
    book.touch(label, { code: cell(row, code) || undefined, typeLabel: typeLabel || undefined });
  });
  const accounts = book.list().map((account) => ({ ...account, lineCount: 0, section: sectionForTypeLabel(account.typeLabel?.split(" · ")[0]) ?? account.section }));
  return { kind: "chart", systemGuess: guessBooksSystem(rows, headerAt), accounts, skipped, warnings: [] };
}

/** Whether rows look like a chart of accounts list rather than a ledger. */
export function looksLikeChart(rows: string[][]): boolean {
  return findLedgerHeader(rows) < 0 && findChartHeader(rows) >= 0;
}

/* ------------------------------------------------------------ resolving */

export type ResolvedLine = { accountKey: string; side: "debit" | "credit"; amountCents: number; description?: string; currency?: string };
export type ResolvedEntry = { key: string; date: string; type?: string; reference?: string; memo: string; lines: ResolvedLine[]; balanced: boolean; differenceCents: number };
export type ResolvedOpening = { accountKey: string; side: "debit" | "credit"; amountCents: number };
export type LedgerResolution = {
  convention: "debit_positive" | "natural" | "debit_credit";
  entries: ResolvedEntry[];
  openingBalances: ResolvedOpening[];
  openingDate?: string;
  unbalancedCount: number;
};

function sideOf(amount: number, section: ChartSection | undefined, convention: "debit_positive" | "natural"): "debit" | "credit" {
  if (convention === "debit_positive" || !section || DEBIT_NORMAL.has(section)) return amount >= 0 ? "debit" : "credit";
  return amount >= 0 ? "credit" : "debit";
}

function resolveWith(parse: LedgerFileParse, sectionOf: (accountKey: string) => ChartSection | undefined, convention: "debit_positive" | "natural" | "debit_credit"): LedgerResolution {
  const toLine = (line: { accountKey: string; debitCents?: number; creditCents?: number; amountCents?: number }) => {
    if (line.debitCents !== undefined || line.creditCents !== undefined) {
      const net = (line.debitCents ?? 0) - (line.creditCents ?? 0);
      return { side: net >= 0 ? ("debit" as const) : ("credit" as const), amountCents: Math.abs(net) };
    }
    const amount = line.amountCents ?? 0;
    return { side: sideOf(amount, sectionOf(line.accountKey), convention === "debit_credit" ? "debit_positive" : convention), amountCents: Math.abs(amount) };
  };
  let unbalancedCount = 0;
  const entries = parse.entries.map((entry) => {
    const lines: ResolvedLine[] = entry.lines
      .map((line) => ({ accountKey: line.accountKey, ...toLine(line), ...(line.description ? { description: line.description } : {}), ...(line.currency ? { currency: line.currency } : {}) }))
      .filter((line) => line.amountCents > 0);
    // Lines in another currency balance only after conversion; the server checks them again.
    const foreign = lines.some((line) => line.currency);
    const difference = lines.reduce((sum, line) => sum + (line.side === "debit" ? line.amountCents : -line.amountCents), 0);
    const balanced = lines.length >= 2 && (difference === 0 || foreign);
    if (!balanced) unbalancedCount += 1;
    return { key: entry.key, date: entry.date, ...(entry.type ? { type: entry.type } : {}), ...(entry.reference ? { reference: entry.reference } : {}), memo: entry.memo, lines, balanced, differenceCents: foreign ? 0 : difference };
  });
  const openingBalances = parse.openingBalances
    .map((opening) => ({ accountKey: opening.accountKey, ...toLine(opening) }))
    .filter((opening) => opening.amountCents > 0);
  const openingDate = parse.openingBalances.map((opening) => opening.date).filter((date): date is string => Boolean(date)).sort()[0];
  return { convention, entries, openingBalances, ...(openingDate ? { openingDate } : {}), unbalancedCount };
}

/**
 * Turn the parsed lines into debit/credit journal lines, given each source
 * account's section (from the mapping step). With a single amount column,
 * both sign readings are tried and the one that balances more entries wins.
 */
export function resolveLedger(parse: LedgerFileParse, sectionOf: (accountKey: string) => ChartSection | undefined): LedgerResolution {
  if (parse.amountStyle === "debit_credit") return resolveWith(parse, sectionOf, "debit_credit");
  const debitPositive = resolveWith(parse, sectionOf, "debit_positive");
  if (debitPositive.unbalancedCount === 0) return debitPositive;
  const natural = resolveWith(parse, sectionOf, "natural");
  return natural.unbalancedCount < debitPositive.unbalancedCount ? natural : debitPositive;
}
