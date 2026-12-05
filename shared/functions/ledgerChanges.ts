/**
 * Reading the books change log (written by shared/functions/ledgerChangeLog.ts):
 * the history of one record, the recent changes, and the "changes after close"
 * report. Anyone who can read the books can read their history.
 */
import type { PortableDoc, PortableQueryCtx } from "../portable/ctx";
import { describeClosedContext, LEDGER_RECORD_TABLES, type ClosedContext } from "../ledgerChanges";
import { requireFinancePermission } from "./financeAccess";
import { AUDIT_EXPORT_PAGE_SIZE, AUDIT_LIST_PAGE_SIZE, LEDGER_CHANGE_CSV_HEADER, LEDGER_RECORD_LABELS, assertDateFilter, auditCsvLines, ledgerChangeCsvRow, rangeEndISO, rangeStartISO } from "../auditExport";
import { formatJournalNumber, journalNumberOf } from "../journalNumbers";

type ChangeRow = PortableDoc & {
  recordTable: string;
  recordId: string;
  recordLabel?: string;
  subjectTable?: string;
  subjectId?: string;
  action: string;
  actorName: string;
  actorUserId?: string;
  atISO: string;
  reason?: string;
  summary: string;
  ledgerDates?: string[];
  before?: string;
  after?: string;
  changedFields?: string[];
  closedContext?: ClosedContext[];
  afterClose?: boolean;
  /** A deleted journal entry's place in the number run. */
  entrySequence?: number;
};

export type LedgerChangeView = {
  _id: string;
  recordTable: string;
  recordId: string;
  recordLabel: string | null;
  subjectTable: string | null;
  subjectId: string | null;
  action: string;
  actorName: string;
  atISO: string;
  reason: string | null;
  summary: string;
  ledgerDates: string[];
  changedFields: string[];
  before: unknown;
  after: unknown;
  afterClose: boolean;
  closedContext: string[];
};

const MAX_ROWS = 500;

function parse(text: string | undefined): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function view(row: ChangeRow, withSnapshots: boolean): LedgerChangeView {
  return {
    _id: String(row._id),
    recordTable: row.recordTable,
    recordId: String(row.recordId),
    recordLabel: row.recordLabel ?? null,
    subjectTable: row.subjectTable ?? null,
    subjectId: row.subjectId ? String(row.subjectId) : null,
    action: row.action,
    actorName: row.actorName,
    atISO: row.atISO,
    reason: row.reason ?? null,
    summary: row.summary,
    ledgerDates: row.ledgerDates ?? [],
    changedFields: row.changedFields ?? [],
    before: withSnapshots ? parse(row.before) : null,
    after: withSnapshots ? parse(row.after) : null,
    afterClose: row.afterClose === true,
    closedContext: (row.closedContext ?? []).map(describeClosedContext),
  };
}

const newestFirst = (a: ChangeRow, b: ChangeRow) => String(b.atISO).localeCompare(String(a.atISO));

/**
 * Journal entry rows named by the entry's number as it is now ("JE-000123
 * Accrue audit fee"), including rows written before entries had numbers and
 * rows for an entry since deleted (its number is on the row). Reads each
 * entry once; a page is at most AUDIT_EXPORT_PAGE_SIZE rows.
 */
async function withEntryNumbers(ctx: PortableQueryCtx, societyId: string, rows: ChangeRow[]): Promise<ChangeRow[]> {
  const numbers = new Map<string, string | null>();
  for (const row of rows) {
    if (row.recordTable !== "journalEntries" || numbers.has(String(row.recordId))) continue;
    const entry = await ctx.db.get<PortableDoc & { societyId?: string; entryNumber?: string }>(String(row.recordId), "journalEntries");
    numbers.set(String(row.recordId), entry && String(entry.societyId) === societyId ? journalNumberOf(entry) : null);
  }
  return rows.map((row) => {
    if (row.recordTable !== "journalEntries") return row;
    const number = numbers.get(String(row.recordId)) ?? (typeof row.entrySequence === "number" ? formatJournalNumber(row.entrySequence) : null);
    const label = String(row.recordLabel ?? "").replace(/^#\S+\s+/, "");
    if (!number || label.startsWith(number)) return row;
    return { ...row, recordLabel: `${number} ${label}`.trim().slice(0, 200) };
  });
}

/**
 * The history of one record. A bill or invoice also lists the journal entries
 * it posted and voided; a journal entry also lists the entry that reversed it.
 */
export async function forRecordPortable(
  ctx: PortableQueryCtx,
  { societyId, recordTable, recordId }: { societyId: string; recordTable: string; recordId: string },
) {
  await requireFinancePermission(ctx, societyId, "financials:read");
  const known = (LEDGER_RECORD_TABLES as readonly string[]).includes(recordTable) || recordTable === "bills" || recordTable === "invoices";
  if (!known) throw new Error("There is no change history for that kind of record.");
  const rows: ChangeRow[] = [];
  if (recordTable === "bills" || recordTable === "invoices") {
    rows.push(...await ctx.db.query<ChangeRow>("ledgerChanges")
      .withIndex("by_society_subject", (q) => q.eq("societyId", societyId).eq("subjectTable", recordTable).eq("subjectId", recordId))
      .collect());
  } else {
    rows.push(...await ctx.db.query<ChangeRow>("ledgerChanges")
      .withIndex("by_society_record", (q) => q.eq("societyId", societyId).eq("recordTable", recordTable).eq("recordId", recordId))
      .collect());
    if (recordTable === "journalEntries") {
      const entry = await ctx.db.get<PortableDoc & { societyId?: string; reversedByEntryId?: string; reversesEntryId?: string }>(recordId, "journalEntries");
      for (const linked of [entry?.reversedByEntryId, entry?.reversesEntryId]) {
        if (!linked || String(entry?.societyId) !== societyId) continue;
        const reversal = await ctx.db.query<ChangeRow>("ledgerChanges")
          .withIndex("by_society_record", (q) => q.eq("societyId", societyId).eq("recordTable", "journalEntries").eq("recordId", String(linked)))
          .collect();
        rows.push(...reversal.filter((row) => row.action === "posted" || row.action === "reversed"));
      }
    }
  }
  return (await withEntryNumbers(ctx, societyId, rows.sort(newestFirst).slice(0, MAX_ROWS))).map((row) => view(row, true));
}

/** The latest changes to the books, newest first. */
export async function recentPortable(ctx: PortableQueryCtx, { societyId, limit }: { societyId: string; limit?: number }) {
  await requireFinancePermission(ctx, societyId, "financials:read");
  const requested = limit !== undefined && Number.isFinite(limit) ? Math.floor(limit) : 100;
  const take = Math.max(1, Math.min(MAX_ROWS, requested));
  const rows = await ctx.db.query<ChangeRow>("ledgerChanges")
    .withIndex("by_society_at", (q) => q.eq("societyId", societyId))
    .order("desc")
    .take(take);
  return (await withEntryNumbers(ctx, societyId, rows)).map((row) => view(row, false));
}

/* ------------------------------------------- the change log page and export */

export type LedgerChangeFilters = {
  societyId: string;
  /** When the change was made, inclusive dates (YYYY-MM-DD). */
  from?: string;
  to?: string;
  /** The kind of record (a ledgerChanges.recordTable value). */
  recordTable?: string;
  /** Who made the change. */
  actorUserId?: string;
  /** Only changes that touched a period already closed, locked or reported. */
  afterCloseOnly?: boolean;
};

/** One bounded, filtered page of the change log, newest first, on an index range by date. */
async function changeLogPage(ctx: PortableQueryCtx, filters: LedgerChangeFilters, cursor: string | null, numItems: number) {
  assertDateFilter(filters.from, "From");
  assertDateFilter(filters.to, "To");
  const start = rangeStartISO(filters.from);
  const end = rangeEndISO(filters.to);
  const base = filters.afterCloseOnly
    ? ctx.db.query<ChangeRow>("ledgerChanges").withIndex("by_society_after_close", (q) => {
        const scoped = q.eq("societyId", filters.societyId).eq("afterClose", true);
        if (start && end) return scoped.gte("atISO", start).lte("atISO", end);
        if (start) return scoped.gte("atISO", start);
        if (end) return scoped.lte("atISO", end);
        return scoped;
      })
    : ctx.db.query<ChangeRow>("ledgerChanges").withIndex("by_society_at", (q) => {
        const scoped = q.eq("societyId", filters.societyId);
        if (start && end) return scoped.gte("atISO", start).lte("atISO", end);
        if (start) return scoped.gte("atISO", start);
        if (end) return scoped.lte("atISO", end);
        return scoped;
      });
  const recordTable = filters.recordTable?.trim();
  const actorUserId = filters.actorUserId?.trim();
  const filtered = recordTable || actorUserId
    ? base.filter((row) =>
        (!recordTable || row.recordTable === recordTable || row.subjectTable === recordTable)
        && (!actorUserId || String(row.actorUserId ?? "") === actorUserId))
    : base;
  return filtered.order("desc").paginate({ cursor, numItems });
}

/**
 * The books change log page: filters by date, kind of record, person and
 * after-close, paged on the server. Rows carry their before and after values
 * for the detail view. `people` names everyone who can appear as "who".
 */
export async function logPortable(
  ctx: PortableQueryCtx,
  args: LedgerChangeFilters & { cursor?: string | null; pageSize?: number },
) {
  await requireFinancePermission(ctx, args.societyId, "financials:read");
  const pageSize = Math.max(10, Math.min(100, Math.floor(args.pageSize ?? AUDIT_LIST_PAGE_SIZE)));
  const [page, users] = await Promise.all([
    changeLogPage(ctx, args, args.cursor ?? null, pageSize),
    ctx.db.query("users").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).collect(),
  ]);
  return {
    rows: (await withEntryNumbers(ctx, args.societyId, page.page)).map((row) => view(row, true)),
    nextCursor: page.isDone ? null : page.continueCursor,
    people: users
      .map((user) => ({ _id: String(user._id), name: String(user.displayName ?? user.email ?? "Member") }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    recordTables: Object.entries(LEDGER_RECORD_LABELS).map(([value, label]) => ({ value, label })),
  };
}

/**
 * One page of the change log as CSV, for a full export on the server: who,
 * when, what record, the reason and the before and after values. The first
 * page carries the header. Call again with `nextCursor` until it is null.
 */
export async function exportPagePortable(
  ctx: PortableQueryCtx,
  args: LedgerChangeFilters & { cursor?: string | null },
) {
  await requireFinancePermission(ctx, args.societyId, "financials:read");
  await requireFinancePermission(ctx, args.societyId, "financials:export");
  const page = await changeLogPage(ctx, args, args.cursor ?? null, AUDIT_EXPORT_PAGE_SIZE);
  const rows = (await withEntryNumbers(ctx, args.societyId, page.page)).map((row) => ledgerChangeCsvRow({
    ...row,
    recordId: String(row.recordId),
    subjectId: row.subjectId ? String(row.subjectId) : null,
    closedContext: (row.closedContext ?? []).map(describeClosedContext),
  }));
  return {
    csv: (args.cursor ? "" : auditCsvLines([[...LEDGER_CHANGE_CSV_HEADER]])) + auditCsvLines(rows),
    rowCount: rows.length,
    nextCursor: page.isDone ? null : page.continueCursor,
  };
}

/**
 * The "changes after close" report: every change that touched a date already
 * in a closed or reopened period, under the books lock, or in a year whose
 * statements were approved or presented. `from`/`to` filter by when the change
 * was made (YYYY-MM-DD).
 */
export async function afterClosePortable(
  ctx: PortableQueryCtx,
  { societyId, from, to }: { societyId: string; from?: string; to?: string },
) {
  await requireFinancePermission(ctx, societyId, "financials:read");
  const rows = await ctx.db.query<ChangeRow>("ledgerChanges")
    .withIndex("by_society_after_close", (q) => q.eq("societyId", societyId).eq("afterClose", true))
    .collect();
  const inRange = rows.filter((row) => (!from || row.atISO.slice(0, 10) >= from) && (!to || row.atISO.slice(0, 10) <= to));
  return {
    total: inRange.length,
    rows: inRange.sort(newestFirst).slice(0, MAX_ROWS).map((row) => view(row, false)),
  };
}
