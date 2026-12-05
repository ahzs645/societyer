/** Reading bank and card statement PDFs (see read.ts) and comparing their lines with bank lines (compare.ts). */
export * from "./types";
export { readStatementPdf, checkStatementArithmetic, type ReadStatementOptions } from "./read";
export { compareStatementLines, linesInPeriod, DATE_SLACK_DAYS, type StatementComparison, type ComparableBankLine, type ComparableStatementLine } from "./compare";
export { findAmounts, balanceFromToken, formatStatementCents, type AmountToken } from "./amounts";
export { findDates, leadingDates, resolveDate, foldText } from "./dates";
export { maskAccountNumbers } from "./recognizers";
export {
  cleanStatementRead,
  compareStoredStatement,
  MAX_STORED_STATEMENT_LINES,
  type StatementPdfComparisonView,
  type StatementReadInput,
  type StoredStatementLine,
  type StoredStatementRead,
} from "./stored";
