/**
 * PORTABLE FUNCTIONS: the current user's role and permissions.
 *
 * The handler reads only the portable users table. Permission expansion is a
 * pure role lookup built on the shared role vocabulary from access.ts.
 */

import type { PortableQueryCtx } from "../portable/ctx";
import { requireRolePortable, requireSocietyMembership, type Role } from "./access";

export const PERMISSIONS = [
  "society:read",
  "society:write",
  "society:update",
  "members:read",
  "members:write",
  "directors:read",
  "directors:write",
  "employees:read",
  "employees:write",
  "committees:read",
  "committees:write",
  "meetings:read",
  "meetings:write",
  "minutes:read",
  "minutes:write",
  "minutes:approve",
  "agendas:read",
  "agendas:write",
  "motions:read",
  "motions:write",
  "proxies:read",
  "proxies:write",
  "conflicts:read",
  "conflicts:write",
  "attestations:read",
  "attestations:write",
  "auditors:read",
  "auditors:write",
  "courtOrders:read",
  "courtOrders:write",
  "filings:read",
  "filings:write",
  "filings:submit",
  "deadlines:read",
  "deadlines:write",
  "commitments:read",
  "commitments:write",
  "agreements:read",
  "agreements:write",
  "financials:read",
  "financials:write",
  // Scoped finance authority (shared/financeRoles.ts). Admins and Owners hold
  // all of them; none ends in ":read", so read-only roles never pick them up.
  "financials:approve", // approve bills, claims and proposed adjusting entries
  "financials:close", // close and reopen periods, move the books lock, post the year-end close
  "financials:manage", // finance settings: connections, approval rules, books setup
  "financials:adjust", // propose adjusting entries for review
  "financials:export", // export the books and the accountant hand-off pack
  "elections:read",
  "elections:write",
  "elections:tally",
  "grants:read",
  "grants:write",
  "documents:read",
  "documents:write",
  "users:read",
  "users:write",
  "tasks:read",
  "tasks:write",
  "exports:read",
  "exports:download",
  "settings:read",
  "settings:write",
  "settings:manage",
  "audit:read",
  "volunteers:read",
  "volunteers:write",
  "communications:read",
  "communications:write",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const ALL_READ: Permission[] = PERMISSIONS.filter((permission) => permission.endsWith(":read"));

const DIRECTOR_PERMISSIONS: readonly Permission[] = [
  ...ALL_READ,
  "meetings:write",
  "minutes:write",
  "agendas:write",
  "documents:write",
  "exports:download",
  // Directors could already export the books (exports:download + financials:read).
  "financials:export",
];

export const ROLE_MATRIX: Record<Role, readonly Permission[]> = {
  Owner: PERMISSIONS,
  Admin: PERMISSIONS.filter((permission) => permission !== "settings:manage"),
  Director: DIRECTOR_PERMISSIONS,
  Treasurer: [
    ...DIRECTOR_PERMISSIONS,
    "financials:write",
    "financials:approve",
    "financials:close",
    "financials:manage",
    "financials:adjust",
  ],
  Bookkeeper: [
    "society:read",
    "tasks:read",
    "financials:read",
    "financials:write",
    "financials:adjust",
    "financials:export",
  ],
  // Finance only: no members, directors, meetings, documents or exports of them.
  Accountant: [
    "society:read",
    "financials:read",
    "financials:adjust",
    "financials:export",
  ],
  Member: [
    "society:read",
    "members:read",
    "meetings:read",
    "minutes:read",
    "elections:read",
    "documents:read",
    "grants:read",
    "agendas:read",
    "motions:read",
    "volunteers:read",
    "communications:read",
    "tasks:read",
  ],
  Viewer: ALL_READ,
};

export function hasPermission(role: string, permission: Permission): boolean {
  if (!Object.prototype.hasOwnProperty.call(ROLE_MATRIX, role)) return false;
  return (ROLE_MATRIX[role as Role] as readonly string[]).includes(permission);
}

export function listPermissionsForRole(role: string): readonly Permission[] {
  if (!Object.prototype.hasOwnProperty.call(ROLE_MATRIX, role)) return [];
  return ROLE_MATRIX[role as Role];
}

export async function myPermissionsPortable(
  ctx: PortableQueryCtx,
  { userId, societyId }: { userId: string; societyId: string },
) {
  const currentUser = await requireSocietyMembership(ctx, societyId);
  if (currentUser._id !== userId) await requireRolePortable(ctx, { societyId, required: "Admin" });
  const user = currentUser._id === userId ? currentUser : await ctx.db.get(userId, "users");
  if (!user || user.societyId !== societyId) return { role: null, permissions: [] };
  return { role: user.role, permissions: !user.status || user.status === "Active" ? listPermissionsForRole(String(user.role)) : [] };
}

/** The current membership, never an actor or role supplied by the caller. */
export async function requirePermissionPortable(
  ctx: PortableQueryCtx,
  societyId: string,
  permission: Permission,
) {
  const user = await requireSocietyMembership(ctx, societyId);
  if (!hasPermission(String(user.role), permission)) {
    throw new Error(`Permission ${permission} required.`);
  }
  if (!serviceScopeAllows(ctx, permission)) throw new Error(`Service scope ${permission} required.`);
  return user;
}

function serviceScopeAllows(ctx: PortableQueryCtx, permission: Permission) {
  if (ctx.principal.kind !== "service") return true;
  const scopes = ctx.principal.scopes;
  const resource = permission.split(":")[0];
  return scopes.includes("*") || scopes.includes(permission) || scopes.includes(`${resource}:*`);
}

/** Whether an already-resolved membership holds a permission, including the service scope. Never throws. */
export function principalHasPermission(ctx: PortableQueryCtx, user: { role?: unknown }, permission: Permission) {
  return hasPermission(String(user.role), permission) && serviceScopeAllows(ctx, permission);
}

/** Inspect the declared role policy, never grant access to the operation itself. */
export async function checkPermissionPortable(
  ctx: PortableQueryCtx,
  args: { userId: string; societyId: string; permission: string },
) {
  const { permissions } = await myPermissionsPortable(ctx, args);
  return (permissions as readonly string[]).includes(args.permission);
}
