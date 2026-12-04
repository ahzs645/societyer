/**
 * Pure helpers for the books change log (shared/functions/ledgerChangeLog.ts):
 * snapshots of ledger records, which fields changed, and whether a change
 * touched a period that was already closed, locked or reported.
 */

export const LEDGER_RECORD_TABLES = [
  "journalEntries",
  "financialTransactions",
  "financialAccounts",
  "accountingFiscalPeriods",
  "booksSettings",
  "adjustingEntries",
  "yearEndCloses",
  "booksImports",
] as const;
export type LedgerRecordTable = (typeof LEDGER_RECORD_TABLES)[number];

export const LEDGER_CHANGE_ACTIONS = [
  "created",
  "edited",
  "posted",
  "voided",
  "reversed",
  "restored",
  "categorized",
  "split",
  "closed",
  "reopened",
  "locked",
  "unlocked",
  "proposed",
  "approved",
  "rejected",
  "withdrawn",
  "archived",
  "deleted",
] as const;
export type LedgerChangeAction = (typeof LEDGER_CHANGE_ACTIONS)[number];

export const ACTION_LABELS: Readonly<Record<LedgerChangeAction, string>> = {
  created: "Created",
  edited: "Edited",
  posted: "Posted",
  voided: "Voided",
  reversed: "Reversed",
  restored: "Restored",
  categorized: "Categorized",
  split: "Split",
  closed: "Period closed",
  reopened: "Period reopened",
  locked: "Books locked",
  unlocked: "Books unlocked",
  proposed: "Proposed",
  approved: "Approved",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
  archived: "Archived",
  deleted: "Deleted",
};

export type ClosedContextKind = "closed-period" | "books-lock" | "reported" | "reopened-period";
export type ClosedContext = { kind: ClosedContextKind; label: string; endDate: string };

export type PeriodLike = { _id?: string; periodLabel?: string; startDate: string; endDate: string; status?: string };
export type ReportedYear = { label: string; startDate: string; endDate: string };

/** Fields never kept in a snapshot: provider payloads and bookkeeping timestamps. */
const DROPPED_FIELDS = new Set(["rawJson", "_creationTime", "createdAtISO", "updatedAtISO", "societyId", "cashMappingReview"]);
export const SNAPSHOT_LIMIT = 16_000;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function clean(value: unknown, depth = 0): Json | undefined {
  if (value === undefined || typeof value === "function") return undefined;
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") return value;
  if (depth > 4) return null;
  if (Array.isArray(value)) return value.map((item) => clean(item, depth + 1) ?? null);
  if (typeof value === "object") {
    const out: { [key: string]: Json } = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (DROPPED_FIELDS.has(key)) continue;
      const cleaned = clean(item, depth + 1);
      if (cleaned !== undefined) out[key] = cleaned;
    }
    return out;
  }
  return String(value);
}

/** A record as stored for the log: no raw payloads, keys in a stable order. */
export function snapshotOf(value: unknown): Record<string, Json> | null {
  const cleaned = clean(value);
  if (!cleaned || typeof cleaned !== "object" || Array.isArray(cleaned)) return null;
  return Object.fromEntries(Object.entries(cleaned).sort(([a], [b]) => a.localeCompare(b)));
}

/** A journal entry with its lines in line order. */
export function journalSnapshot(entry: Record<string, unknown> | null | undefined, lines: ReadonlyArray<Record<string, unknown>>): Record<string, Json> | null {
  if (!entry) return null;
  const ordered = [...lines]
    .sort((a, b) => Number(a.lineOrder ?? 0) - Number(b.lineOrder ?? 0))
    .map((line) => {
      const { journalEntryId: _entry, _id: _line, lineOrder: _order, ...rest } = line;
      return rest;
    });
  return snapshotOf({ ...entry, lines: ordered });
}

/** JSON for storage, cut to SNAPSHOT_LIMIT characters with a marker when it doesn't fit. */
export function serializeSnapshot(snapshot: unknown): string | undefined {
  if (snapshot === null || snapshot === undefined) return undefined;
  const text = JSON.stringify(snapshot);
  if (text.length <= SNAPSHOT_LIMIT) return text;
  return JSON.stringify({ truncated: true, preview: text.slice(0, SNAPSHOT_LIMIT - 64) });
}

/** Top-level fields whose values differ between two snapshots. */
export function changedFields(before: Record<string, unknown> | null | undefined, after: Record<string, unknown> | null | undefined): string[] {
  if (!before || !after) return [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys]
    .filter((key) => key !== "_id" && JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null))
    .sort();
}

const isDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value);

/** Distinct ledger dates (YYYY-MM-DD), oldest first. */
export function ledgerDatesOf(dates: ReadonlyArray<string | null | undefined>): string[] {
  return [...new Set(dates.filter(isDate).map((date) => date.slice(0, 10)))].sort();
}

/**
 * What was already closed, locked or reported for any of `dates`:
 * - a fiscal period that is closed or archived,
 * - a period that was closed before and has since been reopened,
 * - the books close date (the hard lock) on or after the date,
 * - a fiscal year whose statements were approved or presented (reported).
 */
export function closedContextFor(
  dates: readonly string[],
  context: { periods: readonly PeriodLike[]; everClosedPeriodIds?: ReadonlySet<string>; closeDate?: string | null; reported?: readonly ReportedYear[] },
): ClosedContext[] {
  const out: ClosedContext[] = [];
  const seen = new Set<string>();
  const push = (item: ClosedContext) => {
    const key = `${item.kind}:${item.label}:${item.endDate}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(item);
  };
  for (const date of dates) {
    for (const period of context.periods) {
      if (period.startDate > date || period.endDate < date) continue;
      const label = period.periodLabel || `${period.startDate} to ${period.endDate}`;
      if (period.status && period.status !== "open") push({ kind: "closed-period", label, endDate: period.endDate });
      else if (period._id && context.everClosedPeriodIds?.has(String(period._id))) push({ kind: "reopened-period", label, endDate: period.endDate });
    }
    if (context.closeDate && date <= context.closeDate) push({ kind: "books-lock", label: `Books locked through ${context.closeDate}`, endDate: context.closeDate });
    for (const year of context.reported ?? []) {
      if (year.startDate <= date && year.endDate >= date) push({ kind: "reported", label: year.label, endDate: year.endDate });
    }
  }
  return out;
}

/** The fiscal year a statement row covers: the twelve months ending on `periodEnd`. */
export function fiscalYearRange(periodEnd: string): { startDate: string; endDate: string } {
  const [year, month, day] = periodEnd.slice(0, 10).split("-").map(Number);
  const end = new Date(Date.UTC(year, month - 1, day));
  const start = new Date(Date.UTC(year - 1, month - 1, day + 1));
  // Feb 29 year ends and month-end overflow land on the day after the prior year end.
  if (start.getTime() > end.getTime()) start.setUTCFullYear(start.getUTCFullYear() - 1);
  return { startDate: start.toISOString().slice(0, 10), endDate: end.toISOString().slice(0, 10) };
}

/** One plain sentence about a closed context, for the report and the history panel. */
export function describeClosedContext(item: ClosedContext): string {
  if (item.kind === "closed-period") return `${item.label} was closed`;
  if (item.kind === "reopened-period") return `${item.label} had been closed and reopened`;
  if (item.kind === "books-lock") return item.label;
  return `${item.label} was already reported`;
}
