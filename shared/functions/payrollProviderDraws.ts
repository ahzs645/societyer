/**
 * PORTABLE FUNCTION: payroll:linkProviderDraws.
 *
 * Connects pay runs imported from a payroll provider to the money that paid
 * them (shared/payrollDraws.ts):
 *   - the bank draw: the provider's single debit for the run's gross pay plus
 *     employer CPP, CPP2 and EI. Linked like any payroll bank payment: the run
 *     keeps `transactionId`, the bank line is matched to the run.
 *   - the payroll clearing account (Payroll settings), when one is set: the
 *     provider books each draw into it and clears it with the run, so both
 *     entries are matched to the run too.
 * A run whose draw can't be told apart from another line is left for a person
 * to link; nothing already matched elsewhere is moved. Re-running is safe.
 */
import type { PortableDoc, PortableMutationCtx } from "../portable/ctx";
import { requireSocietyMembership } from "./access";
import { requirePermissionPortable } from "./permissions";
import { drawWindow, isClearingEntryForRun, payRunDrawCents, pickDraw, type DrawCandidate, type DrawRun } from "../payrollDraws";

/** Bounds: a workspace's pay runs, the bank lines in one run's window, a clearing account's entries. */
const RUN_LIMIT = 1000;
const WINDOW_LINE_LIMIT = 1000;
const CLEARING_LINE_LIMIT = 5000;

type RunRow = PortableDoc & DrawRun & { societyId: string; source?: string; transactionId?: string };
type LineRow = PortableDoc & {
  societyId: string;
  accountId: string;
  amountCents: number;
  date: string;
  description?: string;
  counterparty?: string;
  matchedKind?: string;
  matchedId?: string;
};

export type LinkProviderDrawsResult = {
  /** Runs newly linked to their bank draw. */
  linked: number;
  /** Runs that already had a bank transaction. */
  alreadyLinked: number;
  /** Runs with more than one equally likely draw: link these by hand. */
  ambiguous: number;
  /** Runs with no matching draw in their window (often a run not paid yet). */
  unmatched: number;
  /** Clearing-account entries newly matched to a run. */
  clearingEntries: number;
};

function isProviderRun(run: RunRow) {
  return run.source === "import" && Boolean(String(run.providerName ?? "").trim());
}

export async function linkProviderDrawsPortable(ctx: PortableMutationCtx, { societyId }: { societyId: string }): Promise<LinkProviderDrawsResult> {
  await requireSocietyMembership(ctx, societyId);
  await requirePermissionPortable(ctx, societyId, "financials:write");
  const runs = (await ctx.db.query<RunRow>("payRuns").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(RUN_LIMIT))
    .filter(isProviderRun)
    .sort((a, b) => a.payDate.localeCompare(b.payDate) || String(a._id).localeCompare(String(b._id)));
  const settings = await ctx.db.query("payrollSettings").withIndex("by_society", (q) => q.eq("societyId", societyId)).first();
  const clearingAccountId = typeof settings?.clearingAccountId === "string" ? settings.clearingAccountId : null;

  const accountTypes = new Map<string, string | null>();
  const accountType = async (accountId: string) => {
    if (!accountTypes.has(accountId)) {
      const account = await ctx.db.get(accountId, "financialAccounts");
      accountTypes.set(accountId, account && account.societyId === societyId ? String(account.accountType ?? "") : null);
    }
    return accountTypes.get(accountId) ?? null;
  };
  const candidate = async (line: LineRow): Promise<DrawCandidate & { row: LineRow }> => ({
    _id: String(line._id),
    amountCents: line.amountCents,
    date: line.date,
    description: line.description,
    counterparty: line.counterparty,
    accountId: line.accountId,
    accountType: await accountType(line.accountId),
    matchedKind: line.matchedKind,
    matchedId: line.matchedId,
    row: line,
  });

  const clearingLines = clearingAccountId
    ? (await ctx.db.query<LineRow>("financialTransactions").withIndex("by_account", (q) => q.eq("accountId", clearingAccountId)).take(CLEARING_LINE_LIMIT))
        .filter((line) => line.societyId === societyId)
    : [];
  // Lines claimed in this call: each bank line pays one run.
  const claimed = new Map<string, string>();
  const result: LinkProviderDrawsResult = { linked: 0, alreadyLinked: 0, ambiguous: 0, unmatched: 0, clearingEntries: 0 };

  for (const run of runs) {
    const runId = String(run._id);
    if (payRunDrawCents(run) <= 0) continue;
    if (run.transactionId) {
      result.alreadyLinked++;
      // An older link that set only the run's side: match the bank line back to it.
      const line = await ctx.db.get<LineRow>(run.transactionId, "financialTransactions");
      if (line && line.societyId === societyId && !line.matchedKind) await ctx.db.patch(line._id, { matchedKind: "payroll", matchedId: runId });
    } else {
      const window = drawWindow(run);
      const lines = (await ctx.db
        .query<LineRow>("financialTransactions")
        .withIndex("by_society_date", (q) => q.eq("societyId", societyId).gte("date", window.start).lte("date", window.end))
        .take(WINDOW_LINE_LIMIT))
        .filter((line) => line.accountId !== clearingAccountId && (!claimed.has(String(line._id)) || claimed.get(String(line._id)) === runId));
      const pick = pickDraw(await Promise.all(lines.map(candidate)), run, runId);
      if (pick.kind === "match") {
        await ctx.db.patch(run._id, { transactionId: pick.candidate._id, updatedAtISO: new Date().toISOString() });
        await ctx.db.patch(pick.candidate._id, { matchedKind: "payroll", matchedId: runId });
        claimed.set(pick.candidate._id, runId);
        result.linked++;
      } else if (pick.kind === "ambiguous") result.ambiguous++;
      else result.unmatched++;
    }
    for (const line of clearingLines) {
      const id = String(line._id);
      if (claimed.has(id) && claimed.get(id) !== runId) continue;
      if (line.matchedKind === "payroll" && line.matchedId === runId) continue;
      if (!isClearingEntryForRun({ _id: id, amountCents: line.amountCents, date: line.date, matchedKind: line.matchedKind, matchedId: line.matchedId }, run, runId)) continue;
      await ctx.db.patch(line._id, { matchedKind: "payroll", matchedId: runId });
      line.matchedKind = "payroll";
      line.matchedId = runId;
      claimed.set(id, runId);
      result.clearingEntries++;
    }
  }
  return result;
}
