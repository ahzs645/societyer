/**
 * PORTABLE FUNCTIONS: depreciation entries for assets in the asset register.
 *
 * A schedule says how one asset depreciates (shared/depreciation.ts does the
 * math) and which accounts it posts to: Dr Depreciation expense / Cr
 * Accumulated depreciation, one entry per month or per fiscal year.
 *
 * - Posting is idempotent per period (journal source "depreciation", key
 *   `<schedule>:<period>`), so "Post through" and the daily run can repeat.
 * - A period whose date is in closed books or a closed fiscal period is not
 *   posted. It is reported, and can be posted on a later open date instead
 *   ("catch-up date"), which is how a missed month is usually caught up.
 * - Disposal: depreciation stops the month before the disposal date; the
 *   remaining periods are posted, then one entry removes the cost and the
 *   accumulated depreciation, records any proceeds and the gain or loss.
 * - Once anything has been posted, the method, cost and dates are fixed;
 *   only the automatic posting switch can change.
 */
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, requireOwnedRow, requireSocietyMembership } from "./access";
import { ensureNamedAccount, organizationDate, postJournalOnce, postingBlock, workspaceCurrency } from "./ledgerOps";
import {
  DEPRECIATION_FREQUENCIES,
  DEPRECIATION_METHODS,
  depreciationProblems,
  depreciationSchedule,
  disposalLines,
  type DepreciationFrequency,
  type DepreciationInput,
  type DepreciationMethod,
  type DepreciationPeriod,
} from "../depreciation";
import { isCalendarDate } from "../recurrence";

const SOURCE = "depreciation";
const nowISO = () => new Date().toISOString();

async function fiscalYearEnd(ctx: PortableQueryCtx, societyId: string): Promise<string> {
  const society = await ctx.db.get(societyId, "societies");
  const value = String(society?.fiscalYearEnd ?? "");
  return /^\d{2}-\d{2}$/.test(value) ? value : "12-31";
}

function inputFor(row: PortableDoc, fyEnd: string, disposalDate?: string): DepreciationInput {
  return {
    method: row.method as DepreciationMethod,
    frequency: row.frequency as DepreciationFrequency,
    costCents: Number(row.costCents),
    residualCents: Number(row.residualCents),
    inServiceDate: String(row.inServiceDate),
    ...(row.usefulLifeMonths !== undefined ? { usefulLifeMonths: Number(row.usefulLifeMonths) } : {}),
    ...(row.ratePercent !== undefined ? { ratePercent: Number(row.ratePercent) } : {}),
    halfYearRule: Boolean(row.halfYearRule),
    fiscalYearEnd: String(row.fiscalYearEnd ?? fyEnd),
    ...(disposalDate ?? row.disposalDate ? { disposalDate: String(disposalDate ?? row.disposalDate) } : {}),
  };
}

async function postingsFor(ctx: PortableQueryCtx, scheduleId: string): Promise<PortableDoc[]> {
  return ctx.db.query("assetDepreciationPostings").withIndex("by_schedule", (q) => q.eq("scheduleId", scheduleId)).collect();
}

export async function workspacePortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const [assets, schedules, postings, accounts, fyEnd, today, currency] = await Promise.all([
    ctx.db.query("assets").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("assetDepreciationSchedules").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("assetDepreciationPostings").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    fiscalYearEnd(ctx, societyId),
    organizationDate(ctx, societyId),
    workspaceCurrency(ctx, societyId),
  ]);
  const scheduleByAsset = new Map(schedules.map((row) => [String(row.assetId), row]));
  const views = schedules.map((row) => {
    const asset = assets.find((item) => item._id === row.assetId);
    const periods = depreciationSchedule(inputFor(row, fyEnd, asset?.disposedAt));
    const posted = postings.filter((posting) => posting.scheduleId === row._id);
    const postedKeys = new Set(posted.filter((posting) => posting.kind === "depreciation").map((posting) => String(posting.periodKey)));
    const postedCents = posted.filter((posting) => posting.kind === "depreciation").reduce((sum, posting) => sum + Number(posting.amountCents), 0);
    const due = periods.filter((period) => period.postingDate <= today && !postedKeys.has(period.key));
    return {
      _id: row._id,
      assetId: String(row.assetId),
      assetName: String(asset?.name ?? "Asset"),
      assetTag: asset?.assetTag as string | undefined,
      method: row.method as DepreciationMethod,
      frequency: row.frequency as DepreciationFrequency,
      costCents: Number(row.costCents),
      residualCents: Number(row.residualCents),
      inServiceDate: String(row.inServiceDate),
      usefulLifeMonths: row.usefulLifeMonths as number | undefined,
      ratePercent: row.ratePercent as number | undefined,
      halfYearRule: Boolean(row.halfYearRule),
      assetAccountId: String(row.assetAccountId),
      accumulatedAccountId: String(row.accumulatedAccountId),
      expenseAccountId: String(row.expenseAccountId),
      gainLossAccountId: row.gainLossAccountId as string | undefined,
      autoPost: Boolean(row.autoPost),
      status: row.status as "active" | "disposed",
      disposalDate: row.disposalDate as string | undefined,
      proceedsCents: row.proceedsCents as number | undefined,
      postedCents,
      netBookValueCents: Number(row.costCents) - postedCents,
      dueCount: due.length,
      dueCents: due.reduce((sum, period) => sum + period.amountCents, 0),
      locked: posted.length > 0,
      lastRunNote: row.lastRunNote as string | undefined,
      periods: periods.map((period) => ({ ...period, posted: postedKeys.has(period.key) })),
    };
  });
  return {
    today,
    currency,
    fiscalYearEnd: fyEnd,
    schedules: views,
    assets: assets
      .filter((asset) => !scheduleByAsset.has(asset._id))
      .map((asset) => ({
        _id: asset._id,
        name: String(asset.name),
        assetTag: asset.assetTag as string | undefined,
        category: asset.category as string | undefined,
        purchaseDate: asset.purchaseDate as string | undefined,
        purchaseValueCents: asset.purchaseValueCents as number | undefined,
        usefulLifeMonths: asset.usefulLifeMonths as number | undefined,
        depreciationMethod: asset.depreciationMethod as string | undefined,
        capitalized: Boolean(asset.capitalized),
        status: String(asset.status ?? ""),
      })),
    accounts: accounts.map((account) => ({ _id: account._id, name: String(account.name), code: account.code as string | undefined, accountType: String(account.accountType), subtype: account.subtype as string | undefined })),
  };
}

export type SaveDepreciationArgs = {
  societyId: string;
  id?: string;
  assetId: string;
  method: string;
  frequency: string;
  costCents: number;
  residualCents: number;
  inServiceDate: string;
  usefulLifeMonths?: number;
  ratePercent?: number;
  halfYearRule: boolean;
  assetAccountId: string;
  accumulatedAccountId?: string;
  expenseAccountId?: string;
  gainLossAccountId?: string;
  autoPost: boolean;
};

export async function saveSchedulePortable(ctx: PortableMutationCtx, args: SaveDepreciationArgs) {
  const user = await requireSocietyMembership(ctx, args.societyId);
  const asset = await getOwned(ctx, "assets", args.assetId, args.societyId);
  const at = nowISO();
  if (args.id) {
    const row = await getOwned(ctx, "assetDepreciationSchedules", args.id, args.societyId);
    if (row.assetId !== asset._id) throw new Error("This schedule belongs to a different asset.");
    if (row.status === "disposed") throw new Error("This asset has been disposed of.");
    if ((await postingsFor(ctx, row._id)).length) {
      // Only the switch can change once entries exist; the math is fixed.
      await ctx.db.patch(row._id, { autoPost: Boolean(args.autoPost), updatedAtISO: at });
      return row._id;
    }
  }
  if (!asset.capitalized || asset.status === "Disposed") throw new Error("Choose an active, capitalized asset.");
  if (!(DEPRECIATION_METHODS as readonly string[]).includes(args.method)) throw new Error("Choose a depreciation method.");
  if (!(DEPRECIATION_FREQUENCIES as readonly string[]).includes(args.frequency)) throw new Error("Choose monthly or yearly entries.");
  const fyEnd = await fiscalYearEnd(ctx, args.societyId);
  const input: DepreciationInput = {
    method: args.method as DepreciationMethod,
    frequency: args.frequency as DepreciationFrequency,
    costCents: Math.round(Number(args.costCents)),
    residualCents: Math.round(Number(args.residualCents)),
    inServiceDate: args.inServiceDate,
    ...(args.method === "straight_line" ? { usefulLifeMonths: args.usefulLifeMonths } : { ratePercent: args.ratePercent }),
    halfYearRule: Boolean(args.halfYearRule),
    fiscalYearEnd: fyEnd,
  };
  const problems = depreciationProblems(input);
  if (problems.length) throw new Error(problems[0]);
  const currency = String(asset.currency ?? await workspaceCurrency(ctx, args.societyId));
  const assetAccount = await getOwned(ctx, "financialAccounts", args.assetAccountId, args.societyId);
  if (assetAccount.accountType !== "Asset") throw new Error("Choose the asset account the cost is in.");
  const accumulated = args.accumulatedAccountId ? await getOwned(ctx, "financialAccounts", args.accumulatedAccountId, args.societyId) : await ensureNamedAccount(ctx, args.societyId, "accumulatedDepreciation", currency);
  const expense = args.expenseAccountId ? await getOwned(ctx, "financialAccounts", args.expenseAccountId, args.societyId) : await ensureNamedAccount(ctx, args.societyId, "depreciationExpense", currency);
  if ([assetAccount, accumulated, expense].some((account) => (account.currency ?? "CAD") !== currency)) throw new Error(`Choose depreciation accounts in ${currency}.`);
  if (accumulated.accountType !== "Asset") throw new Error("Accumulated depreciation is an asset account (a contra asset).");
  if (expense.accountType !== "Expense") throw new Error("Choose an expense account for the depreciation.");
  if (accumulated._id === assetAccount._id) throw new Error("Keep accumulated depreciation in its own account, separate from the cost.");
  if (args.gainLossAccountId) await getOwned(ctx, "financialAccounts", args.gainLossAccountId, args.societyId);
  const fields = {
    assetId: asset._id,
    method: input.method,
    frequency: input.frequency,
    costCents: input.costCents,
    residualCents: input.residualCents,
    inServiceDate: input.inServiceDate,
    usefulLifeMonths: input.usefulLifeMonths,
    ratePercent: input.ratePercent,
    halfYearRule: input.halfYearRule,
    fiscalYearEnd: input.fiscalYearEnd,
    assetAccountId: assetAccount._id,
    accumulatedAccountId: accumulated._id,
    expenseAccountId: expense._id,
    gainLossAccountId: args.gainLossAccountId || undefined,
    autoPost: Boolean(args.autoPost),
    updatedAtISO: at,
  };
  if (args.id) {
    await ctx.db.patch(args.id, fields);
    return args.id;
  }
  const existing = await ctx.db.query("assetDepreciationSchedules").withIndex("by_asset", (q) => q.eq("assetId", asset._id)).first();
  if (existing) throw new Error("This asset already has a depreciation schedule.");
  return ctx.db.insert("assetDepreciationSchedules", {
    societyId: args.societyId,
    ...fields,
    status: "active",
    ...(typeof user._id === "string" && !user._id.startsWith("local-workspace-owner:") ? { createdByUserId: user._id } : {}),
    createdAtISO: at,
  });
}

export async function removeSchedulePortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const row = await requireOwnedRow(ctx, "assetDepreciationSchedules", id);
  if ((await postingsFor(ctx, row._id)).length) throw new Error("Entries were posted from this schedule, so it stays with the asset.");
  await ctx.db.delete(row._id);
  return null;
}

type PostResult = { posted: Array<{ key: string; postingDate: string; amountCents: number }>; skipped: Array<{ key: string; reason: string }> };

async function postPeriods(ctx: PortableMutationCtx, row: PortableDoc, periods: readonly DepreciationPeriod[], catchUpDate?: string): Promise<PostResult> {
  const societyId = String(row.societyId);
  const asset = await ctx.db.get(String(row.assetId), "assets");
  const label = String(asset?.name ?? "Asset");
  const done = new Set((await postingsFor(ctx, row._id)).filter((posting) => posting.kind === "depreciation").map((posting) => String(posting.periodKey)));
  const result: PostResult = { posted: [], skipped: [] };
  const catchUpBlock = catchUpDate ? await postingBlock(ctx, societyId, catchUpDate) : null;
  if (catchUpDate && catchUpBlock) throw new Error(`The catch-up date can't be used: ${catchUpBlock}`);
  for (const period of periods) {
    if (done.has(period.key)) continue;
    let date = period.postingDate;
    const block = await postingBlock(ctx, societyId, date);
    if (block) {
      if (!catchUpDate) {
        result.skipped.push({ key: period.key, reason: block });
        continue;
      }
      if (catchUpDate < period.postingDate) throw new Error("The catch-up date must be on or after the original posting date.");
      date = catchUpDate;
    }
    const { entryId } = await postJournalOnce(ctx, {
      societyId,
      source: SOURCE,
      key: `${row._id}:${period.key}`,
      date,
      memo: date === period.postingDate ? `Depreciation ${period.key}: ${label}` : `Depreciation ${period.key} (caught up ${date}): ${label}`,
      lines: [
        { accountId: String(row.expenseAccountId), side: "debit", amountCents: period.amountCents, description: `Depreciation ${period.key}: ${label}` },
        { accountId: String(row.accumulatedAccountId), side: "credit", amountCents: period.amountCents, description: `Depreciation ${period.key}: ${label}` },
      ],
      basis: "accrual-only",
      ...(row.createdByUserId ? { createdByUserId: String(row.createdByUserId) } : {}),
    });
    await ctx.db.insert("assetDepreciationPostings", {
      societyId,
      scheduleId: row._id,
      assetId: row.assetId,
      kind: "depreciation",
      periodKey: period.key,
      postingDate: date,
      amountCents: period.amountCents,
      journalEntryId: entryId,
      createdAtISO: nowISO(),
    });
    done.add(period.key);
    result.posted.push({ key: period.key, postingDate: date, amountCents: period.amountCents });
  }
  return result;
}

async function refreshBookValue(ctx: PortableMutationCtx, row: PortableDoc) {
  const postings = await postingsFor(ctx, row._id);
  const accumulated = postings.filter((posting) => posting.kind === "depreciation").reduce((sum, posting) => sum + Number(posting.amountCents), 0);
  const disposed = postings.some((posting) => posting.kind === "disposal");
  await ctx.db.patch(String(row.assetId), { bookValueCents: disposed ? 0 : Number(row.costCents) - accumulated });
}

/**
 * Post every period dated on or before `throughDate` (default: today). With
 * `catchUpDate`, periods in closed books are posted on that date instead of
 * being skipped.
 */
export async function postThroughPortable(ctx: PortableMutationCtx, { id, throughDate, catchUpDate }: { id: string; throughDate?: string; catchUpDate?: string }) {
  const row = await requireOwnedRow(ctx, "assetDepreciationSchedules", id);
  const societyId = String(row.societyId);
  const today = await organizationDate(ctx, societyId);
  if (row.status === "disposed") return { posted: [], skipped: [] };
  const asset = await ctx.db.get(String(row.assetId), "assets");
  const through = throughDate ?? today;
  if (!isCalendarDate(through)) throw new Error("Choose the date to post through.");
  if (through > today) throw new Error("Depreciation is posted for periods that have ended; choose today or earlier.");
  if (catchUpDate !== undefined && !isCalendarDate(catchUpDate)) throw new Error("Choose the catch-up date.");
  if (catchUpDate && catchUpDate > today) throw new Error("Use today or an earlier date for catch-up postings.");
  const periods = depreciationSchedule(inputFor(row, await fiscalYearEnd(ctx, societyId), asset?.disposedAt)).filter((period) => period.postingDate <= through);
  const result = await postPeriods(ctx, row, periods, catchUpDate);
  await refreshBookValue(ctx, row);
  await ctx.db.patch(row._id, {
    lastRunAtISO: nowISO(),
    lastRunNote: result.skipped.length ? `${result.skipped.length} period${result.skipped.length === 1 ? "" : "s"} not posted: ${result.skipped[0].reason}` : undefined,
    updatedAtISO: nowISO(),
  });
  return result;
}

/** The daily run for one schedule with automatic posting on. */
export async function runDueForSchedule(ctx: PortableMutationCtx, id: string): Promise<PostResult> {
  const row = await ctx.db.get(id, "assetDepreciationSchedules");
  if (!row || !row.autoPost) return { posted: [], skipped: [] };
  return postThroughPortable(ctx, { id });
}

/**
 * Dispose of the asset: depreciation up to the month before `disposalDate` is
 * posted, then one entry takes the asset off the books.
 */
export async function disposePortable(ctx: PortableMutationCtx, args: { id: string; disposalDate: string; proceedsCents: number; proceedsAccountId?: string; gainLossAccountId?: string; catchUpDate?: string }) {
  const row = await requireOwnedRow(ctx, "assetDepreciationSchedules", args.id);
  if (row.status === "disposed") throw new Error("This asset was already disposed of.");
  const societyId = String(row.societyId);
  if (!isCalendarDate(args.disposalDate) || args.disposalDate < String(row.inServiceDate)) throw new Error("Choose a disposal date on or after the in-service date.");
  if (args.disposalDate > await organizationDate(ctx, societyId)) throw new Error("Record a disposal once it has happened.");
  if (args.catchUpDate && (!isCalendarDate(args.catchUpDate) || args.catchUpDate > args.disposalDate)) throw new Error("Use a catch-up date on or before disposal.");
  const asset = await getOwned(ctx, "assets", String(row.assetId), societyId);
  if (asset.disposedAt && asset.disposedAt !== args.disposalDate) throw new Error("Use the disposal date already recorded on the asset.");
  const proceedsCents = Math.round(Number(args.proceedsCents ?? 0));
  if (!Number.isSafeInteger(proceedsCents) || proceedsCents < 0) throw new Error("Enter the sale money received, or $0.");
  if (proceedsCents > 0 && !args.proceedsAccountId) throw new Error("Choose the account the sale money went to.");
  if (args.proceedsAccountId) {
    const account = await getOwned(ctx, "financialAccounts", args.proceedsAccountId, societyId);
    if (account.accountType !== "Bank" || account.currency !== (asset.currency ?? await workspaceCurrency(ctx, societyId))) {
      throw new Error("Choose a bank account in the asset’s currency.");
    }
  }
  const block = await postingBlock(ctx, societyId, args.disposalDate);
  if (block) throw new Error(`The disposal can't be dated ${args.disposalDate}: ${block}`);
  const fyEnd = await fiscalYearEnd(ctx, societyId);
  const input = inputFor(row, fyEnd, args.disposalDate);
  // Periods already posted past the disposal month would overstate depreciation.
  const allowed = new Set(depreciationSchedule(input).map((period) => period.key));
  const postedAfter = (await postingsFor(ctx, row._id)).filter((posting) => posting.kind === "depreciation" && !allowed.has(String(posting.periodKey)));
  if (postedAfter.length) throw new Error(`Depreciation was already posted after the disposal (${postedAfter.map((posting) => posting.periodKey).join(", ")}). Void those entries first.`);
  const remaining = depreciationSchedule(input).filter((period) => period.postingDate <= args.disposalDate);
  const result = await postPeriods(ctx, row, remaining, args.catchUpDate);
  if (result.skipped.length) throw new Error(`Some depreciation before the disposal can't be posted (${result.skipped[0].reason}). Choose a catch-up date.`);
  const accumulatedCents = (await postingsFor(ctx, row._id)).filter((posting) => posting.kind === "depreciation").reduce((sum, posting) => sum + Number(posting.amountCents), 0);
  const currency = asset.currency ?? await workspaceCurrency(ctx, societyId);
  const gainLossAccountId = args.gainLossAccountId ?? (row.gainLossAccountId as string | undefined) ?? String((await ensureNamedAccount(ctx, societyId, "disposalGainLoss", currency))._id);
  const gainLoss = await getOwned(ctx, "financialAccounts", gainLossAccountId, societyId);
  if (gainLoss.currency !== currency || !["Income", "Expense"].includes(gainLoss.accountType)) throw new Error("Choose an income or expense account in the asset’s currency.");
  const label = String(asset.name);
  const lines = disposalLines({
    costCents: Number(row.costCents),
    accumulatedCents,
    proceedsCents,
    assetAccountId: String(row.assetAccountId),
    accumulatedAccountId: String(row.accumulatedAccountId),
    ...(args.proceedsAccountId ? { proceedsAccountId: args.proceedsAccountId } : {}),
    gainLossAccountId,
    label,
  });
  const { entryId } = await postJournalOnce(ctx, {
    societyId,
    source: SOURCE,
    key: `${row._id}:disposal`,
    date: args.disposalDate,
    memo: `Disposal: ${label}`,
    lines,
  });
  await ctx.db.insert("assetDepreciationPostings", {
    societyId,
    scheduleId: row._id,
    assetId: row.assetId,
    kind: "disposal",
    periodKey: "disposal",
    postingDate: args.disposalDate,
    amountCents: Number(row.costCents) - accumulatedCents,
    journalEntryId: entryId,
    createdAtISO: nowISO(),
  });
  await ctx.db.patch(row._id, { status: "disposed", disposalDate: args.disposalDate, proceedsCents, gainLossAccountId, disposalJournalEntryId: entryId, autoPost: false, updatedAtISO: nowISO() });
  await refreshBookValue(ctx, { ...row, costCents: row.costCents });
  if (!asset.disposedAt) {
    const now = nowISO();
    await ctx.db.patch(asset._id, { status: "Disposed", disposedAt: args.disposalDate, disposalValueCents: proceedsCents, updatedAtISO: now });
    await ctx.db.insert("assetEvents", {
      societyId,
      assetId: asset._id,
      eventType: "disposal",
      happenedAtISO: args.disposalDate,
      notes: "Disposal posted to the ledger.",
      documentIds: [],
      createdAtISO: now,
    });
  }
  return { entryId, depreciationPosted: result.posted.length, gainCents: proceedsCents - (Number(row.costCents) - accumulatedCents) };
}
