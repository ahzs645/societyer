/**
 * A grant in the books: its budget against what was spent, the deferral of
 * restricted money received ahead of spending, and the funder reports built
 * from them (docs/finance/budgets-funds-grants.md).
 *
 * A journal line belongs to a grant when it carries the grant's id
 * (`journalLines.grantId`) or a fund restriction linked to the grant.
 *
 * Deferral method (ASNPO, CPA Canada Handbook Part III, Section 4410):
 * restricted contributions for future expenses are deferred and recognized
 * as revenue in the year the related expenses are incurred. Here:
 *  - received   = contributions credited to revenue or deferred contributions;
 *  - eligible   = expenses incurred on the grant's eligible budget lines;
 *  - recognized = grant revenue posted so far (receipts plus releases);
 *  - target     = the smaller of received and eligible, never below zero;
 *  - adjustment = target − recognized: a positive amount moves money from
 *    deferred contributions into revenue, a negative one moves it back.
 * Pure TypeScript shared by the server (which re-computes before posting),
 * the browser and scripts/check-budgets-funds-grants.ts.
 */
import { accountSection, descendantIds } from "./accountHierarchy";

export type GrantAccount = { _id: string; code?: string | null; name: string; accountType: string; subtype?: string | null; parentAccountId?: string | null; currency?: string | null };

export type GrantLine = {
  _id: string;
  journalEntryId: string;
  accountId: string;
  amountCents: number;
  side: string;
  description?: string | null;
  grantId?: string | null;
  fundRestrictionId?: string | null;
  programCode?: string | null;
  /** From the journal entry. */
  date: string;
  memo?: string | null;
  source?: string | null;
  entryNumber?: string | null;
};

export type GrantBudgetLine = { _id: string; label: string; budgetCents: number; accountIds?: string[] | null; eligible?: boolean | null; sortOrder?: number | null; notes?: string | null };

export type GrantTransaction = { lineId: string; entryId: string; date: string; description: string; accountId: string; accountName: string; amountCents: number };

export type GrantBudgetLineResult = {
  id: string;
  label: string;
  eligible: boolean;
  budgetCents: number;
  spentCents: number;
  remainingCents: number;
  /** Spent over budget (0.5 = 50%), null without a budget. */
  usedRatio: number | null;
  accountIds: string[];
  transactions: GrantTransaction[];
};

export type GrantBudgetReport = {
  lines: GrantBudgetLineResult[];
  /** Grant expenses on accounts no budget line covers. */
  unbudgeted: GrantBudgetLineResult;
  totals: { budgetCents: number; spentCents: number; remainingCents: number };
  receivedCents: number;
  revenueTransactions: GrantTransaction[];
};

function signedDebit(line: Pick<GrantLine, "side" | "amountCents">) {
  return line.side === "debit" ? line.amountCents : -line.amountCents;
}

function inRange(line: GrantLine, from?: string | null, to?: string | null) {
  return (!from || line.date >= from) && (!to || line.date <= to);
}

/** Accounts a budget line covers, including their sub-accounts. */
function coveredAccounts(accounts: GrantAccount[], accountIds: readonly string[]) {
  const out = new Set<string>();
  for (const id of accountIds) {
    out.add(String(id));
    for (const child of descendantIds(accounts, String(id))) out.add(child);
  }
  return out;
}

function transactionOf(line: GrantLine, accountById: Map<string, GrantAccount>, amountCents: number): GrantTransaction {
  const account = accountById.get(String(line.accountId));
  return {
    lineId: String(line._id),
    entryId: String(line.journalEntryId),
    date: line.date,
    description: String(line.description || line.memo || "Journal entry"),
    accountId: String(line.accountId),
    accountName: account ? `${account.code ? `${account.code} ` : ""}${account.name}` : "Removed account",
    amountCents,
  };
}

/**
 * Budget against spending for each budget line of a grant. Expense lines go
 * to the first budget line covering their account; the rest are listed as
 * spending outside the budget.
 */
export function buildGrantBudgetReport(input: { budgetLines: GrantBudgetLine[]; accounts: GrantAccount[]; lines: GrantLine[]; from?: string | null; to?: string | null }): GrantBudgetReport {
  const accountById = new Map(input.accounts.map((account) => [String(account._id), account]));
  const ordered = [...input.budgetLines].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.label.localeCompare(b.label));
  const covers = ordered.map((line) => coveredAccounts(input.accounts, (line.accountIds ?? []).map(String)));
  const results: GrantBudgetLineResult[] = ordered.map((line) => ({
    id: String(line._id),
    label: line.label,
    eligible: line.eligible !== false,
    budgetCents: line.budgetCents,
    spentCents: 0,
    remainingCents: 0,
    usedRatio: null,
    accountIds: (line.accountIds ?? []).map(String),
    transactions: [],
  }));
  const unbudgeted: GrantBudgetLineResult = { id: "unbudgeted", label: "Spending outside the budget", eligible: false, budgetCents: 0, spentCents: 0, remainingCents: 0, usedRatio: null, accountIds: [], transactions: [] };
  let receivedCents = 0;
  const revenueTransactions: GrantTransaction[] = [];
  for (const line of input.lines) {
    if (!inRange(line, input.from, input.to)) continue;
    const account = accountById.get(String(line.accountId));
    const section = accountSection(account?.accountType);
    if (section === "income" || (account && isDeferredContributionAccount(account))) {
      const credit = -signedDebit(line);
      receivedCents += credit;
      revenueTransactions.push(transactionOf(line, accountById, credit));
      continue;
    }
    if (section !== "expenses") continue;
    const amount = signedDebit(line);
    const index = covers.findIndex((set) => set.has(String(line.accountId)));
    const target = index >= 0 ? results[index] : unbudgeted;
    target.spentCents += amount;
    target.transactions.push(transactionOf(line, accountById, amount));
  }
  for (const result of [...results, unbudgeted]) {
    result.remainingCents = result.budgetCents - result.spentCents;
    result.usedRatio = result.budgetCents ? result.spentCents / result.budgetCents : null;
    result.transactions.sort((a, b) => a.date.localeCompare(b.date) || a.lineId.localeCompare(b.lineId));
  }
  const budgetCents = results.reduce((acc, row) => acc + row.budgetCents, 0);
  const spentCents = results.reduce((acc, row) => acc + row.spentCents, 0) + unbudgeted.spentCents;
  return {
    lines: results,
    unbudgeted,
    totals: { budgetCents, spentCents, remainingCents: budgetCents - spentCents },
    receivedCents,
    revenueTransactions: revenueTransactions.sort((a, b) => a.date.localeCompare(b.date)),
  };
}

/* --------------------------------------------------------------- deferral */

export const GRANT_RECOGNITION_METHODS = ["deferral", "on_receipt"] as const;
export type GrantRecognitionMethod = (typeof GRANT_RECOGNITION_METHODS)[number];

/** A liability account meant for deferred contributions or deferred revenue. */
export function isDeferredContributionAccount(account: Pick<GrantAccount, "accountType" | "subtype" | "name">) {
  return accountSection(account.accountType) === "liabilities" && (/deferred/i.test(String(account.subtype ?? "")) || /deferred/i.test(account.name));
}

export type DeferralPosition = {
  throughDate: string;
  receivedCents: number;
  eligibleSpentCents: number;
  recognizedCents: number;
  targetRecognizedCents: number;
  adjustmentCents: number;
  deferredBalanceCents: number;
  deferredBalanceAfterCents: number;
  /** Plain-language notes on anything that needs attention. */
  notes: string[];
};

/**
 * Where a grant stands under the deferral method on `throughDate`: what was
 * received and spent on eligible lines, what is already in revenue, and the
 * release (or reversal) that brings revenue to the eligible spending.
 */
export function deferralPosition(input: {
  accounts: GrantAccount[];
  lines: GrantLine[];
  deferredAccountId: string;
  budgetLines?: GrantBudgetLine[];
  throughDate: string;
}): DeferralPosition {
  const accountById = new Map(input.accounts.map((account) => [String(account._id), account]));
  const withAccounts = (input.budgetLines ?? []).filter((line) => (line.accountIds ?? []).length > 0);
  const eligible = withAccounts.length ? coveredAccounts(input.accounts, withAccounts.filter((line) => line.eligible !== false).flatMap((line) => (line.accountIds ?? []).map(String))) : null;
  let receivedCents = 0;
  let recognizedCents = 0;
  let deferredBalanceCents = 0;
  let eligibleSpentCents = 0;
  let ineligibleCents = 0;
  for (const line of input.lines) {
    if (line.date > input.throughDate) continue;
    const account = accountById.get(String(line.accountId));
    const section = accountSection(account?.accountType);
    const credit = -signedDebit(line);
    if (String(line.accountId) === String(input.deferredAccountId)) {
      deferredBalanceCents += credit;
      receivedCents += credit;
    } else if (section === "income") {
      recognizedCents += credit;
      receivedCents += credit;
    } else if (section === "expenses") {
      if (!eligible || eligible.has(String(line.accountId))) eligibleSpentCents += signedDebit(line);
      else ineligibleCents += signedDebit(line);
    }
  }
  const targetRecognizedCents = Math.max(0, Math.min(receivedCents, eligibleSpentCents));
  const adjustmentCents = targetRecognizedCents - recognizedCents;
  const notes: string[] = [];
  if (eligibleSpentCents > receivedCents && receivedCents >= 0) notes.push("Eligible spending is more than the money received, so revenue stops at what was received. Record the amount still owed by the funder when it is confirmed.");
  if (ineligibleCents) notes.push("Some spending is on budget lines the funder doesn't pay for, so it isn't released from deferred contributions.");
  if (receivedCents < 0) notes.push("More was paid back or moved out than was received. Check the entries tagged to this grant.");
  return {
    throughDate: input.throughDate,
    receivedCents,
    eligibleSpentCents,
    recognizedCents,
    targetRecognizedCents,
    adjustmentCents,
    deferredBalanceCents,
    deferredBalanceAfterCents: deferredBalanceCents - adjustmentCents,
    notes,
  };
}

/** The journal lines that post a deferral adjustment (positive releases into revenue). */
export function deferralJournalLines(input: { adjustmentCents: number; deferredAccountId: string; revenueAccountId: string; grantId: string; fundRestrictionId?: string | null; description: string }) {
  const amountCents = Math.abs(input.adjustmentCents);
  if (!amountCents) return [];
  const tags = { grantId: input.grantId, ...(input.fundRestrictionId ? { fundRestrictionId: input.fundRestrictionId } : {}) };
  const release = input.adjustmentCents > 0;
  return [
    { accountId: release ? input.deferredAccountId : input.revenueAccountId, amountCents, side: "debit", description: input.description, ...tags },
    { accountId: release ? input.revenueAccountId : input.deferredAccountId, amountCents, side: "credit", description: input.description, ...tags },
  ];
}

/* -------------------------------------------------- Canada Summer Jobs claim */

export type CsjParticipantInput = {
  linkId: string;
  employeeName: string;
  role?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  fundedHoursPerWeek?: number | null;
  fundedHourlyWageCents?: number | null;
  statements: Array<{ periodStart: string; periodEnd: string; payDate: string; status: string; grossCents: number; hours: number; employerContributionsCents: number }>;
};

export type CsjParticipantRow = {
  linkId: string;
  employeeName: string;
  role: string;
  startDate: string;
  endDate: string;
  weeks: number;
  hoursPerWeek: number;
  hourlyWageCents: number;
  plannedWagesCents: number;
  hoursWorked: number;
  grossWagesCents: number;
  employerContributionsCents: number;
  wageEstimateCents: number | null;
  payStatementCount: number;
  boundaryStatementCount: number;
};

/** Whole weeks between two dates (inclusive of both days), rounded up. */
export function weeksBetween(start: string, end: string) {
  if (!start || !end || end < start) return 0;
  const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1;
  return Math.ceil(days / 7);
}

/**
 * Source figures for review against the signed Canada Summer Jobs agreement.
 * Pay statements that span either boundary require a separate breakdown.
 */
export function buildCsjClaim(input: { participants: CsjParticipantInput[]; grantStart?: string | null; grantEnd?: string | null; awardCents?: number | null }) {
  const rows: CsjParticipantRow[] = input.participants.map((participant) => {
    const start = [input.grantStart, participant.startDate].filter(Boolean).sort().at(-1) ?? "";
    const end = [input.grantEnd, participant.endDate].filter(Boolean).sort()[0] ?? "";
    const weeks = weeksBetween(start, end);
    const hoursPerWeek = participant.fundedHoursPerWeek ?? 0;
    const wage = participant.fundedHourlyWageCents ?? 0;
    const overlapping = weeks ? participant.statements.filter((statement) =>
      statement.status === "finalized" && statement.periodEnd >= start && statement.periodStart <= end
    ) : [];
    const counted = overlapping.filter((statement) => statement.periodStart >= start && statement.periodEnd <= end);
    const hoursWorked = counted.reduce((acc, statement) => acc + statement.hours, 0);
    const grossWagesCents = counted.reduce((acc, statement) => acc + statement.grossCents, 0);
    const employerContributionsCents = counted.reduce((acc, statement) => acc + statement.employerContributionsCents, 0);
    const cap = hoursPerWeek && wage && weeks ? Math.round(weeks * hoursPerWeek * wage) : null;
    const wageEstimateCents = cap == null ? null : Math.min(grossWagesCents, cap, Math.round(hoursWorked * wage));
    return {
      linkId: participant.linkId,
      employeeName: participant.employeeName,
      role: participant.role ?? "",
      startDate: start,
      endDate: end,
      weeks,
      hoursPerWeek,
      hourlyWageCents: wage,
      plannedWagesCents: Math.round(weeks * hoursPerWeek * wage),
      hoursWorked: Math.round(hoursWorked * 100) / 100,
      grossWagesCents,
      employerContributionsCents,
      wageEstimateCents,
      payStatementCount: counted.length,
      boundaryStatementCount: overlapping.length - counted.length,
    };
  });
  const award = input.awardCents ?? null;
  return {
    rows,
    totals: {
      plannedWagesCents: rows.reduce((acc, row) => acc + row.plannedWagesCents, 0),
      grossWagesCents: rows.reduce((acc, row) => acc + row.grossWagesCents, 0),
      employerContributionsCents: rows.reduce((acc, row) => acc + row.employerContributionsCents, 0),
      boundaryStatementCount: rows.reduce((acc, row) => acc + row.boundaryStatementCount, 0),
      awardCents: award,
    },
  };
}
