/**
 * Finance permission checks for handlers.
 *
 * Finance handlers used to ask for a rank ("at least a Director", "an Admin").
 * The finance seats (Treasurer, Bookkeeper, Accountant) don't sit on that
 * ladder, so the handlers ask for the finance permission the action needs
 * instead. Owners and Admins hold every finance permission, so they keep all
 * the access they had. See shared/financeRoles.ts for the policy.
 */
import type { PortableQueryCtx } from "../portable/ctx";
import type { FinancePermission } from "../financeRoles";
import { requireSocietyMembership, type PortableUserRow } from "./access";
import { principalHasPermission, requirePermissionPortable } from "./permissions";

/** The current membership with `permission`; a client-supplied actor must be that same person. */
export async function requireFinancePermission(
  ctx: PortableQueryCtx,
  societyId: string,
  permission: FinancePermission,
  actingUserId?: string | null,
): Promise<PortableUserRow> {
  const user = await requirePermissionPortable(ctx, societyId, permission);
  if (actingUserId && actingUserId !== user._id) throw new Error("Authenticated actor does not match the current principal.");
  return user;
}

/** Whether the current principal holds `permission` here. Never throws for a missing permission. */
export async function holdsFinancePermission(ctx: PortableQueryCtx, societyId: string, permission: FinancePermission): Promise<boolean> {
  try {
    const user = await requireSocietyMembership(ctx, societyId);
    return principalHasPermission(ctx, user, permission);
  } catch {
    return false;
  }
}
