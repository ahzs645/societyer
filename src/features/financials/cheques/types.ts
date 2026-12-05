import type { ChequeDisplayStatus, ChequePaysKind, ChequeSigner, ChequeGap } from "../../../../shared/cheques";
import type { StatusMeaning } from "@/components/StatusPill";

/** One cheque as the register reads it (cheques:register). */
export type ChequeRow = {
  _id: string;
  number: string;
  numberValue: number;
  date: string;
  bankAccountId: string;
  bankAccountName: string;
  payeeName: string;
  vendorId?: string;
  amountCents: number;
  currency: string;
  memo?: string;
  pays: ChequePaysKind;
  paysLabel: string;
  applications: Array<{ kind: ChequePaysKind; billId?: string; paymentKey?: string; expenseReportId?: string; batchId?: string; itemKey?: string; payableItemId?: string; accountId?: string; amountCents: number; label?: string }>;
  signers: ChequeSigner[];
  status: "issued" | "cleared" | "void" | "stopped";
  displayStatus: ChequeDisplayStatus;
  statusLabel: string;
  staleOn: string;
  clearedDate?: string;
  clearedTransactionId?: string;
  clearedByName?: string;
  voidDate?: string;
  voidReason?: string;
  voidedByName?: string;
  reissuedAsNumber?: string;
  reissuedAsId?: string;
  reissueOfNumber?: string;
  reissueOfId?: string;
  inBooks: boolean;
  postedEntryId?: string;
  voidEntryId?: string;
  source: string;
  timeline: Array<{ atISO: string; kind: string; label: string; actorName?: string }>;
  createdByName?: string;
  createdAtISO: string;
};

export type ChequeAccountSummary = {
  _id: string;
  name: string;
  nextNumber: string;
  numberWidth: number;
  chequeCount: number;
  gaps: ChequeGap[];
  gapTotal: number;
  outstandingCount: number;
  outstandingCents: number;
};

export type ChequeProposal = { chequeId: string; transactionId: string; kind: "match" | "amount_differs"; date: string; description: string; bankCents: number };

export type ChequeRegister = {
  today: string;
  canWrite: boolean;
  cheques: ChequeRow[];
  truncated: boolean;
  accounts: ChequeAccountSummary[];
  signerOptions: ChequeSigner[];
  proposals: ChequeProposal[];
  backfill: { phase: string; created: number; scanned: number; skipped: number; doneAtISO?: string } | null;
};

export type ChequePayOptions = {
  bills: Array<{ _id: string; vendorId?: string; vendorName: string; billNumber?: string; dueDate: string; balanceCents: number; currency: string }>;
  claims: Array<{ _id: string; title: string; claimantName: string; amountCents: number; currency: string }>;
  payouts: Array<{ _id: string; payeeName: string; description: string; amountCents: number; currency: string }>;
  expenseAccounts: Array<{ _id: string; name: string; code?: string; accountType: string }>;
  vendors: Array<{ _id: string; name: string }>;
};

/** Each status's meaning, for the one StatusPill colour map. */
export const CHEQUE_STATUS_MEANING: Record<ChequeDisplayStatus, StatusMeaning> = {
  issued: "open",
  stale: "overdue",
  cleared: "paid",
  void: "void",
  stopped: "returned",
};

export function errorText(error: unknown, fallback = "Try again.") {
  const message = error instanceof Error ? error.message : "";
  return message.replace(/^.*Uncaught Error:\s*/s, "").split("\n")[0] || fallback;
}

/** Where a cheque opens in the register. */
export function chequeHref(chequeId: string) {
  return `/app/financials/cheques?cheque=${encodeURIComponent(chequeId)}`;
}
