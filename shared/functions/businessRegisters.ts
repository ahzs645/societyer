/**
 * PORTABLE FUNCTIONS: the business registers.
 *
 * payroll: workspace / saveSettings / savePayRun / importPayRuns / removePayRun /
 *   recordRemittance / saveSlip / generateSlips / removeSlip / saveRoe / removeRoe /
 *   syncDeadlines
 * corporateCards: workspace / upsertCard / removeCard / upsertStatement /
 *   removeStatement / setStatementReconciled
 * investments: workspace / reserves / upsert / remove
 *
 * Record-keeping only: nothing here runs payroll, issues a card or moves money.
 * Remittance rows are rebuilt from the pay runs whenever a run or the schedule
 * changes, and the deadlines the registers generate (remittances, slip filing,
 * records of employment, workers' compensation, maturity reminders) are kept
 * in line on the deadlines table under `payroll:` / `investments:` source keys,
 * the same way agreements keep their obligations there.
 */

import type { PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, principalUserId, requireOwnedRow, requireSocietyMembership } from "./access";
import { cleanRemittanceRp } from "../payrollRemittance";
import { applyPayrollLiveUseChanges, type PayrollLiveUseSetup } from "../payrollLiveUse";
import { payRunDrawCents } from "../payrollDraws";
import { PAYROLL_PEOPLE_PERMISSION, PAYROLL_PEOPLE_WRITE_REFUSAL, payRunTotalsOnly } from "../payrollPeopleAccess";
import { requirePermissionPortable, type Permission } from "./permissions";
import { resolutionCalendarDate, resolutionTimeZone } from "../writtenResolutionEvidence";
import {
  COMPOUNDING,
  INVESTMENT_KINDS,
  INVESTMENT_KIND_LABEL,
  MATURITY_REMINDER_DAYS,
  PAY_RUN_AMOUNT_FIELDS,
  PAY_RUN_TYPES,
  payRunImportKey,
  type PayRunType,
  REMITTANCE_CADENCES,
  REMITTANCE_DUE_RULES,
  REMITTER_TYPES,
  ROE_STATUSES,
  SLIP_STATUSES,
  SLIP_TYPES,
  WORKERS_COMP_CADENCES,
  accruedInterestCents,
  assertCardLast4,
  assertNoCardNumber,
  belongsToCard,
  holdingStatus,
  holdingValueCents,
  interestEarnedCents,
  investedReserves,
  isCalendarDate,
  isRegisterDeadlineKey,
  maturityReminders,
  periodLabel,
  registerDeadlines,
  remittancesFromPayRuns,
  remittanceRule,
  payRunDifferenceCents,
  reconcileStatement,
  remittableCents,
  remittanceDueDate,
  remittancePeriodFor,
  remittanceStatus,
  scheduleIsComplete,
  slipFilingDeadline,
  slipTotalsFromPayRuns,
  sumPayRunLines,
  providerHandlesRemittances,
  providerHandlesSlips,
  isScheduledPayRun,
  payrollYearTotals,
  type ProviderHandles,
  type RegisterDeadline,
  type RemittanceSchedule,
} from "../businessRegisters";

// Rows are read loosely: each handler validates what it writes and projects what it reads.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = any;

function nowISO() {
  return new Date().toISOString();
}

async function organizationToday(ctx: PortableQueryCtx, societyId: string) {
  const organization = await ctx.db.get(societyId, "societies");
  const iso = nowISO();
  return resolutionCalendarDate(iso, resolutionTimeZone(organization as any)) ?? iso.slice(0, 10);
}

async function canRead(ctx: PortableQueryCtx, societyId: string, permission: Permission): Promise<boolean> {
  try {
    await requirePermissionPortable(ctx, societyId, permission);
    return true;
  } catch (error) {
    if (error instanceof Error && /^(?:Permission|Service scope) [a-zA-Z]+:[a-z]+ required\.$/.test(error.message)) return false;
    throw error;
  }
}

/** Writes to per-person payroll detail (employee lines, slips, ROEs) need employee access (shared/payrollPeopleAccess.ts). */
async function requirePayrollPeopleWrite(ctx: PortableQueryCtx, societyId: string) {
  if (!(await canRead(ctx, societyId, PAYROLL_PEOPLE_PERMISSION))) throw new Error(PAYROLL_PEOPLE_WRITE_REFUSAL);
}

async function actorName(ctx: PortableQueryCtx, societyId: string): Promise<string | undefined> {
  try {
    const user: any = await requireSocietyMembership(ctx, societyId);
    return user.displayName ?? user.name ?? undefined;
  } catch {
    return undefined;
  }
}

function cleanText(value: unknown, max = 500): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().slice(0, max);
  return text || undefined;
}

function compact<T extends Record<string, any>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

function cents(value: unknown, label: string, { allowNegative = false } = {}): number {
  const n = Math.round(Number(value ?? 0));
  if (!Number.isFinite(n)) throw new Error(`${label}: enter an amount.`);
  if (!allowNegative && n < 0) throw new Error(`${label}: enter an amount of zero or more.`);
  if (Math.abs(n) > 1_000_000_000_00) throw new Error(`${label}: the amount is too large.`);
  return n;
}

function requireDate(value: unknown, label: string): string {
  if (!isCalendarDate(value)) throw new Error(`${label}: enter a date.`);
  return value;
}

function optionalDate(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return requireDate(value, label);
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (!(allowed as readonly string[]).includes(String(value))) throw new Error(`${label}: choose one of the listed options.`);
  return value as T;
}

async function rows(ctx: PortableQueryCtx, table: string, societyId: string): Promise<Row[]> {
  return (await ctx.db.query(table).withIndex("by_society", (q) => q.eq("societyId", societyId)).collect()) as Row[];
}

/* ================================================================ payroll */

async function loadSettings(ctx: PortableQueryCtx, societyId: string): Promise<Row | null> {
  const found = await rows(ctx, "payrollSettings", societyId);
  return found.sort((a, b) => String(a._id).localeCompare(String(b._id)))[0] ?? null;
}

function scheduleOf(settings: Row | null): RemittanceSchedule {
  if (!settings) return { remitterType: "regular" };
  return { remitterType: settings.remitterType, cadence: settings.cadence, dueRule: settings.dueRule, dueValue: settings.dueValue, province: settings.province || "BC", remittanceBaseline: settings.remittanceBaseline, remittanceScheduleHistory: settings.remittanceScheduleHistory };
}

/**
 * Bring the remittance rows in line with the pay runs: one row per remittance
 * period that has pay runs, its amount the sum of what those runs owe the CRA.
 * Rows that recorded a payment are kept even when their runs are gone. Runs
 * the payroll provider remitted owe nothing here.
 */
async function rebuildRemittances(ctx: PortableMutationCtx, societyId: string) {
  const schedule = scheduleOf(await loadSettings(ctx, societyId)), runs = (await rows(ctx, "payRuns", societyId)).filter((run) => !providerHandlesRemittances(run)), existing = await rows(ctx, "payrollRemittances", societyId);
  const protectedRows = existing.filter((row) => row.paidOn || Number(row.paidCents || 0) > 0);
  for (const [index, row] of protectedRows.entries()) if (protectedRows.slice(index + 1).some((other) => row.periodStart <= other.periodEnd && row.periodEnd >= other.periodStart)) throw new Error("Recorded paid remittance periods overlap. Reconcile those records before rebuilding the schedule.");
  const wanted = new Map(remittancesFromPayRuns(runs.filter((run) => !protectedRows.some((row) => run.payDate >= row.periodStart && run.payDate <= row.periodEnd)) as any, schedule).map((item) => [`${item.periodStart}|${item.periodEnd}`, item]));
  for (const row of protectedRows) {
    const covered = runs.filter((run) => run.payDate >= row.periodStart && run.payDate <= row.periodEnd);
    wanted.set(`${row.periodStart}|${row.periodEnd}`, { periodStart: row.periodStart, periodEnd: row.periodEnd, dueDate: row.dueDate || null, amountDueCents: covered.length ? covered.reduce((sum, run) => sum + remittableCents(run as any), 0) : row.amountDueCents, payRunCount: covered.length, schedule: row.schedule || schedule.remittanceBaseline || remittanceRule(schedule) });
  }
  const seen = new Set<string>();
  for (const row of existing) {
    const key = `${row.periodStart}|${row.periodEnd}`, item = wanted.get(key);
    if (item && !seen.has(key)) {
      seen.add(key);
      const dueDate = item.dueDate ?? undefined;
      if (row.amountDueCents !== item.amountDueCents || row.dueDate !== dueDate || JSON.stringify(row.schedule) !== JSON.stringify(item.schedule)) await ctx.db.patch(row._id, { amountDueCents: item.amountDueCents, dueDate, ...(item.schedule ? { schedule: item.schedule } : {}), updatedAtISO: nowISO() });
      continue;
    }
    if (row.paidOn || Number(row.paidCents || 0) > 0) continue;
    await ctx.db.delete(row._id);
  }
  for (const [key, item] of wanted) if (!seen.has(key)) await ctx.db.insert("payrollRemittances", compact({ societyId, periodStart: item.periodStart, periodEnd: item.periodEnd, dueDate: item.dueDate ?? undefined, schedule: item.schedule, amountDueCents: item.amountDueCents, createdAtISO: nowISO(), updatedAtISO: nowISO() }));
}

/** Native payroll finalization calls this after atomically writing its immutable run. */
export async function refreshPayrollRegister(ctx: PortableMutationCtx, societyId: string) {
  await rebuildRemittances(ctx, societyId);
  return syncRegisterDeadlines(ctx, societyId);
}

function formatDollars(centsValue: number) {
  return `$${(centsValue / 100).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Every deadline the payroll and investment registers want on the Deadlines page right now. */
async function wantedRegisterDeadlines(ctx: PortableQueryCtx, societyId: string, today: string, existing: Row[]): Promise<RegisterDeadline[]> {
  return registerDeadlines(
    {
      remittances: await rows(ctx, "payrollRemittances", societyId),
      slips: await rows(ctx, "payrollSlips", societyId),
      payDates: (await rows(ctx, "payRuns", societyId)).filter((run: Row) => !providerHandlesSlips(run)).map((run: Row) => String(run.payDate)),
      roes: (await rows(ctx, "recordsOfEmployment", societyId)).map((roe: Row) => ({ ...roe, _id: String(roe._id) })),
      settings: await loadSettings(ctx, societyId),
      holdings: (await rows(ctx, "investmentHoldings", societyId)).map((holding: Row) => ({ ...holding, _id: String(holding._id) })),
    },
    today,
    existing,
  );
}

async function registerDeadlineRows(ctx: PortableQueryCtx, societyId: string): Promise<Row[]> {
  return (await rows(ctx, "deadlines", societyId)).filter((row) => isRegisterDeadlineKey(row.sourceKey));
}

/** How many generated deadlines would change on a sync (read-only). */
async function pendingDeadlineChanges(ctx: PortableQueryCtx, societyId: string, today: string): Promise<number> {
  const existing = await registerDeadlineRows(ctx, societyId);
  const wanted = await wantedRegisterDeadlines(ctx, societyId, today, existing);
  const byKey = new Map(existing.map((row) => [String(row.sourceKey), row]));
  let changes = 0;
  const wantedKeys = new Set<string>();
  for (const item of wanted) {
    wantedKeys.add(item.sourceKey);
    const row = byKey.get(item.sourceKey);
    if (!row) { if (!item.done) changes += 1; continue; }
    const open = (row.status ?? (row.done ? "complete" : "open")) === "open";
    if (!open) continue;
    if (item.done || row.title !== item.title || row.dueDate !== item.dueDate || (row.description ?? undefined) !== item.description) changes += 1;
  }
  for (const row of existing) {
    const open = (row.status ?? (row.done ? "complete" : "open")) === "open";
    if (open && !wantedKeys.has(String(row.sourceKey))) changes += 1;
  }
  return changes;
}

/**
 * Bring the generated payroll and investment deadlines in line with the
 * registers. Open rows are updated, completed or removed; completed rows are
 * history and are never touched.
 */
export async function syncRegisterDeadlines(ctx: PortableMutationCtx, societyId: string, today?: string) {
  const asOf = today ?? (await organizationToday(ctx, societyId));
  const existing = await registerDeadlineRows(ctx, societyId);
  const wanted = await wantedRegisterDeadlines(ctx, societyId, asOf, existing);
  const wantedByKey = new Map(wanted.map((item) => [item.sourceKey, item]));
  let created = 0, updated = 0, removed = 0, completed = 0;
  const seen = new Set<string>();
  for (const row of existing) {
    const key = String(row.sourceKey);
    const open = (row.status ?? (row.done ? "complete" : "open")) === "open";
    const item = wantedByKey.get(key);
    if (!open) { if (item) seen.add(key); continue; }
    if (!item || seen.has(key)) { await ctx.db.delete(row._id); removed += 1; continue; }
    seen.add(key);
    if (item.done) { await ctx.db.patch(row._id, { status: "complete", done: true }); completed += 1; continue; }
    const patch = compact({
      title: item.title !== row.title ? item.title : undefined,
      dueDate: item.dueDate !== row.dueDate ? item.dueDate : undefined,
      description: item.description !== row.description ? item.description : undefined,
      category: item.category !== row.category ? item.category : undefined,
    });
    if (Object.keys(patch).length) { await ctx.db.patch(row._id, patch); updated += 1; }
  }
  for (const item of wanted) {
    if (seen.has(item.sourceKey) || item.done) continue;
    await ctx.db.insert("deadlines", {
      societyId,
      title: item.title.slice(0, 200),
      description: item.description,
      dueDate: item.dueDate,
      category: item.category,
      status: "open",
      done: false,
      recurrence: "None",
      sourceKey: item.sourceKey,
    });
    created += 1;
  }
  return { created, updated, removed, completed };
}

/** Account types a payroll clearing account may have. */
export const PAYROLL_CLEARING_ACCOUNT_TYPES: readonly string[] = ["Asset", "Liability"];

/** The clearing account's entries matched to each run, counted by run (bounded). */
async function clearingEntriesByRun(ctx: PortableQueryCtx, societyId: string, accountId: string | undefined) {
  const counts = new Map<string, number>();
  if (!accountId) return { account: null, counts };
  const account = await ctx.db.get(accountId, "financialAccounts");
  if (!account || account.societyId !== societyId) return { account: null, counts };
  const lines = await ctx.db.query("financialTransactions").withIndex("by_account_match", (q) => q.eq("accountId", accountId).eq("matchedKind", "payroll")).take(5000);
  for (const line of lines) if (typeof line.matchedId === "string") counts.set(line.matchedId, (counts.get(line.matchedId) ?? 0) + 1);
  return { account: { _id: String(account._id), name: String(account.name ?? "Payroll clearing") }, counts };
}

function decoratePayRun(run: Row) {
  return {
    ...run,
    lines: run.lines ?? [],
    headcount: (run.lines ?? []).length,
    // A run whose source deductions the provider remitted owes nothing through Societyer.
    remittableCents: providerHandlesRemittances(run) ? 0 : remittableCents(run as any),
    differenceCents: payRunDifferenceCents(run as any),
  };
}

export async function payrollWorkspacePortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  // The independent reads run together rather than one after another.
  const [today, settings, runRows, remittanceRows, slipRows, roeRows, employeeRows] = await Promise.all([
    organizationToday(ctx, societyId),
    loadSettings(ctx, societyId),
    rows(ctx, "payRuns", societyId),
    rows(ctx, "payrollRemittances", societyId),
    rows(ctx, "payrollSlips", societyId),
    rows(ctx, "recordsOfEmployment", societyId),
    canRead(ctx, societyId, "employees:read").then((allowed) => (allowed ? rows(ctx, "employees", societyId) : null)),
  ]);
  const schedule = scheduleOf(settings);
  // Without employee access, payroll is totals per run and period only: no
  // employee lines, slips or records of employment (shared/payrollPeopleAccess.ts).
  const peopleDetail = employeeRows !== null;
  const clearing = await clearingEntriesByRun(ctx, societyId, settings?.clearingAccountId);
  const runs = runRows.map(decoratePayRun)
    .map((run) => ({ ...run, drawCents: payRunDrawCents(run), clearingEntryCount: clearing.counts.get(String(run._id)) ?? 0 }))
    .map((run) => (peopleDetail ? run : payRunTotalsOnly(run)))
    .sort((a, b) => b.payDate.localeCompare(a.payDate));
  const remittances = remittanceRows
    .map((row) => {
      const status = remittanceStatus(row as any, today);
      const periodRuns = runs.filter((run) => !providerHandlesRemittances(run) && run.payDate >= row.periodStart && run.payDate <= row.periodEnd);
      return { ...row, status, period: periodLabel(row.periodStart, row.periodEnd), payRunCount: periodRuns.length, outstandingCents: Math.max(0, row.amountDueCents - (row.paidCents ?? 0)) };
    })
    .sort((a, b) => b.periodStart.localeCompare(a.periodStart));
  const slips = (peopleDetail ? slipRows : [])
    .map((row) => ({ ...row, cpp2Cents: row.cpp2Cents || 0, filingDeadline: slipFilingDeadline(row.year, settings?.province || "BC") }))
    .sort((a, b) => b.year - a.year || a.slipType.localeCompare(b.slipType) || a.recipientName.localeCompare(b.recipientName));
  const roes = (peopleDetail ? roeRows : []).sort((a, b) => String(b.lastDayPaid).localeCompare(String(a.lastDayPaid)));
  const employees = employeeRows
    ? employeeRows
        .map((row) => ({ _id: row._id, name: `${row.firstName ?? ""} ${row.lastName ?? ""}`.trim(), providerEmployeeId: row.providerEmployeeId, employeeNumber: row.employeeNumber, role: row.role, active: !row.endDate || row.endDate >= today, annualSalaryCents: row.annualSalaryCents, province: row.province }))
        .sort((a, b) => a.name.localeCompare(b.name))
    : null;
  const year = Number(today.slice(0, 4));
  // Paid to date only: runs dated after today are scheduled, and the part of
  // a remittance that comes from them isn't owed yet.
  const ytd = payrollYearTotals(runs, year, today);
  const scheduledRemittableCents = (row: Row) => runs
    .filter((run) => !providerHandlesRemittances(run) && isScheduledPayRun(run, today) && run.payDate >= row.periodStart && run.payDate <= row.periodEnd)
    .reduce((sum, run) => sum + run.remittableCents, 0);
  const open = remittances
    .filter((row) => row.status !== "paid" && row.amountDueCents > 0)
    .map((row) => ({ ...row, owedNowCents: Math.max(0, row.outstandingCents - scheduledRemittableCents(row)) }))
    .filter((row) => row.owedNowCents > 0);
  const nextDue = open.filter((row) => row.dueDate).sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)))[0] ?? null;
  const lastYear = year - 1;
  // Counts only: how many slips and ROEs exist is not a figure about anyone.
  const lastYearSlips = slipRows.filter((slip) => slip.year === lastYear);
  return {
    today,
    peopleDetail,
    settings: settings ?? { remitterType: "regular" },
    clearingAccount: clearing.account,
    scheduleComplete: scheduleIsComplete(schedule),
    runs,
    remittances,
    slips,
    roes,
    employees,
    summary: {
      year,
      ytdGrossCents: ytd.grossCents,
      ytdRemittableCents: ytd.remittableCents,
      ytdCpp2EmployeeCents: ytd.cpp2EmployeeCents,
      ytdCpp2EmployerCents: ytd.cpp2EmployerCents,
      ytdRunCount: ytd.runCount,
      scheduledRunCount: ytd.scheduledRunCount,
      scheduledGrossCents: ytd.scheduledGrossCents,
      openRemittanceCount: open.length,
      overdueRemittanceCount: open.filter((row) => row.status === "overdue").length,
      outstandingCents: open.reduce((sum, row) => sum + row.owedNowCents, 0),
      nextRemittance: nextDue ? { dueDate: nextDue.dueDate, amountCents: nextDue.owedNowCents, period: nextDue.period, status: nextDue.status } : null,
      slipYear: lastYear,
      slipDeadline: slipFilingDeadline(lastYear, settings?.province || "BC"),
      slipCount: lastYearSlips.length,
      slipsFiled: lastYearSlips.filter((slip) => slip.status === "filed").length,
      roesToIssue: roeRows.filter((roe) => roe.status !== "issued").length,
      slipTotalCount: slipRows.length,
      roeCount: roeRows.length,
    },
    deadlineChanges: await pendingDeadlineChanges(ctx, societyId, today),
  };
}

export async function payrollSaveSettingsPortable(
  ctx: PortableMutationCtx,
  args: { societyId: string; remitterType: string; province?: string; cadence?: string; dueRule?: string; dueValue?: number; remittanceEffectiveFrom?: string; remittanceNoticeReference?: string; payrollAccountNumber?: string; providerName?: string; clearingAccountId?: string | null; workersCompProvider?: string; workersCompAccount?: string; workersCompCadence?: string; workersCompFirstDueDate?: string; liveUseSetup?: PayrollLiveUseSetup },
) {
  await requireSocietyMembership(ctx, args.societyId);
  const existing = await loadSettings(ctx, args.societyId), remitterType = oneOf(args.remitterType, REMITTER_TYPES, "Remitter type");
  const legacyQuarterly = existing?.remitterType === "quarterly" && remitterType === "quarterly" && existing.dueRule && args.cadence === undefined && args.dueRule === undefined && args.dueValue === undefined;
  const custom = remitterType === "accelerated" || legacyQuarterly;
  const fields = {
    ...(args.liveUseSetup === undefined ? {} : { liveUseSetup: applyPayrollLiveUseChanges(existing?.liveUseSetup, args.liveUseSetup, await organizationToday(ctx, args.societyId)) }),
    remitterType, province: oneOf(args.province || existing?.province || "BC", ["BC"], "Reviewed remittance holiday calendar (B.C. and CRA federal holidays)"),
    cadence: !custom ? undefined : oneOf(args.cadence ?? (legacyQuarterly ? existing.cadence : undefined), REMITTANCE_CADENCES, "Remittance cadence"),
    dueRule: !custom ? undefined : oneOf(args.dueRule ?? (legacyQuarterly ? existing.dueRule : undefined), REMITTANCE_DUE_RULES, "Due date rule"),
    dueValue: !custom ? undefined : Math.round(Number(args.dueValue ?? (legacyQuarterly ? existing.dueValue : undefined))),
    payrollAccountNumber: args.payrollAccountNumber === undefined ? existing?.payrollAccountNumber : cleanText(args.payrollAccountNumber, 40), providerName: cleanText(args.providerName, 120), workersCompProvider: cleanText(args.workersCompProvider, 60), workersCompAccount: cleanText(args.workersCompAccount, 60),
    workersCompCadence: args.workersCompCadence ? oneOf(args.workersCompCadence, WORKERS_COMP_CADENCES, "Workers' compensation cadence") : undefined,
    workersCompFirstDueDate: optionalDate(args.workersCompFirstDueDate, "Workers' compensation due date"), updatedAtISO: nowISO(),
  };
  if (!scheduleIsComplete(fields)) throw new Error("Enter a complete remittance schedule with a valid day or interval.");
  // The provider's payroll clearing account: an asset or liability account of this workspace.
  let clearingAccountId: string | undefined = args.clearingAccountId === undefined ? existing?.clearingAccountId : undefined;
  if (args.clearingAccountId) {
    const account = await getOwned(ctx, "financialAccounts", args.clearingAccountId, args.societyId);
    if (!PAYROLL_CLEARING_ACCOUNT_TYPES.includes(String(account.accountType))) throw new Error("Choose an asset or liability account as the payroll clearing account.");
    clearingAccountId = args.clearingAccountId;
  }
  if (fields.workersCompCadence && !fields.workersCompFirstDueDate) throw new Error("Workers' compensation: enter the next due date.");
  const rpIdentity = (value: unknown) => typeof value === "string" ? value.replace(/\s/g, "").toUpperCase() : "";
  if (rpIdentity(fields.payrollAccountNumber) !== rpIdentity(existing?.payrollAccountNumber)) {
    const accountHistory = await ctx.db.query("payrollRemittances").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).take(1001);
    if (accountHistory.length > 1000) throw new Error("This payroll register has more than 1000 remittance obligations. Complete an explicit historical CRA account review before changing the RP account; this bounded safety check cannot verify the full history.");
    const unattributed = accountHistory.some((row) => (row.paidOn || Number(row.paidCents || 0) > 0) && !row.payrollAccountNumber);
    if (unattributed) throw new Error("Confirm the actual historical CRA RP account for every paid legacy remittance before changing the payroll account in settings. Review the original payment evidence; current settings cannot identify an earlier payment's account.");
  }
  const previous = remittanceRule(scheduleOf(existing)), next = remittanceRule(fields), changed = JSON.stringify(previous) !== JSON.stringify(next);
  const history = [...existing?.remittanceScheduleHistory || []];
  if (changed) {
    const effectiveFrom = requireDate(args.remittanceEffectiveFrom, "CRA remitter change effective date"), noticeReference = cleanText(args.remittanceNoticeReference, 1000);
    if (!noticeReference) throw new Error("Retain the CRA notice or account reference for this remitter change.");
    if (history.some((change) => change.effectiveFrom === effectiveFrom)) throw new Error("A remitter change already exists on that effective date. Preserve the original notice and record the next actual transition separately.");
    if (history.some((change) => change.effectiveFrom > effectiveFrom)) throw new Error("Record remitter transitions in effective-date order; preserve the already recorded later notice.");
    const remittances = await rows(ctx, "payrollRemittances", args.societyId);
    if (remittances.some((row) => (row.paidOn || Number(row.paidCents || 0) > 0) && row.periodStart < effectiveFrom && row.periodEnd >= effectiveFrom)) throw new Error("The effective date falls inside a paid or partially paid remittance period. Reconcile that obligation before changing its coverage.");
    history.push({ ...next, effectiveFrom, noticeReference }); history.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
    if (history.length > 100) throw new Error("Keep at most 100 documented remitter transitions in this register.");
  }
  const scheduleFields = changed ? { remittanceBaseline: existing?.remittanceBaseline || previous, remittanceScheduleHistory: history } : {};
  if (existing) await ctx.db.patch(existing._id, { ...fields, clearingAccountId, ...scheduleFields });
  else await ctx.db.insert("payrollSettings", compact({ societyId: args.societyId, ...fields, clearingAccountId, ...scheduleFields }));
  await rebuildRemittances(ctx, args.societyId); await syncRegisterDeadlines(ctx, args.societyId);
}

export type PayRunInput = {
  periodStart: string; periodEnd: string; payDate: string;
  grossCents?: number; nonCashTaxableCents?: number; nonTaxableCashCents?: number;
  cppEmployeeCents?: number; cpp2EmployeeCents?: number; eiEmployeeCents?: number; incomeTaxCents?: number; otherDeductionsCents?: number;
  federalTaxCents?: number; provincialTaxCents?: number; additionalIncomeTaxCents?: number;
  cppEmployerCents?: number; cpp2EmployerCents?: number; eiEmployerCents?: number; netCents?: number;
  lines?: Array<Record<string, any>>; clearLines?: boolean;
  providerName?: string; providerRunId?: string; runType?: string; correctsRunId?: string; correctionOfProviderRunId?: string;
  sourceMissingFields?: string[]; missingValuesConfirmed?: boolean;
  /** The provider remitted this run's deductions and/or filed its year-end slips. */
  providerHandles?: ProviderHandles | null;
  transactionId?: string; notes?: string;
};

function normalizeProviderHandles(value: PayRunInput["providerHandles"], providerName: string | undefined): ProviderHandles | undefined {
  if (!value) return undefined;
  if (typeof value.remittances !== "boolean" || typeof value.slips !== "boolean") throw new Error("Choose whether the provider handled remittances and slips.");
  if (!value.remittances && !value.slips) return undefined;
  if (!providerName) throw new Error("Name the payroll provider that handled this run's remittances or slips.");
  return { remittances: value.remittances, slips: value.slips };
}

async function normalizePayRun(ctx: PortableQueryCtx, societyId: string, input: PayRunInput) {
  const periodStart = requireDate(input.periodStart, "Period start"), periodEnd = requireDate(input.periodEnd, "Period end"), payDate = requireDate(input.payDate, "Pay date");
  if (periodEnd < periodStart) throw new Error("Period end: pick a date on or after the period start.");
  const runType = oneOf(input.runType || "regular", PAY_RUN_TYPES, "Run type"), adjustment = runType === "correction" || runType === "reversal";
  const providerName = cleanText(input.providerName, 120), providerRunId = cleanText(input.providerRunId, 160), correctionOfProviderRunId = cleanText(input.correctionOfProviderRunId, 160);
  if (providerRunId && !providerName) throw new Error("Enter the payroll provider name for a provider run ID.");
  let correctsRunId = input.correctsRunId;
  if (adjustment && !correctsRunId && correctionOfProviderRunId) {
    const original = (await rows(ctx, "payRuns", societyId)).find((row) => row.providerRunId === correctionOfProviderRunId && String(row.providerName || "").toLowerCase() === String(providerName || "").toLowerCase());
    if (!original) throw new Error("The original provider run is not recorded. Import it before its correction.");
    correctsRunId = String(original._id);
  }
  // A correction of a provider-handled run is handled by the provider too, unless stated otherwise.
  let originalProviderHandles: ProviderHandles | undefined;
  if (correctsRunId) { const original = await getOwned(ctx, "payRuns", correctsRunId, societyId); if (original.calculationId) throw new Error("Use the payroll calculation correction workflow for a calculated pay run."); originalProviderHandles = original.providerHandles; }
  if (adjustment && !correctsRunId) throw new Error("Corrections and reversals must identify the original pay run.");
  if (input.sourceMissingFields?.length && !input.missingValuesConfirmed) throw new Error("Review missing CSV amounts and explicitly confirm zero values before importing.");
  if ((input.sourceMissingFields?.length || 0) > 40) throw new Error("The import has too many missing amount fields.");
  const lines: Array<Record<string, unknown>> = [];
  if ((input.lines?.length || 0) > 5000) throw new Error("Use at most 5,000 employee lines per run.");
  for (const [index, line] of (input.lines ?? []).entries()) {
    const employeeName = cleanText(line.employeeName, 120), providerEmployeeId = cleanText(line.providerEmployeeId, 120);
    if (!employeeName) throw new Error(`Line ${index + 1}: name the employee.`);
    assertNoCardNumber(employeeName, `Line ${index + 1}`);
    if (line.employeeId) await getOwned(ctx, "employees", String(line.employeeId), societyId);
    const amounts: Record<string, number> = {};
    for (const field of PAY_RUN_AMOUNT_FIELDS) amounts[field] = cents(line[field], `Line ${index + 1}`, { allowNegative: adjustment });
    for (const field of ["federalTaxCents", "provincialTaxCents", "additionalIncomeTaxCents"] as const) if (line[field] !== undefined) amounts[field] = cents(line[field], field, { allowNegative: adjustment });
    if (["federalTaxCents", "provincialTaxCents", "additionalIncomeTaxCents"].every((field) => amounts[field] !== undefined) && amounts.federalTaxCents + amounts.provincialTaxCents + amounts.additionalIncomeTaxCents !== amounts.incomeTaxCents) throw new Error("Combined income tax must equal federal, provincial and additional TD1 tax when all components are supplied.");
    const exactObject = (value: unknown, fields: string[]) => {
      if (value === undefined) return undefined;
      if (!value || typeof value !== "object") throw new Error("Choose valid payroll classification balances.");
      return Object.fromEntries(fields.map((field) => { const raw = (value as any)[field]; if (!Number.isSafeInteger(raw)) throw new Error(`Payroll ${field} must contain integer cents.`); return [field, cents(raw, field, { allowNegative: adjustment })]; }));
    };
    const deductionYtdDelta = exactObject(line.deductionYtdDelta, ["regularTaxableCents", "regularPensionableCents", "regularInsurableCents", "bonusTaxableCents", "bonusPensionableCents", "bonusInsurableCents", "cppCents", "cpp2Cents", "eiCents", "employerEiCents", "bonusCppCents", "bonusEiCents", "cppAdditionalRegularCents", "cppAdditionalBonusCents", "registeredPlanCents", "unionDuesCents", "maintenanceCents", "bonusRegisteredPlanCents", "regularTaxCents", "bonusTaxCents", "additionalTaxCents"]);
    if (deductionYtdDelta) for (const field of ["regularFederalTaxCents", "regularProvincialTaxCents", "bonusFederalTaxCents", "bonusProvincialTaxCents"]) if (line.deductionYtdDelta[field] !== undefined) deductionYtdDelta[field] = cents(line.deductionYtdDelta[field], field, { allowNegative: adjustment });
    const classifiedBases = exactObject(line.classifiedBases, ["cashCents", "taxableCents", "pensionableCents", "insurableCents", "vacationableCents", "ehtCents", "workSafeCents"]);
    const regularClassifiedBases = exactObject(line.regularClassifiedBases, ["cashCents", "taxableCents", "pensionableCents", "insurableCents", "vacationableCents", "ehtCents", "workSafeCents"]);
    const bonusClassifiedBases = exactObject(line.bonusClassifiedBases, ["cashCents", "taxableCents", "pensionableCents", "insurableCents", "vacationableCents", "ehtCents", "workSafeCents"]);
    if (line.insurableHours !== undefined && (!Number.isFinite(line.insurableHours) || !adjustment && line.insurableHours < 0)) throw new Error("Choose valid insurable hours.");
    const leave: Record<string, number> = {};
    for (const field of ["vacationAccruedCents", "vacationPaidCents", "sickPaidDaysUsed", "sickUnpaidDaysUsed"]) if (line[field] !== undefined) { if (!Number.isSafeInteger(line[field])) throw new Error(`${field} must contain an integer.`); leave[field] = cents(line[field], field, { allowNegative: adjustment }); }
    const provinceOfEmployment = line.provinceOfEmployment === undefined ? undefined : oneOf(String(line.provinceOfEmployment).toUpperCase(), ["BC", "AB", "SK", "MB", "ON", "QC", "NB", "NS", "PE", "NL", "YT", "NT", "NU"], "Province of employment");
    const ehtLocationId = cleanText(line.ehtLocationId, 1000), ehtAttributionEvidence = cleanText(line.ehtAttributionEvidence, 4000), ehtAttributionBasis = line.ehtAttributionBasis === undefined ? undefined : oneOf(line.ehtAttributionBasis, ["primary_reporting", "reasonable_allocation"], "EHT attribution basis");
    lines.push(compact({ employeeId: line.employeeId ? String(line.employeeId) : undefined, providerEmployeeId, employeeName, provinceOfEmployment, ehtLocationId, ehtAttributionBasis, ehtAttributionEvidence, ...amounts, ...leave, deductionYtdDelta, classifiedBases, regularClassifiedBases, bonusClassifiedBases, insurableHours: line.insurableHours }));
  }
  const totals = lines.length ? sumPayRunLines(lines as any) : Object.fromEntries(PAY_RUN_AMOUNT_FIELDS.map((field) => [field, cents((input as any)[field], "Amounts", { allowNegative: adjustment })])) as Record<string, number>;
  if (!lines.length) for (const field of ["federalTaxCents", "provincialTaxCents", "additionalIncomeTaxCents"] as const) if (input[field] !== undefined) totals[field] = cents(input[field], field, { allowNegative: adjustment });
  if (!adjustment && !(totals.grossCents > 0)) throw new Error("Gross pay: enter the run's gross pay.");
  if (adjustment && !PAY_RUN_AMOUNT_FIELDS.some((field) => totals[field] !== 0)) throw new Error("A correction must contain an actual amount adjustment.");
  if (runType === "reversal" && PAY_RUN_AMOUNT_FIELDS.some((field) => totals[field] > 0)) throw new Error("A reversal uses negative amounts to offset the original run.");
  if (input.transactionId) await getOwned(ctx, "financialTransactions", input.transactionId, societyId);
  assertNoCardNumber(input.notes, "Notes");
  const providerHandles = normalizeProviderHandles(input.providerHandles === undefined ? originalProviderHandles : input.providerHandles, providerName);
  return compact({ periodStart, periodEnd, payDate, ...totals, lines: lines.length ? lines : undefined, providerName, providerRunId, providerHandles, runType, correctsRunId, correctionOfProviderRunId,
    sourceMissingFields: input.sourceMissingFields?.length ? [...new Set(input.sourceMissingFields)].map((value) => String(value).slice(0, 80)) : undefined,
    missingValuesConfirmed: input.sourceMissingFields?.length ? !!input.missingValuesConfirmed : undefined,
    transactionId: input.transactionId || undefined, notes: cleanText(input.notes, 2000) });
}

/** Omitted lines preserve detail. Replacing detail with totals requires an explicit clearLines action. */
export async function payrollSavePayRunPortable(ctx: PortableMutationCtx, args: PayRunInput & { id?: string; societyId: string; registerNote?: string }) {
  await requireSocietyMembership(ctx, args.societyId);
  const before = args.id ? await getOwned(ctx, "payRuns", args.id, args.societyId) : undefined;
  if (args.registerNote !== undefined) {
    if (!before || before.source !== "import" || !before.providerName) throw new Error("Choose an imported provider run for this register note.");
    const noteFields = ["id", "societyId", "periodStart", "periodEnd", "payDate", "registerNote"];
    if (Object.keys(args).some((key) => !noteFields.includes(key)) || args.periodStart !== before.periodStart || args.periodEnd !== before.periodEnd || args.payDate !== before.payDate) throw new Error("Save the register note separately from changes to payroll figures.");
    assertNoCardNumber(args.registerNote, "Register note");
    await ctx.db.patch(before._id, { registerNote: cleanText(args.registerNote, 2000), updatedAtISO: nowISO() });
    return before._id;
  }
  if (before?.calculationId) {
    const immutable = ["periodStart", "periodEnd", "payDate", "providerName", "providerRunId", "runType", "correctsRunId", "correctionOfProviderRunId", "federalTaxCents", "provincialTaxCents", "additionalIncomeTaxCents", ...PAY_RUN_AMOUNT_FIELDS];
    if (args.clearLines || args.lines !== undefined && JSON.stringify(args.lines) !== JSON.stringify(before.lines || []) || immutable.some((field) => (args as any)[field] !== undefined && (args as any)[field] !== before[field])) throw new Error("Calculated pay runs are immutable. Create a correction calculation instead.");
    if (args.providerHandles?.remittances || args.providerHandles?.slips) throw new Error("A calculated pay run's remittances and slips are prepared here, not by a payroll provider.");
    if (args.transactionId) await getOwned(ctx, "financialTransactions", args.transactionId, args.societyId);
    await ctx.db.patch(args.id!, { notes: cleanText(args.notes, 2000), ...(Object.hasOwn(args, "transactionId") ? { transactionId: args.transactionId || undefined } : {}), updatedAtISO: nowISO() });
    return args.id;
  }
  // Someone who can't see a run's employee lines can't replace or remove them.
  // They may still enter a new run's lines from a provider register they hold,
  // and edit a run's dates, notes or link while its totals stay as they are.
  if ((args.clearLines || args.lines !== undefined) && before?.lines?.length) await requirePayrollPeopleWrite(ctx, args.societyId);
  if (before?.lines?.length && !args.clearLines && args.lines === undefined) {
    for (const field of PAY_RUN_AMOUNT_FIELDS) if ((args as any)[field] !== undefined && Number((args as any)[field]) !== Number(before[field] || 0)) throw new Error("Edit the employee lines, or explicitly replace them with aggregate totals, to change this detailed run.");
  }
  if (before?.lines?.length && args.lines?.length === 0 && !args.clearLines) throw new Error("Explicitly choose aggregate totals before removing employee detail.");
  const submittedLines = args.clearLines ? [] : args.lines?.map((line) => {
    const previous = (before?.lines || []).find((old: any) => line.employeeId ? old.employeeId === line.employeeId : line.providerEmployeeId ? old.providerEmployeeId === line.providerEmployeeId : old.employeeName === line.employeeName);
    return { ...previous, ...line };
  }) ?? before?.lines;
  const fields = await normalizePayRun(ctx, args.societyId, { ...before, ...args, lines: submittedLines });
  if (fields.correctsRunId && fields.correctsRunId === args.id) throw new Error("A pay run cannot correct itself.");
  if (fields.providerRunId && (await rows(ctx, "payRuns", args.societyId)).some((row) => row._id !== args.id && payRunImportKey(row) === payRunImportKey(fields as any))) throw new Error("This provider run ID is already recorded. Use a distinct correction run ID.");
  let id = args.id;
  if (id) await ctx.db.patch(id, { ...fields, lines: fields.lines, transactionId: fields.transactionId, notes: fields.notes, providerName: fields.providerName, providerHandles: fields.providerHandles, source: before?.source || "manual", updatedAtISO: nowISO() });
  else id = await ctx.db.insert("payRuns", { societyId: args.societyId, ...fields, source: "manual", createdAtISO: nowISO(), updatedAtISO: nowISO() });
  await rebuildRemittances(ctx, args.societyId); await syncRegisterDeadlines(ctx, args.societyId);
  return id;
}

/** Provider/run identities distinguish regular, additional, correction and reversal payrolls. */
export async function payrollImportPayRunsPortable(ctx: PortableMutationCtx, args: { societyId: string; providerName?: string; providerHandles?: ProviderHandles; runs: PayRunInput[] }) {
  await requireSocietyMembership(ctx, args.societyId);
  if (!Array.isArray(args.runs) || !args.runs.length) throw new Error("Choose a file with at least one pay run.");
  if (args.runs.length > 500) throw new Error("Import up to 500 pay runs at a time.");
  const existing = await rows(ctx, "payRuns", args.societyId), byKey = new Map(existing.map((run) => [payRunImportKey(run), run]));
  const employees = await rows(ctx, "employees", args.societyId);
  const matchEmployee = (line: Record<string, any>, provider: string) => {
    if (line.employeeId) return line;
    if (line.providerEmployeeId) {
      const candidates = employees.filter((employee) => [employee.providerEmployeeId, employee.employeeNumber].includes(line.providerEmployeeId));
      const known = existing.filter((run) => String(run.providerName || "").toLowerCase() === provider.toLowerCase()).flatMap((run) => run.lines || []).filter((row: any) => row.providerEmployeeId === line.providerEmployeeId && row.employeeId);
      const ids = [...new Set([...candidates.map((employee) => String(employee._id)), ...known.map((row: any) => String(row.employeeId))])];
      if (ids.length > 1) throw new Error(`Employee ID ${line.providerEmployeeId} matches more than one employee. Resolve the mapping before importing.`);
      const employee = employees.find((row) => String(row._id) === ids[0]);
      return { ...line, ...(employee ? { employeeId: String(employee._id), employeeName: `${employee.firstName || ""} ${employee.lastName || ""}`.trim() || line.employeeName } : {}) };
    }
    const candidates = employees.filter((row) => `${row.firstName || ""} ${row.lastName || ""}`.trim().toLowerCase() === String(line.employeeName || "").trim().toLowerCase());
    if (candidates.length > 1) throw new Error(`Employee ${line.employeeName} is ambiguous. Map a stable employee ID instead.`);
    return { ...line, ...(candidates[0] ? { employeeId: String(candidates[0]._id) } : {}) };
  };
  let created = 0, skipped = 0;
  for (const input of args.runs) {
    const providerName = cleanText(input.providerName || args.providerName, 120), identity = { ...input, providerName, runType: (input.runType || "regular") as PayRunType };
    const providerHandles = input.providerHandles ?? args.providerHandles;
    if (identity.runType !== "regular" && !input.providerRunId) throw new Error("Additional payroll and correction imports require a provider run ID.");
    const key = payRunImportKey(identity), duplicate = byKey.get(key);
    const lines = (input.lines || []).map((line) => matchEmployee(line, providerName || ""));
    if (duplicate) {
      const totals = lines.length ? sumPayRunLines(lines) : input;
      const lineKey = (line: Record<string, any>) => line.employeeId ? `id:${line.employeeId}` : line.providerEmployeeId ? `provider:${line.providerEmployeeId}` : `name:${String(line.employeeName || "").toLowerCase()}`;
      const detail = (items: Array<Record<string, any>>) => JSON.stringify(items.map((line) => [lineKey(line), ...PAY_RUN_AMOUNT_FIELDS.map((field) => Number(line[field] || 0)), ...["federalTaxCents", "provincialTaxCents", "additionalIncomeTaxCents"].map((field) => line[field] ?? null)]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
      if (["periodStart", "periodEnd", "payDate"].some((field) => (input as any)[field] !== duplicate[field]) || PAY_RUN_AMOUNT_FIELDS.some((field) => Number((totals as any)[field] || 0) !== Number(duplicate[field] || 0)) || ["federalTaxCents", "provincialTaxCents", "additionalIncomeTaxCents"].some((field) => (totals as any)[field] !== undefined && (totals as any)[field] !== duplicate[field]) || lines.length > 0 && detail(lines) !== detail(duplicate.lines || [])) throw new Error("This provider run ID already has different dates, amounts or employee allocations. Import a separate correction run instead of replacing history.");
      // Re-importing the same run can record what the provider handled; the history itself is unchanged.
      if (providerHandles !== undefined && !duplicate.calculationId) {
        const handled = normalizeProviderHandles(providerHandles, providerName);
        if (JSON.stringify(handled ?? null) !== JSON.stringify(duplicate.providerHandles ?? null)) { await ctx.db.patch(duplicate._id, { providerHandles: handled, updatedAtISO: nowISO() }); duplicate.providerHandles = handled; }
      }
      skipped++; continue;
    }
    const fields = await normalizePayRun(ctx, args.societyId, { ...input, lines, providerName, providerHandles });
    const id = await ctx.db.insert("payRuns", { societyId: args.societyId, ...fields, source: "import", createdAtISO: nowISO(), updatedAtISO: nowISO() });
    const inserted = { _id: id, ...fields }; existing.push(inserted); byKey.set(key, inserted); created++;
  }
  await rebuildRemittances(ctx, args.societyId); await syncRegisterDeadlines(ctx, args.societyId);
  return { created, skipped };
}

export async function payrollRemovePayRunPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const run = await requireOwnedRow(ctx, "payRuns", id);
  if (run.calculationId) throw new Error("Calculated pay runs are immutable. Create a reversal calculation instead.");
  if ((await rows(ctx, "payRuns", run.societyId)).some((row) => String(row.correctsRunId) === id)) throw new Error("Keep the original run while a correction references it.");
  await ctx.db.delete(id); await rebuildRemittances(ctx, run.societyId); await syncRegisterDeadlines(ctx, run.societyId);
}

/** Record (or clear) the payment of a remittance. Societyer records it; the payment itself is made in the CRA's or the bank's systems. */
export async function payrollRecordRemittancePortable(
  ctx: PortableMutationCtx,
  args: { id: string; payrollAccountNumber?: string; paidCents?: number; paidOn?: string; confirmationNumber?: string; transactionId?: string; notes?: string; clear?: boolean },
) {
  const row = await requireOwnedRow(ctx, "payrollRemittances", args.id);
  const reconciled = await ctx.db.query("payrollRemittanceSettlements").withIndex("by_society_obligation", q => q.eq("societyId", row.societyId).eq("obligationId", row._id)).first();
  if (reconciled) throw new Error("This remittance has retained reconciled settlements. Review or correct it through the payroll remittance settlement flow; legacy payment edits or clearing cannot change those bank-backed amounts.");
  const plans = await ctx.db.query("payrollRemittancePlans").withIndex("by_society_obligation", q => q.eq("societyId", row.societyId).eq("obligationId", row._id)).take(101);
  if (plans.length > 100) throw new Error("This obligation has more than 100 remittance plans. Review the complete retained plan history before recording or clearing a legacy payment; this bounded safety check cannot verify every external instruction.");
  if (plans.some((plan) => ["approved", "exported", "manual_submitted"].includes(String(plan.status)))) throw new Error("This obligation has an approved or externally instructed remittance plan. Record its actual payment or correction through the approved remittance plan; legacy edits or clearing cannot diverge from those retained instructions.");
  if (!row.payrollAccountNumber && (row.paidOn || Number(row.paidCents || 0) > 0)) throw new Error("Confirm this retained legacy payment's actual historical CRA RP account in the remittance review before editing or clearing it. Current settings must not be used to infer its original account.");
  if (args.clear) {
    await ctx.db.patch(args.id, { paidCents: undefined, paidOn: undefined, confirmationNumber: undefined, transactionId: undefined, updatedAtISO: nowISO() });
  } else {
    if (args.transactionId) await getOwned(ctx, "financialTransactions", args.transactionId, row.societyId);
    assertNoCardNumber(args.notes, "Notes");
    const savedAccount = row.payrollAccountNumber || (await loadSettings(ctx, row.societyId))?.payrollAccountNumber;
    const payrollAccountNumber = cleanRemittanceRp(savedAccount || args.payrollAccountNumber);
    if (args.payrollAccountNumber && cleanRemittanceRp(args.payrollAccountNumber) !== payrollAccountNumber) {
      throw new Error("The entered account differs from the CRA payroll account on record. Review the account before recording the payment.");
    }
    const confirmationNumber = cleanText(args.confirmationNumber, 60), notes = cleanText(args.notes, 2000);
    const rpAccountEvidence = row.rpAccountEvidence || (confirmationNumber ? `Recorded payment confirmation: ${confirmationNumber}${notes ? `. ${notes}` : ""}` : notes);
    if (!rpAccountEvidence) throw new Error("Retain the actual payment confirmation or reviewed payment notes before recording a remittance against this CRA RP account.");
    await ctx.db.patch(args.id, {
      paidCents: cents(args.paidCents ?? row.amountDueCents, "Amount paid"),
      paidOn: requireDate(args.paidOn, "Paid on"),
      confirmationNumber,
      transactionId: args.transactionId || undefined,
      notes,
      payrollAccountNumber,
      rpAccountEvidence,
      rpAccountConfirmedAtISO: row.rpAccountConfirmedAtISO || nowISO(),
      rpAccountConfirmedByUserId: row.rpAccountConfirmedByUserId || await principalUserId(ctx, row.societyId),
      updatedAtISO: nowISO(),
    });
  }
  await syncRegisterDeadlines(ctx, row.societyId);
}

async function normalizeSlip(ctx: PortableQueryCtx, societyId: string, args: Record<string, any>) {
  const year = Math.round(Number(args.year));
  if (!(year >= 2000 && year <= 2100)) throw new Error("Tax year: enter a year.");
  const recipientName = cleanText(args.recipientName, 120);
  if (!recipientName) throw new Error("Recipient: name the person the slip is for.");
  assertNoCardNumber(recipientName, "Recipient");
  if (args.employeeId) await getOwned(ctx, "employees", args.employeeId, societyId);
  if (args.documentId) await getOwned(ctx, "documents", args.documentId, societyId);
  const status = oneOf(args.status ?? "draft", SLIP_STATUSES, "Status");
  assertNoCardNumber(args.notes, "Notes");
  return compact({
    year,
    slipType: oneOf(args.slipType, SLIP_TYPES, "Slip type"),
    employeeId: args.employeeId || undefined,
    providerEmployeeId: cleanText(args.providerEmployeeId, 120),
    providerName: cleanText(args.providerName, 120),
    recipientName,
    employmentIncomeCents: cents(args.employmentIncomeCents, "Income"),
    cppCents: cents(args.cppCents, "CPP"),
    cpp2Cents: cents(args.cpp2Cents, "CPP2 (T4 box 16A)"),
    eiCents: cents(args.eiCents, "EI"),
    incomeTaxCents: cents(args.incomeTaxCents, "Income tax"),
    otherIncomeCents: args.otherIncomeCents ? cents(args.otherIncomeCents, "Other income") : undefined,
    status,
    issuedOn: optionalDate(args.issuedOn, "Given on"),
    filedOn: status === "filed" ? optionalDate(args.filedOn, "Filed on") : undefined,
    confirmationNumber: cleanText(args.confirmationNumber, 60),
    documentId: args.documentId || undefined,
    notes: cleanText(args.notes, 2000),
  });
}

export async function payrollSaveSlipPortable(ctx: PortableMutationCtx, args: Record<string, any> & { id?: string; societyId: string }) {
  await requireSocietyMembership(ctx, args.societyId);
  await requirePayrollPeopleWrite(ctx, args.societyId);
  const before = args.id ? await getOwned(ctx, "payrollSlips", args.id, args.societyId) : undefined;
  const fields = await normalizeSlip(ctx, args.societyId, { ...before, ...args, cpp2Cents: args.cpp2Cents ?? before?.cpp2Cents });
  let id = args.id;
  if (id) {
    await getOwned(ctx, "payrollSlips", id, args.societyId);
    await ctx.db.patch(id, { ...fields, otherIncomeCents: fields.otherIncomeCents, issuedOn: fields.issuedOn, filedOn: fields.filedOn, confirmationNumber: fields.confirmationNumber, documentId: fields.documentId, employeeId: fields.employeeId, notes: fields.notes, updatedAtISO: nowISO() });
  } else {
    id = await ctx.db.insert("payrollSlips", { societyId: args.societyId, ...fields, createdAtISO: nowISO(), updatedAtISO: nowISO() });
  }
  await syncRegisterDeadlines(ctx, args.societyId);
  return id;
}

/** Draft T4 slips for a year from the per-employee lines of its pay runs. Draft slips are refreshed; issued and filed slips are left alone. */
export async function payrollGenerateSlipsPortable(ctx: PortableMutationCtx, { societyId, year }: { societyId: string; year: number }) {
  await requireSocietyMembership(ctx, societyId);
  await requirePayrollPeopleWrite(ctx, societyId);
  const taxYear = Math.round(Number(year));
  if (!(taxYear >= 2000 && taxYear <= 2100)) throw new Error("Tax year: enter a year.");
  const runs = await rows(ctx, "payRuns", societyId);
  // Runs whose slips the provider filed are left out of the totals.
  const totals = slipTotalsFromPayRuns(runs as any, taxYear);
  if (!totals.size && runs.some((run) => Number(String(run.payDate).slice(0, 4)) === taxYear && providerHandlesSlips(run))) throw new Error(`The payroll provider filed the ${taxYear} slips for these pay runs. No draft slips are needed.`);
  if (!totals.size) throw new Error(`No pay runs in ${taxYear} list employees. Add per-employee lines to the runs first.`);
  const slips = (await rows(ctx, "payrollSlips", societyId)).filter((slip) => slip.year === taxYear && slip.slipType === "T4");
  let created = 0, updated = 0, kept = 0;
  for (const entry of totals.values()) {
    const match = slips.find((slip) => entry.employeeId ? slip.employeeId === entry.employeeId : entry.providerEmployeeId ? slip.providerEmployeeId === entry.providerEmployeeId && String(slip.providerName || "").trim().toLowerCase() === String(entry.providerName || "").trim().toLowerCase() : !slip.employeeId && !slip.providerEmployeeId && slip.recipientName.toLowerCase() === entry.employeeName.toLowerCase());
    const amounts = { employmentIncomeCents: entry.employmentIncomeCents, cppCents: entry.cppCents, cpp2Cents: entry.cpp2Cents, eiCents: entry.eiCents, incomeTaxCents: entry.incomeTaxCents };
    if (match) {
      if (match.status !== "draft") { kept += 1; continue; }
      await ctx.db.patch(match._id, { ...amounts, updatedAtISO: nowISO() });
      updated += 1;
      continue;
    }
    await ctx.db.insert("payrollSlips", compact({ societyId, year: taxYear, slipType: "T4", employeeId: entry.employeeId, providerEmployeeId: entry.providerEmployeeId, providerName: entry.providerName, recipientName: entry.employeeName, ...amounts, status: "draft", createdAtISO: nowISO(), updatedAtISO: nowISO() }));
    created += 1;
  }
  await syncRegisterDeadlines(ctx, societyId);
  return { created, updated, kept };
}

export async function payrollRemoveSlipPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const slip = await requireOwnedRow(ctx, "payrollSlips", id);
  await requirePayrollPeopleWrite(ctx, slip.societyId);
  await ctx.db.delete(id);
  await syncRegisterDeadlines(ctx, slip.societyId);
}

export async function payrollSaveRoePortable(ctx: PortableMutationCtx, args: Record<string, any> & { id?: string; societyId: string }) {
  await requireSocietyMembership(ctx, args.societyId);
  await requirePayrollPeopleWrite(ctx, args.societyId);
  let employeeName = cleanText(args.employeeName, 120);
  if (args.employeeId) {
    const employee = await getOwned(ctx, "employees", args.employeeId, args.societyId);
    employeeName = employeeName ?? `${employee.firstName ?? ""} ${employee.lastName ?? ""}`.trim();
  }
  if (!employeeName) throw new Error("Employee: choose who the record of employment is for.");
  assertNoCardNumber(args.notes, "Notes");
  const status = oneOf(args.status ?? "to_issue", ROE_STATUSES, "Status");
  const fields = compact({
    employeeId: args.employeeId || undefined,
    employeeName,
    reasonCode: cleanText(args.reasonCode, 4) ?? "K",
    lastDayPaid: requireDate(args.lastDayPaid, "Last day paid"),
    dueDate: optionalDate(args.dueDate, "Due date"),
    status,
    issuedOn: status === "issued" ? requireDate(args.issuedOn, "Issued on") : undefined,
    serialNumber: cleanText(args.serialNumber, 40),
    notes: cleanText(args.notes, 2000),
  });
  let id = args.id;
  if (id) {
    await getOwned(ctx, "recordsOfEmployment", id, args.societyId);
    if (await ctx.db.query("payrollRoeWorkflowCases").withIndex("by_society_register", q => q.eq("societyId", args.societyId).eq("registerId", id!)).first()) throw new Error("This ROE has a guided case. Record changes and actual issuance through its ROE workflow so the register, evidence and follow-ups remain consistent.");
    await ctx.db.patch(id, { ...fields, employeeId: fields.employeeId, dueDate: fields.dueDate, issuedOn: fields.issuedOn, serialNumber: fields.serialNumber, notes: fields.notes, updatedAtISO: nowISO() });
  } else {
    id = await ctx.db.insert("recordsOfEmployment", { societyId: args.societyId, ...fields, createdAtISO: nowISO(), updatedAtISO: nowISO() });
  }
  await syncRegisterDeadlines(ctx, args.societyId);
  return id;
}

export async function payrollRemoveRoePortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const roe = await requireOwnedRow(ctx, "recordsOfEmployment", id);
  await requirePayrollPeopleWrite(ctx, roe.societyId);
  if (await ctx.db.query("payrollRoeWorkflowCases").withIndex("by_society_register", q => q.eq("societyId", roe.societyId).eq("registerId", id)).first()) throw new Error("This ROE is retained with a guided case. Resolve it through the ROE workflow rather than deleting its register obligation.");
  await ctx.db.delete(id);
  await syncRegisterDeadlines(ctx, roe.societyId);
}

/** Refresh the generated payroll and investment deadlines (after deadlines were completed elsewhere, or a date passed). */
export async function payrollSyncDeadlinesPortable(ctx: PortableMutationCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  return syncRegisterDeadlines(ctx, societyId);
}

/* ========================================================== corporate cards */

async function cardTransactions(ctx: PortableQueryCtx, card: Row): Promise<Row[]> {
  if (!card.financialAccountId) return [];
  const txns = (await ctx.db.query("financialTransactions").withIndex("by_account", (q) => q.eq("accountId", card.financialAccountId)).collect()) as Row[];
  return txns.filter((txn) => txn.societyId === card.societyId && (txn.corporateCardId ? txn.corporateCardId === card._id : belongsToCard(txn, card.last4)));
}

export async function cardsWorkspacePortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const today = await organizationToday(ctx, societyId);
  const cards = await rows(ctx, "corporateCards", societyId);
  const statements = await rows(ctx, "cardStatements", societyId);
  const accounts = (await rows(ctx, "financialAccounts", societyId)).filter((row) => row.accountType === "Credit" || row.subtype === "credit_card");
  const documentIds = new Set<string>([...cards.map((card) => card.agreementDocumentId), ...statements.map((row) => row.documentId)].filter(Boolean).map(String));
  const documents = new Map<string, string>();
  if (documentIds.size && (await canRead(ctx, societyId, "documents:read"))) {
    for (const id of documentIds) {
      const doc = await ctx.db.get<Row>(id, "documents");
      if (doc && doc.societyId === societyId) documents.set(id, doc.title ?? doc.fileName ?? "Document");
    }
  }
  const txnsByCard = new Map<string, Row[]>();
  for (const card of cards) txnsByCard.set(card._id, await cardTransactions(ctx, card));
  const decoratedStatements = statements
    .map((statement) => {
      const card = cards.find((row) => row._id === statement.cardId);
      const recon = reconcileStatement(statement as any, txnsByCard.get(statement.cardId) ?? []);
      return {
        ...statement,
        cardLabel: card ? `${card.nickname ?? card.issuer} ••${card.last4}` : "Card",
        cardholderName: card?.cardholderName,
        documentTitle: statement.documentId ? documents.get(String(statement.documentId)) : undefined,
        ...recon,
      };
    })
    .sort((a, b) => b.periodEnd.localeCompare(a.periodEnd));
  const decoratedCards = cards
    .map((card) => {
      const account = accounts.find((row) => row._id === card.financialAccountId);
      const own = decoratedStatements.filter((row) => row.cardId === card._id);
      const latest = own[0];
      const txns = txnsByCard.get(card._id) ?? [];
      const balanceCents = account ? -Math.round(account.balanceCents ?? 0) : undefined;
      return {
        ...card,
        accountName: account?.name,
        agreementTitle: card.agreementDocumentId ? documents.get(String(card.agreementDocumentId)) : undefined,
        balanceCents,
        availableCents: card.limitCents !== undefined && balanceCents !== undefined ? card.limitCents - balanceCents : undefined,
        statementCount: own.length,
        unreconciledCount: own.filter((row) => row.status !== "reconciled").length,
        latestStatementEnd: latest?.periodEnd,
        receiptsMissing: txns.filter((txn) => txn.amountCents < 0 && txn.receiptStatus === "missing").length,
      };
    })
    .sort((a, b) => (a.status === b.status ? a.cardholderName.localeCompare(b.cardholderName) : a.status === "active" ? -1 : 1));
  const active = decoratedCards.filter((card) => card.status === "active");
  return {
    today,
    cards: decoratedCards,
    statements: decoratedStatements,
    accounts: accounts.map((row) => ({ _id: row._id, name: row.name })),
    summary: {
      activeCards: active.length,
      totalLimitCents: active.reduce((sum, card) => sum + (card.limitCents ?? 0), 0),
      balanceCents: [...new Map(active.filter((card) => card.financialAccountId).map((card) => [card.financialAccountId, card.balanceCents ?? 0])).values()].reduce((sum, n) => sum + n, 0),
      toReconcile: decoratedStatements.filter((row) => row.status !== "reconciled").length,
      withDifference: decoratedStatements.filter((row) => row.status === "difference").length,
      receiptsMissing: decoratedStatements.filter((row) => row.status !== "reconciled").reduce((sum, row) => sum + row.receiptsMissing, 0),
    },
  };
}

export async function cardsUpsertCardPortable(ctx: PortableMutationCtx, args: Record<string, any> & { id?: string; societyId: string }) {
  await requireSocietyMembership(ctx, args.societyId);
  const last4 = assertCardLast4(args.last4);
  const cardholderName = cleanText(args.cardholderName, 120);
  if (!cardholderName) throw new Error("Cardholder: name the person who holds the card.");
  const issuer = cleanText(args.issuer, 120);
  if (!issuer) throw new Error("Issuer: name the bank or card issuer.");
  for (const [field, label] of [["cardholderName", "Cardholder"], ["issuer", "Issuer"], ["nickname", "Card name"], ["notes", "Notes"], ["network", "Network"]] as const) {
    assertNoCardNumber(args[field], label);
  }
  if (args.employeeId) await getOwned(ctx, "employees", args.employeeId, args.societyId);
  if (args.financialAccountId) await getOwned(ctx, "financialAccounts", args.financialAccountId, args.societyId);
  if (args.agreementDocumentId) await getOwned(ctx, "documents", args.agreementDocumentId, args.societyId);
  const status = oneOf(args.status ?? "active", ["active", "closed"] as const, "Status");
  const fields = {
    nickname: cleanText(args.nickname, 80),
    cardholderName,
    employeeId: args.employeeId || undefined,
    last4,
    issuer,
    network: cleanText(args.network, 40),
    limitCents: args.limitCents === undefined || args.limitCents === null || args.limitCents === "" ? undefined : cents(args.limitCents, "Credit limit"),
    financialAccountId: args.financialAccountId || undefined,
    agreementDocumentId: args.agreementDocumentId || undefined,
    status,
    openedOn: optionalDate(args.openedOn, "Opened"),
    closedOn: status === "closed" ? optionalDate(args.closedOn, "Closed") : undefined,
    notes: cleanText(args.notes, 2000),
    updatedAtISO: nowISO(),
  };
  if (args.id) {
    await getOwned(ctx, "corporateCards", args.id, args.societyId);
    await ctx.db.patch(args.id, fields);
    return args.id;
  }
  return ctx.db.insert("corporateCards", compact({ societyId: args.societyId, ...fields, createdAtISO: nowISO() }));
}

export async function cardsRemoveCardPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  await requireOwnedRow(ctx, "corporateCards", id);
  const statements = await ctx.db.query("cardStatements").withIndex("by_card", (q) => q.eq("cardId", id)).collect();
  if (statements.length) throw new Error("This card has statements. Close the card instead, or remove its statements first.");
  await ctx.db.delete(id);
}

export async function cardsUpsertStatementPortable(ctx: PortableMutationCtx, args: Record<string, any> & { id?: string; societyId: string; cardId: string }) {
  await requireSocietyMembership(ctx, args.societyId);
  await getOwned(ctx, "corporateCards", args.cardId, args.societyId);
  const periodStart = requireDate(args.periodStart, "Period start");
  const periodEnd = requireDate(args.periodEnd, "Period end");
  if (periodEnd < periodStart) throw new Error("Period end: pick a date on or after the period start.");
  if (args.documentId) await getOwned(ctx, "documents", args.documentId, args.societyId);
  assertNoCardNumber(args.notes, "Notes");
  const fields = {
    cardId: args.cardId,
    periodStart,
    periodEnd,
    statementDate: optionalDate(args.statementDate, "Statement date"),
    paymentDueDate: optionalDate(args.paymentDueDate, "Payment due"),
    previousBalanceCents: cents(args.previousBalanceCents, "Previous balance", { allowNegative: true }),
    statementBalanceCents: cents(args.statementBalanceCents, "Statement balance", { allowNegative: true }),
    documentId: args.documentId || undefined,
    notes: cleanText(args.notes, 2000),
    updatedAtISO: nowISO(),
  };
  if (args.id) {
    const before = await getOwned(ctx, "cardStatements", args.id, args.societyId);
    const changedAmounts = before.statementBalanceCents !== fields.statementBalanceCents || before.previousBalanceCents !== fields.previousBalanceCents || before.periodStart !== periodStart || before.periodEnd !== periodEnd;
    // Changing what a reconciled statement says reopens it.
    await ctx.db.patch(args.id, { ...fields, ...(changedAmounts ? { reconciledAtISO: undefined, reconciledByName: undefined } : {}) });
    return args.id;
  }
  const duplicate = (await rows(ctx, "cardStatements", args.societyId)).find((row) => row.cardId === args.cardId && row.periodStart === periodStart && row.periodEnd === periodEnd);
  if (duplicate) throw new Error("This card already has a statement for that period.");
  return ctx.db.insert("cardStatements", compact({ societyId: args.societyId, ...fields, createdAtISO: nowISO() }));
}

export async function cardsRemoveStatementPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  await requireOwnedRow(ctx, "cardStatements", id);
  await ctx.db.delete(id);
}

/** Mark a statement reconciled (only when it agrees with the feed) or reopen it. */
export async function cardsSetStatementReconciledPortable(ctx: PortableMutationCtx, { id, reconciled }: { id: string; reconciled: boolean }) {
  const statement = await requireOwnedRow(ctx, "cardStatements", id);
  if (!reconciled) {
    await ctx.db.patch(id, { reconciledAtISO: undefined, reconciledByName: undefined, updatedAtISO: nowISO() });
    return;
  }
  const card = await getOwned(ctx, "corporateCards", String(statement.cardId), statement.societyId);
  const recon = reconcileStatement({ ...(statement as any), reconciledAtISO: undefined }, await cardTransactions(ctx, card));
  if (recon.differenceCents !== 0) throw new Error(`The statement is ${formatDollars(Math.abs(recon.differenceCents))} ${recon.differenceCents > 0 ? "higher" : "lower"} than the card lines in the feed. Find the difference before reconciling.`);
  await ctx.db.patch(id, { reconciledAtISO: nowISO(), reconciledByName: await actorName(ctx, statement.societyId), updatedAtISO: nowISO() });
}

/* ============================================================ investments */

function decorateHolding(row: Row, today: string, funds: Map<string, string>) {
  return {
    ...row,
    kindLabel: INVESTMENT_KIND_LABEL[row.kind as keyof typeof INVESTMENT_KIND_LABEL] ?? row.kind,
    fundName: row.fundRestrictionId ? funds.get(String(row.fundRestrictionId)) : undefined,
    effectiveStatus: holdingStatus(row as any, today),
    interestEarnedCents: interestEarnedCents(row as any, today),
    accruedInterestCents: accruedInterestCents(row as any, today),
    valueCents: holdingValueCents(row as any, today),
    daysToMaturity: row.maturityDate && isCalendarDate(row.maturityDate) ? Math.round((Date.parse(`${row.maturityDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000) : undefined,
    reminders: row.status === "redeemed" ? [] : maturityReminders(row.maturityDate).filter((item) => item.date >= today),
  };
}

export async function investmentsWorkspacePortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const today = await organizationToday(ctx, societyId);
  const fundRows = await rows(ctx, "fundRestrictions", societyId);
  const funds = new Map(fundRows.map((row) => [row._id, row.name]));
  const holdings = (await rows(ctx, "investmentHoldings", societyId))
    .map((row) => decorateHolding(row, today, funds))
    .sort((a, b) => (a.status === "redeemed" ? 1 : 0) - (b.status === "redeemed" ? 1 : 0) || String(a.maturityDate ?? "9999").localeCompare(String(b.maturityDate ?? "9999")));
  return {
    today,
    holdings,
    funds: fundRows.filter((row) => row.status !== "archived").map((row) => ({ _id: row._id, name: row.name })),
    reserves: investedReserves(holdings as any, today),
    reminderDays: MATURITY_REMINDER_DAYS,
    deadlineChanges: await pendingDeadlineChanges(ctx, societyId, today),
  };
}

/** The invested-reserves figure alone, for the Financials overview. */
export async function investmentsReservesPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const today = await organizationToday(ctx, societyId);
  return { today, ...investedReserves((await rows(ctx, "investmentHoldings", societyId)) as any, today) };
}

export async function investmentsUpsertPortable(ctx: PortableMutationCtx, args: Record<string, any> & { id?: string; societyId: string }) {
  await requireSocietyMembership(ctx, args.societyId);
  const name = cleanText(args.name, 120);
  if (!name) throw new Error("Name: say what the holding is, e.g. \"Operating reserve GIC\".");
  const institution = cleanText(args.institution, 120);
  if (!institution) throw new Error("Institution: name the bank or dealer.");
  for (const [field, label] of [["name", "Name"], ["institution", "Institution"], ["notes", "Notes"]] as const) assertNoCardNumber(args[field], label);
  const accountLast4 = cleanText(args.accountLast4, 8);
  if (accountLast4 && !/^\d{4}$/.test(accountLast4)) throw new Error("Account: enter only the last 4 digits.");
  const kind = oneOf(args.kind, INVESTMENT_KINDS, "Type");
  const startDate = requireDate(args.startDate, "Start date");
  const maturityDate = optionalDate(args.maturityDate, "Maturity date");
  if (maturityDate && maturityDate <= startDate) throw new Error("Maturity date: pick a date after the start date.");
  if ((kind === "gic" || kind === "term_deposit") && !maturityDate) throw new Error("Maturity date: GICs and term deposits need one.");
  const rate = args.ratePercent === undefined || args.ratePercent === null || args.ratePercent === "" ? undefined : Number(args.ratePercent);
  if (rate !== undefined && !(rate >= 0 && rate <= 25)) throw new Error("Rate: enter a yearly rate from 0 to 25%.");
  if (args.fundRestrictionId) await getOwned(ctx, "fundRestrictions", args.fundRestrictionId, args.societyId);
  if (args.financialAccountId) await getOwned(ctx, "financialAccounts", args.financialAccountId, args.societyId);
  if (args.documentId) await getOwned(ctx, "documents", args.documentId, args.societyId);
  const status = oneOf(args.status ?? "active", ["active", "redeemed"] as const, "Status");
  const fields = {
    name,
    kind,
    institution,
    accountLast4,
    principalCents: cents(args.principalCents, "Principal"),
    ratePercent: rate,
    compounding: args.compounding ? oneOf(args.compounding, COMPOUNDING, "Interest") : rate !== undefined ? "simple" : undefined,
    startDate,
    maturityDate,
    interestPaidCents: args.interestPaidCents ? cents(args.interestPaidCents, "Interest paid") : undefined,
    currentValueCents: args.currentValueCents === undefined || args.currentValueCents === null || args.currentValueCents === "" ? undefined : cents(args.currentValueCents, "Current value"),
    // A holding tied to a restricted fund is restricted.
    restricted: Boolean(args.restricted || args.fundRestrictionId),
    fundRestrictionId: args.fundRestrictionId || undefined,
    financialAccountId: args.financialAccountId || undefined,
    documentId: args.documentId || undefined,
    autoRenew: args.autoRenew === undefined ? undefined : Boolean(args.autoRenew),
    status,
    redeemedOn: status === "redeemed" ? optionalDate(args.redeemedOn, "Redeemed on") : undefined,
    notes: cleanText(args.notes, 2000),
    updatedAtISO: nowISO(),
  };
  let id = args.id;
  if (id) {
    await getOwned(ctx, "investmentHoldings", id, args.societyId);
    await ctx.db.patch(id, fields);
  } else {
    id = await ctx.db.insert("investmentHoldings", compact({ societyId: args.societyId, ...fields, createdAtISO: nowISO() }));
  }
  await syncRegisterDeadlines(ctx, args.societyId);
  return id;
}

export async function investmentsRemovePortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const holding = await requireOwnedRow(ctx, "investmentHoldings", id);
  await ctx.db.delete(id);
  await syncRegisterDeadlines(ctx, holding.societyId);
}
