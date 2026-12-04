/**
 * PORTABLE FUNCTIONS: employee self-service for payroll.
 *
 * Administrator side (payroll-record holders: Owners and Admins):
 *   personal pay page links (invite, renew, revoke), the activity of each
 *   link, employee requests (approve, decline), the statements of a finalized
 *   run for "Download all", per-employee statement delivery records, and T4
 *   employee copies published to the pay page.
 *
 * Employee side (public, no account): every call carries the personal link
 * token. `verify` checks the employee's date of birth, counts wrong answers
 * (five lock the link) and opens a 30-minute session; every read of pay data
 * needs the token and that session together, and is scoped to the link's one
 * employee in its one workspace. Tokens and sessions are stored as SHA-256
 * hashes only. Submissions are requests: nothing on the employee record, the
 * TD1 declarations or the payee's bank details changes until an administrator
 * approves (see convex/payrollSelfServiceVault.ts for bank details, which
 * live in the hosted access vault).
 */

import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, requireSocietyMembership } from "./access";
import { hasPermission } from "./permissions";
import { canReadPayrollRecordsAs, PAYROLL_RECORD_PERMISSION, requirePayStatementAccess } from "./payrollRecordAccess";
import { payrollHydrate, payrollOrganization, type PayrollRow } from "./payrollCalculationData";
import { applyReviewedPortable } from "./payrollTd1";
import { isDeletionPending } from "../workspaceDeletionLock";
import { primaryWorkspaceOrigin } from "../workspaceDomains";
import { vacationTimeBalance, type PayrollVacationPeriodRecord, type PayrollVacationRequestRecord } from "../payrollLeave";
import type { PayrollStatement } from "../payrollReporting";
import {
  addDaysISO,
  birthDateMatches,
  cleanAddressRequest,
  cleanBirthDate,
  cleanStoredT4Slip,
  cleanTd1Request,
  EMPLOYEE_PAY_LINK_DAYS,
  EMPLOYEE_PAY_MAX_ATTEMPTS,
  EMPLOYEE_PAY_SESSION_MINUTES,
  EMPLOYEE_REQUEST_LABELS,
  employeePayLinkState,
  hashEmployeePaySecret,
  isEmployeePaySession,
  isEmployeePayToken,
  newEmployeePaySession,
  newEmployeePayToken,
  STATEMENT_NOT_SENT,
  statementSummary,
  statementYearToDate,
  type EmployeeAddressRequest,
  type EmployeeRequestKind,
  type EmployeeRequestStatus,
  type EmployeeStatementSummary,
  type EmployeeTd1Request,
  type EmployeeYearToDate,
  type EmployeePayLinkState,
  type StatementDeliveryStatus,
  type T4EmployeeCopySlip,
} from "../payrollSelfService";

const nowISO = () => new Date().toISOString();

type EmployeeRow = PortableDoc & {
  societyId: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  birthDate?: string;
  endDate?: string;
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  province?: string;
  postalCode?: string;
  country?: string;
};

export type EmployeeLinkRow = PortableDoc & {
  societyId: string;
  employeeId: string;
  tokenHash: string;
  createdAtISO: string;
  createdByUserId?: string;
  expiresAtISO: string;
  renewedAtISO?: string;
  revokedAtISO?: string;
  revokedByUserId?: string;
  revokedReason?: string;
  failedAttempts: number;
  lockedAtISO?: string;
  lastOpenedAtISO?: string;
  sessionHash?: string;
  sessionExpiresAtISO?: string;
  emailTo?: string;
  emailStatus?: "queued" | "sent" | "failed" | "not_sent";
  emailSentAtISO?: string;
  emailError?: string;
};

export type EmployeeRequestRow = PortableDoc & {
  societyId: string;
  employeeId: string;
  linkId?: string;
  kind: EmployeeRequestKind;
  status: EmployeeRequestStatus;
  submittedAtISO: string;
  receivedOn: string;
  td1?: EmployeeTd1Request;
  address?: EmployeeAddressRequest;
  bankVaultItemId?: string;
  bankMasked?: { institution: string; transitMasked: string; accountMasked: string };
  decidedAtISO?: string;
  decidedByUserId?: string;
  decisionNote?: string;
  appliedRecordIds?: string[];
};

type DeliveryRow = PortableDoc & {
  societyId: string;
  calculationId: string;
  employeeId: string;
  status: StatementDeliveryStatus;
  to?: string;
  reason?: string;
  provider?: string;
  providerMessageId?: string;
  includedNewLink?: boolean;
  requestedAtISO: string;
  requestedByUserId?: string;
  sentAtISO?: string;
};

type T4CopyRow = PortableDoc & {
  societyId: string;
  employeeId: string;
  year: number;
  provinceOfEmployment: string;
  slip: T4EmployeeCopySlip;
  sinLast3?: string;
  publishedAtISO: string;
  publishedByUserId?: string;
};

type PayStatementRow = PortableDoc & { societyId: string; employeeId?: string; payDate: string; statement: PayrollStatement };

function employeeName(employee: Pick<EmployeeRow, "firstName" | "lastName">): string {
  return `${String(employee.firstName ?? "")} ${String(employee.lastName ?? "")}`.trim() || "Employee";
}

/* ---------------------------------------------------------- activity */

async function recordEvent(
  ctx: PortableMutationCtx,
  row: { societyId: string; employeeId: string; linkId?: string },
  kind: string,
  detail: string,
  actorUserId?: string,
) {
  await ctx.db.insert("payrollEmployeeLinkEvents", {
    societyId: row.societyId,
    employeeId: row.employeeId,
    ...(row.linkId ? { linkId: row.linkId } : {}),
    atISO: nowISO(),
    kind,
    detail: detail.slice(0, 300),
    ...(actorUserId ? { actorUserId } : {}),
  });
}

/** Tell each active payroll administrator (in the bell, and their digest). */
async function notifyPayrollAdmins(ctx: PortableMutationCtx, societyId: string, title: string, body: string, linkHref: string) {
  const users = await ctx.db.query("users").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(500);
  const at = nowISO();
  for (const user of users) {
    if (user.status && user.status !== "Active") continue;
    if (!hasPermission(String(user.role ?? ""), PAYROLL_RECORD_PERMISSION)) continue;
    await ctx.db.insert("notifications", { societyId, userId: user._id, kind: "payroll_request", severity: "info", title, body, linkHref, createdAtISO: at });
  }
}

function employeeHref(employeeId: string) {
  return `/app/employees?employee=${encodeURIComponent(employeeId)}`;
}

/* ------------------------------------------------- administrator side */

async function requirePayrollAdmin(ctx: PortableQueryCtx, societyId: string) {
  return requirePayStatementAccess(ctx, societyId);
}

async function linksFor(ctx: PortableQueryCtx, societyId: string, employeeId: string) {
  return ctx.db
    .query<EmployeeLinkRow>("payrollEmployeeLinks")
    .withIndex("by_society_employee", (q) => q.eq("societyId", societyId).eq("employeeId", employeeId))
    .order("desc")
    .take(25);
}

export type EmployeeLinkView = {
  _id: string;
  state: EmployeePayLinkState;
  createdAtISO: string;
  expiresAtISO: string;
  renewedAtISO?: string;
  revokedAtISO?: string;
  lockedAtISO?: string;
  lastOpenedAtISO?: string;
  failedAttempts: number;
  emailTo?: string;
  emailStatus?: EmployeeLinkRow["emailStatus"];
  emailSentAtISO?: string;
};

function linkView(row: EmployeeLinkRow, at: string): EmployeeLinkView {
  return {
    _id: row._id,
    state: employeePayLinkState(row, at),
    createdAtISO: row.createdAtISO,
    expiresAtISO: row.expiresAtISO,
    ...(row.renewedAtISO ? { renewedAtISO: row.renewedAtISO } : {}),
    ...(row.revokedAtISO ? { revokedAtISO: row.revokedAtISO } : {}),
    ...(row.lockedAtISO ? { lockedAtISO: row.lockedAtISO } : {}),
    ...(row.lastOpenedAtISO ? { lastOpenedAtISO: row.lastOpenedAtISO } : {}),
    failedAttempts: row.failedAttempts,
    ...(row.emailTo ? { emailTo: row.emailTo } : {}),
    ...(row.emailStatus ? { emailStatus: row.emailStatus } : {}),
    ...(row.emailSentAtISO ? { emailSentAtISO: row.emailSentAtISO } : {}),
  };
}

export type EmployeeRequestView = {
  _id: string;
  employeeId: string;
  employeeName: string;
  kind: EmployeeRequestKind;
  kindLabel: string;
  status: EmployeeRequestStatus;
  submittedAtISO: string;
  receivedOn: string;
  td1?: EmployeeTd1Request;
  address?: EmployeeAddressRequest;
  /** Masked: institution, last two of the transit and last four of the account. */
  bankMasked?: { institution: string; transitMasked: string; accountMasked: string };
  decidedAtISO?: string;
  decisionNote?: string;
};

function requestView(row: EmployeeRequestRow, name: string): EmployeeRequestView {
  return {
    _id: row._id,
    employeeId: row.employeeId,
    employeeName: name,
    kind: row.kind,
    kindLabel: EMPLOYEE_REQUEST_LABELS[row.kind],
    status: row.status,
    submittedAtISO: row.submittedAtISO,
    receivedOn: row.receivedOn,
    ...(row.td1 ? { td1: row.td1 } : {}),
    ...(row.address ? { address: row.address } : {}),
    ...(row.bankMasked ? { bankMasked: row.bankMasked } : {}),
    ...(row.decidedAtISO ? { decidedAtISO: row.decidedAtISO } : {}),
    ...(row.decisionNote ? { decisionNote: row.decisionNote } : {}),
  };
}

/** The drawer: one employee's link, its recent activity and their requests. */
export async function employeeAccessPortable(ctx: PortableQueryCtx, { societyId, employeeId }: { societyId: string; employeeId: string }) {
  await requirePayrollAdmin(ctx, societyId);
  const employee = await getOwned<EmployeeRow>(ctx, "employees", employeeId, societyId);
  const at = nowISO();
  const [links, events, requests] = await Promise.all([
    linksFor(ctx, societyId, employeeId),
    ctx.db
      .query("payrollEmployeeLinkEvents")
      .withIndex("by_society_employee_at", (q) => q.eq("societyId", societyId).eq("employeeId", employeeId))
      .order("desc")
      .take(15),
    ctx.db
      .query<EmployeeRequestRow>("payrollEmployeeRequests")
      .withIndex("by_society_employee", (q) => q.eq("societyId", societyId).eq("employeeId", employeeId))
      .order("desc")
      .take(20),
  ]);
  const current = links[0] ?? null;
  return {
    employeeName: employeeName(employee),
    hasEmail: Boolean(employee.email?.trim()),
    hasBirthDate: Boolean(cleanBirthDate(employee.birthDate)),
    link: current ? linkView(current, at) : null,
    activity: events.map((event) => ({ _id: event._id, atISO: String(event.atISO), kind: String(event.kind), detail: String(event.detail) })),
    requests: requests.map((row) => requestView(row, employeeName(employee))),
  };
}

/** Pending employee requests across the workspace, oldest first. */
export async function pendingRequestsPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requirePayrollAdmin(ctx, societyId);
  const rows = await ctx.db
    .query<EmployeeRequestRow>("payrollEmployeeRequests")
    .withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "pending"))
    .take(201);
  const names = new Map<string, string>();
  const views: EmployeeRequestView[] = [];
  for (const row of rows.slice(0, 200)) {
    if (!names.has(row.employeeId)) {
      const employee = await ctx.db.get<EmployeeRow>(row.employeeId, "employees");
      names.set(row.employeeId, employee && employee.societyId === societyId ? employeeName(employee) : "Former employee");
    }
    views.push(requestView(row, names.get(row.employeeId)!));
  }
  return { requests: views.sort((a, b) => a.submittedAtISO.localeCompare(b.submittedAtISO)), more: rows.length > 200 };
}

/**
 * How many employee requests wait for a payroll administrator, for a
 * "needs you" card. Anyone else in the workspace gets 0: the count itself is
 * payroll information. Bounded: "100" means 100 or more.
 */
export async function pendingRequestCountPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  const user = await requireSocietyMembership(ctx, societyId);
  if (!canReadPayrollRecordsAs(ctx, user)) return { count: 0, capped: false, href: "/app/employees" };
  const rows = await ctx.db
    .query("payrollEmployeeRequests")
    .withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "pending"))
    .take(101);
  return { count: Math.min(rows.length, 100), capped: rows.length > 100, href: "/app/employees" };
}

async function revokeActiveLinks(ctx: PortableMutationCtx, societyId: string, employeeId: string, reason: string, actorUserId?: string) {
  const at = nowISO();
  for (const link of await linksFor(ctx, societyId, employeeId)) {
    if (link.revokedAtISO) continue;
    await ctx.db.patch(link._id, { revokedAtISO: at, revokedReason: reason, sessionHash: undefined, sessionExpiresAtISO: undefined, ...(actorUserId ? { revokedByUserId: actorUserId } : {}) });
  }
}

/** A new link for one employee; any earlier link stops working. */
async function issueLink(ctx: PortableMutationCtx, employee: EmployeeRow, days: number, actorUserId: string | undefined, reason: string) {
  if (!cleanBirthDate(employee.birthDate)) throw new Error(`Add ${employeeName(employee)}'s date of birth first. Their pay page asks for it before it shows anything.`);
  await revokeActiveLinks(ctx, String(employee.societyId), employee._id, "Replaced by a new link", actorUserId);
  const token = newEmployeePayToken();
  const at = nowISO();
  const expiresAtISO = addDaysISO(at, days);
  const email = employee.email?.trim();
  const linkId = await ctx.db.insert("payrollEmployeeLinks", {
    societyId: employee.societyId,
    employeeId: employee._id,
    tokenHash: await hashEmployeePaySecret(token),
    createdAtISO: at,
    ...(actorUserId ? { createdByUserId: actorUserId } : {}),
    expiresAtISO,
    failedAttempts: 0,
    ...(email ? { emailTo: email } : {}),
  });
  await recordEvent(ctx, { societyId: String(employee.societyId), employeeId: employee._id, linkId }, "invited", reason, actorUserId);
  return { linkId, token, expiresAtISO, emailTo: email || undefined, emailQueued: false };
}

export async function invitePortable(ctx: PortableMutationCtx, { societyId, employeeId, expiresInDays }: { societyId: string; employeeId: string; expiresInDays?: number }) {
  const actor = await requirePayrollAdmin(ctx, societyId);
  const employee = await getOwned<EmployeeRow>(ctx, "employees", employeeId, societyId);
  const days = expiresInDays === undefined ? EMPLOYEE_PAY_LINK_DAYS : Math.round(expiresInDays);
  if (!Number.isFinite(days) || days < 1 || days > 365) throw new Error("Choose a link lifetime from 1 to 365 days.");
  return issueLink(ctx, employee, days, actor._id, `Pay page link created, valid for ${days} days.`);
}

export async function renewLinkPortable(ctx: PortableMutationCtx, { societyId, linkId }: { societyId: string; linkId: string }) {
  const actor = await requirePayrollAdmin(ctx, societyId);
  const link = await getOwned<EmployeeLinkRow>(ctx, "payrollEmployeeLinks", linkId, societyId);
  const state = employeePayLinkState(link, nowISO());
  if (state === "revoked" || state === "locked") throw new Error("This link was revoked or locked. Send a new link instead.");
  const expiresAtISO = addDaysISO(nowISO(), EMPLOYEE_PAY_LINK_DAYS);
  await ctx.db.patch(link._id, { expiresAtISO, renewedAtISO: nowISO() });
  await recordEvent(ctx, { societyId, employeeId: link.employeeId, linkId: link._id }, "renewed", `Link renewed for ${EMPLOYEE_PAY_LINK_DAYS} days.`, actor._id);
  return { expiresAtISO };
}

export async function revokeLinkPortable(ctx: PortableMutationCtx, { societyId, linkId }: { societyId: string; linkId: string }) {
  const actor = await requirePayrollAdmin(ctx, societyId);
  const link = await getOwned<EmployeeLinkRow>(ctx, "payrollEmployeeLinks", linkId, societyId);
  if (link.revokedAtISO) return null;
  await ctx.db.patch(link._id, { revokedAtISO: nowISO(), revokedByUserId: actor._id, revokedReason: "Revoked by an administrator", sessionHash: undefined, sessionExpiresAtISO: undefined });
  await recordEvent(ctx, { societyId, employeeId: link.employeeId, linkId: link._id }, "revoked", "Link revoked by an administrator.", actor._id);
  return null;
}

/** Hosted email delivery records its outcome on the link (internal only). */
export async function recordInviteEmailPortable(ctx: PortableMutationCtx, args: { linkId: string; tokenHash: string; accepted: boolean; error?: string }) {
  const link = await ctx.db.get<EmployeeLinkRow>(args.linkId, "payrollEmployeeLinks");
  if (!link || link.tokenHash !== args.tokenHash) return null;
  await ctx.db.patch(link._id, args.accepted
    ? { emailStatus: "sent", emailSentAtISO: nowISO(), emailError: undefined }
    : { emailStatus: "failed", emailError: (args.error ?? "The email service did not accept the message.").slice(0, 300) });
  await recordEvent(ctx, { societyId: link.societyId, employeeId: link.employeeId, linkId: link._id }, args.accepted ? "emailed" : "email_failed", args.accepted ? `Link emailed to ${link.emailTo ?? "the employee"}.` : "The invitation email could not be sent.");
  return null;
}

/** Context the hosted email action needs, only while the token still matches an active link. */
export async function inviteEmailContextPortable(ctx: PortableQueryCtx, { linkId, token }: { linkId: string; token: string }) {
  const link = await findLink(ctx, token);
  if (!link || link._id !== linkId || employeePayLinkState(link, nowISO()) !== "active" || !link.emailTo) return null;
  const [society, employee] = await Promise.all([ctx.db.get(link.societyId, "societies"), ctx.db.get<EmployeeRow>(link.employeeId, "employees")]);
  if (!society || !employee || employee.societyId !== link.societyId) return null;
  return { to: link.emailTo, firstName: String(employee.firstName ?? "").trim(), organizationName: String(society.name ?? "Your employer"), expiresAtISO: link.expiresAtISO, demo: society.demoMode === true || society.isDemo === true, canonicalOrigin: await primaryWorkspaceOrigin(ctx.db, link.societyId) };
}

/* --------------------------------------- employee requests: decisions */

export async function approveRequestPortable(
  ctx: PortableMutationCtx,
  { societyId, requestId, effectiveFrom, reviewed, note }: { societyId: string; requestId: string; effectiveFrom?: string; reviewed?: boolean; note?: string },
) {
  const actor = await requirePayrollAdmin(ctx, societyId);
  const request = await getOwned<EmployeeRequestRow>(ctx, "payrollEmployeeRequests", requestId, societyId);
  if (request.status !== "pending") throw new Error("This request was already decided.");
  const employee = await getOwned<EmployeeRow>(ctx, "employees", request.employeeId, societyId);
  let applied: string[] = [];
  if (request.kind === "address") {
    const address = cleanAddressRequest(request.address ?? {});
    await ctx.db.patch(employee._id, {
      addressLine1: address.line1,
      addressLine2: address.line2 ?? "",
      city: address.city,
      province: address.province,
      postalCode: address.postalCode,
      country: address.country,
    });
    applied = [employee._id];
  } else if (request.kind === "td1") {
    if (reviewed !== true) throw new Error("Confirm that you reviewed the employee's signed declaration and every amount.");
    const td1 = request.td1;
    if (!td1) throw new Error("This TD1 request has no declaration.");
    const { today } = await payrollOrganization(ctx, societyId);
    const effective = effectiveFrom ?? (request.receivedOn > today ? request.receivedOn : today);
    if (Number(effective.slice(0, 4)) !== td1.year) throw new Error(`Choose an effective payment date in ${td1.year}, the tax year the employee filled in.`);
    const reference = `Employee pay page request received ${request.receivedOn}, signed by ${td1.signedName}`.replace(/\d{3}[ -]?\d{3}[ -]?\d{3}/g, "");
    const source = { method: "manual" as const, mediaType: "text/plain" as const, pageCount: 1 };
    const forms = [
      ...(td1.federal ? [{ form: "federal" as const, year: td1.year, sourceFormYear: td1.year, totalClaimCents: td1.federal.totalClaimCents, multipleEmployers: td1.federal.multipleEmployers, totalIncomeLessThanClaims: td1.federal.totalIncomeLessThanClaims, additionalTaxCents: td1.federal.additionalTaxCents, annualZoneDeductionCents: 0, source, signedFormReviewed: true, fieldsReviewed: true, residencyConfirmed: "resident" as const, reviewReference: reference }] : []),
      ...(td1.bc ? [{ form: "BC" as const, year: td1.year, sourceFormYear: td1.year, totalClaimCents: td1.bc.totalClaimCents, multipleEmployers: td1.bc.multipleEmployers, totalIncomeLessThanClaims: td1.bc.totalIncomeLessThanClaims, source, signedFormReviewed: true, fieldsReviewed: true, residencyConfirmed: "resident" as const, reviewReference: reference }] : []),
    ];
    // The existing TD1 review rules: financials:write, receipt date, year and every field check.
    const result = await applyReviewedPortable(ctx, { societyId, employeeId: employee._id, effectiveFrom: effective, receivedOn: request.receivedOn, forms });
    applied = result.declarationIds;
  } else {
    throw new Error("Approve bank account changes on the hosted workspace, where bank details are kept encrypted.");
  }
  const cleanNote = note?.trim().slice(0, 500);
  await ctx.db.patch(request._id, { status: "approved", decidedAtISO: nowISO(), decidedByUserId: actor._id, appliedRecordIds: applied, ...(cleanNote ? { decisionNote: cleanNote } : {}) });
  await recordEvent(ctx, { societyId, employeeId: employee._id, ...(request.linkId ? { linkId: request.linkId } : {}) }, "request_approved", `${EMPLOYEE_REQUEST_LABELS[request.kind]} change approved.`, actor._id);
  return { applied };
}

/** Decide a bank request's row after the hosted vault step (server only). */
export async function markBankRequestApprovedPortable(ctx: PortableMutationCtx, { societyId, requestId, actorUserId, payeeId }: { societyId: string; requestId: string; actorUserId: string; payeeId: string }) {
  const request = await getOwned<EmployeeRequestRow>(ctx, "payrollEmployeeRequests", requestId, societyId);
  await ctx.db.patch(request._id, { status: "approved", decidedAtISO: nowISO(), decidedByUserId: actorUserId, appliedRecordIds: [payeeId], bankVaultItemId: undefined });
  await recordEvent(ctx, { societyId, employeeId: request.employeeId, ...(request.linkId ? { linkId: request.linkId } : {}) }, "request_approved", "Direct deposit account change approved.", actorUserId);
}

export async function declineRequestPortable(ctx: PortableMutationCtx, { societyId, requestId, reason }: { societyId: string; requestId: string; reason?: string }) {
  const actor = await requirePayrollAdmin(ctx, societyId);
  const request = await getOwned<EmployeeRequestRow>(ctx, "payrollEmployeeRequests", requestId, societyId);
  if (request.status !== "pending") throw new Error("This request was already decided.");
  if (request.bankVaultItemId) {
    // The requested account is no longer needed: drop the sealed value.
    const vault = await ctx.db.get(request.bankVaultItemId, "secretVaultItems");
    if (vault && vault.societyId === societyId) await ctx.db.patch(vault._id, { secretEncrypted: undefined, status: "Revoked", updatedAtISO: nowISO() });
  }
  const note = reason?.trim().slice(0, 500);
  await ctx.db.patch(request._id, { status: "declined", decidedAtISO: nowISO(), decidedByUserId: actor._id, bankVaultItemId: undefined, ...(note ? { decisionNote: note } : {}) });
  await recordEvent(ctx, { societyId, employeeId: request.employeeId, ...(request.linkId ? { linkId: request.linkId } : {}) }, "request_declined", `${EMPLOYEE_REQUEST_LABELS[request.kind]} change declined.`, actor._id);
  return null;
}

/* ------------------------------------------------ run statements, sends */

type CalculationEmployee = { employeeId: string; employeeName: string; statement?: PayrollStatement };

async function finalizedCalculation(ctx: PortableQueryCtx, societyId: string, calculationId: string) {
  const row = await getOwned<PayrollRow>(ctx, "payrollCalculations", calculationId, societyId);
  const record = payrollHydrate(row);
  return { row, record, employees: record.result.employees as CalculationEmployee[] };
}

export type RunDelivery = { employeeId: string; status: StatementDeliveryStatus; to?: string; reason?: string; sentAtISO?: string; requestedAtISO: string; includedNewLink?: boolean };

/** Every statement of one run, with each employee's email and delivery record. */
export async function runStatementsPortable(ctx: PortableQueryCtx, { societyId, calculationId }: { societyId: string; calculationId: string }) {
  await requirePayrollAdmin(ctx, societyId);
  const { row, employees } = await finalizedCalculation(ctx, societyId, calculationId);
  const deliveries = await ctx.db
    .query<DeliveryRow>("payrollStatementDeliveries")
    .withIndex("by_society_calculation", (q) => q.eq("societyId", societyId).eq("calculationId", calculationId))
    .take(1001);
  const byEmployee = new Map(deliveries.map((delivery) => [delivery.employeeId, delivery]));
  const people: Array<{ employeeId: string; name: string; email?: string; statement: PayrollStatement | null; delivery: RunDelivery | null }> = [];
  for (const entry of employees.slice(0, 1000)) {
    const employee = await ctx.db.get<EmployeeRow>(entry.employeeId, "employees");
    const delivery = byEmployee.get(entry.employeeId);
    people.push({
      employeeId: entry.employeeId,
      name: employee && employee.societyId === societyId ? employeeName(employee) : entry.employeeName,
      email: employee?.societyId === societyId ? employee.email?.trim() || undefined : undefined,
      statement: entry.statement ?? null,
      delivery: delivery ? {
        employeeId: delivery.employeeId,
        status: delivery.status,
        requestedAtISO: delivery.requestedAtISO,
        ...(delivery.to ? { to: delivery.to } : {}),
        ...(delivery.reason ? { reason: delivery.reason } : {}),
        ...(delivery.sentAtISO ? { sentAtISO: delivery.sentAtISO } : {}),
        ...(delivery.includedNewLink ? { includedNewLink: true } : {}),
      } satisfies RunDelivery : null,
    });
  }
  return { calculationId, status: String(row.status), payDate: String(row.payDate), finalized: row.status === "finalized", employees: people };
}

/**
 * Hosted "Send statements", step one (server only): record who can't be
 * emailed and why, give employees without a working link a new one, and
 * hand the action the addresses to send to. Tokens are returned only to the
 * server action, never stored.
 */
export async function prepareStatementEmailsPortable(ctx: PortableMutationCtx, { societyId, calculationId }: { societyId: string; calculationId: string }) {
  const actor = await requirePayrollAdmin(ctx, societyId);
  const { row, employees } = await finalizedCalculation(ctx, societyId, calculationId);
  if (row.status !== "finalized") throw new Error("Statements can be sent once the run is finalized.");
  const society = await ctx.db.get(societyId, "societies");
  const at = nowISO();
  const existing = await ctx.db
    .query<DeliveryRow>("payrollStatementDeliveries")
    .withIndex("by_society_calculation", (q) => q.eq("societyId", societyId).eq("calculationId", calculationId))
    .take(1001);
  const deliveryFor = new Map(existing.map((delivery) => [delivery.employeeId, delivery]));
  const save = async (employeeId: string, fields: Partial<DeliveryRow> & { status: StatementDeliveryStatus }) => {
    const base = { requestedAtISO: at, requestedByUserId: actor._id, reason: undefined, to: undefined, sentAtISO: undefined, provider: undefined, providerMessageId: undefined, includedNewLink: undefined, ...fields };
    const old = deliveryFor.get(employeeId);
    if (old) { await ctx.db.patch(old._id, base); return old._id; }
    return ctx.db.insert("payrollStatementDeliveries", { societyId, calculationId, employeeId, ...Object.fromEntries(Object.entries(base).filter(([, value]) => value !== undefined)) });
  };
  const items: Array<{ deliveryId: string; employeeId: string; to: string; firstName: string; token?: string; expiresAtISO?: string }> = [];
  let notSent = 0;
  for (const entry of employees.slice(0, 1000)) {
    if (!entry.statement) continue;
    const employee = await ctx.db.get<EmployeeRow>(entry.employeeId, "employees");
    if (!employee || employee.societyId !== societyId) continue;
    const already = deliveryFor.get(entry.employeeId);
    if (already?.status === "sent") continue; // Sent once; a resend is a deliberate separate step.
    const email = employee.email?.trim();
    if (!email) { await save(employee._id, { status: "not_sent", reason: STATEMENT_NOT_SENT.noEmail }); notSent += 1; continue; }
    const links = await linksFor(ctx, societyId, employee._id);
    const active = links.find((link) => employeePayLinkState(link, at) === "active");
    let token: string | undefined, expiresAtISO: string | undefined;
    if (!active) {
      // A link an administrator turned off, or one locked after wrong dates of birth, isn't replaced by a bulk send.
      const latest = links[0] ? employeePayLinkState(links[0], at) : null;
      if (latest === "revoked" || latest === "locked") { await save(employee._id, { status: "not_sent", reason: STATEMENT_NOT_SENT.linkStopped }); notSent += 1; continue; }
      if (!cleanBirthDate(employee.birthDate)) { await save(employee._id, { status: "not_sent", reason: STATEMENT_NOT_SENT.noBirthDate }); notSent += 1; continue; }
      const issued = await issueLink(ctx, employee, EMPLOYEE_PAY_LINK_DAYS, actor._id, `Pay page link created with the statement for ${row.payDate}.`);
      token = issued.token; expiresAtISO = issued.expiresAtISO;
    }
    const deliveryId = await save(employee._id, { status: "queued", to: email, ...(token ? { includedNewLink: true } : {}) });
    items.push({ deliveryId, employeeId: employee._id, to: email, firstName: String(employee.firstName ?? "").trim(), ...(token ? { token, expiresAtISO } : {}) });
  }
  return { organizationName: String(society?.name ?? "Your employer"), payDate: String(row.payDate), demo: society?.demoMode === true || society?.isDemo === true, canonicalOrigin: await primaryWorkspaceOrigin(ctx.db, societyId), notSent, items };
}

/** Hosted "Send statements", step two (server only): the provider's answer. */
export async function recordStatementEmailPortable(ctx: PortableMutationCtx, args: { societyId: string; deliveryId: string; accepted: boolean; provider?: string; providerMessageId?: string; error?: string }) {
  const delivery = await getOwned<DeliveryRow>(ctx, "payrollStatementDeliveries", args.deliveryId, args.societyId);
  await ctx.db.patch(delivery._id, args.accepted
    ? { status: "sent", sentAtISO: nowISO(), provider: args.provider, providerMessageId: args.providerMessageId, reason: undefined }
    : { status: "failed", reason: (args.error ?? "The email service did not accept the message.").slice(0, 300) });
  if (args.accepted) await recordEvent(ctx, { societyId: args.societyId, employeeId: delivery.employeeId }, "statement_emailed", `Pay statement notice emailed to ${delivery.to ?? "the employee"}.`);
  return null;
}

/* --------------------------------------------------- T4 employee copies */

export async function publishT4CopiesPortable(
  ctx: PortableMutationCtx,
  { societyId, year, copies }: { societyId: string; year: number; copies: Array<{ employeeId: string; slip: T4EmployeeCopySlip; sinLast3?: string }> },
) {
  const actor = await requirePayrollAdmin(ctx, societyId);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new Error("Choose the earnings year.");
  if (!Array.isArray(copies) || copies.length < 1 || copies.length > 1000) throw new Error("Publish between 1 and 1,000 slips at a time.");
  const at = nowISO();
  let published = 0;
  for (const copy of copies) {
    await getOwned(ctx, "employees", copy.employeeId, societyId);
    if (copy.sinLast3 !== undefined && !/^\d{3}$/.test(copy.sinLast3)) throw new Error("Only the last three digits of a SIN can be kept.");
    const slip = cleanStoredT4Slip(copy.slip, year);
    const existing = await ctx.db
      .query<T4CopyRow>("payrollT4EmployeeCopies")
      .withIndex("by_society_employee_year", (q) => q.eq("societyId", societyId).eq("employeeId", copy.employeeId).eq("year", year))
      .take(20);
    const same = existing.find((row) => row.provinceOfEmployment === slip.provinceOfEmployment);
    const fields = { slip, provinceOfEmployment: slip.provinceOfEmployment, publishedAtISO: at, publishedByUserId: actor._id, ...(copy.sinLast3 ? { sinLast3: copy.sinLast3 } : {}) };
    if (same) await ctx.db.patch(same._id, fields);
    else await ctx.db.insert("payrollT4EmployeeCopies", { societyId, employeeId: copy.employeeId, year, ...fields });
    await recordEvent(ctx, { societyId, employeeId: copy.employeeId }, "t4_published", `T4 ${year} employee copy added to the pay page.`, actor._id);
    published += 1;
  }
  return { published };
}

export async function publishedT4CopiesPortable(ctx: PortableQueryCtx, { societyId, year }: { societyId: string; year: number }) {
  await requirePayrollAdmin(ctx, societyId);
  const rows = await ctx.db
    .query<T4CopyRow>("payrollT4EmployeeCopies")
    .withIndex("by_society_year", (q) => q.eq("societyId", societyId).eq("year", year))
    .take(1000);
  return rows.map((row) => ({ employeeId: row.employeeId, provinceOfEmployment: row.provinceOfEmployment, publishedAtISO: row.publishedAtISO }));
}

/* ======================================================= employee side */

export async function findLink(ctx: PortableQueryCtx, token: unknown): Promise<EmployeeLinkRow | null> {
  if (!isEmployeePayToken(token)) return null;
  const tokenHash = await hashEmployeePaySecret(token);
  const matches = await ctx.db
    .query<EmployeeLinkRow>("payrollEmployeeLinks")
    .withIndex("by_token_hash", (q) => q.eq("tokenHash", tokenHash))
    .take(2);
  return matches.length === 1 ? matches[0] : null;
}

type OpenLink = { link: EmployeeLinkRow; employee: EmployeeRow; society: PortableDoc };
type LinkOutcome = { ok: true; open: OpenLink } | { ok: false; state: "unavailable" | "locked" | "verify" };

/** The link is valid, unexpired, unrevoked and unlocked, and its workspace and employee still exist. */
async function usableLink(ctx: PortableQueryCtx, token: unknown): Promise<LinkOutcome> {
  const link = await findLink(ctx, token);
  if (!link) return { ok: false, state: "unavailable" };
  const state = employeePayLinkState(link, nowISO());
  if (state === "locked") return { ok: false, state: "locked" };
  if (state !== "active") return { ok: false, state: "unavailable" };
  const society = await ctx.db.get(link.societyId, "societies");
  if (!society || isDeletionPending(society)) return { ok: false, state: "unavailable" };
  const employee = await ctx.db.get<EmployeeRow>(link.employeeId, "employees");
  if (!employee || employee.societyId !== link.societyId) return { ok: false, state: "unavailable" };
  return { ok: true, open: { link, employee, society } };
}

/** The link and an unexpired session of that same link. */
export async function employeeSession(ctx: PortableQueryCtx, token: unknown, session: unknown): Promise<LinkOutcome> {
  const outcome = await usableLink(ctx, token);
  if (!outcome.ok) return outcome;
  const { link } = outcome.open;
  if (!isEmployeePaySession(session) || !link.sessionHash || !link.sessionExpiresAtISO || link.sessionExpiresAtISO <= nowISO()) return { ok: false, state: "verify" };
  if ((await hashEmployeePaySecret(session)) !== link.sessionHash) return { ok: false, state: "verify" };
  return outcome;
}

async function requireEmployeeSession(ctx: PortableQueryCtx, token: unknown, session: unknown): Promise<OpenLink> {
  const outcome = await employeeSession(ctx, token, session);
  if (!outcome.ok) throw new Error(outcome.state === "verify" ? "Your session ended. Enter your date of birth again." : "This pay page link no longer works. Ask your payroll administrator for a new one.");
  return outcome.open;
}

/**
 * The second question. A wrong answer counts against the link, and the fifth
 * locks it; nothing about the employee is returned before a correct answer.
 */
export async function verifyPortable(ctx: PortableMutationCtx, { token, birthDate }: { token: string; birthDate: string }) {
  const outcome = await usableLink(ctx, token);
  if (!outcome.ok) return { ok: false as const, state: outcome.state === "locked" ? "locked" as const : "unavailable" as const };
  const { link, employee } = outcome.open;
  if (!birthDateMatches(employee.birthDate, birthDate)) {
    const failedAttempts = link.failedAttempts + 1;
    const locked = failedAttempts >= EMPLOYEE_PAY_MAX_ATTEMPTS;
    await ctx.db.patch(link._id, { failedAttempts, sessionHash: undefined, sessionExpiresAtISO: undefined, ...(locked ? { lockedAtISO: nowISO() } : {}) });
    await recordEvent(ctx, { societyId: link.societyId, employeeId: link.employeeId, linkId: link._id }, locked ? "locked" : "wrong_answer", locked ? `Link locked after ${failedAttempts} wrong dates of birth.` : "Wrong date of birth entered.");
    if (locked) await notifyPayrollAdmins(ctx, link.societyId, `${employeeName(employee)}'s pay page link is locked`, "Someone entered the wrong date of birth too many times. Send them a new link if it was them.", employeeHref(employee._id));
    return locked ? { ok: false as const, state: "locked" as const } : { ok: false as const, state: "wrong" as const, attemptsLeft: EMPLOYEE_PAY_MAX_ATTEMPTS - failedAttempts };
  }
  const session = newEmployeePaySession();
  const expiresAtISO = new Date(Date.now() + EMPLOYEE_PAY_SESSION_MINUTES * 60_000).toISOString();
  await ctx.db.patch(link._id, { failedAttempts: 0, sessionHash: await hashEmployeePaySecret(session), sessionExpiresAtISO: expiresAtISO, lastOpenedAtISO: nowISO() });
  await recordEvent(ctx, { societyId: link.societyId, employeeId: link.employeeId, linkId: link._id }, "opened", "Pay page opened.");
  return { ok: true as const, session, expiresAtISO };
}

export async function endSessionPortable(ctx: PortableMutationCtx, { token, session }: { token: string; session: string }) {
  const outcome = await employeeSession(ctx, token, session);
  if (outcome.ok) await ctx.db.patch(outcome.open.link._id, { sessionHash: undefined, sessionExpiresAtISO: undefined });
  return null;
}

const NATIVE_SCAN = 12;
const IMPORTED_SCAN = 24;

type StatementWithRef = { ref: string; payDate: string; statement: PayrollStatement };

/**
 * One page of the employee's own statements, newest first, before a pay date.
 * Calculated runs are found by scanning finalized runs by pay date; imported
 * statements by the employee's own index. A page never reaches past what both
 * sources have scanned, so nothing is skipped between pages.
 */
async function statementPage(ctx: PortableQueryCtx, societyId: string, employeeId: string, before: string | null) {
  const nativeRows = await ctx.db
    .query<PayrollRow>("payrollCalculations")
    .withIndex("by_society_pay_date", (q) => (before ? q.eq("societyId", societyId).lte("payDate", before) : q.eq("societyId", societyId)))
    .order("desc")
    .take(NATIVE_SCAN + 1);
  const importedRows = await ctx.db
    .query<PayStatementRow>("payStatements")
    .withIndex("by_society_employee_pay_date", (q) => (before ? q.eq("societyId", societyId).eq("employeeId", employeeId).lte("payDate", before) : q.eq("societyId", societyId).eq("employeeId", employeeId)))
    .order("desc")
    .take(IMPORTED_SCAN + 1);
  const nativeScanned = nativeRows.slice(0, NATIVE_SCAN);
  const importedScanned = importedRows.slice(0, IMPORTED_SCAN);
  const frontiers: string[] = [];
  if (nativeRows.length > NATIVE_SCAN) frontiers.push(String(nativeScanned.at(-1)!.payDate));
  if (importedRows.length > IMPORTED_SCAN) frontiers.push(String(importedScanned.at(-1)!.payDate));
  const frontier = frontiers.sort().at(-1) ?? null;
  const items: StatementWithRef[] = [];
  for (const row of nativeScanned) {
    if (row.status !== "finalized" || !Array.isArray(row.employeeIds) || !row.employeeIds.includes(employeeId)) continue;
    const statement = (payrollHydrate(row).result.employees as CalculationEmployee[]).find((entry) => entry.employeeId === employeeId)?.statement;
    if (statement) items.push({ ref: `native:${row._id}`, payDate: statement.payDate, statement });
  }
  for (const row of importedScanned) items.push({ ref: `imported:${row._id}`, payDate: row.payDate, statement: row.statement });
  items.sort((a, b) => b.payDate.localeCompare(a.payDate) || a.ref.localeCompare(b.ref));
  // Strictly after the frontier: rows on the frontier date may continue in the next scan.
  let page = frontier ? items.filter((item) => item.payDate > frontier) : items;
  let next = frontier;
  if (frontier && !page.length) {
    // Everything scanned shares one date: show it and move strictly past it.
    page = items.filter((item) => item.payDate === frontier);
    const earlier = new Date(Date.parse(`${frontier}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    next = earlier;
  }
  return { items: page, nextBefore: next };
}

async function vacationSummary(ctx: PortableQueryCtx, societyId: string, employeeId: string, today: string) {
  const period = await ctx.db
    .query<PayrollVacationPeriodRecord>("payrollVacationPeriods")
    .withIndex("by_society_employee_service", (q) => q.eq("societyId", societyId).eq("employeeId", employeeId))
    .order("desc")
    .first();
  if (!period) return null;
  const requests = await ctx.db
    .query<PayrollVacationRequestRecord>("payrollVacationRequests")
    .withIndex("by_society_period", (q) => q.eq("societyId", societyId).eq("periodId", period._id))
    .take(501);
  if (requests.length > 500) return null;
  let balance: ReturnType<typeof vacationTimeBalance>;
  try {
    balance = vacationTimeBalance(period, requests, today);
  } catch {
    // An entitlement that needs review shows nothing rather than a wrong balance.
    return null;
  }
  return { remainingHours: Math.round((balance.remainingMinutes / 60) * 100) / 100, remainingDays: Math.round(balance.remainingDays * 100) / 100, takeBy: balance.takeBy, earnedOn: balance.earnedOn, phase: balance.phase };
}

async function nextPayDate(ctx: PortableQueryCtx, societyId: string, today: string, endDate?: string) {
  if (endDate && endDate < today) return null;
  const year = Number(today.slice(0, 4));
  for (const candidate of [year, year + 1]) {
    const profile = await ctx.db.query("payrollEmployerProfiles").withIndex("by_society_year", (q) => q.eq("societyId", societyId).eq("year", candidate)).first();
    const dates = Array.isArray(profile?.payDates) ? (profile.payDates as unknown[]).filter((date): date is string => typeof date === "string") : [];
    const next = dates.filter((date) => date >= today).sort()[0];
    if (next) return next;
  }
  return null;
}

/** The employee's page. Before a correct date of birth it says only what to do next. */
export async function pagePortable(ctx: PortableQueryCtx, { token, session }: { token: string; session?: string }) {
  const outcome = await employeeSession(ctx, token, session);
  if (!outcome.ok) return { state: outcome.state };
  const { link, employee, society } = outcome.open;
  const { today } = await payrollOrganization(ctx, link.societyId);
  const [first, t4Rows, requestRows, payee, vacation, payDate] = await Promise.all([
    statementPage(ctx, link.societyId, employee._id, null),
    ctx.db.query<T4CopyRow>("payrollT4EmployeeCopies").withIndex("by_society_employee_year", (q) => q.eq("societyId", link.societyId).eq("employeeId", employee._id)).order("desc").take(30),
    ctx.db.query<EmployeeRequestRow>("payrollEmployeeRequests").withIndex("by_society_employee", (q) => q.eq("societyId", link.societyId).eq("employeeId", employee._id)).order("desc").take(10),
    ctx.db.query("paymentPayees").withIndex("by_employee", (q) => q.eq("employeeId", employee._id)).first(),
    vacationSummary(ctx, link.societyId, employee._id, today),
    nextPayDate(ctx, link.societyId, today, employee.endDate),
  ]);
  const newest = first.items[0];
  const ytd: EmployeeYearToDate | null = newest && newest.payDate.startsWith(today.slice(0, 4)) ? statementYearToDate(newest.statement) : null;
  const bankOnFile = payee && payee.societyId === link.societyId && payee.status !== "archived" ? (payee.bankingMasked as { institution: string; transitMasked: string; accountMasked: string } | undefined) ?? null : null;
  return {
    state: "ok" as const,
    organizationName: String(society.name ?? "Your employer"),
    firstName: String(employee.firstName ?? "").trim(),
    sessionExpiresAtISO: link.sessionExpiresAtISO!,
    linkExpiresAtISO: link.expiresAtISO,
    today,
    statements: first.items.map((item) => statementSummary(item.ref, item.statement)),
    olderBefore: first.nextBefore,
    yearToDate: ytd,
    vacation,
    nextPayDate: payDate,
    t4Copies: t4Rows.map((row) => ({ _id: row._id, year: row.year, provinceOfEmployment: row.provinceOfEmployment, publishedAtISO: row.publishedAtISO })),
    address: {
      line1: String(employee.addressLine1 ?? ""),
      line2: String(employee.addressLine2 ?? ""),
      city: String(employee.city ?? ""),
      province: String(employee.province ?? ""),
      postalCode: String(employee.postalCode ?? ""),
      country: String(employee.country ?? ""),
    },
    bankOnFile,
    requests: requestRows.map((row) => ({
      _id: row._id,
      kind: row.kind,
      kindLabel: EMPLOYEE_REQUEST_LABELS[row.kind],
      status: row.status,
      submittedAtISO: row.submittedAtISO,
      ...(row.decidedAtISO ? { decidedAtISO: row.decidedAtISO } : {}),
      ...(row.bankMasked ? { bankMasked: row.bankMasked } : {}),
    })),
  };
}

/** Older statements, on request. */
export async function olderStatementsPortable(ctx: PortableQueryCtx, { token, session, before }: { token: string; session: string; before: string }) {
  const { link, employee } = await requireEmployeeSession(ctx, token, session);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(before)) throw new Error("Choose a valid date.");
  const page = await statementPage(ctx, link.societyId, employee._id, before);
  return { statements: page.items.map((item): EmployeeStatementSummary => statementSummary(item.ref, item.statement)), olderBefore: page.nextBefore };
}

/** One of the employee's own statements, for the PDF. Each opening is recorded. */
export async function openStatementPortable(ctx: PortableMutationCtx, { token, session, ref }: { token: string; session: string; ref: string }) {
  const { link, employee } = await requireEmployeeSession(ctx, token, session);
  const [source, id] = String(ref).split(":");
  let statement: PayrollStatement | undefined;
  if (source === "native" && id) {
    const row = await ctx.db.get<PayrollRow>(id, "payrollCalculations");
    if (row && row.societyId === link.societyId && row.status === "finalized") {
      statement = (payrollHydrate(row).result.employees as CalculationEmployee[]).find((entry) => entry.employeeId === employee._id)?.statement;
    }
  } else if (source === "imported" && id) {
    const row = await ctx.db.get<PayStatementRow>(id, "payStatements");
    if (row && row.societyId === link.societyId && row.employeeId === employee._id) statement = row.statement;
  }
  if (!statement) throw new Error("That statement isn't available.");
  await recordEvent(ctx, { societyId: link.societyId, employeeId: employee._id, linkId: link._id }, "statement_opened", `Pay statement for ${statement.payDate} opened.`);
  return { statement };
}

/** One of the employee's own T4 copies, SIN masked. Each opening is recorded. */
export async function openT4Portable(ctx: PortableMutationCtx, { token, session, copyId }: { token: string; session: string; copyId: string }) {
  const { link, employee } = await requireEmployeeSession(ctx, token, session);
  const row = await ctx.db.get<T4CopyRow>(copyId, "payrollT4EmployeeCopies");
  if (!row || row.societyId !== link.societyId || row.employeeId !== employee._id) throw new Error("That T4 isn't available.");
  await recordEvent(ctx, { societyId: link.societyId, employeeId: employee._id, linkId: link._id }, "t4_opened", `T4 ${row.year} opened.`);
  return { slip: row.slip, sinLast3: row.sinLast3 ?? null };
}

/** Records a request from the employee and tells the payroll administrators. */
export async function recordEmployeeRequest(ctx: PortableMutationCtx, open: OpenLink, kind: EmployeeRequestKind, fields: Partial<EmployeeRequestRow>) {
  const { link, employee } = open;
  const pending = await ctx.db
    .query<EmployeeRequestRow>("payrollEmployeeRequests")
    .withIndex("by_society_employee", (q) => q.eq("societyId", link.societyId).eq("employeeId", employee._id))
    .order("desc")
    .take(50);
  if (pending.filter((row) => row.status === "pending" && row.kind === kind).length >= 3) throw new Error("You already have requests of this kind waiting. Your payroll administrator will review them first.");
  const { today } = await payrollOrganization(ctx, link.societyId);
  const id = await ctx.db.insert("payrollEmployeeRequests", { societyId: link.societyId, employeeId: employee._id, linkId: link._id, kind, status: "pending", submittedAtISO: nowISO(), receivedOn: today, ...fields });
  await recordEvent(ctx, { societyId: link.societyId, employeeId: employee._id, linkId: link._id }, "request_sent", `${EMPLOYEE_REQUEST_LABELS[kind]} change sent for review.`);
  await notifyPayrollAdmins(ctx, link.societyId, `${employeeName(employee)} sent a ${EMPLOYEE_REQUEST_LABELS[kind].toLowerCase()} change`, "Review it on the Employees page. Nothing changes until you approve it.", employeeHref(employee._id));
  return id;
}

export async function submitTd1Portable(ctx: PortableMutationCtx, { token, session, td1 }: { token: string; session: string; td1: EmployeeTd1Request }) {
  const open = await requireEmployeeSession(ctx, token, session);
  const { today } = await payrollOrganization(ctx, open.link.societyId);
  const clean = cleanTd1Request(td1, Number(today.slice(0, 4)));
  await recordEmployeeRequest(ctx, open, "td1", { td1: clean });
  return { status: "pending" as const };
}

export async function submitAddressPortable(ctx: PortableMutationCtx, { token, session, address }: { token: string; session: string; address: EmployeeAddressRequest }) {
  const open = await requireEmployeeSession(ctx, token, session);
  await recordEmployeeRequest(ctx, open, "address", { address: cleanAddressRequest(address) });
  return { status: "pending" as const };
}

/** For the hosted bank step: the session check without exposing the link row to callers. */
export async function requireEmployeeSessionForServer(ctx: PortableQueryCtx, token: unknown, session: unknown) {
  return requireEmployeeSession(ctx, token, session);
}

/** A payroll administrator of this workspace (bank approvals on the server). */
export async function requirePayrollAdminForServer(ctx: PortableQueryCtx, societyId: string) {
  return requirePayrollAdmin(ctx, societyId);
}
