import type { EarlierStatementBlocker, PeriodStatus } from "../../../../shared/reconciliationPeriods";
import type { StatementPdfComparisonView, StoredStatementRead } from "../../../../shared/statementPdf/stored";

export type ReconAccount = {
  _id: string;
  name: string;
  code?: string;
  accountType?: string;
  currency: string;
  balanceCents: number;
  hasActivity: boolean;
  /** Counted up to 1,000; `transactionCountMore` when there are more. */
  transactionCount: number;
  transactionCountMore?: boolean;
  periodCount: number;
  latestStatus?: PeriodStatus;
  latestEndDate?: string;
  lastReconciledThrough?: string;
  openPeriodId?: string;
  outOfBalanceCount: number;
  nextStartDate?: string;
  nextBeginningBalanceCents?: number;
  needsOpeningBalance: boolean;
} & ReconAccountExtras;

export type ReconPeriod = {
  _id: string;
  accountId: string;
  accountName: string;
  startDate: string;
  endDate: string;
  openingBalanceCents?: number;
  endingBalanceCents: number;
  statementDocumentId?: string;
  status: string;
  effectiveStatus: PeriodStatus;
  completedAtISO?: string;
  completedByName?: string;
  outOfBalanceAtISO?: string;
  outOfBalanceByName?: string;
  outOfBalanceNote?: string;
  /** Set on an open statement when an earlier one must be finished or fixed first. */
  blockedBy?: EarlierStatementBlocker;
  notes?: string;
  beginningBalanceCents: number;
  clearedDepositsCents: number;
  clearedPaymentsCents: number;
  clearedBalanceCents: number;
  differenceCents: number;
  clearedCount: number;
  unclearedCount: number;
  transactionCount: number;
  transactionIds: string[];
  /** Started from a statement PDF. */
  hasStatementRead?: boolean;
};

export type ReconPeriodsData = { accounts: ReconAccount[]; periods: ReconPeriod[] };

/** reconciliation.periods account rows also carry the Accounts page's opening balance. */
export type ReconAccountExtras = {
  suggestedOpeningBalanceCents?: number;
  suggestedStartDate?: string;
  archived?: boolean;
  /** From the Accounts page, to match a statement PDF to its account. */
  institution?: string;
  lastFour?: string;
};

export type MonthStatusRow = {
  month: string;
  kind: "reconciled" | "in_progress" | "not_started" | "difference" | "upcoming";
  label: string;
  differenceCents?: number;
  auto?: boolean;
  periodId?: string;
  transactionCount: number;
};

export type MonthLine = {
  _id: string;
  date: string;
  description: string;
  counterparty?: string;
  amountCents: number;
  balanceCents: number;
  reconciled: boolean;
  matchedKind?: string;
  reconciliationNote?: string;
  ledgerLabel?: string;
  hasReceipt: boolean;
};

export type MonthDetail = {
  month: string;
  start: string;
  end: string;
  openingBalanceCents: number;
  feedEndingBalanceCents: number;
  lines: MonthLine[];
  period: {
    _id: string;
    startDate: string;
    endDate: string;
    status: string;
    effectiveStatus: PeriodStatus;
    beginningBalanceCents: number;
    clearedBalanceCents: number;
    endingBalanceCents: number;
    differenceCents: number;
    clearedCount: number;
    transactionCount: number;
    unclearedCount: number;
    completedAtISO?: string;
    completedByName?: string;
    blockedBy?: EarlierStatementBlocker;
  } | null;
  statementDocument: { _id: string; title: string; fileName?: string } | null;
  autoReconcile: { ready: boolean; projectedDifferenceCents: number; toClearIds: string[]; blockingCount: number; reason?: string } | null;
};

export type AccountMonthsData = {
  account: { _id: string; name: string; code?: string; currency: string };
  year: number;
  years: number[];
  months: MonthStatusRow[];
  currentBalanceCents: number;
  detail: MonthDetail | null;
};

/** reconciliation.statement: one statement against the books (shared/reconciliationBooks.ts). */
export type StatementBookItem = {
  journalLineId: string;
  journalEntryId: string;
  date: string;
  description: string;
  amountCents: number;
  kind: "payment" | "deposit";
  source?: string;
  /** The journal entry's number ("JE-000123"), when it has one. */
  entryNumber?: string;
  clearingTransactionId?: string;
  clearingDate?: string;
};

export type StatementUnrecordedRow = {
  transactionId: string;
  date: string;
  statementDate: string;
  description: string;
  amountCents: number;
  unrecordedCents: number;
  reason: "not_recorded" | "recorded_later" | "amount_differs";
  inThisStatement: boolean;
};

export type StatementBooks = {
  statementEndingBalanceCents: number;
  outstandingPaymentsCents: number;
  depositsInTransitCents: number;
  adjustedBankBalanceCents: number;
  bookBalanceCents: number;
  differenceCents: number;
  notRecordedCents: number;
  outstanding: StatementBookItem[];
  notRecorded: StatementUnrecordedRow[];
  clearedHereIds: string[];
  clearedHere: StatementBookItem[];
  fingerprint: string;
};

/** The report kept with a statement completed after reports existed. */
export type StoredReconciliationReport = {
  generatedAtISO: string;
  completedByName: string;
  beginningBalanceCents: number;
  clearedDepositsCents: number;
  clearedPaymentsCents: number;
  clearedBalanceCents: number;
  statementEndingBalanceCents: number;
  statementDifferenceCents: number;
  transactionCount: number;
  ledgerAccountId?: string;
  ledgerAccountLabel?: string;
  booksCompared: boolean;
  outstandingPaymentsCents?: number;
  depositsInTransitCents?: number;
  adjustedBankBalanceCents?: number;
  bookBalanceCents?: number;
  differenceCents?: number;
  outstanding?: Array<{ journalLineId: string; journalEntryId: string; date: string; description: string; amountCents: number }>;
  outstandingCount?: number;
};

export type StatementNeighbour = { _id: string; startDate: string; endDate: string; status: PeriodStatus } | null;

export type StatementBankRow = {
  _id: string;
  date: string;
  statementDate: string;
  moved: boolean;
  description: string;
  counterparty?: string;
  amountCents: number;
  cleared: boolean;
  /** Null when the statement isn't compared with the books. */
  recorded: boolean | null;
  matchedKind?: string;
};

export type StatementData = {
  period: {
    _id: string;
    accountId: string;
    startDate: string;
    endDate: string;
    status: string;
    effectiveStatus: PeriodStatus;
    beginningBalanceCents: number;
    endingBalanceCents: number;
    clearedDepositsCents: number;
    clearedPaymentsCents: number;
    clearedBalanceCents: number;
    differenceCents: number;
    clearedCount: number;
    unclearedCount: number;
    transactionCount: number;
    completedAtISO?: string;
    completedByName?: string;
    statementDocumentId?: string;
    blockedBy?: EarlierStatementBlocker;
  };
  account: { _id: string; name: string; code?: string; currency: string };
  ledger: { _id: string; label: string; isSelf: boolean } | null;
  books: StatementBooks | null;
  booksUnavailable?: string;
  booksChangedSinceCompletion: boolean;
  report: StoredReconciliationReport | null;
  bankRows: StatementBankRow[];
  previousPeriod: StatementNeighbour;
  nextPeriod: StatementNeighbour;
  /** The statement PDF the reconciliation was started from, with its lines compared when they added up. */
  statementPdf?: StatementPdfData | null;
};

/** reconciliation.statement's `statementPdf` (shared/statementPdf/stored.ts). */
export type StatementPdfData = Omit<StoredStatementRead, "lines"> & { comparison: StatementPdfComparisonView | null };
