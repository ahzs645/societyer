import {
  BEFORE_OPENING_FLAG,
  SUSPENSE_ACCOUNT_TEMPLATE,
  SUSPENSE_FLAG,
  findSuspenseAccount,
  journalLinesForPlanRow,
  normalizeCategory,
  openingBalanceDate,
  planTransactionBackfill,
  type BackfillAccount,
  type BackfillMapping,
  type BackfillPlanRow,
  type BackfillTransaction,
  type TransactionJournalLine,
} from "../accountingBackfill";
import { holdsFinancePermission, requireFinancePermission } from "./financeAccess";
import { createLedgerChangeRecorder, loadJournalForLog, recordLedgerChange } from "./ledgerChangeLog";
import { journalSnapshot } from "../ledgerChanges";
import { assertValid, validateCounterpartyInput, validateFiscalPeriodInput } from "../recordValidation";
import { citedDocumentsForReader, requireCitableDocument } from "./documents";
/**
 * PORTABLE FUNCTIONS: the accounting domain (chart of accounts, fiscal periods,
 * counterparties, fund restrictions, account mappings, journal entries, trial
 * balance, general ledger, CSV exports, board/auditor package) plus the
 * role-gated write surface (seeding, period close/reopen, upserts, posting
 * transaction candidates, backfills, opening balances, and reconciliation runs).
 *
 * Each handler reads/writes exclusively through the portable `ctx.db` contract
 * and runs unchanged on hosted Convex, the local Dexie runtime, and the
 * convex-test oracle. Role gating goes through `requireRolePortable`, and the
 * pure money/journal helpers come from `shared/accountingCore`.
 */

import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, requireOwnedRow, principalUserId, requireRolePortable, requireSocietyMembership } from "./access";
import { validateBalancedJournalLines } from "../accountingCore";
import { accountParentError } from "../accountHierarchy";
import { requirePermissionPortable } from "./permissions";
import { assertBooksOpen, booksAccountingBasis, booksCloseDate, booksSettingsRow } from "./booksLock";
import { cashLedgerAccounts } from "./bankAccounts";
import { assertNativePayrollBankAccountPatch, assertNativePayrollBankPatch } from "./payrollPaymentGuard";
import {
  ACCOUNTING_BASES,
  BOOKS_REPORT_KINDS,
  REPORT_FREQUENCIES,
  buildBooksReport,
  buildChartRegister,
  chartRegisterRows,
  buildGeneralLedgerReport,
  buildJournalRegister,
  buildReportPeriods,
  closedBooksError,
  defaultReportCurrency,
  entryCountsForBasis,
  fiscalYearStartMonth,
  isIsoDate,
  isJournalBasis,
  reportDrillLines,
  validateLineFilter,
  type AccountingBasis,
  type BooksAccount,
  type BooksEntry,
  type BooksLine,
  type BooksReportKind,
  type ReportFrequency,
  type ReportLineFilter,
} from "../booksReports";
import { accountSection, type HierarchyAccount } from "../accountHierarchy";
import { SYSTEM_ACCOUNT_SUBTYPES, isSubtypeForType, systemAccountReason } from "../accountSubtypes";
import { addDaysToDateOnly, todayDateOnly } from "../dateOnly";
import { RESTRICTED_FUND_CLASSES } from "../fundStatements";
import { claimsItc, loadSalesTaxSettings } from "./salesTaxLock";
import { fiscalYearLabelForDate, fiscalYearSelection, inFiscalYear, type FiscalPeriodLike, type FiscalYearSelection } from "../fiscalYearWindow";
import { computeCloseReadiness } from "./reconciliation";
import { overrideNote, readinessWarnings } from "../closeReadiness";
import { partialMonths, reportBoundaries, rollupAccountTotals, rollupChartTotals, rollupServesFilter, type DatedLine } from "../ledgerRollup";
import { statementServed, storedStatement } from "../storedReports";
import { storedLedgerFor } from "./storedReports";
import { balanceRows, datedPostedLines, readyGeneration } from "./ledgerRollup";
import { takeInIndexOrder } from "./indexOrder";
import { journalEntryLabel } from "../journalNumbers";
import { NUMBER_CHANGE_REFUSED } from "./journalNumbering";

const ACCOUNT_TYPES = ["Asset", "Liability", "Equity", "Income", "Expense"] as const;
const NORMAL_BALANCES = ["debit", "credit"] as const;
const JOURNAL_STATUSES = ["draft", "posted", "void"] as const;
const FISCAL_PERIOD_STATUSES = ["open", "closed", "archived"] as const;
const COUNTERPARTY_KINDS = ["vendor", "customer", "funder", "member", "employee", "government", "other"] as const;
const FUND_RESTRICTION_STATUSES = ["active", "released", "archived"] as const;
const ACCOUNT_MAPPING_STATUSES = ["active", "inactive", "needs_review"] as const;
const RECONCILIATION_STATUSES = ["draft", "ready", "reconciled", "reopened"] as const;

const SOCIETYER_CONNECTION_PROVIDER = "societyer";

const SOCIETY_COA_TEMPLATE = [
  { code: "1000", name: "Cash and bank", accountType: "Asset", subtype: "cash", normalBalance: "debit" },
  { code: "1100", name: "Accounts receivable", accountType: "Asset", subtype: "receivable", normalBalance: "debit" },
  // GST/HST paid on purchases, claimed back as input tax credits (shared/salesTax; RC4022).
  { code: "1160", name: "GST/HST paid on purchases (ITCs)", accountType: "Asset", subtype: "sales_tax_itc_receivable", normalBalance: "debit" },
  { code: "1200", name: "Prepaid expenses", accountType: "Asset", subtype: "prepaid", normalBalance: "debit" },
  { code: "1500", name: "Capital assets", accountType: "Asset", subtype: "fixed_asset", normalBalance: "debit" },
  { code: "2000", name: "Accounts payable", accountType: "Liability", subtype: "payable", normalBalance: "credit" },
  { code: "2100", name: "Deferred revenue", accountType: "Liability", subtype: "deferred_revenue", normalBalance: "credit" },
  { code: "2200", name: "Restricted funds payable", accountType: "Liability", subtype: "restricted_fund", normalBalance: "credit" },
  // Sales tax collected on invoices (shared/functions/invoiceLedger.ts creates it on first use otherwise).
  { code: "2300", name: "GST/HST payable", accountType: "Liability", subtype: "sales_tax_payable", normalBalance: "credit" },
  { code: "3000", name: "Unrestricted net assets", accountType: "Equity", subtype: "net_assets", normalBalance: "credit" },
  { code: "3100", name: "Restricted net assets", accountType: "Equity", subtype: "restricted_net_assets", normalBalance: "credit" },
  { code: "4000", name: "Donations and fundraising", accountType: "Income", subtype: "donations", normalBalance: "credit" },
  { code: "4100", name: "Grant revenue", accountType: "Income", subtype: "grants", normalBalance: "credit" },
  { code: "4200", name: "Membership dues", accountType: "Income", subtype: "dues", normalBalance: "credit" },
  { code: "4300", name: "Program fees", accountType: "Income", subtype: "program_revenue", normalBalance: "credit" },
  { code: "5000", name: "Program supplies", accountType: "Expense", subtype: "program", normalBalance: "debit" },
  { code: "5100", name: "Wages and benefits", accountType: "Expense", subtype: "payroll", normalBalance: "debit" },
  { code: "5200", name: "Facilities and utilities", accountType: "Expense", subtype: "facilities", normalBalance: "debit" },
  { code: "5300", name: "Insurance", accountType: "Expense", subtype: "insurance", normalBalance: "debit" },
  { code: "5400", name: "Professional fees", accountType: "Expense", subtype: "professional_fees", normalBalance: "debit" },
] as const;

function requireOption(value: string, allowed: readonly string[], label: string) {
  if (!allowed.includes(value)) throw new Error(`${label} must be one of: ${allowed.join(", ")}.`);
}

function validateJournalLines(lines: Array<{ amountCents: number; side: string }>) {
  validateBalancedJournalLines(lines);
}

function signedAmountFromDebitCredit(debitCents?: number, creditCents?: number) {
  if (typeof debitCents === "number" && debitCents > 0) return -debitCents;
  if (typeof creditCents === "number" && creditCents > 0) return creditCents;
  return 0;
}

/** Journal sources edited and voided on the Journal entries page; every other source is changed where it came from. */
const EDITABLE_JOURNAL_SOURCES: readonly string[] = ["manual", "adjustment"];

/** Refuses a posting dated inside a closed or archived fiscal period (bills post through this too). */
export async function assertPeriodOpen(ctx: any, args: { societyId: string; fiscalPeriodId?: string; date: string; allowClosed?: boolean }) {
  if (args.allowClosed) return null;
  let period: any = null;
  if (args.fiscalPeriodId) {
    period = await getOwned(ctx, "accountingFiscalPeriods", args.fiscalPeriodId, args.societyId);
  } else {
    const periods = await ctx.db
      .query("accountingFiscalPeriods")
      .withIndex("by_society", (q: any) => q.eq("societyId", args.societyId))
      .collect();
    period = periods.find((row: any) => row.startDate <= args.date && row.endDate >= args.date) ?? null;
  }
  if (period && period.status !== "open") {
    throw new Error(`Fiscal period ${period.periodLabel} is ${period.status}; reopen it or post an approved adjustment.`);
  }
  return period;
}

function csvEscape(value: unknown) {
  let text = String(value ?? "");
  // Formula-injection guard: a spreadsheet treats a cell starting with = + - @
  // (or tab/CR) as a formula, so a crafted memo / line description / account
  // name in an exported accounting CSV could execute when the treasurer opens it
  // in Excel/Sheets. Prefix a zero-width non-joiner so it renders as text.
  // Scoped to string cells so numeric columns (amount_cents) stay numeric.
  // Mirrors src/lib/csv.ts sanitizeCsvCell, which shared/ cannot import.
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) {
    text = String.fromCharCode(0x200c) + text;
  }
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvRows(rows: unknown[][]) {
  return rows.map((row) => row.map(csvEscape).join(",")).join("\n");
}

/** The fiscal-period records and the organization's year end, which together say where each fiscal year starts and ends. */
async function fiscalYearContext(ctx: PortableQueryCtx, societyId: string): Promise<{ periods: FiscalPeriodLike[]; fiscalYearEnd: string | null }> {
  const [periods, society] = await Promise.all([
    ctx.db.query("accountingFiscalPeriods").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(500),
    ctx.db.get(societyId),
  ]);
  return {
    periods: periods.map((row) => ({ fiscalYear: row.fiscalYear as string | undefined, startDate: String(row.startDate), endDate: String(row.endDate) })),
    fiscalYearEnd: typeof society?.fiscalYearEnd === "string" ? society.fiscalYearEnd : null,
  };
}

/** Entries are picked for a fiscal year by date (shared/fiscalYearWindow.ts); null selects every year. */
export async function fiscalYearSelectionFor(ctx: PortableQueryCtx, societyId: string, fiscalYear?: string): Promise<FiscalYearSelection | null> {
  if (!String(fiscalYear ?? "").trim()) return null;
  const { periods, fiscalYearEnd } = await fiscalYearContext(ctx, societyId);
  return fiscalYearSelection(fiscalYear, periods, fiscalYearEnd);
}

/** The fiscal-year label stored on an entry: always derived from its date, never typed. */
export async function fiscalYearLabelFor(ctx: PortableQueryCtx, societyId: string, date: string): Promise<string | undefined> {
  const { periods, fiscalYearEnd } = await fiscalYearContext(ctx, societyId);
  return fiscalYearLabelForDate(date, periods, fiscalYearEnd);
}

// The trial balance, legacy ledger and fund balances read the books' basis
// (Books settings), so an invoice or bill counts once: accrual-only and
// cash-only entries never both land in one total. A fiscal year picks entries
// by date, not by their stored label.
/**
 * The posted ledger for the trial balance, the legacy general ledger and the
 * auditor package, read once: posted entries (without the stored bank-row
 * copy, `rawJson`), their lines and the accounts. `counted` holds the entries
 * in the fiscal year (if any) on the books' basis.
 */
async function loadPostedLedger(ctx: PortableQueryCtx, societyId: string, fiscalYear?: string, accountId?: string) {
  const selection = await fiscalYearSelectionFor(ctx, societyId, fiscalYear);
  const [accounts, entries, lines, basis] = await Promise.all([
    ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("journalEntries").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "posted")).omitFields("rawJson").collect(),
    accountId
      ? ctx.db.query("journalLines").withIndex("by_account", (q) => q.eq("accountId", accountId)).omitFields("rawJson").collect()
      : ctx.db.query("journalLines").withIndex("by_society", (q) => q.eq("societyId", societyId)).omitFields("rawJson").collect(),
    booksAccountingBasis(ctx, societyId),
  ]);
  const counted = new Map(entries.filter((entry) => inFiscalYear(entry, selection) && entryCountsForBasis({ basis: entry.basis, source: entry.source }, basis)).map((entry) => [String(entry._id), entry]));
  const accountById = new Map(accounts.map((account) => [String(account._id), account]));
  return { selection, entries, lines, counted, accountById };
}
type PostedLedger = Awaited<ReturnType<typeof loadPostedLedger>>;

function trialBalanceOf({ lines, counted, accountById }: PostedLedger) {
  const totals = new Map<string, { debitCents: number; creditCents: number }>();
  for (const line of lines) {
    if (!counted.has(String(line.journalEntryId))) continue;
    const current = totals.get(String(line.accountId)) ?? { debitCents: 0, creditCents: 0 };
    if (line.side === "debit") current.debitCents += line.amountCents;
    if (line.side === "credit") current.creditCents += line.amountCents;
    totals.set(String(line.accountId), current);
  }
  return Array.from(totals.entries())
    .map(([accountId, total]) => ({
      account: (accountById.get(accountId) as any) ?? null,
      ...total,
      balanceCents: total.debitCents - total.creditCents,
    }))
    .sort((a, b) => String(a.account?.code ?? "").localeCompare(String(b.account?.code ?? "")));
}

function generalLedgerOf({ lines, counted, accountById }: PostedLedger) {
  return lines
    .filter((line) => counted.has(String(line.journalEntryId)))
    .map((line): PortableDoc & { entry: PortableDoc; account: any } => ({
      ...line,
      entry: counted.get(String(line.journalEntryId)) as PortableDoc,
      account: (accountById.get(String(line.accountId)) as any) ?? null,
    }))
    .sort((a: any, b: any) => `${a.entry.date}:${a.account?.code ?? ""}:${a.lineOrder}`.localeCompare(`${b.entry.date}:${b.account?.code ?? ""}:${b.lineOrder}`));
}

async function buildTrialBalance(ctx: any, societyId: string, fiscalYear?: string): Promise<any[]> {
  const stored = await storedTotals(ctx, societyId, fiscalYear, "account");
  if (stored) {
    const accounts = await ctx.db.query("financialAccounts").withIndex("by_society", (q: any) => q.eq("societyId", societyId)).collect();
    const accountById = new Map(accounts.map((account: any) => [String(account._id), account]));
    return Array.from(stored.entries())
      .map(([accountId, total]) => ({ account: (accountById.get(accountId) as any) ?? null, ...total, balanceCents: total.debitCents - total.creditCents }))
      .sort((a, b) => String(a.account?.code ?? "").localeCompare(String(b.account?.code ?? "")));
  }
  return trialBalanceOf(await loadPostedLedger(ctx, societyId, fiscalYear));
}

/**
 * Totals by account or fund from the stored monthly balances, when the
 * workspace's are built and checked (shared/functions/ledgerRollup.ts), the
 * fiscal year (if any) has dates, and the edge months' lines fit one read;
 * otherwise null and the caller reads every line as before.
 */
async function storedTotals(ctx: PortableQueryCtx, societyId: string, fiscalYear: string | undefined, key: "account" | "fund") {
  const generation = await readyGeneration(ctx, societyId);
  if (generation === null) return null;
  const selection = await fiscalYearSelectionFor(ctx, societyId, fiscalYear);
  if (selection && !selection.window) return null;
  const window = selection?.window ? { startDate: selection.window.startDate, endDate: selection.window.endDate } : null;
  const [rows, basis, partialLines] = await Promise.all([
    balanceRows(ctx, societyId, generation),
    booksAccountingBasis(ctx, societyId),
    window ? edgeMonthLines(ctx, societyId, [window.startDate, addDaysToDateOnly(window.endDate, 1) ?? window.endDate]) : Promise.resolve([]),
  ]);
  return rollupAccountTotals(rows, partialLines as DatedLine[], basis, window, key);
}

/** Posted lines of the months a report's edges cut through (by the lines' copy of their entry's date). */
async function edgeMonthLines(ctx: PortableQueryCtx, societyId: string, boundaries: readonly string[]) {
  const months = partialMonths(boundaries);
  const chunks = await Promise.all(months.map((month) => datedPostedLines(ctx, societyId, `${month}-01`, `${month}-31`)));
  return chunks.flat();
}

async function buildGeneralLedger(ctx: any, societyId: string, fiscalYear?: string, accountId?: string): Promise<any[]> {
  return generalLedgerOf(await loadPostedLedger(ctx, societyId, fiscalYear, accountId));
}

export async function chartAccountsPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const accounts = await ctx.db
    .query("financialAccounts")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
  return accounts.sort((a, b) => String(a.code ?? "").localeCompare(String(b.code ?? "")) || a.name.localeCompare(b.name));
}

export async function fiscalPeriodsPortable(
  ctx: PortableQueryCtx,
  { societyId, fiscalYear }: { societyId: string; fiscalYear?: string },
) {
  await requireSocietyMembership(ctx, societyId);
  const rows = await ctx.db
    .query("accountingFiscalPeriods")
    .withIndex("by_society_fiscal_year", (q) =>
      fiscalYear ? q.eq("societyId", societyId).eq("fiscalYear", fiscalYear) : q.eq("societyId", societyId),
    )
    .collect();
  return rows.sort((a, b) => a.startDate.localeCompare(b.startDate));
}

export async function counterpartiesPortable(
  ctx: PortableQueryCtx,
  { societyId, kind }: { societyId: string; kind?: string },
) {
  await requireSocietyMembership(ctx, societyId);
  const rows = await (kind
    ? ctx.db
        .query("accountingCounterparties")
        .withIndex("by_society_kind", (q) => q.eq("societyId", societyId).eq("kind", kind))
        .collect()
    : ctx.db
        .query("accountingCounterparties")
        .withIndex("by_society", (q) => q.eq("societyId", societyId))
        .collect());
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

export async function fundRestrictionsPortable(
  ctx: PortableQueryCtx,
  { societyId, status }: { societyId: string; status?: string },
) {
  await requireSocietyMembership(ctx, societyId);
  const rows = await (status
    ? ctx.db
        .query("fundRestrictions")
        .withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", status))
        .collect()
    : ctx.db
        .query("fundRestrictions")
        .withIndex("by_society", (q) => q.eq("societyId", societyId))
        .collect());
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

export async function restrictedFundBalancesPortable(
  ctx: PortableQueryCtx,
  { societyId, fiscalYear }: { societyId: string; fiscalYear?: string },
) {
  await requireSocietyMembership(ctx, societyId);
  const stored = await storedTotals(ctx, societyId, fiscalYear, "fund");
  if (stored) {
    const restrictions = await ctx.db.query("fundRestrictions").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
    return restrictions
      .map((restriction) => {
        const total = stored.get(String(restriction._id)) ?? { debitCents: 0, creditCents: 0 };
        return { ...restriction, debitCents: total.debitCents, creditCents: total.creditCents, balanceCents: total.debitCents - total.creditCents };
      })
      .sort((a: any, b: any) => String(a.name).localeCompare(String(b.name)));
  }
  const selection = await fiscalYearSelectionFor(ctx, societyId, fiscalYear);
  const [restrictions, entries, lines, basis] = await Promise.all([
    ctx.db.query("fundRestrictions").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("journalEntries").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "posted")).collect(),
    ctx.db.query("journalLines").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    booksAccountingBasis(ctx, societyId),
  ]);
  const entryIds = new Set(
    entries
      .filter((entry) => inFiscalYear(entry, selection) && entryCountsForBasis({ basis: entry.basis, source: entry.source }, basis))
      .map((entry) => String(entry._id)),
  );
  const totals = new Map<string, { debitCents: number; creditCents: number }>();
  for (const line of lines) {
    if (!line.fundRestrictionId || !entryIds.has(String(line.journalEntryId))) continue;
    const key = String(line.fundRestrictionId);
    const current = totals.get(key) ?? { debitCents: 0, creditCents: 0 };
    if (line.side === "debit") current.debitCents += line.amountCents;
    if (line.side === "credit") current.creditCents += line.amountCents;
    totals.set(key, current);
  }
  return restrictions
    .map((restriction) => {
      const total = totals.get(String(restriction._id)) ?? { debitCents: 0, creditCents: 0 };
      return {
        ...restriction,
        debitCents: total.debitCents,
        creditCents: total.creditCents,
        balanceCents: total.debitCents - total.creditCents,
      };
    })
    .sort((a: any, b: any) => String(a.name).localeCompare(String(b.name)));
}

export async function accountMappingsPortable(
  ctx: PortableQueryCtx,
  { societyId, provider, status }: { societyId: string; provider?: string; status?: string },
) {
  await requireSocietyMembership(ctx, societyId);
  const rows = await (provider
    ? ctx.db
        .query("accountingAccountMappings")
        .withIndex("by_society_provider", (q) => q.eq("societyId", societyId).eq("provider", provider))
        .collect()
    : status
      ? ctx.db
          .query("accountingAccountMappings")
          .withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", status))
          .collect()
      : ctx.db
          .query("accountingAccountMappings")
          .withIndex("by_society", (q) => q.eq("societyId", societyId))
          .collect());
  return rows.sort((a, b) => `${a.provider}:${a.externalAccountName}`.localeCompare(`${b.provider}:${b.externalAccountName}`));
}

export async function journalEntriesPortable(
  ctx: PortableQueryCtx,
  { societyId, status, limit }: { societyId: string; status?: string; limit?: number },
) {
  await requireSocietyMembership(ctx, societyId);
  // The newest entries (of a status, if given) by date: one bounded index read,
  // without the stored bank-row copy (`rawJson`).
  const entries = await (status
    ? takeInIndexOrder(ctx, () => ctx.db.query("journalEntries").withIndex("by_society_status_date", (q) => q.eq("societyId", societyId).eq("status", status)).omitFields("rawJson"), ["date"], "desc", limit ?? 100)
    : ctx.db
        .query("journalEntries")
        .withIndex("by_society_date", (q) => q.eq("societyId", societyId))
        .order("desc")
        .omitFields("rawJson")
        .take(limit ?? 100));
  const sorted = entries.sort((a, b) => b.date.localeCompare(a.date)).slice(0, limit ?? 100);
  const lines = await Promise.all(
    sorted.map((entry) =>
      ctx.db
        .query("journalLines")
        .withIndex("by_entry", (q) => q.eq("journalEntryId", entry._id))
        .omitFields("rawJson")
        .collect(),
    ),
  );
  return sorted.map((entry, index) => ({
    ...entry,
    lines: lines[index].sort((a, b) => a.lineOrder - b.lineOrder),
  }));
}

export async function journalEntryPortable(ctx: PortableQueryCtx, { id }: { id: string }) {
  const { rawJson: _rawJson, ...entry } = await requireOwnedRow(ctx, "journalEntries", id);
  void _rawJson;
  const lines = await ctx.db
    .query("journalLines")
    .withIndex("by_entry", (q) => q.eq("journalEntryId", id))
    .omitFields("rawJson")
    .collect();
  // Who created and who posted it, by name, for the entry's facts.
  const nameOf = async (userId: unknown) => {
    if (!userId) return null;
    const user = await ctx.db.get(String(userId), "users");
    return user ? String(user.displayName ?? user.name ?? "").trim() || null : null;
  };
  const [createdByName, postedByName] = await Promise.all([nameOf(entry.createdByUserId), nameOf(entry.postedByUserId)]);
  return { ...entry, createdByName, postedByName, lines: lines.sort((a, b) => a.lineOrder - b.lineOrder) };
}

/**
 * Set the documents that support a journal entry (its attachments). Any
 * entry can carry support, including one posted from a bank row or dated in
 * closed books: attaching changes no amount, date or account, so the books
 * lock doesn't apply. The change is logged.
 */
/** The documents an existing entry and its lines cite (a bounded read), for telling new citations from kept ones. */
async function journalCitedDocumentIds(ctx: PortableQueryCtx, societyId: string, entryId: string | undefined) {
  const ids = new Set<string>();
  if (!entryId) return ids;
  const entry = await ctx.db.get(entryId, "journalEntries");
  if (!entry || String(entry.societyId) !== societyId) return ids;
  for (const id of (entry.sourceDocumentIds as string[] | undefined) ?? []) ids.add(String(id));
  const lines = await ctx.db.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", entryId)).take(2500);
  for (const line of lines) for (const id of (line.documentIds as string[] | undefined) ?? []) ids.add(String(id));
  return ids;
}

export async function setJournalEntryAttachmentsPortable(
  ctx: PortableMutationCtx,
  args: { id: string; sourceDocumentIds: string[]; actingUserId?: string },
) {
  const entry = await requireOwnedRow(ctx, "journalEntries", args.id);
  const societyId = String(entry.societyId);
  await requireFinancePermission(ctx, societyId, "financials:write", args.actingUserId);
  const ids = [...new Set(args.sourceDocumentIds.map(String))];
  if (ids.length > 50) throw new Error("Attach at most 50 documents to one entry.");
  const before = (entry.sourceDocumentIds ?? []).map(String);
  // An attachment is a citation finance seats open documents through: a new one must be a document this person may open.
  await Promise.all(ids.map((documentId) => before.includes(documentId) ? getOwned(ctx, "documents", documentId, societyId) : requireCitableDocument(ctx, documentId, societyId)));
  if (before.length === ids.length && before.every((id, index) => id === ids[index])) return args.id;
  await ctx.db.patch(args.id, { sourceDocumentIds: ids.length ? ids : undefined, updatedAtISO: new Date().toISOString() });
  const added = ids.filter((id) => !before.includes(id)).length;
  const removed = before.filter((id) => !ids.includes(id)).length;
  await recordLedgerChange(ctx, societyId, {
    recordTable: "journalEntries",
    recordId: args.id,
    recordLabel: journalLabel(entry),
    action: "edited",
    summary: `${added ? `Attached ${added} ${added === 1 ? "document" : "documents"}` : ""}${added && removed ? " and " : ""}${removed ? `${added ? "removed" : "Removed"} ${removed} ${removed === 1 ? "attachment" : "attachments"}` : ""} on ${journalLabel(entry)}`,
    // The entry's date, so a change to a locked or closed period shows as one in the log.
    ledgerDates: [String(entry.date)],
    before: { sourceDocumentIds: before },
    after: { sourceDocumentIds: ids },
  });
  return args.id;
}

/**
 * Tags on manual journal lines: each must be a live tag of this workspace,
 * and a line carries at most one tag from each group (the same rule as bank
 * transaction lines, so the reports' tag filter reads both alike).
 */
async function assertJournalLineTags(ctx: PortableQueryCtx, societyId: string, lines: Array<{ tagIds?: string[] }>) {
  const ids = [...new Set(lines.flatMap((line) => line.tagIds ?? []).map(String))];
  if (!ids.length) return;
  if (ids.length > 200) throw new Error("Too many tags on this entry.");
  const tags = new Map((await Promise.all(ids.map((tagId) => getOwned(ctx, "financeTags", tagId, societyId)))).map((tag) => [String(tag._id), tag]));
  for (const line of lines) {
    const groups = new Set<string>();
    for (const tagId of line.tagIds ?? []) {
      const group = String(tags.get(String(tagId))?.groupId ?? "");
      if (groups.has(group)) throw new Error("A line can carry one tag from each tag group.");
      groups.add(group);
    }
  }
}

export async function trialBalancePortable(
  ctx: PortableQueryCtx,
  { societyId, fiscalYear }: { societyId: string; fiscalYear?: string },
) {
  await requireSocietyMembership(ctx, societyId);
  return buildTrialBalance(ctx, societyId, fiscalYear);
}

export async function generalLedgerPortable(
  ctx: PortableQueryCtx,
  { societyId, fiscalYear, accountId }: { societyId: string; fiscalYear?: string; accountId?: string },
) {
  await requireSocietyMembership(ctx, societyId);
  if (accountId) await getOwned(ctx, "financialAccounts", accountId, societyId);
  return buildGeneralLedger(ctx, societyId, fiscalYear, accountId);
}

export async function exportCsvPortable(
  ctx: PortableQueryCtx,
  { societyId, kind, fiscalYear }: { societyId: string; kind: string; fiscalYear?: string },
) {
  // Exporting the books is its own finance permission (Directors, Treasurers, Bookkeepers, Accountants, Admins).
  await requirePermissionPortable(ctx, societyId, "financials:export");
  await requirePermissionPortable(ctx, societyId, "financials:read");
  if (kind === "chart_of_accounts") {
    const accounts = await ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
    const rows = [["code", "name", "type", "subtype", "currency", "normal_balance", "external_id", "parent_code"]];
    const parentCode = new Map(accounts.map((account) => [String(account._id), account.code ?? account.name]));
    for (const account of accounts.sort((a, b) => String(a.code ?? "").localeCompare(String(b.code ?? "")))) {
      rows.push([account.code ?? "", account.name, account.accountType, account.subtype ?? "", account.currency, account.normalBalance ?? "", account.externalId, account.parentAccountId ? parentCode.get(String(account.parentAccountId)) ?? "" : ""]);
    }
    return { filename: "chart-of-accounts.csv", contentType: "text/csv", csv: csvRows(rows) };
  }
  if (kind === "trial_balance") {
    const rows = [["account_code", "account_name", "debit_cents", "credit_cents", "balance_cents"]];
    const trial = await buildTrialBalance(ctx, societyId, fiscalYear);
    for (const row of trial) rows.push([row.account?.code ?? "", row.account?.name ?? "", row.debitCents, row.creditCents, row.balanceCents]);
    return { filename: "trial-balance.csv", contentType: "text/csv", csv: csvRows(rows) };
  }
  if (kind === "journal_entries" || kind === "general_ledger") {
    const rows = [["entry_date", "entry_number", "reference", "memo", "status", "source", "account_code", "account_name", "side", "amount_cents", "line_description"]];
    const ledger = await buildGeneralLedger(ctx, societyId, fiscalYear);
    for (const line of ledger) {
      rows.push([
        line.entry.date,
        line.entry.entryNumber ?? "",
        line.entry.reference ?? "",
        line.entry.memo,
        line.entry.status,
        line.entry.source,
        line.account?.code ?? "",
        line.account?.name ?? "",
        line.side,
        line.amountCents,
        line.description ?? "",
      ]);
    }
    return { filename: kind === "journal_entries" ? "journal-entries.csv" : "general-ledger.csv", contentType: "text/csv", csv: csvRows(rows) };
  }
  throw new Error("Unsupported accounting CSV export kind.");
}

export async function boardAuditorPackagePortable(
  ctx: PortableQueryCtx,
  { societyId, fiscalYear, packageKind }: { societyId: string; fiscalYear?: string; packageKind?: string },
) {
  // Exporting the books is its own finance permission (Directors, Treasurers, Bookkeepers, Accountants, Admins).
  await requirePermissionPortable(ctx, societyId, "financials:export");
  await requirePermissionPortable(ctx, societyId, "financials:read");
  // The ledger is read once: the trial balance and the general ledger both
  // come from it, and the cited documents are checked against the reader's
  // access worked out once (documents.ts citedDocumentsForReader), not about
  // eight reads per document.
  const [society, posted, restrictions, reconciliations, statements] = await Promise.all([
    ctx.db.get(societyId),
    loadPostedLedger(ctx, societyId, fiscalYear),
    ctx.db.query("fundRestrictions").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("reconciliationRuns").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("reconciliationPeriods").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(2000),
  ]);
  if (!society) throw new Error("Society not found.");
  const { selection } = posted;
  const trial = trialBalanceOf(posted);
  const ledger = generalLedgerOf(posted);
  const includedEntries = posted.entries.filter((entry) => inFiscalYear(entry, selection));
  const documentIds = new Set<string>();
  for (const entry of includedEntries) for (const id of entry.sourceDocumentIds ?? []) documentIds.add(String(id));
  for (const line of ledger) for (const id of line.documentIds ?? []) documentIds.add(String(id));
  for (const restriction of restrictions) for (const id of restriction.sourceDocumentIds ?? []) documentIds.add(String(id));
  for (const run of reconciliations) for (const id of run.sourceDocumentIds ?? []) documentIds.add(String(id));
  const cited = await citedDocumentsForReader(ctx, societyId, [...documentIds]);
  const documents = cited.documents;
  const attachments = documents
    .filter(Boolean)
    .map((document: any) => ({
      documentId: document._id,
      title: document.title,
      category: document.category,
      fileName: document.fileName,
      storageId: document.storageId ? String(document.storageId) : undefined,
      url: document.url,
    }));
  const trialRows = [["account_code", "account_name", "debit_cents", "credit_cents", "balance_cents"]];
  for (const row of trial) trialRows.push([row.account?.code ?? "", row.account?.name ?? "", row.debitCents, row.creditCents, row.balanceCents]);
  const ledgerRows = [["entry_date", "entry_number", "memo", "account_code", "account_name", "side", "amount_cents", "line_description", "document_ids"]];
  for (const line of ledger) {
    ledgerRows.push([line.entry.date, line.entry.entryNumber ?? "", line.entry.memo, line.account?.code ?? "", line.account?.name ?? "", line.side, line.amountCents, line.description ?? "", (line.documentIds ?? []).join(";")]);
  }
  // Statement reconciliations (the Bank reconciliation page) and the earlier ledger reconciliation runs.
  const reconciliationRows = [["statement_date", "account_id", "statement_balance_cents", "book_balance_cents", "status", "kind", "start_date", "adjusted_bank_balance_cents", "outstanding_items", "completed_by"]];
  for (const statement of statements.filter((row) => inFiscalYear({ date: row.endDate }, selection)).sort((a, b) => String(a.endDate).localeCompare(String(b.endDate)))) {
    const report = statement.report && typeof statement.report === "object" ? statement.report : null;
    reconciliationRows.push([
      statement.endDate,
      String(statement.accountId),
      statement.endingBalanceCents,
      report?.bookBalanceCents ?? "",
      statement.status,
      "statement",
      statement.startDate,
      report?.adjustedBankBalanceCents ?? "",
      report?.outstandingCount ?? "",
      statement.completedByName ?? "",
    ]);
  }
  for (const run of reconciliations.filter((row) => inFiscalYear({ date: row.statementDate }, selection))) {
    reconciliationRows.push([run.statementDate, String(run.financialAccountId), run.statementBalanceCents, run.bookBalanceCents ?? "", run.status, "ledger", "", "", "", ""]);
  }
  const manifest = {
    packageVersion: 1,
    packageKind: packageKind ?? "board_auditor",
    societyId,
    societyName: society.name,
    fiscalYear: fiscalYear ?? null,
    fiscalYearStartDate: selection?.window?.startDate ?? null,
    fiscalYearEndDate: selection?.window?.endDate ?? null,
    generatedAtISO: new Date().toISOString(),
    files: ["manifest.json", "trial-balance.csv", "general-ledger.csv", "reconciliations.csv", "attachments.json"],
    attachmentCount: attachments.length,
    // Set when more documents are cited than one package reads; the rest are not listed.
    ...(cited.truncated ? { attachmentsTruncated: true } : {}),
  };
  return {
    filename: `societyer-${packageKind ?? "board-auditor"}-${fiscalYear ?? "all"}-package.zip`,
    contentType: "application/zip",
    files: [
      { path: "manifest.json", content: JSON.stringify(manifest, null, 2) },
      { path: "trial-balance.csv", content: csvRows(trialRows) },
      { path: "general-ledger.csv", content: csvRows(ledgerRows) },
      { path: "reconciliations.csv", content: csvRows(reconciliationRows) },
      { path: "attachments.json", content: JSON.stringify(attachments, null, 2) },
    ],
    attachments,
  };
}

export async function ensureSocietyerConnectionPortable(
  ctx: PortableMutationCtx,
  { societyId, actingUserId }: { societyId: string; actingUserId?: string },
) {
  await requireFinancePermission(ctx, societyId, "financials:manage", actingUserId);
  await requireSocietyMembership(ctx, societyId);
  const existing = await ctx.db
    .query("financialConnections")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
  const match = existing.find((row) => row.provider === SOCIETYER_CONNECTION_PROVIDER);
  if (match) return match._id;
  return await ctx.db.insert("financialConnections", {
    societyId,
    provider: SOCIETYER_CONNECTION_PROVIDER,
    status: "connected",
    accountLabel: "Societyer internal ledger",
    syncMode: "internal",
    connectedAtISO: new Date().toISOString(),
    demo: false,
  });
}

export async function seedSocietyChartOfAccountsPortable(
  ctx: PortableMutationCtx,
  { societyId, actingUserId }: { societyId: string; actingUserId?: string },
) {
  await requireFinancePermission(ctx, societyId, "financials:manage", actingUserId);
  await requireSocietyMembership(ctx, societyId);
  const existingConnections = await ctx.db
    .query("financialConnections")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
  const connection =
    existingConnections.find((row) => row.provider === SOCIETYER_CONNECTION_PROVIDER) ??
    (await ctx.db.insert("financialConnections", {
      societyId,
      provider: SOCIETYER_CONNECTION_PROVIDER,
      status: "connected",
      accountLabel: "Societyer internal ledger",
      syncMode: "internal",
      connectedAtISO: new Date().toISOString(),
      demo: false,
    }));
  const connectionId = typeof connection === "string" ? connection : connection._id;
  const existingAccounts = await ctx.db
    .query("financialAccounts")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
  const existingCodes = new Set(existingAccounts.map((account: any) => account.code).filter(Boolean));
  let inserted = 0;
  for (const account of SOCIETY_COA_TEMPLATE) {
    if (existingCodes.has(account.code)) continue;
    await ctx.db.insert("financialAccounts", {
      societyId,
      connectionId,
      externalId: `societyer:${account.code}`,
      code: account.code,
      name: account.name,
      currency: "CAD",
      accountType: account.accountType,
      subtype: account.subtype,
      balanceCents: 0,
      isRestricted: account.code === "2200" || account.code === "3100",
      restrictedPurpose: account.code === "2200" || account.code === "3100" ? "Restricted fund accounting" : undefined,
      sourceSystem: SOCIETYER_CONNECTION_PROVIDER,
      normalBalance: account.normalBalance,
    });
    inserted += 1;
  }
  return { inserted, skipped: SOCIETY_COA_TEMPLATE.length - inserted };
}

export async function upsertFiscalPeriodPortable(
  ctx: PortableMutationCtx,
  args: {
    id?: string;
    societyId: string;
    fiscalYear: string;
    periodLabel: string;
    startDate: string;
    endDate: string;
    status: string;
    notes?: string;
    actingUserId?: string;
  },
) {
  await requireSocietyMembership(ctx, args.societyId);
  await requireFinancePermission(ctx, args.societyId, "financials:write", args.actingUserId);
  if (args.id) await getOwned(ctx, "accountingFiscalPeriods", args.id, args.societyId);
  requireOption(args.status, FISCAL_PERIOD_STATUSES, "Fiscal period status");
  const existingPeriods = await ctx.db
    .query("accountingFiscalPeriods")
    .withIndex("by_society", (q) => q.eq("societyId", args.societyId))
    .collect();
  assertValid(validateFiscalPeriodInput(args, existingPeriods as any, args.id));
  args = { ...args, fiscalYear: args.fiscalYear.trim(), periodLabel: args.periodLabel.trim() };
  const { id, actingUserId, ...payload } = args;
  const before = id ? await ctx.db.get(id, "accountingFiscalPeriods") : null;
  // Closing or reopening through the editor is still a close (financials:close).
  if ((before && before.status !== payload.status) || (!before && payload.status !== "open")) {
    await requireFinancePermission(ctx, args.societyId, "financials:close", actingUserId);
  }
  const now = new Date().toISOString();
  const periodId = id
    ? (await ctx.db.patch(id, { ...payload, updatedAtISO: now }), id)
    : await ctx.db.insert("accountingFiscalPeriods", { ...payload, createdAtISO: now, updatedAtISO: now });
  await recordLedgerChange(ctx, args.societyId, {
    recordTable: "accountingFiscalPeriods",
    recordId: periodId,
    recordLabel: payload.periodLabel,
    action: before ? "edited" : "created",
    summary: `${before ? "Edited" : "Added"} fiscal period ${payload.periodLabel}`,
    ledgerDates: [payload.startDate, payload.endDate, before?.startDate, before?.endDate],
    before,
    after: await ctx.db.get(periodId, "accountingFiscalPeriods"),
  });
  return periodId;
}

/**
 * Close a fiscal period. With `lockBooks`, the books close date also moves to
 * the period end (never backwards), turning the soft period close, which still
 * accepts approved adjustments, into a hard lock.
 */
export async function closeFiscalPeriodPortable(
  ctx: PortableMutationCtx,
  { id, lockBooks, overrideReason, actingUserId }: { id: string; lockBooks?: boolean; overrideReason?: string; actingUserId?: string },
) {
  const period = await requireOwnedRow(ctx, "accountingFiscalPeriods", id);
  const societyId = String(period.societyId);
  await requireFinancePermission(ctx, societyId, "financials:close", actingUserId);
  // Same rule as Books settings: the books can't be locked through a date that hasn't happened yet.
  if (lockBooks && String(period.endDate) > todayDateOnly()) {
    throw new Error(`${period.periodLabel} hasn't ended yet, so the books can't be locked through ${period.endDate}. Close it without locking the books, or lock them once it ends.`);
  }
  // Readiness: unreconciled accounts, uncategorized bank lines and drafts in the period.
  // Closing past them is allowed with a reason, kept in the books change log.
  const readiness = await computeCloseReadiness(ctx, societyId, String(period.startDate), String(period.endDate));
  const reason = String(overrideReason ?? "").trim();
  if (readiness.warningCount > 0 && reason.length < 3) {
    throw new Error(`${period.periodLabel} isn't ready to close: ${readiness.warningCount === 1 ? "one item needs" : `${readiness.warningCount} items need`} attention (${readinessWarnings(readiness.items).map((item) => item.label).join("; ")}). Fix them, or give a reason to close anyway.`);
  }
  const closeReason = readiness.warningCount > 0 ? overrideNote(readiness.items, reason) : undefined;
  const now = new Date().toISOString();
  const userId = await principalUserId(ctx, societyId);
  await ctx.db.patch(id, {
    status: "closed",
    closedAtISO: now,
    closedByUserId: userId,
    updatedAtISO: now,
  });
  const log = createLedgerChangeRecorder(ctx, societyId);
  await log({
    recordTable: "accountingFiscalPeriods",
    recordId: id,
    recordLabel: String(period.periodLabel),
    action: "closed",
    summary: `Closed ${period.periodLabel}`,
    reason: closeReason,
    ledgerDates: [period.startDate, period.endDate],
    before: period,
    after: await ctx.db.get(id, "accountingFiscalPeriods"),
  });
  if (lockBooks) {
    const settings = await booksSettingsRow(ctx, societyId);
    if (!settings?.closeDate || settings.closeDate < period.endDate) {
      const patch = { closeDate: period.endDate, closeDateSetAtISO: now, closeDateSetByUserId: userId ?? undefined, updatedAtISO: now };
      const settingsId = settings ? (await ctx.db.patch(settings._id, patch), settings._id) : await ctx.db.insert("booksSettings", { societyId, ...patch, createdAtISO: now });
      await log({
        recordTable: "booksSettings",
        recordId: settingsId,
        action: "locked",
        summary: `Locked the books through ${period.endDate}`,
        reason: closeReason,
        ledgerDates: [period.endDate],
        before: { closeDate: settings?.closeDate ?? null },
        after: { closeDate: period.endDate },
      });
    }
  }
  return id;
}

export async function reopenFiscalPeriodPortable(
  ctx: PortableMutationCtx,
  { id, notes, actingUserId }: { id: string; notes?: string; actingUserId?: string },
) {
  const period = await requireOwnedRow(ctx, "accountingFiscalPeriods", id);
  const societyId = String(period.societyId);
  await requireFinancePermission(ctx, societyId, "financials:close", actingUserId);
  const closeDate = await booksCloseDate(ctx, societyId);
  if (closeDate && period.startDate <= closeDate) {
    throw new Error(`The books are closed through ${closeDate}, which covers ${period.periodLabel}. Move the close date in Books settings before reopening it.`);
  }
  await ctx.db.patch(id, {
    status: "open",
    closedAtISO: undefined,
    closedByUserId: undefined,
    notes: [period.notes, notes].filter(Boolean).join("\n"),
    updatedAtISO: new Date().toISOString(),
  });
  await recordLedgerChange(ctx, societyId, {
    recordTable: "accountingFiscalPeriods",
    recordId: id,
    recordLabel: String(period.periodLabel),
    action: "reopened",
    summary: `Reopened ${period.periodLabel}`,
    reason: notes,
    ledgerDates: [period.startDate, period.endDate],
    before: period,
    after: await ctx.db.get(id, "accountingFiscalPeriods"),
  });
  return id;
}

/**
 * Move an account under another one (a sub-account), or back to the top
 * level when `parentAccountId` is omitted. Rejects cycles, a parent in a
 * different statement section or currency, and nesting deeper than
 * MAX_ACCOUNT_DEPTH (shared/accountHierarchy.ts).
 */
export async function setAccountParentPortable(
  ctx: PortableMutationCtx,
  args: { id: string; parentAccountId?: string; actingUserId?: string },
) {
  const account: any = await ctx.db.get(args.id, "financialAccounts");
  if (!account) throw new Error("Account not found.");
  const societyId = String(account.societyId);
  await requireFinancePermission(ctx, societyId, "financials:write", args.actingUserId);
  await getOwned(ctx, "financialAccounts", args.id, societyId);
  if (args.parentAccountId) await getOwned(ctx, "financialAccounts", args.parentAccountId, societyId);
  const accounts = await ctx.db
    .query("financialAccounts")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
  const error = accountParentError(accounts.map((row: any) => ({ ...row, _id: String(row._id), parentAccountId: row.parentAccountId ? String(row.parentAccountId) : null })), String(args.id), args.parentAccountId ? String(args.parentAccountId) : null);
  if (error) throw new Error(error);
  await ctx.db.patch(args.id, { parentAccountId: args.parentAccountId || undefined });
  await recordLedgerChange(ctx, societyId, {
    recordTable: "financialAccounts",
    recordId: args.id,
    recordLabel: `${account.code ? `${account.code} ` : ""}${account.name}`,
    action: "edited",
    summary: `Moved ${account.name} ${args.parentAccountId ? "under another account" : "to the top level"}`,
    ledgerDates: [],
    before: account,
    after: await ctx.db.get(args.id, "financialAccounts"),
  });
  return args.id;
}

export async function upsertCounterpartyPortable(
  ctx: PortableMutationCtx,
  args: {
    id?: string;
    societyId: string;
    name: string;
    kind: string;
    provider?: string;
    externalId?: string;
    email?: string;
    taxIdentifier?: string;
    notes?: string;
    actingUserId?: string;
  },
) {
  await requireFinancePermission(ctx, args.societyId, "financials:write", args.actingUserId);
  if (args.id) await getOwned(ctx, "accountingCounterparties", args.id, args.societyId);
  requireOption(args.kind, COUNTERPARTY_KINDS, "Counterparty kind");
  assertValid(validateCounterpartyInput(args));
  args = { ...args, name: args.name.trim(), email: args.email?.trim() || undefined };
  const { id, actingUserId, ...payload } = args;
  const now = new Date().toISOString();
  if (id) {
    await ctx.db.patch(id, { ...payload, updatedAtISO: now });
    return id;
  }
  return await ctx.db.insert("accountingCounterparties", { ...payload, createdAtISO: now, updatedAtISO: now });
}

export async function upsertFundRestrictionPortable(
  ctx: PortableMutationCtx,
  args: {
    id?: string;
    societyId: string;
    name: string;
    purpose: string;
    status: string;
    linkedGrantId?: string;
    linkedFinancialAccountId?: string;
    /** internally_restricted | externally_restricted | endowment (shared/fundStatements.ts). */
    fundClass?: string;
    startDate?: string;
    endDate?: string;
    sourceDocumentIds?: string[];
    notes?: string;
    actingUserId?: string;
  },
) {
  await requireFinancePermission(ctx, args.societyId, "financials:write", args.actingUserId);
  if (args.fundClass !== undefined && !(RESTRICTED_FUND_CLASSES as readonly string[]).includes(args.fundClass)) {
    throw new Error("Choose internally restricted, externally restricted or endowment.");
  }
  await Promise.all([
    args.id ? getOwned(ctx, "fundRestrictions", args.id, args.societyId) : Promise.resolve(),
    args.linkedGrantId ? getOwned(ctx, "grants", args.linkedGrantId, args.societyId) : Promise.resolve(),
    args.linkedFinancialAccountId
      ? getOwned(ctx, "financialAccounts", args.linkedFinancialAccountId, args.societyId)
      : Promise.resolve(),
    ...(args.sourceDocumentIds ?? []).map((documentId) =>
      getOwned(ctx, "documents", documentId, args.societyId)),
  ]);
  requireOption(args.status, FUND_RESTRICTION_STATUSES, "Fund restriction status");
  const { id, actingUserId, ...payload } = args;
  const now = new Date().toISOString();
  if (id) {
    await ctx.db.patch(id, { ...payload, updatedAtISO: now });
    return id;
  }
  return await ctx.db.insert("fundRestrictions", { ...payload, createdAtISO: now, updatedAtISO: now });
}

export async function upsertAccountMappingPortable(
  ctx: PortableMutationCtx,
  args: {
    id?: string;
    societyId: string;
    provider: string;
    externalAccountId?: string;
    externalAccountCode?: string;
    externalAccountName: string;
    externalCategory?: string;
    financialAccountId: string;
    confidence?: string;
    status: string;
    notes?: string;
    actingUserId?: string;
  },
) {
  await requireFinancePermission(ctx, args.societyId, "financials:write", args.actingUserId);
  requireOption(args.status, ACCOUNT_MAPPING_STATUSES, "Account mapping status");
  await getOwned(ctx, "financialAccounts", args.financialAccountId, args.societyId);
  if (args.id) await getOwned(ctx, "accountingAccountMappings", args.id, args.societyId);
  const { id, actingUserId, ...payload } = args;
  const now = new Date().toISOString();
  if (id) {
    await ctx.db.patch(id, { ...payload, updatedAtISO: now });
    return id;
  }
  return await ctx.db.insert("accountingAccountMappings", { ...payload, createdAtISO: now, updatedAtISO: now });
}

export async function upsertJournalEntryPortable(
  ctx: PortableMutationCtx,
  args: {
    id?: string;
    societyId: string;
    connectionId?: string;
    fiscalPeriodId?: string;
    entryNumber?: string;
    reference?: string;
    date: string;
    memo: string;
    source: string;
    sourceExternalId?: string;
    status: string;
    fiscalYear?: string;
    sourceDocumentIds?: string[];
    rawJson?: string;
    /** "both" (default), "accrual-only" or "cash-only"; see shared/booksReports.ts. */
    basis?: string;
    allowClosedPeriodAdjustment?: boolean;
    lines: Array<{
      id?: string;
      accountId: string;
      amountCents: number;
      side: string;
      description?: string;
      programCode?: string;
      counterpartyId?: string;
      grantId?: string;
      fundRestrictionId?: string;
      financialTransactionId?: string;
      transactionCandidateId?: string;
      documentIds?: string[];
      /** Finance tags, at most one per tag group (the reports' tag filter reads them). */
      tagIds?: string[];
      sourceExternalId?: string;
      rawJson?: string;
    }>;
    actingUserId?: string;
  },
) {
  await requireFinancePermission(ctx, args.societyId, "financials:write", args.actingUserId);
  // Numbers are given by the books when an entry is created and never change (shared/journalNumbers.ts).
  if (args.entryNumber !== undefined) throw new Error(NUMBER_CHANGE_REFUSED);
  await assertJournalLineTags(ctx, args.societyId, args.lines);
  // A document the entry or its lines already cite stays; a new one must be
  // one the person may open (a citation lets a finance seat open it).
  const alreadyCited = await journalCitedDocumentIds(ctx, args.societyId, args.id);
  const citable = (documentId: string) => alreadyCited.has(String(documentId))
    ? getOwned(ctx, "documents", documentId, args.societyId)
    : requireCitableDocument(ctx, documentId, args.societyId);
  await Promise.all([
    args.id ? getOwned(ctx, "journalEntries", args.id, args.societyId) : Promise.resolve(),
    args.connectionId ? getOwned(ctx, "financialConnections", args.connectionId, args.societyId) : Promise.resolve(),
    args.fiscalPeriodId ? getOwned(ctx, "accountingFiscalPeriods", args.fiscalPeriodId, args.societyId) : Promise.resolve(),
    ...(args.sourceDocumentIds ?? []).map(citable),
    ...args.lines.flatMap((line) => [
      getOwned(ctx, "financialAccounts", line.accountId, args.societyId),
      line.counterpartyId ? getOwned(ctx, "accountingCounterparties", line.counterpartyId, args.societyId) : Promise.resolve(),
      line.grantId ? getOwned(ctx, "grants", line.grantId, args.societyId) : Promise.resolve(),
      line.fundRestrictionId ? getOwned(ctx, "fundRestrictions", line.fundRestrictionId, args.societyId) : Promise.resolve(),
      line.financialTransactionId ? getOwned(ctx, "financialTransactions", line.financialTransactionId, args.societyId) : Promise.resolve(),
      line.transactionCandidateId ? getOwned(ctx, "transactionCandidates", line.transactionCandidateId, args.societyId) : Promise.resolve(),
      ...(line.documentIds ?? []).map(citable),
    ]),
  ]);
  requireOption(args.status, JOURNAL_STATUSES, "Journal entry status");
  if (args.basis !== undefined && !isJournalBasis(args.basis)) throw new Error("Journal entry basis must be one of: both, accrual-only, cash-only.");
  validateJournalLines(args.lines);
  // Editing moves an entry from its old date too, so both dates must be open.
  const existing = args.id ? await ctx.db.get(args.id, "journalEntries") : null;
  if (existing && !EDITABLE_JOURNAL_SOURCES.includes(String(existing.source))) {
    throw new Error("Only manual journal entries and adjustments can be edited here. Change an imported or posted-from-source entry where it came from (the bank transaction, bill, invoice or expense claim).");
  }
  await assertBooksOpen(ctx, args.societyId, [args.date, existing?.date], existing ? "posted or edited" : "posted");
  // A posted entry in a closed period is never edited in place: reverse it and post the correction.
  if (existing?.status === "posted") {
    const closedPeriod = await closedPeriodFor(ctx, args.societyId, String(existing.date));
    if (closedPeriod) {
      throw new Error(`Fiscal period ${closedPeriod.periodLabel} is closed. Post a reversal and a correction in an open period.`);
    }
  }
  const allowClosed = await mayPostIntoClosedPeriod(ctx, args.societyId, args.allowClosedPeriodAdjustment);
  if (existing) {
    await assertPeriodOpen(ctx, { societyId: args.societyId, date: String(existing.date), allowClosed });
  }
  await assertPeriodOpen(ctx, {
    societyId: args.societyId,
    fiscalPeriodId: args.fiscalPeriodId,
    date: args.date,
    allowClosed,
  });
  const now = new Date().toISOString();
  const { id, lines, actingUserId, allowClosedPeriodAdjustment, entryNumber: _entryNumber, ...entry } = args;
  void _entryNumber;
  entry.fiscalYear = await fiscalYearLabelFor(ctx, args.societyId, args.date);
  const beforeJournal = id ? await loadJournalForLog(ctx, id) : null;
  // Posting keeps the first posting time; an edit of a posted entry doesn't re-date it.
  const keepsPosting = existing?.status === "posted" && Boolean(existing.postedAtISO);
  const postedAtISO = entry.status === "posted" ? (keepsPosting ? String(existing?.postedAtISO) : now) : undefined;
  const actor = await principalUserId(ctx, args.societyId);
  const postedByUserId = entry.status === "posted" ? (keepsPosting ? existing?.postedByUserId ?? undefined : actor ?? undefined) : undefined;
  const entryId = id
    ? (await ctx.db.patch(id, { ...entry, postedAtISO, postedByUserId, updatedAtISO: now }), id)
    : await ctx.db.insert("journalEntries", {
        ...entry,
        createdByUserId: actor,
        postedAtISO,
        postedByUserId,
        createdAtISO: now,
        updatedAtISO: now,
      });

  const existingLines = await ctx.db
    .query("journalLines")
    .withIndex("by_entry", (q) => q.eq("journalEntryId", entryId))
    .collect();
  for (const line of existingLines) await ctx.db.delete(line._id);

  for (const [index, line] of lines.entries()) {
    const { id: _lineId, ...payload } = line;
    await ctx.db.insert("journalLines", {
      societyId: args.societyId,
      journalEntryId: entryId,
      lineOrder: index,
      ...payload,
      createdAtISO: now,
      updatedAtISO: now,
    });
  }
  const afterJournal = await loadJournalForLog(ctx, entryId);
  const label = journalLabel(afterJournal?.entry ?? { ...entry, _id: entryId });
  const action = !beforeJournal ? (entry.status === "posted" ? "posted" : "created") : beforeJournal.entry.status !== "posted" && entry.status === "posted" ? "posted" : "edited";
  await recordLedgerChange(ctx, args.societyId, {
    recordTable: "journalEntries",
    recordId: entryId,
    recordLabel: label,
    action,
    summary: `${action === "edited" ? "Edited" : action === "posted" ? "Posted" : "Saved draft"} journal entry ${label}`,
    reason: args.allowClosedPeriodAdjustment && allowClosed ? "Adjustment posted into a closed period" : undefined,
    ledgerDates: [args.date, beforeJournal?.entry.date as string | undefined],
    before: beforeJournal ? journalSnapshot(beforeJournal.entry, beforeJournal.lines) : undefined,
    after: afterJournal ? journalSnapshot(afterJournal.entry, afterJournal.lines) : undefined,
  });
  return entryId;
}

/** "JE-000012 Accrue audit fee" or the memo alone. */
function journalLabel(entry: Readonly<Record<string, unknown>>) {
  return journalEntryLabel({ entryNumber: typeof entry.entryNumber === "string" ? entry.entryNumber : undefined, memo: typeof entry.memo === "string" ? entry.memo : undefined }).slice(0, 120);
}

/** The closed or archived fiscal period containing `date`, if any. */
async function closedPeriodFor(ctx: PortableQueryCtx, societyId: string, date: string) {
  const periods = await ctx.db.query("accountingFiscalPeriods").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  return periods.find((period) => period.startDate <= date && period.endDate >= date && period.status !== "open") ?? null;
}

/**
 * Posting into a closed period (an approved adjustment) needs financials:close:
 * Owners, Admins and Treasurers. A Bookkeeper asking for it gets the ordinary
 * closed-period refusal.
 */
async function mayPostIntoClosedPeriod(ctx: PortableQueryCtx, societyId: string, requested: boolean | undefined) {
  return requested === true && await holdsFinancePermission(ctx, societyId, "financials:close");
}

export async function postTransactionCandidatePortable(
  ctx: PortableMutationCtx,
  args: {
    transactionCandidateId: string;
    cashAccountId: string;
    offsetAccountId: string;
    counterpartyId?: string;
    grantId?: string;
    fundRestrictionId?: string;
    fiscalPeriodId?: string;
    fiscalYear?: string;
    memo?: string;
    allowClosedPeriodAdjustment?: boolean;
    actingUserId?: string;
  },
) {
  const candidate = await requireOwnedRow(ctx, "transactionCandidates", args.transactionCandidateId);
  const societyId = String(candidate.societyId);
  await requireFinancePermission(ctx, societyId, "financials:write", args.actingUserId);
  await Promise.all([
    getOwned(ctx, "financialAccounts", args.cashAccountId, societyId),
    getOwned(ctx, "financialAccounts", args.offsetAccountId, societyId),
    args.counterpartyId ? getOwned(ctx, "accountingCounterparties", args.counterpartyId, societyId) : Promise.resolve(),
    args.grantId ? getOwned(ctx, "grants", args.grantId, societyId) : Promise.resolve(),
    args.fundRestrictionId ? getOwned(ctx, "fundRestrictions", args.fundRestrictionId, societyId) : Promise.resolve(),
    args.fiscalPeriodId ? getOwned(ctx, "accountingFiscalPeriods", args.fiscalPeriodId, societyId) : Promise.resolve(),
    ...(Array.isArray(candidate.sourceDocumentIds) ? candidate.sourceDocumentIds : []).map((documentId: string) =>
      getOwned(ctx, "documents", documentId, societyId)),
  ]);
  if (String(candidate.status).toLowerCase() === "posted") {
    throw new Error("Transaction candidate has already been posted.");
  }
  const linkedLine = await ctx.db
    .query("journalLines")
    .withIndex("by_transaction_candidate", (q) => q.eq("transactionCandidateId", args.transactionCandidateId))
    .first();
  if (linkedLine) {
    throw new Error("Transaction candidate is already linked to a journal entry.");
  }
  const amountCents = candidate.amountCents ?? signedAmountFromDebitCredit(candidate.debitCents, candidate.creditCents);
  if (!amountCents) throw new Error("Transaction candidate needs an amount before it can be posted.");
  await assertBooksOpen(ctx, societyId, [candidate.transactionDate], "posted");
  await assertPeriodOpen(ctx, {
    societyId,
    fiscalPeriodId: args.fiscalPeriodId,
    date: candidate.transactionDate,
    allowClosed: await mayPostIntoClosedPeriod(ctx, societyId, args.allowClosedPeriodAdjustment),
  });
  const now = new Date().toISOString();
  const entryId = await ctx.db.insert("journalEntries", {
    societyId: candidate.societyId,
    fiscalPeriodId: args.fiscalPeriodId,
    date: candidate.transactionDate,
    memo: args.memo || candidate.description,
    source: "transactionCandidate",
    sourceExternalId: (candidate.sourceExternalIds ?? [])[0],
    status: "posted",
    fiscalYear: await fiscalYearLabelFor(ctx, societyId, String(candidate.transactionDate)),
    createdByUserId: await principalUserId(ctx, societyId),
    postedAtISO: now,
    sourceDocumentIds: candidate.sourceDocumentIds,
    rawJson: JSON.stringify(candidate),
    createdAtISO: now,
    updatedAtISO: now,
  });

  const absoluteCents = Math.abs(amountCents);
  const cashSide = amountCents >= 0 ? "debit" : "credit";
  const offsetSide = amountCents >= 0 ? "credit" : "debit";
  const common = {
    societyId: candidate.societyId,
    journalEntryId: entryId,
    amountCents: absoluteCents,
    counterpartyId: args.counterpartyId,
    grantId: args.grantId,
    fundRestrictionId: args.fundRestrictionId,
    transactionCandidateId: args.transactionCandidateId,
    documentIds: candidate.sourceDocumentIds,
    sourceExternalId: (candidate.sourceExternalIds ?? [])[0],
    createdAtISO: now,
    updatedAtISO: now,
  };
  await ctx.db.insert("journalLines", {
    ...common,
    accountId: args.cashAccountId,
    lineOrder: 0,
    side: cashSide,
    description: candidate.accountName ? `${candidate.accountName}: ${candidate.description}` : candidate.description,
    rawJson: JSON.stringify({ candidateRole: "cash" }),
  });
  await ctx.db.insert("journalLines", {
    ...common,
    accountId: args.offsetAccountId,
    lineOrder: 1,
    side: offsetSide,
    description: candidate.category || candidate.description,
    rawJson: JSON.stringify({ candidateRole: "offset" }),
  });
  await ctx.db.patch(args.transactionCandidateId, {
    status: "Posted",
    notes: [candidate.notes, `Posted to journal entry ${entryId}`].filter(Boolean).join("\n"),
  });
  const posted = await loadJournalForLog(ctx, entryId);
  await recordLedgerChange(ctx, societyId, {
    recordTable: "journalEntries",
    recordId: entryId,
    recordLabel: journalLabel(posted?.entry ?? {}),
    action: "posted",
    summary: `Posted imported line ${journalLabel(posted?.entry ?? {})}`,
    ledgerDates: [candidate.transactionDate],
    after: posted ? journalSnapshot(posted.entry, posted.lines) : undefined,
  });
  return entryId;
}

export async function postTransactionCandidateAllocationPortable(
  ctx: PortableMutationCtx,
  args: {
    transactionCandidateId: string;
    cashAccountId: string;
    allocations: Array<{
      accountId: string;
      amountCents: number;
      description?: string;
      programCode?: string;
      counterpartyId?: string;
      grantId?: string;
      fundRestrictionId?: string;
      documentIds?: string[];
    }>;
    fiscalPeriodId?: string;
    fiscalYear?: string;
    memo?: string;
    allowClosedPeriodAdjustment?: boolean;
    actingUserId?: string;
  },
) {
  const candidate = await requireOwnedRow(ctx, "transactionCandidates", args.transactionCandidateId);
  const societyId = String(candidate.societyId);
  await requireFinancePermission(ctx, societyId, "financials:write", args.actingUserId);
  await Promise.all([
    getOwned(ctx, "financialAccounts", args.cashAccountId, societyId),
    args.fiscalPeriodId ? getOwned(ctx, "accountingFiscalPeriods", args.fiscalPeriodId, societyId) : Promise.resolve(),
    ...(Array.isArray(candidate.sourceDocumentIds) ? candidate.sourceDocumentIds : []).map((documentId: string) =>
      getOwned(ctx, "documents", documentId, societyId)),
    ...args.allocations.flatMap((allocation) => [
      getOwned(ctx, "financialAccounts", allocation.accountId, societyId),
      allocation.counterpartyId ? getOwned(ctx, "accountingCounterparties", allocation.counterpartyId, societyId) : Promise.resolve(),
      allocation.grantId ? getOwned(ctx, "grants", allocation.grantId, societyId) : Promise.resolve(),
      allocation.fundRestrictionId ? getOwned(ctx, "fundRestrictions", allocation.fundRestrictionId, societyId) : Promise.resolve(),
      // The import's own evidence is the candidate's; any other document is a
      // new citation, so it must be one this person may open.
      ...(allocation.documentIds ?? []).map((documentId) =>
        (Array.isArray(candidate.sourceDocumentIds) && candidate.sourceDocumentIds.map(String).includes(String(documentId)))
          ? getOwned(ctx, "documents", documentId, societyId)
          : requireCitableDocument(ctx, documentId, societyId)),
    ]),
  ]);
  if (String(candidate.status).toLowerCase() === "posted") {
    throw new Error("Transaction candidate has already been posted.");
  }
  const linkedLine = await ctx.db
    .query("journalLines")
    .withIndex("by_transaction_candidate", (q) => q.eq("transactionCandidateId", args.transactionCandidateId))
    .first();
  if (linkedLine) {
    throw new Error("Transaction candidate is already linked to a journal entry.");
  }
  const amountCents = candidate.amountCents ?? signedAmountFromDebitCredit(candidate.debitCents, candidate.creditCents);
  if (!amountCents) throw new Error("Transaction candidate needs an amount before it can be posted.");
  const absoluteCents = Math.abs(amountCents);
  const allocationTotal = args.allocations.reduce((sum: number, row: any) => sum + row.amountCents, 0);
  if (allocationTotal !== absoluteCents) throw new Error("Allocation total must equal the candidate amount.");
  await assertBooksOpen(ctx, societyId, [candidate.transactionDate], "posted");
  await assertPeriodOpen(ctx, {
    societyId,
    fiscalPeriodId: args.fiscalPeriodId,
    date: candidate.transactionDate,
    allowClosed: await mayPostIntoClosedPeriod(ctx, societyId, args.allowClosedPeriodAdjustment),
  });
  const now = new Date().toISOString();
  const entryId = await ctx.db.insert("journalEntries", {
    societyId: candidate.societyId,
    fiscalPeriodId: args.fiscalPeriodId,
    date: candidate.transactionDate,
    memo: args.memo || candidate.description,
    source: "transactionCandidate",
    sourceExternalId: (candidate.sourceExternalIds ?? [])[0],
    status: "posted",
    fiscalYear: await fiscalYearLabelFor(ctx, societyId, String(candidate.transactionDate)),
    createdByUserId: await principalUserId(ctx, societyId),
    postedAtISO: now,
    sourceDocumentIds: candidate.sourceDocumentIds,
    rawJson: JSON.stringify(candidate),
    createdAtISO: now,
    updatedAtISO: now,
  });
  const cashSide = amountCents >= 0 ? "debit" : "credit";
  const offsetSide = amountCents >= 0 ? "credit" : "debit";
  await ctx.db.insert("journalLines", {
    societyId: candidate.societyId,
    journalEntryId: entryId,
    accountId: args.cashAccountId,
    lineOrder: 0,
    amountCents: absoluteCents,
    side: cashSide,
    description: candidate.accountName ? `${candidate.accountName}: ${candidate.description}` : candidate.description,
    transactionCandidateId: args.transactionCandidateId,
    documentIds: candidate.sourceDocumentIds,
    sourceExternalId: (candidate.sourceExternalIds ?? [])[0],
    rawJson: JSON.stringify({ candidateRole: "cash" }),
    createdAtISO: now,
    updatedAtISO: now,
  });
  for (const [index, allocation] of args.allocations.entries()) {
    await ctx.db.insert("journalLines", {
      societyId: candidate.societyId,
      journalEntryId: entryId,
      accountId: allocation.accountId,
      lineOrder: index + 1,
      amountCents: allocation.amountCents,
      side: offsetSide,
      description: allocation.description ?? candidate.category ?? candidate.description,
      programCode: allocation.programCode?.trim() || undefined,
      counterpartyId: allocation.counterpartyId,
      grantId: allocation.grantId,
      fundRestrictionId: allocation.fundRestrictionId,
      transactionCandidateId: args.transactionCandidateId,
      documentIds: allocation.documentIds ?? candidate.sourceDocumentIds,
      sourceExternalId: (candidate.sourceExternalIds ?? [])[0],
      rawJson: JSON.stringify({ candidateRole: "allocation", allocationIndex: index }),
      createdAtISO: now,
      updatedAtISO: now,
    });
  }
  await ctx.db.patch(args.transactionCandidateId, {
    status: "Posted",
    notes: [candidate.notes, `Posted to allocated journal entry ${entryId}`].filter(Boolean).join("\n"),
  });
  const posted = await loadJournalForLog(ctx, entryId);
  await recordLedgerChange(ctx, societyId, {
    recordTable: "journalEntries",
    recordId: entryId,
    recordLabel: journalLabel(posted?.entry ?? {}),
    action: "posted",
    summary: `Posted imported line ${journalLabel(posted?.entry ?? {})}`,
    ledgerDates: [candidate.transactionDate],
    after: posted ? journalSnapshot(posted.entry, posted.lines) : undefined,
  });
  return entryId;
}

/** Journal entries a bank transaction posts (backfill, and re-posting after an edit). */
export const TRANSACTION_BACKFILL_SOURCE = "financialTransactionBackfill";
/** Bank money released by a dated bill correction is restored on that correction date. */
export const BILL_BANK_RESTORATION_SOURCE = "bill_bank_restoration";
export const INVOICE_BANK_RESTORATION_SOURCE = "invoice_bank_restoration";

type BackfillOptions = {
  categoryChoices?: Array<{ category: string; accountId: string }>;
  includeBeforeOpening?: boolean;
  useSuspense?: boolean;
  transactionIds?: string[];
};

async function loadBackfillPlan(ctx: PortableQueryCtx, societyId: string, options: BackfillOptions) {
  const [transactions, allLines, accounts, mappings, openingEntries, voidEntries, cashAccountByFeed, salesTaxSettings] = await Promise.all([
    ctx.db.query("financialTransactions").withIndex("by_society_date", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("journalLines").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("accountingAccountMappings").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("journalEntries").withIndex("by_society_source", (q) => q.eq("societyId", societyId).eq("source", "opening_balance")).collect(),
    ctx.db.query("journalEntries").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "void")).collect(),
    cashLedgerAccounts(ctx, societyId),
    loadSalesTaxSettings(ctx, societyId),
  ]);
  // Dated reversals retain original bank links for historical reports, but release
  // them for current matching. A new bank posting must start at the release date:
  // posting it back at the import date would duplicate cash before the correction.
  const released = new Set<string>();
  const correctionDates = new Map<string, string>();
  const correctionSources = new Map<string, string>();
  for (const transaction of transactions) {
    for (const [release, source] of [[transaction.billPaymentRelease, BILL_BANK_RESTORATION_SOURCE], [transaction.invoicePaymentRelease, INVOICE_BANK_RESTORATION_SOURCE]] as const) {
      if (!release) continue;
      for (const id of release.journalEntryIds) released.add(String(id));
      if (!correctionDates.has(String(transaction._id)) || correctionDates.get(String(transaction._id))! <= release.date) {
        correctionDates.set(String(transaction._id), release.date);
        correctionSources.set(String(transaction._id), source);
      }
    }
  }
  const accountingTransactions = transactions.map((transaction) => {
    const correctionDate = correctionDates.get(String(transaction._id));
    return correctionDate && transaction.date < correctionDate
      ? { ...transaction, date: correctionDate, originalTransactionDate: transaction.date, bankRestorationSource: correctionSources.get(String(transaction._id)) }
      : transaction;
  });
  // Lines of voided entries and released historical associations no longer count
  // as currently posting their transaction. Their actual ledger rows stay intact.
  const voided = new Set(voidEntries.map((entry: any) => String(entry._id)));
  const existingLines = allLines.filter((line: any) => !voided.has(String(line.journalEntryId)) && !released.has(String(line.journalEntryId)));
  const accountIds = new Set(accounts.map((account: any) => String(account._id)));
  for (const choice of options.categoryChoices ?? []) {
    if (!accountIds.has(String(choice.accountId))) throw new Error("Record not found.");
  }
  const plan = planTransactionBackfill({
    transactions: accountingTransactions as any,
    accounts: accounts as any,
    mappings: mappings as any,
    postedTransactionIds: existingLines.map((line: any) => String(line.financialTransactionId ?? "")).filter(Boolean),
    openingBalanceDate: openingBalanceDate(openingEntries as any),
    categoryChoices: options.categoryChoices,
    includeBeforeOpening: options.includeBeforeOpening,
    useSuspense: options.useSuspense,
    transactionIds: options.transactionIds,
    cashAccountByFeed,
    salesTax: { claimItc: claimsItc(salesTaxSettings) },
  });
  return { plan, transactions: accountingTransactions, accounts };
}

/**
 * Review step for "Backfill imports": what would be posted, to which account,
 * and what is held back (already posted, dated before opening balances, or
 * unmapped). Nothing is written.
 */
export async function backfillPreviewPortable(
  ctx: PortableQueryCtx,
  { societyId, ...options }: { societyId: string } & BackfillOptions,
) {
  await requireSocietyMembership(ctx, societyId);
  const { plan, accounts } = await loadBackfillPlan(ctx, societyId, options);
  const accountsById = new Map(accounts.map((account: any) => [String(account._id), account]));
  const suspenseTemplateLabel = `${SUSPENSE_ACCOUNT_TEMPLATE.code} ${SUSPENSE_ACCOUNT_TEMPLATE.name}`;
  const label = (id?: string) => {
    const account: any = id ? accountsById.get(String(id)) : undefined;
    return account ? `${account.code ? `${account.code} ` : ""}${account.name}` : undefined;
  };
  return {
    ...plan,
    suspenseAccountLabel: label(plan.suspenseAccountId ?? undefined) ?? `${suspenseTemplateLabel} (created on first use)`,
    rows: plan.rows.map((row) => ({
      ...row,
      cashAccountLabel: label(row.cashAccountId),
      offsetAccountLabel: row.offsetSource === "suspense" && !row.offsetAccountId ? suspenseTemplateLabel : label(row.offsetAccountId),
    })),
    categories: plan.categories.map((category) => ({
      ...category,
      offsetAccountLabel: category.offsetSource === "suspense" && !category.offsetAccountId ? suspenseTemplateLabel : label(category.offsetAccountId),
    })),
  };
}

async function ensureSuspenseAccount(ctx: PortableMutationCtx, societyId: string, accounts: any[]): Promise<string> {
  const existing = findSuspenseAccount(accounts as any);
  if (existing) return String(existing._id);
  const connections = await ctx.db
    .query("financialConnections")
    .withIndex("by_society", (q) => q.eq("societyId", societyId))
    .collect();
  const connectionId =
    connections.find((row: any) => row.provider === SOCIETYER_CONNECTION_PROVIDER)?._id ??
    (await ctx.db.insert("financialConnections", {
      societyId,
      provider: SOCIETYER_CONNECTION_PROVIDER,
      status: "connected",
      accountLabel: "Societyer internal ledger",
      syncMode: "internal",
      connectedAtISO: new Date().toISOString(),
      demo: false,
    }));
  const currency = accounts.find((account: any) => account.currency)?.currency ?? "CAD";
  return await ctx.db.insert("financialAccounts", {
    societyId,
    connectionId,
    externalId: `societyer:${SUSPENSE_ACCOUNT_TEMPLATE.code}`,
    code: SUSPENSE_ACCOUNT_TEMPLATE.code,
    name: SUSPENSE_ACCOUNT_TEMPLATE.name,
    currency,
    accountType: SUSPENSE_ACCOUNT_TEMPLATE.accountType,
    subtype: SUSPENSE_ACCOUNT_TEMPLATE.subtype,
    balanceCents: 0,
    isRestricted: false,
    sourceSystem: SOCIETYER_CONNECTION_PROVIDER,
    normalBalance: SUSPENSE_ACCOUNT_TEMPLATE.normalBalance,
  });
}

/**
 * Post imported transactions to the journal after the review step. Defaults
 * are the safe ones: unmapped rows go to the suspense account (never to an
 * arbitrary income/expense account), and transactions dated on or before the
 * opening-balance entry are skipped unless `includeBeforeOpening` is set, in
 * which case each such entry is flagged.
 */
export async function backfillFinancialTransactionsToJournalPortable(
  ctx: PortableMutationCtx,
  { societyId, fiscalYear, limit, actingUserId, rememberMappings, ...options }: {
    societyId: string;
    fiscalYear?: string;
    limit?: number;
    actingUserId?: string;
    /** Save the review step's category choices as active account mappings. */
    rememberMappings?: boolean;
  } & BackfillOptions,
) {
  await requireFinancePermission(ctx, societyId, "financials:manage", actingUserId);
  const createdByUserId = await principalUserId(ctx, societyId);
  const { plan, transactions, accounts } = await loadBackfillPlan(ctx, societyId, options);
  const transactionsById = new Map(transactions.map((row: any) => [String(row._id), row]));
  // Transactions dated on or before the books close date are never posted.
  const closeDate = await booksCloseDate(ctx, societyId);
  const isLocked = (row: { transactionId: string }) => Boolean(closeDate && closedBooksError(closeDate, [transactionsById.get(row.transactionId)?.date]));
  const ready = plan.rows.filter((row) => row.status === "post");
  const skippedLocked = ready.filter(isLocked).length;
  const toPost = ready.filter((row) => !isLocked(row)).slice(0, limit ?? 200);
  let suspenseAccountId = plan.suspenseAccountId;
  if (!suspenseAccountId && toPost.some((row) => row.offsetSource === "suspense")) {
    suspenseAccountId = await ensureSuspenseAccount(ctx, societyId, accounts);
  }
  const now = new Date().toISOString();
  const yearContext = await fiscalYearContext(ctx, societyId);
  let posted = 0;
  let postedToSuspense = 0;
  let flaggedBeforeOpening = 0;
  for (const row of toPost) {
    const transaction: any = transactionsById.get(row.transactionId);
    if (!transaction || (row.offsetSource === "suspense" && !suspenseAccountId)) continue;
    const period = await assertPeriodOpen(ctx, { societyId, date: transaction.date });
    const flags = [
      ...(row.beforeOpening ? [BEFORE_OPENING_FLAG] : []),
      ...(row.offsetSource === "suspense" ? [SUSPENSE_FLAG] : []),
    ];
    const entryId = await ctx.db.insert("journalEntries", {
      societyId,
      connectionId: transaction.connectionId,
      fiscalPeriodId: period?._id,
      date: transaction.date,
      memo: row.beforeOpening
        ? `[Before opening balances ${plan.openingBalanceDate}] ${transaction.description}`
        : transaction.description,
      source: transaction.originalTransactionDate ? transaction.bankRestorationSource ?? BILL_BANK_RESTORATION_SOURCE : TRANSACTION_BACKFILL_SOURCE,
      sourceExternalId: transaction.externalId,
      status: "posted",
      fiscalYear: fiscalYearLabelForDate(String(transaction.date), yearContext.periods, yearContext.fiscalYearEnd),
      createdByUserId,
      postedAtISO: now,
      reviewFlags: flags.length ? flags : undefined,
      rawJson: JSON.stringify({ ...transaction, backfillFlags: flags }),
      createdAtISO: now,
      updatedAtISO: now,
    });
    for (const line of journalLinesForPlanRow(transaction, row, suspenseAccountId)) {
      await ctx.db.insert("journalLines", {
        societyId,
        journalEntryId: entryId,
        ...line,
        financialTransactionId: transaction._id,
        createdAtISO: now,
        updatedAtISO: now,
      });
    }
    posted += 1;
    if (row.offsetSource === "suspense") postedToSuspense += 1;
    if (row.beforeOpening) flaggedBeforeOpening += 1;
  }
  let mappingsSaved = 0;
  if (rememberMappings) {
    const existing = await ctx.db.query("accountingAccountMappings").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
    for (const choice of options.categoryChoices ?? []) {
      const category = choice.category.trim();
      if (!category || !choice.accountId) continue;
      const duplicate = existing.some((mapping: any) =>
        mapping.status === "active" &&
        normalizeCategory(mapping.externalCategory) === normalizeCategory(category) &&
        String(mapping.financialAccountId) === String(choice.accountId));
      if (duplicate) continue;
      await ctx.db.insert("accountingAccountMappings", {
        societyId,
        provider: "societyer",
        externalAccountName: category,
        externalCategory: category,
        financialAccountId: choice.accountId,
        confidence: "manual",
        status: "active",
        notes: "Saved from the Backfill imports review.",
        createdAtISO: now,
        updatedAtISO: now,
      });
      mappingsSaved += 1;
    }
  }
  return {
    scanned: plan.summary.scanned,
    posted,
    postedToSuspense,
    flaggedBeforeOpening,
    skipped: plan.summary.alreadyPosted,
    skippedBeforeOpening: plan.rows.filter((row) => row.status === "before_opening").length,
    needsMapping: plan.summary.needsMapping + plan.summary.noCashAccount,
    suspenseAccountId,
    openingBalanceDate: plan.openingBalanceDate,
    mappingsSaved,
    skippedLocked,
    closeDate,
  };
}

export async function postOpeningBalancesPortable(
  ctx: PortableMutationCtx,
  args: {
    societyId: string;
    date: string;
    fiscalYear?: string;
    fiscalPeriodId?: string;
    memo?: string;
    sourceDocumentIds?: string[];
    lines: Array<{
      accountId: string;
      amountCents: number;
      side: string;
      description?: string;
      fundRestrictionId?: string;
    }>;
    actingUserId?: string;
  },
) {
  await requireFinancePermission(ctx, args.societyId, "financials:manage", args.actingUserId);
  await Promise.all([
    args.fiscalPeriodId
      ? getOwned(ctx, "accountingFiscalPeriods", args.fiscalPeriodId, args.societyId)
      : Promise.resolve(),
    // The opening entry's attachments are citations finance seats open documents through.
    ...(args.sourceDocumentIds ?? []).map((documentId) =>
      requireCitableDocument(ctx, documentId, args.societyId)),
    ...args.lines.flatMap((line) => [
      getOwned(ctx, "financialAccounts", line.accountId, args.societyId),
      line.fundRestrictionId
        ? getOwned(ctx, "fundRestrictions", line.fundRestrictionId, args.societyId)
        : Promise.resolve(),
    ]),
  ]);
  validateJournalLines(args.lines);
  await assertBooksOpen(ctx, args.societyId, [args.date], "posted");
  await assertPeriodOpen(ctx, { societyId: args.societyId, fiscalPeriodId: args.fiscalPeriodId, date: args.date });
  const existing = await ctx.db
    .query("journalEntries")
    .withIndex("by_society_source", (q) => q.eq("societyId", args.societyId).eq("source", "opening_balance"))
    .collect();
  if (existing.some((entry) => entry.status === "posted")) throw new Error("Opening balances have already been posted for this society.");
  const now = new Date().toISOString();
  const entryId = await ctx.db.insert("journalEntries", {
    societyId: args.societyId,
    fiscalPeriodId: args.fiscalPeriodId,
    date: args.date,
    memo: args.memo ?? "Opening balances",
    source: "opening_balance",
    status: "posted",
    fiscalYear: await fiscalYearLabelFor(ctx, args.societyId, args.date),
    createdByUserId: await principalUserId(ctx, args.societyId),
    postedAtISO: now,
    sourceDocumentIds: args.sourceDocumentIds,
    createdAtISO: now,
    updatedAtISO: now,
  });
  for (const [index, line] of args.lines.entries()) {
    await ctx.db.insert("journalLines", {
      societyId: args.societyId,
      journalEntryId: entryId,
      accountId: line.accountId,
      lineOrder: index,
      amountCents: line.amountCents,
      side: line.side,
      description: line.description ?? "Opening balance",
      fundRestrictionId: line.fundRestrictionId,
      documentIds: args.sourceDocumentIds,
      createdAtISO: now,
      updatedAtISO: now,
    });
  }
  return entryId;
}

export async function createReconciliationRunPortable(
  ctx: PortableMutationCtx,
  args: {
    societyId: string;
    financialAccountId: string;
    statementDate: string;
    statementBalanceCents: number;
    sourceDocumentIds?: string[];
    notes?: string;
    actingUserId?: string;
  },
) {
  await requireSocietyMembership(ctx, args.societyId);
  await requireFinancePermission(ctx, args.societyId, "financials:write", args.actingUserId);
  await getOwned(ctx, "financialAccounts", args.financialAccountId, args.societyId);
  // Reconciliation runs cite their statements, which finance seats open documents through.
  await Promise.all((args.sourceDocumentIds ?? []).map((documentId) =>
    requireCitableDocument(ctx, documentId, args.societyId)));
  const [entries, lines] = await Promise.all([
    ctx.db.query("journalEntries").withIndex("by_society_status", (q) => q.eq("societyId", args.societyId).eq("status", "posted")).collect(),
    ctx.db.query("journalLines").withIndex("by_account", (q) => q.eq("accountId", args.financialAccountId)).collect(),
  ]);
  const entryById = new Map(entries.filter((entry) => entry.date <= args.statementDate).map((entry) => [String(entry._id), entry]));
  const includedLines = lines.filter((line) => entryById.has(String(line.journalEntryId)));
  const ledgerFingerprint = reconciliationLedgerFingerprint(includedLines, entryById);
  const bookBalanceCents = includedLines.reduce((sum: number, line: any) => sum + (line.side === "debit" ? line.amountCents : -line.amountCents), 0);
  const now = new Date().toISOString();
  const runId = await ctx.db.insert("reconciliationRuns", {
    societyId: args.societyId,
    financialAccountId: args.financialAccountId,
    statementDate: args.statementDate,
    statementBalanceCents: args.statementBalanceCents,
    bookBalanceCents,
    ledgerFingerprint,
    status: bookBalanceCents === args.statementBalanceCents ? "ready" : "draft",
    sourceDocumentIds: args.sourceDocumentIds,
    notes: args.notes,
    createdAtISO: now,
    updatedAtISO: now,
  });
  for (const line of includedLines) {
    await ctx.db.insert("reconciliationRunLines", {
      societyId: args.societyId,
      reconciliationRunId: runId,
      journalLineId: line._id,
      // Bridge to the legacy per-transaction reconciliation system: when the
      // posted journal line originated from a financial transaction, link it
      // so both reconciliation surfaces reference the same source row.
      ...(line.financialTransactionId
        ? { financialTransactionId: line.financialTransactionId }
        : {}),
      status: "included",
      amountCents: line.side === "debit" ? line.amountCents : -line.amountCents,
      createdAtISO: now,
      updatedAtISO: now,
    });
  }
  const differenceCents = args.statementBalanceCents - bookBalanceCents;
  if (differenceCents !== 0) {
    await ctx.db.insert("reconciliationRunLines", {
      societyId: args.societyId,
      reconciliationRunId: runId,
      status: "difference",
      amountCents: differenceCents,
      notes: "Statement balance less posted ledger balance.",
      createdAtISO: now,
      updatedAtISO: now,
    });
  }
  return { runId, bookBalanceCents, differenceCents };
}

export async function setReconciliationRunStatusPortable(
  ctx: PortableMutationCtx,
  { id, status, actingUserId }: { id: string; status: string; actingUserId?: string },
) {
  requireOption(status, RECONCILIATION_STATUSES, "Reconciliation status");
  const run = await requireOwnedRow(ctx, "reconciliationRuns", id);
  const societyId = String(run.societyId);
  await requireFinancePermission(ctx, societyId, "financials:write", actingUserId);
  if (status === "ready" || status === "reconciled") {
    await getOwned(ctx, "financialAccounts", String(run.financialAccountId), societyId);
    const [entries, lines, captured] = await Promise.all([
      ctx.db.query("journalEntries").withIndex("by_society_status", q => q.eq("societyId", societyId).eq("status", "posted")).collect(),
      ctx.db.query("journalLines").withIndex("by_account", q => q.eq("accountId", run.financialAccountId)).collect(),
      ctx.db.query("reconciliationRunLines").withIndex("by_run", q => q.eq("reconciliationRunId", id)).collect(),
    ]);
    const entryById = new Map(entries.filter(entry => entry.date <= run.statementDate).map(entry => [String(entry._id), entry]));
    const current = lines.filter(line => entryById.has(String(line.journalEntryId)));
    const capturedLines = captured.filter(line => line.journalLineId);
    const sameLines = current.length === capturedLines.length && current.every(line => capturedLines.some(snapshot =>
      String(snapshot.journalLineId) === String(line._id) && snapshot.status === "included" &&
      snapshot.amountCents === (line.side === "debit" ? line.amountCents : -line.amountCents)));
    if (!sameLines || (run.ledgerFingerprint && run.ledgerFingerprint !== reconciliationLedgerFingerprint(current, entryById))) {
      throw new Error("The posted ledger has changed. Create a new reconciliation from current evidence.");
    }
    const balance = current.reduce((sum: number, line: any) => sum + (line.side === "debit" ? line.amountCents : -line.amountCents), 0);
    if (!Number.isSafeInteger(balance) || !Number.isSafeInteger(run.statementBalanceCents) ||
        balance !== run.bookBalanceCents || balance !== run.statementBalanceCents ||
        captured.some(line => line.status === "difference" && line.amountCents !== 0)) {
      throw new Error("Unresolved statement/book difference blocks reconciliation. Record evidenced outstanding items before closing.");
    }
  }
  await ctx.db.patch(id, {
    status,
    reconciledAtISO: status === "reconciled" ? new Date().toISOString() : run.reconciledAtISO,
    reconciledByUserId: status === "reconciled"
      ? await principalUserId(ctx, societyId)
      : run.reconciledByUserId,
    updatedAtISO: new Date().toISOString(),
  });
  return id;
}

/**
 * Ledger reconciliations made before the statement reconciliation compared
 * statements with the books, kept readable. New reconciliations are made on
 * the Bank reconciliation page.
 */
export async function reconciliationRunsPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requirePermissionPortable(ctx, societyId, "financials:read");
  const runs = await ctx.db.query("reconciliationRuns").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(500);
  const accounts = new Map<string, PortableDoc | null>();
  for (const run of runs) {
    const id = String(run.financialAccountId);
    if (!accounts.has(id)) {
      const account = await ctx.db.get(id, "financialAccounts");
      accounts.set(id, account && String(account.societyId) === societyId ? account : null);
    }
  }
  return runs
    .map((run) => {
      const account = accounts.get(String(run.financialAccountId));
      return {
        _id: String(run._id),
        statementDate: String(run.statementDate),
        accountId: String(run.financialAccountId),
        accountLabel: account ? (account.code ? `${String(account.code)} · ${String(account.name)}` : String(account.name)) : "Removed account",
        statementBalanceCents: Number(run.statementBalanceCents),
        bookBalanceCents: typeof run.bookBalanceCents === "number" ? run.bookBalanceCents : null,
        status: String(run.status),
        reconciledAtISO: typeof run.reconciledAtISO === "string" ? run.reconciledAtISO : null,
        notes: typeof run.notes === "string" ? run.notes : null,
      };
    })
    .sort((a, b) => b.statementDate.localeCompare(a.statementDate));
}

function reconciliationLedgerFingerprint(lines: any[], entries: Map<string, any>): string {
  return JSON.stringify(lines.map(line => {
    const entry = entries.get(String(line.journalEntryId));
    return [String(line._id), String(line.journalEntryId), line.side, line.amountCents,
      line.currency, line.programCode, entry?.date, entry?.updatedAtISO];
  }).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
}

// ---------------------------------------------------------------------------
// One bank transaction's journal entry: the preview the transaction panel
// shows, and keeping a posted entry in step with later edits.

type JournalPlanContext = { accounts: BackfillAccount[]; mappings: BackfillMapping[]; cashAccountByFeed: Map<string, string>; claimItc: boolean };

async function loadJournalPlanContext(ctx: PortableQueryCtx, societyId: string): Promise<JournalPlanContext> {
  const [accounts, mappings, cashAccountByFeed, salesTaxSettings] = await Promise.all([
    ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("accountingAccountMappings").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    cashLedgerAccounts(ctx, societyId),
    loadSalesTaxSettings(ctx, societyId),
  ]);
  return {
    cashAccountByFeed,
    claimItc: claimsItc(salesTaxSettings),
    accounts: accounts.map((row) => ({ _id: String(row._id), code: row.code, name: String(row.name ?? ""), accountType: String(row.accountType ?? ""), subtype: row.subtype })),
    mappings: mappings.map((row) => ({
      _id: String(row._id),
      status: String(row.status ?? ""),
      externalAccountId: row.externalAccountId,
      externalAccountCode: row.externalAccountCode,
      externalAccountName: row.externalAccountName,
      externalCategory: row.externalCategory,
      financialAccountId: String(row.financialAccountId),
    })),
  };
}

/** The fields of a stored transaction the posting planner reads. */
export function backfillTransactionOf(row: PortableDoc): BackfillTransaction & { externalId?: string } {
  return {
    _id: String(row._id),
    date: String(row.date ?? ""),
    description: row.description,
    amountCents: Number(row.amountCents) || 0,
    accountId: String(row.accountId ?? ""),
    category: row.category,
    categoryAccountExternalId: row.categoryAccountExternalId,
    accountingAccountId: row.accountingAccountId ? String(row.accountingAccountId) : undefined,
    fundRestrictionId: row.fundRestrictionId ? String(row.fundRestrictionId) : undefined,
    tagIds: Array.isArray(row.tagIds) ? row.tagIds.map(String) : undefined,
    lines: Array.isArray(row.lines) ? row.lines : undefined,
    externalId: row.externalId,
  };
}

/** The plan row for one transaction as if it were posted now (review choices aside). */
function planOneTransaction(context: JournalPlanContext, transaction: BackfillTransaction): { row: BackfillPlanRow; suspenseAccountId: string | null } {
  const plan = planTransactionBackfill({
    transactions: [transaction],
    accounts: context.accounts,
    mappings: context.mappings,
    postedTransactionIds: [],
    openingBalanceDate: null,
    includeBeforeOpening: true,
    cashAccountByFeed: context.cashAccountByFeed,
    salesTax: { claimItc: context.claimItc },
  });
  return { row: plan.rows[0], suspenseAccountId: plan.suspenseAccountId };
}

/** The live (not void) entries that posted this transaction, and their lines. */
export async function postedJournalForTransaction(ctx: PortableQueryCtx, transactionId: string) {
  const transaction = await ctx.db.get(transactionId, "financialTransactions");
  const releasedEntryIds = new Set<string>([...(transaction?.billPaymentRelease?.journalEntryIds ?? []), ...(transaction?.invoicePaymentRelease?.journalEntryIds ?? [])].map(String));
  const lines = await ctx.db
    .query("journalLines")
    .withIndex("by_financial_transaction", (q) => q.eq("financialTransactionId", transactionId))
    .collect();
  const entryIds = [...new Set(lines.map((line) => String(line.journalEntryId)))];
  const found = await Promise.all(entryIds.map((id) => ctx.db.get(id, "journalEntries")));
  const candidates = found.filter((entry): entry is PortableDoc => Boolean(entry) && entry?.status !== "void");
  // Dated bill-payment corrections preserve original journal lines for historical reports.
  // Their old bank association is released for current matching once the retained payment is reversed.
  const released = await Promise.all(candidates.map(async (entry) => {
    if (entry.societyId === transaction?.societyId && releasedEntryIds.has(String(entry._id))) return true;
    if (["invoice_payment", "invoice_refund"].includes(String(entry.source))) {
      const invoiceId = String(entry.sourceExternalId ?? "").match(/^invoice:(.*):payment:[^:]+$/)?.[1];
      if (!invoiceId) return false;
      const invoice = await ctx.db.get(invoiceId, "invoices");
      return Boolean(invoice && invoice.societyId === entry.societyId && (invoice.payments ?? []).some((payment: { journalEntryId?: string; reversedDate?: string }) => payment.journalEntryId === entry._id && Boolean(payment.reversedDate)));
    }
    if (entry.source !== "bill_payment") return false;
    const billId = String(entry.sourceExternalId ?? "").match(/^bill:(.*):payment:[^:]+$/)?.[1];
    if (!billId) return false;
    const bill = await ctx.db.get(billId, "bills");
    return Boolean(bill && bill.societyId === entry.societyId && (bill.payments ?? []).some((payment: { journalEntryId?: string; reversedDate?: string }) => payment.journalEntryId === entry._id && Boolean(payment.reversedDate)));
  }));
  const entries = candidates.filter((_, index) => !released[index]);
  const live = new Set(entries.map((entry) => String(entry._id)));
  return { entries, lines: lines.filter((line) => live.has(String(line.journalEntryId))) };
}

/** Suspense account stand-in for a preview made before the account exists. */
export const PENDING_SUSPENSE_ACCOUNT = "__suspense__";

/**
 * What posting this transaction would write (the bank line plus one line
 * per line item). Suspense lines name `PENDING_SUSPENSE_ACCOUNT` until the
 * suspense account exists.
 */
export async function previewTransactionJournal(ctx: PortableQueryCtx, transaction: PortableDoc) {
  const context = await loadJournalPlanContext(ctx, String(transaction.societyId));
  const planned = backfillTransactionOf(transaction);
  const { row, suspenseAccountId } = planOneTransaction(context, planned);
  if (row.status !== "post") return { status: row.status, lines: [] as TransactionJournalLine[] };
  return { status: row.status, lines: journalLinesForPlanRow(planned, row, suspenseAccountId ?? PENDING_SUSPENSE_ACCOUNT) };
}

export type TransactionJournalSyncResult = "unposted" | "external" | "unchanged" | "updated" | "reposted" | "locked";

/**
 * The books close date's refusal for changing a bank transaction whose own
 * journal entry (the one Backfill imports posted) is dated on or before the
 * close date, or would move there (`nextDate`); null when it may change.
 * Transactions nobody posted, or posted by another workflow (a bill payment,
 * a manual journal), never touch a journal entry here, so they are not
 * locked. Single edits throw this message; bulk edits, rule runs and Undo
 * skip the transaction and count it (`skippedLocked`). The close date is
 * read once per check function.
 */
/**
 * Reads each transaction's posted journal at most once in a mutation that
 * touches many lines (a rule run, a bulk edit): the books lock and the
 * journal sync share what was read. The sync forgets a transaction once it
 * rewrites its lines.
 */
export function createPostedJournalReader(ctx: PortableQueryCtx) {
  const cache = new Map<string, ReturnType<typeof postedJournalForTransaction>>();
  return {
    read(transactionId: string) {
      let hit = cache.get(transactionId);
      if (!hit) {
        hit = postedJournalForTransaction(ctx, transactionId);
        cache.set(transactionId, hit);
      }
      return hit;
    },
    forget(transactionId: string) {
      cache.delete(transactionId);
    },
  };
}
export type PostedJournalReader = ReturnType<typeof createPostedJournalReader>;

export function createTransactionBooksLock(ctx: PortableQueryCtx, societyId: string, journal?: PostedJournalReader) {
  let closeDate: string | null | undefined;
  return async (transactionId: string, nextDate?: string | null): Promise<string | null> => {
    if (closeDate === undefined) closeDate = await booksCloseDate(ctx, societyId);
    if (!closeDate) return null;
    const { entries } = journal ? await journal.read(transactionId) : await postedJournalForTransaction(ctx, transactionId);
    const entry = entries.find((row) => row.source === TRANSACTION_BACKFILL_SOURCE && row.status === "posted");
    if (!entry) return null;
    return closedBooksError(closeDate, [String(entry.date), nextDate], "edited");
  };
}

/** Throws the close-date refusal for a single edit of a posted bank transaction (see createTransactionBooksLock). */
export async function assertTransactionBooksOpen(ctx: PortableQueryCtx, societyId: string, transactionId: string, nextDate?: string | null) {
  const error = await createTransactionBooksLock(ctx, societyId)(transactionId, nextDate);
  if (error) throw new Error(error);
}

/**
 * Keeps a posted bank transaction's journal entry in step with its current
 * category, line items, fund and tags. Idempotent, and never posts twice: a
 * transaction nobody posted stays unposted (Backfill imports posts it), an
 * entry written elsewhere (a sync, a manual journal) is left alone, and the
 * transaction's own entry has its lines replaced in place. Changes to
 * accounts, amounts, funds or the date need the fiscal period to be open;
 * tags and descriptions are updated in place either way. The books close
 * date is a hard lock: an entry dated on or before it (or moving there) is
 * never touched, not even its tags. With `onLocked: "skip"` a closed period
 * or the close date leaves the entry as it is instead of failing (rule runs
 * and bulk edits; they check createTransactionBooksLock first and write
 * through patchTransactionWithJournal, so a skipped transaction is left as
 * it was and counted).
 */
export function createTransactionJournalSync(ctx: PortableMutationCtx, societyId: string, journal?: PostedJournalReader) {
  let context: JournalPlanContext | null = null;
  let closeDate: string | null | undefined;
  // Fiscal periods are read once per sync function (assertPeriodOpen's rule, without a collect per line).
  let periods: PortableDoc[] | undefined;
  const periodOpen = async (date: string) => {
    periods ??= await ctx.db.query("accountingFiscalPeriods").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
    const period = periods.find((row) => row.startDate <= date && row.endDate >= date) ?? null;
    if (period && period.status !== "open") throw new Error(`Fiscal period ${period.periodLabel} is ${period.status}; reopen it or post an approved adjustment.`);
    return period;
  };
  return async (transactionId: string, options: { onLocked?: "throw" | "skip" } = {}): Promise<TransactionJournalSyncResult> => {
    const { entries, lines } = journal ? await journal.read(transactionId) : await postedJournalForTransaction(ctx, transactionId);
    if (entries.length === 0) return "unposted";
    const entry = entries.find((row) => row.source === TRANSACTION_BACKFILL_SOURCE && row.status === "posted");
    if (!entry) return "external";
    const stored = await ctx.db.get(transactionId, "financialTransactions");
    if (!stored || String(stored.societyId) !== String(societyId)) return "unchanged";
    const transaction = backfillTransactionOf(stored);
    // Refuses (or skips) only when the entry would actually change.
    const lockedByBooks = async () => {
      if (closeDate === undefined) closeDate = await booksCloseDate(ctx, societyId);
      const error = closedBooksError(closeDate, [String(entry.date), transaction.date], "edited");
      if (error && options.onLocked !== "skip") throw new Error(error);
      return Boolean(error);
    };
    context ??= await loadJournalPlanContext(ctx, societyId);
    let { row, suspenseAccountId } = planOneTransaction(context, transaction);
    if (row.status !== "post") return "unchanged";
    if (!suspenseAccountId && row.lines.some((line) => line.offsetSource === "suspense")) {
      await ensureSuspenseAccount(ctx, societyId, context.accounts);
      context = await loadJournalPlanContext(ctx, societyId);
      ({ row, suspenseAccountId } = planOneTransaction(context, transaction));
    }
    const desired = journalLinesForPlanRow(transaction, row, suspenseAccountId);
    // Never write lines that don't balance (a split whose lines no longer add up to the bank amount).
    validateBalancedJournalLines(desired);
    const current = lines
      .filter((line) => String(line.journalEntryId) === String(entry._id))
      .sort((a, b) => Number(a.lineOrder) - Number(b.lineOrder));
    const sameShape =
      entry.date === transaction.date &&
      current.length === desired.length &&
      desired.every((line, index) =>
        String(current[index].accountId) === line.accountId &&
        current[index].amountCents === line.amountCents &&
        current[index].side === line.side &&
        String(current[index].fundRestrictionId ?? "") === String(line.fundRestrictionId ?? ""));
    const now = new Date().toISOString();
    if (sameShape) {
      const changes = desired
        .map((line, index) => ({ line, existing: current[index] }))
        .filter(({ line, existing }) => {
          const tagsBefore = JSON.stringify((Array.isArray(existing.tagIds) ? existing.tagIds : []).map(String).sort());
          const tagsAfter = JSON.stringify([...(line.tagIds ?? [])].sort());
          return existing.description !== line.description || tagsBefore !== tagsAfter;
        });
      if (changes.length === 0) return "unchanged";
      if (await lockedByBooks()) return "locked";
      journal?.forget(transactionId);
      for (const { line, existing } of changes) await ctx.db.patch(existing._id, { description: line.description, tagIds: line.tagIds, updatedAtISO: now });
      return "updated";
    }
    if (await lockedByBooks()) return "locked";
    let period: PortableDoc | null = null;
    try {
      await periodOpen(String(entry.date));
      period = await periodOpen(transaction.date);
    } catch (error) {
      if (options.onLocked === "skip") return "locked";
      throw error;
    }
    journal?.forget(transactionId);
    for (const line of current) await ctx.db.delete(line._id);
    for (const line of desired) {
      await ctx.db.insert("journalLines", {
        societyId,
        journalEntryId: entry._id,
        ...line,
        financialTransactionId: transactionId,
        createdAtISO: now,
        updatedAtISO: now,
      });
    }
    const keptFlags = (Array.isArray(entry.reviewFlags) ? entry.reviewFlags.map(String) : []).filter((flag) => flag !== SUSPENSE_FLAG);
    const flags = [...keptFlags, ...(row.lines.some((line) => line.offsetSource === "suspense") ? [SUSPENSE_FLAG] : [])];
    await ctx.db.patch(entry._id, {
      date: transaction.date,
      ...(period?._id ? { fiscalPeriodId: period._id } : {}),
      reviewFlags: flags.length ? flags : undefined,
      updatedAtISO: now,
    });
    return "reposted";
  };
}

/**
 * Patch a bank transaction and keep its posted journal entry in step, or do
 * neither: when the sync can't follow (the entry is inside the books close
 * date or a closed fiscal period) the patched fields are put back to `row`'s
 * values, so the register and the ledger never disagree. `row` is the
 * transaction as read before the patch. Bulk edits, rule runs and Undo skip
 * (false is returned; count it in `skippedLocked`); with `onLocked: "throw"`
 * a single edit gets the refusal instead.
 */
export async function patchTransactionWithJournal(
  ctx: PortableMutationCtx,
  sync: ReturnType<typeof createTransactionJournalSync>,
  row: PortableDoc,
  patch: Record<string, unknown>,
  options: { onLocked?: "throw" | "skip" } = {},
): Promise<boolean> {
  try { await assertNativePayrollBankPatch(ctx, row, patch); }
  catch (error) { if (options.onLocked === "throw") throw error; return false; }
  const revert = () => ctx.db.patch(row._id, Object.fromEntries(Object.keys(patch).map((field) => [field, row[field] ?? undefined])));
  await ctx.db.patch(row._id, patch);
  try {
    if ((await sync(String(row._id), { onLocked: options.onLocked ?? "skip" })) !== "locked") return true;
  } catch (error) {
    await revert();
    throw error;
  }
  await revert();
  return false;
}

/* ------------------------------------------------------------------------
 * Books: multi-period reports, the general ledger and journal registers, the
 * chart-of-accounts register and editor, voiding, and Books settings (start
 * date, accounting basis, close date). The computation lives in
 * shared/booksReports.ts; these handlers load the society's books and gate
 * access.
 * --------------------------------------------------------------------- */

type ReportFilterArg = { fund?: string; dimensions?: Array<{ kind: string; values: string[] }> };

async function loadBooks(ctx: PortableQueryCtx, societyId: string) {
  const [accounts, entries, lines] = await Promise.all([
    ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("journalEntries").withIndex("by_society", (q) => q.eq("societyId", societyId)).omitFields("rawJson").collect(),
    ctx.db.query("journalLines").withIndex("by_society", (q) => q.eq("societyId", societyId)).omitFields("rawJson").collect(),
  ]);
  return { accounts: accounts as BooksAccount[], entries: entries as BooksEntry[], lines: lines as BooksLine[] };
}

function requireBasis(value: string | undefined, fallback: AccountingBasis): AccountingBasis {
  if (value === undefined) return fallback;
  if (!(ACCOUNTING_BASES as readonly string[]).includes(value)) throw new Error("Accounting basis must be cash or accrual.");
  return value as AccountingBasis;
}

function requireDate(value: string | undefined | null, label: string) {
  if (value == null || value === "") return undefined;
  if (!isIsoDate(value)) throw new Error(`${label} must be a valid date (YYYY-MM-DD).`);
  return value;
}

function lineFilter(filter: ReportFilterArg | undefined): ReportLineFilter | undefined {
  if (!filter) return undefined;
  validateLineFilter(filter);
  return filter;
}

/** Books settings with defaults, plus the facts the settings page explains (fiscal year, last closed period). */
export async function booksSettingsPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const [settings, society, periods, entries] = await Promise.all([
    booksSettingsRow(ctx, societyId),
    ctx.db.get(societyId),
    ctx.db.query("accountingFiscalPeriods").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    // Hosted storage orders by this index. Local stores intentionally order by creation,
    // so calculate their minimum locally instead of relying on an index-name hint.
    ctx.principal.runtime === "convex-hosted"
      ? ctx.db.query("journalEntries").withIndex("by_society_status_date", (q) => q.eq("societyId", societyId).eq("status", "posted")).order("asc").take(1)
      : ctx.db.query("journalEntries").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "posted")).collect(),
  ]);
  const setBy = settings?.closeDateSetByUserId ? await ctx.db.get(settings.closeDateSetByUserId, "users") : null;
  const closedPeriods = periods.filter((period) => period.status === "closed").sort((a, b) => String(b.endDate).localeCompare(String(a.endDate)));
  const firstEntryDate = entries.reduce<string | null>((min, entry) => (min == null || entry.date < min ? entry.date : min), null);
  const fiscalYearEnd = typeof society?.fiscalYearEnd === "string" ? society.fiscalYearEnd : null;
  return {
    _id: settings?._id ?? null,
    configured: Boolean(settings),
    booksStartDate: settings?.booksStartDate ?? null,
    accountingBasis: settings?.accountingBasis === "cash" ? "cash" : "accrual",
    closeDate: settings?.closeDate ?? null,
    closeDateSetAtISO: settings?.closeDateSetAtISO ?? null,
    closeDateSetByName: setBy ? String(setBy.displayName ?? setBy.email ?? "") || null : null,
    fiscalYearEnd,
    fiscalStartMonth: fiscalYearStartMonth(fiscalYearEnd),
    // Where fiscal-period records exist they decide a fiscal year's dates (shared/fiscalYearWindow.ts).
    fiscalPeriods: periods.map((period) => ({ fiscalYear: typeof period.fiscalYear === "string" ? period.fiscalYear : undefined, startDate: String(period.startDate), endDate: String(period.endDate) })),
    firstEntryDate,
    lastClosedPeriod: closedPeriods[0] ? { _id: closedPeriods[0]._id, periodLabel: closedPeriods[0].periodLabel, startDate: closedPeriods[0].startDate, endDate: closedPeriods[0].endDate } : null,
    closedPeriodCount: closedPeriods.length,
  };
}

/**
 * Save Books settings. The start date and basis need finance settings access
 * (financials:manage); moving the close date (the hard lock) needs
 * financials:close. `null` clears a date.
 */
export async function updateBooksSettingsPortable(
  ctx: PortableMutationCtx,
  args: { societyId: string; booksStartDate?: string | null; accountingBasis?: string; closeDate?: string | null; overrideReason?: string; actingUserId?: string },
) {
  const settings = await booksSettingsRow(ctx, args.societyId);
  let lockReason: string | undefined;
  // The start date and basis are finance setup; moving the lock is a close.
  if (args.booksStartDate !== undefined || args.accountingBasis !== undefined) {
    await requireFinancePermission(ctx, args.societyId, "financials:manage", args.actingUserId);
  }
  const now = new Date().toISOString();
  const patch: Record<string, string | undefined> = { updatedAtISO: now };
  if (args.booksStartDate !== undefined) patch.booksStartDate = requireDate(args.booksStartDate, "Books start date");
  if (args.accountingBasis !== undefined) patch.accountingBasis = requireBasis(args.accountingBasis, "accrual");
  if (args.closeDate !== undefined && (args.closeDate ?? undefined) !== (settings?.closeDate ?? undefined)) {
    await requireFinancePermission(ctx, args.societyId, "financials:close", args.actingUserId);
    const closeDate = requireDate(args.closeDate, "Close date");
    if (closeDate && closeDate > todayDateOnly()) throw new Error("The close date can't be in the future. Lock the books once a period has ended.");
    // Locking further forward runs the same readiness list as closing a fiscal
    // period (from the day after the old close date): past a warning it needs a
    // reason, kept in the books change log.
    if (closeDate && (!settings?.closeDate || closeDate > settings.closeDate)) {
      const from = settings?.closeDate ? addDaysToDateOnly(settings.closeDate, 1) ?? undefined : undefined;
      const readiness = await computeCloseReadiness(ctx, args.societyId, from, closeDate);
      const reason = String(args.overrideReason ?? "").trim();
      if (readiness.warningCount > 0 && reason.length < 3) {
        throw new Error(`The books aren't ready to lock through ${closeDate}: ${readiness.warningCount === 1 ? "one item needs" : `${readiness.warningCount} items need`} attention (${readinessWarnings(readiness.items).map((item) => item.label).join("; ")}). Fix them, or give a reason to lock anyway.`);
      }
      if (readiness.warningCount > 0) lockReason = overrideNote(readiness.items, reason);
    }
    patch.closeDate = closeDate;
    patch.closeDateSetAtISO = now;
    patch.closeDateSetByUserId = (await principalUserId(ctx, args.societyId)) ?? undefined;
  }
  const settingsId = settings
    ? (await ctx.db.patch(settings._id, patch), settings._id)
    : await ctx.db.insert("booksSettings", { societyId: args.societyId, ...patch, createdAtISO: now });
  const log = createLedgerChangeRecorder(ctx, args.societyId);
  if ("closeDate" in patch) {
    const before = settings?.closeDate ?? null;
    const after = patch.closeDate ?? null;
    const unlocking = !after || (before !== null && after < before);
    await log({
      recordTable: "booksSettings",
      recordId: settingsId,
      action: unlocking ? "unlocked" : "locked",
      summary: after ? `${unlocking ? "Moved the books lock back" : "Locked the books"} to ${after}` : "Removed the books lock",
      reason: lockReason,
      ledgerDates: [before, after],
      before: { closeDate: before },
      after: { closeDate: after },
    });
  }
  if (patch.booksStartDate !== undefined || patch.accountingBasis !== undefined) {
    await log({
      recordTable: "booksSettings",
      recordId: settingsId,
      action: "edited",
      summary: "Changed the books start date or accounting basis",
      ledgerDates: [patch.booksStartDate, settings?.booksStartDate],
      before: { booksStartDate: settings?.booksStartDate ?? null, accountingBasis: settings?.accountingBasis ?? null },
      after: { booksStartDate: patch.booksStartDate ?? settings?.booksStartDate ?? null, accountingBasis: patch.accountingBasis ?? settings?.accountingBasis ?? null },
    });
  }
  return settingsId;
}

/**
 * One multi-period report (balance sheet, statement of operations or cash
 * flow). Basis defaults to Books settings; `filter` narrows lines by fund and
 * by dimensions (programCode now, tag ids once lines carry them).
 */
export async function booksReportPortable(
  ctx: PortableQueryCtx,
  args: { societyId: string; report: string; from: string; to: string; frequency: string; basis?: string; currency?: string; filter?: ReportFilterArg; asOf?: string },
) {
  await requireSocietyMembership(ctx, args.societyId);
  if (!(BOOKS_REPORT_KINDS as readonly string[]).includes(args.report)) throw new Error("Unsupported report.");
  if (!(REPORT_FREQUENCIES as readonly string[]).includes(args.frequency)) throw new Error("Choose monthly, quarterly or yearly columns.");
  const filter = lineFilter(args.filter);
  const [fiscalCalendar, defaultBasis, generation] = await Promise.all([fiscalYearContext(ctx, args.societyId), booksAccountingBasis(ctx, args.societyId), readyGeneration(ctx, args.societyId)]);
  const periods = buildReportPeriods({
    from: args.from,
    to: args.to,
    frequency: args.frequency as ReportFrequency,
    today: requireDate(args.asOf, "Report date") ?? todayDateOnly(),
    fiscalCalendar,
  });
  // The statements come from the stored monthly balances (and, for the cash
  // flow statement, the stored cash movements) once they are built and
  // checked, with filters by fund or program; other filters read every line.
  if (generation !== null && rollupServesFilter(filter)) {
    const ledger = await storedLedgerFor(ctx, args.societyId, { boundaries: reportBoundaries(periods), cash: args.report === "cash_flow" });
    if (ledger && !statementServed(args.report as BooksReportKind, filter, ledger)) {
      return storedStatement(args.report as BooksReportKind, { basis: requireBasis(args.basis, defaultBasis), currency: args.currency, filter, periods }, ledger);
    }
  }
  const books = await loadBooks(ctx, args.societyId);
  return buildBooksReport(args.report as BooksReportKind, {
    ...books,
    periods,
    basis: requireBasis(args.basis, defaultBasis),
    currency: args.currency,
    filter,
  });
}

/** The journal lines behind one report amount, on the report's basis and filter. */
export async function booksReportLinesPortable(
  ctx: PortableQueryCtx,
  args: { societyId: string; accountIds: string[]; scope: string; from?: string; to: string; basis?: string; currency?: string; filter?: ReportFilterArg },
) {
  await requireSocietyMembership(ctx, args.societyId);
  // Ownership before argument checks, so another organization's account ids
  // read as not found whatever else the call gets wrong.
  for (const id of args.accountIds) await getOwned(ctx, "financialAccounts", id, args.societyId);
  if (!["balance", "period", "cash"].includes(args.scope)) throw new Error("Unsupported drilldown.");
  const [books, defaultBasis] = await Promise.all([loadBooks(ctx, args.societyId), booksAccountingBasis(ctx, args.societyId)]);
  return reportDrillLines({
    ...books,
    basis: requireBasis(args.basis, defaultBasis),
    currency: args.currency,
    filter: lineFilter(args.filter),
    accountIds: args.accountIds,
    scope: args.scope as "balance" | "period" | "cash",
    start: requireDate(args.from, "From date") ?? null,
    end: requireDate(args.to, "To date") as string,
  });
}

/**
 * General ledger for a date range with contra accounts and counterparties;
 * filtered to one account it adds the opening balance and a running balance.
 */
export async function generalLedgerReportPortable(
  ctx: PortableQueryCtx,
  args: { societyId: string; from: string; to: string; accountId?: string; basis?: string; currency?: string; filter?: ReportFilterArg; limit?: number },
) {
  await requireSocietyMembership(ctx, args.societyId);
  if (args.accountId) await getOwned(ctx, "financialAccounts", args.accountId, args.societyId);
  const [books, defaultBasis, counterparties, transactions] = await Promise.all([
    loadBooks(ctx, args.societyId),
    booksAccountingBasis(ctx, args.societyId),
    ctx.db.query("accountingCounterparties").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect(),
    ctx.db.query("financialTransactions").withIndex("by_society_date", (q) => q.eq("societyId", args.societyId)).collect(),
  ]);
  return buildGeneralLedgerReport({
    ...books,
    basis: requireBasis(args.basis, defaultBasis),
    currency: args.currency ?? defaultReportCurrency(books.accounts, books.lines),
    filter: lineFilter(args.filter),
    from: args.from,
    to: args.to,
    accountId: args.accountId,
    counterpartyNames: new Map(counterparties.map((row) => [String(row._id), String(row.name)])),
    transactionCounterparties: new Map(transactions.filter((row) => row.counterparty).map((row) => [String(row._id), String(row.counterparty)])),
    limit: args.limit,
  });
}

/** Every journal entry with its debit and credit accounts and total, newest first. */
export async function journalEntryRegisterPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const [books, closeDate] = await Promise.all([loadBooks(ctx, societyId), booksCloseDate(ctx, societyId)]);
  return { closeDate, rows: buildJournalRegister({ ...books, closeDate }) };
}

/** The chart of accounts with normal balance, opening balance and posted balance per account. */
export async function chartOfAccountsRegisterPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  // Balances and line counts from the stored balances once built and checked,
  // with the opening amounts from the opening-balance entries; else every line.
  const generation = await readyGeneration(ctx, societyId);
  if (generation !== null) {
    const [accounts, rows, basis, openingEntries] = await Promise.all([
      ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
      balanceRows(ctx, societyId, generation),
      booksAccountingBasis(ctx, societyId),
      ctx.db.query("journalEntries").withIndex("by_society_source", (q) => q.eq("societyId", societyId).eq("source", "opening_balance")).omitFields("rawJson").collect(),
    ]);
    const openingLines = (await Promise.all(openingEntries.map((entry) => ctx.db.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", String(entry._id))).omitFields("rawJson").collect()))).flat();
    const totals = rollupChartTotals(rows, basis, { entries: openingEntries as BooksEntry[], lines: openingLines as BooksLine[] });
    if (totals) return chartRegisterRows(accounts as BooksAccount[], totals).sort((a, b) => String(a.code ?? "").localeCompare(String(b.code ?? "")) || a.name.localeCompare(b.name));
  }
  const [books, basis] = await Promise.all([loadBooks(ctx, societyId), booksAccountingBasis(ctx, societyId)]);
  return buildChartRegister({ ...books, basis }).sort((a, b) => String(a.code ?? "").localeCompare(String(b.code ?? "")) || a.name.localeCompare(b.name));
}

const CHART_ACCOUNT_TYPES = ["Asset", "Bank", "Liability", "Credit", "Equity", "Income", "Expense"] as const;

/**
 * Add or edit a chart account. Codes are unique per society. An account with
 * posted lines keeps its statement section (moving it would silently move
 * those amounts); reclassify with a journal entry instead.
 */
export async function upsertChartAccountPortable(
  ctx: PortableMutationCtx,
  args: {
    id?: string;
    societyId: string;
    code?: string;
    name: string;
    accountType: string;
    subtype?: string;
    /** A subtype from the fixed list (shared/accountSubtypes.ts); "" clears it. Left out, the current one stays. */
    statementSubtype?: string;
    normalBalance?: string;
    currency?: string;
    parentAccountId?: string;
    actingUserId?: string;
  },
) {
  await requireFinancePermission(ctx, args.societyId, "financials:write", args.actingUserId);
  const existing = args.id ? await getOwned(ctx, "financialAccounts", args.id, args.societyId) : null;
  if (existing && existing.subtype && SYSTEM_ACCOUNT_SUBTYPES.has(String(existing.subtype)) && accountSection(existing.accountType) !== accountSection(args.accountType)) {
    throw new Error("The books post to this account automatically, so it stays in its statement section.");
  }
  if (args.statementSubtype && !isSubtypeForType(args.statementSubtype, args.accountType)) {
    throw new Error("Choose a subtype that fits the account type.");
  }
  if (args.parentAccountId) await getOwned(ctx, "financialAccounts", args.parentAccountId, args.societyId);
  requireOption(args.accountType, CHART_ACCOUNT_TYPES, "Account type");
  if (args.normalBalance) requireOption(args.normalBalance, NORMAL_BALANCES, "Normal balance");
  const name = args.name.trim();
  const code = args.code?.trim() || undefined;
  if (!name) throw new Error("Give the account a name.");
  if (code && !/^[A-Za-z0-9.\-]{1,12}$/.test(code)) throw new Error("Use up to 12 letters, digits, dots or dashes for the code.");
  const accounts = await ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect();
  if (code && accounts.some((account) => account.code === code && String(account._id) !== String(args.id ?? ""))) {
    throw new Error(`Account code ${code} is already used.`);
  }
  const currency = args.currency?.trim().toUpperCase() || existing?.currency || accounts.find((account) => account.currency)?.currency || "CAD";
  if (existing) await assertNativePayrollBankAccountPatch(ctx, existing, { currency, accountType: args.accountType });
  if (existing && accountSection(existing.accountType) !== accountSection(args.accountType)) {
    const posted = await ctx.db.query("journalLines").withIndex("by_account", (q) => q.eq("accountId", args.id)).first();
    if (posted) throw new Error("This account has journal lines, so it stays in its statement section. Create a new account and move the balance with a journal entry.");
  }
  if (existing && existing.currency !== currency) {
    const posted = await ctx.db.query("journalLines").withIndex("by_account", (q) => q.eq("accountId", args.id)).first();
    if (posted) throw new Error("This account has journal lines, so its currency can't change.");
  }
  const normalBalance = args.normalBalance ?? (["Liability", "Credit", "Equity", "Income"].includes(args.accountType) ? "credit" : "debit");
  const candidate = { _id: String(args.id ?? "__new"), code, name, accountType: args.accountType, currency, parentAccountId: args.parentAccountId ?? null };
  const chart: HierarchyAccount[] = [
    ...accounts
      .filter((account) => String(account._id) !== String(args.id ?? ""))
      .map((account) => ({ _id: String(account._id), code: account.code, name: String(account.name), accountType: String(account.accountType), currency: account.currency, parentAccountId: account.parentAccountId ? String(account.parentAccountId) : null })),
    candidate,
  ];
  const parentError = args.parentAccountId ? accountParentError(chart, candidate._id, String(args.parentAccountId)) : null;
  if (parentError) throw new Error(parentError);
  // The free-text subtype is how the books find system accounts, so an edit that
  // doesn't send one keeps it. A picked subtype that no longer fits the type is dropped.
  const keptStatementSubtype = existing?.statementSubtype && isSubtypeForType(String(existing.statementSubtype), args.accountType) ? String(existing.statementSubtype) : undefined;
  const fields = {
    code,
    name,
    accountType: args.accountType,
    subtype: args.subtype !== undefined ? args.subtype.trim() || undefined : existing?.subtype ?? undefined,
    statementSubtype: args.statementSubtype !== undefined ? args.statementSubtype || undefined : keptStatementSubtype,
    normalBalance,
    currency,
    parentAccountId: args.parentAccountId || undefined,
  };
  if (existing) {
    await ctx.db.patch(String(existing._id), fields);
    await recordLedgerChange(ctx, args.societyId, {
      recordTable: "financialAccounts",
      recordId: String(existing._id),
      recordLabel: `${code ? `${code} ` : ""}${name}`,
      action: "edited",
      summary: `Edited account ${code ? `${code} ` : ""}${name}`,
      ledgerDates: [],
      before: existing,
      after: await ctx.db.get(String(existing._id), "financialAccounts"),
    });
    return String(existing._id);
  }
  const connections = await ctx.db.query("financialConnections").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect();
  const connectionId =
    connections.find((row) => row.provider === SOCIETYER_CONNECTION_PROVIDER)?._id ??
    (await ctx.db.insert("financialConnections", {
      societyId: args.societyId,
      provider: SOCIETYER_CONNECTION_PROVIDER,
      status: "connected",
      accountLabel: "Societyer internal ledger",
      syncMode: "internal",
      connectedAtISO: new Date().toISOString(),
      demo: false,
    }));
  const accountId = await ctx.db.insert("financialAccounts", {
    societyId: args.societyId,
    connectionId,
    externalId: `societyer:${code ?? `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now().toString(36)}`}`,
    ...fields,
    balanceCents: 0,
    isRestricted: false,
    sourceSystem: SOCIETYER_CONNECTION_PROVIDER,
  });
  await recordLedgerChange(ctx, args.societyId, {
    recordTable: "financialAccounts",
    recordId: accountId,
    recordLabel: `${code ? `${code} ` : ""}${name}`,
    action: "created",
    summary: `Added account ${code ? `${code} ` : ""}${name}`,
    ledgerDates: [],
    after: await ctx.db.get(accountId, "financialAccounts"),
  });
  return accountId;
}

/** Settings rows that name ledger accounts the books post to (invoice, payroll, online payment and grant deferral settings). */
const ACCOUNT_SETTINGS_TABLES: ReadonlyArray<{ table: string; label: string }> = [
  { table: "invoiceSettings", label: "invoice settings" },
  { table: "payrollSettings", label: "payroll settings" },
  { table: "stripeConnections", label: "online payment settings" },
  { table: "grantDeferralSettings", label: "grant deferral settings" },
];

/** What refers to a ledger account, read by index with small limits. */
async function chartAccountUsage(ctx: PortableQueryCtx, societyId: string, account: PortableDoc) {
  const id = String(account._id);
  const [line, transaction, mappings, children, ...settings] = await Promise.all([
    ctx.db.query("journalLines").withIndex("by_account", (q) => q.eq("accountId", id)).first(),
    ctx.db.query("financialTransactions").withIndex("by_account", (q) => q.eq("accountId", id)).first(),
    ctx.db.query("accountingAccountMappings").withIndex("by_account", (q) => q.eq("financialAccountId", id)).take(50),
    ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ...ACCOUNT_SETTINGS_TABLES.map(({ table }) => ctx.db.query(table).withIndex("by_society", (q) => q.eq("societyId", societyId)).take(5)),
  ]);
  const settingsLabels = ACCOUNT_SETTINGS_TABLES.filter((_, index) => (settings[index] as PortableDoc[]).some((row) => JSON.stringify(row).includes(`"${id}"`))).map((entry) => entry.label);
  return {
    hasLines: Boolean(line),
    hasTransactions: Boolean(transaction),
    activeMappings: (mappings as PortableDoc[]).filter((row) => row.status !== "inactive").length,
    children: (children as PortableDoc[]).filter((row) => String(row.parentAccountId ?? "") === id && !row.archivedAtISO).length,
    settingsLabels,
  };
}

function chartAccountLabel(account: PortableDoc) {
  return `${account.code ? `${account.code} ` : ""}${account.name}`;
}

/**
 * Archive a ledger account (or restore it). An archived account is hidden
 * from account pickers but stays in every report for the periods it has
 * lines in. Accounts the books post to automatically, bank and card
 * accounts, accounts named in settings or categorization mappings, and
 * parents of active sub-accounts can't be archived.
 */
export async function setChartAccountArchivedPortable(
  ctx: PortableMutationCtx,
  args: { id: string; archived: boolean; actingUserId?: string },
) {
  const account = await requireOwnedRow(ctx, "financialAccounts", args.id);
  const societyId = String(account.societyId);
  await requireFinancePermission(ctx, societyId, "financials:write", args.actingUserId);
  if (Boolean(account.archivedAtISO) === args.archived) return args.id;
  if (args.archived) {
    const reason = systemAccountReason({ accountType: String(account.accountType), subtype: account.subtype, name: account.name });
    if (reason) throw new Error(reason);
    const usage = await chartAccountUsage(ctx, societyId, account);
    if (usage.children) throw new Error("Archive or move this account's sub-accounts first.");
    if (usage.settingsLabels.length) throw new Error(`This account is chosen in ${usage.settingsLabels.join(" and ")}. Pick another account there first.`);
    if (usage.activeMappings) throw new Error("Categorization mappings still post to this account. Point them at another account first.");
  }
  const now = new Date().toISOString();
  const before = account;
  await ctx.db.patch(args.id, args.archived
    ? { archivedAtISO: now, archivedByUserId: (await principalUserId(ctx, societyId)) ?? undefined }
    : { archivedAtISO: undefined, archivedByUserId: undefined });
  await recordLedgerChange(ctx, societyId, {
    recordTable: "financialAccounts",
    recordId: args.id,
    recordLabel: chartAccountLabel(account),
    action: args.archived ? "archived" : "restored",
    summary: `${args.archived ? "Archived" : "Restored"} account ${chartAccountLabel(account)}`,
    ledgerDates: [],
    before,
    after: await ctx.db.get(args.id, "financialAccounts"),
  });
  return args.id;
}

/**
 * Delete a ledger account that was never used: no journal lines, no bank
 * transactions, no sub-accounts, nothing in settings or mappings pointing at
 * it, and not one the books need. Anything else is archived instead.
 */
export async function deleteChartAccountPortable(ctx: PortableMutationCtx, args: { id: string; actingUserId?: string }) {
  const account = await requireOwnedRow(ctx, "financialAccounts", args.id);
  const societyId = String(account.societyId);
  await requireFinancePermission(ctx, societyId, "financials:write", args.actingUserId);
  const reason = systemAccountReason({ accountType: String(account.accountType), subtype: account.subtype, name: account.name });
  if (reason) throw new Error(reason);
  const usage = await chartAccountUsage(ctx, societyId, account);
  const all = await ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect();
  if (all.some((row) => String(row.parentAccountId ?? "") === args.id)) throw new Error("This account has sub-accounts. Move or delete them first.");
  if (usage.hasLines) throw new Error("This account has journal lines, so it can't be deleted. Archive it instead: it leaves the pickers and stays in past reports.");
  if (usage.hasTransactions) throw new Error("Bank transactions are recorded against this account, so it can't be deleted. Archive it instead.");
  if (usage.settingsLabels.length) throw new Error(`This account is chosen in ${usage.settingsLabels.join(" and ")}. Pick another account there first.`);
  if (usage.activeMappings) throw new Error("Categorization mappings still post to this account. Point them at another account first.");
  await recordLedgerChange(ctx, societyId, {
    recordTable: "financialAccounts",
    recordId: args.id,
    recordLabel: chartAccountLabel(account),
    action: "deleted",
    summary: `Deleted unused account ${chartAccountLabel(account)}`,
    ledgerDates: [],
    before: account,
  });
  await ctx.db.delete(args.id);
  return args.id;
}

/**
 * Confirm subtypes for several accounts at once (the "guessed" list on the
 * chart of accounts): each id gets the given subtype from the fixed list.
 */
export async function confirmAccountSubtypesPortable(
  ctx: PortableMutationCtx,
  args: { societyId: string; items: Array<{ id: string; statementSubtype: string }>; actingUserId?: string },
) {
  await requireFinancePermission(ctx, args.societyId, "financials:write", args.actingUserId);
  if (args.items.length > 300) throw new Error("Confirm at most 300 accounts at a time.");
  const accounts = await Promise.all(args.items.map((item) => getOwned(ctx, "financialAccounts", item.id, args.societyId)));
  let changed = 0;
  for (const [index, item] of args.items.entries()) {
    const account = accounts[index];
    if (!account) throw new Error("Account not found.");
    if (!isSubtypeForType(item.statementSubtype, String(account.accountType))) throw new Error(`Choose a subtype that fits ${chartAccountLabel(account)}.`);
    if (account.statementSubtype === item.statementSubtype) continue;
    await ctx.db.patch(item.id, { statementSubtype: item.statementSubtype });
    changed += 1;
  }
  if (changed) {
    await recordLedgerChange(ctx, args.societyId, {
      recordTable: "financialAccounts",
      recordId: args.items[0]?.id ?? "",
      recordLabel: "Chart of accounts",
      action: "edited",
      summary: `Confirmed the subtype of ${changed} ${changed === 1 ? "account" : "accounts"}`,
      ledgerDates: [],
    });
  }
  return changed;
}

/**
 * Void a journal entry: it stays on record with its lines but leaves every
 * report. Entries posted from bank transactions, claims or other sources are
 * voided where they came from, and nothing dated on or before the close date
 * can be voided.
 */
export async function voidJournalEntryPortable(
  ctx: PortableMutationCtx,
  { id, reason, actingUserId }: { id: string; reason?: string; actingUserId?: string },
) {
  const entry = await requireOwnedRow(ctx, "journalEntries", id);
  const societyId = String(entry.societyId);
  await requireFinancePermission(ctx, societyId, "financials:write", actingUserId);
  if (entry.status === "void") return id;
  if (!EDITABLE_JOURNAL_SOURCES.includes(String(entry.source))) {
    throw new Error("Only manual journal entries can be voided here. Undo an imported or posted-from-source entry where it came from.");
  }
  await assertPeriodOpen(ctx, { societyId, date: String(entry.date) });
  await assertBooksOpen(ctx, societyId, [entry.date], "voided");
  const before = await loadJournalForLog(ctx, id);
  const now = new Date().toISOString();
  await ctx.db.patch(id, {
    status: "void",
    voidedAtISO: now,
    memo: reason?.trim() ? `${entry.memo} (void: ${reason.trim()})` : entry.memo,
    updatedAtISO: now,
  });
  const after = await loadJournalForLog(ctx, id);
  await recordLedgerChange(ctx, societyId, {
    recordTable: "journalEntries",
    recordId: id,
    recordLabel: journalLabel(entry),
    action: "voided",
    summary: `Voided journal entry ${journalLabel(entry)}`,
    reason,
    ledgerDates: [entry.date],
    before: before ? journalSnapshot(before.entry, before.lines) : undefined,
    after: after ? journalSnapshot(after.entry, after.lines) : undefined,
  });
  return id;
}

/**
 * Reverse a posted entry: a new entry with the same accounts, funds and
 * amounts on the opposite sides, dated `date` (today by default) so the
 * correction lands in an open period while the original stays as reported.
 * This is how a posted entry in a closed period is corrected (no silent edits).
 */
export async function reverseJournalEntryPortable(
  ctx: PortableMutationCtx,
  { id, date, reason, actingUserId }: { id: string; date?: string; reason: string; actingUserId?: string },
) {
  const entry = await requireOwnedRow(ctx, "journalEntries", id);
  const societyId = String(entry.societyId);
  await requireFinancePermission(ctx, societyId, "financials:write", actingUserId);
  if (entry.status !== "posted") throw new Error("Only a posted entry can be reversed.");
  if (!EDITABLE_JOURNAL_SOURCES.includes(String(entry.source))) {
    throw new Error("Only manual journal entries and adjustments are reversed here. Undo an imported or posted-from-source entry where it came from.");
  }
  if (entry.reversedByEntryId) throw new Error("This entry has already been reversed.");
  const why = String(reason ?? "").trim();
  if (why.length < 3) throw new Error("Say why the entry is being reversed.");
  const reversalDate = requireDate(date ?? todayDateOnly(), "Reversal date") ?? todayDateOnly();
  if (reversalDate < String(entry.date)) throw new Error("A reversal can't be dated before the entry it reverses.");
  await assertBooksOpen(ctx, societyId, [reversalDate], "posted");
  const period = await assertPeriodOpen(ctx, { societyId, date: reversalDate });
  const original = await loadJournalForLog(ctx, id);
  const lines = [...(original?.lines ?? [])].sort((a, b) => Number(a.lineOrder ?? 0) - Number(b.lineOrder ?? 0));
  validateJournalLines(lines.map((line) => ({ amountCents: Number(line.amountCents), side: line.side === "debit" ? "credit" : "debit" })));
  const now = new Date().toISOString();
  const reversalId = await ctx.db.insert("journalEntries", {
    societyId,
    ...(period?._id ? { fiscalPeriodId: period._id } : {}),
    // Like every entry, the fiscal-year label follows the date (shared/fiscalYearWindow.ts).
    fiscalYear: await fiscalYearLabelFor(ctx, societyId, reversalDate),
    date: reversalDate,
    memo: `Reversal of ${journalLabel(entry)}: ${why}`.slice(0, 500),
    source: "adjustment",
    status: "posted",
    ...(entry.basis ? { basis: entry.basis } : {}),
    reversesEntryId: id,
    createdByUserId: await principalUserId(ctx, societyId),
    postedByUserId: (await principalUserId(ctx, societyId)) ?? undefined,
    postedAtISO: now,
    createdAtISO: now,
    updatedAtISO: now,
  });
  for (const [index, line] of lines.entries()) {
    const { _id, _creationTime, journalEntryId: _entry, createdAtISO: _created, updatedAtISO: _updated, lineOrder: _order, financialTransactionId: _txn, transactionCandidateId: _candidate, ...rest } = line;
    await ctx.db.insert("journalLines", {
      ...rest,
      societyId,
      journalEntryId: reversalId,
      lineOrder: index,
      side: line.side === "debit" ? "credit" : "debit",
      createdAtISO: now,
      updatedAtISO: now,
    });
  }
  await ctx.db.patch(id, { reversedByEntryId: reversalId, updatedAtISO: now });
  const log = createLedgerChangeRecorder(ctx, societyId);
  await log({
    recordTable: "journalEntries",
    recordId: id,
    recordLabel: journalLabel(entry),
    action: "reversed",
    summary: `Reversed journal entry ${journalLabel(entry)} on ${reversalDate}`,
    reason: why,
    ledgerDates: [entry.date, reversalDate],
    before: original ? journalSnapshot(original.entry, original.lines) : undefined,
  });
  const reversal = await loadJournalForLog(ctx, reversalId);
  await log({
    recordTable: "journalEntries",
    recordId: reversalId,
    recordLabel: `Reversal of ${journalLabel(entry)}`,
    action: "posted",
    summary: `Posted the reversal of ${journalLabel(entry)}`,
    reason: why,
    ledgerDates: [reversalDate],
    after: reversal ? journalSnapshot(reversal.entry, reversal.lines) : undefined,
  });
  return reversalId;
}
