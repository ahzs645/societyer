/**
 * Approving a claim or a bill shows at once in the lists that hold it (the
 * Approvals queue, the Bills workspace) while the server records it. Convex
 * drops these changes when the mutation answers, with the server's rows, or
 * when it fails, which puts the row back as it was.
 */
import type { OptimisticLocalStore } from "convex/browser";
import { api } from "@/lib/convexApi";
import type { ApprovalQueue, QueueRow } from "./types";
import type { BillsWorkspace } from "../../bills/types";

type Decision = "approve" | "decline" | "request_changes" | string;

/** How an approval reads before the server answers: one approval fewer to go, approved when it was the last. */
function decidedClaim(row: QueueRow, decision: Decision): QueueRow {
  if (decision !== "approve") return { ...row, canApprove: false };
  const remaining = Math.max(0, row.approvalsRemaining - 1);
  return { ...row, canApprove: false, approvalsRemaining: remaining, ...(remaining === 0 ? { status: "Approved" } : {}) };
}

export function optimisticClaimDecision(store: OptimisticLocalStore, args: { id: string; decision: Decision }) {
  for (const { args: queryArgs, value } of store.getAllQueries(api.expenseReports.approvalQueue)) {
    const queue = value as ApprovalQueue | undefined;
    if (!queue?.rows.some((row) => String(row._id) === String(args.id))) continue;
    store.setQuery(api.expenseReports.approvalQueue, queryArgs, { ...queue, rows: queue.rows.map((row) => (String(row._id) === String(args.id) ? decidedClaim(row, args.decision) : row)) });
  }
}

type BillRow = BillsWorkspace["bills"][number];

/** A declined bill goes back to draft; the last approval makes it approved and open (the server then says whether it is overdue). */
function decidedBill(bill: BillRow, decision: Decision): BillRow {
  if (decision === "decline") return { ...bill, status: "draft", lifecycle: "draft", canApprove: false } as BillRow;
  if (decision !== "approve") return { ...bill, canApprove: false };
  const remaining = Math.max(0, bill.approvalsRemaining - 1);
  if (remaining > 0) return { ...bill, canApprove: false, approvalsRemaining: remaining };
  return { ...bill, canApprove: false, approvalsRemaining: 0, status: "open", lifecycle: "approved" } as BillRow;
}

export function optimisticBillDecision(store: OptimisticLocalStore, args: { id: string; decision: Decision }) {
  for (const { args: queryArgs, value } of store.getAllQueries(api.bills.workspace)) {
    const workspace = value as BillsWorkspace | undefined;
    if (!workspace?.bills.some((bill) => String(bill._id) === String(args.id))) continue;
    store.setQuery(api.bills.workspace, queryArgs, { ...workspace, bills: workspace.bills.map((bill) => (String(bill._id) === String(args.id) ? decidedBill(bill, args.decision) : bill)) });
  }
}
