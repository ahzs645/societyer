import type { StatusMeaning } from "@/components/StatusPill";
import type { PadFrequency, PadReason, PadResolution } from "../../../../shared/padAgreements";

export type PadTermsView = { bankAccountId: string; bankAccountName?: string; maxAmountCents: number; expectedAmountCents?: number; frequency: string; frequencyLabel?: string; startDate: string; endDate?: string };

export type PadAgreement = {
  _id: string;
  vendorId: string;
  vendorName: string;
  statementName?: string;
  bankAccountId: string;
  bankAccountName: string;
  maxAmountCents: number;
  expectedAmountCents?: number;
  frequency: PadFrequency;
  frequencyLabel: string;
  startDate: string;
  endDate?: string;
  pending?: PadTermsView;
  documentId?: string;
  documentTitle?: string;
  notes?: string;
  status: "awaiting_approval" | "active" | "canceled";
  approvedAtISO?: string;
  canceledAtISO?: string;
  cancelReason?: string;
  approvals: Array<{ userId: string; name: string; role?: string; atISO: string }>;
  approvalsRequired: number;
  approvalsRemaining: number;
  canApprove: boolean;
  cannotApproveReason?: string;
  timeline: Array<{ atISO: string; kind: string; label: string; actorName?: string }>;
  createdByName?: string;
  createdAtISO: string;
};

export type PadDebit = {
  _id: string;
  date: string;
  description: string;
  counterparty?: string;
  amountCents: number;
  accountId: string;
  status: "covered" | "flagged" | "resolved";
  agreementId?: string;
  agreementLabel?: string;
  vendorName?: string;
  reasons: PadReason[];
  reasonLabels: string[];
  resolution?: { kind: PadResolution; note: string; byName: string; atISO: string; label: string };
  disputeDeadline: string;
  disputeDaysLeft: number;
  disputeClosing: boolean;
  disputeClosed: boolean;
};

export type PadWorkspace = {
  today: string;
  canWrite: boolean;
  agreements: PadAgreement[];
  flagged: PadDebit[];
  flaggedCapped: boolean;
  covered: PadDebit[];
  resolved: PadDebit[];
  vendors: Array<{ _id: string; name: string }>;
  bankAccounts: Array<{ _id: string; name: string }>;
};

/** An agreement's stage for the list and its pill. */
export type AgreementStage = "approval" | "raise" | "active" | "ended";
export const AGREEMENT_STAGE_LABEL: Record<AgreementStage, string> = { approval: "Needs approval", raise: "Raise needs approval", active: "In force", ended: "Ended" };
export const AGREEMENT_STAGE_MEANING: Record<AgreementStage, StatusMeaning> = { approval: "waiting", raise: "waiting", active: "paid", ended: "void" };

export function agreementStage(row: Pick<PadAgreement, "status" | "pending" | "endDate">, today: string): AgreementStage {
  if (row.status === "canceled") return "ended";
  if (row.status === "awaiting_approval") return "approval";
  if (row.pending) return "raise";
  if (row.endDate && row.endDate < today) return "ended";
  return "active";
}

export const DEBIT_STATUS_LABEL: Record<PadDebit["status"], string> = { flagged: "Needs checking", covered: "Covered", resolved: "Resolved" };
export const DEBIT_STATUS_MEANING: Record<PadDebit["status"], StatusMeaning> = { flagged: "overdue", covered: "paid", resolved: "void" };

export function padHref(params: Record<string, string>) {
  return `/app/financials/pre-authorized-debits?${new URLSearchParams(params).toString()}`;
}

export function errorText(error: unknown, fallback = "Try again.") {
  const message = error instanceof Error ? error.message : "";
  return message.replace(/^.*Uncaught Error:\s*/s, "").split("\n")[0] || fallback;
}
