/**
 * PORTABLE FUNCTIONS: grants and funds in the books (docs/finance/budgets-funds-grants.md).
 *
 *  - A grant's budget lines, its spending against them and the deferral of
 *    money received ahead of spending (ASNPO Section 4410), with a reviewed
 *    release posted as a journal entry and undone by voiding it.
 *  - The Canada Summer Jobs claim built from funded participants' pay statements.
 *  - Transfers between funds, approved against a carried board motion or a
 *    completed written resolution (or a recorded note), then posted.
 *
 * Grant reads go through the `by_grant` and `by_fund_restriction` indexes, so
 * they read one grant's lines, never the whole ledger.
 */
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, principalUserId, requireRolePortable, requireSocietyMembership } from "./access";
import { assertBooksOpen, booksAccountingBasis } from "./booksLock";
import { requirePayrollRead } from "./payStatements";
import { requirePermissionPortable } from "./permissions";
import { assertPeriodOpen, upsertJournalEntryPortable } from "./accounting";
import { entryCountsForBasis, isIsoDate } from "../booksReports";
import { todayDateOnly } from "../dateOnly";
import {
  GRANT_RECOGNITION_METHODS,
  buildCsjClaim,
  buildGrantBudgetReport,
  deferralJournalLines,
  deferralPosition,
  isDeferredContributionAccount,
  type GrantAccount,
  type GrantBudgetLine,
  type CsjParticipantInput,
  type GrantLine,
} from "../grantFinance";
import { FUND_CLASS_LABELS, GRANT_DEFERRAL_SOURCE, INTERFUND_TRANSFER_SOURCE, fundClassOf, type FundInfo } from "../fundStatements";

type AccountDoc = PortableDoc & GrantAccount & { societyId: string };
type FundDoc = PortableDoc & FundInfo & { societyId: string; status: string };
type GrantDoc = PortableDoc & { societyId: string; title: string; funder: string; program?: string; status: string; startDate?: string; endDate?: string; amountAwardedCents?: number; amountRequestedCents?: number; useOfFunds?: Array<{ label: string; amountCents?: number }> };
type BudgetLineDoc = PortableDoc & GrantBudgetLine & { societyId: string; grantId: string; sortOrder: number };
type SettingsDoc = PortableDoc & { societyId: string; grantId: string; method: string; deferredAccountId?: string; revenueAccountId?: string };
type ReleaseDoc = PortableDoc & { societyId: string; grantId: string; throughDate: string; adjustmentCents: number; status: string; journalEntryId?: string; receivedCents: number; eligibleSpentCents: number; recognizedBeforeCents: number; note?: string; postedAtISO: string };
type LineDoc = PortableDoc & { societyId: string; journalEntryId: string; accountId: string; amountCents: number; side: string; description?: string; grantId?: string; fundRestrictionId?: string; programCode?: string };
type EntryDoc = PortableDoc & { societyId: string; date: string; status: string; source: string; basis?: string; memo: string; entryNumber?: string };
type TransferDoc = PortableDoc & {
  societyId: string; date: string; fromFundId?: string; toFundId?: string; amountCents: number; reason: string;
  fromAccountId: string; toAccountId: string; status: string; approvalMotionId?: string; approvalResolutionId?: string;
  approvalNote?: string; approvedAtISO?: string; journalEntryId?: string;
};

const now = () => new Date().toISOString();

function requireDate(value: string | undefined | null, label: string) {
  if (!value) return todayDateOnly();
  if (!isIsoDate(value)) throw new Error(`${label} must be a valid date (YYYY-MM-DD).`);
  return value;
}

/* ------------------------------------------------------------ grant ledger */

async function grantFunds(ctx: PortableQueryCtx, societyId: string, grantId: string) {
  const rows = await ctx.db.query<FundDoc>("fundRestrictions").withIndex("by_grant", (q) => q.eq("linkedGrantId", grantId)).collect();
  return rows.filter((row) => String(row.societyId) === societyId);
}

/** Posted journal lines charged to the grant or to a fund linked to it, on the books' basis, with their entry dates. */
async function grantLedgerLines(ctx: PortableQueryCtx, societyId: string, grantId: string, fundIds: string[]): Promise<GrantLine[]> {
  const byGrant = await ctx.db.query<LineDoc>("journalLines").withIndex("by_grant", (q) => q.eq("grantId", grantId)).collect();
  const byFund = (await Promise.all(fundIds.map((fundId) => ctx.db.query<LineDoc>("journalLines").withIndex("by_fund_restriction", (q) => q.eq("fundRestrictionId", fundId)).collect()))).flat();
  const lines = new Map<string, LineDoc>();
  for (const line of [...byGrant, ...byFund]) if (String(line.societyId) === societyId) lines.set(String(line._id), line);
  const basis = await booksAccountingBasis(ctx, societyId);
  const entryIds = [...new Set([...lines.values()].map((line) => String(line.journalEntryId)))];
  const entries = new Map<string, EntryDoc>();
  for (const id of entryIds) {
    const entry = await ctx.db.get<EntryDoc>(id, "journalEntries");
    if (entry && String(entry.societyId) === societyId && entry.status === "posted" && entryCountsForBasis(entry, basis) && isIsoDate(entry.date)) entries.set(id, entry);
  }
  const out: GrantLine[] = [];
  for (const line of lines.values()) {
    const entry = entries.get(String(line.journalEntryId));
    if (!entry) continue;
    out.push({
      _id: String(line._id),
      journalEntryId: String(line.journalEntryId),
      accountId: String(line.accountId),
      amountCents: line.amountCents,
      side: line.side,
      description: line.description ?? null,
      grantId: line.grantId ?? null,
      fundRestrictionId: line.fundRestrictionId ?? null,
      programCode: line.programCode ?? null,
      date: entry.date,
      memo: entry.memo,
      source: entry.source,
      entryNumber: entry.entryNumber ?? null,
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a._id.localeCompare(b._id));
}

async function societyAccounts(ctx: PortableQueryCtx, societyId: string) {
  return ctx.db.query<AccountDoc>("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
}

async function grantSettings(ctx: PortableQueryCtx, societyId: string, grantId: string) {
  const rows = await ctx.db.query<SettingsDoc>("grantDeferralSettings").withIndex("by_grant", (q) => q.eq("grantId", grantId)).collect();
  return rows.filter((row) => String(row.societyId) === societyId).sort((a, b) => String(b.updatedAtISO).localeCompare(String(a.updatedAtISO)))[0] ?? null;
}

async function grantBudgetRows(ctx: PortableQueryCtx, societyId: string, grantId: string) {
  const rows = await ctx.db.query<BudgetLineDoc>("grantBudgetLines").withIndex("by_grant", (q) => q.eq("grantId", grantId)).collect();
  return rows.filter((row) => String(row.societyId) === societyId).sort((a, b) => a.sortOrder - b.sortOrder);
}

/** Suggested accounts for a grant's deferral: the deferred contributions liability and the grant revenue account. */
function suggestedAccounts(accounts: AccountDoc[]) {
  const deferred = accounts.find((account) => isDeferredContributionAccount(account));
  const revenue = accounts.find((account) => account.accountType === "Income" && /grant/i.test(`${account.subtype ?? ""} ${account.name}`)) ?? accounts.find((account) => account.accountType === "Income");
  return { deferredAccountId: deferred?._id ?? null, revenueAccountId: revenue?._id ?? null };
}

function deferralFor(settings: SettingsDoc | null, accounts: AccountDoc[], lines: GrantLine[], budgetLines: GrantBudgetLine[], throughDate: string) {
  if (!settings || settings.method !== "deferral" || !settings.deferredAccountId) return null;
  return deferralPosition({ accounts, lines, deferredAccountId: String(settings.deferredAccountId), budgetLines, throughDate });
}

/**
 * Everything the grant page's money section shows: budget lines against
 * spending (with the transactions behind each), the deferral position and its
 * release history, and the accounts the settings can choose from.
 */
export async function grantOverviewPortable(ctx: PortableQueryCtx, args: { societyId: string; grantId: string; throughDate?: string }) {
  await requirePermissionPortable(ctx, args.societyId, "financials:read");
  const grant = await getOwned<GrantDoc>(ctx, "grants", args.grantId, args.societyId);
  const throughDate = requireDate(args.throughDate, "Through date");
  const funds = await grantFunds(ctx, args.societyId, args.grantId);
  const [accounts, lines, settings, budgetLines, releases] = await Promise.all([
    societyAccounts(ctx, args.societyId),
    grantLedgerLines(ctx, args.societyId, args.grantId, funds.map((fund) => String(fund._id))),
    grantSettings(ctx, args.societyId, args.grantId),
    grantBudgetRows(ctx, args.societyId, args.grantId),
    ctx.db.query<ReleaseDoc>("grantDeferralReleases").withIndex("by_grant", (q) => q.eq("grantId", args.grantId)).collect(),
  ]);
  const report = buildGrantBudgetReport({ budgetLines, accounts, lines, to: throughDate });
  return {
    grant: { _id: grant._id, title: grant.title, funder: grant.funder, program: grant.program ?? null, status: grant.status, startDate: grant.startDate ?? null, endDate: grant.endDate ?? null, amountAwardedCents: grant.amountAwardedCents ?? null, useOfFunds: grant.useOfFunds ?? [] },
    throughDate,
    funds: funds.map((fund) => ({ _id: fund._id, name: fund.name, fundClass: fundClassOf(fund), status: fund.status })),
    budgetLines: budgetLines.map((line) => ({ _id: line._id, label: line.label, budgetCents: line.budgetCents, accountIds: line.accountIds ?? [], eligible: line.eligible !== false, sortOrder: line.sortOrder, notes: line.notes ?? null })),
    report,
    settings: settings ? { method: settings.method, deferredAccountId: settings.deferredAccountId ?? null, revenueAccountId: settings.revenueAccountId ?? null } : null,
    suggested: suggestedAccounts(accounts),
    deferral: deferralFor(settings, accounts, lines, budgetLines, throughDate),
    releases: releases.filter((row) => String(row.societyId) === args.societyId).sort((a, b) => String(b.postedAtISO).localeCompare(String(a.postedAtISO))),
    accounts: accounts
      .filter((account) => ["Income", "Expense", "Liability"].includes(account.accountType))
      .map((account) => ({ _id: account._id, code: account.code ?? null, name: account.name, accountType: account.accountType, subtype: account.subtype ?? null, parentAccountId: account.parentAccountId ?? null })),
    lineCount: lines.length,
  };
}

/** Replace a grant's budget lines. Each line names the accounts its spending posts to. */
export async function saveGrantBudgetLinesPortable(
  ctx: PortableMutationCtx,
  args: { societyId: string; grantId: string; lines: Array<{ label: string; budgetCents: number; accountIds?: string[]; eligible?: boolean; notes?: string }>; actingUserId?: string },
) {
  await requireRolePortable(ctx, { actingUserId: args.actingUserId, societyId: args.societyId, required: "Director" });
  await getOwned(ctx, "grants", args.grantId, args.societyId);
  if (args.lines.length > 100) throw new Error("A grant budget can have at most 100 lines.");
  const seen = new Set<string>();
  for (const line of args.lines) {
    const label = line.label.trim();
    if (!label) throw new Error("Give every budget line a name.");
    if (seen.has(label.toLowerCase())) throw new Error(`"${label}" is in the budget twice. Use a different name for each line.`);
    seen.add(label.toLowerCase());
    if (!Number.isSafeInteger(line.budgetCents) || line.budgetCents < 0) throw new Error(`The budget for "${label}" must be zero or more.`);
    for (const accountId of line.accountIds ?? []) {
      const account = await getOwned<AccountDoc>(ctx, "financialAccounts", accountId, args.societyId);
      if (account.accountType !== "Expense") throw new Error(`"${account.name}" isn't an expense account. Budget lines count spending on expense accounts.`);
    }
  }
  const existing = await grantBudgetRows(ctx, args.societyId, args.grantId);
  for (const row of existing) await ctx.db.delete(row._id);
  const at = now();
  for (const [index, line] of args.lines.entries()) {
    await ctx.db.insert("grantBudgetLines", {
      societyId: args.societyId,
      grantId: args.grantId,
      label: line.label.trim(),
      budgetCents: line.budgetCents,
      accountIds: line.accountIds?.length ? [...new Set(line.accountIds)] : undefined,
      eligible: line.eligible === false ? false : undefined,
      sortOrder: index,
      notes: line.notes?.trim() || undefined,
      createdAtISO: at,
      updatedAtISO: at,
    });
  }
  return { saved: args.lines.length };
}

/** How the grant's money is recognized, and the two accounts a deferral release moves between. */
export async function saveGrantDeferralSettingsPortable(
  ctx: PortableMutationCtx,
  args: { societyId: string; grantId: string; method: string; deferredAccountId?: string; revenueAccountId?: string; actingUserId?: string },
) {
  await requireRolePortable(ctx, { actingUserId: args.actingUserId, societyId: args.societyId, required: "Director" });
  await getOwned(ctx, "grants", args.grantId, args.societyId);
  if (!(GRANT_RECOGNITION_METHODS as readonly string[]).includes(args.method)) throw new Error("Choose the deferral method or revenue when received.");
  if (args.method === "deferral") {
    if (!args.deferredAccountId || !args.revenueAccountId) throw new Error("Choose the deferred contributions account and the revenue account.");
    const deferred = await getOwned<AccountDoc>(ctx, "financialAccounts", args.deferredAccountId, args.societyId);
    const revenue = await getOwned<AccountDoc>(ctx, "financialAccounts", args.revenueAccountId, args.societyId);
    if (!["Liability"].includes(deferred.accountType)) throw new Error("Deferred contributions are a liability account.");
    if (revenue.accountType !== "Income") throw new Error("Grant revenue is an income account.");
  }
  const existing = await grantSettings(ctx, args.societyId, args.grantId);
  const patch = {
    method: args.method,
    deferredAccountId: args.method === "deferral" ? args.deferredAccountId : undefined,
    revenueAccountId: args.method === "deferral" ? args.revenueAccountId : undefined,
    updatedAtISO: now(),
  };
  if (existing) {
    await ctx.db.patch(existing._id, patch);
    return existing._id;
  }
  return ctx.db.insert("grantDeferralSettings", { societyId: args.societyId, grantId: args.grantId, ...patch, createdAtISO: patch.updatedAtISO });
}

/**
 * Post the reviewed deferral release (or reversal) through `throughDate`.
 * The figures are worked out again here; if they no longer match what was
 * reviewed (`expectedAdjustmentCents`), nothing is posted.
 */
export async function postGrantDeferralPortable(
  ctx: PortableMutationCtx,
  args: { societyId: string; grantId: string; throughDate: string; expectedAdjustmentCents: number; note?: string; actingUserId?: string },
) {
  await requireRolePortable(ctx, { actingUserId: args.actingUserId, societyId: args.societyId, required: "Director" });
  const grant = await getOwned<GrantDoc>(ctx, "grants", args.grantId, args.societyId);
  const throughDate = requireDate(args.throughDate, "Through date");
  if (throughDate > todayDateOnly()) throw new Error("Release through today or an earlier date.");
  const settings = await grantSettings(ctx, args.societyId, args.grantId);
  if (!settings || settings.method !== "deferral" || !settings.deferredAccountId || !settings.revenueAccountId) throw new Error("Set this grant to the deferral method and choose its accounts first.");
  const funds = await grantFunds(ctx, args.societyId, args.grantId);
  const [accounts, lines, budgetLines] = await Promise.all([
    societyAccounts(ctx, args.societyId),
    grantLedgerLines(ctx, args.societyId, args.grantId, funds.map((fund) => String(fund._id))),
    grantBudgetRows(ctx, args.societyId, args.grantId),
  ]);
  const position = deferralPosition({ accounts, lines, deferredAccountId: String(settings.deferredAccountId), budgetLines, throughDate });
  if (position.adjustmentCents !== args.expectedAdjustmentCents) throw new Error("The grant's figures changed since you reviewed them. Review the release again.");
  if (!position.adjustmentCents) throw new Error("Revenue already matches the eligible spending. There is nothing to release.");
  await assertBooksOpen(ctx, args.societyId, [throughDate], "posted");
  const activeFunds = funds.filter((fund) => fund.status === "active");
  const release = position.adjustmentCents > 0;
  const description = release ? `Release of deferred contributions: ${grant.title}` : `Return to deferred contributions: ${grant.title}`;
  const entryId = await upsertJournalEntryPortable(ctx, {
    societyId: args.societyId,
    date: throughDate,
    memo: args.note?.trim() ? `${description} (${args.note.trim()})` : description,
    source: GRANT_DEFERRAL_SOURCE,
    sourceExternalId: `${args.grantId}:${throughDate}:${now()}`,
    status: "posted",
    lines: deferralJournalLines({
      adjustmentCents: position.adjustmentCents,
      deferredAccountId: String(settings.deferredAccountId),
      revenueAccountId: String(settings.revenueAccountId),
      grantId: args.grantId,
      fundRestrictionId: activeFunds.length === 1 ? String(activeFunds[0]._id) : null,
      description,
    }),
    actingUserId: args.actingUserId,
  });
  const at = now();
  return ctx.db.insert("grantDeferralReleases", {
    societyId: args.societyId,
    grantId: args.grantId,
    throughDate,
    receivedCents: position.receivedCents,
    eligibleSpentCents: position.eligibleSpentCents,
    recognizedBeforeCents: position.recognizedCents,
    adjustmentCents: position.adjustmentCents,
    journalEntryId: entryId,
    status: "posted",
    note: args.note?.trim() || undefined,
    postedByUserId: await principalUserId(ctx, args.societyId),
    postedAtISO: at,
    createdAtISO: at,
    updatedAtISO: at,
  });
}

async function voidSourceEntry(ctx: PortableMutationCtx, societyId: string, entryId: string | undefined, source: string, reason: string) {
  if (!entryId) return;
  const entry = await getOwned<EntryDoc>(ctx, "journalEntries", entryId, societyId);
  if (entry.source !== source) throw new Error("That journal entry wasn't posted from here.");
  if (entry.status === "void") return;
  await assertPeriodOpen(ctx, { societyId, date: String(entry.date) });
  await assertBooksOpen(ctx, societyId, [entry.date], "voided");
  const at = now();
  await ctx.db.patch(entryId, { status: "void", voidedAtISO: at, memo: `${entry.memo} (void: ${reason})`, updatedAtISO: at });
}

/** Undo a posted release: its journal entry is voided and the release is kept as undone. */
export async function undoGrantDeferralPortable(ctx: PortableMutationCtx, args: { societyId: string; id: string; actingUserId?: string }) {
  await requireRolePortable(ctx, { actingUserId: args.actingUserId, societyId: args.societyId, required: "Director" });
  const release = await getOwned<ReleaseDoc>(ctx, "grantDeferralReleases", args.id, args.societyId);
  if (release.status !== "posted") return args.id;
  await voidSourceEntry(ctx, args.societyId, release.journalEntryId, GRANT_DEFERRAL_SOURCE, "release undone");
  const at = now();
  await ctx.db.patch(args.id, { status: "undone", undoneAtISO: at, updatedAtISO: at });
  return args.id;
}

/* ---------------------------------------------------- Canada Summer Jobs */

type LinkDoc = PortableDoc & { societyId: string; grantId: string; employeeId: string; role?: string; status: string; fundedHoursPerWeek?: number; fundedHourlyWageCents?: number; startDate?: string; endDate?: string };
type EmployeeDoc = PortableDoc & { societyId: string; firstName?: string; lastName?: string; role?: string };
type StatementTotals = { grossCents: number; cppEmployerCents: number; cpp2EmployerCents: number; eiEmployerCents: number };
type StatementDoc = PortableDoc & {
  societyId: string; periodStart: string; periodEnd: string; payDate: string;
  statement: { status: string; totals: StatementTotals; hoursWorked?: number; employerCosts?: Array<{ label: string; amountCents: number }>; earnings?: Array<{ hours?: number }> };
};

/** The Canada Summer Jobs claim for a grant: each funded participant's planned and actual pay. */
export async function grantCsjClaimPortable(ctx: PortableQueryCtx, args: { societyId: string; grantId: string }) {
  await requirePayrollRead(ctx, args.societyId);
  const grant = await getOwned<GrantDoc>(ctx, "grants", args.grantId, args.societyId);
  const links = (await ctx.db.query<LinkDoc>("grantEmployeeLinks").withIndex("by_grant", (q) => q.eq("grantId", args.grantId)).collect()).filter((link) => String(link.societyId) === args.societyId);
  const participants: CsjParticipantInput[] = [];
  for (const link of links) {
    const employee = await ctx.db.get<EmployeeDoc>(link.employeeId, "employees");
    if (employee && String(employee.societyId) !== args.societyId) continue;
    const statements = await ctx.db.query<StatementDoc>("payStatements").withIndex("by_society_employee", (q) => q.eq("societyId", args.societyId).eq("employeeId", link.employeeId)).collect();
    participants.push({
      linkId: String(link._id),
      employeeName: employee ? `${employee.firstName ?? ""} ${employee.lastName ?? ""}`.trim() || "Unnamed employee" : "Removed employee",
      role: link.role ?? employee?.role ?? null,
      startDate: link.startDate ?? null,
      endDate: link.endDate ?? null,
      fundedHoursPerWeek: link.fundedHoursPerWeek ?? null,
      fundedHourlyWageCents: link.fundedHourlyWageCents ?? null,
      statements: statements.map((row) => {
        const totals = row.statement.totals;
        const hours = row.statement.hoursWorked ?? (row.statement.earnings ?? []).reduce((acc, earning) => acc + (earning.hours ?? 0), 0);
        const other = (row.statement.employerCosts ?? []).reduce((acc, cost) => acc + (cost.amountCents ?? 0), 0);
        return {
          periodStart: row.periodStart,
          periodEnd: row.periodEnd,
          payDate: row.payDate,
          status: row.statement.status,
          grossCents: totals.grossCents,
          hours,
          employerContributionsCents: totals.cppEmployerCents + totals.cpp2EmployerCents + totals.eiEmployerCents + other,
        };
      }),
    });
  }
  const claim = buildCsjClaim({ participants, grantStart: grant.startDate ?? null, grantEnd: grant.endDate ?? null, awardCents: grant.amountAwardedCents ?? null });
  return { grant: { _id: grant._id, title: grant.title, funder: grant.funder, program: grant.program ?? null, startDate: grant.startDate ?? null, endDate: grant.endDate ?? null }, ...claim };
}

/* ------------------------------------------------- transfers between funds */

type MotionDoc = PortableDoc & { societyId: string; title?: string; text: string; status: string; outcome?: string };
type ResolutionDoc = PortableDoc & { societyId: string; title: string; completedAtISO?: string };

export const INTERFUND_STATUSES = ["draft", "approved", "posted", "void"] as const;

/** The net-asset account a fund's side of a transfer posts to by default. */
export function defaultNetAssetAccount(accounts: Array<Pick<AccountDoc, "_id" | "accountType" | "subtype" | "name">>, restricted: boolean) {
  const equity = accounts.filter((account) => account.accountType === "Equity");
  const restrictedMatch = (account: (typeof equity)[number]) => /restricted/i.test(`${account.subtype ?? ""} ${account.name}`) && !/unrestricted/i.test(`${account.subtype ?? ""} ${account.name}`);
  const match = restricted ? equity.find(restrictedMatch) : equity.find((account) => !restrictedMatch(account));
  return match?._id ?? equity[0]?._id ?? null;
}

export async function interfundTransfersPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const rows = await ctx.db.query<TransferDoc>("interfundTransfers").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  const out: Array<TransferDoc & { approvalLabel: string | null }> = [];
  for (const row of rows.sort((a, b) => b.date.localeCompare(a.date) || String(b.createdAtISO).localeCompare(String(a.createdAtISO)))) {
    const motion = row.approvalMotionId ? await ctx.db.get<MotionDoc>(row.approvalMotionId, "motions") : null;
    const resolution = row.approvalResolutionId ? await ctx.db.get<ResolutionDoc>(row.approvalResolutionId, "writtenResolutions") : null;
    out.push({
      ...row,
      approvalLabel: motion ? `Motion: ${motion.title || motion.text.slice(0, 80)}` : resolution ? `Written resolution: ${resolution.title}` : row.approvalNote ? `Note: ${row.approvalNote}` : null,
    });
  }
  return out;
}

async function validateTransfer(ctx: PortableQueryCtx, societyId: string, args: { date: string; fromFundId?: string; toFundId?: string; amountCents: number; reason: string; fromAccountId: string; toAccountId: string }) {
  if (!isIsoDate(args.date)) throw new Error("Choose the date of the transfer.");
  if (!Number.isSafeInteger(args.amountCents) || args.amountCents <= 0) throw new Error("The amount must be more than zero.");
  if (!args.reason.trim()) throw new Error("Say why the money is moving between funds.");
  if ((args.fromFundId ?? "") === (args.toFundId ?? "")) throw new Error("Choose two different funds.");
  const from = args.fromFundId ? await getOwned<FundDoc>(ctx, "fundRestrictions", args.fromFundId, societyId) : null;
  const to = args.toFundId ? await getOwned<FundDoc>(ctx, "fundRestrictions", args.toFundId, societyId) : null;
  for (const id of [args.fromAccountId, args.toAccountId]) {
    const account = await getOwned<AccountDoc>(ctx, "financialAccounts", id, societyId);
    if (account.accountType !== "Equity") throw new Error(`"${account.name}" isn't a net-asset account. Transfers move net assets between funds.`);
  }
  return { from, to };
}

/** Add or edit a draft transfer. Editing an approved transfer sends it back to draft. */
export async function saveInterfundTransferPortable(
  ctx: PortableMutationCtx,
  args: { societyId: string; id?: string; date: string; fromFundId?: string; toFundId?: string; amountCents: number; reason: string; fromAccountId: string; toAccountId: string; actingUserId?: string },
) {
  await requireRolePortable(ctx, { actingUserId: args.actingUserId, societyId: args.societyId, required: "Director" });
  await validateTransfer(ctx, args.societyId, args);
  const at = now();
  const fields = {
    date: args.date,
    fromFundId: args.fromFundId || undefined,
    toFundId: args.toFundId || undefined,
    amountCents: args.amountCents,
    reason: args.reason.trim(),
    fromAccountId: args.fromAccountId,
    toAccountId: args.toAccountId,
    updatedAtISO: at,
  };
  if (args.id) {
    const existing = await getOwned<TransferDoc>(ctx, "interfundTransfers", args.id, args.societyId);
    if (existing.status === "posted" || existing.status === "void") throw new Error("A posted or voided transfer can't be changed. Void it and record a new one.");
    await ctx.db.patch(args.id, { ...fields, status: "draft", approvalMotionId: undefined, approvalResolutionId: undefined, approvalNote: undefined, approvedAtISO: undefined, approvedByUserId: undefined });
    return args.id;
  }
  return ctx.db.insert("interfundTransfers", { societyId: args.societyId, ...fields, status: "draft", createdByUserId: await principalUserId(ctx, args.societyId), createdAtISO: at });
}

/** Record the board's approval: a carried motion, a completed written resolution, or a note saying where it was approved. */
export async function approveInterfundTransferPortable(
  ctx: PortableMutationCtx,
  args: { societyId: string; id: string; motionId?: string; resolutionId?: string; note?: string; actingUserId?: string },
) {
  await requireRolePortable(ctx, { actingUserId: args.actingUserId, societyId: args.societyId, required: "Director" });
  const transfer = await getOwned<TransferDoc>(ctx, "interfundTransfers", args.id, args.societyId);
  if (transfer.status !== "draft" && transfer.status !== "approved") throw new Error("Only a transfer that hasn't been posted can be approved.");
  if (!args.motionId && !args.resolutionId && !args.note?.trim()) throw new Error("Link the motion or written resolution that approved it, or note where it was approved.");
  if (args.motionId) {
    const motion = await getOwned<MotionDoc>(ctx, "motions", args.motionId, args.societyId);
    if (motion.outcome !== "Carried") throw new Error("That motion hasn't carried. Link a motion the board passed.");
  }
  if (args.resolutionId) {
    const resolution = await getOwned<ResolutionDoc>(ctx, "writtenResolutions", args.resolutionId, args.societyId);
    if (!resolution.completedAtISO) throw new Error("That written resolution isn't complete yet.");
  }
  const at = now();
  await ctx.db.patch(args.id, {
    status: "approved",
    approvalMotionId: args.motionId || undefined,
    approvalResolutionId: args.resolutionId || undefined,
    approvalNote: args.note?.trim() || undefined,
    approvedAtISO: at,
    approvedByUserId: await principalUserId(ctx, args.societyId),
    updatedAtISO: at,
  });
  return args.id;
}

/** Post an approved transfer: debit the giving fund's net assets, credit the receiving fund's. */
export async function postInterfundTransferPortable(ctx: PortableMutationCtx, args: { societyId: string; id: string; actingUserId?: string }) {
  await requireRolePortable(ctx, { actingUserId: args.actingUserId, societyId: args.societyId, required: "Director" });
  const transfer = await getOwned<TransferDoc>(ctx, "interfundTransfers", args.id, args.societyId);
  if (transfer.status === "posted") return transfer.journalEntryId;
  if (transfer.status !== "approved") throw new Error("Record the board's approval before posting the transfer.");
  const { from, to } = await validateTransfer(ctx, args.societyId, transfer);
  const name = (fund: FundDoc | null) => (fund ? fund.name : "Unrestricted");
  const description = `Transfer from ${name(from)} to ${name(to)}`;
  const entryId = await upsertJournalEntryPortable(ctx, {
    societyId: args.societyId,
    date: transfer.date,
    memo: `${description}: ${transfer.reason}`,
    source: INTERFUND_TRANSFER_SOURCE,
    sourceExternalId: String(transfer._id),
    status: "posted",
    lines: [
      { accountId: transfer.fromAccountId, amountCents: transfer.amountCents, side: "debit", description, ...(transfer.fromFundId ? { fundRestrictionId: transfer.fromFundId } : {}) },
      { accountId: transfer.toAccountId, amountCents: transfer.amountCents, side: "credit", description, ...(transfer.toFundId ? { fundRestrictionId: transfer.toFundId } : {}) },
    ],
    actingUserId: args.actingUserId,
  });
  const at = now();
  await ctx.db.patch(args.id, { status: "posted", journalEntryId: entryId, postedAtISO: at, updatedAtISO: at });
  return entryId;
}

/** Void a transfer; a posted one has its journal entry voided too. */
export async function voidInterfundTransferPortable(ctx: PortableMutationCtx, args: { societyId: string; id: string; actingUserId?: string }) {
  await requireRolePortable(ctx, { actingUserId: args.actingUserId, societyId: args.societyId, required: "Director" });
  const transfer = await getOwned<TransferDoc>(ctx, "interfundTransfers", args.id, args.societyId);
  if (transfer.status === "void") return args.id;
  await voidSourceEntry(ctx, args.societyId, transfer.journalEntryId, INTERFUND_TRANSFER_SOURCE, "transfer voided");
  const at = now();
  await ctx.db.patch(args.id, { status: "void", voidedAtISO: at, updatedAtISO: at });
  return args.id;
}

/** Defaults for a new transfer: the net-asset account each side posts to. */
export async function interfundDefaultsPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const accounts = await societyAccounts(ctx, societyId);
  const equity = accounts.filter((account) => account.accountType === "Equity").map((account) => ({ _id: account._id, code: account.code ?? null, name: account.name }));
  return {
    equityAccounts: equity,
    unrestrictedAccountId: defaultNetAssetAccount(accounts, false),
    restrictedAccountId: defaultNetAssetAccount(accounts, true),
    fundClassLabels: FUND_CLASS_LABELS,
  };
}
