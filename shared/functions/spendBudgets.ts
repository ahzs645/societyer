import { recycle } from "./recycleBin";
/**
 * PORTABLE FUNCTIONS: committee spend budgets.
 *
 * A spend budget caps what a committee and/or named people may spend per
 * cycle (weekly, monthly, quarterly, yearly) or once. "% spent" comes from
 * spend entries (shared/spendBudgets.ts); `loadSpendSources` is the one place
 * that decides which records count: expense claims, approved bills' lines and
 * money-out bank transactions assigned to a budget (a claim's matched payout
 * line is not counted twice; see shared/spendBudgets.ts). A budget's owner is
 * warned at 80% and 100% of the limit (`scanSpendBudgetAlerts`, run with the
 * workspace alert scan). Each handler runs unchanged on hosted Convex, the
 * local Dexie runtime, and the convex-test oracle.
 */

import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, requireOwnedRow, requireSocietyMembership } from "./access";
import { requirePermissionPortable } from "./permissions";
import { todayDateOnly } from "../dateOnly";
import { billPaidCents, billTotalCents } from "../bills";
import { resolutionCalendarDate, resolutionTimeZone } from "../writtenResolutionEvidence";
import { lineGrossCents } from "../salesTax/taxCodes";
import {
  SPEND_BUDGET_CYCLE_LABELS,
  SPEND_BUDGET_STATUS_LABELS,
  CLAIM_PAYOUT_MATCH_KIND,
  billSpendEntries,
  budgetSpend,
  spendAlertLevel,
  type BillForSpend,
  claimBudgetImpact,
  claimSpendEntries,
  cycleWindow,
  isClaimPayoutOnBudget,
  isAssignedToBudget,
  spendBudgetStatus,
  transactionSpendEntries,
  validateSpendBudget,
  type ClaimForSpend,
  type CommitteeMemberLike,
  type SpendBudgetCycle,
  type SpendBudgetLike,
  type SpendSource,
  type TransactionForSpend,
  type UserLike,
} from "../spendBudgets";

export type SpendBudgetRow = PortableDoc & SpendBudgetLike & {
  societyId: string;
  name: string;
  currency: string;
  notes?: string;
  /** Warned at 80% and 100% of the limit. */
  ownerUserId?: string;
  createdAtISO: string;
};

type BillRow = PortableDoc & {
  societyId: string;
  status: string;
  billDate: string;
  vendorName?: string;
  billNumber?: string;
  lines: Array<{ key: string; amountCents: number; taxCode?: string; taxIncluded?: boolean; spendBudgetId?: string }>;
  payments?: Array<{ amountCents: number; kind?: string; reversedDate?: string }>;
};

/** Bills as spend: each line's amount with tax, the bill's paid share. */
function billsForSpend(bills: readonly BillRow[]): BillForSpend[] {
  return bills
    .filter((bill) => bill.lines?.some((line) => line.spendBudgetId))
    .map((bill) => ({
      _id: String(bill._id),
      status: bill.status,
      billDate: bill.billDate,
      totalCents: billTotalCents(bill.lines),
      paidCents: billPaidCents(bill.payments ?? []),
      lines: bill.lines.map((line) => ({ key: line.key, amountCents: line.amountCents, spendBudgetId: line.spendBudgetId, grossCents: lineGrossCents(line) })),
    }));
}

type ClaimRow = PortableDoc & ClaimForSpend & { title: string; claimantName: string; claimantUserId?: string; claimType?: string };
type MemberRow = PortableDoc & CommitteeMemberLike;
type TransactionRow = PortableDoc & TransactionForSpend & { societyId: string; description?: string; counterparty?: string };
type UserRow = PortableDoc & UserLike;

/** Budgets a workspace's spend is read for, and bank lines read per budget (each by index). */
const SPEND_BUDGET_LIMIT = 500;
const BUDGET_LINE_LIMIT = 5000;

/**
 * Where spend comes from: claims and money-out bank transactions assigned to
 * a budget. Add a source here (card spend) and every budget figure picks it up.
 */
export async function loadSpendSources(ctx: PortableQueryCtx, societyId: string): Promise<{ sources: SpendSource[]; claims: ClaimRow[]; transactions: TransactionRow[]; bills: BillRow[] }> {
  // Bank lines count only when assigned to a budget: read each budget's lines
  // by index (by_society_budget_date), not every line in the workspace.
  const [claims, budgetIds, allBills] = await Promise.all([
    ctx.db.query<ClaimRow>("expenseReports").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query<SpendBudgetRow>("spendBudgets").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(SPEND_BUDGET_LIMIT).then((rows) => rows.map((row) => String(row._id))),
    ctx.db.query<BillRow>("bills").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(5000),
  ]);
  const allTransactions = (await Promise.all(budgetIds.map((budgetId) =>
    ctx.db.query<TransactionRow>("financialTransactions").withIndex("by_society_budget_date", (q) => q.eq("societyId", societyId).eq("spendBudgetId", budgetId)).take(BUDGET_LINE_LIMIT),
  ))).flat();
  const claimEntries = claimSpendEntries(claims);
  const transactionEntries = transactionSpendEntries(allTransactions, claims);
  const bills = allBills.filter((bill) => bill.lines?.some((line) => line.spendBudgetId));
  const billEntries = billSpendEntries(billsForSpend(bills));
  const counted = new Set(transactionEntries.map((entry) => entry.sourceId));
  return { sources: [() => claimEntries, () => transactionEntries, () => billEntries], claims, transactions: allTransactions.filter((txn) => counted.has(String(txn._id))), bills };
}

/**
 * Checks a budget for a bank transaction before it is assigned: the budget
 * belongs to this organization, is not archived and is active on the
 * transaction's date; the transaction is money out and is not the payout of
 * a claim already charged to that budget. Returns the budget.
 */
export async function requireBudgetForTransaction(ctx: PortableQueryCtx, societyId: string, budgetId: string, txn: Pick<TransactionRow, "amountCents" | "date" | "matchedKind" | "matchedId">) {
  const budget = await getOwned<SpendBudgetRow>(ctx, "spendBudgets", budgetId, societyId);
  if (budget.archivedAtISO) throw new Error("That spend budget is archived.");
  if (!(Number(txn.amountCents) < 0)) throw new Error("Only money-out transactions count against a spend budget.");
  const on = String(txn.date).slice(0, 10);
  if (budget.startDate > on || (budget.endDate && budget.endDate < on)) throw new Error(`“${budget.name}” isn't active on the date of this transaction.`);
  // A claim payout: read that one claim (matchedId is the claim's id), not every claim.
  if (txn.matchedKind === CLAIM_PAYOUT_MATCH_KIND && txn.matchedId) {
    const claim = await ctx.db.get<ClaimRow>(String(txn.matchedId), "expenseReports");
    const claimBudget = new Map(claim && String(claim.societyId) === societyId ? [[String(claim._id), String(claim.spendBudgetId ?? "")]] : []);
    if (isClaimPayoutOnBudget(txn, claimBudget, budgetId)) throw new Error(`This transaction pays a claim already charged to “${budget.name}”, so it would count twice.`);
  }
  return budget;
}

/**
 * requireBudgetForTransaction for many lines in one request (bulk edit): each
 * budget is read once, and each line reads at most the one claim it pays.
 */
export function createBudgetChecker(ctx: PortableQueryCtx, societyId: string) {
  const budgets = new Map<string, Promise<SpendBudgetRow>>();
  return async (budgetId: string, txn: Pick<TransactionRow, "amountCents" | "date" | "matchedKind" | "matchedId">) => {
    let pending = budgets.get(budgetId);
    if (!pending) {
      pending = getOwned<SpendBudgetRow>(ctx, "spendBudgets", budgetId, societyId);
      budgets.set(budgetId, pending);
    }
    const budget = await pending;
    if (budget.archivedAtISO) throw new Error("That spend budget is archived.");
    if (!(Number(txn.amountCents) < 0)) throw new Error("Only money-out transactions count against a spend budget.");
    const on = String(txn.date).slice(0, 10);
    if (budget.startDate > on || (budget.endDate && budget.endDate < on)) throw new Error(`“${budget.name}” isn't active on the date of this transaction.`);
    if (txn.matchedKind === CLAIM_PAYOUT_MATCH_KIND && txn.matchedId) {
      const claim = await ctx.db.get<ClaimRow>(String(txn.matchedId), "expenseReports");
      const claimBudget = new Map(claim && String(claim.societyId) === societyId ? [[String(claim._id), String(claim.spendBudgetId ?? "")]] : []);
      if (isClaimPayoutOnBudget(txn, claimBudget, budgetId)) throw new Error(`This transaction pays a claim already charged to “${budget.name}”, so it would count twice.`);
    }
    return budget;
  };
}

async function loadPeople(ctx: PortableQueryCtx, societyId: string) {
  const [users, members, committees] = await Promise.all([
    ctx.db.query<UserRow>("users").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query<MemberRow>("committeeMembers").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("committees").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
  ]);
  return { users, members, committees };
}

const userName = (user: UserLike) => String(user.displayName ?? user.name ?? user.email ?? "Member");

/** Every spend budget with its status, the current cycle's spend, who it's for, and a summary. */
export async function listPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  const viewer = await requireSocietyMembership(ctx, societyId);
  const today = todayDateOnly();
  const [budgets, { sources, claims, transactions, bills }, people] = await Promise.all([
    ctx.db.query<SpendBudgetRow>("spendBudgets").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    loadSpendSources(ctx, societyId),
    loadPeople(ctx, societyId),
  ]);
  const billSpend = billSpendEntries(billsForSpend(bills));
  const billById = new Map(bills.map((bill) => [String(bill._id), bill]));
  const userById = new Map(people.users.map((row) => [String(row._id), row]));
  const committeeById = new Map(people.committees.map((row) => [String(row._id), row]));
  const rows = budgets.map((budget) => {
    const status = spendBudgetStatus(budget, today);
    const spend = budgetSpend(budget, sources, today);
    const windowClaims = claims
      .filter((claim) => String(claim.spendBudgetId ?? "") === String(budget._id))
      .filter((claim) => String(claim.incurredAtISO).slice(0, 10) >= spend.window.start && String(claim.incurredAtISO).slice(0, 10) <= spend.window.end)
      .sort((a, b) => String(b.incurredAtISO).localeCompare(String(a.incurredAtISO)))
      .map((claim) => ({ _id: String(claim._id), title: claim.title, claimantName: claim.claimantName, amountCents: claim.amountCents, status: claim.status, incurredAtISO: claim.incurredAtISO, claimType: claim.claimType }));
    const windowTransactions = transactions
      .filter((txn) => String(txn.spendBudgetId ?? "") === String(budget._id))
      .filter((txn) => String(txn.date).slice(0, 10) >= spend.window.start && String(txn.date).slice(0, 10) <= spend.window.end)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))
      .map((txn) => ({ _id: String(txn._id), date: String(txn.date), description: String(txn.counterparty || txn.description || "Bank transaction"), amountCents: Math.abs(Number(txn.amountCents) || 0) }));
    const committee = budget.committeeId ? committeeById.get(String(budget.committeeId)) : undefined;
    // Bill lines charged here in this window, one row per bill.
    const windowBills = new Map<string, { _id: string; billDate: string; description: string; committedCents: number; paidCents: number }>();
    for (const entry of billSpend) {
      if (entry.budgetId !== String(budget._id) || entry.date < spend.window.start || entry.date > spend.window.end) continue;
      const billId = entry.sourceId.split(":")[0];
      const bill = billById.get(billId);
      const row = windowBills.get(billId) ?? { _id: billId, billDate: entry.date, description: [bill?.vendorName ?? "Bill", bill?.billNumber].filter(Boolean).join(" · "), committedCents: 0, paidCents: 0 };
      if (entry.stage === "committed") row.committedCents += entry.amountCents;
      else row.paidCents += entry.amountCents;
      windowBills.set(billId, row);
    }
    const owner = budget.ownerUserId ? userById.get(String(budget.ownerUserId)) : undefined;
    return {
      _id: String(budget._id),
      name: budget.name,
      limitCents: budget.limitCents,
      currency: budget.currency ?? "CAD",
      cycle: budget.cycle as SpendBudgetCycle,
      cycleLabel: SPEND_BUDGET_CYCLE_LABELS[budget.cycle as SpendBudgetCycle] ?? budget.cycle,
      startDate: budget.startDate,
      endDate: budget.endDate,
      status,
      statusLabel: SPEND_BUDGET_STATUS_LABELS[status],
      archived: Boolean(budget.archivedAtISO),
      committeeId: budget.committeeId ? String(budget.committeeId) : undefined,
      committeeName: committee ? String(committee.name) : undefined,
      memberUserIds: (budget.memberUserIds ?? []).map(String),
      memberNames: (budget.memberUserIds ?? []).map((id) => userById.get(String(id))).filter((user): user is UserRow => Boolean(user)).map(userName),
      notes: budget.notes,
      spend,
      claims: windowClaims,
      transactions: windowTransactions,
      bills: [...windowBills.values()].sort((a, b) => b.billDate.localeCompare(a.billDate)),
      ownerUserId: budget.ownerUserId ? String(budget.ownerUserId) : undefined,
      ownerName: owner ? userName(owner) : undefined,
      canCharge: status !== "ended" && isAssignedToBudget(budget, userById.get(String(viewer._id)) ?? null, people.members, today),
    };
  });
  rows.sort((a, b) => Number(a.archived) - Number(b.archived) || ["active", "upcoming", "ended"].indexOf(a.status) - ["active", "upcoming", "ended"].indexOf(b.status) || a.name.localeCompare(b.name));
  const active = rows.filter((row) => row.status === "active" && !row.archived);
  return {
    rows,
    summary: {
      activeCount: active.length,
      upcomingCount: rows.filter((row) => row.status === "upcoming" && !row.archived).length,
      limitCents: active.reduce((sum, row) => sum + row.limitCents, 0),
      spentCents: active.reduce((sum, row) => sum + row.spend.spentCents, 0),
      remainingCents: active.reduce((sum, row) => sum + Math.max(0, row.spend.remainingCents), 0),
      overLimitCount: active.filter((row) => row.spend.overLimit).length,
    },
    committees: people.committees.map((row) => ({ _id: String(row._id), name: String(row.name) })),
    users: people.users.filter((user) => !user.status || user.status === "Active").map((user) => ({ _id: String(user._id), name: userName(user) })),
  };
}

/**
 * Budgets a claimant may charge a claim to, each with what is left in the
 * cycle containing the claim's date and whether this claim would go over.
 */
export async function optionsForClaimPortable(
  ctx: PortableQueryCtx,
  args: { societyId: string; claimantUserId?: string; incurredAtISO?: string; amountCents?: number; claimId?: string },
) {
  await requireSocietyMembership(ctx, args.societyId);
  const today = todayDateOnly();
  const on = args.incurredAtISO && /^\d{4}-\d{2}-\d{2}/.test(args.incurredAtISO) ? args.incurredAtISO.slice(0, 10) : today;
  const [budgets, { sources, claims }, people] = await Promise.all([
    ctx.db.query<SpendBudgetRow>("spendBudgets").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect(),
    loadSpendSources(ctx, args.societyId),
    loadPeople(ctx, args.societyId),
  ]);
  const claimant = args.claimantUserId ? people.users.find((user) => String(user._id) === String(args.claimantUserId)) ?? null : null;
  const current = args.claimId ? claims.find((claim) => String(claim._id) === String(args.claimId)) : undefined;
  return budgets
    .filter((budget) => !budget.archivedAtISO && spendBudgetStatus(budget, on) !== "ended" && budget.startDate <= on)
    .filter((budget) => isAssignedToBudget(budget, claimant, people.members, today))
    .map((budget) => {
      const window = cycleWindow(budget, on);
      const spend = budgetSpend({ ...budget, startDate: window.start, endDate: window.end, cycle: "once" }, sources, window.start);
      // The claim being edited already counts if it is assigned here and in this window.
      const counted = current && String(current.spendBudgetId ?? "") === String(budget._id) && claimSpendEntries([current]).some((entry) => entry.date >= window.start && entry.date <= window.end)
        ? Math.abs(current.amountCents)
        : 0;
      const impact = claimBudgetImpact(spend, args.amountCents ?? 0, counted);
      return {
        _id: String(budget._id),
        name: budget.name,
        cycleLabel: SPEND_BUDGET_CYCLE_LABELS[budget.cycle as SpendBudgetCycle] ?? budget.cycle,
        limitCents: budget.limitCents,
        window,
        spentCents: spend.spentCents - counted,
        remainingCents: spend.remainingCents + counted,
        remainingAfterCents: impact.remainingAfterCents,
        exceeds: impact.exceeds,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Throws unless the claimant may charge this budget. Used when a claim is saved. */
export async function requireBudgetForClaimant(ctx: PortableQueryCtx, societyId: string, budgetId: string, claimantUserId: string | undefined, incurredAtISO: string) {
  const budget = await getOwned<SpendBudgetRow>(ctx, "spendBudgets", budgetId, societyId);
  if (budget.archivedAtISO) throw new Error("That spend budget is archived.");
  const on = String(incurredAtISO).slice(0, 10);
  if (budget.startDate > on || (budget.endDate && budget.endDate < on)) throw new Error(`“${budget.name}” isn't active on the date of this expense.`);
  if (!claimantUserId) throw new Error("Link the claimant to a user before charging a spend budget.");
  const people = await loadPeople(ctx, societyId);
  const claimant = people.users.find((user) => String(user._id) === String(claimantUserId)) ?? null;
  // Membership on the day of the expense, not today.
  if (!isAssignedToBudget(budget, claimant, people.members, on)) throw new Error(`The claimant isn't assigned to “${budget.name}”.`);
  return budget;
}

/** Create or edit a spend budget. */
export async function upsertPortable(
  ctx: PortableMutationCtx,
  args: { id?: string; societyId: string; name: string; limitCents: number; cycle: string; startDate: string; endDate?: string; committeeId?: string; memberUserIds?: string[]; notes?: string; ownerUserId?: string },
) {
  const user = await requirePermissionPortable(ctx, args.societyId, "financials:write");
  const memberUserIds = [...new Set((args.memberUserIds ?? []).map(String))];
  // Ownership first, so a foreign id reads as not found rather than as a validation error.
  await Promise.all([
    args.id ? getOwned(ctx, "spendBudgets", args.id, args.societyId) : Promise.resolve(),
    args.committeeId ? getOwned(ctx, "committees", args.committeeId, args.societyId) : Promise.resolve(),
    ...memberUserIds.map((id) => getOwned(ctx, "users", id, args.societyId)),
    args.ownerUserId ? getOwned(ctx, "users", args.ownerUserId, args.societyId) : Promise.resolve(),
  ]);
  const errors = validateSpendBudget({ ...args, memberUserIds });
  if (errors.length) throw new Error(errors[0]);
  const nowISO = new Date().toISOString();
  const payload = {
    name: args.name.trim(),
    limitCents: args.limitCents,
    cycle: args.cycle,
    startDate: args.startDate,
    endDate: args.endDate || undefined,
    committeeId: args.committeeId || undefined,
    memberUserIds,
    notes: args.notes?.trim() || undefined,
    ownerUserId: args.ownerUserId || undefined,
    updatedAtISO: nowISO,
  };
  if (args.id) {
    await ctx.db.patch(args.id, payload);
    return args.id;
  }
  const userId = String(user._id);
  return ctx.db.insert("spendBudgets", {
    societyId: args.societyId,
    currency: "CAD",
    ...payload,
    ...(userId.startsWith("local-workspace-owner:") ? {} : { createdByUserId: userId }),
    createdAtISO: nowISO,
  });
}

/**
 * Warn each active budget's owner when its current cycle reaches 80% and
 * again at 100% of the limit: one "Budget alerts" notification per level per
 * cycle, addressed to the owner. Run with the workspace alert scan.
 */
export async function scanSpendBudgetAlerts(ctx: PortableMutationCtx, societyId: string, onDate?: string): Promise<number> {
  const organization = await ctx.db.get(societyId, "societies");
  const today = onDate ?? resolutionCalendarDate(new Date().toISOString(), resolutionTimeZone(organization as Parameters<typeof resolutionTimeZone>[0])) ?? todayDateOnly();
  const budgets = (await ctx.db.query<SpendBudgetRow>("spendBudgets").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(500))
    .filter((budget) => budget.ownerUserId && !budget.archivedAtISO && spendBudgetStatus(budget, today) === "active");
  if (!budgets.length) return 0;
  const { sources } = await loadSpendSources(ctx, societyId);
  const recent = await ctx.db.query<PortableDoc & { title?: string; userId?: string }>("notifications").withIndex("by_society", (q) => q.eq("societyId", societyId)).order("desc").take(500);
  const raised = new Set(recent.map((row) => `${row.userId ?? ""}:${row.title ?? ""}`));
  let created = 0;
  for (const budget of budgets) {
    const spend = budgetSpend(budget, sources, today);
    const level = spendAlertLevel(spend);
    if (!level) continue;
    const owner = await ctx.db.get<PortableDoc & { societyId: string; status?: string }>(String(budget.ownerUserId), "users");
    if (!owner || String(owner.societyId) !== String(societyId) || (owner.status && owner.status !== "Active")) continue;
    const cycle = budget.cycle === "once" ? "" : ` (${spend.window.start} to ${spend.window.end})`;
    const title = level >= 100 ? `${budget.name} is at its limit${cycle}` : `${budget.name} has used ${level}% of its limit${cycle}`;
    const key = `${owner._id}:${title}`;
    if (raised.has(key)) continue;
    const dollars = (cents: number) => `$${(cents / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
    await ctx.db.insert("notifications", {
      societyId,
      userId: owner._id,
      kind: "budget",
      severity: level >= 100 ? "err" : "warn",
      title,
      body: `${dollars(spend.spentCents)} of ${dollars(budget.limitCents)} used: ${dollars(spend.paidCents)} paid and ${dollars(spend.committedCents)} committed.`,
      linkHref: `/app/spend-budgets?budget=${encodeURIComponent(String(budget._id))}`,
      createdAtISO: new Date().toISOString(),
    });
    raised.add(key);
    created += 1;
  }
  return created;
}

/** Archive (no new claims; history kept) or restore a budget. */
export async function setArchivedPortable(ctx: PortableMutationCtx, { id, archived }: { id: string; archived: boolean }) {
  const budget = await requireOwnedRow<SpendBudgetRow>(ctx, "spendBudgets", id);
  await requirePermissionPortable(ctx, budget.societyId, "financials:write");
  await ctx.db.patch(id, { archivedAtISO: archived ? new Date().toISOString() : undefined, updatedAtISO: new Date().toISOString() });
  return id;
}

/** Delete a budget no claim or bank transaction uses; otherwise archive it instead. */
export async function removePortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const budget = await requireOwnedRow<SpendBudgetRow>(ctx, "spendBudgets", id);
  await requirePermissionPortable(ctx, budget.societyId, "financials:write");
  const claims = await ctx.db.query<ClaimRow>("expenseReports").withIndex("by_society", (q) => q.eq("societyId", budget.societyId)).collect();
  if (claims.some((claim) => String(claim.spendBudgetId ?? "") === String(id))) {
    throw new Error("Claims are charged to this budget. Archive it instead so their history stays.");
  }
  const transactions = await ctx.db.query<TransactionRow>("financialTransactions").withIndex("by_society", (q) => q.eq("societyId", budget.societyId)).collect();
  if (transactions.some((txn) => String(txn.spendBudgetId ?? "") === String(id))) {
    throw new Error("Bank transactions are charged to this budget. Archive it instead so their history stays.");
  }
  return recycle(ctx, "spendBudgets", budget);
}
