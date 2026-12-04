/**
 * PORTABLE FUNCTIONS: who prepared, approved and finalized a calculated pay run.
 *
 * The person who prepared a pay run (who last saved its draft) can't also
 * approve it while someone else in the workspace may approve payroll. In a
 * one-person office nobody else can, so they may approve it themselves and the
 * run records that it was self-approved. An owner can turn the rule off in
 * payroll settings; it applies unless they do. Payment batches already block
 * self-approval the same way (shared/functions/paymentBatches.ts).
 */
import type { PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, requireSocietyMembership } from "./access";
import { hasPermission, requirePermissionPortable } from "./permissions";
import { payrollRead, payrollWrite, type PayrollRow } from "./payrollCalculationData";

/** Calculated payroll is approved by someone who can both edit the books and see employees. */
export function canApprovePayrollRole(role: unknown): boolean {
  return hasPermission(String(role ?? ""), "financials:write") && hasPermission(String(role ?? ""), "employees:read");
}

type UserRow = { _id: string; role?: unknown; status?: unknown; displayName?: unknown; name?: unknown };
const active = (user: UserRow) => !user.status || user.status === "Active";

/** The workspace's people who may approve payroll (bounded; a workspace has few). */
export async function payrollApprovers(ctx: PortableQueryCtx, societyId: string): Promise<UserRow[]> {
  const users = (await ctx.db.query("users").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(500)) as UserRow[];
  return users.filter((user) => active(user) && canApprovePayrollRole(user.role));
}

async function payrollSettingsRow(ctx: PortableQueryCtx, societyId: string): Promise<PayrollRow | null> {
  const rows = (await ctx.db.query("payrollSettings").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(10)) as PayrollRow[];
  return rows.sort((a, b) => String(a._id).localeCompare(String(b._id)))[0] ?? null;
}

/** Whether the preparer may approve their own pay run (off unless an owner turned it on). */
export async function payrollSelfApprovalAllowed(ctx: PortableQueryCtx, societyId: string): Promise<boolean> {
  return (await payrollSettingsRow(ctx, societyId))?.allowPayrollSelfApproval === true;
}

/** Who prepared a calculation: who last saved its draft. Older rows fall back to their last editor. */
export function payrollPreparer(row: PayrollRow): { userId?: string; atISO?: string } {
  return {
    userId: row.preparedByUserId ?? row.updatedByUserId ?? row.createdByUserId,
    atISO: row.preparedAtISO ?? (row.status === "draft" ? row.updatedAtISO : undefined),
  };
}

export type PayrollApprovalCheck =
  | { allowed: true; selfApproved: boolean; reason?: undefined }
  | { allowed: false; selfApproved: false; reason: string };

/**
 * May `actorId` approve this calculation? The preparer is refused while at
 * least one other person can approve payroll, unless the rule is turned off.
 */
export async function payrollApprovalCheck(ctx: PortableQueryCtx, societyId: string, row: PayrollRow, actorId: string): Promise<PayrollApprovalCheck> {
  const preparer = payrollPreparer(row).userId;
  if (!preparer || String(preparer) !== String(actorId)) return { allowed: true, selfApproved: false };
  const others = (await payrollApprovers(ctx, societyId)).filter((user) => String(user._id) !== String(actorId));
  if (!others.length) return { allowed: true, selfApproved: true };
  if (await payrollSelfApprovalAllowed(ctx, societyId)) return { allowed: true, selfApproved: true };
  const count = others.length === 1 ? "1 other person" : `${others.length} other people`;
  // Name who can approve (a few at most), so the preparer knows whom to ask.
  const names = others.slice(0, 3).map((user) => `${String(user.displayName ?? user.name ?? "Unnamed member")} (${String(user.role ?? "member")})`);
  const who = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")}${others.length > names.length ? ", " : " or "}${names[names.length - 1]}${others.length > names.length ? " or someone else who can" : ""}`;
  return {
    allowed: false,
    selfApproved: false,
    reason: `You can't approve your own pay run. You prepared it, and ${count} in this workspace can approve payroll; ask ${who} to approve it.`,
  };
}

async function personName(ctx: PortableQueryCtx, userId: string | undefined): Promise<string | null> {
  if (!userId) return null;
  if (String(userId).startsWith("local-workspace-owner:")) return "Workspace owner";
  const user = (await ctx.db.get(String(userId), "users").catch(() => null)) as UserRow | null;
  if (!user) return "A former member";
  return String(user.displayName ?? user.name ?? "Unnamed member");
}

export type PayrollSignoffStep = { name: string; atISO: string | null } | null;
export type PayrollSignoff = {
  status: string;
  preparedBy: PayrollSignoffStep;
  approvedBy: PayrollSignoffStep;
  finalizedBy: PayrollSignoffStep;
  selfApproved: boolean;
  /** For a draft: may the person looking approve it, and if not, why. */
  viewer: { canApprove: boolean; reason: string | null; isPreparer: boolean };
  rule: { selfApprovalAllowed: boolean; approverCount: number };
};

/** Prepared, approved and finalized by whom and when, for the run review and the finished run. */
export async function signoffPortable(ctx: PortableQueryCtx, args: { societyId: string; id: string }): Promise<PayrollSignoff> {
  await payrollRead(ctx, args.societyId, false);
  const row = await getOwned<PayrollRow>(ctx, "payrollCalculations", args.id, args.societyId);
  const viewer = await requireSocietyMembership(ctx, args.societyId);
  const preparer = payrollPreparer(row);
  const step = async (userId: string | undefined, atISO: string | undefined): Promise<PayrollSignoffStep> => {
    const name = await personName(ctx, userId);
    return name ? { name, atISO: atISO ?? null } : null;
  };
  const check = row.status === "draft" ? await payrollApprovalCheck(ctx, args.societyId, row, String(viewer._id)) : null;
  const approvers = await payrollApprovers(ctx, args.societyId);
  return {
    status: row.status,
    preparedBy: await step(preparer.userId, preparer.atISO),
    approvedBy: await step(row.approvedByUserId, row.approvedAtISO),
    finalizedBy: await step(row.finalizedByUserId, row.finalizedAtISO),
    selfApproved: row.selfApproved === true,
    viewer: {
      canApprove: Boolean(check?.allowed) && canApprovePayrollRole(viewer.role),
      reason: check && !check.allowed ? check.reason : null,
      isPreparer: Boolean(preparer.userId) && String(preparer.userId) === String(viewer._id),
    },
    rule: { selfApprovalAllowed: await payrollSelfApprovalAllowed(ctx, args.societyId), approverCount: approvers.length },
  };
}

/** Turn the separate-approver rule off or back on. Owners only. */
export async function saveSelfApprovalPortable(ctx: PortableMutationCtx, args: { societyId: string; allowPayrollSelfApproval: boolean }) {
  await payrollWrite(ctx, args.societyId, false);
  await requirePermissionPortable(ctx, args.societyId, "settings:manage");
  if (typeof args.allowPayrollSelfApproval !== "boolean") throw new Error("Choose whether the preparer may approve their own pay runs.");
  const existing = await payrollSettingsRow(ctx, args.societyId);
  const at = new Date().toISOString();
  const changed = (existing?.allowPayrollSelfApproval === true) !== args.allowPayrollSelfApproval;
  if (existing) await ctx.db.patch(existing._id, { allowPayrollSelfApproval: args.allowPayrollSelfApproval, updatedAtISO: at });
  else await ctx.db.insert("payrollSettings", { societyId: args.societyId, remitterType: "regular", allowPayrollSelfApproval: args.allowPayrollSelfApproval, updatedAtISO: at });
  // The person this rule constrains can turn it off, so the change is always in the audit log.
  if (changed) {
    const actor = await requireSocietyMembership(ctx, args.societyId);
    await ctx.db.insert("activity", {
      societyId: args.societyId,
      actor: String(actor.displayName ?? actor.email ?? "Workspace owner"),
      entityType: "payrollSettings",
      action: args.allowPayrollSelfApproval ? "payroll-self-approval-allowed" : "payroll-self-approval-blocked",
      summary: args.allowPayrollSelfApproval
        ? "Allowed the person who prepares a pay run to approve it."
        : "Required someone other than the preparer to approve each pay run.",
      createdAtISO: at,
    });
  }
  return null;
}
