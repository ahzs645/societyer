/**
 * PORTABLE FUNCTIONS: the access review an auditor or the board asks for once
 * a year — who holds finance access, through which role and permissions,
 * since when, granted by whom, until when, and when they were last active.
 *
 * "Since" and "granted by" come from the audit log's role changes (which
 * record the old and new role) and the membership's creation; rows from
 * before that was recorded say so instead of guessing.
 */
import type { PortableDoc, PortableQueryCtx } from "../portable/ctx";
import { requirePermissionPortable, listPermissionsForRole } from "./permissions";
import { FINANCE_PERMISSIONS, FINANCE_PERMISSION_LABELS, type FinancePermission } from "../financeRoles";
import { financeAccessEndsOn } from "../financeAccessWindow";
import { auditCsvLines } from "../auditExport";

const USER_LIMIT = 500;
const HISTORY_PER_USER = 40;

export const ACCESS_REVIEW_HEADER = [
  "name", "email", "role", "status", "finance_permissions", "since", "granted_by", "access_ends_on", "last_active",
] as const;

export type AccessReviewRow = {
  userId: string;
  name: string;
  email: string;
  role: string;
  status: string;
  financePermissions: string[];
  since: string | null;
  grantedBy: string | null;
  accessEndsOn: string | null;
  lastActive: string | null;
};

/** Everyone holding any finance permission, with where their access came from. */
export async function accessReviewPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requirePermissionPortable(ctx, societyId, "users:write");
  const users = await ctx.db.query("users").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(USER_LIMIT);
  const rows: AccessReviewRow[] = [];
  for (const user of users) {
    if (user.mergedIntoUserId) continue;
    const role = String(user.role ?? "");
    const finance = (listPermissionsForRole(role) as readonly string[]).filter((permission): permission is FinancePermission => (FINANCE_PERMISSIONS as readonly string[]).includes(permission));
    if (!finance.length) continue;
    const history = await ctx.db.query<PortableDoc>("activity")
      .withIndex("by_entity", (q) => q.eq("societyId", societyId).eq("entityType", "user").eq("entityId", String(user._id)))
      .order("desc")
      .take(HISTORY_PER_USER);
    const granted = history.find((row) => row.newRole === role) ?? history.find((row) => row.action === "created");
    rows.push({
      userId: String(user._id),
      name: String(user.displayName ?? user.email ?? "Unnamed user"),
      email: String(user.email ?? ""),
      role,
      status: String(user.status ?? "Active"),
      financePermissions: finance.map((permission) => FINANCE_PERMISSION_LABELS[permission]),
      since: granted ? String(granted.createdAtISO ?? "").slice(0, 10) || null : user.createdAtISO ? String(user.createdAtISO).slice(0, 10) : null,
      grantedBy: granted ? String(granted.actor ?? "") || null : null,
      accessEndsOn: financeAccessEndsOn(user),
      lastActive: user.lastLoginAtISO ? String(user.lastLoginAtISO).slice(0, 10) : null,
    });
  }
  rows.sort((a, b) => a.role.localeCompare(b.role) || a.name.localeCompare(b.name));
  const csv = auditCsvLines([
    [...ACCESS_REVIEW_HEADER],
    ...rows.map((row) => [row.name, row.email, row.role, row.status, row.financePermissions.join("; "), row.since ?? "", row.grantedBy ?? "not recorded", row.accessEndsOn ?? "", row.lastActive ?? "never"]),
  ]);
  return { rows, csv, truncated: users.length >= USER_LIMIT };
}
