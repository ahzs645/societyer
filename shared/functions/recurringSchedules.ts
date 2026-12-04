/**
 * PORTABLE FUNCTIONS: recurring journal entries, bills, invoices and
 * prepaid / accrual spreads.
 *
 * Each schedule makes one record per occurrence, either as a draft for review
 * or finished: a posted journal entry, a bill sent for approval (bills always
 * go through the approval rules), or an issued invoice. Occurrences are
 * numbered, and `recurringScheduleRuns` holds one row per occurrence made, so
 * running twice never makes the same occurrence twice.
 *
 * Invoices reuse the invoice series (its own timing and template); the
 * schedule only says whether each new invoice is left as a draft or issued.
 * Prepaid and accrual spreads split a total evenly over a set number of
 * periods; the last period takes the rounding.
 *
 * The hosted server runs `runDueForSchedule` daily for every active schedule
 * (convex/recurringSchedules.ts); "Make due entries now" runs the same thing.
 * An occurrence that can't be made (a closed period, an archived account)
 * throws, nothing of it is written, and the schedule keeps the error to show.
 */
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned, requireOwnedRow, requireSocietyMembership } from "./access";
import { organizationDate, postJournalOnce, postingBlock, workspaceCurrency } from "./ledgerOps";
import { upsertPortable as upsertBill, submitPortable as submitBill } from "./bills";
import { upsertPortable as upsertExpenseReport } from "./expenseReports";
import { expenseCurrency } from "../expenseCurrency";
import { issueFromSeriesPortable, issuePortable } from "./invoices";
import {
  FREQUENCY_LABELS,
  SCHEDULE_FREQUENCIES,
  dueOccurrences,
  journalTemplateProblems,
  nextOccurrence,
  spreadCents,
  timingProblems,
  upcomingDates,
  type ScheduleEndKind,
  type ScheduleFrequency,
  type ScheduleTiming,
  type TemplateLine,
} from "../recurrence";

export const SCHEDULE_KINDS = ["journal", "bill", "invoice", "prepaid", "accrual", "reimbursement"] as const;
export type ScheduleKind = (typeof SCHEDULE_KINDS)[number];
export const SCHEDULE_KIND_LABELS: Record<ScheduleKind, string> = {
  journal: "Journal entry",
  bill: "Bill",
  invoice: "Invoice",
  prepaid: "Prepaid expense",
  accrual: "Accrued expense",
  reimbursement: "Reimbursement",
};

const SOURCE = "recurring";
const nowISO = () => new Date().toISOString();

type BillTemplate = { vendorId?: string; terms: string; currency: string; lines: Array<{ accountId: string; amountCents: number; memo?: string }> };
type ReimbursementTemplate = { claimantName: string; claimantUserId?: string; merchant?: string; category: string; currency: string; amountCents: number };
type Spread = { totalCents: number; fromAccountId: string; toAccountId: string };

export type SaveScheduleArgs = {
  societyId: string;
  id?: string;
  name: string;
  kind: string;
  mode: string;
  frequency?: string;
  startDate?: string;
  endKind?: string;
  endAfterCount?: number;
  endDate?: string;
  businessDay?: string;
  memo?: string;
  lines?: TemplateLine[];
  bill?: BillTemplate;
  reimbursement?: ReimbursementTemplate;
  invoiceSeriesId?: string;
  spread?: Spread;
};

function timingOf(row: PortableDoc): ScheduleTiming {
  return {
    frequency: row.frequency as ScheduleFrequency,
    startDate: String(row.startDate),
    endKind: row.endKind as ScheduleEndKind,
    ...(row.endAfterCount !== undefined ? { endAfterCount: Number(row.endAfterCount) } : {}),
    ...(row.endDate ? { endDate: String(row.endDate) } : {}),
    ...(row.businessDay === "next_business_day" ? { businessDay: "next_business_day" as const } : {}),
  };
}

function seriesTiming(series: PortableDoc): ScheduleTiming {
  const frequency = (SCHEDULE_FREQUENCIES as readonly string[]).includes(String(series.frequency)) ? (series.frequency as ScheduleFrequency) : "monthly";
  return {
    frequency,
    startDate: String(series.startDate),
    endKind: (["never", "after_count", "on_date"].includes(String(series.endKind)) ? series.endKind : "never") as ScheduleEndKind,
    ...(series.endAfterCount !== undefined ? { endAfterCount: Number(series.endAfterCount) } : {}),
    ...(series.endDate ? { endDate: String(series.endDate) } : {}),
  };
}

async function accountProblems(ctx: PortableQueryCtx, societyId: string, ids: readonly string[]): Promise<string[]> {
  const problems: string[] = [];
  for (const id of new Set(ids)) {
    const account = await ctx.db.get(id, "financialAccounts");
    if (!account || account.societyId !== societyId) problems.push("Choose accounts from this workspace's chart.");
  }
  return problems;
}

export async function listPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireSocietyMembership(ctx, societyId);
  const [schedules, runs, accounts, vendors, series, today, currency] = await Promise.all([
    ctx.db.query("recurringSchedules").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("recurringScheduleRuns").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("accountingCounterparties").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query("invoiceSeries").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    organizationDate(ctx, societyId),
    workspaceCurrency(ctx, societyId),
  ]);
  const accountName = new Map(accounts.map((account) => [account._id, account.code ? `${account.code} ${account.name}` : String(account.name)]));
  const views = schedules.sort((a, b) => String(a.name).localeCompare(String(b.name))).map((row) => {
    const linkedSeries = row.invoiceSeriesId ? series.find((item) => item._id === row.invoiceSeriesId) : undefined;
    const timing = linkedSeries ? seriesTiming(linkedSeries) : timingOf(row);
    const made = linkedSeries ? Number(linkedSeries.issuedCount ?? 0) : Number(row.madeCount ?? 0);
    const spread = row.spread as Spread | undefined;
    const reimbursement = row.reimbursement as ReimbursementTemplate | undefined;
    const parts = spread && timing.endKind === "after_count" && timing.endAfterCount ? spreadCents(spread.totalCents, timing.endAfterCount) : [];
    return {
      _id: row._id,
      name: String(row.name),
      kind: row.kind as ScheduleKind,
      mode: row.mode as "draft" | "post",
      status: row.status as "active" | "paused" | "ended",
      frequency: timing.frequency,
      frequencyLabel: FREQUENCY_LABELS[timing.frequency],
      startDate: timing.startDate,
      endKind: timing.endKind,
      endAfterCount: timing.endAfterCount,
      endDate: timing.endDate,
      businessDay: timing.businessDay ?? "none",
      madeCount: made,
      nextDate: row.status === "active" ? (linkedSeries ? (linkedSeries.nextIssueDate as string | undefined) : nextOccurrence(timing, made)?.date) : undefined,
      upcoming: row.status === "ended" ? [] : upcomingDates(timing, made, 4),
      dueNow: row.status === "active" && (linkedSeries ? Boolean(linkedSeries.nextIssueDate && linkedSeries.nextIssueDate <= today) : dueOccurrences(timing, made, today, 1).length > 0),
      memo: row.memo as string | undefined,
      lines: ((row.lines ?? []) as TemplateLine[]).map((line) => ({ ...line, accountName: accountName.get(line.accountId) ?? "Missing account" })),
      bill: row.bill as BillTemplate | undefined,
      reimbursement,
      vendorName: (row.bill as BillTemplate | undefined)?.vendorId ? String(vendors.find((vendor) => vendor._id === (row.bill as BillTemplate).vendorId)?.name ?? "") : undefined,
      invoiceSeriesId: row.invoiceSeriesId as string | undefined,
      seriesName: linkedSeries ? String(linkedSeries.name) : undefined,
      spread: spread ? { ...spread, fromName: accountName.get(spread.fromAccountId) ?? "", toName: accountName.get(spread.toAccountId) ?? "", perPeriodCents: parts[0] ?? 0, lastPeriodCents: parts[parts.length - 1] ?? 0 } : undefined,
      amountCents: reimbursement?.amountCents ?? (row.kind === "journal"
        ? ((row.lines ?? []) as TemplateLine[]).filter((line) => line.side === "debit").reduce((sum, line) => sum + line.amountCents, 0)
        : row.kind === "bill"
          ? ((row.bill as BillTemplate | undefined)?.lines ?? []).reduce((sum, line) => sum + line.amountCents, 0)
          : spread ? (parts[Math.min(made, Math.max(0, parts.length - 1))] ?? 0) : Number(linkedSeries?.totalCents ?? 0)),
      lastRunAtISO: row.lastRunAtISO as string | undefined,
      lastError: row.lastError as string | undefined,
      recentRuns: runs
        .filter((run) => run.scheduleId === row._id)
        .sort((a, b) => Number(b.occurrenceIndex) - Number(a.occurrenceIndex))
        .slice(0, 6)
        .map((run) => ({ _id: run._id, occurrenceIndex: Number(run.occurrenceIndex), occurrenceDate: String(run.occurrenceDate), status: run.status as "made" | "failed", journalEntryId: run.journalEntryId as string | undefined, billId: run.billId as string | undefined, invoiceId: run.invoiceId as string | undefined, expenseReportId: run.expenseReportId as string | undefined })),
    };
  });
  return {
    today,
    currency,
    schedules: views,
    accounts: accounts
      .map((account) => ({ _id: account._id, name: String(account.name), code: account.code as string | undefined, accountType: String(account.accountType), currency: String(account.currency ?? "CAD") })),
    vendors: vendors.filter((vendor) => vendor.kind === "vendor").map((vendor) => ({ _id: vendor._id, name: String(vendor.name) })),
    invoiceSeries: series.filter((item) => item.status !== "ended").map((item) => ({ _id: item._id, name: String(item.name), frequency: String(item.frequency), nextIssueDate: item.nextIssueDate as string | undefined })),
  };
}

async function assertInvoiceSeriesAvailable(ctx: PortableQueryCtx, societyId: string, seriesId: string, scheduleId?: string) {
  const [delivery, schedules] = await Promise.all([
    ctx.db.query("billingAutomationSchedules")
      .withIndex("by_society_kind_source", (q) => q.eq("societyId", societyId).eq("kind", "recurring_invoice").eq("sourceId", seriesId))
      .first(),
    ctx.db.query("recurringSchedules")
      .withIndex("by_invoiceSeriesId_status", (q) => q.eq("invoiceSeriesId", seriesId).eq("status", "active"))
      .take(2),
  ]);
  if (delivery?.active) throw new Error("Automatic delivery already runs this series. Manage it from Recurring invoices.");
  if (schedules.some((schedule) => schedule._id !== scheduleId)) throw new Error("This invoice series already has an active recurring schedule.");
}

async function validate(ctx: PortableQueryCtx, args: SaveScheduleArgs): Promise<Record<string, unknown>> {
  const name = args.name.trim();
  if (!name || name.length > 120) throw new Error("Name the schedule (up to 120 characters).");
  if (!(SCHEDULE_KINDS as readonly string[]).includes(args.kind)) throw new Error("Choose what to repeat.");
  if (args.mode !== "draft" && args.mode !== "post") throw new Error("Choose whether each one is left as a draft or finished.");
  const kind = args.kind as ScheduleKind;
  const memo = args.memo?.trim().slice(0, 500) || undefined;
  if (kind === "invoice") {
    if (!args.invoiceSeriesId) throw new Error("Choose the recurring invoice series.");
    const series = await getOwned(ctx, "invoiceSeries", args.invoiceSeriesId, args.societyId);
    await assertInvoiceSeriesAvailable(ctx, args.societyId, series._id, args.id);
    const timing = seriesTiming(series);
    return { name, kind, mode: args.mode, memo, invoiceSeriesId: series._id, ...timing, nextDate: series.nextIssueDate, lines: undefined, bill: undefined, spread: undefined };
  }
  const timing: Partial<ScheduleTiming> = {
    frequency: args.frequency as ScheduleFrequency,
    startDate: args.startDate,
    endKind: args.endKind as ScheduleEndKind,
    ...(args.endAfterCount !== undefined ? { endAfterCount: args.endAfterCount } : {}),
    ...(args.endDate ? { endDate: args.endDate } : {}),
    ...(args.businessDay ? { businessDay: args.businessDay as ScheduleTiming["businessDay"] } : {}),
  };
  const problems = timingProblems(timing);
  if (problems.length) throw new Error(problems[0]);
  const fields: Record<string, unknown> = { name, kind, mode: args.mode, memo, ...timing, invoiceSeriesId: undefined };
  if (kind === "reimbursement") {
    const claim = args.reimbursement;
    if (!claim || !claim.claimantName.trim() || !claim.category.trim() || !Number.isSafeInteger(claim.amountCents) || claim.amountCents <= 0) {
      throw new Error("Enter who paid, the category and a positive amount per charge.");
    }
    if (claim.claimantUserId) await getOwned(ctx, "users", claim.claimantUserId, args.societyId);
    const reimbursement: ReimbursementTemplate = {
      claimantName: claim.claimantName.trim().slice(0, 160),
      category: claim.category.trim().slice(0, 120),
      currency: expenseCurrency(claim.currency),
      amountCents: claim.amountCents,
      ...(claim.claimantUserId && { claimantUserId: claim.claimantUserId }),
      ...(claim.merchant?.trim() && { merchant: claim.merchant.trim().slice(0, 160) }),
    };
    return { ...fields, mode: "draft", reimbursement };
  }
  if (kind === "journal") {
    const lines = (args.lines ?? []).slice(0, 50).map((line) => ({ accountId: String(line.accountId), side: line.side, amountCents: Math.round(Number(line.amountCents)), ...(line.description?.trim() ? { description: line.description.trim().slice(0, 200) } : {}) }));
    const lineProblems = [...journalTemplateProblems(lines), ...(await accountProblems(ctx, args.societyId, lines.map((line) => line.accountId)))];
    if (lineProblems.length) throw new Error(lineProblems[0]);
    return { ...fields, lines, bill: undefined, spread: undefined };
  }
  if (kind === "bill") {
    const bill = args.bill;
    if (!bill) throw new Error("Fill in the bill.");
    if (bill.vendorId) await getOwned(ctx, "accountingCounterparties", bill.vendorId, args.societyId);
    const lines = (bill.lines ?? []).slice(0, 50).map((line) => ({ accountId: String(line.accountId), amountCents: Math.round(Number(line.amountCents)), ...(line.memo?.trim() ? { memo: line.memo.trim().slice(0, 200) } : {}) }));
    if (!lines.length) throw new Error("Add at least one line to the bill.");
    if (lines.some((line) => !line.accountId || !Number.isSafeInteger(line.amountCents) || line.amountCents <= 0)) throw new Error("Every bill line needs an account and an amount above zero.");
    const accountIssues = await accountProblems(ctx, args.societyId, lines.map((line) => line.accountId));
    if (accountIssues.length) throw new Error(accountIssues[0]);
    const currency = (bill.currency || "CAD").trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw new Error("Choose the bill's currency.");
    return { ...fields, bill: { ...(bill.vendorId ? { vendorId: bill.vendorId } : {}), terms: String(bill.terms || "net_30").slice(0, 30), currency, lines }, lines: undefined, spread: undefined };
  }
  // prepaid / accrual
  const spread = args.spread;
  if (!spread) throw new Error("Fill in the amount and accounts to spread.");
  if (timing.endKind !== "after_count") throw new Error("Say over how many periods to spread it.");
  if (!Number.isSafeInteger(spread.totalCents) || spread.totalCents <= 0) throw new Error("Enter the total above zero.");
  if (spread.totalCents < Number(timing.endAfterCount)) throw new Error("The total is too small to spread over that many periods.");
  if (!spread.fromAccountId || !spread.toAccountId || spread.fromAccountId === spread.toAccountId) throw new Error("Choose two different accounts.");
  const [from, to, currency] = await Promise.all([
    getOwned(ctx, "financialAccounts", spread.fromAccountId, args.societyId),
    getOwned(ctx, "financialAccounts", spread.toAccountId, args.societyId),
    workspaceCurrency(ctx, args.societyId),
  ]);
  if (from.accountType !== (kind === "prepaid" ? "Asset" : "Liability") || to.accountType !== "Expense") {
    throw new Error(kind === "prepaid" ? "Credit a prepaid asset and debit an expense." : "Credit an accrual liability and debit an expense.");
  }
  if ([from, to].some((account) => (account.currency ?? "CAD") !== currency)) throw new Error(`Choose accounts in ${currency}.`);
  return { ...fields, spread: { totalCents: spread.totalCents, fromAccountId: spread.fromAccountId, toAccountId: spread.toAccountId }, lines: undefined, bill: undefined };
}

export async function savePortable(ctx: PortableMutationCtx, args: SaveScheduleArgs) {
  const user = await requireSocietyMembership(ctx, args.societyId);
  const fields = await validate(ctx, args);
  const at = nowISO();
  if (args.id) {
    const row = await getOwned(ctx, "recurringSchedules", args.id, args.societyId);
    if (row.kind !== fields.kind) throw new Error("A schedule's type can't change. Make a new schedule instead.");
    if (Number(row.madeCount ?? 0) > 0 && (row.frequency !== fields.frequency || row.startDate !== fields.startDate) && row.kind !== "invoice") {
      throw new Error("Entries were already made from this schedule, so its first date and how often it repeats can't change. End it and make a new one.");
    }
    if (Number(row.madeCount ?? 0) > 0 && (row.kind === "prepaid" || row.kind === "accrual")) {
      const spread = fields.spread as Spread;
      const original = row.spread as Spread;
      if (row.endAfterCount !== fields.endAfterCount || original.totalCents !== spread.totalCents ||
          original.fromAccountId !== spread.fromAccountId || original.toAccountId !== spread.toAccountId) {
        throw new Error("The amount, accounts, and period count are fixed after the first spread entry.");
      }
    }
    const timing = { ...timingOf(row), ...(fields as Partial<ScheduleTiming>) };
    const next = row.kind === "invoice" ? null : nextOccurrence(timing, Number(row.madeCount ?? 0));
    await ctx.db.patch(row._id, { ...fields, ...(row.kind === "invoice" ? {} : { nextDate: next?.date, status: next ? (row.status === "ended" ? "active" : row.status) : "ended" }), lastError: undefined, updatedAtISO: at });
    return row._id;
  }
  const timing = fields as unknown as ScheduleTiming;
  const next = fields.kind === "invoice" ? null : nextOccurrence(timing, 0);
  return ctx.db.insert("recurringSchedules", {
    societyId: args.societyId,
    ...fields,
    status: "active",
    madeCount: 0,
    ...(next ? { nextDate: next.date } : {}),
    ...(typeof user._id === "string" && !user._id.startsWith("local-workspace-owner:") ? { createdByUserId: user._id } : {}),
    createdAtISO: at,
    updatedAtISO: at,
  });
}

export async function setStatusPortable(ctx: PortableMutationCtx, { id, status }: { id: string; status: string }) {
  const row = await requireOwnedRow(ctx, "recurringSchedules", id);
  if (!["active", "paused", "ended"].includes(status)) throw new Error("Choose active, paused or ended.");
  if (row.status === "ended" && status !== "ended") {
    const next = row.kind === "invoice" ? true : nextOccurrence(timingOf(row), Number(row.madeCount ?? 0));
    if (!next) throw new Error("This schedule has no more dates. Change its end to continue it.");
  }
  if (row.kind === "invoice" && status === "active") await assertInvoiceSeriesAvailable(ctx, String(row.societyId), String(row.invoiceSeriesId), id);
  await ctx.db.patch(id, { status, updatedAtISO: nowISO(), ...(status === "active" ? { lastError: undefined } : {}) });
  return null;
}

export async function removePortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const row = await requireOwnedRow(ctx, "recurringSchedules", id);
  const runs = await ctx.db.query("recurringScheduleRuns").withIndex("by_schedule", (q) => q.eq("scheduleId", id)).collect();
  if (runs.length) throw new Error("Entries were made from this schedule. End it instead, so the history stays.");
  await ctx.db.delete(row._id);
  return null;
}

/** Skip the next occurrence without making it (e.g. a month the rent was waived). */
export async function skipNextPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  const row = await requireOwnedRow(ctx, "recurringSchedules", id);
  if (row.kind === "invoice") throw new Error("Skip an invoice from the invoice series.");
  if (row.kind === "prepaid" || row.kind === "accrual") throw new Error("Every period of a spread is needed for the total to add up, so none can be skipped.");
  const made = Number(row.madeCount ?? 0);
  const next = nextOccurrence(timingOf(row), made);
  if (!next) throw new Error("There is no next date to skip.");
  const after = nextOccurrence(timingOf(row), made + 1);
  await ctx.db.patch(row._id, { madeCount: made + 1, nextDate: after?.date, ...(after ? {} : { status: "ended" }), lastError: undefined, updatedAtISO: nowISO() });
  return next.date;
}

async function makeOccurrence(ctx: PortableMutationCtx, row: PortableDoc, occurrence: { index: number; date: string }) {
  const societyId = String(row.societyId);
  const existing = await ctx.db.query("recurringScheduleRuns").withIndex("by_schedule", (q) => q.eq("scheduleId", row._id).eq("occurrenceIndex", occurrence.index)).first();
  if (existing?.status === "made") return existing._id;
  const label = `${row.name} (${occurrence.date})`;
  const record: Record<string, unknown> = {};
  if (row.kind === "journal" || row.kind === "prepaid" || row.kind === "accrual") {
    let lines: TemplateLine[];
    if (row.kind === "journal") {
      lines = (row.lines ?? []) as TemplateLine[];
    } else {
      const spread = row.spread as Spread;
      const parts = spreadCents(spread.totalCents, Number(row.endAfterCount));
      const amountCents = parts[occurrence.index];
      if (!amountCents) throw new Error("This spread is finished.");
      const what = row.kind === "prepaid" ? "Prepaid expense used" : "Expense accrued";
      lines = [
        { accountId: spread.toAccountId, side: "debit", amountCents, description: `${what}: ${row.name}` },
        { accountId: spread.fromAccountId, side: "credit", amountCents, description: `${what}: ${row.name}` },
      ];
    }
    const problems = await accountProblems(ctx, societyId, lines.map((line) => line.accountId));
    if (problems.length) throw new Error(problems[0]);
    const block = await postingBlock(ctx, societyId, occurrence.date);
    if (block) throw new Error(`${occurrence.date}: ${block}`);
    const { entryId } = await postJournalOnce(ctx, {
      societyId,
      source: SOURCE,
      key: `${row._id}:${occurrence.index}`,
      date: occurrence.date,
      memo: row.memo ? `${row.memo} (${occurrence.date})` : label,
      lines: lines.map((line) => ({ accountId: line.accountId, side: line.side, amountCents: line.amountCents, description: line.description ?? String(row.name) })),
      status: row.mode === "post" ? "posted" : "draft",
      ...(row.createdByUserId ? { createdByUserId: String(row.createdByUserId) } : {}),
    });
    record.journalEntryId = entryId;
  } else if (row.kind === "bill") {
    const bill = row.bill as BillTemplate;
    const { id: billId } = await upsertBill(ctx, {
      societyId,
      billDate: occurrence.date,
      ...(bill.vendorId ? { vendorId: bill.vendorId } : {}),
      terms: bill.terms,
      currency: bill.currency,
      lines: bill.lines.map((line, index) => ({ key: `line_${index + 1}`, accountId: line.accountId, amountCents: line.amountCents, ...(line.memo ? { memo: line.memo } : {}) })),
      notes: row.memo ? `${row.memo}\nMade by the recurring schedule "${row.name}".` : `Made by the recurring schedule "${row.name}".`,
    });
    if (row.mode === "post") await submitBill(ctx, { id: billId });
    record.billId = billId;
  } else if (row.kind === "reimbursement") {
    const claim = row.reimbursement as ReimbursementTemplate;
    record.expenseReportId = await upsertExpenseReport(ctx, {
      societyId,
      claimantName: claim.claimantName,
      claimantUserId: claim.claimantUserId,
      title: String(row.name),
      category: claim.category,
      amountCents: claim.amountCents,
      currency: claim.currency,
      incurredAtISO: occurrence.date,
      status: "Draft",
      lines: [{
        description: String(row.name), merchant: claim.merchant, category: claim.category,
        incurredAtISO: occurrence.date, amountCents: claim.amountCents,
      }],
      notes: row.memo ? String(row.memo) : undefined,
    });
  } else {
    throw new Error("Unknown schedule type.");
  }
  return ctx.db.insert("recurringScheduleRuns", {
    societyId,
    scheduleId: row._id,
    occurrenceIndex: occurrence.index,
    occurrenceDate: occurrence.date,
    status: "made",
    ...record,
    createdAtISO: nowISO(),
  });
}

async function runInvoiceSeries(ctx: PortableMutationCtx, row: PortableDoc, today: string, limit: number): Promise<number> {
  const societyId = String(row.societyId);
  await assertInvoiceSeriesAvailable(ctx, societyId, String(row.invoiceSeriesId), row._id);
  let made = 0;
  while (made < limit) {
    const series = await getOwned(ctx, "invoiceSeries", String(row.invoiceSeriesId), societyId);
    if (series.status !== "active" || !series.nextIssueDate || series.nextIssueDate > today) break;
    const index = Number(series.issuedCount ?? 0);
    const date = String(series.nextIssueDate);
    const existing = await ctx.db.query("recurringScheduleRuns").withIndex("by_schedule", (q) => q.eq("scheduleId", row._id).eq("occurrenceIndex", index)).first();
    if (existing?.status === "made") break;
    const invoiceId = await issueFromSeriesPortable(ctx, { id: series._id });
    if (row.mode === "post") await issuePortable(ctx, { societyId, ids: [invoiceId] });
    await ctx.db.insert("recurringScheduleRuns", { societyId, scheduleId: row._id, occurrenceIndex: index, occurrenceDate: date, status: "made", invoiceId, createdAtISO: nowISO() });
    made += 1;
  }
  return made;
}

/**
 * Make every occurrence of one schedule due on or before the organization's
 * today (at most `limit`, so a long-paused schedule catches up gradually).
 */
export async function runDueForSchedule(ctx: PortableMutationCtx, id: string, limit = 12): Promise<{ made: number; nextDate?: string }> {
  const row = await requireOwnedRow(ctx, "recurringSchedules", id);
  if (row.status !== "active") return { made: 0 };
  const societyId = String(row.societyId);
  const today = await organizationDate(ctx, societyId);
  const at = nowISO();
  if (row.kind === "invoice") {
    const made = await runInvoiceSeries(ctx, row, today, limit);
    const series = await getOwned(ctx, "invoiceSeries", String(row.invoiceSeriesId), societyId);
    await ctx.db.patch(row._id, {
      madeCount: Number(series.issuedCount ?? 0),
      nextDate: series.nextIssueDate,
      ...(series.status === "ended" ? { status: "ended" } : {}),
      lastRunAtISO: at,
      lastError: undefined,
      updatedAtISO: at,
    });
    return { made, ...(series.nextIssueDate ? { nextDate: String(series.nextIssueDate) } : {}) };
  }
  const timing = timingOf(row);
  let madeCount = Number(row.madeCount ?? 0);
  const due = dueOccurrences(timing, madeCount, today, limit);
  for (const occurrence of due) {
    await makeOccurrence(ctx, row, occurrence);
    madeCount = occurrence.index + 1;
  }
  const next = nextOccurrence(timing, madeCount);
  await ctx.db.patch(row._id, { madeCount, nextDate: next?.date, ...(next ? {} : { status: "ended" }), lastRunAtISO: at, lastError: undefined, updatedAtISO: at });
  return { made: due.length, ...(next ? { nextDate: next.date } : {}) };
}

/** "Make due entries now" for one schedule. */
export async function runNowPortable(ctx: PortableMutationCtx, { id }: { id: string }) {
  return runDueForSchedule(ctx, id);
}

/** Note why the daily run couldn't make a schedule's entries (nothing else changes). */
export async function noteFailure(ctx: PortableMutationCtx, id: string, message: string) {
  const row = await ctx.db.get(id, "recurringSchedules");
  if (!row) return;
  await ctx.db.patch(row._id, { lastError: message.slice(0, 500), lastRunAtISO: nowISO() });
}

export { FREQUENCY_LABELS };
