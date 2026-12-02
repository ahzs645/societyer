import type { PayableSourceStatus, PayableItemPart } from "../../../shared/payables/contract";
import type { MatchConfidence, MatchKind } from "../../../shared/payables/matching";
import type { PayableAllocation, PayableIssue, PayeePeriodRow } from "../../../shared/payables/consolidation";

/** What payables:workspace returns (shared/functions/payables.ts). */

export type PayableTransactionView = {
  _id: string;
  date: string;
  description: string;
  counterparty?: string;
  method?: string;
  amountCents: number;
  matchedKind?: string;
  accountLabel?: string;
};

export type PayableImportView = {
  _id: string;
  fileName?: string;
  contentHash?: string;
  itemCount: number;
  addedCount: number;
  updatedCount: number;
  unchangedCount: number;
  skippedCount: number;
  importedAtISO: string;
  importedByName?: string;
};

export type PayableSourceView = {
  _id: string;
  adapterId: string;
  adapterLabel: string;
  name: string;
  status: string;
  lastImportAtISO?: string;
  itemCount: number;
  imports: PayableImportView[];
};

export type PayableItemView = {
  _id: string;
  sourceId: string;
  sourceName: string;
  payeeKey: string;
  payeeName: string;
  amountCents: number;
  currency: string;
  openCents: number;
  description: string;
  group?: string;
  earnedOn?: string;
  sourceStatus: PayableSourceStatus;
  paidOn?: string;
  paymentReference?: string;
  parts?: PayableItemPart[];
  matchId?: string;
};

export type PayableSuggestionView = {
  key: string;
  transactionId: string;
  itemIds: string[];
  kind: MatchKind;
  confidence: MatchConfidence;
  score: number;
  paidCents: number;
  itemsCents: number;
  reasons: string[];
  transaction: PayableTransactionView;
};

export type PayableConfirmedView = {
  _id: string;
  transactionId: string;
  transaction: PayableTransactionView | null;
  itemIds: string[];
  kind?: string;
  paidCents: number;
  itemsCents: number;
  allocations: readonly PayableAllocation[];
  note?: string;
  decidedByName?: string;
  decidedAtISO: string;
};

export type PayablesWorkspace = {
  today: string;
  sources: PayableSourceView[];
  items: PayableItemView[];
  suggestions: PayableSuggestionView[];
  confirmed: PayableConfirmedView[];
  rejectedCount: number;
  rows: PayeePeriodRow[];
  issues: PayableIssue[];
  totals: { owedCents: number; bankPaidCents: number; openCents: number };
};
