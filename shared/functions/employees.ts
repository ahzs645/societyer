import { recycle } from "./recycleBin";
/**
 * PORTABLE FUNCTIONS: the employees domain (list / create / update / remove).
 *
 * Straight CRUD over `ctx.db`, mirroring the members template. One handler runs
 * on hosted Convex, the local Dexie runtime, and the convex-test oracle.
 */

import type { PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, requireSocietyMembership } from "./access";
import { canReadPayrollRecordsAs } from "./payrollRecordAccess";
import { payrollSaveRoePortable } from "./businessRegisters";
import { isCalendarDate } from "../businessRegisters";
import { EMPLOYMENT_END_REASONS, EMPLOYMENT_END_REASON_VALUES } from "../payrollLabels";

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
  // Clearing the last day (a rehire, or a mistake) clears why employment ended.
  if (patch.endDate !== undefined && !patch.endDate && candidate.endReason) {
    await ctx.db.patch(id, { endReason: undefined, endRecordedAtISO: undefined });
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

/**
 * Records that refer to an employee and must be kept with them. Canadian
 * payroll records (pay, deductions, TD1s, ROEs, slips) are kept for six years,
 * so a person with any of these can't be deleted: their employment is ended
 * instead. Each check reads by index or a bounded scan; a scan that can't see
 * everything counts as history, so the answer errs toward keeping the record.
 */
export const EMPLOYEE_HISTORY_LABELS = {
  payRuns: "pay runs",
  payStatements: "pay statements",
  payrollProfiles: "payroll profiles",
  workDays: "hours worked",
  openingBalances: "opening payroll balances",
  leave: "vacation records",
  td1: "TD1 forms",
  roe: "records of employment",
  slips: "year-end slips",
  payees: "bank payment details",
  payPage: "pay page links",
  payPageRequests: "pay page requests",
  statementNotices: "pay statement notices",
  t4Copies: "T4 employee copies",
} as const;
export type EmployeeHistoryKind = keyof typeof EMPLOYEE_HISTORY_LABELS;

const HISTORY_SCAN_LIMIT = 1000;

async function hasIndexedRow(ctx: PortableQueryCtx, table: string, index: string, societyId: string, employeeId: string) {
  const row = await ctx.db
    .query(table)
    .withIndex(index, (q) => q.eq("societyId", societyId).eq("employeeId", employeeId))
    .first();
  return Boolean(row);
}

async function scanFor(ctx: PortableQueryCtx, table: string, societyId: string, match: (row: Record<string, unknown>) => boolean) {
  const rows = await ctx.db.query(table).withIndex("by_society", (q) => q.eq("societyId", societyId)).take(HISTORY_SCAN_LIMIT + 1);
  return rows.length > HISTORY_SCAN_LIMIT || rows.some(match);
}

export async function employeeHistoryKinds(ctx: PortableQueryCtx, societyId: string, employeeId: string): Promise<EmployeeHistoryKind[]> {
  const found: EmployeeHistoryKind[] = [];
  const indexed: Array<[EmployeeHistoryKind, string, string]> = [
    ["payStatements", "payStatements", "by_society_employee"],
    ["payrollProfiles", "payrollEmployeeProfiles", "by_society_employee_from"],
    ["workDays", "payrollWorkDays", "by_society_employee_date"],
    ["openingBalances", "payrollOpeningBalances", "by_society_employee_year"],
    ["payrollProfiles", "payrollRecurringItems", "by_society_employee"],
    ["leave", "payrollVacationPeriods", "by_society_employee_service"],
    ["leave", "payrollVacationRequests", "by_society_employee_start"],
    ["td1", "payrollTd1Declarations", "by_society_employee_effective"],
    ["roe", "payrollRoeWorkflowCases", "by_society_employee"],
    // The employee pay page (shared/functions/payrollSelfService.ts): its links,
    // what the employee sent through it, statement notices and published T4 copies.
    ["payPage", "payrollEmployeeLinks", "by_society_employee"],
    ["payPageRequests", "payrollEmployeeRequests", "by_society_employee"],
    ["statementNotices", "payrollStatementDeliveries", "by_society_employee"],
    ["t4Copies", "payrollT4EmployeeCopies", "by_society_employee_year"],
  ];
  for (const [kind, table, index] of indexed) {
    if (found.includes(kind)) continue;
    if (await hasIndexedRow(ctx, table, index, societyId, employeeId)) found.push(kind);
  }
  // Pay runs keep one line per employee. Read them a page at a time by bytes,
  // since a run's lines can be large; an unfinished read counts as history.
  const runs = await ctx.db
    .query("payRuns")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .paginate({ numItems: HISTORY_SCAN_LIMIT, cursor: null, maximumBytesRead: 8_000_000 });
  const lines = (run: Record<string, unknown>) => (Array.isArray(run.lines) ? (run.lines as Array<Record<string, unknown>>) : []);
  if (!runs.isDone || runs.page.some((run) => lines(run).some((line) => String(line.employeeId ?? "") === employeeId))) found.push("payRuns");
  if (!found.includes("roe") && (await scanFor(ctx, "recordsOfEmployment", societyId, (row) => String(row.employeeId ?? "") === employeeId))) found.push("roe");
  if (await scanFor(ctx, "payrollSlips", societyId, (row) => String(row.employeeId ?? "") === employeeId)) found.push("slips");
  const payee = await ctx.db.query("paymentPayees").withIndex("by_employee", (q) => q.eq("employeeId", employeeId)).first();
  if (payee && String(payee.societyId) === societyId) found.push("payees");
  return found;
}

function historyList(kinds: readonly EmployeeHistoryKind[]) {
  const labels = [...new Set(kinds.map((kind) => EMPLOYEE_HISTORY_LABELS[kind]))];
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/** What payroll history an employee has, for the delete and end-employment screens. */
export async function employeePayrollHistory(ctx: PortableQueryCtx, { id }: { id: string }) {
  const candidate = await ctx.db.get(id, "employees");
  if (!candidate) return null;
  const societyId = String(candidate.societyId);
  await requireSocietyMembership(ctx, societyId);
  await getOwned(ctx, "employees", id, societyId);
  const kinds = await employeeHistoryKinds(ctx, societyId, id);
  return { kinds, labels: kinds.map((kind) => EMPLOYEE_HISTORY_LABELS[kind]), canDelete: kinds.length === 0 };
}

export async function employeeRemove(ctx: PortableMutationCtx, { id }: { id: string }) {
  const candidate = await ctx.db.get(id, "employees");
  if (!candidate) return;
  await requireSocietyMembership(ctx, String(candidate.societyId));
  await getOwned(ctx, "employees", id, String(candidate.societyId));
  const kinds = await employeeHistoryKinds(ctx, String(candidate.societyId), id);
  if (kinds.length) {
    const name = `${String(candidate.firstName ?? "")} ${String(candidate.lastName ?? "")}`.trim() || "This employee";
    throw new Error(
      `${name} can't be deleted because they have ${historyList(kinds)}. Payroll records must be kept for six years, so end their employment instead.`,
    );
  }
  return recycle(ctx,"employees",candidate);
}

export interface EmployeeEndEmploymentArgs {
  id: string;
  lastDay: string;
  reason: string;
  notes?: string;
  /** Add a record of employment to issue, with the reason's suggested code. */
  addRecordOfEmployment?: boolean;
}

/**
 * Ending employment keeps the person and their payroll history: it records the
 * last day and why, which leaves them out of new pay runs after that day, and
 * can add the record of employment that's now owed. Final pay is a separate,
 * calculated run.
 */
export async function employeeEndEmployment(ctx: PortableMutationCtx, args: EmployeeEndEmploymentArgs): Promise<{ recordOfEmploymentId: string | null }> {
  const candidate = await ctx.db.get(args.id, "employees");
  if (!candidate) throw new Error("employees not found.");
  const societyId = String(candidate.societyId);
  await requireSocietyMembership(ctx, societyId);
  await getOwned(ctx, "employees", args.id, societyId);
  if (!isCalendarDate(args.lastDay)) throw new Error("Last day: enter a date.");
  if (candidate.startDate && args.lastDay < String(candidate.startDate)) throw new Error("Last day: pick a date on or after their start date.");
  if (!(EMPLOYMENT_END_REASON_VALUES as readonly string[]).includes(args.reason)) throw new Error("Reason: choose one of the listed reasons.");
  const notes = typeof args.notes === "string" ? args.notes.trim().slice(0, 2000) : "";
  await ctx.db.patch(args.id, {
    endDate: args.lastDay,
    endReason: args.reason,
    endRecordedAtISO: new Date().toISOString(),
    ...(notes ? { notes: [String(candidate.notes ?? "").trim(), `Employment ended ${args.lastDay}: ${notes}`].filter(Boolean).join("\n").slice(0, 4000) } : {}),
  });
  if (!args.addRecordOfEmployment) return { recordOfEmploymentId: null };
  const existing = await ctx.db.query("recordsOfEmployment").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(HISTORY_SCAN_LIMIT);
  const same = existing.find((row) => String(row.employeeId ?? "") === args.id && row.lastDayPaid === args.lastDay);
  if (same) return { recordOfEmploymentId: String(same._id) };
  const reasonCode = EMPLOYMENT_END_REASONS.find((reason) => reason.value === args.reason)?.roeCode ?? "K";
  const id = await payrollSaveRoePortable(ctx, { societyId, employeeId: args.id, reasonCode, lastDayPaid: args.lastDay, status: "to_issue" });
  return { recordOfEmploymentId: id ? String(id) : null };
}
