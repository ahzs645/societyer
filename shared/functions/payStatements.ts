/**
 * PORTABLE FUNCTIONS: pay statements imported from a payroll provider.
 *
 * forPayRun / forEmployee: payroll-record readers list the statements for one
 *   pay run or one employee. A statement is a payroll record (the employee's
 *   pay and, from some providers, home address), so it needs finance read plus
 *   the payroll-record permission (Owners and Admins), like pay stubs.
 * upsertImported: the importer's idempotent write, keyed by the provider's
 *   statement key. Exposed only as an internal Convex mutation.
 */

import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned } from "./access";
import { requirePermissionPortable } from "./permissions";
import { PAYROLL_RECORD_PERMISSION } from "./payrollRecordAccess";
import {
  isProviderImportedStatement,
  validatePayrollStatement,
  type PayrollStatement,
} from "../payrollReporting";

export type PayStatementRow = PortableDoc & {
  societyId: string;
  payRunId?: string;
  employeeId?: string;
  provider: string;
  providerStatementKey: string;
  originalDocumentId?: string;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  statement: PayrollStatement;
  createdAtISO: string;
  updatedAtISO: string;
};

export type PayStatementListItem = {
  _id: string;
  payRunId?: string;
  employeeId?: string;
  provider: string;
  providerStatementKey: string;
  originalDocumentId?: string;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  employeeName: string;
  netCents: number;
  statement: PayrollStatement;
};

/** A pay run holds at most a few hundred statements; refuse rather than truncate. */
const LIST_LIMIT = 1000;

export async function requirePayrollRead(ctx: PortableQueryCtx, societyId: string) {
  await requirePermissionPortable(ctx, societyId, "financials:read");
  await requirePermissionPortable(ctx, societyId, "employees:read");
  await requirePermissionPortable(ctx, societyId, PAYROLL_RECORD_PERMISSION);
}

function listItem(row: PayStatementRow): PayStatementListItem {
  return {
    _id: row._id,
    ...(row.payRunId ? { payRunId: row.payRunId } : {}),
    ...(row.employeeId ? { employeeId: row.employeeId } : {}),
    provider: row.provider,
    providerStatementKey: row.providerStatementKey,
    ...(row.originalDocumentId ? { originalDocumentId: row.originalDocumentId } : {}),
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    payDate: row.payDate,
    employeeName: row.statement.employee.name,
    netCents: row.statement.totals.netCents,
    statement: row.statement,
  };
}

function bounded(rows: PayStatementRow[]): PayStatementListItem[] {
  if (rows.length > LIST_LIMIT)
    throw new Error(`More than ${LIST_LIMIT} pay statements match; narrow the selection.`);
  return rows.map(listItem);
}

export async function forPayRunPortable(
  ctx: PortableQueryCtx,
  { societyId, payRunId }: { societyId: string; payRunId: string },
): Promise<PayStatementListItem[]> {
  await requirePayrollRead(ctx, societyId);
  await getOwned(ctx, "payRuns", payRunId, societyId);
  const rows = await ctx.db
    .query<PayStatementRow>("payStatements")
    .withIndex("by_society_pay_run", (q) => q.eq("societyId", societyId).eq("payRunId", payRunId))
    .take(LIST_LIMIT + 1);
  return bounded(rows).sort(
    (a, b) => a.employeeName.localeCompare(b.employeeName) || a.providerStatementKey.localeCompare(b.providerStatementKey),
  );
}

export async function forEmployeePortable(
  ctx: PortableQueryCtx,
  { societyId, employeeId }: { societyId: string; employeeId: string },
): Promise<PayStatementListItem[]> {
  await requirePayrollRead(ctx, societyId);
  await getOwned(ctx, "employees", employeeId, societyId);
  const rows = await ctx.db
    .query<PayStatementRow>("payStatements")
    .withIndex("by_society_employee", (q) => q.eq("societyId", societyId).eq("employeeId", employeeId))
    .take(LIST_LIMIT + 1);
  return bounded(rows).sort(
    (a, b) => b.payDate.localeCompare(a.payDate) || a.providerStatementKey.localeCompare(b.providerStatementKey),
  );
}

export type UpsertImportedPayStatementArgs = {
  societyId: string;
  payRunId?: string;
  employeeId?: string;
  provider: string;
  providerStatementKey: string;
  originalDocumentId?: string;
  statement: PayrollStatement;
};

/**
 * Create or update the statement with this provider key. Internal only: the
 * caller is the importer, so there is no principal to authorize; every
 * referenced row must still belong to the same workspace.
 */
export async function upsertImportedPortable(
  ctx: PortableMutationCtx,
  args: UpsertImportedPayStatementArgs,
): Promise<{ id: string; created: boolean }> {
  const society = await ctx.db.get(args.societyId, "societies");
  if (!society) throw new Error("Organization not found.");
  const provider = args.provider.trim();
  const key = args.providerStatementKey.trim();
  if (!provider || provider.length > 120) throw new Error("Enter the payroll provider (at most 120 characters).");
  if (!key || key.length > 500) throw new Error("Enter the provider statement key (at most 500 characters).");
  const statement = validatePayrollStatement(args.statement);
  if (!isProviderImportedStatement(statement))
    throw new Error("Only provider-imported statements can be stored as imported pay statements.");
  if (args.payRunId) {
    const run = await getOwned(ctx, "payRuns", args.payRunId, args.societyId);
    if (run.source !== "import") throw new Error("Imported statements belong to an imported pay run.");
    if (run.payDate !== statement.payDate) throw new Error("The statement's pay date doesn't match its pay run.");
  }
  if (args.employeeId) await getOwned(ctx, "employees", args.employeeId, args.societyId);
  if (args.originalDocumentId) await getOwned(ctx, "documents", args.originalDocumentId, args.societyId);

  const existing = await ctx.db
    .query<PayStatementRow>("payStatements")
    .withIndex("by_society_key", (q) => q.eq("societyId", args.societyId).eq("providerStatementKey", key))
    .take(2);
  if (existing.length > 1) throw new Error("This provider statement key is recorded more than once; reconcile it first.");
  const at = new Date().toISOString();
  const fields = {
    payRunId: args.payRunId,
    employeeId: args.employeeId,
    provider,
    providerStatementKey: key,
    originalDocumentId: args.originalDocumentId,
    periodStart: statement.periodStart,
    periodEnd: statement.periodEnd,
    payDate: statement.payDate,
    statement,
    updatedAtISO: at,
  };
  if (existing[0]) {
    if (existing[0].provider !== provider) throw new Error("This statement key belongs to another provider.");
    await ctx.db.patch(existing[0]._id, fields);
    return { id: existing[0]._id, created: false };
  }
  const id = await ctx.db.insert("payStatements", { societyId: args.societyId, ...fields, createdAtISO: at });
  return { id, created: true };
}
