import type { BankAccountFeed, BankAccountKind, BankAccountSource, BankAccountStatus, BankAccountTab } from "../../../../shared/bankAccounts";

/** One row of bankAccounts.overview. */
export type BankAccountRow = {
  _id: string;
  name: string;
  code?: string;
  accountType: string;
  kind: BankAccountKind;
  kindLabel: string;
  currency: string;
  isRestricted: boolean;
  institution?: string;
  lastFour?: string;
  source: BankAccountSource;
  sourceLabel: string;
  /** Whether anything keeps it up to date: a live connection, a one-time import, or by hand. */
  feed: BankAccountFeed;
  status: BankAccountStatus;
  statusLabel: string;
  statusReasons: string[];
  /** What the status means, in a sentence. */
  statusNote: string;
  connectionId?: string;
  connectionStatus?: string;
  canSync: boolean;
  /** Last sync of a live connection. */
  lastSyncAtISO?: string;
  /** When an imported copy was taken. */
  importedAtISO?: string;
  lastActivityDate?: string;
  /** A personal card or account someone used for the organization: whose it is. */
  paidByName?: string;
  /** Set on an account merged into another (an archived tombstone). */
  mergedInto?: { _id: string; name: string; mergeId?: string; mergedAtISO?: string };
  /** Accounts merged into this one, newest last. */
  mergedFrom: Array<{ mergeId: string; name: string; mergedAtISO: string; mergedByName: string; transactionCount: number }>;
  transactionCount: number;
  balanceCents: number;
  openingBalanceCents?: number;
  openingDate?: string;
  ledgerAccount: { _id: string; label: string; isSelf: boolean } | null;
  reconciledThrough?: string;
  archived: boolean;
  archivedAtISO?: string;
  groupName?: string;
  /** Set on a sub-account, which lists right under its parent. */
  parentAccountId?: string;
  parentName?: string;
};

export type BankAccountsOverview = {
  rows: BankAccountRow[];
  counts: Record<BankAccountTab, number>;
  archivedCount: number;
  totalBalanceCents: number;
  ledgerOptions: Array<{ _id: string; label: string; accountType: string; inUse: boolean }>;
  usedCodes: string[];
  waveConnection: { _id: string; status: string; lastSyncAtISO?: string; lastError?: string; demo: boolean; accountLabel?: string; live: boolean } | null;
};

/** bankAccounts.transactions: one page of an account's bank lines, newest first. */
export type BankAccountTransactionsPage = {
  accountId: string;
  total: number;
  truncated: boolean;
  offset: number;
  nextOffset: number | null;
  moneyInCents: number;
  moneyOutCents: number;
  rows: Array<{
    _id: string;
    date: string;
    description: string;
    counterparty?: string;
    category?: string;
    amountCents: number;
    reconciled: boolean;
    hasReceipt: boolean;
    matchedKind?: string;
    mergedFromName?: string;
  }>;
};

/** bankAccounts.mergePreview. */
export type BankAccountMergePreview = {
  error: string | null;
  sourceName: string;
  targetName: string;
  transactionCount: number;
  journalLineCount: number;
  statementCount: number;
  subAccountCount: number;
  likelyDuplicates: number;
  dateRange: { from: string; to: string } | null;
};

export function errorMessage(error: unknown): string | undefined {
  return error instanceof Error && error.message ? error.message : undefined;
}
