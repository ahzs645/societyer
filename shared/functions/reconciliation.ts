/**
 * PORTABLE FUNCTIONS: the bank-reconciliation domain
 * (overview / match / markManual / addManualTransaction / unmatch).
 *
 * A line a bill or invoice payment holds (`matchedKind` "bill" / "invoice")
 * is left to that payment: it can't be re-matched or unmatched here.
 *
 * Reads/writes financialTransactions (plus financialConnections /
 * financialAccounts for manual entry) over `ctx.db`. Each handler runs unchanged
 * on hosted Convex, the local Dexie runtime, and the convex-test oracle.
 */

import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { journalEntryLabel } from "../journalNumbers";
import { getOwned, principalUserId, requireOwnedRow, requireSocietyMembership } from "./access";
import { addDaysToDateOnly, isDateOnly, todayDateOnly } from "../dateOnly";
import {
  beginningBalanceFor,
  earlierStatementBlocker,
  effectivePeriodStatus,
  isClosedStatus,
  isPaymentLinkKind,
  orderPeriods,
  paymentLinkRefusal,
  periodFingerprint,
  statementDateOf,
  statementRangeLabel,
  summarizePeriod,
  transactionsInPeriod,
  type PeriodLike,
  type PeriodTransaction,
} from "../reconciliationPeriods";
import {
  autoReconcileReadiness,
  balanceBefore,
  monthBounds,
  monthStatusesForYear,
  withRunningBalance,
  type AutoReconcileReadiness,
} from "../reconciliationMonths";
import { bankAccountBalanceCents } from "../bankAccounts";
import { cashLedgerAccountId } from "./bankAccounts";
import { compareStatementWithBooks, type BookComparison, type BookLine, type ManualClearing } from "../reconciliationBooks";
import { entryCountsForBasis } from "../booksReports";
import { booksAccountingBasis } from "./booksLock";
import { closeReadinessItems, type ReadinessAccount, type ReadinessItem } from "../closeReadiness";
import { isUncategorized } from "../transactionRules";
import { assertNativePayrollBankPatch } from "./payrollPaymentGuard";
import { assertPeriodOpen } from "./accounting";
import { assertBooksOpen } from "./booksLock";
import { recordLedgerChange } from "./ledgerChangeLog";
import { requirePermissionPortable } from "./permissions";
import { financeSourceDocumentPredicate, requireCitableDocument } from "./documents";
import { takeInIndexOrder } from "./indexOrder";
import { convertExpense, expenseCurrency, type ExpenseConversion } from "../expenseCurrency";
import { recordedDonationGifts } from "../receipting/policy";
import { cleanStatementRead, compareStoredStatement, type StatementReadInput, type StoredStatementRead } from "../statementPdf/stored";

/**
 * Returns every bank transaction with reconciliation status, plus a candidate
 * list of internal records (filings, donation receipts, employee payroll) that
 * could match each unreconciled line. Matching is heuristic — exact amount
 * within ±7 days for cash records, then string-similarity on counterparty.
 */
/** Bank lines the reconciliation list shows without a statement chosen (newest first), and with one. */
export const OVERVIEW_LINE_LIMIT = 1000;
const OVERVIEW_ID_LIMIT = 4000;

export async function overviewPortable(ctx: PortableQueryCtx, { societyId, transactionIds }: { societyId: string; transactionIds?: string[] }) {
  await requireSocietyMembership(ctx, societyId);
  // A chosen statement's lines by id; otherwise the newest lines by date. Never
  // every line of the workspace.
  const ids = transactionIds ? [...new Set(transactionIds.map(String))].slice(0, OVERVIEW_ID_LIMIT) : null;
  const lineRead = ids
    ? Promise.all(ids.map((id) => ctx.db.get(id, "financialTransactions"))).then((rows) => rows.filter((row): row is PortableDoc => Boolean(row && String(row.societyId) === societyId)))
    : takeInIndexOrder(ctx, () => ctx.db.query("financialTransactions").withIndex("by_society_date", (q) => q.eq("societyId", societyId)), ["date"], "desc", OVERVIEW_LINE_LIMIT + 1);
  const [lineRows, filings, receipts, employees] = await Promise.all([
    lineRead,
    ctx.db
      .query("filings")
      .withIndex("by_society", (q) => q.eq("societyId", societyId))
      .collect(),
    ctx.db
      .query("donationReceipts")
      .withIndex("by_society", (q) => q.eq("societyId", societyId))
      .collect(),
    ctx.db
      .query("employees")
      .withIndex("by_society", (q) => q.eq("societyId", societyId))
      .collect(),
  ]);

  const truncated = !ids && lineRows.length > OVERVIEW_LINE_LIMIT;
  const txns = truncated ? lineRows.slice(0, OVERVIEW_LINE_LIMIT) : lineRows;
  const days = (a: string, b: string) =>
    Math.abs(new Date(a).getTime() - new Date(b).getTime()) / 86_400_000;

  const observedGifts = recordedDonationGifts(receipts).filter(receipt => !receipt.isNonCash);
  const enriched = txns.map((t: Record<string, any>) => {
    const candidates: { kind: string; id: string; label: string; score: number }[] = [];

    if (!t.reconciledAtISO) {
      // Filing fees — outflow, exact match on feePaidCents within 7 days of filedAt.
      for (const f of filings) {
        if (!f.feePaidCents || !f.filedAt) continue;
        if (Math.abs(t.amountCents) !== f.feePaidCents) continue;
        if (t.amountCents > 0) continue; // fees are outflows
        const d = days(t.date, f.filedAt);
        if (d > 7) continue;
        candidates.push({
          kind: "filing",
          id: f._id as unknown as string,
          label: `${f.kind} · ${f.confirmationNumber ?? "no conf #"}`,
          score: 100 - d * 5,
        });
      }
      // Donation receipts — inflow, exact amount within 14 days.
      for (const r of observedGifts) {
        if (t.amountCents !== r.amountCents) continue;
        if (t.amountCents < 0) continue;
        const d = days(t.date, r.receivedOnISO);
        if (d > 14) continue;
        let s = 100 - d * 3;
        if (t.counterparty && r.donorName && t.counterparty.toLowerCase().includes(r.donorName.toLowerCase().split(" ")[0])) {
          s += 30;
        }
        candidates.push({
          kind: "receipt",
          id: r._id as unknown as string,
          label: `Receipt #${r.receiptNumber} — ${r.donorName}`,
          score: s,
        });
      }
      // Payroll — outflow, name match against employee.
      if (t.amountCents < 0 && t.counterparty) {
        for (const e of employees) {
          const full = `${e.firstName} ${e.lastName}`.toLowerCase();
          if (
            t.counterparty.toLowerCase().includes(full) ||
            t.counterparty.toLowerCase().includes(e.lastName.toLowerCase())
          ) {
            candidates.push({
              kind: "payroll",
              id: e._id as unknown as string,
              label: `Payroll · ${e.firstName} ${e.lastName} (${e.role})`,
              score: 80,
            });
          }
        }
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    return { txn: t, candidates: candidates.slice(0, 3) };
  });

  const summary = {
    total: enriched.length,
    reconciled: enriched.filter((x: any) => x.txn.reconciledAtISO).length,
    withSuggestions: enriched.filter((x: any) => !x.txn.reconciledAtISO && x.candidates.length > 0).length,
    unmatched: enriched.filter((x: any) => !x.txn.reconciledAtISO && x.candidates.length === 0).length,
  };

  // `truncated`: more lines exist than the newest OVERVIEW_LINE_LIMIT shown; choose a statement to see its lines.
  return { rows: enriched, summary, truncated };
}

export async function matchPortable(
  ctx: PortableMutationCtx,
  args: {
    txnId: string;
    matchedKind: string;
    matchedId: string;
    note?: string;
    actor?: string;
  },
) {
  const candidate = await ctx.db.get(args.txnId, "financialTransactions");
  if (!candidate || typeof candidate.societyId !== "string") throw new Error("financialTransactions not found.");
  await requireSocietyMembership(ctx, candidate.societyId);
  await getOwned(ctx, "financialTransactions", args.txnId, candidate.societyId);
  const refusal = paymentLinkRefusal(candidate.matchedKind, "match it to something else");
  if (refusal) throw new Error(refusal);
  await assertNativePayrollBankPatch(ctx, candidate, { matchedKind: args.matchedKind, matchedId: args.matchedId });
  if (args.matchedKind === "payroll_remittance") throw new Error("Record a CRA settlement through the approved payroll remittance plan so the obligation, bank outflow and ledger are reconciled together.");
  if (args.matchedKind === "payroll") {
    const target = await ctx.db.get(args.matchedId, "payRuns");
    if (target?.calculationId && target.societyId === candidate.societyId) throw new Error("Record a finalized payroll bank payment from its saved payroll calculation so its method, amount and journal stay together.");
  }
  if (isPaymentLinkKind(args.matchedKind)) throw new Error(`Link a bank transaction to ${args.matchedKind === "bill" ? "a bill" : "an invoice"} by recording the payment on the ${args.matchedKind}.`);
  const principalId = await principalUserId(ctx, candidate.societyId);
  const principal = await getOwned(ctx, "users", principalId, candidate.societyId);
  const matchedTable = args.matchedKind === "filing"
    ? "filings"
    : args.matchedKind === "receipt"
      ? "donationReceipts"
      : args.matchedKind === "payroll"
        ? "employees"
        : null;
  if (matchedTable) {
    const target = await getOwned(ctx, matchedTable, args.matchedId, candidate.societyId);
    if (matchedTable === "donationReceipts") {
      if (target.voidedAtISO || target.isNonCash || (target.documentKind === "official_tax_receipt" && target.issueStatus !== "issued")) throw new Error("Match a recorded cash gift, not a voided record or unsigned receipt preparation.");
      if (target.giftRecordId) {
        const related = await ctx.db.query("donationReceipts").withIndex("by_gift_record", q => q.eq("giftRecordId", target.giftRecordId)).take(201);
        if (related.length > 200) throw new Error("This gift's receipt history needs review before reconciliation.");
        if (recordedDonationGifts(related.filter(row => row.societyId === candidate.societyId))[0]?._id !== target._id) throw new Error("Match the gift's active acknowledgement to avoid counting its official receipt separately.");
      }
    }
  }
  await ctx.db.patch(args.txnId, {
    reconciledAtISO: new Date().toISOString(),
    reconciledByName: String(principal.displayName ?? principal.name ?? "You"),
    matchedKind: args.matchedKind,
    matchedId: args.matchedId,
    reconciliationNote: args.note,
  });
  await flagChangedPeriods(ctx, candidate.accountId as string | undefined, candidate.date as string | undefined);
}

export async function markManualPortable(
  ctx: PortableMutationCtx,
  { txnId, note, actor }: { txnId: string; note: string; actor?: string },
) {
  const candidate = await ctx.db.get(txnId, "financialTransactions");
  if (!candidate || typeof candidate.societyId !== "string") throw new Error("financialTransactions not found.");
  await requireSocietyMembership(ctx, candidate.societyId);
  await getOwned(ctx, "financialTransactions", txnId, candidate.societyId);
  const refusal = paymentLinkRefusal(candidate.matchedKind, "match it to something else");
  if (refusal) throw new Error(refusal);
  await assertNativePayrollBankPatch(ctx, candidate, { matchedKind: "manual", matchedId: "manual" });
  const principalId = await principalUserId(ctx, candidate.societyId);
  const principal = await getOwned(ctx, "users", principalId, candidate.societyId);
  await ctx.db.patch(txnId, {
    reconciledAtISO: new Date().toISOString(),
    reconciledByName: String(principal.displayName ?? principal.name ?? "You"),
    matchedKind: "manual",
    matchedId: "manual",
    reconciliationNote: note,
  });
  await flagChangedPeriods(ctx, candidate.accountId as string | undefined, candidate.date as string | undefined);
}

// Manually add a bank transaction so reconciliation is usable without a Wave/
// browser-connector sync. Ensures a "manual" connection + bank account exist
// (created once) so the financialTransactions row has the required references.
export async function addManualTransactionPortable(
  ctx: PortableMutationCtx,
  args: {
    societyId: string;
    date: string;
    description: string;
    amountCents: number;
    counterparty?: string;
    category?: string;
    accountId?: string;
    currency?: string;
    conversion?: ExpenseConversion;
    receiptInboxItemId?: string;
    corporateCardId?: string;
    memo?: string;
  },
) {
  await requirePermissionPortable(ctx, args.societyId, "financials:write");
  if (!isDateOnly(args.date)) throw new Error("Enter a valid transaction date.");
  const description = args.description.trim();
  if (!description) throw new Error("Enter a description.");
  const selectedAccount = args.accountId ? await getOwned(ctx, "financialAccounts", args.accountId, args.societyId) : null;
  const card = args.corporateCardId ? await getOwned(ctx, "corporateCards", args.corporateCardId, args.societyId) : null;
  const sourceCurrency = expenseCurrency(args.currency ?? String(selectedAccount?.currency ?? "CAD"));
  const money = convertExpense(args.amountCents, sourceCurrency, args.conversion);
  if (selectedAccount && (money.currency !== selectedAccount.currency || !RECONCILABLE_ACCOUNT_TYPES.has(String(selectedAccount.accountType).toLowerCase()))) {
    throw new Error("Choose a bank, credit or cash account in the currency you are recording.");
  }
  if (card && (!selectedAccount || card.status !== "active" || card.financialAccountId !== args.accountId || args.amountCents >= 0)) throw new Error("Choose an active company card linked to this payment account.");
  const receipt = args.receiptInboxItemId ? await getOwned(ctx, "receiptInboxItems", args.receiptInboxItemId, args.societyId) : null;
  let actorName: string | undefined;
  if (receipt) {
    if (receipt.status !== "unmatched") throw new Error("This receipt is no longer waiting to be matched.");
    if (args.amountCents >= 0) throw new Error("Record the receipt as money out.");
    if (!card && String(selectedAccount?.accountType).toLowerCase() !== "credit") throw new Error("Choose a company credit card account for this receipt.");
    await getOwned(ctx, "documents", String(receipt.documentId), args.societyId);
    const user = await requireSocietyMembership(ctx, args.societyId);
    actorName = String(user.displayName ?? user.name ?? "Workspace owner");
  }
  // The same closed-books rule as every other entry point: nothing is added on or before the books close date.
  await assertBooksOpen(ctx, args.societyId, [args.date], "added");
  await assertPeriodOpen(ctx, { societyId: args.societyId, date: args.date });
  const now = new Date().toISOString();
  let connection = await ctx.db
    .query("financialConnections")
    .withIndex("by_society_provider", (q) => q.eq("societyId", args.societyId).eq("provider", "manual"))
    .first();
  if (!connection) {
    const connectionId = await ctx.db.insert("financialConnections", {
      societyId: args.societyId,
      provider: "manual",
      status: "connected",
      accountLabel: "Manual entries",
      syncMode: "manual",
      connectedAtISO: now,
      demo: false,
    });
    connection = await getOwned(ctx, "financialConnections", connectionId, args.societyId);
  }

  let accountId = args.accountId;
  if (!accountId) {
    const externalId = money.currency === "CAD" ? "manual-bank" : `manual-bank-${money.currency.toLowerCase()}`;
    const accounts = await ctx.db
      .query("financialAccounts")
      .withIndex("by_society_external", (q) => q.eq("societyId", args.societyId).eq("externalId", externalId))
      .take(100);
    const existing = accounts.find((a) => a.connectionId === connection!._id && a.accountType === "Bank" && a.currency === money.currency);
    accountId = existing
      ? existing._id
      : await ctx.db.insert("financialAccounts", {
          societyId: args.societyId,
          connectionId: connection!._id,
          externalId,
          name: money.currency === "CAD" ? "Manual bank account" : `Manual entries (${money.currency})`,
          currency: money.currency,
          accountType: "Bank",
          balanceCents: 0,
          isRestricted: false,
          sourceSystem: "csv",
        });
  }

  const id = await ctx.db.insert("financialTransactions", {
    societyId: args.societyId,
    connectionId: connection!._id,
    accountId,
    externalId: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    date: args.date,
    description,
    amountCents: money.amountCents,
    ...(money.originalExpense ? { originalExpense: money.originalExpense } : {}),
    corporateCardId: args.corporateCardId,
    counterparty: args.counterparty,
    category: args.category,
    memo: args.memo?.trim() || undefined,
    ...(receipt ? { receiptDocumentId: receipt.documentId, receiptStatus: "attached" } : {}),
    ...(args.category ? { categorizedBy: "manual" } : {}),
  });
  if (receipt) {
    const amountCents = Math.abs(args.amountCents);
    await ctx.db.patch(receipt._id, {
      merchant: args.counterparty?.trim() || receipt.merchant,
      date: args.date,
      amountCents,
      currency: sourceCurrency,
      status: "matched",
      matchedTransactionId: id,
      matchedAtISO: now,
      matchedByName: actorName,
      updatedAtISO: now,
    });
  }
  await flagChangedPeriods(ctx, String(accountId), args.date);
  return id;
}

/**
 * Take the match off a bank line. A line inside a completed statement is only
 * unmatched once the person has been told that the statement will go out of
 * balance (`acknowledgeCompletedStatement`); who did it is kept on the
 * statement and in the books change log.
 */
export async function unmatchPortable(ctx: PortableMutationCtx, { txnId, acknowledgeCompletedStatement }: { txnId: string; acknowledgeCompletedStatement?: boolean }) {
  const candidate = await ctx.db.get(txnId, "financialTransactions");
  if (!candidate || typeof candidate.societyId !== "string") throw new Error("financialTransactions not found.");
  await requireSocietyMembership(ctx, candidate.societyId);
  await getOwned(ctx, "financialTransactions", txnId, candidate.societyId);
  const refusal = paymentLinkRefusal(candidate.matchedKind, "unmatch it");
  if (refusal) throw new Error(refusal);
  if (candidate.matchedKind === "journal") throw new Error("This bank line is matched to an entry already in the books. Use Unmatch from the book entry on the statement instead.");
  await assertNativePayrollBankPatch(ctx, candidate, { matchedKind: undefined, matchedId: undefined });
  const accountId = typeof candidate.accountId === "string" ? candidate.accountId : String(candidate.accountId ?? "");
  const closed = candidate.reconciledAtISO ? await closedStatementsHolding(ctx, accountId, candidate as unknown as PeriodTransaction) : [];
  if (closed.length && !acknowledgeCompletedStatement) {
    throw new Error(`This line is in the completed ${statementRangeLabel(closed[0].startDate, closed[0].endDate)} statement. Unmatching it puts that statement out of balance until it is reopened and completed again, or the line is matched again.`);
  }
  await ctx.db.patch(txnId, {
    reconciledAtISO: undefined,
    reconciledByName: undefined,
    matchedKind: undefined,
    matchedId: undefined,
    reconciliationNote: undefined,
  });
  const actor = await principalName(ctx, candidate.societyId);
  const description = String(candidate.description ?? "").trim() || "a bank line";
  await flagChangedPeriods(ctx, accountId, statementDateOf(candidate as unknown as PeriodTransaction), closed.length ? { byName: actor.name, note: `Unmatched ${description}` } : undefined);
  for (const period of closed) {
    await recordLedgerChange(ctx, candidate.societyId, {
      recordTable: "financialTransactions",
      recordId: txnId,
      recordLabel: description.slice(0, 120),
      action: "edited",
      summary: `Unmatched ${description} inside the completed ${statementRangeLabel(period.startDate, period.endDate)} statement`,
      reason: "The statement now needs to be reopened and completed again.",
      ledgerDates: [String(candidate.date)],
      before: { matchedKind: candidate.matchedKind ?? null, reconciledAtISO: candidate.reconciledAtISO ?? null },
      after: { matchedKind: null, reconciledAtISO: null },
    });
  }
}

/** Closed (completed, auto-reconciled or already out of balance) statements a bank row sits in. */
async function closedStatementsHolding(ctx: PortableQueryCtx, accountId: string, txn: PeriodTransaction): Promise<PeriodRow[]> {
  if (!accountId) return [];
  const date = statementDateOf(txn);
  const ordered = await accountPeriods(ctx, accountId);
  return ordered.filter((p) => isClosedStatus(p.status) && p.startDate <= date && p.endDate >= date);
}

/* ---------------------- statement reconciliation periods ---------------------- */

type PeriodRow = PeriodLike & {
  societyId: string;
  statementDocumentId?: string;
  completedAtISO?: string;
  completedByName?: string;
  outOfBalanceAtISO?: string;
  notes?: string;
  [key: string]: any;
};

const RECONCILABLE_ACCOUNT_TYPES = new Set(["bank", "credit", "cash"]);

async function accountPeriods(ctx: PortableQueryCtx, accountId: string): Promise<PeriodRow[]> {
  const rows = await ctx.db
    .query<PeriodRow>("reconciliationPeriods")
    .withIndex("by_account", (q) => q.eq("accountId", accountId))
    .collect();
  return orderPeriods(rows);
}

async function accountTransactions(ctx: PortableQueryCtx, accountId: string): Promise<PeriodTransaction[]> {
  const rows = await ctx.db
    .query("financialTransactions")
    .withIndex("by_account", (q) => q.eq("accountId", accountId))
    .collect();
  return rows.map((row: any) => ({ ...row, _id: String(row._id), accountId: String(row.accountId) }));
}

/** Bank lines read for one statement (by date, and by the statement date of lines moved into it). */
const PERIOD_LINE_LIMIT = 4000;

/**
 * The lines one statement covers, read by index: the account's lines dated in
 * the statement, plus lines moved into it from a neighbour (their
 * `reconciliationDate` is in range). transactionsInPeriod then keeps exactly
 * those whose statement date falls in the period, as with every line read.
 */
async function periodTransactions(ctx: PortableQueryCtx, period: Pick<PeriodLike, "accountId" | "startDate" | "endDate">): Promise<PeriodTransaction[]> {
  const accountId = String(period.accountId);
  const [dated, moved] = await Promise.all([
    ctx.db.query("financialTransactions").withIndex("by_account_date", (q) => q.eq("accountId", accountId).gte("date", period.startDate).lte("date", period.endDate)).take(PERIOD_LINE_LIMIT),
    ctx.db.query("financialTransactions").withIndex("by_account_reconciliation_date", (q) => q.eq("accountId", accountId).gte("reconciliationDate", period.startDate).lte("reconciliationDate", period.endDate)).take(PERIOD_LINE_LIMIT),
  ]);
  const byId = new Map<string, PeriodTransaction>();
  for (const row of [...dated, ...moved]) byId.set(String(row._id), { ...(row as PeriodTransaction), _id: String(row._id), accountId: String(row.accountId) });
  return transactionsInPeriod([...byId.values()], period);
}

/** What the statements list says of an account without reading all its lines: whether it has any, its earliest date and a capped count. */
const ACCOUNT_COUNT_LIMIT = 1000;
async function accountActivity(ctx: PortableQueryCtx, accountId: string) {
  const [earliest, counted] = await Promise.all([
    takeInIndexOrder(ctx, () => ctx.db.query("financialTransactions").withIndex("by_account_date", (q) => q.eq("accountId", accountId)), ["date"], "asc", 1).then((rows) => rows[0] ?? null),
    ctx.db.query("financialTransactions").withIndex("by_account", (q) => q.eq("accountId", accountId)).take(ACCOUNT_COUNT_LIMIT + 1),
  ]);
  return {
    earliest: earliest ? String(earliest.date) : undefined,
    count: Math.min(counted.length, ACCOUNT_COUNT_LIMIT),
    countMore: counted.length > ACCOUNT_COUNT_LIMIT,
  };
}

function describePeriod(ordered: PeriodRow[], index: number, txns: PeriodTransaction[]) {
  const period = ordered[index];
  const lines = transactionsInPeriod(txns, period);
  const beginning = beginningBalanceFor(ordered, index);
  const summary = summarizePeriod(beginning, period.endingBalanceCents, lines);
  const fingerprint = periodFingerprint(beginning, period.endingBalanceCents, lines);
  const status = effectivePeriodStatus(period, fingerprint);
  return { period, lines, summary, fingerprint, status };
}

/**
 * Bank accounts with their statement periods, each with live balances, the
 * effective status (closed periods whose lines changed read out of balance)
 * and the defaults for starting the next period.
 */
export async function periodsPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const [accounts, periods, profiles] = await Promise.all([
    ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query<PeriodRow>("reconciliationPeriods").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("bankAccountProfiles").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
  ]);
  // Accounts page details: archived accounts drop out unless they have statements;
  // an opening balance entered there seeds the first statement.
  const profileByAccount = new Map(profiles.map((row) => [String(row.accountId), row]));
  // Bank lines are read per account and per statement by index, not every line
  // of the workspace: an account's earliest line and a capped count, and each
  // statement's own lines.
  const bankAccounts = accounts.filter((account: any) => RECONCILABLE_ACCOUNT_TYPES.has(String(account.accountType ?? "").toLowerCase()) || periods.some((p) => String(p.accountId) === String(account._id)));
  const activity = new Map(await Promise.all(bankAccounts.map(async (account: any) => [String(account._id), await accountActivity(ctx, String(account._id))] as const)));
  const periodLines = new Map(await Promise.all(periods.map(async (period) => [String(period._id), await periodTransactions(ctx, period)] as const)));
  const accountsWithActivity = new Set([...[...activity.entries()].filter(([, value]) => value.count > 0).map(([id]) => id), ...periods.map((p) => String(p.accountId))]);
  // An account archived in the chart of accounts (archivedAtISO) stays only while it has bank lines or statements.
  const reconcilable = accounts.filter((account: any) =>
    (RECONCILABLE_ACCOUNT_TYPES.has(String(account.accountType ?? "").toLowerCase()) && !profileByAccount.get(String(account._id))?.archivedAtISO &&
      (!account.archivedAtISO || accountsWithActivity.has(String(account._id)))) ||
    periods.some((p) => String(p.accountId) === String(account._id)));
  const outPeriods: any[] = [];
  const outAccounts = reconcilable.map((account: any) => {
    const accountId = String(account._id);
    const ordered = orderPeriods(periods.filter((p) => String(p.accountId) === accountId));
    const described = ordered.map((period, index) => describePeriod(ordered, index, periodLines.get(String(period._id)) ?? []));
    for (const [index, entry] of described.entries()) {
      const { report: _report, clearedBookLineIds: _cleared, statementRead: _statementRead, ...periodFields } = entry.period;
      outPeriods.push({
        ...periodFields,
        hasReport: Boolean(_report),
        // Started from a statement PDF (its figures and lines are read with the statement).
        hasStatementRead: Boolean(_statementRead),
        accountName: account.name,
        effectiveStatus: entry.status,
        ...entry.summary,
        transactionIds: entry.lines.map((line) => String(line._id)),
        // An open statement can't be completed past an unfinished or unbalanced earlier one.
        blockedBy: entry.period.status === "in_progress" ? earlierStatementBlocker(described, index) ?? undefined : undefined,
      });
    }
    const last = ordered[ordered.length - 1];
    const seen = activity.get(accountId) ?? { earliest: undefined, count: 0, countMore: false };
    const earliest = seen.earliest;
    const latestDescribed = described[described.length - 1];
    return {
      _id: accountId,
      name: account.name,
      code: account.code,
      accountType: account.accountType,
      currency: account.currency ?? "CAD",
      balanceCents: account.balanceCents ?? 0,
      hasActivity: accountsWithActivity.has(accountId),
      // Counted up to 1,000 (`transactionCountMore` past that).
      transactionCount: seen.count,
      transactionCountMore: seen.countMore,
      periodCount: ordered.length,
      latestStatus: latestDescribed?.status,
      latestEndDate: last?.endDate,
      lastReconciledThrough: [...described].reverse().find((d) => d.status === "completed" || d.status === "auto_reconciled")?.period.endDate,
      openPeriodId: ordered.find((p) => p.status === "in_progress")?._id,
      outOfBalanceCount: described.filter((d) => d.status === "out_of_balance").length,
      // Defaults for "Start reconciliation".
      nextStartDate: last ? addDaysToDateOnly(last.endDate, 1) : earliest,
      nextBeginningBalanceCents: last ? last.endingBalanceCents : undefined,
      needsOpeningBalance: !last,
      suggestedOpeningBalanceCents: last ? undefined : profileByAccount.get(accountId)?.openingBalanceCents,
      suggestedStartDate: last ? undefined : profileByAccount.get(accountId)?.openingDate,
      archived: Boolean(profileByAccount.get(accountId)?.archivedAtISO || account.archivedAtISO),
      // From the Accounts page: matches a statement PDF to its account by the last digits.
      institution: typeof profileByAccount.get(accountId)?.institution === "string" ? String(profileByAccount.get(accountId)?.institution) : undefined,
      lastFour: typeof profileByAccount.get(accountId)?.lastFour === "string" ? String(profileByAccount.get(accountId)?.lastFour) : undefined,
    };
  });
  outAccounts.sort((a, b) => Number(b.hasActivity) - Number(a.hasActivity) || String(a.code ?? a.name).localeCompare(String(b.code ?? b.name)));
  outPeriods.sort((a, b) => String(b.endDate).localeCompare(String(a.endDate)));
  return { accounts: outAccounts, periods: outPeriods };
}

async function principalName(ctx: PortableQueryCtx, societyId: string) {
  const id = await principalUserId(ctx, societyId);
  const user: any = await ctx.db.get(id, "users").catch(() => null);
  return { id: user ? id : undefined, name: String(user?.displayName ?? user?.name ?? "You") };
}

export async function startPeriodPortable(
  ctx: PortableMutationCtx,
  args: {
    societyId: string;
    accountId: string;
    startDate?: string;
    endDate: string;
    endingBalanceCents: number;
    openingBalanceCents?: number;
    statementDocumentId?: string;
    notes?: string;
    /** The statement PDF's figures and lines as the person confirmed them; checked again before it is kept. */
    statementRead?: StatementReadInput;
  },
) {
  await requireSocietyMembership(ctx, args.societyId);
  await getOwned(ctx, "financialAccounts", args.accountId, args.societyId);
  const statementRead = args.statementRead ? cleanStatementRead(args.statementRead, new Date().toISOString()) : undefined;
  // The statement becomes a citation finance seats open documents through: only one this person may open.
  if (args.statementDocumentId) await requireCitableDocument(ctx, args.statementDocumentId, args.societyId);
  if (!isDateOnly(args.endDate)) throw new Error("Enter the statement end date.");
  if (!Number.isSafeInteger(args.endingBalanceCents)) throw new Error("Enter the statement ending balance.");
  const ordered = await accountPeriods(ctx, args.accountId);
  if (ordered.some((p) => p.status === "in_progress")) {
    throw new Error("Finish or discard the open reconciliation for this account first.");
  }
  const last = ordered[ordered.length - 1];
  const startDate = last ? addDaysToDateOnly(last.endDate, 1) : args.startDate;
  if (!startDate || !isDateOnly(startDate)) throw new Error("Enter the statement start date.");
  if (args.endDate < startDate) {
    throw new Error(last ? `The statement must end after ${last.endDate}, where the previous reconciliation ends.` : "The end date must be on or after the start date.");
  }
  if (!last && args.openingBalanceCents !== undefined && !Number.isSafeInteger(args.openingBalanceCents)) {
    throw new Error("Enter the opening balance.");
  }
  const nowISO = new Date().toISOString();
  const actor = await principalName(ctx, args.societyId);
  const draft: PeriodRow = {
    _id: "draft",
    societyId: args.societyId,
    accountId: args.accountId,
    startDate,
    endDate: args.endDate,
    openingBalanceCents: last ? undefined : Math.round(args.openingBalanceCents ?? 0),
    endingBalanceCents: args.endingBalanceCents,
    status: "in_progress",
  };
  // A statement whose every line is already cleared and balances is closed
  // straight away as auto-reconciled.
  const txns = await accountTransactions(ctx, args.accountId);
  const withDraft = [...ordered, draft];
  const { summary, fingerprint } = describePeriod(withDraft, withDraft.length - 1, txns);
  const auto = summary.transactionCount > 0 && summary.unclearedCount === 0 && summary.differenceCents === 0;
  return ctx.db.insert("reconciliationPeriods", {
    societyId: args.societyId,
    accountId: args.accountId,
    startDate,
    endDate: args.endDate,
    ...(last ? {} : { openingBalanceCents: Math.round(args.openingBalanceCents ?? 0) }),
    endingBalanceCents: args.endingBalanceCents,
    statementDocumentId: args.statementDocumentId,
    notes: args.notes?.trim() || undefined,
    ...(statementRead ? { statementRead } : {}),
    status: auto ? "auto_reconciled" : "in_progress",
    ...(auto
      ? {
          completedAtISO: nowISO,
          completedByUserId: actor.id,
          completedByName: actor.name,
          clearedFingerprint: fingerprint,
          clearedCount: summary.clearedCount,
          clearedBalanceCents: summary.clearedBalanceCents,
        }
      : {}),
    createdByUserId: actor.id,
    createdAtISO: nowISO,
    updatedAtISO: nowISO,
  });
}

export async function updatePeriodPortable(
  ctx: PortableMutationCtx,
  args: { id: string; endingBalanceCents?: number; openingBalanceCents?: number; statementDocumentId?: string; clearStatementDocument?: boolean; notes?: string },
) {
  const period = await requireOwnedRow<PeriodRow>(ctx, "reconciliationPeriods", args.id);
  if (period.status !== "in_progress") throw new Error("Reopen the reconciliation before changing it.");
  if (args.statementDocumentId && String(args.statementDocumentId) !== String(period.statementDocumentId ?? "")) await requireCitableDocument(ctx, args.statementDocumentId, period.societyId);
  const patch: Record<string, unknown> = { updatedAtISO: new Date().toISOString() };
  if (args.endingBalanceCents !== undefined) {
    if (!Number.isSafeInteger(args.endingBalanceCents)) throw new Error("Enter the statement ending balance.");
    patch.endingBalanceCents = args.endingBalanceCents;
  }
  if (args.openingBalanceCents !== undefined) {
    const ordered = await accountPeriods(ctx, period.accountId);
    if (ordered[0]?._id !== period._id) throw new Error("Only the first reconciliation for an account has an opening balance.");
    if (!Number.isSafeInteger(args.openingBalanceCents)) throw new Error("Enter the opening balance.");
    patch.openingBalanceCents = args.openingBalanceCents;
  }
  if (args.statementDocumentId) patch.statementDocumentId = args.statementDocumentId;
  if (args.clearStatementDocument) patch.statementDocumentId = undefined;
  if (args.notes !== undefined) patch.notes = args.notes.trim() || undefined;
  await ctx.db.patch(args.id, patch);
  return args.id;
}

/** Refuses while an earlier statement for the same account is in progress or out of balance. */
function assertEarlierStatementsSettled(ordered: PeriodRow[], index: number, txns: PeriodTransaction[]) {
  const described = ordered.slice(0, index).map((_, i) => describePeriod(ordered, i, txns));
  const blocker = earlierStatementBlocker(described, index);
  if (blocker) throw new Error(blocker.message);
}

export async function completePeriodPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const period = await requireOwnedRow<PeriodRow>(ctx, "reconciliationPeriods", id);
  if (period.status !== "in_progress") throw new Error("This reconciliation is already closed.");
  const ordered = await accountPeriods(ctx, period.accountId);
  const index = ordered.findIndex((p) => p._id === id);
  const txns = await accountTransactions(ctx, period.accountId);
  assertEarlierStatementsSettled(ordered, index, txns);
  const { summary, fingerprint } = describePeriod(ordered, index, txns);
  if (summary.differenceCents !== 0) {
    throw new Error("The difference must be $0.00 before you can complete this reconciliation.");
  }
  const comparison = await bookComparisonFor(ctx, period, ordered, txns);
  assertBooksTie(comparison);
  const nowISO = new Date().toISOString();
  const actor = await principalName(ctx, period.societyId);
  await ctx.db.patch(id, {
    status: "completed",
    report: reconciliationReport(comparison, summary, actor.name, nowISO),
    completedAtISO: nowISO,
    completedByUserId: actor.id,
    completedByName: actor.name,
    clearedFingerprint: fingerprint,
    clearedCount: summary.clearedCount,
    clearedBalanceCents: summary.clearedBalanceCents,
    outOfBalanceAtISO: undefined,
    outOfBalanceByName: undefined,
    outOfBalanceNote: undefined,
    updatedAtISO: nowISO,
  });
  return id;
}

export async function reopenPeriodPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const period = await requireOwnedRow<PeriodRow>(ctx, "reconciliationPeriods", id);
  if (period.status === "in_progress") return id;
  const ordered = await accountPeriods(ctx, period.accountId);
  if (ordered.some((p) => p._id !== id && p.status === "in_progress")) {
    throw new Error("Finish or discard the open reconciliation for this account first.");
  }
  await ctx.db.patch(id, {
    status: "in_progress",
    completedAtISO: undefined,
    completedByUserId: undefined,
    completedByName: undefined,
    clearedFingerprint: undefined,
    clearedCount: undefined,
    clearedBalanceCents: undefined,
    report: undefined,
    updatedAtISO: new Date().toISOString(),
  });
  return id;
}

export async function removePeriodPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const period = await requireOwnedRow<PeriodRow>(ctx, "reconciliationPeriods", id);
  if (period.status !== "in_progress") throw new Error("Reopen the reconciliation before discarding it.");
  const ordered = await accountPeriods(ctx, period.accountId);
  if (ordered[ordered.length - 1]?._id !== id) throw new Error("Only the latest reconciliation for an account can be discarded.");
  await ctx.db.delete(id);
}

/**
 * Record that closed periods covering a changed transaction no longer match.
 * The periods query derives the same state for changes made elsewhere (CSV
 * import, sync, edits); this stamps when it was first detected.
 */
export async function flagChangedPeriods(
  ctx: PortableMutationCtx,
  accountId: string | undefined,
  date: string | undefined,
  change?: { byName: string; note: string },
) {
  if (!accountId || !date) return;
  const ordered = await accountPeriods(ctx, accountId);
  const covering = ordered.filter((p) => isClosedStatus(p.status) && p.startDate <= date && p.endDate >= date);
  if (!covering.length) return;
  for (const period of covering) {
    const { status } = describePeriod(ordered, ordered.indexOf(period), await periodTransactions(ctx, period));
    if (status === "out_of_balance" && period.status !== "out_of_balance") {
      await ctx.db.patch(period._id, {
        status: "out_of_balance",
        outOfBalanceAtISO: new Date().toISOString(),
        ...(change ? { outOfBalanceByName: change.byName, outOfBalanceNote: change.note.slice(0, 200) } : {}),
      });
    }
  }
}

/* ------------------------------------------- reconciliation by month */

type MonthTxnRow = PeriodTransaction & {
  description?: string;
  counterparty?: string;
  category?: string;
  accountingAccountId?: string;
  matchedKind?: string;
  reconciliationNote?: string;
  receiptDocumentId?: string;
};

/**
 * One account's year as a month strip (status per month from its statement
 * periods and lines) and, for a chosen month, its transactions with a running
 * balance, the statement covering it and whether that statement can be
 * auto-reconciled.
 */
export async function accountMonthsPortable(
  ctx: PortableQueryCtx,
  args: { societyId: string; accountId: string; year: number; month?: string },
) {
  await requireSocietyMembership(ctx, args.societyId);
  const account = await getOwned(ctx, "financialAccounts", args.accountId, args.societyId);
  const [{ periods }, rawTxns, profiles, ledgerAccounts] = await Promise.all([
    periodsPortable(ctx, { societyId: args.societyId }),
    ctx.db.query<MonthTxnRow>("financialTransactions").withIndex("by_account", (q) => q.eq("accountId", args.accountId)).collect(),
    ctx.db.query<PortableDoc & { openingBalanceCents?: number; openingDate?: string }>("bankAccountProfiles").withIndex("by_account", (q) => q.eq("accountId", args.accountId)).collect(),
    ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect(),
  ]);
  const today = todayDateOnly();
  const txns = rawTxns.map((row) => ({ ...row, _id: String(row._id), accountId: String(row.accountId) }));
  const accountPeriodRows = periods.filter((period) => String(period.accountId) === String(args.accountId));
  const year = Number.isInteger(args.year) ? args.year : Number(today.slice(0, 4));
  const months = monthStatusesForYear(year, accountPeriodRows, txns.map((row) => row.date), today);
  const firstYear = Math.min(
    Number(today.slice(0, 4)),
    ...txns.map((row) => Number(row.date.slice(0, 4))),
    ...accountPeriodRows.map((period) => Number(String(period.startDate).slice(0, 4))),
  );
  const years = Array.from({ length: Number(today.slice(0, 4)) - firstYear + 1 }, (_, index) => firstYear + index).reverse();
  const profile = profiles[0] ?? null;
  const currentBalanceCents = bankAccountBalanceCents({ balanceCents: account.balanceCents }, profile, txns);

  const buildDetail = async (month: string) => {
    const { start, end } = monthBounds(month);
    const ledgerById = new Map(ledgerAccounts.map((row) => [String(row._id), row]));
    const inMonth = txns.filter((row) => row.date >= start && row.date <= end);
    const opening = balanceBefore(currentBalanceCents, txns, start);
    const lines = withRunningBalance(inMonth, opening).map((row) => {
      const ledger = row.accountingAccountId ? ledgerById.get(String(row.accountingAccountId)) : undefined;
      return {
        _id: row._id,
        date: row.date,
        description: row.description ?? "",
        counterparty: row.counterparty,
        amountCents: row.amountCents,
        balanceCents: row.balanceCents,
        reconciled: Boolean(row.reconciledAtISO),
        matchedKind: row.matchedKind,
        reconciliationNote: row.reconciliationNote,
        ledgerLabel: ledger ? (ledger.code ? `${ledger.code} · ${ledger.name}` : String(ledger.name)) : row.category && !/^uncategori[sz]ed$/i.test(row.category) ? row.category : undefined,
        hasReceipt: Boolean(row.receiptDocumentId),
      };
    });
    const status = months.find((entry) => entry.month === month);
    const period = status?.periodId ? accountPeriodRows.find((row) => String(row._id) === String(status.periodId)) : undefined;
    let autoReconcile: AutoReconcileReadiness | null = null;
    if (period && period.status === "in_progress") {
      const ordered = orderPeriods(accountPeriodRows);
      const index = ordered.findIndex((row) => String(row._id) === String(period._id));
      const periodLines = transactionsInPeriod(txns, period);
      autoReconcile = autoReconcileReadiness(beginningBalanceFor(ordered, index), period.endingBalanceCents, periodLines);
    }
    const statementCandidate = period?.statementDocumentId
      ? await ctx.db.get(String(period.statementDocumentId), "documents").catch(() => null)
      : null;
    // A period can cite any document of the workspace: name only one this person may open.
    const statementDocument = statementCandidate && (await financeSourceDocumentPredicate(ctx, args.societyId))(statementCandidate) ? statementCandidate : null;
    return {
      month,
      start,
      end,
      openingBalanceCents: opening,
      feedEndingBalanceCents: opening + inMonth.reduce((sum, row) => sum + row.amountCents, 0),
      lines,
      period: period
        ? {
            _id: String(period._id),
            startDate: period.startDate,
            endDate: period.endDate,
            status: period.status,
            effectiveStatus: period.effectiveStatus,
            beginningBalanceCents: period.beginningBalanceCents,
            clearedBalanceCents: period.clearedBalanceCents,
            endingBalanceCents: period.endingBalanceCents,
            differenceCents: period.differenceCents,
            clearedCount: period.clearedCount,
            transactionCount: period.transactionCount,
            unclearedCount: period.unclearedCount,
            completedAtISO: period.completedAtISO,
            completedByName: period.completedByName,
            blockedBy: period.blockedBy,
          }
        : null,
      statementDocument: statementDocument && String(statementDocument.societyId) === String(args.societyId)
        ? { _id: String(statementDocument._id), title: String(statementDocument.title ?? "Statement"), fileName: statementDocument.fileName as string | undefined }
        : null,
      autoReconcile,
    };
  };
  const detail = args.month && /^\d{4}-\d{2}$/.test(args.month) ? await buildDetail(args.month) : null;
  return {
    account: { _id: String(account._id), name: String(account.name), code: account.code as string | undefined, currency: String(account.currency ?? "CAD") },
    year,
    years,
    months,
    currentBalanceCents,
    detail,
  };
}

/**
 * Complete an open statement in one step when every line is matched or
 * categorised and clearing the categorised ones leaves no difference: those
 * lines are cleared as "categorised" and the statement closes auto-reconciled.
 */
export async function autoReconcilePeriodPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const period = await requireOwnedRow<PeriodRow>(ctx, "reconciliationPeriods", id);
  if (period.status !== "in_progress") throw new Error("This reconciliation is already closed.");
  const ordered = await accountPeriods(ctx, period.accountId);
  const index = ordered.findIndex((p) => p._id === id);
  const txns = await accountTransactions(ctx, period.accountId);
  assertEarlierStatementsSettled(ordered, index, txns);
  const lines = transactionsInPeriod(txns, period) as Array<PeriodTransaction & { category?: string; accountingAccountId?: string }>;
  const readiness = autoReconcileReadiness(beginningBalanceFor(ordered, index), period.endingBalanceCents, lines);
  if (!readiness.ready) throw new Error(readiness.reason ?? "This statement can't be auto-reconciled yet.");
  const comparison = await bookComparisonFor(ctx, period, ordered, txns);
  assertBooksTie(comparison);
  const nowISO = new Date().toISOString();
  const actor = await principalName(ctx, period.societyId);
  for (const line of lines) {
    if (!readiness.toClearIds.includes(String(line._id))) continue;
    await ctx.db.patch(String(line._id), {
      reconciledAtISO: nowISO,
      reconciledByName: actor.name,
      matchedKind: "categorized",
      matchedId: String(line.accountingAccountId ?? line.category ?? "categorized"),
      reconciliationNote: `Auto-reconciled: categorised as ${line.category ?? "a ledger account"}`,
    });
  }
  const after = await accountTransactions(ctx, period.accountId);
  const { summary, fingerprint } = describePeriod(ordered, index, after);
  if (summary.differenceCents !== 0) throw new Error("The difference must be $0.00 before you can complete this reconciliation.");
  await ctx.db.patch(id, {
    status: "auto_reconciled",
    report: reconciliationReport(comparison, summary, actor.name, nowISO),
    completedAtISO: nowISO,
    completedByUserId: actor.id,
    completedByName: actor.name,
    clearedFingerprint: fingerprint,
    clearedCount: summary.clearedCount,
    clearedBalanceCents: summary.clearedBalanceCents,
    outOfBalanceAtISO: undefined,
    outOfBalanceByName: undefined,
    outOfBalanceNote: undefined,
    updatedAtISO: nowISO,
  });
  return { cleared: readiness.toClearIds.length };
}

/* ------------------------------------------------ the statement against the books */

/** Ledger lines and journal entries read to compare one statement with the books (see shared/reconciliationBooks.ts). */
const BOOK_LINE_LIMIT = 4000;
/** Outstanding items and unrecorded rows kept in a completed statement's report. */
const REPORT_ITEM_LIMIT = 300;

type StatementBooks = {
  ledger: { _id: string; label: string; isSelf: boolean } | null;
  comparison: BookComparison | null;
  /** Why the books can't be compared here, when they can't. */
  unavailable?: string;
};

function accountLabel(account: PortableDoc) {
  return account.code ? `${String(account.code)} · ${String(account.name ?? "")}` : String(account.name ?? "Account");
}

/**
 * The statement compared with the ledger account the bank account posts to.
 * Null comparison when that ledger account has no posted lines (the books
 * aren't kept for it here): the statement then reconciles the bank lines only.
 */
async function bookComparisonFor(ctx: PortableQueryCtx, period: PeriodRow, ordered: PeriodRow[], txns: PeriodTransaction[]): Promise<StatementBooks> {
  const societyId = String(period.societyId);
  const ledgerId = await cashLedgerAccountId(ctx, societyId, String(period.accountId));
  const ledgerAccount = await ctx.db.get(ledgerId, "financialAccounts");
  const ledger = ledgerAccount && String(ledgerAccount.societyId) === societyId
    ? { _id: ledgerId, label: accountLabel(ledgerAccount), isSelf: ledgerId === String(period.accountId) }
    : null;
  if (!ledger) return { ledger: null, comparison: null };
  const rawLines = await ctx.db.query("journalLines").withIndex("by_account", (q) => q.eq("accountId", ledgerId)).take(BOOK_LINE_LIMIT + 1);
  if (rawLines.length > BOOK_LINE_LIMIT) {
    // The limit counts every line on the ledger account, not just this statement's dates, so a shorter
    // statement doesn't help and there is no setting for it: say what still works and how to check by hand.
    return {
      ledger,
      comparison: null,
      unavailable: `${ledger.label} has more than ${BOOK_LINE_LIMIT.toLocaleString("en-CA")} book lines, more than this screen compares at once, so this statement isn't compared with the books. You can still complete it once the bank lines balance (a difference of $0.00). To check the books, open the general ledger for ${ledger.label} over the statement dates and compare its closing balance with the statement's ending balance.`,
    };
  }
  const entryIds = [...new Set(rawLines.map((line) => String(line.journalEntryId)))];
  const [entries, basis] = await Promise.all([
    Promise.all(entryIds.map((entryId) => ctx.db.get(entryId, "journalEntries"))),
    booksAccountingBasis(ctx, societyId),
  ]);
  const entryById = new Map<string, PortableDoc>();
  for (const entry of entries) {
    if (!entry || String(entry.societyId) !== societyId || entry.status !== "posted") continue;
    if (!entryCountsForBasis({ basis: entry.basis as string | undefined, source: entry.source as string | undefined }, basis)) continue;
    entryById.set(String(entry._id), entry);
  }
  const lines: BookLine[] = [];
  for (const line of rawLines) {
    const entry = entryById.get(String(line.journalEntryId));
    if (!entry || !isDateOnly(entry.date)) continue;
    lines.push({
      _id: String(line._id),
      journalEntryId: String(entry._id),
      date: String(entry.date),
      side: String(line.side),
      amountCents: Number(line.amountCents),
      financialTransactionId: line.financialTransactionId ? String(line.financialTransactionId) : undefined,
      source: entry.source ? String(entry.source) : undefined,
      memo: entry.memo ? String(entry.memo) : undefined,
      description: line.description ? String(line.description) : undefined,
      entryNumber: entry.entryNumber ? String(entry.entryNumber) : undefined,
      reference: entry.reference ? String(entry.reference) : undefined,
    });
  }
  if (!lines.length) return { ledger, comparison: null };
  const manualClearings: ManualClearing[] = ordered.flatMap((row) =>
    (Array.isArray(row.clearedBookLineIds) ? row.clearedBookLineIds : []).map((journalLineId: unknown) => ({ journalLineId: String(journalLineId), periodId: String(row._id), periodEndDate: row.endDate })));
  const comparison = compareStatementWithBooks({
    statement: { _id: String(period._id), startDate: period.startDate, endDate: period.endDate, endingBalanceCents: period.endingBalanceCents },
    firstStatementStart: ordered[0]?.startDate ?? period.startDate,
    lines,
    rows: txns.map((row) => ({ ...row, description: (row as PeriodTransaction & { description?: string }).description })),
    manualClearings,
  });
  return { ledger, comparison };
}

function assertBooksTie(books: StatementBooks) {
  const comparison = books.comparison;
  if (!comparison || comparison.differenceCents === 0) return;
  const unrecorded = comparison.notRecorded.length;
  throw new Error(
    `The books don't agree with this statement yet: the adjusted bank balance and the book balance for ${books.ledger?.label ?? "the ledger account"} differ by ${formatCents(comparison.differenceCents)}.` +
      (unrecorded ? ` ${unrecorded === 1 ? "One bank line is" : `${unrecorded} bank lines are`} not recorded in the books.` : " Check the outstanding items."),
  );
}

function formatCents(cents: number) {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}$${Math.floor(abs / 100).toLocaleString("en-CA")}.${String(abs % 100).padStart(2, "0")}`;
}

/** The reconciliation report kept with a completed statement. Older statements have none and keep their stored figures. */
function reconciliationReport(books: StatementBooks, summary: ReturnType<typeof summarizePeriod>, completedByName: string, nowISO: string) {
  const comparison = books.comparison;
  return {
    generatedAtISO: nowISO,
    completedByName,
    beginningBalanceCents: summary.beginningBalanceCents,
    clearedDepositsCents: summary.clearedDepositsCents,
    clearedPaymentsCents: summary.clearedPaymentsCents,
    clearedBalanceCents: summary.clearedBalanceCents,
    statementEndingBalanceCents: summary.endingBalanceCents,
    statementDifferenceCents: summary.differenceCents,
    transactionCount: summary.transactionCount,
    ...(books.ledger ? { ledgerAccountId: books.ledger._id, ledgerAccountLabel: books.ledger.label } : {}),
    ...(comparison
      ? {
          booksCompared: true,
          outstandingPaymentsCents: comparison.outstandingPaymentsCents,
          depositsInTransitCents: comparison.depositsInTransitCents,
          adjustedBankBalanceCents: comparison.adjustedBankBalanceCents,
          bookBalanceCents: comparison.bookBalanceCents,
          differenceCents: comparison.differenceCents,
          bookFingerprint: comparison.fingerprint,
          outstanding: comparison.outstanding.slice(0, REPORT_ITEM_LIMIT).map((item) => ({
            journalLineId: item.journalLineId,
            journalEntryId: item.journalEntryId,
            date: item.date,
            description: item.description.slice(0, 200),
            amountCents: item.amountCents,
          })),
          outstandingCount: comparison.outstanding.length,
        }
      : { booksCompared: false }),
  };
}

type StatementRow = PeriodTransaction & { description?: string; counterparty?: string; matchedKind?: string; reconciliationNote?: string };

/**
 * One statement in full: its bank lines (with where each stands in the
 * books), the comparison with the books, its neighbours for moving a line,
 * and the report kept when it was completed.
 */
export async function statementPortable(ctx: PortableQueryCtx, { id }: { id: string }) {
  const period = await requireOwnedRow<PeriodRow>(ctx, "reconciliationPeriods", id);
  await requireSocietyMembership(ctx, period.societyId);
  const account = await getOwned(ctx, "financialAccounts", String(period.accountId), period.societyId);
  const ordered = await accountPeriods(ctx, String(period.accountId));
  const index = ordered.findIndex((row) => row._id === period._id);
  const txns = await accountTransactions(ctx, String(period.accountId));
  const described = ordered.map((_, i) => describePeriod(ordered, i, txns));
  const here = described[index];
  const books = await bookComparisonFor(ctx, period, ordered, txns);
  const unrecorded = new Set((books.comparison?.notRecorded ?? []).filter((row) => row.inThisStatement).map((row) => row.transactionId));
  const neighbour = (i: number) => {
    const entry = described[i];
    return entry ? { _id: String(entry.period._id), startDate: entry.period.startDate, endDate: entry.period.endDate, status: entry.status } : null;
  };
  const report = period.report && typeof period.report === "object" ? period.report : null;
  return {
    period: {
      _id: String(period._id),
      accountId: String(period.accountId),
      startDate: period.startDate,
      endDate: period.endDate,
      status: period.status,
      effectiveStatus: here.status,
      ...here.summary,
      completedAtISO: period.completedAtISO,
      completedByName: period.completedByName,
      statementDocumentId: period.statementDocumentId,
      blockedBy: period.status === "in_progress" ? earlierStatementBlocker(described, index) ?? undefined : undefined,
    },
    account: { _id: String(account._id), name: String(account.name), code: account.code as string | undefined, currency: String(account.currency ?? "CAD") },
    ledger: books.ledger,
    books: books.comparison,
    booksUnavailable: books.unavailable,
    /** Set on a completed statement whose books changed after it was completed. */
    booksChangedSinceCompletion: Boolean(report && books.comparison && typeof report.bookFingerprint === "string" && report.bookFingerprint !== books.comparison.fingerprint),
    report,
    bankRows: (here.lines as StatementRow[]).map((row) => ({
      _id: String(row._id),
      date: row.date,
      statementDate: statementDateOf(row),
      moved: statementDateOf(row) !== row.date,
      description: String(row.description ?? "").trim() || String(row.counterparty ?? "").trim() || "Bank transaction",
      counterparty: row.counterparty,
      amountCents: row.amountCents,
      cleared: Boolean(row.reconciledAtISO),
      recorded: books.comparison ? !unrecorded.has(String(row._id)) : null,
      matchedKind: row.matchedKind,
    })),
    previousPeriod: neighbour(index - 1),
    nextPeriod: neighbour(index + 1),
    statementPdf: period.statementRead && typeof period.statementRead === "object" ? statementPdfView(period.statementRead as StoredStatementRead, period, here.lines as StatementRow[]) : null,
  };
}

/**
 * The statement PDF a reconciliation was started from: its figures and
 * check, and (when its lines added up) its lines compared with the
 * statement's bank lines. Only lists; nothing is ticked off from it.
 */
function statementPdfView(read: StoredStatementRead, period: PeriodRow, rows: StatementRow[]) {
  const { lines: _lines, ...figures } = read;
  const bankLines = rows.map((row) => ({
    _id: String(row._id),
    date: statementDateOf(row),
    description: String(row.description ?? "").trim() || String(row.counterparty ?? "").trim() || "Bank transaction",
    amountCents: row.amountCents,
  }));
  return { ...figures, comparison: compareStoredStatement(read, period, bankLines) };
}

/** The statement a bank row belongs to now, and the account's statements in order. */
async function statementOfRow(ctx: PortableQueryCtx, txn: PeriodTransaction & { accountId?: string | null }) {
  const ordered = await accountPeriods(ctx, String(txn.accountId ?? ""));
  const date = statementDateOf(txn);
  const index = ordered.findIndex((row) => row.startDate <= date && row.endDate >= date);
  return { ordered, index, period: index >= 0 ? ordered[index] : null };
}

function refuseClosed(period: PeriodRow | null | undefined, action: string) {
  if (period && isClosedStatus(period.status)) {
    throw new Error(`The ${statementRangeLabel(period.startDate, period.endDate)} statement is completed. Reopen it before you ${action}.`);
  }
}

/**
 * Move a bank line to the previous or next statement, for a line the bank
 * put on a different statement than its date suggests. Both statements must
 * be open (a later statement that doesn't exist yet is fine).
 */
export async function moveTransactionPortable(ctx: PortableMutationCtx, { txnId, direction }: { txnId: string; direction: string }) {
  if (direction !== "previous" && direction !== "next") throw new Error("Move the line to the previous or next statement.");
  const txn = await ctx.db.get(txnId, "financialTransactions");
  if (!txn || typeof txn.societyId !== "string") throw new Error("financialTransactions not found.");
  await requirePermissionPortable(ctx, txn.societyId, "financials:write");
  await getOwned(ctx, "financialTransactions", txnId, txn.societyId);
  const row = { ...txn, _id: String(txn._id), accountId: String(txn.accountId) } as unknown as PeriodTransaction;
  const { ordered, index, period } = await statementOfRow(ctx, row);
  if (!period) throw new Error("This line isn't on a statement yet. Start the statement that covers it first.");
  refuseClosed(period, "move a line out of it");
  let target: string;
  if (direction === "previous") {
    const previous = ordered[index - 1];
    if (!previous) throw new Error("There is no earlier statement for this account.");
    refuseClosed(previous, "move a line into it");
    target = previous.endDate;
  } else {
    const next = ordered[index + 1];
    refuseClosed(next, "move a line into it");
    target = next ? next.startDate : addDaysToDateOnly(period.endDate, 1) ?? period.endDate;
  }
  // Moving a line back to the statement its own date falls in clears the move.
  const targetIndex = direction === "previous" ? index - 1 : index + 1;
  const targetPeriod = ordered[targetIndex];
  const ownDate = String(txn.date);
  const home = targetPeriod ? ownDate >= targetPeriod.startDate && ownDate <= targetPeriod.endDate : ownDate > period.endDate;
  await ctx.db.patch(txnId, { reconciliationDate: home ? undefined : target });
  return { statementDate: home ? ownDate : target };
}

/**
 * A bank line that the books already carry as an outstanding cheque, payment
 * or deposit (a manual entry, a bill payment recorded without its bank line):
 * link the two so the line isn't recorded twice. Only the link changes; the
 * entry keeps its date and amounts, so a locked period doesn't stop it.
 */
export async function matchBookEntryPortable(ctx: PortableMutationCtx, { txnId, journalLineId }: { txnId: string; journalLineId: string }) {
  const txn = await ctx.db.get(txnId, "financialTransactions");
  if (!txn || typeof txn.societyId !== "string") throw new Error("financialTransactions not found.");
  const societyId = txn.societyId;
  await requirePermissionPortable(ctx, societyId, "financials:write");
  await getOwned(ctx, "financialTransactions", txnId, societyId);
  const line = await getOwned(ctx, "journalLines", journalLineId, societyId);
  const entry = await getOwned(ctx, "journalEntries", String(line.journalEntryId), societyId);
  if (entry.status !== "posted") throw new Error("Match the bank line to a posted entry.");
  const ledgerId = await cashLedgerAccountId(ctx, societyId, String(txn.accountId));
  if (String(line.accountId) !== ledgerId) throw new Error("That entry isn't on the ledger account this bank account posts to.");
  if (line.financialTransactionId) throw new Error("That entry is already matched to a bank line.");
  const linked = await ctx.db.query("journalLines").withIndex("by_financial_transaction", (q) => q.eq("financialTransactionId", txnId)).take(20);
  for (const other of linked) {
    const otherEntry = await ctx.db.get(String(other.journalEntryId), "journalEntries");
    if (otherEntry && otherEntry.status === "posted") throw new Error("This bank line is already in the books. Void its other entry first if the two are the same payment.");
  }
  const signed = line.side === "debit" ? Number(line.amountCents) : -Number(line.amountCents);
  if (signed !== Number(txn.amountCents)) throw new Error("The amounts differ. Match a bank line to a book entry for the same amount.");
  if (isPaymentLinkKind(txn.matchedKind)) throw new Error(paymentLinkRefusal(txn.matchedKind, "match it to something else") ?? "This bank line is linked to a payment.");
  const { period } = await statementOfRow(ctx, { ...txn, _id: String(txn._id), accountId: String(txn.accountId) } as unknown as PeriodTransaction);
  refuseClosed(period, "match a line in it");
  const actor = await principalName(ctx, societyId);
  const label = String(entry.memo ?? "").trim() || "a journal entry";
  // Only the link between the bank line and the entry's line changes (allowed
  // inside a locked period): never a date, account or amount. The books change
  // log keeps who did it and when.
  await ctx.db.patch(String(line._id), { financialTransactionId: txnId, updatedAtISO: new Date().toISOString() });
  await ctx.db.patch(txnId, {
    reconciledAtISO: txn.reconciledAtISO ?? new Date().toISOString(),
    reconciledByName: txn.reconciledByName ?? actor.name,
    matchedKind: "journal",
    matchedId: String(entry._id),
    reconciliationNote: `In the books: ${label}`.slice(0, 200),
  });
  await recordLedgerChange(ctx, societyId, {
    recordTable: "journalEntries",
    recordId: String(entry._id),
    recordLabel: bookEntryLabel(entry),
    action: "edited",
    summary: `Matched the bank line of ${String(txn.date)} to ${bookEntryLabel(entry)}`,
    ledgerDates: [String(entry.date), String(txn.date)],
    before: { journalLineId: String(line._id), financialTransactionId: null },
    after: { journalLineId: String(line._id), financialTransactionId: txnId },
  });
  return { journalEntryId: String(entry._id) };
}

function bookEntryLabel(entry: Readonly<Record<string, unknown>>) {
  return journalEntryLabel({ entryNumber: typeof entry.entryNumber === "string" ? entry.entryNumber : undefined, memo: typeof entry.memo === "string" ? entry.memo : undefined }).slice(0, 120);
}

/** Undo matchBookEntry: the entry is outstanding again and the bank line not recorded. */
export async function unmatchBookEntryPortable(ctx: PortableMutationCtx, { txnId }: { txnId: string }) {
  const txn = await ctx.db.get(txnId, "financialTransactions");
  if (!txn || typeof txn.societyId !== "string") throw new Error("financialTransactions not found.");
  const societyId = txn.societyId;
  await requirePermissionPortable(ctx, societyId, "financials:write");
  await getOwned(ctx, "financialTransactions", txnId, societyId);
  if (txn.matchedKind !== "journal") throw new Error("This bank line isn't matched to a book entry.");
  const { period } = await statementOfRow(ctx, { ...txn, _id: String(txn._id), accountId: String(txn.accountId) } as unknown as PeriodTransaction);
  refuseClosed(period, "unmatch a line in it");
  const lines = await ctx.db.query("journalLines").withIndex("by_financial_transaction", (q) => q.eq("financialTransactionId", txnId)).take(20);
  const unlinked: string[] = [];
  for (const line of lines) {
    if (String(line.journalEntryId) === String(txn.matchedId)) {
      await ctx.db.patch(String(line._id), { financialTransactionId: undefined, updatedAtISO: new Date().toISOString() });
      unlinked.push(String(line._id));
    }
  }
  await ctx.db.patch(txnId, { reconciledAtISO: undefined, reconciledByName: undefined, matchedKind: undefined, matchedId: undefined, reconciliationNote: undefined });
  const entry = txn.matchedId ? await ctx.db.get(String(txn.matchedId), "journalEntries") : null;
  if (entry && String(entry.societyId) === societyId) {
    await recordLedgerChange(ctx, societyId, {
      recordTable: "journalEntries",
      recordId: String(entry._id),
      recordLabel: bookEntryLabel(entry),
      action: "edited",
      summary: `Unmatched the bank line of ${String(txn.date)} from ${bookEntryLabel(entry)}`,
      ledgerDates: [String(entry.date), String(txn.date)],
      before: { journalLineIds: unlinked, financialTransactionId: txnId },
      after: { journalLineIds: unlinked, financialTransactionId: null },
    });
  }
}

/**
 * Mark a book entry as cleared on this statement when the bank feed doesn't
 * carry it (an account without a feed, a line missing from an import), or
 * take that mark off. Only on an open statement.
 */
export async function setBookLineClearedPortable(ctx: PortableMutationCtx, { id, journalLineId, cleared }: { id: string; journalLineId: string; cleared: boolean }) {
  const period = await requireOwnedRow<PeriodRow>(ctx, "reconciliationPeriods", id);
  await requirePermissionPortable(ctx, period.societyId, "financials:write");
  if (period.status !== "in_progress") throw new Error("Reopen the reconciliation before changing it.");
  const line = await getOwned(ctx, "journalLines", journalLineId, period.societyId);
  const ledgerId = await cashLedgerAccountId(ctx, period.societyId, String(period.accountId));
  if (String(line.accountId) !== ledgerId) throw new Error("That entry isn't on the ledger account this bank account posts to.");
  const current: string[] = Array.isArray(period.clearedBookLineIds) ? period.clearedBookLineIds.map(String) : [];
  const next = cleared ? [...new Set([...current, journalLineId])] : current.filter((value) => value !== journalLineId);
  if (next.length > 2000) throw new Error("A statement can hold at most 2,000 entries cleared by hand.");
  await ctx.db.patch(id, { clearedBookLineIds: next.length ? next : undefined, updatedAtISO: new Date().toISOString() });
}

/* ------------------------------------------------ ready to close? */

const READINESS_ROW_LIMIT = 5000;

/**
 * The readiness list for closing a period or locking the books through
 * `endDate`: reconciliation of each bank or card account through that date,
 * uncategorized bank lines, and drafts dated in the period (`startDate`
 * onwards; everything up to `endDate` when it is left out).
 */
export async function computeCloseReadiness(ctx: PortableQueryCtx, societyId: string, startDate: string | undefined, endDate: string): Promise<{ items: ReadinessItem[]; warningCount: number }> {
  const from = startDate && isDateOnly(startDate) ? startDate : "0000-01-01";
  const [accounts, profiles, bankRows, draftEntries, draftBills, draftInvoices] = await Promise.all([
    ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(1000),
    ctx.db.query("bankAccountProfiles").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(1000),
    ctx.db.query("financialTransactions").withIndex("by_society_date", (q) => q.eq("societyId", societyId).gte("date", from).lte("date", endDate)).take(READINESS_ROW_LIMIT + 1),
    ctx.db.query("journalEntries").withIndex("by_society_status_date", (q) => q.eq("societyId", societyId).eq("status", "draft").gte("date", from).lte("date", endDate)).take(1000),
    ctx.db.query("bills").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "draft")).take(1000),
    ctx.db.query("invoices").withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "draft")).take(1000),
  ]);
  const archived = new Set(profiles.filter((row) => row.archivedAtISO).map((row) => String(row.accountId)));
  const readinessAccounts: ReadinessAccount[] = [];
  for (const account of accounts) {
    const accountId = String(account._id);
    if (!RECONCILABLE_ACCOUNT_TYPES.has(String(account.accountType ?? "").toLowerCase()) || archived.has(accountId) || account.mergedIntoAccountId) continue;
    const ordered = await accountPeriods(ctx, accountId);
    const txns = await accountTransactions(ctx, accountId);
    if (!ordered.length && !txns.some((row) => row.date <= endDate)) continue;
    const described = ordered.map((_, index) => describePeriod(ordered, index, txns));
    const reconciledThrough = [...described].reverse().find((entry) => entry.status === "completed" || entry.status === "auto_reconciled")?.period.endDate;
    const problem = described.find((entry) => entry.period.startDate <= endDate && (entry.status === "in_progress" || entry.status === "out_of_balance"));
    // An account archived in the chart of accounts is listed only when the period has its activity or an unfinished statement.
    if (account.archivedAtISO && !problem && !txns.some((row) => row.date >= from && row.date <= endDate)) continue;
    readinessAccounts.push({
      _id: accountId,
      name: String(account.name ?? "Account"),
      ...(reconciledThrough ? { reconciledThrough } : {}),
      ...(problem ? { problem: { periodId: String(problem.period._id), startDate: problem.period.startDate, endDate: problem.period.endDate, status: problem.status === "in_progress" ? "in_progress" : "out_of_balance" } } : {}),
    });
  }
  const rows = bankRows.slice(0, READINESS_ROW_LIMIT);
  const uncategorized = rows.filter((row) =>
    isUncategorized({ category: row.category as string | undefined }) &&
    !row.accountingAccountId &&
    !(Array.isArray(row.lines) && row.lines.length) &&
    !isPaymentLinkKind(row.matchedKind) &&
    row.matchedKind !== "journal");
  const inPeriod = (date: unknown) => typeof date === "string" && date >= from && date <= endDate;
  const items = closeReadinessItems({
    endDate,
    accounts: readinessAccounts.sort((a, b) => a.name.localeCompare(b.name)),
    uncategorizedCount: uncategorized.length,
    uncategorizedCapped: bankRows.length > READINESS_ROW_LIMIT,
    draftEntryCount: draftEntries.length,
    draftBillCount: draftBills.filter((row) => inPeriod(row.billDate)).length,
    draftInvoiceCount: draftInvoices.filter((row) => inPeriod(row.issueDate)).length,
  });
  return { items, warningCount: items.filter((item) => item.status === "warn").length };
}

export async function closeReadinessPortable(ctx: PortableQueryCtx, { societyId, startDate, endDate }: { societyId: string; startDate?: string; endDate: string }) {
  await requirePermissionPortable(ctx, societyId, "financials:read");
  if (!isDateOnly(endDate)) throw new Error("Choose the date to close through.");
  return computeCloseReadiness(ctx, societyId, startDate, endDate);
}
