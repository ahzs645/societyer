/**
 * Reading the books change log (written by shared/functions/ledgerChangeLog.ts):
 * the history of one record, the recent changes, and the "changes after close"
 * report. Anyone who can read the books can read their history.
 */
import type { PortableDoc, PortableQueryCtx } from "../portable/ctx";
import { describeClosedContext, LEDGER_RECORD_TABLES, type ClosedContext } from "../ledgerChanges";
import { requireFinancePermission } from "./financeAccess";

type ChangeRow = PortableDoc & {
  recordTable: string;
  recordId: string;
  recordLabel?: string;
  subjectTable?: string;
  subjectId?: string;
  action: string;
  actorName: string;
  atISO: string;
  reason?: string;
  summary: string;
  ledgerDates?: string[];
  before?: string;
  after?: string;
  changedFields?: string[];
  closedContext?: ClosedContext[];
  afterClose?: boolean;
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
  return rows.sort(newestFirst).slice(0, MAX_ROWS).map((row) => view(row, true));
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
  return rows.map((row) => view(row, false));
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
