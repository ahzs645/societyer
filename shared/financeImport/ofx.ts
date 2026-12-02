/**
 * OFX statement reader for bank and credit-card downloads: OFX 1.x (SGML,
 * closing tags optional), OFX 2.x (XML), Quicken's QFX and QuickBooks' QBO
 * (both OFX with an Intuit bank id). Hand-written so no dependency sees the
 * untrusted file; bounded in size, depth and transaction count.
 *
 * Amounts are signed from the account holder's side, as OFX defines them:
 * negative is money out (a withdrawal, or a card purchase), positive is money
 * in. That matches `financialTransactions.amountCents`.
 */
import { MAX_CELL_CHARS, parseMoneyCents } from "./tabular";

export const OFX_LIMITS = { maxChars: 5_000_000, maxTransactions: 50_000, maxDepth: 40, maxStatements: 20 };

export type OfxTransaction = {
  fitId?: string;
  type?: string;
  date: string;
  userDate?: string;
  amountCents: number;
  name?: string;
  memo?: string;
  checkNumber?: string;
  referenceNumber?: string;
  /** NAME and MEMO joined, for the transaction description. */
  description: string;
};

export type OfxStatement = {
  kind: "bank" | "creditcard";
  currency?: string;
  bankId?: string;
  branchId?: string;
  /** The account number as written in the file. Shown only as its last four digits. */
  accountId?: string;
  accountType?: string;
  startDate?: string;
  endDate?: string;
  ledgerBalanceCents?: number;
  ledgerBalanceDate?: string;
  availableBalanceCents?: number;
  transactions: OfxTransaction[];
};

export type OfxFile = {
  version: "sgml" | "xml";
  /** QBO and QFX files carry Intuit's bank id; shown as a hint only. */
  intuitBankId?: string;
  organization?: string;
  statements: OfxStatement[];
  warnings: string[];
};

type OfxNode = { name: string; value?: string; children: OfxNode[] };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const point = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(point) && point > 0 && point < 0x110000 ? String.fromCodePoint(point) : "";
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

/** Whether text looks like an OFX/QFX/QBO file (header or an <OFX> element). */
export function looksLikeOfx(text: string): boolean {
  const head = text.slice(0, 4000).replace(/^﻿/, "");
  return /OFXHEADER\s*[:=]/i.test(head) || /<\?OFX\b/i.test(head) || /<OFX>/i.test(head);
}

function parseTree(body: string): OfxNode {
  const root: OfxNode = { name: "#root", children: [] };
  const stack: OfxNode[] = [root];
  const tag = /<(\/?)([A-Za-z0-9_.]+)(?:\s[^>]*)?>([^<]*)/g;
  let match: RegExpExecArray | null;
  let count = 0;
  while ((match = tag.exec(body))) {
    if (++count > 2_000_000) throw new Error("The OFX file has too many elements.");
    const closing = match[1] === "/";
    const name = match[2].toUpperCase();
    const text = match[3];
    const top = stack[stack.length - 1];
    if (closing) {
      // Close the nearest open element of that name; SGML leaves may never close.
      const at = stack.map((node) => node.name).lastIndexOf(name);
      if (at > 0) stack.length = at;
      continue;
    }
    const value = decodeEntities(text).trim();
    if (value) {
      top.children.push({ name, value: value.length > MAX_CELL_CHARS ? value.slice(0, MAX_CELL_CHARS) : value, children: [] });
      // An XML leaf closes right after its text; skip that closing tag.
      const next = new RegExp(`^</${name}>`, "i");
      const rest = body.slice(tag.lastIndex, tag.lastIndex + name.length + 3);
      if (next.test(rest)) tag.lastIndex += name.length + 3;
      continue;
    }
    const node: OfxNode = { name, children: [] };
    top.children.push(node);
    if (stack.length >= OFX_LIMITS.maxDepth) throw new Error("The OFX file is nested too deeply.");
    stack.push(node);
  }
  return root;
}

function child(node: OfxNode | undefined, name: string): OfxNode | undefined {
  return node?.children.find((entry) => entry.name === name);
}
function value(node: OfxNode | undefined, name: string): string | undefined {
  const found = child(node, name)?.value;
  return found === undefined || found === "" ? undefined : found;
}
function findAll(node: OfxNode, name: string, out: OfxNode[] = [], depth = 0): OfxNode[] {
  if (depth > OFX_LIMITS.maxDepth) return out;
  for (const entry of node.children) {
    if (entry.name === name) out.push(entry);
    else if (entry.children.length) findAll(entry, name, out, depth + 1);
  }
  return out;
}

/** OFX date-time (`YYYYMMDD[HHMMSS[.XXX]][[-5:EST]]`) to its calendar day. */
export function ofxDate(raw: string | undefined): string | undefined {
  const match = /^(\d{4})(\d{2})(\d{2})/.exec(String(raw ?? "").trim());
  if (!match) return undefined;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return undefined;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function amount(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  // OFX amounts use a dot (or, rarely, a comma) for decimals and a leading sign.
  const cents = parseMoneyCents(raw.replace(/^\+/, ""));
  return cents === null ? undefined : cents;
}

function readStatement(node: OfxNode, kind: OfxStatement["kind"], warnings: string[]): OfxStatement {
  const from = child(node, kind === "bank" ? "BANKACCTFROM" : "CCACCTFROM");
  const list = child(node, "BANKTRANLIST");
  const ledger = child(node, "LEDGERBAL");
  const available = child(node, "AVAILBAL");
  const transactions: OfxTransaction[] = [];
  let skipped = 0;
  for (const row of list?.children.filter((entry) => entry.name === "STMTTRN") ?? []) {
    const date = ofxDate(value(row, "DTPOSTED")) ?? ofxDate(value(row, "DTUSER"));
    const cents = amount(value(row, "TRNAMT"));
    if (!date || cents === undefined) {
      skipped += 1;
      continue;
    }
    const payee = child(row, "PAYEE");
    const name = value(row, "NAME") ?? value(payee, "NAME");
    const memo = value(row, "MEMO");
    const description = [name, memo && memo !== name ? memo : undefined].filter(Boolean).join(" · ") || value(row, "TRNTYPE") || "Bank transaction";
    transactions.push({
      fitId: value(row, "FITID"),
      type: value(row, "TRNTYPE"),
      date,
      userDate: ofxDate(value(row, "DTUSER")),
      amountCents: cents,
      name,
      memo,
      checkNumber: value(row, "CHECKNUM"),
      referenceNumber: value(row, "REFNUM"),
      description,
    });
  }
  if (skipped) warnings.push(`${skipped} transaction${skipped === 1 ? "" : "s"} without a readable date or amount ${skipped === 1 ? "was" : "were"} left out.`);
  return {
    kind,
    currency: value(node, "CURDEF")?.toUpperCase(),
    bankId: value(from, "BANKID"),
    branchId: value(from, "BRANCHID"),
    accountId: value(from, "ACCTID"),
    accountType: value(from, "ACCTTYPE") ?? (kind === "creditcard" ? "CREDITCARD" : undefined),
    startDate: ofxDate(value(list, "DTSTART")),
    endDate: ofxDate(value(list, "DTEND")),
    ledgerBalanceCents: amount(value(ledger, "BALAMT")),
    ledgerBalanceDate: ofxDate(value(ledger, "DTASOF")),
    availableBalanceCents: amount(value(available, "BALAMT")),
    transactions,
  };
}

/** Read an OFX, QFX or QBO file. Throws a plain message when it isn't one. */
export function parseOfx(text: string): OfxFile {
  if (typeof text !== "string") throw new Error("The file could not be read as text.");
  if (text.length > OFX_LIMITS.maxChars) throw new Error("The file is too large (over 5 MB). Download a shorter date range.");
  const source = text.replace(/^﻿/, "");
  if (!looksLikeOfx(source)) throw new Error("This doesn't look like an OFX, QFX or QBO file.");
  const start = source.search(/<OFX>/i);
  if (start < 0) throw new Error("The file has no <OFX> section. It may be cut off.");
  const header = source.slice(0, start);
  const version: OfxFile["version"] = /<\?xml|<\?OFX/i.test(header) ? "xml" : "sgml";
  const root = parseTree(source.slice(start));
  const warnings: string[] = [];
  const statements: OfxStatement[] = [];
  for (const node of findAll(root, "STMTRS")) statements.push(readStatement(node, "bank", warnings));
  for (const node of findAll(root, "CCSTMTRS")) statements.push(readStatement(node, "creditcard", warnings));
  if (findAll(root, "INVSTMTRS").length) warnings.push("Investment statements in this file were left out.");
  if (statements.length > OFX_LIMITS.maxStatements) throw new Error("The file has too many accounts in it.");
  const total = statements.reduce((sum, statement) => sum + statement.transactions.length, 0);
  if (total > OFX_LIMITS.maxTransactions) throw new Error(`The file has more than ${OFX_LIMITS.maxTransactions.toLocaleString("en-CA")} transactions. Download a shorter date range.`);
  if (!statements.length) {
    const status = findAll(root, "STATUS")[0];
    const message = value(status, "MESSAGE");
    throw new Error(message ? `The bank's file has no statement: ${message}` : "The file has no bank or credit card statement in it.");
  }
  const signon = findAll(root, "SONRS")[0];
  return {
    version,
    intuitBankId: value(signon, "INTU.BID") ?? (/INTU\.BID[:>]\s*(\w+)/i.exec(source.slice(0, 20_000))?.[1]),
    organization: value(child(signon, "FI"), "ORG"),
    statements,
    warnings,
  };
}

/** The last four digits of an account number, for display. */
export function lastFourDigits(accountId: string | undefined): string | undefined {
  const digits = String(accountId ?? "").replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(-4) : undefined;
}
