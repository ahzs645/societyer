/**
 * Payroll records that carry a SIN or raw payroll source data: pay stubs and
 * other payroll documents, and restricted source evidence (whose excerpt can
 * hold the provider's raw JSON, SIN included).
 *
 * One rule for every read path (document lists, single reads, file URLs,
 * version downloads, exports and evidence views): only people who administer
 * employee records — the `employees:write` permission, Owners and Admins in
 * the role matrix — open them. Every other role can read pay-run totals in
 * the payroll register, but not these source records.
 *
 * Pay statements follow the same rule (requirePayStatementAccess): finance
 * roles without payroll access (Treasurer, Bookkeeper, Accountant) read run
 * totals only. The one other reader is the employee themselves, on their
 * personal pay page (shared/functions/payrollSelfService.ts): a link tied to
 * that one employee plus a correct date of birth opens their own statements
 * and nothing else.
 */

import type { PortableQueryCtx } from "../portable/ctx";
import { normalizeDocumentCategory } from "../documentCategories";
import { requireSocietyMembership } from "./access";
import { principalHasPermission, requirePermissionPortable, type Permission } from "./permissions";

export const PAYROLL_RECORD_PERMISSION: Permission = "employees:write";

/** Tags that mark a document as a payroll record, compared case- and punctuation-insensitively. */
const PAYROLL_TAG_KEYS = new Set(["payroll", "paystub", "paystubs", "paystatement", "paystatements"]);

function tagKey(value: unknown) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** A Payroll-category document (any spelling or alias) or one tagged payroll / pay-stub / pay-statement. */
export function isPayrollDocument(document: Readonly<Record<string, unknown>> | null | undefined): boolean {
  if (!document) return false;
  if (normalizeDocumentCategory(document.category) === "Payroll") return true;
  return Array.isArray(document.tags) && document.tags.some((tag) => PAYROLL_TAG_KEYS.has(tagKey(tag)));
}

/** Source evidence marked restricted, by sensitivity or access level. */
export function isRestrictedSourceEvidence(row: Readonly<Record<string, unknown>> | null | undefined): boolean {
  return row?.sensitivity === "restricted" || row?.accessLevel === "restricted";
}

/** The membership already resolved for this request may open payroll records. */
export function canReadPayrollRecordsAs(ctx: PortableQueryCtx, user: { role?: unknown }) {
  return principalHasPermission(ctx, user, PAYROLL_RECORD_PERMISSION);
}

/** The current principal may open payroll records in this workspace. */
export async function canReadPayrollRecords(ctx: PortableQueryCtx, societyId: string) {
  return canReadPayrollRecordsAs(ctx, await requireSocietyMembership(ctx, societyId));
}

/**
 * Pay statements (imported or calculated) and anything built from them: run
 * statement bundles, delivery records, T4 employee copies. Finance read,
 * employee read and the payroll-record permission, from the current membership.
 */
export async function requirePayStatementAccess(ctx: PortableQueryCtx, societyId: string) {
  await requirePermissionPortable(ctx, societyId, "financials:read");
  await requirePermissionPortable(ctx, societyId, "employees:read");
  return requirePermissionPortable(ctx, societyId, PAYROLL_RECORD_PERMISSION);
}

/** A restricted evidence row without its excerpt, unless the reader may open payroll records. */
export function sourceEvidenceForReader<T extends Readonly<Record<string, unknown>>>(row: T, canReadRestricted: boolean): T {
  if (canReadRestricted || !isRestrictedSourceEvidence(row) || row.excerpt === undefined) return row;
  return { ...row, excerpt: undefined, excerptWithheld: true };
}
