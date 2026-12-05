/**
 * PORTABLE FUNCTIONS: small, bounded reads behind the finance home screens.
 *
 * - `needsYou`: the "Needs you" counts (shared/financeNeedsYou.ts). Every
 *   source reads through an index with a limit and caps its count, so the
 *   query stays cheap on a workspace with tens of thousands of rows and only
 *   re-runs when one of those narrow ranges changes.
 * - `budgetYear`: the budget fiscal year Financials reports on, without the
 *   whole-books summary.
 * - `referenceNames`: chart account and fund names for the transactions
 *   table, without the rules workspace (which carries every transaction).
 * - `transactionsByIds`: fresh copies of a few bank lines, so the
 *   transactions table can reconcile its snapshot after an edit.
 * - `accountHistory`: one bank account's money in and out per month, its
 *   statement imports and its reconciliations, for the account panel.
 */
import type { PortableDoc, PortableQueryCtx } from "../portable/ctx";
import { requirePermissionPortable, principalHasPermission, type Permission } from "./permissions";
import { resolutionCalendarDate, resolutionTimeZone } from "../writtenResolutionEvidence";
import {
  accountsBehindOnReconciliation,
  addCalendarDays,
  addNeedsYouAmount,
  cappedCount,
  endOfPreviousMonth,
  NEEDS_YOU_CAP,
  type NeedsYouAmount,
  type NeedsYouCount,
  type NeedsYouCounts,
  type NeedsYouKey,
  type NeedsYouResult,
} from "../financeNeedsYou";
import { waitingForMePortable } from "./financeNotifications";
import { pendingRequestCountPortable } from "./payrollSelfService";
import { payrollCalculationTodos } from "./payrollHome";
import { CALCULATED_RUN_SOURCE, REGISTER_RUN_SOURCE, payrollPostingStart, registerRunKey } from "./payrollLedgerPosting";
import { payRunAwaitingBooks, payRunExpectedInBooks, payRunStatus } from "../payrollLabels";
import { deriveInvoiceStatus, paidCents, partyKey } from "../invoicing";
import { customersWithCreditForOverdue } from "../customerCredits";
import { loadCustomerCredits } from "./customerCredits";
import { billPaidCents, deriveBillStatus, isOutstandingStatus } from "../bills";
import { isUncategorized } from "../transactionRules";
import { isSplitTransaction } from "../transactionLines";
import { fiscalWindow } from "./treasury";
import { projectCommerceSourceRow } from "./commerceReports";
import { padFlaggedCount } from "./padWatch";

/** Rows read per status for money totals (invoices, bills). Counts above this are flagged as partial. */
const MONEY_READ_LIMIT = 400;
/** Rows read for the small registers (card payments, remittances, pay runs). */
const REGISTER_READ_LIMIT = 500;
const RECONCILABLE_TYPES = new Set(["bank", "credit", "cash"]);
/** Category values a line with no category is stored with. */
const UNCATEGORIZED_VALUES: ReadonlyArray<string | undefined> = [undefined, "", "Uncategorized", "uncategorized", "Uncategorised", "uncategorised"];

async function organizationToday(ctx: PortableQueryCtx, societyId: string) {
  const organization = await ctx.db.get(societyId, "societies");
  const iso = new Date().toISOString();
  return resolutionCalendarDate(iso, resolutionTimeZone(organization as Parameters<typeof resolutionTimeZone>[0])) ?? iso.slice(0, 10);
}

type MemberRow = Awaited<ReturnType<typeof requirePermissionPortable>>;

type CounterEnv = {
  ctx: PortableQueryCtx;
  societyId: string;
  today: string;
  user: MemberRow;
};

type CounterResult = Partial<Record<NeedsYouKey, NeedsYouCount>> & { receivables?: NeedsYouResult["receivables"]; payables?: NeedsYouResult["payables"] };

type Counter = {
  /** Permissions the person needs before the source is read at all. */
  permissions: readonly Permission[];
  count: (env: CounterEnv) => Promise<CounterResult>;
};

const withAmounts = (found: number, amounts: NeedsYouAmount[], partial: boolean): NeedsYouCount => ({
  ...cappedCount(found),
  ...(amounts.length ? { amounts } : {}),
  ...(partial ? { amountsPartial: true } : {}),
});

/**
 * Approvals: claims, bills and payment batches waiting for this person under
 * the approval rules (who may approve, "applies to", required approvers, an
 * editor or the batch's maker not approving their own). One answer for the
 * card and the approvals notifications: expenseReports:waitingForMe.
 */
const approvalsCounter: Counter = {
  permissions: ["financials:read"],
  async count({ ctx, societyId }) {
    const waiting = await waitingForMePortable(ctx, { societyId });
    return { claimsToApprove: cappedCount(waiting.claims), billsToApprove: cappedCount(waiting.bills), batchesToApprove: cappedCount(waiting.payments) };
  },
};

/**
 * Bank lines in the To review queue, lines with no category, and the
 * uncategorised lines carrying a learned suggestion to accept. The
 * suggestions are counted on the uncategorised lines already read, so the
 * count is given only when that read saw every uncategorised line (no extra
 * reads, no scan); a workspace with more than the cap shows no suggestion
 * line rather than a short count.
 */
const transactionsCounter: Counter = {
  permissions: ["financials:read"],
  async count({ ctx, societyId }) {
    const limit = NEEDS_YOU_CAP + 1;
    const toReview = await ctx.db
      .query("financialTransactions")
      .withIndex("by_society_reviewed", (q) => q.eq("societyId", societyId).eq("reviewedAtISO", undefined))
      .take(limit);
    const seen = new Set<string>();
    let uncategorized = 0;
    let suggested = 0;
    for (const value of UNCATEGORIZED_VALUES) {
      if (uncategorized > NEEDS_YOU_CAP) break;
      const rows = await ctx.db
        .query("financialTransactions")
        .withIndex("by_society_category", (q) => q.eq("societyId", societyId).eq("category", value))
        .take(limit);
      for (const row of rows) {
        if (seen.has(String(row._id)) || isSplitTransaction({ lines: row.lines }) || !isUncategorized({ category: row.category })) continue;
        seen.add(String(row._id));
        uncategorized += 1;
        if (row.suggestion) suggested += 1;
      }
    }
    return {
      transactionsToReview: cappedCount(toReview.length),
      transactionsUncategorized: cappedCount(uncategorized),
      ...(uncategorized <= NEEDS_YOU_CAP ? { suggestionsToAccept: cappedCount(suggested) } : {}),
    };
  },
};

const receiptsCounter: Counter = {
  permissions: ["financials:read"],
  async count({ ctx, societyId }) {
    const rows = await ctx.db.query("receiptInboxItems").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "unmatched")).take(NEEDS_YOU_CAP + 1);
    return { receiptsUnmatched: cappedCount(rows.length) };
  },
};

/** Sent invoices past their due date with money still owed. Paid ones keep the stored "sent" status, so this reads a bounded window. */
const invoicesCounter: Counter = {
  permissions: ["financials:read"],
  async count({ ctx, societyId, today }) {
    let count = 0;
    let partial = false;
    let outstandingCount = 0;
    const amounts: NeedsYouAmount[] = [];
    const outstanding: NeedsYouAmount[] = [];
    const overdueByCustomer: Array<{ customerKey: string; currency: string; balanceCents: number }> = [];
    for (const status of ["issued", "sent"]) {
      const rows = await ctx.db.query("invoices").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", status)).order("desc").take(MONEY_READ_LIMIT + 1);
      if (rows.length > MONEY_READ_LIMIT) partial = true;
      for (const invoice of rows.slice(0, MONEY_READ_LIMIT)) {
        if (invoice.voidedAtISO || !invoice.dueDate) continue;
        const derived = deriveInvoiceStatus({ status: invoice.status, dueDate: invoice.dueDate, totalCents: invoice.totalCents ?? 0, payments: invoice.payments }, today);
        if (derived === "paid" || derived === "void" || derived === "draft") continue;
        const balance = Math.max(0, (invoice.totalCents ?? 0) - paidCents(invoice.payments));
        outstandingCount += 1;
        addNeedsYouAmount(outstanding, invoice.currency, balance);
        if (derived !== "overdue") continue;
        count += 1;
        addNeedsYouAmount(amounts, invoice.currency, balance);
        overdueByCustomer.push({ customerKey: partyKey({ partyKind: invoice.partyKind, memberId: invoice.memberId, counterpartyId: invoice.counterpartyId, billToName: String(invoice.billToName ?? "") }), currency: String(invoice.currency), balanceCents: balance });
      }
    }
    // Customers whose unused credit could pay one of those overdue invoices: one bounded read of the newest credits, only when something is overdue.
    const credits = overdueByCustomer.length ? await loadCustomerCredits(ctx, societyId, MONEY_READ_LIMIT) : [];
    const withCredit = customersWithCreditForOverdue(credits, overdueByCustomer);
    return {
      ...(withCredit.length ? { creditForOverdue: cappedCount(withCredit.length) } : {}),
      invoicesOverdue: withAmounts(count, amounts, partial),
      receivables: { outstanding, outstandingCount, overdue: amounts.map((row) => ({ ...row })), overdueCount: count, partial },
    };
  },
};

/** Approved bills overdue, and those due in the next seven days. */
const billsCounter: Counter = {
  permissions: ["financials:read"],
  async count({ ctx, societyId, today }) {
    const weekOut = addCalendarDays(today, 7);
    let overdue = 0;
    let dueSoon = 0;
    let partial = false;
    const overdueAmounts: NeedsYouAmount[] = [];
    const dueSoonAmounts: NeedsYouAmount[] = [];
    // Everything still owed on these bills, whatever its due date (the overview's "Owed by us").
    const outstanding: NeedsYouAmount[] = [];
    let outstandingCount = 0;
    for (const status of ["approved", "scheduled"]) {
      const rows = await ctx.db.query("bills").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", status)).order("desc").take(MONEY_READ_LIMIT + 1);
      if (rows.length > MONEY_READ_LIMIT) partial = true;
      for (const bill of rows.slice(0, MONEY_READ_LIMIT)) {
        const derived = deriveBillStatus({ lifecycle: bill.status, dueDate: bill.dueDate, totalCents: bill.totalCents ?? 0, payments: bill.payments }, today);
        const balance = Math.max(0, (bill.totalCents ?? 0) - billPaidCents(bill.payments));
        if (balance > 0 && isOutstandingStatus(derived)) {
          outstandingCount += 1;
          addNeedsYouAmount(outstanding, bill.currency, balance);
        }
        if (derived === "overdue") {
          overdue += 1;
          addNeedsYouAmount(overdueAmounts, bill.currency, balance);
        } else if ((derived === "open" || derived === "scheduled" || derived === "partially_paid") && bill.dueDate >= today && bill.dueDate <= weekOut) {
          dueSoon += 1;
          addNeedsYouAmount(dueSoonAmounts, bill.currency, balance);
        }
      }
    }
    return {
      billsOverdue: withAmounts(overdue, overdueAmounts, partial),
      billsDueSoon: withAmounts(dueSoon, dueSoonAmounts, partial),
      payables: { outstanding, outstandingCount, partial },
    };
  },
};

/**
 * Bank, card and cash accounts with activity after their last reconciled
 * statement and before this month: one window read of bank lines (capped)
 * from the earliest gap, plus each account's own periods.
 */
const reconciliationCounter: Counter = {
  permissions: ["financials:read"],
  async count({ ctx, societyId, today }) {
    const [accounts, profiles] = await Promise.all([
      ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(REGISTER_READ_LIMIT),
      ctx.db.query("bankAccountProfiles").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(REGISTER_READ_LIMIT),
    ]);
    const archived = new Set(profiles.filter((row) => row.archivedAtISO).map((row) => String(row.accountId)));
    const reconcilable = accounts
      .filter((account) => RECONCILABLE_TYPES.has(String(account.accountType ?? "").toLowerCase()) && !account.mergedIntoAccountId && !archived.has(String(account._id)))
      .slice(0, 50);
    if (!reconcilable.length) return { accountsUnreconciled: cappedCount(0) };
    const lastMonthEnd = endOfPreviousMonth(today);
    const through = new Map<string, string | undefined>();
    await Promise.all(reconcilable.map(async (account) => {
      const periods = await ctx.db.query("reconciliationPeriods").withIndex("by_account", (q) => q.eq("accountId", account._id)).take(REGISTER_READ_LIMIT);
      const done = periods.filter((period) => period.status === "completed" || period.status === "auto_reconciled").map((period) => String(period.endDate)).sort();
      through.set(String(account._id), done[done.length - 1]);
    }));
    const behind = reconcilable.filter((account) => (through.get(String(account._id)) ?? "") < lastMonthEnd);
    if (!behind.length) return { accountsUnreconciled: cappedCount(0) };
    // One bounded read of bank lines from the earliest gap to the end of last month.
    const earliest = behind.map((account) => through.get(String(account._id)) ?? "").sort()[0];
    const window = await ctx.db
      .query("financialTransactions")
      .withIndex("by_society_date", (q) => (earliest ? q.eq("societyId", societyId).gt("date", earliest).lte("date", lastMonthEnd) : q.eq("societyId", societyId).lte("date", lastMonthEnd)))
      .order("desc")
      .take(2000);
    const windowFull = window.length >= 2000;
    const active = new Map<string, string>();
    for (const line of window) {
      const id = String(line.accountId);
      if (!active.has(id) || String(line.date) > String(active.get(id))) active.set(id, String(line.date));
    }
    const ids = accountsBehindOnReconciliation(
      behind.map((account) => {
        const id = String(account._id);
        const reconciledThrough = through.get(id);
        const latest = active.get(id);
        // A full window may have stopped before an account's lines: count it rather than miss it.
        const hasActivityToReconcile = latest ? !reconciledThrough || latest > reconciledThrough : windowFull;
        return { accountId: id, reconciledThrough, hasActivityToReconcile };
      }),
      today,
    );
    return { accountsUnreconciled: cappedCount(ids.length) };
  },
};

/** Card payments Stripe took that could not be applied to an invoice. */
const cardPaymentsCounter: Counter = {
  permissions: ["financials:read"],
  async count({ ctx, societyId }) {
    const rows = await ctx.db.query("stripeInvoicePayments").withIndex("by_society", (q) => q.eq("societyId", societyId)).order("desc").take(REGISTER_READ_LIMIT);
    return { cardPaymentsToReview: cappedCount(rows.filter((row) => row.status === "needs_review").length) };
  },
};

/**
 * Payroll, as the payroll home's to-do list says it: draft pay runs this
 * person may approve (the preparer rule), approved runs not finalized,
 * finished runs not in the books, and remittances due within a week (or late).
 */
const payrollCounter: Counter = {
  permissions: ["financials:read", "employees:read"],
  async count({ ctx, societyId, today }) {
    const [calculations, remittances, notInBooks] = await Promise.all([
      payrollCalculationTodos(ctx, societyId, Number(today.slice(0, 4))),
      ctx.db.query("payrollRemittances").withIndex("by_society", (q) => q.eq("societyId", societyId)).order("desc").take(REGISTER_READ_LIMIT),
      payRunsNotInBooks(ctx, societyId, today),
    ]);
    const weekOut = addCalendarDays(today, 7);
    const due = remittances.filter((row) => !row.paidOn && (row.amountDueCents ?? 0) > (row.paidCents ?? 0) && row.dueDate && String(row.dueDate) <= weekOut);
    return {
      payrollDrafts: cappedCount(calculations.drafts.count),
      payrollToPost: cappedCount(calculations.approved.count),
      payrollNotInBooks: notInBooks,
      payrollRemittancesDue: cappedCount(due.length),
    };
  },
};

/** Finished pay runs looked at for "not in the books": the most recent ones, newest first. */
const NOT_IN_BOOKS_RUN_LIMIT = NEEDS_YOU_CAP + 1;

/**
 * Finished pay runs whose journal is not in the books, the way the pay runs
 * list marks them "Not posted" (payRunBooksState): calculated runs by
 * their accrual entry, entered and imported runs by their register entry.
 * Imported runs dated before the first posted run are history, not a to-do.
 * Bounded: the newest paid-out runs up to the cap, each checked with one
 * indexed lookup of its posting key (no scan of the journal).
 */
async function payRunsNotInBooks(ctx: PortableQueryCtx, societyId: string, today: string): Promise<NeedsYouCount> {
  const runs = await ctx.db
    .query("payRuns")
    .withIndex("by_society_pay_date", (q) => q.eq("societyId", societyId).lte("payDate", today))
    .order("desc")
    .take(REGISTER_READ_LIMIT);
  const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
  const amount = (value: unknown) => (typeof value === "number" ? value : undefined);
  // Imported history before the first posted run isn't expected in the books
  // (payRunExpectedInBooks); the start date is read only when imported runs are in view.
  const postingStart = runs.some((run) => run.source === "import" && !run.calculationId) ? await payrollPostingStart(ctx, societyId) : null;
  const finished = runs
    .filter((run) => payRunExpectedInBooks({ source: text(run.source), calculationId: text(run.calculationId), payDate: String(run.payDate ?? "") }, postingStart))
    .filter((run) => payRunAwaitingBooks(payRunStatus({
      payDate: String(run.payDate ?? ""),
      source: text(run.source),
      runType: text(run.runType),
      reversedDate: text(run.reversedDate),
      calculationId: text(run.calculationId),
      transactionId: text(run.transactionId),
      netCents: amount(run.netCents),
      paidNetCents: amount(run.paidNetCents),
    }, today), false))
    .slice(0, NOT_IN_BOOKS_RUN_LIMIT);
  const posted = await Promise.all(finished.map(async (run) => {
    const calculated = typeof run.calculationId === "string" && run.calculationId;
    const entries = await ctx.db
      .query("journalEntries")
      .withIndex("by_society_source_external", (q) =>
        q.eq("societyId", societyId)
          .eq("source", calculated ? CALCULATED_RUN_SOURCE : REGISTER_RUN_SOURCE)
          .eq("sourceExternalId", calculated ? `payroll:${run.calculationId}:accrual` : registerRunKey(String(run._id))))
      .take(5);
    return entries.some((entry) => entry.status === "posted");
  }));
  return cappedCount(posted.filter((isPosted) => !isPosted).length);
}

/** Pay page requests (TD1, address, bank details) waiting for a payroll administrator. */
const employeeRequestsCounter: Counter = {
  permissions: ["financials:read", "employees:read"],
  async count({ ctx, societyId }) {
    // Counts only for people who may open payroll records; 0 for anyone else.
    const pending = await pendingRequestCountPortable(ctx, { societyId });
    return { employeeRequests: pending.capped ? { count: NEEDS_YOU_CAP + 1, capped: true } : cappedCount(pending.count) };
  },
};

/** Withdrawals the pre-authorized debit watch flagged (shared/functions/padWatch.ts), counted through its index. */
const debitsCounter: Counter = {
  permissions: ["financials:read"],
  async count({ ctx, societyId }) {
    return { debitsToCheck: cappedCount(await padFlaggedCount(ctx, societyId, NEEDS_YOU_CAP)) };
  },
};

/**
 * Every source, in no particular order (the card orders the lines). Add one
 * here, with its key and line in shared/financeNeedsYou.ts.
 */
export const NEEDS_YOU_COUNTERS: readonly Counter[] = [
  approvalsCounter,
  transactionsCounter,
  receiptsCounter,
  invoicesCounter,
  billsCounter,
  reconciliationCounter,
  cardPaymentsCounter,
  payrollCounter,
  employeeRequestsCounter,
  debitsCounter,
];

/** The "Needs you" counts for the signed-in person (only sources they may see). */
export async function needsYouPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }): Promise<NeedsYouResult> {
  const user = await requirePermissionPortable(ctx, societyId, "financials:read");
  const today = await organizationToday(ctx, societyId);
  const env: CounterEnv = { ctx, societyId, today, user };
  const allowed = NEEDS_YOU_COUNTERS.filter((counter) => counter.permissions.every((permission) => principalHasPermission(ctx, user, permission)));
  const results = await Promise.all(allowed.map((counter) => counter.count(env)));
  const counts: NeedsYouCounts = {};
  let receivables: NeedsYouResult["receivables"];
  let payables: NeedsYouResult["payables"];
  for (const { receivables: owed, payables: owing, ...result } of results) {
    Object.assign(counts, result);
    if (owed) receivables = owed;
    if (owing) payables = owing;
  }
  return { today, counts, ...(receivables ? { receivables } : {}), ...(payables ? { payables } : {}) };
}

/**
 * The budget fiscal year Financials shows: the budgeted year holding today,
 * else the latest budgeted year (the rule `financialHub.summary` uses).
 */
export async function budgetYearPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }): Promise<{ budgetFiscalYear: string | null }> {
  await requirePermissionPortable(ctx, societyId, "financials:read");
  const [society, budgets, today] = await Promise.all([
    ctx.db.get(societyId, "societies"),
    ctx.db.query("budgets").withIndex("by_society_fy", (q) => q.eq("societyId", societyId)).take(2000),
    organizationToday(ctx, societyId),
  ]);
  const fiscalYearEnd = typeof society?.fiscalYearEnd === "string" ? society.fiscalYearEnd : undefined;
  const years = [...new Set(budgets.filter((row) => !row.programCode && !row.accountId).map((row) => String(row.fiscalYear)))]
    .map((label) => ({ label, ...fiscalWindow(label, fiscalYearEnd) }))
    .sort((a, b) => b.end.localeCompare(a.end));
  const year = years.find((row) => row.start <= today && today <= row.end) ?? years[0];
  return { budgetFiscalYear: year?.label ?? null };
}

export type ReferenceNames = {
  accounts: Array<{ _id: string; name: string; code?: string; accountType?: string; isRestricted?: boolean; archivedAtISO?: string }>;
  fundRestrictions: Array<{ _id: string; name: string; purpose?: string }>;
  archivedFunds: Array<{ _id: string; name: string }>;
};

/** Chart account and fund names for pick lists and labels (the rules workspace's references, without its transactions). */
export async function referenceNamesPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }): Promise<ReferenceNames> {
  await requirePermissionPortable(ctx, societyId, "financials:read");
  const [accounts, funds] = await Promise.all([
    ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("fundRestrictions").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
  ]);
  return {
    accounts: accounts
      .map((account) => ({ _id: String(account._id), name: String(account.name ?? ""), code: account.code as string | undefined, accountType: account.accountType as string | undefined, isRestricted: Boolean(account.isRestricted), ...(account.archivedAtISO ? { archivedAtISO: String(account.archivedAtISO) } : {}) }))
      .sort((a, b) => String(a.code ?? a.name).localeCompare(String(b.code ?? b.name))),
    fundRestrictions: funds
      .filter((fund) => fund.status !== "archived")
      .map((fund) => ({ _id: String(fund._id), name: String(fund.name ?? ""), purpose: fund.purpose as string | undefined })),
    archivedFunds: funds.filter((fund) => fund.status === "archived").map((fund) => ({ _id: String(fund._id), name: String(fund.name ?? "") })),
  };
}

/** At most this many lines per call. */
export const TRANSACTIONS_BY_IDS_LIMIT = 200;

/** Fresh copies of some bank lines, in the transactions snapshot's shape. Lines of another workspace or gone are left out. */
export async function transactionsByIdsPortable(ctx: PortableQueryCtx, { societyId, ids }: { societyId: string; ids: string[] }) {
  await requirePermissionPortable(ctx, societyId, "financials:read");
  const unique = [...new Set(ids.map(String))].slice(0, TRANSACTIONS_BY_IDS_LIMIT);
  const rows = await Promise.all(unique.map((id) => ctx.db.get(id, "financialTransactions")));
  return rows
    .filter((row): row is PortableDoc => Boolean(row && String(row.societyId) === societyId))
    .map((row) => projectCommerceSourceRow("financialTransactions", row));
}

/** Lines read per account for its history (as the account panel's list). */
const ACCOUNT_HISTORY_BOUND = 5000;

export type AccountHistoryMonth = { month: string; inCents: number; outCents: number; netCents: number; count: number };

export type AccountHistory = {
  accountId: string;
  /** First day of the first month shown. */
  from: string;
  today: string;
  months: AccountHistoryMonth[];
  /** Net of lines dated after today (post-dated cheques), left out of the months. */
  futureNetCents: number;
  truncated: boolean;
  statements: Array<{ _id: string; fileName: string; format: string; firstDate?: string; lastDate?: string; inserted: number; statementBalanceCents?: number; statementBalanceDate?: string; importedByName: string; createdAtISO: string }>;
  reconciliations: Array<{ _id: string; startDate: string; endDate: string; endingBalanceCents: number; status: string; completedAtISO?: string; completedByName?: string; hasStatementDocument: boolean }>;
};

/** Monthly totals for the last `months` months (this month included), oldest first. */
export function accountMonthlyTotals(lines: ReadonlyArray<{ date: string; amountCents: number }>, today: string, months = 12) {
  const [year, month] = today.split("-").map(Number);
  const keys = Array.from({ length: months }, (_, index) => {
    const offset = year * 12 + (month - 1) - (months - 1 - index);
    return `${Math.floor(offset / 12)}-${String((offset % 12) + 1).padStart(2, "0")}`;
  });
  const byMonth = new Map(keys.map((key) => [key, { month: key, inCents: 0, outCents: 0, netCents: 0, count: 0 }]));
  let futureNetCents = 0;
  for (const line of lines) {
    const date = String(line.date ?? "");
    if (date > today) {
      futureNetCents += line.amountCents;
      continue;
    }
    const bucket = byMonth.get(date.slice(0, 7));
    if (!bucket) continue;
    if (line.amountCents >= 0) bucket.inCents += line.amountCents;
    else bucket.outCents += -line.amountCents;
    bucket.netCents += line.amountCents;
    bucket.count += 1;
  }
  return { from: `${keys[0]}-01`, months: keys.map((key) => byMonth.get(key)!), futureNetCents };
}

/**
 * Month-end balances working back from the balance today: the balance at the
 * end of a month is today's balance less everything that came in or went out
 * after that month (future-dated lines are already out of today's balance).
 */
export function monthEndBalances(currentBalanceCents: number, months: ReadonlyArray<Pick<AccountHistoryMonth, "month" | "netCents">>): Array<{ month: string; balanceCents: number }> {
  const out: Array<{ month: string; balanceCents: number }> = [];
  let after = 0;
  for (let index = months.length - 1; index >= 0; index -= 1) {
    out.unshift({ month: months[index].month, balanceCents: currentBalanceCents - after });
    after += months[index].netCents;
  }
  return out;
}

/** One account's history for its panel: 12 months of money in and out, statement imports and reconciliations. */
export async function accountHistoryPortable(ctx: PortableQueryCtx, { societyId, accountId }: { societyId: string; accountId: string }): Promise<AccountHistory> {
  await requirePermissionPortable(ctx, societyId, "financials:read");
  const account = await ctx.db.get(accountId, "financialAccounts");
  if (!account || String(account.societyId) !== societyId) throw new Error("financialAccounts not found.");
  const today = await organizationToday(ctx, societyId);
  const [lines, imports, periods] = await Promise.all([
    ctx.db.query("financialTransactions").withIndex("by_account", (q) => q.eq("accountId", accountId)).order("desc").take(ACCOUNT_HISTORY_BOUND + 1),
    ctx.db.query("bankStatementImports").withIndex("by_account", (q) => q.eq("accountId", accountId)).order("desc").take(60),
    ctx.db.query("reconciliationPeriods").withIndex("by_account", (q) => q.eq("accountId", accountId)).take(REGISTER_READ_LIMIT),
  ]);
  const totals = accountMonthlyTotals(
    lines.slice(0, ACCOUNT_HISTORY_BOUND).filter((line) => String(line.societyId) === societyId).map((line) => ({ date: String(line.date ?? ""), amountCents: Number(line.amountCents ?? 0) })),
    today,
  );
  return {
    accountId,
    from: totals.from,
    today,
    months: totals.months,
    futureNetCents: totals.futureNetCents,
    truncated: lines.length > ACCOUNT_HISTORY_BOUND,
    statements: imports
      .filter((row) => String(row.societyId) === societyId)
      .map((row) => ({
        _id: String(row._id),
        fileName: String(row.fileName ?? ""),
        format: String(row.format ?? ""),
        firstDate: row.firstDate as string | undefined,
        lastDate: row.lastDate as string | undefined,
        inserted: Number(row.inserted ?? 0),
        statementBalanceCents: row.statementBalanceCents as number | undefined,
        statementBalanceDate: row.statementBalanceDate as string | undefined,
        importedByName: String(row.importedByName ?? ""),
        createdAtISO: String(row.createdAtISO ?? ""),
      })),
    reconciliations: periods
      .filter((row) => String(row.societyId) === societyId)
      .map((row) => ({
        _id: String(row._id),
        startDate: String(row.startDate),
        endDate: String(row.endDate),
        endingBalanceCents: Number(row.endingBalanceCents ?? 0),
        status: String(row.status),
        completedAtISO: row.completedAtISO as string | undefined,
        completedByName: row.completedByName as string | undefined,
        hasStatementDocument: Boolean(row.statementDocumentId),
      }))
      .sort((a, b) => b.endDate.localeCompare(a.endDate)),
  };
}
