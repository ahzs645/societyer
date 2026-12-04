/**
 * The books change log: one append-only `ledgerChanges` row (and a line in
 * the workspace activity log) for every change to a ledger-affecting record.
 *
 * Who and when come from the signed-in membership, never from the client.
 * Before and after are snapshots without raw provider payloads. Each row also
 * records what was already closed, locked or reported for the dates it
 * touched, which is what the "changes after close" report lists.
 *
 * Kept free of accounting.ts imports so bills, invoices and bank-transaction
 * handlers can call it without loading the accounting domain.
 */
import { notifyEditAfterClose } from "./financeNotifications";
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { requireSocietyMembership } from "./access";
import {
  changedFields,
  closedContextFor,
  fiscalYearRange,
  journalSnapshot,
  ledgerDatesOf,
  serializeSnapshot,
  snapshotOf,
  type ClosedContext,
  type LedgerChangeAction,
  type LedgerRecordTable,
  type PeriodLike,
  type ReportedYear,
} from "../ledgerChanges";

export type LedgerChangeInput = {
  recordTable: LedgerRecordTable;
  recordId: string;
  recordLabel?: string;
  subjectTable?: "bills" | "invoices";
  subjectId?: string;
  action: LedgerChangeAction;
  summary: string;
  reason?: string;
  ledgerDates: ReadonlyArray<string | null | undefined>;
  before?: unknown;
  after?: unknown;
};

type CloseContext = {
  periods: PeriodLike[];
  everClosedPeriodIds: Set<string>;
  closeDate: string | null;
  reported: ReportedYear[];
};

type UserRow = PortableDoc & { displayName?: string; name?: string; email?: string };

async function loadCloseContext(ctx: PortableQueryCtx, societyId: string): Promise<CloseContext> {
  const [periods, settings, statements, periodChanges] = await Promise.all([
    ctx.db.query<PortableDoc & PeriodLike>("accountingFiscalPeriods").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query<PortableDoc & { closeDate?: string; updatedAtISO?: string }>("booksSettings").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query<PortableDoc & { fiscalYear?: string; periodEnd?: string; approvedByBoardAt?: string; presentedAtMeetingId?: string }>("financials").withIndex("by_society", (q) => q.eq("societyId", societyId)).collect(),
    ctx.db.query<PortableDoc & { recordId: string; action: string }>("ledgerChanges")
      .withIndex("by_society_record", (q) => q.eq("societyId", societyId).eq("recordTable", "accountingFiscalPeriods"))
      .collect(),
  ]);
  const latestSettings = [...settings].sort((a, b) => String(b.updatedAtISO ?? "").localeCompare(String(a.updatedAtISO ?? "")))[0];
  const reported: ReportedYear[] = statements
    .filter((row) => typeof row.periodEnd === "string" && /^\d{4}-\d{2}-\d{2}/.test(row.periodEnd) && (row.approvedByBoardAt || row.presentedAtMeetingId))
    .map((row) => ({ label: `Fiscal ${row.fiscalYear ?? String(row.periodEnd).slice(0, 4)} statements`, ...fiscalYearRange(String(row.periodEnd)) }));
  return {
    periods: periods.map((period) => ({ _id: String(period._id), periodLabel: period.periodLabel, startDate: String(period.startDate), endDate: String(period.endDate), status: period.status })),
    everClosedPeriodIds: new Set(periodChanges.filter((row) => row.action === "closed").map((row) => String(row.recordId))),
    closeDate: latestSettings?.closeDate ?? null,
    reported,
  };
}

export async function actorOf(ctx: PortableQueryCtx, societyId: string): Promise<{ id?: string; name: string }> {
  // Scheduled and service work (billing automation, imports) posts without a
  // signed-in member; the log still records the change, as the system.
  let membership: Awaited<ReturnType<typeof requireSocietyMembership>>;
  try {
    membership = await requireSocietyMembership(ctx, societyId);
  } catch {
    if (ctx.principal.kind === "service") return { name: `Automation (${ctx.principal.subject})` };
    return { name: "System" };
  }
  const id = String(membership._id);
  if (id.startsWith("local-workspace-owner:")) return { name: "Workspace owner" };
  const row = await ctx.db.get<UserRow>(id, "users");
  return { id: row ? id : undefined, name: String(row?.displayName || row?.name || row?.email || "Workspace member") };
}

/**
 * A recorder for one society. It loads the close context and the actor once,
 * so bulk edits (rule runs, bulk categorization) log each row cheaply.
 */
export function createLedgerChangeRecorder(ctx: PortableMutationCtx, societyId: string) {
  let context: Promise<CloseContext> | null = null;
  let actor: Promise<{ id?: string; name: string }> | null = null;
  let toldAfterClose = false;
  return async (input: LedgerChangeInput): Promise<string> => {
    context ??= loadCloseContext(ctx, societyId);
    actor ??= actorOf(ctx, societyId);
    const [close, who] = await Promise.all([context, actor]);
    const dates = ledgerDatesOf(input.ledgerDates);
    const closedContext: ClosedContext[] = closedContextFor(dates, close);
    const before = input.before === undefined ? undefined : snapshotOf(input.before);
    const after = input.after === undefined ? undefined : snapshotOf(input.after);
    const fields = changedFields(before, after);
    const atISO = new Date().toISOString();
    const reason = input.reason?.trim() || undefined;
    const id = await ctx.db.insert("ledgerChanges", {
      societyId,
      recordTable: input.recordTable,
      recordId: String(input.recordId),
      ...(input.recordLabel ? { recordLabel: input.recordLabel.slice(0, 200) } : {}),
      ...(input.subjectTable && input.subjectId ? { subjectTable: input.subjectTable, subjectId: String(input.subjectId) } : {}),
      action: input.action,
      ...(who.id ? { actorUserId: who.id } : {}),
      actorName: who.name,
      atISO,
      ...(reason ? { reason: reason.slice(0, 1000) } : {}),
      summary: input.summary.slice(0, 500),
      ledgerDates: dates,
      ...(before ? { before: serializeSnapshot(before) } : {}),
      ...(after ? { after: serializeSnapshot(after) } : {}),
      ...(fields.length ? { changedFields: fields } : {}),
      ...(closedContext.length ? { closedContext } : {}),
      afterClose: closedContext.length > 0,
    });
    // Accounting changes reach the workspace activity log too.
    await ctx.db.insert("activity", {
      societyId,
      actor: who.name,
      entityType: "books",
      entityId: String(input.recordId),
      action: `books-${input.action}`,
      summary: closedContext.length ? `${input.summary} (after close)` : input.summary,
      createdAtISO: atISO,
    });
    if (closedContext.length && !toldAfterClose && input.action !== "closed" && input.action !== "locked") {
      toldAfterClose = true;
      await notifyEditAfterClose(ctx, { societyId, summary: input.summary, actorName: who.name });
    }
    // A period's own close is part of the context for later rows in this request.
    if (input.recordTable === "accountingFiscalPeriods" && input.action === "closed") {
      close.everClosedPeriodIds.add(String(input.recordId));
    }
    if (input.recordTable === "accountingFiscalPeriods" || input.recordTable === "booksSettings") context = null;
    return id;
  };
}

/** Record one change. Prefer createLedgerChangeRecorder for loops. */
export async function recordLedgerChange(ctx: PortableMutationCtx, societyId: string, input: LedgerChangeInput): Promise<string> {
  return createLedgerChangeRecorder(ctx, societyId)(input);
}

/** A journal entry and its lines, for before/after snapshots. */
export async function loadJournalForLog(ctx: PortableQueryCtx, entryId: string): Promise<{ entry: PortableDoc; lines: PortableDoc[] } | null> {
  const entry = await ctx.db.get<PortableDoc>(entryId, "journalEntries");
  if (!entry) return null;
  const lines = await ctx.db.query<PortableDoc>("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", entryId)).collect();
  return { entry, lines };
}

/** The bill or invoice a posting key belongs to ("bill:<id>:…", "invoice:<id>:…"). */
export function subjectOfPostingKey(key: string | null | undefined): { subjectTable: "bills" | "invoices"; subjectId: string } | null {
  const match = /^(bill|invoice):([^:]+)/.exec(String(key ?? ""));
  if (!match) return null;
  return { subjectTable: match[1] === "bill" ? "bills" : "invoices", subjectId: match[2] };
}

/**
 * Log a journal entry posted or voided by a bill or invoice (their ledger
 * choke points in bills.ts and invoiceLedger.ts). The bill or invoice is the
 * subject, so its own history shows every posting.
 */
export async function recordSubjectPosting(
  ctx: PortableMutationCtx,
  societyId: string,
  entryId: string,
  action: "posted" | "voided" | "restored",
  key?: string | null,
): Promise<void> {
  const journal = await loadJournalForLog(ctx, entryId);
  if (!journal) return;
  const subject = subjectOfPostingKey(key ?? (journal.entry.sourceExternalId as string | undefined));
  const memo = String(journal.entry.memo ?? "Journal entry").slice(0, 120);
  await recordLedgerChange(ctx, societyId, {
    recordTable: "journalEntries",
    recordId: entryId,
    recordLabel: memo,
    ...(subject ?? {}),
    action,
    summary: `${action === "posted" ? "Posted" : action === "voided" ? "Voided" : "Restored"} ${memo}`,
    ledgerDates: [journal.entry.date as string | undefined],
    ...(action === "posted" ? { after: journalSnapshot(journal.entry, journal.lines) } : { before: journalSnapshot(journal.entry, journal.lines) }),
  });
}

/** Bank-transaction fields that reach the ledger: categorization, splits, funds, tags, amount and date. */
const TRANSACTION_LEDGER_FIELDS = ["date", "amountCents", "category", "accountingAccountId", "fundRestrictionId", "lines", "tagIds", "description", "counterparty"] as const;

function transactionView(row: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!row) return null;
  return Object.fromEntries(TRANSACTION_LEDGER_FIELDS.filter((field) => row[field] !== undefined).map((field) => [field, row[field]]));
}

/**
 * Log a bank-transaction change when it touched what the ledger posts
 * (category, account, fund, split lines, tags, amount or date). Returns
 * whether a row was written.
 */
export async function recordTransactionChange(
  log: ReturnType<typeof createLedgerChangeRecorder>,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
  options: { action?: "categorized" | "split" | "edited" | "restored"; reason?: string } = {},
): Promise<boolean> {
  if (!before || !after) return false;
  const beforeView = transactionView(before);
  const afterView = transactionView(after);
  const changed = changedFields(beforeView, afterView);
  if (!changed.length || changed.every((field) => field === "description" || field === "counterparty")) return false;
  const action = options.action ?? (changed.includes("lines") ? "split" : changed.some((field) => field === "amountCents" || field === "date") ? "edited" : "categorized");
  const label = String(after.description ?? before.description ?? "Bank transaction").slice(0, 120);
  const verb = action === "split" ? "Changed the split of" : action === "restored" ? "Undid a change to" : action === "edited" ? "Edited" : "Categorized";
  await log({
    recordTable: "financialTransactions",
    recordId: String(after._id ?? before._id),
    recordLabel: label,
    action,
    summary: `${verb} ${label}${action === "categorized" && after.category ? ` as ${String(after.category)}` : ""}`,
    reason: options.reason,
    ledgerDates: [before.date as string | undefined, after.date as string | undefined],
    before: beforeView,
    after: afterView,
  });
  return true;
}
