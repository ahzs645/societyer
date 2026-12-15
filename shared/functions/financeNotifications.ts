/**
 * Telling people when something needs them (finance): the in-app rows behind
 * the notification kinds in shared/notificationCatalog.ts. The bell, the
 * digests and each person's switches decide what reaches them; this module
 * only decides who should hear about what.
 *
 * - Waiting for your approval: the people who can approve the item now under
 *   the approval rules, never the person who submitted it.
 * - What you submitted: the submitter, when it is approved, declined, sent
 *   back for changes, paid, or its payment came back (not when they did it
 *   themselves).
 * - Payments that came back: the treasurer and owners.
 * - Payee bank details changed, changes after close and approval-rule changes
 *   waiting for a second approver: the treasurer and owners.
 * - Finance role granted or changed: owners.
 *
 * Each recipient must hold the kind's permission. Every function is safe to
 * call from a mutation: it never throws for a notification it can't send.
 */
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { hasPermission } from "./permissions";
import { notificationKind, type NotificationKindId } from "../notificationCatalog";
import { approverEligibility, type ApprovalItemKind, type ApprovalVote } from "../expenseApprovals";
import { FINANCE_ROLES } from "../financeRoles";
import { FINANCE_ACCESS_REMINDER_DAYS, daysUntilAccessEnds } from "../financeAccessWindow";
import { requireSocietyMembership } from "./access";
import { claimApprovalSubject, loadApprovalPolicy, ruleFor } from "./expenseReports";

type Severity = "info" | "warn" | "success" | "err";
type Message = { kind: NotificationKindId; title: string; body?: string; linkHref: string; severity?: Severity };

const ITEM_NOUN: Record<ApprovalItemKind, string> = { claim: "Expense claim", bill: "Bill", payment: "Payment batch" };
/** A manual payment run (e-Transfers and cheques) is a payment release like a bank-file batch, named for what it is. */
const MANUAL_RUN_NOUN = "Payment run";

const money = (cents: number) => `$${(Math.abs(Math.round(cents)) / 100).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function active(user: PortableDoc) {
  return !user.status || user.status === "Active";
}

async function workspaceUsers(ctx: PortableQueryCtx, societyId: string): Promise<PortableDoc[]> {
  return ctx.db.query("users").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
}

/** The signed-in person's user id here, if any (never notified about their own action). */
async function actingUserId(ctx: PortableQueryCtx, societyId: string): Promise<string | null> {
  try {
    const user = await requireSocietyMembership(ctx, societyId);
    return String(user._id).startsWith("local-workspace-owner:") ? null : String(user._id);
  } catch {
    return null;
  }
}

/** Insert one row per recipient who may receive the kind. Returns how many were sent. */
async function send(ctx: PortableMutationCtx, societyId: string, recipients: readonly PortableDoc[], message: Message, exclude: readonly (string | null | undefined)[] = []): Promise<number> {
  const def = notificationKind(message.kind);
  if (!def) return 0;
  const skip = new Set(exclude.filter((id): id is string => !!id).map(String));
  const createdAtISO = new Date().toISOString();
  let sent = 0;
  const seen = new Set<string>();
  for (const user of recipients) {
    const id = String(user._id);
    if (seen.has(id) || skip.has(id) || !active(user) || !hasPermission(String(user.role ?? ""), def.permission)) continue;
    seen.add(id);
    await ctx.db.insert("notifications", {
      societyId,
      userId: id,
      kind: message.kind,
      severity: message.severity ?? "info",
      title: message.title.slice(0, 200),
      ...(message.body ? { body: message.body.slice(0, 1000) } : {}),
      linkHref: message.linkHref,
      createdAtISO,
    });
    sent += 1;
  }
  return sent;
}

async function safely(work: () => Promise<number>): Promise<number> {
  try {
    return await work();
  } catch {
    // A notification must never undo the change it reports.
    return 0;
  }
}

/* ------------------------------------------------- waiting for approval */

export type ApprovalItemNotice = {
  societyId: string;
  kind: ApprovalItemKind;
  id: string;
  title: string;
  amountCents: number;
  /** Who submitted or prepared it: never asked to approve it, and the one told the outcome. */
  submittedByUserId?: string | null;
  payeeIds?: readonly (string | null | undefined)[];
  payeeNames?: readonly (string | null | undefined)[];
  approvals?: readonly ApprovalVote[] | null;
  /** Overrides the kind's noun ("Payment run" for a manual run of e-Transfers and cheques). */
  noun?: string;
};

export function approvalItemLink(kind: ApprovalItemKind, id: string): string {
  if (kind === "claim") return `/app/approvals?claim=${encodeURIComponent(id)}`;
  if (kind === "bill") return `/app/bills?bill=${encodeURIComponent(id)}`;
  return "/app/financials/payment-batches";
}

/** Who could approve the item now under the rules (and the workspace's approver-access setting). */
export async function currentApproverIds(ctx: PortableQueryCtx, item: ApprovalItemNotice): Promise<string[]> {
  const [policy, users] = await Promise.all([loadApprovalPolicy(ctx, item.societyId), workspaceUsers(ctx, item.societyId)]);
  const base = ruleFor(policy.rules, item.amountCents, { kind: item.kind, payeeIds: item.payeeIds, payeeNames: item.payeeNames });
  // A payment batch's maker never approves it, whatever the rule says.
  const rule = item.kind === "payment" ? { ...base, blockSelfApproval: true } : base;
  return users
    .filter((user) => active(user) && String(user._id) !== String(item.submittedByUserId ?? ""))
    .filter((user) => approverEligibility(
      rule,
      { _id: String(user._id), role: String(user.role ?? ""), status: String(user.status ?? "Active") },
      { amountCents: item.amountCents, claimantUserId: item.submittedByUserId ?? null, approvals: item.approvals ?? [] },
      { approverAccess: policy.approverAccess, hasFinanceWrite: hasPermission(String(user.role ?? ""), "financials:approve") },
    ).eligible)
    .map((user) => String(user._id));
}

/** "An item is waiting for your approval", to the people who can approve it now. */
export async function notifyApprovalWaiting(ctx: PortableMutationCtx, item: ApprovalItemNotice): Promise<number> {
  return safely(async () => {
    const [ids, users, actor] = await Promise.all([currentApproverIds(ctx, item), workspaceUsers(ctx, item.societyId), actingUserId(ctx, item.societyId)]);
    const wanted = new Set(ids);
    return send(ctx, item.societyId, users.filter((user) => wanted.has(String(user._id))), {
      kind: "approval_waiting",
      title: `${item.noun ?? ITEM_NOUN[item.kind]} waiting for your approval: ${item.title}`,
      body: `${money(item.amountCents)} is waiting for approval.`,
      linkHref: approvalItemLink(item.kind, item.id),
    }, [item.submittedByUserId, actor]);
  });
}

/**
 * "declined" is final for a claim; a declined bill or payment batch goes back
 * to draft, so it reads "sent back". "changes_requested" is a claim sent back
 * for changes ("Ask for changes"). "returned" is a payment that came back.
 */
export type ApprovalOutcome = "approved" | "declined" | "changes_requested" | "paid" | "returned";

function outcomeVerb(kind: ApprovalItemKind, outcome: ApprovalOutcome): string {
  if (outcome === "approved") return "approved";
  if (outcome === "paid") return "paid";
  if (outcome === "changes_requested") return "sent back for changes";
  if (outcome === "returned") return "payment came back";
  return kind === "claim" ? "declined" : "sent back";
}

function outcomeBody(item: ApprovalItemNotice & { outcome: ApprovalOutcome; reason?: string | null }): string {
  const reason = item.reason?.trim();
  if (item.outcome === "changes_requested") return reason ? `What to change: ${reason} Edit it and submit it again.` : "Edit it and submit it again.";
  if (item.outcome === "returned") return `${money(item.amountCents)} came back${reason ? `: ${reason}` : ""}. It can be paid again.`;
  if (item.outcome === "declined" && reason) return `Reason: ${reason}`;
  return `${money(item.amountCents)}.`;
}

/** "Your item was approved, declined, sent back for changes, paid, or its payment came back", to whoever submitted it. */
export async function notifyApprovalOutcome(
  ctx: PortableMutationCtx,
  item: ApprovalItemNotice & { outcome: ApprovalOutcome; reason?: string | null },
): Promise<number> {
  return safely(async () => {
    if (!item.submittedByUserId) return 0;
    const [submitter, actor] = await Promise.all([ctx.db.get(String(item.submittedByUserId), "users"), actingUserId(ctx, item.societyId)]);
    if (!submitter || String(submitter.societyId) !== item.societyId) return 0;
    const warn = item.outcome === "declined" || item.outcome === "changes_requested" || item.outcome === "returned";
    return send(ctx, item.societyId, [submitter], {
      kind: "approval_outcome",
      severity: warn ? "warn" : "success",
      title: `${item.noun ?? ITEM_NOUN[item.kind]} ${outcomeVerb(item.kind, item.outcome)}: ${item.title}`,
      body: outcomeBody(item),
      linkHref: approvalItemLink(item.kind, item.id),
    }, [actor]);
  });
}

/* --------------------------------------------- claims, bills and batches */

type ClaimRow = PortableDoc & { title?: string; amountCents?: number; claimantUserId?: string; claimantName?: string; approvals?: ApprovalVote[]; declinedReason?: string; changesRequested?: boolean };

/**
 * After a claim's status changes: approvers when submitted (a claim sent back
 * for changes and resubmitted is waiting again, judged by the rules from
 * scratch), the claimant when approved, declined, sent back for changes or paid.
 */
export async function notifyClaimStatus(ctx: PortableMutationCtx, claimId: string, previousStatus: string | null | undefined): Promise<number> {
  return safely(async () => {
    const claim = await ctx.db.get<ClaimRow>(claimId, "expenseReports");
    if (!claim || claim.status === previousStatus) return 0;
    const subject = claimApprovalSubject(claim);
    const item: ApprovalItemNotice = {
      societyId: String(claim.societyId), kind: "claim", id: String(claim._id), title: String(claim.title ?? "Expense claim"),
      amountCents: Number(claim.amountCents ?? 0), submittedByUserId: claim.claimantUserId ? String(claim.claimantUserId) : null,
      payeeIds: subject.payeeIds, payeeNames: subject.payeeNames, approvals: claim.approvals ?? [],
    };
    if (claim.status === "Submitted") return notifyApprovalWaiting(ctx, item);
    if (claim.status === "Approved") return notifyApprovalOutcome(ctx, { ...item, outcome: "approved" });
    if (claim.status === "Rejected") return notifyApprovalOutcome(ctx, { ...item, outcome: claim.changesRequested ? "changes_requested" : "declined", reason: claim.declinedReason });
    if (claim.status === "Paid") return notifyApprovalOutcome(ctx, { ...item, outcome: "paid" });
    return 0;
  });
}

type BillRow = PortableDoc & { vendorId?: string; vendorName?: string; billNumber?: string; totalCents?: number; paidCents?: number; submittedByUserId?: string; approvals?: ApprovalVote[]; declinedReason?: string };

function billTitle(bill: BillRow) {
  return [bill.vendorName, bill.billNumber ? `bill ${bill.billNumber}` : null].filter(Boolean).join(" ") || "Bill";
}

/**
 * After a bill changes: approvers when it is sent for approval, the submitter
 * when it is approved, sent back, or paid in full. `previous` is the bill as it
 * was before the change.
 */
export async function notifyBillChange(ctx: PortableMutationCtx, billId: string, previous: { status?: unknown; paidCents?: unknown; totalCents?: unknown }): Promise<number> {
  return safely(async () => {
    const bill = await ctx.db.get<BillRow>(billId, "bills");
    if (!bill) return 0;
    const item: ApprovalItemNotice = {
      societyId: String(bill.societyId), kind: "bill", id: String(bill._id), title: billTitle(bill),
      amountCents: Number(bill.totalCents ?? 0), submittedByUserId: bill.submittedByUserId ? String(bill.submittedByUserId) : null,
      payeeIds: [bill.vendorId ?? null], payeeNames: [bill.vendorName ?? null], approvals: bill.approvals ?? [],
    };
    const was = String(previous.status ?? "");
    if (bill.status === "awaiting_approval" && was !== "awaiting_approval") return notifyApprovalWaiting(ctx, item);
    if (bill.status === "approved" && was === "awaiting_approval") return notifyApprovalOutcome(ctx, { ...item, outcome: "approved" });
    if (bill.status === "draft" && was === "awaiting_approval" && bill.declinedReason) return notifyApprovalOutcome(ctx, { ...item, outcome: "declined", reason: bill.declinedReason });
    const total = Number(bill.totalCents ?? 0);
    const paidBefore = Number(previous.paidCents ?? 0) >= Number(previous.totalCents ?? total) && total > 0;
    if (!paidBefore && total > 0 && Number(bill.paidCents ?? 0) >= total) return notifyApprovalOutcome(ctx, { ...item, outcome: "paid" });
    return 0;
  });
}

type BatchRow = PortableDoc & { number?: string | number; format?: string; totalCents?: number; makerKey?: string; createdByUserId?: string; approvals?: ApprovalVote[]; declinedReason?: string; items?: Array<{ payeeId?: string; payeeName?: string; status?: string }> };

/** A bank-file batch, or a manual run of e-Transfers and cheques: both are payment releases. */
function batchNaming(batch: { number?: string | number; format?: string }): { noun?: string; title: string } {
  const number = batch.number === undefined ? "" : ` ${batch.number}`;
  if (batch.format === "manual") return { noun: MANUAL_RUN_NOUN, title: `Run${number} (e-Transfers and cheques)` };
  return { title: `Payment batch${number}` };
}

/**
 * After a payment batch or manual payment run changes: approvers when
 * submitted, its maker when approved, sent back or sent (to the bank, or the
 * e-Transfers and cheques confirmed sent).
 */
export async function notifyBatchChange(ctx: PortableMutationCtx, batchId: string, previousStatus: string | null | undefined): Promise<number> {
  return safely(async () => {
    const batch = await ctx.db.get<BatchRow>(batchId, "paymentBatches");
    if (!batch || batch.status === previousStatus) return 0;
    const live = (batch.items ?? []).filter((entry) => entry.status !== "removed");
    const maker = String(batch.makerKey ?? batch.createdByUserId ?? "");
    const item: ApprovalItemNotice = {
      societyId: String(batch.societyId), kind: "payment", id: String(batch._id), ...batchNaming(batch),
      amountCents: Number(batch.totalCents ?? 0), submittedByUserId: maker && (await ctx.db.get(maker, "users")) ? maker : null,
      payeeIds: live.map((entry) => entry.payeeId ?? null), payeeNames: live.map((entry) => entry.payeeName ?? null), approvals: batch.approvals ?? [],
    };
    if (batch.status === "awaiting_approval") return notifyApprovalWaiting(ctx, item);
    if (batch.status === "approved" && previousStatus === "awaiting_approval") return notifyApprovalOutcome(ctx, { ...item, outcome: "approved" });
    if (batch.status === "draft" && (previousStatus === "awaiting_approval" || previousStatus === "approved")) return notifyApprovalOutcome(ctx, { ...item, outcome: "declined", reason: batch.declinedReason });
    if (batch.status === "sent" && previousStatus === "approved") return notifyApprovalOutcome(ctx, { ...item, outcome: "paid" });
    return 0;
  });
}

/* ------------------------------------------ the treasurer and the owners */

async function treasurerAndOwners(ctx: PortableQueryCtx, societyId: string): Promise<PortableDoc[]> {
  return (await workspaceUsers(ctx, societyId)).filter((user) => user.role === "Treasurer" || user.role === "Owner");
}

/** A payee's bank details changed (vendor-fraud protection). */
export async function notifyPayeeBankChanged(ctx: PortableMutationCtx, args: { societyId: string; payeeName: string; changedByName?: string }): Promise<number> {
  return safely(async () => send(ctx, args.societyId, await treasurerAndOwners(ctx, args.societyId), {
    kind: "payee_bank_changed",
    severity: "warn",
    title: `Bank details changed for ${args.payeeName}`,
    body: `${args.changedByName ?? "Someone"} changed the bank account used to pay ${args.payeeName}. If you didn't expect this, check it before the next payment.`,
    linkHref: "/app/financials/payment-batches",
  }, [await actingUserId(ctx, args.societyId)]));
}

export type ReturnedPaymentNotice = {
  societyId: string;
  batch: { _id: string; number?: string | number; format?: string };
  item: { kind: string; billId?: string; expenseReportId?: string; payeeName: string; amountCents: number };
  reason: string;
  /** The payee's bank details were flagged for checking (a payee with bank details on file). */
  bankDetailsFlagged: boolean;
};

/**
 * A paid item's money came back (shared/functions/paymentBatches.ts
 * markItemReturnedPortable): whoever submitted the bill or claim hears that
 * it can be paid again, and the treasurer and owners hear that the payee's
 * bank details are flagged for checking.
 */
export async function notifyPaymentReturned(ctx: PortableMutationCtx, notice: ReturnedPaymentNotice): Promise<number> {
  return safely(async () => {
    const { societyId, item } = notice;
    const reason = notice.reason.trim().replace(/[.!?\s]+$/, "");
    const actor = await actingUserId(ctx, societyId);
    let sent = 0;
    if (item.kind === "bill" && item.billId) {
      const bill = await ctx.db.get<BillRow>(item.billId, "bills");
      if (bill && String(bill.societyId) === societyId) {
        sent += await notifyApprovalOutcome(ctx, {
          societyId, kind: "bill", id: String(bill._id), title: billTitle(bill), amountCents: item.amountCents,
          submittedByUserId: bill.submittedByUserId ? String(bill.submittedByUserId) : null, outcome: "returned", reason,
        });
      }
    } else if (item.kind === "expense_claim" && item.expenseReportId) {
      const claim = await ctx.db.get<ClaimRow>(item.expenseReportId, "expenseReports");
      if (claim && String(claim.societyId) === societyId) {
        sent += await notifyApprovalOutcome(ctx, {
          societyId, kind: "claim", id: String(claim._id), title: String(claim.title ?? "Expense claim"), amountCents: item.amountCents,
          submittedByUserId: claim.claimantUserId ? String(claim.claimantUserId) : null, outcome: "returned", reason,
        });
      }
    }
    const from = batchNaming(notice.batch);
    sent += await send(ctx, societyId, await treasurerAndOwners(ctx, societyId), {
      kind: "payment_returned",
      severity: "warn",
      title: `Payment came back: ${money(item.amountCents)} to ${item.payeeName}`,
      body: `${from.title}: ${reason}.${notice.bankDetailsFlagged ? ` ${item.payeeName}'s bank details are flagged for checking until they are saved again.` : " The bill or claim can be paid again."}`,
      linkHref: approvalItemLink("payment", String(notice.batch._id)),
    }, [actor]);
    return sent;
  });
}

const AFTER_CLOSE_DEDUPE_MS = 6 * 60 * 60 * 1000;

/**
 * An entry was changed after the books were closed. One notice per person per
 * six hours at most, so a batch of corrections doesn't flood the bell.
 */
export async function notifyEditAfterClose(ctx: PortableMutationCtx, args: { societyId: string; summary: string; actorName: string }): Promise<number> {
  return safely(async () => {
    const recipients = await treasurerAndOwners(ctx, args.societyId);
    const since = new Date(Date.now() - AFTER_CLOSE_DEDUPE_MS).toISOString();
    const fresh: PortableDoc[] = [];
    for (const user of recipients.slice(0, 25)) {
      const recent = await ctx.db.query("notifications")
        .withIndex("by_society_user", (q) => q.eq("societyId", args.societyId).eq("userId", String(user._id)))
        .order("desc")
        .take(25);
      if (!recent.some((row) => row.kind === "edit_after_close" && String(row.createdAtISO ?? "") >= since)) fresh.push(user);
    }
    return send(ctx, args.societyId, fresh, {
      kind: "edit_after_close",
      severity: "warn",
      title: "The books were changed after close",
      body: `${args.actorName}: ${args.summary}`,
      linkHref: "/app/financials/change-log",
    }, [await actingUserId(ctx, args.societyId)]);
  });
}

/** An approval-rule change is waiting for a second approver. */
export async function notifyApprovalRuleChangePending(ctx: PortableMutationCtx, args: { societyId: string; proposedByName: string; proposedByUserId?: string | null; turningOffChangeControl?: boolean; claimSetup?: boolean }): Promise<number> {
  return safely(async () => send(ctx, args.societyId, await treasurerAndOwners(ctx, args.societyId), {
    kind: "approval_rule_change",
    title: args.claimSetup ? "Review a 24-hour exception for claim self-approval"
      : args.turningOffChangeControl ? "Turning off approval-rule review is waiting for you" : "An approval rule change is waiting for you",
    body: `${args.proposedByName} proposed it. It takes effect once someone else approves it.`,
    linkHref: "/app/approvals?tab=rules",
  }, [args.proposedByUserId]));
}

/** Someone was given a finance role, or their finance role changed. */
export async function notifyFinanceRoleChange(ctx: PortableMutationCtx, args: { societyId: string; targetName: string; previousRole: string | null; newRole: string | null }): Promise<number> {
  const finance = (role: string | null) => !!role && (FINANCE_ROLES as readonly string[]).includes(role);
  if (!finance(args.previousRole) && !finance(args.newRole)) return 0;
  return safely(async () => {
    const owners = (await workspaceUsers(ctx, args.societyId)).filter((user) => user.role === "Owner");
    const change = !args.previousRole
      ? `was added as ${args.newRole}`
      : !args.newRole
        ? `no longer has access (was ${args.previousRole})`
        : `changed from ${args.previousRole} to ${args.newRole}`;
    return send(ctx, args.societyId, owners, {
      kind: "finance_role",
      title: `Finance access: ${args.targetName} ${change}`,
      linkHref: "/app/users",
    }, [await actingUserId(ctx, args.societyId)]);
  });
}

/**
 * A week before a finance seat's access ends, remind the people who manage
 * access (owners and admins see "finance_role" notices). One reminder per
 * person and end date; run by the twice-daily alert scan.
 */
export async function scanFinanceAccessEnding(ctx: PortableMutationCtx, societyId: string, nowMs = Date.now()): Promise<number> {
  return safely(async () => {
    const [society, users] = await Promise.all([ctx.db.get(societyId, "societies"), workspaceUsers(ctx, societyId)]);
    const nowISO = new Date(nowMs).toISOString();
    const ending = users.filter((user) => {
      const days = daysUntilAccessEnds(user, society, nowISO);
      return active(user) && days !== null && days >= 0 && days <= FINANCE_ACCESS_REMINDER_DAYS;
    });
    if (!ending.length) return 0;
    const recent = await ctx.db.query("notifications").withIndex("by_society", (q) => q.eq("societyId", societyId)).order("desc").take(300);
    const already = new Set(recent.filter((row) => row.kind === "finance_role").map((row) => String(row.title)));
    let created = 0;
    for (const user of ending) {
      const endsOn = String(user.accessEndsOn);
      const title = `Finance access for ${String(user.displayName ?? user.email ?? "a user")} ends on ${endsOn}`;
      if (already.has(title)) continue;
      await ctx.db.insert("notifications", {
        societyId,
        kind: "finance_role",
        severity: "warn",
        title,
        body: `${String(user.displayName ?? "They")} (${String(user.role)}) can sign in until the end of ${endsOn}. Extend it on the Users page if they still need access.`,
        linkHref: "/app/users",
        createdAtISO: nowISO,
      });
      created += 1;
    }
    return created;
  });
}

/* ------------------------------------------------ the "needs you" count */

const WAITING_SCAN_LIMIT = 200;

/**
 * How many claims, bills and payment batches are waiting for the current
 * person's approval right now. Bounded: at most 200 waiting items of each
 * kind are looked at (`capped` says when there were more).
 */
export async function waitingForMePortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  const user = await requireSocietyMembership(ctx, societyId);
  const me = String(user._id);
  const [policy, claims, bills, batches] = await Promise.all([
    loadApprovalPolicy(ctx, societyId),
    ctx.db.query<ClaimRow>("expenseReports").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "Submitted")).take(WAITING_SCAN_LIMIT + 1),
    ctx.db.query<BillRow>("bills").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "awaiting_approval")).take(WAITING_SCAN_LIMIT + 1),
    ctx.db.query<BatchRow>("paymentBatches").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "awaiting_approval")).take(WAITING_SCAN_LIMIT + 1),
  ]);
  const access = { approverAccess: policy.approverAccess, hasFinanceWrite: hasPermission(String(user.role ?? ""), "financials:approve") };
  const candidate = { _id: me, role: String(user.role ?? ""), status: String(user.status ?? "Active") };
  const can = (kind: ApprovalItemKind, amountCents: number, submitter: string | null, approvals: readonly ApprovalVote[], payeeIds: readonly (string | null | undefined)[], payeeNames: readonly (string | null | undefined)[]) => {
    const base = ruleFor(policy.rules, amountCents, { kind, payeeIds, payeeNames });
    const rule = kind === "payment" ? { ...base, blockSelfApproval: true } : base;
    return approverEligibility(rule, candidate, { amountCents, claimantUserId: submitter, approvals }, access).eligible;
  };
  const claimCount = claims.slice(0, WAITING_SCAN_LIMIT).filter((claim) => {
    const subject = claimApprovalSubject(claim);
    return can("claim", Number(claim.amountCents ?? 0), claim.claimantUserId ? String(claim.claimantUserId) : null, claim.approvals ?? [], subject.payeeIds, subject.payeeNames);
  }).length;
  const billCount = bills.slice(0, WAITING_SCAN_LIMIT).filter((bill) =>
    can("bill", Number(bill.totalCents ?? 0), bill.submittedByUserId ? String(bill.submittedByUserId) : null, bill.approvals ?? [], [bill.vendorId ?? null], [bill.vendorName ?? null])
    && !((bill.editedByUserIds as string[] | undefined) ?? []).includes(me)).length;
  const batchCount = batches.slice(0, WAITING_SCAN_LIMIT).filter((batch) => {
    const live = (batch.items ?? []).filter((entry) => entry.status !== "removed");
    return can("payment", Number(batch.totalCents ?? 0), String(batch.makerKey ?? batch.createdByUserId ?? "") || null, batch.approvals ?? [], live.map((entry) => entry.payeeId ?? null), live.map((entry) => entry.payeeName ?? null));
  }).length;
  return {
    claims: claimCount,
    bills: billCount,
    payments: batchCount,
    total: claimCount + billCount + batchCount,
    capped: claims.length > WAITING_SCAN_LIMIT || bills.length > WAITING_SCAN_LIMIT || batches.length > WAITING_SCAN_LIMIT,
  };
}
