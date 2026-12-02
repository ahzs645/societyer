/**
 * Payments Canada Standard 005 (CPA-005) AFT credit files: the fixed-width
 * 1464-character format Canadian banks and credit unions accept for bulk
 * EFT payments (payroll deposits, supplier payments, reimbursements).
 *
 * Layout (1-based positions), from Payments Canada "Standard 005: Standards
 * for the Exchange of Financial Data on AFT Files" and the bank implementation
 * guides cited in docs/finance/sending-payments.md:
 *
 *   A header   1 "A" · 2-10 record count · 11-20 originator ID · 21-24 file
 *              creation number · 25-30 creation date 0YYDDD · 31-35
 *              destination data centre · 36-55 communication area (blank) ·
 *              56-58 currency · 59-1464 blank.
 *   C credit   1 "C" · 2-10 record count · 11-20 originator ID · 21-24 file
 *              creation number · then six 240-character segments at 25, 265,
 *              505, 745, 985 and 1225 (unused segments blank).
 *   Segment    1-3 transaction type · 4-13 amount (cents) · 14-19 date funds
 *              available 0YYDDD · 20-28 institution 0IIITTTTT · 29-40 account
 *              (left-justified) · 41-62 item trace (zeros) · 63-65 stored
 *              transaction type (zeros) · 66-80 originator short name · 81-110
 *              payee name · 111-140 originator long name · 141-150
 *              originating direct clearer's user ID · 151-169 cross reference
 *              · 170-178 return institution 0IIITTTTT · 179-190 return
 *              account · 191-205 sundry information · 206-227 filler ·
 *              228-229 settlement code (blank) · 230-240 invalid data element
 *              ID (zeros).
 *   Z trailer  1 "Z" · 2-10 record count · 11-20 originator ID · 21-24 file
 *              creation number · 25-38 total debit value · 39-46 debit count
 *              · 47-60 total credit value · 61-68 credit count · 69-82 / 83-90
 *              and 91-104 / 105-112 error-correction totals (zeros) ·
 *              113-1464 blank.
 *
 * Text fields are upper-cased, limited to the characters Central 1 (BC credit
 * unions) accepts (letters, digits, space, comma, dash, period, slash) and
 * left-justified with blanks; numbers are right-justified with zeros. The
 * account number is digits only, left-justified and blank-filled, which every
 * bank variant accepts. Records end with CR LF (Central 1's upload rule). The
 * payment date may be at most 30 days back (the standard) and 45 days ahead
 * (Central 1's limit; the standard sets none). Pure and dependency-free: the bank details passed in are
 * never logged or kept.
 */

export const CPA005_RECORD_LENGTH = 1464;
export const CPA005_SEGMENT_LENGTH = 240;
export const CPA005_SEGMENTS_PER_RECORD = 6;
const PREFIX_LENGTH = 24;
const MAX_AMOUNT_CENTS = 9_999_999_999; // 10 digits
const MAX_FILE_TOTAL_CENTS = 99_999_999_999_999; // 14 digits

/** CPA transaction codes Societyer uses (Payments Canada Standard 007). */
export const CPA_TRANSACTION_CODES = {
  payroll: "200",
  miscellaneous: "450",
  expensePayment: "452",
  accountsPayable: "460",
} as const;

export type Cpa005Banking = {
  /** Three-digit financial institution number (e.g. 809 for Central 1 credit unions). */
  institution: string;
  /** Five-digit branch transit number. */
  transit: string;
  /** Account number, digits only, up to 12. */
  account: string;
};

export type Cpa005Payment = {
  amountCents: number;
  payeeName: string;
  banking: Cpa005Banking;
  /** Shown on the originator's return items; up to 19 characters. */
  crossReference: string;
  /** Three-digit CPA transaction code; defaults to the file's. */
  transactionCode?: string;
  /** Free text the payee's bank may show; up to 15 characters. */
  sundry?: string;
};

export type Cpa005Header = {
  /** Originator (client) ID the bank assigned, up to 10 characters. */
  originatorId: string;
  /** 1–9999, unique per originator; the bank rejects a repeat. */
  fileCreationNumber: number;
  /** ISO date the file is made. */
  creationDate: string;
  /** ISO date the funds should reach payees. */
  dueDate: string;
  /** Five-digit destination data centre code from the bank. */
  destinationDataCentre: string;
  currency: "CAD" | "USD";
  /** Up to 15 characters; shown on payees' statements. */
  originatorShortName: string;
  /** Up to 30 characters. */
  originatorLongName: string;
  /** Where returned (rejected) items go: the originator's own account. */
  returnBanking: Cpa005Banking;
  /** Default CPA transaction code for the file. */
  transactionCode: string;
};

export type Cpa005Issue = { field: string; message: string; index?: number };

const DIGITS = /^\d+$/;

/** Upper-case, accents folded, only characters banks accept in CPA text fields. */
export function cpaText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/&/g, " AND ")
    .replace(/[^A-Z0-9 .,/-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function alpha(value: string, length: number): string {
  return cpaText(value).slice(0, length).padEnd(length, " ");
}

function rawAlpha(value: string, length: number): string {
  return value.slice(0, length).padEnd(length, " ");
}

function numeric(value: number | string, length: number): string {
  const text = typeof value === "number" ? String(Math.trunc(value)) : value;
  if (!DIGITS.test(text) || text.length > length) throw new Error(`CPA-005: ${text} does not fit ${length} digits.`);
  return text.padStart(length, "0");
}

/** "0YYDDD": a zero, the two-digit year and the day of the year. */
export function cpaJulianDate(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) throw new Error(`CPA-005: ${isoDate} is not a date.`);
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const start = Date.UTC(year, 0, 1);
  const at = Date.UTC(year, month - 1, day);
  const dayOfYear = Math.round((at - start) / 86_400_000) + 1;
  return `0${String(year % 100).padStart(2, "0")}${String(dayOfYear).padStart(3, "0")}`;
}

/** "0IIITTTTT": institution and transit as one nine-digit routing field. */
export function cpaInstitutionId(banking: Cpa005Banking): string {
  return `0${banking.institution}${banking.transit}`;
}

/** Problems with one set of bank details (never echoes the numbers). */
export function bankingIssues(banking: Partial<Cpa005Banking>, field = "banking"): Cpa005Issue[] {
  const issues: Cpa005Issue[] = [];
  const institution = (banking.institution ?? "").trim();
  const transit = (banking.transit ?? "").trim();
  const account = (banking.account ?? "").trim();
  if (!/^\d{3}$/.test(institution)) issues.push({ field: `${field}.institution`, message: "The institution number is three digits." });
  if (!/^\d{5}$/.test(transit)) issues.push({ field: `${field}.transit`, message: "The transit (branch) number is five digits." });
  if (!/^\d{1,12}$/.test(account)) issues.push({ field: `${field}.account`, message: "The account number is 1 to 12 digits, with no spaces or dashes." });
  return issues;
}

/** Digits only, as typed with spaces or dashes. */
export function normalizeBanking(input: Partial<Cpa005Banking>): Cpa005Banking {
  const digits = (value: string | undefined) => (value ?? "").replace(/[\s-]/g, "");
  return { institution: digits(input.institution), transit: digits(input.transit), account: digits(input.account) };
}

/** What may be shown on screen: institution, last two of the transit and last four of the account. */
export function maskBanking(banking: Cpa005Banking): { institution: string; transitMasked: string; accountMasked: string; summary: string } {
  const transitMasked = `•••${banking.transit.slice(-2)}`;
  const accountMasked = `••••${banking.account.slice(-4)}`;
  return { institution: banking.institution, transitMasked, accountMasked, summary: `${banking.institution} · ${transitMasked} · ${accountMasked}` };
}

export function validateCpa005(header: Cpa005Header, payments: readonly Cpa005Payment[]): Cpa005Issue[] {
  const issues: Cpa005Issue[] = [];
  if (!header.originatorId.trim() || header.originatorId.trim().length > 10 || !/^[A-Za-z0-9]+$/.test(header.originatorId.trim())) {
    issues.push({ field: "originatorId", message: "Enter the originator ID your bank gave you (up to 10 letters or digits)." });
  }
  if (!Number.isInteger(header.fileCreationNumber) || header.fileCreationNumber < 1 || header.fileCreationNumber > 9999) {
    issues.push({ field: "fileCreationNumber", message: "The file number must be between 1 and 9999." });
  }
  if (!/^\d{5}$/.test(header.destinationDataCentre)) issues.push({ field: "destinationDataCentre", message: "The destination data centre is the five-digit code from your bank." });
  if (header.currency !== "CAD" && header.currency !== "USD") issues.push({ field: "currency", message: "CPA-005 files are in CAD or USD." });
  if (!cpaText(header.originatorShortName)) issues.push({ field: "originatorShortName", message: "Enter the short name payees see on their statement." });
  if (!cpaText(header.originatorLongName)) issues.push({ field: "originatorLongName", message: "Enter the organization's name." });
  if (!/^\d{3}$/.test(header.transactionCode)) issues.push({ field: "transactionCode", message: "The transaction code is three digits." });
  for (const date of [header.creationDate, header.dueDate]) {
    try { cpaJulianDate(date); } catch { issues.push({ field: date === header.dueDate ? "dueDate" : "creationDate", message: "Choose a valid date." }); }
  }
  const days = (Date.parse(`${header.dueDate}T00:00:00Z`) - Date.parse(`${header.creationDate}T00:00:00Z`)) / 86_400_000;
  if (days < -30) issues.push({ field: "dueDate", message: "Banks refuse a payment date more than 30 days before the file date." });
  if (days > 45) issues.push({ field: "dueDate", message: "Choose a payment date at most 45 days after the file date." });
  issues.push(...bankingIssues(header.returnBanking, "returnBanking"));
  if (!payments.length) issues.push({ field: "payments", message: "Add at least one payment." });
  let total = 0;
  payments.forEach((payment, index) => {
    if (!Number.isSafeInteger(payment.amountCents) || payment.amountCents <= 0 || payment.amountCents > MAX_AMOUNT_CENTS) {
      issues.push({ field: "amountCents", index, message: "Each payment must be more than $0 and at most $99,999,999.99." });
    }
    if (!cpaText(payment.payeeName)) issues.push({ field: "payeeName", index, message: "Each payment needs a payee name." });
    if (payment.transactionCode && !/^\d{3}$/.test(payment.transactionCode)) issues.push({ field: "transactionCode", index, message: "The transaction code is three digits." });
    issues.push(...bankingIssues(payment.banking).map((issue) => ({ ...issue, index })));
    total += Math.max(0, payment.amountCents);
  });
  if (total > MAX_FILE_TOTAL_CENTS) issues.push({ field: "payments", message: "The file total is too large for one CPA-005 file." });
  return issues;
}

function segment(header: Cpa005Header, payment: Cpa005Payment): string {
  const value = [
    numeric(payment.transactionCode ?? header.transactionCode, 3),
    numeric(payment.amountCents, 10),
    cpaJulianDate(header.dueDate),
    numeric(cpaInstitutionId(payment.banking), 9),
    rawAlpha(payment.banking.account, 12),
    "0".repeat(22),
    "000",
    alpha(header.originatorShortName, 15),
    alpha(payment.payeeName, 30),
    alpha(header.originatorLongName, 30),
    rawAlpha(header.originatorId.trim().toUpperCase(), 10),
    alpha(payment.crossReference, 19),
    numeric(cpaInstitutionId(header.returnBanking), 9),
    rawAlpha(header.returnBanking.account, 12),
    alpha(payment.sundry ?? "", 15),
    " ".repeat(22),
    "  ",
    "0".repeat(11),
  ].join("");
  if (value.length !== CPA005_SEGMENT_LENGTH) throw new Error(`CPA-005: segment is ${value.length} characters.`);
  return value;
}

function prefix(type: "A" | "C" | "Z", count: number, header: Cpa005Header): string {
  return `${type}${numeric(count, 9)}${rawAlpha(header.originatorId.trim().toUpperCase(), 10)}${numeric(header.fileCreationNumber, 4)}`;
}

export type Cpa005File = { content: string; recordCount: number; creditCount: number; totalCents: number };

/** The whole file. Throws with the first problem when validation fails. */
export function buildCpa005File(header: Cpa005Header, payments: readonly Cpa005Payment[]): Cpa005File {
  const issues = validateCpa005(header, payments);
  if (issues.length) throw new Error(issues[0].message);
  const records: string[] = [];
  const header0 = `${prefix("A", 1, header)}${cpaJulianDate(header.creationDate)}${numeric(header.destinationDataCentre, 5)}${" ".repeat(20)}${header.currency}`;
  records.push(header0.padEnd(CPA005_RECORD_LENGTH, " "));
  for (let index = 0; index < payments.length; index += CPA005_SEGMENTS_PER_RECORD) {
    const chunk = payments.slice(index, index + CPA005_SEGMENTS_PER_RECORD);
    const body = chunk.map((payment) => segment(header, payment)).join("");
    records.push(`${prefix("C", records.length + 1, header)}${body}`.padEnd(CPA005_RECORD_LENGTH, " "));
  }
  const totalCents = payments.reduce((sum, payment) => sum + payment.amountCents, 0);
  const trailer = `${prefix("Z", records.length + 1, header)}${numeric(0, 14)}${numeric(0, 8)}${numeric(totalCents, 14)}${numeric(payments.length, 8)}${numeric(0, 14)}${numeric(0, 8)}${numeric(0, 14)}${numeric(0, 8)}`;
  records.push(trailer.padEnd(CPA005_RECORD_LENGTH, " "));
  for (const record of records) if (record.length !== CPA005_RECORD_LENGTH) throw new Error("CPA-005: a record is not 1464 characters.");
  return { content: `${records.join("\r\n")}\r\n`, recordCount: records.length, creditCount: payments.length, totalCents };
}

/** Read a file back (for checks and a preview): the header, every credit segment and the trailer. */
export function parseCpa005File(content: string) {
  const records = content.split("\r\n").filter((line) => line.length);
  const field = (record: string, start: number, length: number) => record.slice(start - 1, start - 1 + length);
  const header = records[0];
  const trailer = records[records.length - 1];
  const credits: Array<{ transactionCode: string; amountCents: number; dueJulian: string; institutionId: string; account: string; payeeName: string; crossReference: string; shortName: string; longName: string; returnInstitutionId: string; returnAccount: string }> = [];
  for (const record of records.slice(1, -1)) {
    for (let index = 0; index < CPA005_SEGMENTS_PER_RECORD; index += 1) {
      const start = PREFIX_LENGTH + 1 + index * CPA005_SEGMENT_LENGTH;
      const seg = record.slice(start - 1, start - 1 + CPA005_SEGMENT_LENGTH);
      if (!seg.trim()) continue;
      credits.push({
        transactionCode: field(seg, 1, 3),
        amountCents: Number(field(seg, 4, 10)),
        dueJulian: field(seg, 14, 6),
        institutionId: field(seg, 20, 9),
        account: field(seg, 29, 12).trim(),
        shortName: field(seg, 66, 15).trim(),
        payeeName: field(seg, 81, 30).trim(),
        longName: field(seg, 111, 30).trim(),
        crossReference: field(seg, 151, 19).trim(),
        returnInstitutionId: field(seg, 170, 9),
        returnAccount: field(seg, 179, 12).trim(),
      });
    }
  }
  return {
    records,
    header: {
      type: field(header, 1, 1),
      count: Number(field(header, 2, 9)),
      originatorId: field(header, 11, 10).trim(),
      fileCreationNumber: Number(field(header, 21, 4)),
      creationJulian: field(header, 25, 6),
      destinationDataCentre: field(header, 31, 5),
      currency: field(header, 56, 3),
    },
    credits,
    trailer: {
      type: field(trailer, 1, 1),
      count: Number(field(trailer, 2, 9)),
      debitTotalCents: Number(field(trailer, 25, 14)),
      debitCount: Number(field(trailer, 39, 8)),
      creditTotalCents: Number(field(trailer, 47, 14)),
      creditCount: Number(field(trailer, 61, 8)),
    },
  };
}
