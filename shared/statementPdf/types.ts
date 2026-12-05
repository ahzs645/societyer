/**
 * Shapes shared by the bank and card statement PDF reader
 * (shared/statementPdf/*). Pure TypeScript: no Convex, DOM or Node imports.
 */

/** One positioned piece of text from a PDF text layer, in PDF points (y grows upwards). */
export type StatementTextItem = { str: string; x: number; y: number; w: number; h?: number };

/** One page of a statement as its text layer gives it. */
export type StatementPageInput = { page: number; items: StatementTextItem[] };

/** A run of text on a line, separated from the next by a wide gap (a table cell). */
export type StatementCell = { text: string; x0: number; x1: number };

/** A line of text rebuilt from positioned items. */
export type StatementLine = { page: number; y: number; text: string; cells: StatementCell[] };

/** A value read from the statement, with the line it came from and how sure the reader is (0..1). */
export type ReadValue<T> = { value: T; text: string; page: number; confidence: number };

export type StatementKind = "bank" | "card";

export const STATEMENT_FIELD_KEYS = [
  "institution",
  "accountDigits",
  "periodStart",
  "periodEnd",
  "openingBalanceCents",
  "closingBalanceCents",
  "depositsTotalCents",
  "withdrawalsTotalCents",
] as const;
export type StatementFieldKey = (typeof STATEMENT_FIELD_KEYS)[number];

export type StatementFields = {
  institution?: ReadValue<string>;
  /** The last digits of the account or card number (never the whole number). */
  accountDigits?: ReadValue<string>;
  periodStart?: ReadValue<string>;
  periodEnd?: ReadValue<string>;
  /** Balances in the app's sign convention: a card balance owed is negative. */
  openingBalanceCents?: ReadValue<number>;
  closingBalanceCents?: ReadValue<number>;
  /** Money in (deposits, or payments and credits on a card), as printed: positive. */
  depositsTotalCents?: ReadValue<number>;
  /** Money out (withdrawals, or purchases and charges on a card), as printed: positive. */
  withdrawalsTotalCents?: ReadValue<number>;
};

/** One transaction line of the statement. */
export type StatementPdfLine = {
  date: string;
  description: string;
  /** Signed as bank lines are: negative is money out (a withdrawal or a card purchase). */
  amountCents: number;
  /** The running balance printed on the line, in the app's sign convention. */
  balanceCents?: number;
  text: string;
  page: number;
  confidence: number;
};

export type StatementCheckStatus = "balanced" | "off" | "no_lines" | "no_balances";

/** Opening balance plus the lines read should equal the closing balance. */
export type StatementCheck = {
  status: StatementCheckStatus;
  depositsCents: number;
  withdrawalsCents: number;
  /** Opening balance plus every line, when the opening balance is known. */
  computedClosingCents?: number;
  /** Closing balance less the computed closing balance (zero when balanced). */
  differenceCents?: number;
  message: string;
};

export type StatementReading = {
  kind: StatementKind;
  /** What the text itself looks like, when it says (a card statement, a bank statement). */
  detectedKind?: StatementKind;
  fields: StatementFields;
  /** Why a field could not be read, for every field without a value. */
  unread: Partial<Record<StatementFieldKey, string>>;
  lines: StatementPdfLine[];
  check: StatementCheck;
  /** True only when the check balanced: the lines can then be compared with bank lines. */
  linesReliable: boolean;
  notes: string[];
  pageCount: number;
  /** No page had a text layer (a scan). */
  scanned: boolean;
};
