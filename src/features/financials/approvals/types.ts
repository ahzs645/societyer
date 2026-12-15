import type { ApprovalRule, ApprovalRuleDiffLine, ApprovalVote, ApproverAccess, ApproverPerson, RuleCapacity } from "../../../../shared/expenseApprovals";
import type { ClaimPolicyIssue, ExpenseClaimPolicy, MileageDetails } from "../../../../shared/expensePolicy";
import type { OriginalExpense } from "../../../../shared/expenseCurrency";
import type { ExpenseReportLine } from "../../../../shared/reimbursements";

export type TrailEntry = { atISO: string; action: string; actorName: string; actorUserId?: string; note?: string };

export type QueueRow = {
  _id: string;
  title: string;
  claimantName: string;
  claimantUserId?: string;
  category: string;
  amountCents: number;
  currency: string;
  originalExpense?: OriginalExpense;
  lines?: ExpenseReportLine[];
  status: "Draft" | "Submitted" | "Approved" | "Paid" | "Rejected" | "Recalled" | string;
  incurredAtISO: string;
  submittedAtISO?: string;
  approvedAtISO?: string;
  paidAtISO?: string;
  taxCode?: string;
  paymentReference?: string;
  notes?: string;
  declinedReason?: string;
  /** Sent back for changes rather than declined. */
  changesRequested?: boolean;
  declinedAtISO?: string;
  journalEntryId?: string;
  receiptDocument?: { _id: string; title: string } | null;
  supportingDocuments?: { _id: string; title: string }[];
  approvals: ApprovalVote[];
  requiredApprovals: number;
  approvalsRemaining: number;
  ruleThresholdCents: number;
  ruleLabel?: string;
  ruleBlocksSelfApproval: boolean;
  canApprove: boolean;
  setupEligible?: boolean;
  setupApproval?: { untilISO: string; updatedAtISO: string; amountCents: number };
  cannotApproveReason?: string;
  isMine: boolean;
  trail: TrailEntry[];
  /** Claim-policy checks the claim misses (open claims only). */
  policyIssues: ClaimPolicyIssue[];
  claimType: "expense" | "mileage";
  mileage: MileageDetails | null;
  /** The spend budget the claim is charged to, in the cycle containing its date. */
  spendBudget: { _id: string; name: string; limitCents: number; window: { start: string; end: string }; otherSpendCents: number; remainingAfterCents: number; exceeds: boolean } | null;
  policyException: { reason: string; at: string; by: string; byUserId?: string } | null;
  /** Same requester and amount within 14 days (open claims only). */
  possibleDuplicate: { _id: string; title: string; date: string } | null;
  lastReminderAtISO?: string;
  /** Set while the 24-hour reminder limit applies. */
  nextReminderAtISO?: string;
  canRemind: boolean;
};

export type PendingPolicyChange = {
  _id: string;
  kind: "rules" | "change_control_off" | "claim_setup";
  proposedByName: string;
  createdAtISO: string;
  restoresDefaults: boolean;
  diff: ApprovalRuleDiffLine[];
  isMine: boolean;
  canDecide: boolean;
  cannotDecideReason?: string;
};

export type ApprovalQueue = {
  rows: QueueRow[];
  canManageSetup?: boolean;
  counts: { awaiting: number; awaitingMe: number; approved: number; paid: number; closed: number; drafts: number };
  policy: {
    claimSetupUntilISO?: string;
    rules: ApprovalRule[];
    source: "configured" | "signing_authority" | "default";
    suggested: ApprovalRule[];
    signingAuthorityCount: number;
    approverAccess: ApproverAccess;
    /** Officer positions the governance registers record, for "at least one approval from". */
    officerTitles: string[];
  };
  currentUser: { _id: string; role: string; name: string; hasFinanceWrite: boolean };
  /** Who may approve: finance edit access (default) or anyone named in the matching rule. */
  approverAccess: {
    value: ApproverAccess;
    isDefault: boolean;
    canChange: boolean;
    updatedAtISO?: string;
    updatedByName?: string;
  };
  approvers: ApproverPerson[];
  /** Per stored rule (same order as policy.rules): can the people in the workspace meet it now? */
  ruleCapacity: RuleCapacity[];
  /** Vendor and payee names for a rule's payee condition. */
  payeeSuggestions: string[];
  claimPolicy: ExpenseClaimPolicy & {
    isActive: boolean;
    isSaved: boolean;
    canChange: boolean;
    updatedAtISO?: string;
    updatedByName?: string;
  };
  /** "Changes to approval rules need a second approver". */
  changeControl: { enabled: boolean; canChange: boolean; pending: PendingPolicyChange | null };
};

export type QueueTab = "awaiting" | "bills" | "approved" | "paid" | "closed" | "drafts" | "people" | "rules" | "policy";
