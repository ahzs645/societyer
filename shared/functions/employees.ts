/**
 * PORTABLE FUNCTIONS: the employees domain (list / create / update / remove).
 *
 * Straight CRUD over `ctx.db`, mirroring the members template. One handler runs
 * on hosted Convex, the local Dexie runtime, and the convex-test oracle.
 */

import type { PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, requireSocietyMembership } from "./access";
import { canReadPayrollRecordsAs } from "./payrollRecordAccess";

/**
 * Personal details only payroll-record holders (Owners and Admins) read:
 * birth date and home address. Everyone else who can list employees gets the
 * row without them, so no screen or API call shows them by accident.
 */
export const EMPLOYEE_PERSONAL_FIELDS = ["birthDate", "addressLine1", "addressLine2", "city", "province", "postalCode", "country"] as const;

function withoutPersonalFields<T extends Record<string, unknown>>(row: T): T {
  const copy: Record<string, unknown> = { ...row };
  for (const field of EMPLOYEE_PERSONAL_FIELDS) delete copy[field];
  return copy as T;
}

export interface EmployeeCreateArgs {
  societyId: string;
  firstName: string;
  lastName: string;
  email?: string;
  phone?: string;
  birthDate?: string;
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  province?: string;
  postalCode?: string;
  country?: string;
  sinSecretVaultItemId?: string;
  role: string;
  startDate: string;
  endDate?: string;
  employmentType: string;
  annualSalaryCents?: number;
  hourlyWageCents?: number;
  worksafeBCNumber?: string;
  cppExempt: boolean;
  eiExempt: boolean;
  notes?: string;
  /** Payroll provider the employee's history came from, e.g. "Wave". */
  providerName?: string;
  /** The employee's id in that provider. Set together with providerName. */
  providerEmployeeId?: string;
}

export interface EmployeePatch {
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  birthDate?: string;
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  province?: string;
  postalCode?: string;
  country?: string;
  sinSecretVaultItemId?: string;
  role?: string;
  startDate?: string;
  endDate?: string;
  employmentType?: string;
  annualSalaryCents?: number;
  hourlyWageCents?: number;
  worksafeBCNumber?: string;
  cppExempt?: boolean;
  eiExempt?: boolean;
  notes?: string;
  providerName?: string;
  providerEmployeeId?: string;
}

function cleanProviderText(value: string | undefined, max: number): string | undefined {
  if (value === undefined) return undefined;
  const text = value.trim();
  if (text.length > max) throw new Error(`Provider identity must be at most ${max} characters.`);
  return text || undefined;
}

/**
 * A provider identity is a pair: both the provider and its employee id, or
 * neither. One provider employee belongs to one employee in a workspace.
 */
async function assertProviderIdentity(
  ctx: PortableQueryCtx,
  societyId: string,
  providerName: string | undefined,
  providerEmployeeId: string | undefined,
  selfId?: string,
) {
  if (!providerName && !providerEmployeeId) return;
  if (!providerName || !providerEmployeeId)
    throw new Error("Enter both the payroll provider and the provider employee ID, or neither.");
  const existing = await ctx.db
    .query("employees")
    .withIndex("by_society_provider_employee", (q) =>
      q.eq("societyId", societyId).eq("providerName", providerName).eq("providerEmployeeId", providerEmployeeId),
    )
    .take(2);
  if (existing.some((row) => String(row._id) !== selfId))
    throw new Error("Another employee already has this provider employee ID.");
}

/** Employee rows as this reader may see them: without birth date and home address unless they hold payroll records. */
export async function employeeRowsForReader<T extends Record<string, unknown>>(ctx: PortableQueryCtx, societyId: string, rows: T[]): Promise<T[]> {
  const user = await requireSocietyMembership(ctx, societyId);
  return canReadPayrollRecordsAs(ctx, user) ? rows : rows.map(withoutPersonalFields);
}

export async function employeesList(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const rows = await ctx.db
    .query("employees")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
  return employeeRowsForReader(ctx, societyId, rows);
}

export async function employeeCreate(ctx: PortableMutationCtx, args: EmployeeCreateArgs): Promise<string> {
  await requireSocietyMembership(ctx, args.societyId);
  if (args.sinSecretVaultItemId) {
    await getOwned(ctx, "secretVaultItems", args.sinSecretVaultItemId, args.societyId);
  }
  const providerName = cleanProviderText(args.providerName, 120);
  const providerEmployeeId = cleanProviderText(args.providerEmployeeId, 200);
  await assertProviderIdentity(ctx, args.societyId, providerName, providerEmployeeId);
  const row: EmployeeCreateArgs = { ...args };
  delete row.providerName;
  delete row.providerEmployeeId;
  if (providerName && providerEmployeeId) Object.assign(row, { providerName, providerEmployeeId });
  return ctx.db.insert("employees", row);
}

export async function employeeUpdate(ctx: PortableMutationCtx, { id, patch }: { id: string; patch: EmployeePatch }): Promise<void> {
  const candidate = await ctx.db.get(id, "employees");
  if (!candidate) throw new Error("employees not found.");
  await requireSocietyMembership(ctx, String(candidate.societyId));
  await getOwned(ctx, "employees", id, String(candidate.societyId));
  if (patch.sinSecretVaultItemId) {
    await getOwned(ctx, "secretVaultItems", patch.sinSecretVaultItemId, String(candidate.societyId));
  }
  if (patch.providerName !== undefined || patch.providerEmployeeId !== undefined) {
    const providerName = patch.providerName !== undefined ? cleanProviderText(patch.providerName, 120) : (candidate.providerName as string | undefined);
    const providerEmployeeId = patch.providerEmployeeId !== undefined ? cleanProviderText(patch.providerEmployeeId, 200) : (candidate.providerEmployeeId as string | undefined);
    await assertProviderIdentity(ctx, String(candidate.societyId), providerName, providerEmployeeId, id);
    // An emptied pair is cleared rather than stored as blank text.
    await ctx.db.patch(id, { ...patch, providerName, providerEmployeeId });
    return;
  }
  await ctx.db.patch(id, patch);
}

export async function employeeRemove(ctx: PortableMutationCtx, { id }: { id: string }): Promise<void> {
  const candidate = await ctx.db.get(id, "employees");
  if (!candidate) return;
  await requireSocietyMembership(ctx, String(candidate.societyId));
  await getOwned(ctx, "employees", id, String(candidate.societyId));
  await ctx.db.delete(id);
}
