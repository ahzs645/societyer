/**
 * Year-end close and the accountant hand-off.
 *
 * - The adjusting-entry queue: an accountant or bookkeeper proposes an
 *   adjusting entry with a reason, someone else with approval authority
 *   (Owner, Admin, Treasurer) approves or rejects it, and an approved entry is
 *   posted to the ledger as an "adjustment" journal entry.
 * - The closing entry: rolls a fiscal year's income and expense into net
 *   assets, fund by fund (shared/yearEndClose.ts closingPlan). It is posted
 *   with source "year_end_close", which the statements and reports leave out,
 *   so they keep showing the year's activity; the post-closing trial balance
 *   and later years include it.
 * - CRA codes on the chart of accounts: GIFI codes for the T2 and T1044
 *   (RC4088) and T3010 Schedule 6 lines (T4033); the worksheets pre-fill the
 *   GIFI schedules, the T1044 (T4117) and the T3010 from the ledger.
 * - The hand-off pack: trial balance, general ledger, adjustments, GIFI-mapped
 *   trial balance, supporting documents and changes after close, as CSV files.
 *
 * Permissions (shared/financeRoles.ts): reading needs financials:read,
 * proposing financials:adjust, approving and posting financials:approve (never
 * your own proposal), the closing entry financials:close, the pack
 * financials:export. The books lock (booksSettings.closeDate) is always
 * respected; a closed fiscal period accepts an adjustment from someone who may
 * close periods.
 *
 * See docs/finance/year-end-close.md.
 */
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { journalEntryLabel } from "../journalNumbers";
import { validateBalancedJournalLines } from "../accountingCore";
import { isIsoDate, YEAR_END_CLOSE_SOURCE, type BooksEntry, type BooksLine } from "../booksReports";
import { effectiveGifiCode, effectiveT3010Line, gifiLabel, isValidGifiCode, isValidT3010Line, suggestGifiCode, t1044LineFor, t3010Label } from "../craCodes";
import { approvalSeparation } from "../financeRoles";
import { todayDateOnly } from "../dateOnly";
import { charityRegistrationAtDate } from "../receipting/registration";
import { describeClosedContext, journalSnapshot, type ClosedContext } from "../ledgerChanges";
import {
  closingEntryBasis,
  closingPlan,
  fiscalYearLabelFor,
  fiscalYearRangeFor,
  gifiWorksheet,
  handoffPackFiles,
  isIncomeStatementAccount,
  lineImbalance,
  reversingLines,
  t1044Worksheet,
  t3010Worksheet,
  trialBalance,
  type CloseAccount,
  type CloseLedger,
  type FundRef,
} from "../yearEndClose";
import { getOwned, requireOwnedRow } from "./access";
import { assertBooksOpen, booksAccountingBasis, booksCloseDate } from "./booksLock";
import { holdsFinancePermission, requireFinancePermission } from "./financeAccess";
import { documentAccessPredicate, financeSourceDocumentPredicate, isFinanceSourceReader } from "./documents";
import { principalHasPermission } from "./permissions";
import { loadOrganizationTaxContext } from "./organizationTaxFacts";
import { actorOf, createLedgerChangeRecorder, loadJournalForLog } from "./ledgerChangeLog";

type AdjustingLine = { accountId: string; side: string; amountCents: number; description?: string; fundRestrictionId?: string };
type AdjustingRow = PortableDoc & {
  societyId: string;
  fiscalYear?: string;
  date: string;
  memo: string;
  reason: string;
  lines: AdjustingLine[];
  status: "proposed" | "approved" | "rejected" | "withdrawn" | "posted";
  proposedByUserId?: string;
  proposedByName: string;
  proposedAtISO: string;
  decidedByUserId?: string;
  decidedByName?: string;
  decidedAtISO?: string;
  decisionNote?: string;
  postedJournalEntryId?: string;
  postedByUserId?: string;
  postedAtISO?: string;
  sourceDocumentIds?: string[];
};
type CloseRow = PortableDoc & {
  societyId: string;
  fiscalYear: string;
  periodStart: string;
  periodEnd: string;
  journalEntryId: string;
  status: "posted" | "reversed";
  netIncomeCents: number;
  byFund: Array<{ fundRestrictionId?: string; label: string; netCents: number; equityAccountId: string }>;
  postedByUserId?: string;
  postedAtISO: string;
  reversalJournalEntryId?: string;
  reversedAtISO?: string;
  reversalReason?: string;
};
type PeriodRow = PortableDoc & { fiscalYear?: string; periodLabel?: string; startDate: string; endDate: string; status?: string };
type SocietyRow = PortableDoc & { name?: string; fiscalYearEnd?: string };
type AccountRow = PortableDoc & CloseAccount & { societyId: string; isActive?: boolean };

/* ------------------------------------------------------------------ loading */

async function loadLedger(ctx: PortableQueryCtx, societyId: string): Promise<CloseLedger & { accountRows: AccountRow[] }> {
  const [accounts, entries, lines, basis] = await Promise.all([
    ctx.db.query<AccountRow>("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query<PortableDoc & BooksEntry>("journalEntries").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query<PortableDoc & BooksLine>("journalLines").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    booksAccountingBasis(ctx, societyId),
  ]);
  const closeAccounts: CloseAccount[] = accounts.map((account) => ({
    _id: String(account._id),
    code: account.code ?? null,
    name: String(account.name ?? ""),
    accountType: String(account.accountType ?? ""),
    subtype: account.subtype ?? null,
    gifiCode: account.gifiCode ?? null,
    t3010Line: account.t3010Line ?? null,
  }));
  return { accounts: closeAccounts, entries, lines, basis, accountRows: accounts };
}

async function loadFunds(ctx: PortableQueryCtx, societyId: string): Promise<FundRef[]> {
  const rows = await ctx.db.query<PortableDoc & { name?: string }>("fundRestrictions").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  return rows.map((row) => ({ _id: String(row._id), name: String(row.name ?? "Restricted fund") }));
}

async function loadYearContext(ctx: PortableQueryCtx, societyId: string) {
  const [society, periods] = await Promise.all([
    ctx.db.get<SocietyRow>(societyId, "societies"),
    ctx.db.query<PeriodRow>("accountingFiscalPeriods").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
  ]);
  return { society, periods, fiscalYearEnd: typeof society?.fiscalYearEnd === "string" ? society.fiscalYearEnd : null };
}

/** Fiscal years to offer: those with fiscal periods, then any year the ledger has entries in, newest first. */
function fiscalYearsOf(periods: readonly PeriodRow[], entries: readonly BooksEntry[], fiscalYearEnd: string | null): string[] {
  const years = new Set<string>();
  for (const period of periods) if (period.fiscalYear) years.add(String(period.fiscalYear));
  const covered = (date: string) => periods.some((period) => period.fiscalYear && period.startDate <= date && period.endDate >= date);
  for (const entry of entries) {
    if (entry.status !== "posted" || !isIsoDate(entry.date) || covered(entry.date)) continue;
    years.add(fiscalYearLabelFor(entry.date, fiscalYearEnd));
  }
  return [...years].sort((a, b) => b.localeCompare(a));
}

function yearRange(fiscalYear: string, periods: readonly PeriodRow[], fiscalYearEnd: string | null) {
  return fiscalYearRangeFor(fiscalYear, periods.map((period) => ({ fiscalYear: period.fiscalYear ?? null, startDate: period.startDate, endDate: period.endDate })), fiscalYearEnd);
}

/** The net-assets accounts a closing entry posts to: the chart's own, or the first equity account. */
function equityAccountsOf(accounts: readonly AccountRow[]) {
  const live = accounts.filter((account) => account.isActive !== false && String(account.accountType).toLowerCase() === "equity");
  const unrestricted =
    live.find((account) => account.subtype === "net_assets") ??
    live.find((account) => /unrestricted|general fund|surplus|retained/i.test(String(account.name))) ??
    live.find((account) => account.subtype !== "restricted_net_assets" && !/restricted/i.test(String(account.name))) ??
    null;
  const restricted = live.find((account) => account.subtype === "restricted_net_assets") ?? live.find((account) => /(^|\s)restricted/i.test(String(account.name)) && !/unrestricted/i.test(String(account.name))) ?? null;
  return {
    unrestrictedEquityAccountId: unrestricted ? String(unrestricted._id) : null,
    restrictedEquityAccountId: restricted ? String(restricted._id) : null,
    choices: live.map((account) => ({ _id: String(account._id), label: `${account.code ? `${account.code} ` : ""}${account.name}` })),
  };
}

function accountLabeler(accounts: readonly CloseAccount[]) {
  const byId = new Map(accounts.map((account) => [String(account._id), account]));
  return (id: string) => {
    const account = byId.get(String(id));
    return account ? `${account.code ? `${account.code} ` : ""}${account.name}` : "Removed account";
  };
}

/* ------------------------------------------------------------------ queries */

/**
 * The year-end page: fiscal years, the chosen year's dates, the closing entry
 * (posted, or a preview of it), the adjustment queue counts and the lock state.
 */
export async function overviewPortable(
  ctx: PortableQueryCtx,
  args: { societyId: string; fiscalYear?: string; unrestrictedEquityAccountId?: string; restrictedEquityAccountId?: string },
) {
  await requireFinancePermission(ctx, args.societyId, "financials:read");
  const [ledger, funds, year, closes, adjustments, closeDate] = await Promise.all([
    loadLedger(ctx, args.societyId),
    loadFunds(ctx, args.societyId),
    loadYearContext(ctx, args.societyId),
    ctx.db.query<CloseRow>("yearEndCloses").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect(),
    ctx.db.query<AdjustingRow>("adjustingEntries").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect(),
    booksCloseDate(ctx, args.societyId),
  ]);
  const years = fiscalYearsOf(year.periods, ledger.entries, year.fiscalYearEnd);
  const fiscalYear = args.fiscalYear && /^[\w -]{2,20}$/.test(args.fiscalYear) ? args.fiscalYear : years[0] ?? fiscalYearLabelFor(new Date().toISOString().slice(0, 10), year.fiscalYearEnd);
  const range = yearRange(fiscalYear, year.periods, year.fiscalYearEnd);
  const equity = equityAccountsOf(ledger.accountRows);
  const unrestrictedEquityAccountId = args.unrestrictedEquityAccountId ?? equity.unrestrictedEquityAccountId;
  const restrictedEquityAccountId = args.restrictedEquityAccountId ?? equity.restrictedEquityAccountId;
  const label = accountLabeler(ledger.accounts);
  const posted = closes.filter((row) => row.fiscalYear === fiscalYear).sort((a, b) => String(b.postedAtISO).localeCompare(String(a.postedAtISO)));
  const current = posted.find((row) => row.status === "posted") ?? null;
  const plan = unrestrictedEquityAccountId ? closingPlan(ledger, range, { unrestrictedEquityAccountId, restrictedEquityAccountId }, funds) : null;
  const periods = year.periods
    .filter((period) => period.startDate <= range.end && period.endDate >= range.start)
    .sort((a, b) => a.startDate.localeCompare(b.startDate))
    .map((period) => ({ _id: String(period._id), label: period.periodLabel ?? `${period.startDate} to ${period.endDate}`, startDate: period.startDate, endDate: period.endDate, status: period.status ?? "open" }));
  const preClosing = trialBalance(ledger, range);
  const unmappedGifi = preClosing.filter((row) => !row.gifiCode).length;
  return {
    fiscalYear,
    years: years.includes(fiscalYear) ? years : [fiscalYear, ...years],
    range,
    basis: ledger.basis,
    closeDate,
    lockedThroughYearEnd: Boolean(closeDate && closeDate >= range.end),
    periods,
    allPeriodsClosed: periods.length > 0 && periods.every((period) => period.status !== "open"),
    equity: { unrestrictedEquityAccountId, restrictedEquityAccountId, choices: equity.choices },
    closing: current
      ? {
          _id: String(current._id),
          status: current.status,
          journalEntryId: String(current.journalEntryId),
          netIncomeCents: current.netIncomeCents,
          byFund: current.byFund.map((fund) => ({ ...fund, equityAccountLabel: label(fund.equityAccountId) })),
          postedAtISO: current.postedAtISO,
        }
      : null,
    reversedCloses: posted.filter((row) => row.status === "reversed").map((row) => ({ _id: String(row._id), reversedAtISO: row.reversedAtISO ?? null, reason: row.reversalReason ?? null })),
    preview: plan
      ? {
          revenueCents: plan.revenueCents,
          expenseCents: plan.expenseCents,
          netIncomeCents: plan.netIncomeCents,
          byFund: plan.byFund.map((fund) => ({ ...fund, equityAccountLabel: label(fund.equityAccountId) })),
          lines: plan.lines.map((line) => ({ ...line, accountLabel: label(line.accountId), fundLabel: line.fundRestrictionId ? funds.find((fund) => fund._id === line.fundRestrictionId)?.name ?? "Restricted fund" : null })),
        }
      : null,
    trialBalanceTotals: {
      debitCents: preClosing.reduce((sum, row) => sum + row.debitCents, 0),
      creditCents: preClosing.reduce((sum, row) => sum + row.creditCents, 0),
      accounts: preClosing.length,
      unmappedGifi,
    },
    adjustments: {
      proposed: adjustments.filter((row) => row.status === "proposed").length,
      approved: adjustments.filter((row) => row.status === "approved").length,
      posted: adjustments.filter((row) => row.status === "posted").length,
    },
  };
}

/** The adjusting-entry queue, newest first. */
export async function adjustmentsPortable(ctx: PortableQueryCtx, { societyId, status }: { societyId: string; status?: string }) {
  const user = await requireFinancePermission(ctx, societyId, "financials:read");
  const [rows, accounts, funds] = await Promise.all([
    ctx.db.query<AdjustingRow>("adjustingEntries").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query<AccountRow>("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    loadFunds(ctx, societyId),
  ]);
  const label = accountLabeler(accounts.map((account) => ({ _id: String(account._id), code: account.code ?? null, name: String(account.name ?? ""), accountType: String(account.accountType ?? "") })));
  const fundName = new Map(funds.map((fund) => [fund._id, fund.name]));
  return rows
    .filter((row) => !status || row.status === status)
    .sort((a, b) => String(b.proposedAtISO).localeCompare(String(a.proposedAtISO)))
    .map((row) => ({
      _id: String(row._id),
      fiscalYear: row.fiscalYear ?? null,
      date: row.date,
      memo: row.memo,
      reason: row.reason,
      status: row.status,
      proposedByName: row.proposedByName,
      proposedAtISO: row.proposedAtISO,
      proposedByMe: Boolean(row.proposedByUserId && String(row.proposedByUserId) === String(user._id)),
      decidedByName: row.decidedByName ?? null,
      decidedAtISO: row.decidedAtISO ?? null,
      decisionNote: row.decisionNote ?? null,
      postedJournalEntryId: row.postedJournalEntryId ? String(row.postedJournalEntryId) : null,
      postedAtISO: row.postedAtISO ?? null,
      totalCents: row.lines.filter((line) => line.side === "debit").reduce((sum, line) => sum + line.amountCents, 0),
      lines: row.lines.map((line) => ({
        accountId: String(line.accountId),
        accountLabel: label(line.accountId),
        side: line.side,
        amountCents: line.amountCents,
        description: line.description ?? null,
        fundLabel: line.fundRestrictionId ? fundName.get(String(line.fundRestrictionId)) ?? "Restricted fund" : null,
      })),
    }));
}

/** The trial balance with CRA codes, and the GIFI, T1044 and T3010 worksheets for a fiscal year. */
export async function worksheetsPortable(ctx: PortableQueryCtx, { societyId, fiscalYear }: { societyId: string; fiscalYear: string }) {
  await requireFinancePermission(ctx, societyId, "financials:read");
  const [ledger, year, taxContext] = await Promise.all([
    loadLedger(ctx, societyId),
    loadYearContext(ctx, societyId),
    loadOrganizationTaxContext(ctx, societyId),
  ]);
  const range = yearRange(fiscalYear, year.periods, year.fiscalYearEnd);
  const registration = charityRegistrationAtDate(taxContext.charityRegistrations, range.end);
  const rows = trialBalance(ledger, range);
  return {
    fiscalYear,
    range,
    basis: ledger.basis,
    trialBalance: rows,
    gifi: gifiWorksheet(rows),
    t1044: t1044Worksheet(rows),
    t3010: registration.status === "registered" ? t3010Worksheet(rows) : null,
    accounts: ledger.accountRows
      .filter((account) => account.isActive !== false)
      .map((account) => {
        const coded = { accountType: String(account.accountType ?? ""), subtype: account.subtype ?? null, name: String(account.name ?? ""), gifiCode: account.gifiCode ?? null, t3010Line: account.t3010Line ?? null };
        const gifiCode = effectiveGifiCode(coded);
        const t3010Line = effectiveT3010Line(coded);
        return {
          _id: String(account._id),
          code: account.code ?? null,
          name: String(account.name ?? ""),
          accountType: String(account.accountType ?? ""),
          gifiCode,
          gifiLabel: gifiLabel(gifiCode),
          gifiSet: Boolean(account.gifiCode),
          suggestedGifiCode: suggestGifiCode({ ...coded, gifiCode: null }),
          t3010Line,
          t3010Label: t3010Label(t3010Line),
          t3010Set: Boolean(account.t3010Line),
          t1044Line: t1044LineFor(coded),
        };
      })
      .sort((a, b) => String(a.code ?? "~").localeCompare(String(b.code ?? "~")) || a.name.localeCompare(b.name)),
  };
}

/**
 * The CRA tax summary figures from the ledger for one fiscal year, for the
 * filing pre-fill (shared/functions/filingExports.ts). Null when the ledger has
 * nothing posted in that year.
 */
export async function ledgerTaxSummary(ctx: PortableQueryCtx, societyId: string, which: { fiscalYear?: string; periodEnd?: string }) {
  const [ledger, year] = await Promise.all([loadLedger(ctx, societyId), loadYearContext(ctx, societyId)]);
  const fiscalYear = which.periodEnd && isIsoDate(which.periodEnd) ? fiscalYearLabelFor(which.periodEnd, year.fiscalYearEnd) : which.fiscalYear;
  if (!fiscalYear) return null;
  const range = yearRange(fiscalYear, year.periods, year.fiscalYearEnd);
  const rows = trialBalance(ledger, range);
  if (!rows.some((row) => isIncomeStatementAccount(row))) return null;
  const gifi = gifiWorksheet(rows);
  const total = (code: string) => gifi.schedule125.totals.concat(gifi.schedule100.totals).find((line) => line.code === code)?.amountCents ?? 0;
  return {
    fiscalYear,
    range,
    basis: ledger.basis,
    revenueCents: total("8299"),
    expensesCents: total("9368"),
    netIncomeCents: total("9369"),
    totalAssetsCents: total("2599"),
    totalLiabilitiesCents: total("3499"),
    t1044: t1044Worksheet(rows),
    t3010: t3010Worksheet(rows),
  };
}

/** The accountant hand-off pack as CSV files, for one fiscal year. */
export async function handoffPackPortable(ctx: PortableQueryCtx, { societyId, fiscalYear }: { societyId: string; fiscalYear: string }) {
  const actor = await requireFinancePermission(ctx, societyId, "financials:export");
  const [ledger, funds, year, adjustments, changes] = await Promise.all([
    loadLedger(ctx, societyId),
    loadFunds(ctx, societyId),
    loadYearContext(ctx, societyId),
    ctx.db.query<AdjustingRow>("adjustingEntries").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query<PortableDoc & { atISO: string; actorName: string; summary: string; reason?: string; ledgerDates?: string[]; closedContext?: ClosedContext[] }>("ledgerChanges")
      .withIndex("by_society_after_close", (q) => q.eq("societyId", societyId).eq("afterClose", true))
      .collect(),
  ]);
  const range = yearRange(fiscalYear, year.periods, year.fiscalYearEnd);
  const inYear = (date: string | null | undefined) => typeof date === "string" && date >= range.start && date <= range.end;
  const entries = ledger.entries.filter((entry) => entry.status === "posted" && inYear(entry.date));
  const entryIds = new Set(entries.map((entry) => String(entry._id)));
  const docLinks = new Map<string, Set<string>>();
  const link = (documentId: unknown, label: string) => {
    if (!documentId) return;
    const set = docLinks.get(String(documentId)) ?? new Set<string>();
    set.add(label);
    docLinks.set(String(documentId), set);
  };
  const entryLabel = (entry: PortableDoc & BooksEntry) => `${entry.date} ${journalEntryLabel({ entryNumber: entry.entryNumber ?? undefined, memo: entry.memo })}`.slice(0, 160);
  const entryById = new Map(entries.map((entry) => [String(entry._id), entry]));
  for (const entry of entries) {
    const ids = (entry as PortableDoc & { sourceDocumentIds?: string[] }).sourceDocumentIds ?? [];
    for (const id of ids) link(id, entryLabel(entry));
  }
  for (const line of ledger.lines) {
    if (!entryIds.has(String(line.journalEntryId))) continue;
    const ids = (line as PortableDoc & { documentIds?: string[] }).documentIds ?? [];
    for (const id of ids) link(id, entryLabel(entryById.get(String(line.journalEntryId))!));
  }
  const yearAdjustments = adjustments.filter((row) => inYear(row.date));
  for (const row of yearAdjustments) for (const id of row.sourceDocumentIds ?? []) link(id, `Adjustment ${row.date}: ${row.memo}`);
  const documents: Array<{ title: string; date?: string | null; linkedTo: string; documentId: string }> = [];
  // Finance seats see the supporting documents the year's entries cite (finance source documents only).
  if (docLinks.size && (await principalHasPermission(ctx, actor, "documents:read") || isFinanceSourceReader(ctx, actor))) {
    const allows = await financeSourceDocumentPredicate(ctx, societyId);
    for (const [documentId, labels] of docLinks) {
      const doc = await ctx.db.get<PortableDoc & { societyId?: string; title?: string; createdAtISO?: string }>(documentId, "documents");
      if (!doc || !allows(doc)) continue;
      documents.push({ title: String(doc.title ?? "Document"), date: doc.createdAtISO?.slice(0, 10) ?? null, linkedTo: [...labels].join("; "), documentId });
    }
  }
  documents.sort((a, b) => a.title.localeCompare(b.title));
  const preClosing = trialBalance(ledger, range);
  const closingPosted = ledger.entries.some((entry) => entry.status === "posted" && entry.source === YEAR_END_CLOSE_SOURCE && inYear(entry.date));
  const files = handoffPackFiles({
    organizationName: String(year.society?.name ?? "Organization"),
    fiscalYear,
    range,
    basis: ledger.basis,
    preClosing,
    postClosing: closingPosted ? trialBalance(ledger, range, { includeClosing: true }) : null,
    ledger,
    adjustments: yearAdjustments
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((row) => ({ date: row.date, memo: row.memo, reason: row.reason, status: row.status, proposedByName: row.proposedByName, decidedByName: row.decidedByName ?? null, lines: row.lines })),
    documents,
    changesAfterClose: changes
      .filter((row) => (row.ledgerDates ?? []).some((date) => inYear(date)))
      .sort((a, b) => a.atISO.localeCompare(b.atISO))
      .map((row) => ({ atISO: row.atISO, actorName: row.actorName, summary: row.summary, reason: row.reason ?? null, closedContext: (row.closedContext ?? []).map(describeClosedContext).join("; ") })),
    funds,
    generatedAtISO: new Date().toISOString(),
  });
  const slug = String(year.society?.name ?? "books").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "books";
  return { fiscalYear, range, filename: `${slug}-year-end-${fiscalYear}`, files };
}

/* ---------------------------------------------------------------- mutations */

async function validateAdjustingLines(ctx: PortableQueryCtx, societyId: string, lines: readonly AdjustingLine[]): Promise<AdjustingLine[]> {
  if (lines.length < 2) throw new Error("An adjusting entry needs at least two lines.");
  if (lines.length > 100) throw new Error("An adjusting entry can have at most 100 lines.");
  const clean: AdjustingLine[] = [];
  for (const line of lines) {
    if (line.side !== "debit" && line.side !== "credit") throw new Error("Each line is a debit or a credit.");
    if (!Number.isSafeInteger(line.amountCents) || line.amountCents <= 0) throw new Error("Each line needs an amount above zero.");
    await getOwned(ctx, "financialAccounts", line.accountId, societyId);
    if (line.fundRestrictionId) await getOwned(ctx, "fundRestrictions", line.fundRestrictionId, societyId);
    const description = line.description?.trim();
    clean.push({
      accountId: line.accountId,
      side: line.side,
      amountCents: line.amountCents,
      ...(description ? { description: description.slice(0, 300) } : {}),
      ...(line.fundRestrictionId ? { fundRestrictionId: line.fundRestrictionId } : {}),
    });
  }
  validateBalancedJournalLines(clean);
  return clean;
}

function requireReason(value: string | undefined, message: string): string {
  const reason = String(value ?? "").trim();
  if (reason.length < 3) throw new Error(message);
  return reason.slice(0, 1000);
}

/** Propose an adjusting entry for approval. Nothing reaches the ledger yet. */
export async function proposeAdjustmentPortable(
  ctx: PortableMutationCtx,
  args: { societyId: string; date: string; memo: string; reason: string; lines: AdjustingLine[]; sourceDocumentIds?: string[]; actingUserId?: string },
) {
  const actor = await requireFinancePermission(ctx, args.societyId, "financials:adjust", args.actingUserId);
  if (args.sourceDocumentIds?.length) {
    if (!await principalHasPermission(ctx, actor, "documents:read")) throw new Error("Permission documents:read is required to attach documents.");
    const allows = await documentAccessPredicate(ctx, args.societyId);
    for (const documentId of args.sourceDocumentIds) {
      const doc = await getOwned(ctx, "documents", documentId, args.societyId);
      if (!allows(doc)) throw new Error("Document not found.");
    }
  }
  if (!isIsoDate(args.date)) throw new Error("Choose the date the adjustment belongs to.");
  const memo = String(args.memo ?? "").trim();
  if (!memo) throw new Error("Describe the adjustment.");
  const reason = requireReason(args.reason, "Say why the adjustment is needed.");
  const lines = await validateAdjustingLines(ctx, args.societyId, args.lines);
  const year = await loadYearContext(ctx, args.societyId);
  const who = await actorOf(ctx, args.societyId);
  const now = new Date().toISOString();
  const id = await ctx.db.insert("adjustingEntries", {
    societyId: args.societyId,
    fiscalYear: fiscalYearLabelFor(args.date, year.fiscalYearEnd),
    date: args.date,
    memo: memo.slice(0, 300),
    reason,
    lines,
    status: "proposed",
    ...(who.id ? { proposedByUserId: who.id } : {}),
    proposedByName: who.name,
    proposedAtISO: now,
    ...(args.sourceDocumentIds?.length ? { sourceDocumentIds: args.sourceDocumentIds } : {}),
    createdAtISO: now,
    updatedAtISO: now,
  });
  // Proposals don't change the books, so they carry no ledger dates (and never count as "after close").
  await createLedgerChangeRecorder(ctx, args.societyId)({
    recordTable: "adjustingEntries",
    recordId: id,
    recordLabel: memo,
    action: "proposed",
    summary: `Proposed an adjusting entry dated ${args.date}: ${memo}`,
    reason,
    ledgerDates: [],
    after: { date: args.date, memo, lines },
  });
  return id;
}

async function requireAdjustment(ctx: PortableQueryCtx, id: string) {
  return requireOwnedRow<AdjustingRow>(ctx, "adjustingEntries", id);
}

/** Withdraw a proposal that hasn't been posted: the person who proposed it, or an approver. */
export async function withdrawAdjustmentPortable(ctx: PortableMutationCtx, { id, actingUserId }: { id: string; actingUserId?: string }) {
  const row = await requireAdjustment(ctx, id);
  const societyId = String(row.societyId);
  const user = await requireFinancePermission(ctx, societyId, "financials:adjust", actingUserId);
  if (row.status !== "proposed" && row.status !== "approved") throw new Error("Only an adjustment that hasn't been posted can be withdrawn.");
  const mine = row.proposedByUserId && String(row.proposedByUserId) === String(user._id);
  if (!mine && !(await holdsFinancePermission(ctx, societyId, "financials:approve"))) {
    throw new Error("Only the person who proposed this adjustment, or someone who approves adjustments, can withdraw it.");
  }
  const now = new Date().toISOString();
  await ctx.db.patch(id, { status: "withdrawn", updatedAtISO: now });
  await createLedgerChangeRecorder(ctx, societyId)({
    recordTable: "adjustingEntries",
    recordId: id,
    recordLabel: row.memo,
    action: "withdrawn",
    summary: `Withdrew the adjusting entry: ${row.memo}`,
    ledgerDates: [],
  });
  return id;
}

/** Approve or reject a proposed adjustment. The person who proposed it can't decide it. */
export async function decideAdjustmentPortable(
  ctx: PortableMutationCtx,
  { id, decision, note, actingUserId }: { id: string; decision: string; note?: string; actingUserId?: string },
) {
  const row = await requireAdjustment(ctx, id);
  const societyId = String(row.societyId);
  await requireFinancePermission(ctx, societyId, "financials:approve", actingUserId);
  if (decision !== "approve" && decision !== "reject") throw new Error("Approve or reject the adjustment.");
  if (row.status !== "proposed") throw new Error("This adjustment has already been decided.");
  const who = await actorOf(ctx, societyId);
  const separation = approvalSeparation(who.id ?? null, row.proposedByUserId ?? null);
  if (!separation.allowed) throw new Error(separation.reason);
  const trimmed = note?.trim();
  if (decision === "reject" && !trimmed) throw new Error("Say why the adjustment is rejected, so the person who proposed it can fix it.");
  const now = new Date().toISOString();
  await ctx.db.patch(id, {
    status: decision === "approve" ? "approved" : "rejected",
    ...(who.id ? { decidedByUserId: who.id } : {}),
    decidedByName: who.name,
    decidedAtISO: now,
    ...(trimmed ? { decisionNote: trimmed.slice(0, 1000) } : {}),
    updatedAtISO: now,
  });
  await createLedgerChangeRecorder(ctx, societyId)({
    recordTable: "adjustingEntries",
    recordId: id,
    recordLabel: row.memo,
    action: decision === "approve" ? "approved" : "rejected",
    summary: `${decision === "approve" ? "Approved" : "Rejected"} the adjusting entry: ${row.memo}`,
    reason: trimmed,
    ledgerDates: [],
  });
  return id;
}

/**
 * Post an approved adjustment to the ledger. The books lock always applies; a
 * closed fiscal period accepts it from someone who may close periods (the
 * change log marks it as a change after close).
 */
export async function postAdjustmentPortable(ctx: PortableMutationCtx, { id, actingUserId }: { id: string; actingUserId?: string }) {
  const row = await requireAdjustment(ctx, id);
  const societyId = String(row.societyId);
  await requireFinancePermission(ctx, societyId, "financials:approve", actingUserId);
  if (row.status !== "approved") throw new Error(row.status === "posted" ? "This adjustment is already posted." : "Approve the adjustment before posting it.");
  const lines = await validateAdjustingLines(ctx, societyId, row.lines);
  await assertBooksOpen(ctx, societyId, [row.date], "posted");
  const periods = await ctx.db.query<PeriodRow>("accountingFiscalPeriods").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  const period = periods.find((candidate) => candidate.startDate <= row.date && candidate.endDate >= row.date) ?? null;
  if (period && period.status !== "open" && !(await holdsFinancePermission(ctx, societyId, "financials:close"))) {
    throw new Error(`${period.periodLabel ?? "That fiscal period"} is closed. Someone who can close periods has to post this adjustment.`);
  }
  const who = await actorOf(ctx, societyId);
  const now = new Date().toISOString();
  const entryId = await ctx.db.insert("journalEntries", {
    societyId,
    ...(period ? { fiscalPeriodId: period._id, ...(period.fiscalYear ? { fiscalYear: period.fiscalYear } : {}) } : {}),
    date: row.date,
    memo: `Adjustment: ${row.memo}`.slice(0, 500),
    source: "adjustment",
    sourceExternalId: `adjustment:${id}`,
    status: "posted",
    ...(row.sourceDocumentIds?.length ? { sourceDocumentIds: row.sourceDocumentIds } : {}),
    ...(who.id ? { createdByUserId: who.id } : {}),
    postedAtISO: now,
    createdAtISO: now,
    updatedAtISO: now,
  });
  for (const [index, line] of lines.entries()) {
    await ctx.db.insert("journalLines", {
      societyId,
      journalEntryId: entryId,
      lineOrder: index,
      accountId: line.accountId,
      amountCents: line.amountCents,
      side: line.side,
      ...(line.description ? { description: line.description } : {}),
      ...(line.fundRestrictionId ? { fundRestrictionId: line.fundRestrictionId } : {}),
      createdAtISO: now,
      updatedAtISO: now,
    });
  }
  await ctx.db.patch(id, { status: "posted", postedJournalEntryId: entryId, ...(who.id ? { postedByUserId: who.id } : {}), postedAtISO: now, updatedAtISO: now });
  const journal = await loadJournalForLog(ctx, entryId);
  await createLedgerChangeRecorder(ctx, societyId)({
    recordTable: "journalEntries",
    recordId: entryId,
    recordLabel: `Adjustment: ${row.memo}`,
    action: "posted",
    summary: `Posted the approved adjusting entry: ${row.memo}`,
    reason: `${row.reason} (proposed by ${row.proposedByName}, approved by ${row.decidedByName ?? "an approver"})`,
    ledgerDates: [row.date],
    after: journal ? journalSnapshot(journal.entry, journal.lines) : undefined,
  });
  return entryId;
}

/**
 * Post the closing entry for a fiscal year: every income and expense balance
 * to net assets, fund by fund. One per year; reverse it to post it again. The
 * year must not be under the books lock yet (lock the books after closing).
 */
export async function postClosingEntryPortable(
  ctx: PortableMutationCtx,
  args: { societyId: string; fiscalYear: string; unrestrictedEquityAccountId?: string; restrictedEquityAccountId?: string; actingUserId?: string },
) {
  await requireFinancePermission(ctx, args.societyId, "financials:close", args.actingUserId);
  const [ledger, funds, year] = await Promise.all([loadLedger(ctx, args.societyId), loadFunds(ctx, args.societyId), loadYearContext(ctx, args.societyId)]);
  const range = yearRange(args.fiscalYear, year.periods, year.fiscalYearEnd);
  if (range.end >= todayDateOnly()) throw new Error("Post the closing entry after the fiscal year ends.");
  const existing = await ctx.db.query<CloseRow>("yearEndCloses")
    .withIndex("by_society_fiscal_year", (q) => q.eq("societyId", args.societyId).eq("fiscalYear", args.fiscalYear))
    .collect();
  if (existing.some((row) => row.status === "posted")) throw new Error("This year already has a closing entry. Reverse it first to close the year again.");
  await assertBooksOpen(ctx, args.societyId, [range.end], "closed");
  const equity = equityAccountsOf(ledger.accountRows);
  const unrestrictedEquityAccountId = args.unrestrictedEquityAccountId ?? equity.unrestrictedEquityAccountId;
  const restrictedEquityAccountId = args.restrictedEquityAccountId ?? equity.restrictedEquityAccountId;
  if (!unrestrictedEquityAccountId) throw new Error("Add a net assets (equity) account to the chart of accounts first.");
  for (const accountId of [unrestrictedEquityAccountId, restrictedEquityAccountId]) {
    if (!accountId) continue;
    const account = await getOwned<AccountRow>(ctx, "financialAccounts", accountId, args.societyId);
    if (String(account.accountType).toLowerCase() !== "equity") throw new Error("Surplus and deficit go to a net assets (equity) account.");
  }
  const plan = closingPlan(ledger, range, { unrestrictedEquityAccountId, restrictedEquityAccountId }, funds);
  if (!plan.lines.length) throw new Error("There is no income or expense in this year to close.");
  if (lineImbalance(plan.lines) !== 0) throw new Error("The closing entry doesn't balance. Check the year's entries.");
  const period = year.periods.find((candidate) => candidate.startDate <= range.end && candidate.endDate >= range.end) ?? null;
  const who = await actorOf(ctx, args.societyId);
  const now = new Date().toISOString();
  const entryId = await ctx.db.insert("journalEntries", {
    societyId: args.societyId,
    ...(period ? { fiscalPeriodId: period._id } : {}),
    fiscalYear: args.fiscalYear,
    date: range.end,
    memo: `Year-end close ${args.fiscalYear}: income and expenses to net assets`,
    source: YEAR_END_CLOSE_SOURCE,
    sourceExternalId: `year_end_close:${args.fiscalYear}`,
    status: "posted",
    basis: closingEntryBasis(ledger.basis),
    ...(who.id ? { createdByUserId: who.id } : {}),
    postedAtISO: now,
    createdAtISO: now,
    updatedAtISO: now,
  });
  for (const [index, line] of plan.lines.entries()) {
    await ctx.db.insert("journalLines", {
      societyId: args.societyId,
      journalEntryId: entryId,
      lineOrder: index,
      accountId: line.accountId,
      amountCents: line.amountCents,
      side: line.side,
      description: line.description.slice(0, 300),
      ...(line.fundRestrictionId ? { fundRestrictionId: line.fundRestrictionId } : {}),
      createdAtISO: now,
      updatedAtISO: now,
    });
  }
  const closeId = await ctx.db.insert("yearEndCloses", {
    societyId: args.societyId,
    fiscalYear: args.fiscalYear,
    periodStart: range.start,
    periodEnd: range.end,
    journalEntryId: entryId,
    status: "posted",
    netIncomeCents: plan.netIncomeCents,
    byFund: plan.byFund,
    ...(who.id ? { postedByUserId: who.id } : {}),
    postedAtISO: now,
  });
  const journal = await loadJournalForLog(ctx, entryId);
  // The closing entry is the close itself, so it isn't listed as a change after close.
  await createLedgerChangeRecorder(ctx, args.societyId)({
    recordTable: "yearEndCloses",
    recordId: closeId,
    recordLabel: `Year-end close ${args.fiscalYear}`,
    action: "posted",
    summary: `Closed ${args.fiscalYear}: ${plan.netIncomeCents >= 0 ? "surplus" : "deficit"} of $${(Math.abs(plan.netIncomeCents) / 100).toFixed(2)} to net assets`,
    ledgerDates: [],
    after: journal ? journalSnapshot(journal.entry, journal.lines) : undefined,
  });
  return { closeId, journalEntryId: entryId, netIncomeCents: plan.netIncomeCents };
}

/** Undo a year's closing entry with a reversing entry on the same date. */
export async function reverseClosingEntryPortable(
  ctx: PortableMutationCtx,
  { id, reason, actingUserId }: { id: string; reason: string; actingUserId?: string },
) {
  const close = await requireOwnedRow<CloseRow>(ctx, "yearEndCloses", id);
  const societyId = String(close.societyId);
  await requireFinancePermission(ctx, societyId, "financials:close", actingUserId);
  if (close.status !== "posted") throw new Error("This closing entry has already been reversed.");
  const why = requireReason(reason, "Say why the year is being reopened.");
  await assertBooksOpen(ctx, societyId, [close.periodEnd], "changed");
  const original = await loadJournalForLog(ctx, String(close.journalEntryId));
  if (!original) throw new Error("The closing entry is missing.");
  const who = await actorOf(ctx, societyId);
  const now = new Date().toISOString();
  const reversalId = await ctx.db.insert("journalEntries", {
    societyId,
    ...(original.entry.fiscalPeriodId ? { fiscalPeriodId: original.entry.fiscalPeriodId } : {}),
    fiscalYear: close.fiscalYear,
    date: close.periodEnd,
    memo: `Reversal of the year-end close ${close.fiscalYear}: ${why}`.slice(0, 500),
    source: YEAR_END_CLOSE_SOURCE,
    sourceExternalId: `year_end_close:${close.fiscalYear}:reversal:${id}`,
    status: "posted",
    ...(original.entry.basis ? { basis: original.entry.basis } : {}),
    reversesEntryId: close.journalEntryId,
    ...(who.id ? { createdByUserId: who.id } : {}),
    postedAtISO: now,
    createdAtISO: now,
    updatedAtISO: now,
  });
  const lines = reversingLines(
    [...original.lines]
      .sort((a, b) => Number(a.lineOrder ?? 0) - Number(b.lineOrder ?? 0))
      .map((line) => ({
        accountId: String(line.accountId),
        amountCents: Number(line.amountCents),
        side: String(line.side),
        description: typeof line.description === "string" ? line.description : undefined,
        fundRestrictionId: line.fundRestrictionId ? String(line.fundRestrictionId) : undefined,
      })),
  );
  for (const [index, line] of lines.entries()) {
    await ctx.db.insert("journalLines", {
      societyId,
      journalEntryId: reversalId,
      lineOrder: index,
      accountId: line.accountId,
      amountCents: line.amountCents,
      side: line.side,
      ...(line.description ? { description: `Reverse: ${String(line.description)}`.slice(0, 300) } : {}),
      ...(line.fundRestrictionId ? { fundRestrictionId: line.fundRestrictionId } : {}),
      createdAtISO: now,
      updatedAtISO: now,
    });
  }
  await ctx.db.patch(String(close.journalEntryId), { reversedByEntryId: reversalId, updatedAtISO: now });
  await ctx.db.patch(id, { status: "reversed", reversalJournalEntryId: reversalId, reversedAtISO: now, ...(who.id ? { reversedByUserId: who.id } : {}), reversalReason: why });
  await createLedgerChangeRecorder(ctx, societyId)({
    recordTable: "yearEndCloses",
    recordId: id,
    recordLabel: `Year-end close ${close.fiscalYear}`,
    action: "reversed",
    summary: `Reversed the year-end close for ${close.fiscalYear}`,
    reason: why,
    ledgerDates: [close.periodEnd],
    before: journalSnapshot(original.entry, original.lines),
  });
  return reversalId;
}

/**
 * Set an account's GIFI code and T3010 line. `null` or "" goes back to the
 * suggestion from the account's type and name.
 */
export async function setCraCodesPortable(
  ctx: PortableMutationCtx,
  args: { accountId: string; gifiCode?: string | null; t3010Line?: string | null; actingUserId?: string },
) {
  const account = await requireOwnedRow<AccountRow>(ctx, "financialAccounts", args.accountId);
  const societyId = String(account.societyId);
  await requireFinancePermission(ctx, societyId, "financials:manage", args.actingUserId);
  const patch: Record<string, string | undefined> = {};
  if (args.gifiCode !== undefined) {
    const code = String(args.gifiCode ?? "").trim();
    if (code && !isValidGifiCode(code)) throw new Error("Enter a four-digit GIFI account code from RC4088, such as 1001.");
    patch.gifiCode = code || undefined;
  }
  if (args.t3010Line !== undefined) {
    const line = String(args.t3010Line ?? "").trim();
    if (line && !isValidT3010Line(line)) throw new Error("That isn't a T3010 Schedule 6 line (T4033), such as 4500 or 4860.");
    patch.t3010Line = line || undefined;
  }
  if (!Object.keys(patch).length) return args.accountId;
  const before = { gifiCode: account.gifiCode ?? null, t3010Line: account.t3010Line ?? null };
  await ctx.db.patch(args.accountId, patch);
  const after = { gifiCode: "gifiCode" in patch ? patch.gifiCode ?? null : before.gifiCode, t3010Line: "t3010Line" in patch ? patch.t3010Line ?? null : before.t3010Line };
  const label = `${account.code ? `${account.code} ` : ""}${account.name}`;
  await createLedgerChangeRecorder(ctx, societyId)({
    recordTable: "financialAccounts",
    recordId: args.accountId,
    recordLabel: label,
    action: "edited",
    summary: `Changed the CRA codes on ${label}`,
    ledgerDates: [],
    before,
    after,
  });
  return args.accountId;
}
