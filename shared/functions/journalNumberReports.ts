/**
 * PORTABLE FUNCTIONS: journal entry numbers for people (shared/journalNumbers.ts).
 *
 * - `statusPortable`: Books settings' line ("All entries are numbered, up to
 *   JE-004212" or "1,234 entries have no number yet").
 * - `gapsPortable`: the gaps report an auditor asks for, a window of the run
 *   at a time: the numbers missing from it with the recorded reason for each
 *   (a deletion in the books change log), and the entries that show a number
 *   outside the run (numbered before the run existed, or the same number as
 *   another entry).
 * - `findByNumberPortable`: go to an entry by its number, in this workspace only.
 * - `numbersPortable`: the numbers of a few entries, for the links that name them.
 * - the backfill steps (`countStep`, `writeStep`), run as a `number_entries`
 *   batch job (shared/functions/transactionJobs.ts): entries numbered before
 *   the run existed take the place their number names when it is free; then
 *   every entry with no number gets the next one, in order of entry date and
 *   then creation, after the highest number already given. Only the number
 *   fields are written, so balances and everything else stay as they were;
 *   a second run finds nothing to do.
 */
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { requireFinancePermission } from "./financeAccess";
import { unwrappedLedgerDb } from "./ledgerWriter";
import {
  createJournalNumberAllocator,
  entryWithLegacyNumber,
  entryWithSequence,
  highestJournalSequence,
  journalCounterRow,
  numberAssignmentPatch,
} from "./journalNumbering";
import { formatJournalNumber, journalNumberOf, missingNumbers, parseJournalNumber } from "../journalNumbers";

type EntryRow = PortableDoc & { societyId: string; entryNumber?: string; entrySequence?: number; date: string; memo?: string; status?: string; source?: string };
type GapRow = PortableDoc & { entrySequence?: number; recordId: string; recordLabel?: string; actorName: string; atISO: string; reason?: string; summary: string; ledgerDates?: string[] };

/** Numbers the gaps report covers at a time; each is at most one entry read. */
export const GAP_WINDOW = 1000;
/** Entries numbered outside the run listed at most (they exist only in workspaces numbered before the run). */
const OUTSIDE_LIMIT = 200;
/** Unnumbered entries counted at most for the status line. */
const UNNUMBERED_COUNT_LIMIT = 1000;
/** Backfill pages: hosted Convex reads a bounded page a step; the local runtimes read the whole range at once and sort it. */
export const NUMBER_JOB_PAGE = { count: 500, write: 200, local: 100_000 } as const;

const sequenceOf = (row: PortableDoc | null | undefined): number | null => {
  const value = row?.entrySequence;
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
};

async function highestOf(ctx: PortableQueryCtx, societyId: string) {
  const row = await journalCounterRow(ctx.db, societyId);
  const stored = typeof row?.journalNumberLast === "number" ? row.journalNumberLast : 0;
  return Math.max(stored, stored ? 0 : await highestJournalSequence(ctx.db, societyId));
}

async function outsideEntries(ctx: PortableQueryCtx, societyId: string, limit: number) {
  return ctx.db.query<EntryRow>("journalEntries")
    .withIndex("by_society_sequence", (q) => q.eq("societyId", societyId).eq("entrySequence", undefined).gt("entryNumber", ""))
    .filter((row) => sequenceOf(row) === null && Boolean(journalNumberOf(row)))
    .take(limit);
}

/* ------------------------------------------------------------ status */

export async function statusPortable(ctx: PortableQueryCtx, { societyId }: { societyId: string }) {
  await requireFinancePermission(ctx, societyId, "financials:read");
  const [highest, unnumbered, outside, job] = await Promise.all([
    highestOf(ctx, societyId),
    ctx.db.query<EntryRow>("journalEntries")
      .withIndex("by_society_sequence", (q) => q.eq("societyId", societyId).eq("entrySequence", undefined).eq("entryNumber", undefined))
      .take(UNNUMBERED_COUNT_LIMIT + 1),
    outsideEntries(ctx, societyId, OUTSIDE_LIMIT + 1),
    ctx.db.query<PortableDoc & { kind: string; status: string }>("transactionBatchJobs")
      .withIndex("by_society_status", (q) => q.eq("societyId", societyId).eq("status", "running"))
      .first(),
  ]);
  return {
    highest: highest > 0 ? formatJournalNumber(highest) : null,
    unnumbered: Math.min(unnumbered.length, UNNUMBERED_COUNT_LIMIT),
    unnumberedMore: unnumbered.length > UNNUMBERED_COUNT_LIMIT,
    outside: Math.min(outside.length, OUTSIDE_LIMIT),
    runningJob: job ? { _id: String(job._id), kind: job.kind } : null,
  };
}

/* ------------------------------------------------------------ gaps report */

export type JournalGapView = {
  sequence: number;
  entryNumber: string;
  explained: boolean;
  /** What the change log recorded: who deleted it, when, and what it was. */
  deletedByName: string | null;
  deletedAtISO: string | null;
  /** The deleted entry's description, without its number. */
  description: string | null;
  /** The deleted entry's date. */
  entryDate: string | null;
  reason: string | null;
};

export type JournalOutsideView = {
  entryId: string;
  entryNumber: string;
  date: string;
  memo: string;
  /** "duplicate": another entry shows or holds the same number; "outside": a number the run does not use. */
  kind: "duplicate" | "outside";
  sameAs: string | null;
};

export async function gapsPortable(ctx: PortableQueryCtx, { societyId, from }: { societyId: string; from?: number }) {
  await requireFinancePermission(ctx, societyId, "financials:read");
  const highest = await highestOf(ctx, societyId);
  const start = Math.max(1, Math.min(Number.isSafeInteger(from) ? Number(from) : 1, Math.max(1, highest)));
  const end = Math.min(highest, start + GAP_WINDOW - 1);
  const [entries, recorded, outside] = await Promise.all([
    highest > 0
      ? ctx.db.query<EntryRow>("journalEntries")
          .withIndex("by_society_sequence", (q) => q.eq("societyId", societyId).gte("entrySequence", start).lte("entrySequence", end))
          .filter((row) => { const sequence = sequenceOf(row); return sequence !== null && sequence >= start && sequence <= end; })
          .take(GAP_WINDOW + 1)
      : Promise.resolve([] as EntryRow[]),
    highest > 0
      ? ctx.db.query<GapRow>("ledgerChanges")
          .withIndex("by_society_entry_sequence", (q) => q.eq("societyId", societyId).gte("entrySequence", start).lte("entrySequence", end))
          .filter((row) => typeof row.entrySequence === "number" && row.entrySequence >= start && row.entrySequence <= end)
          .take(GAP_WINDOW)
      : Promise.resolve([] as GapRow[]),
    outsideEntries(ctx, societyId, OUTSIDE_LIMIT),
  ]);
  const present = new Set<number>();
  for (const row of entries) present.add(sequenceOf(row)!);
  const latestBySequence = new Map<number, GapRow>();
  for (const row of recorded) {
    const sequence = Number(row.entrySequence);
    const current = latestBySequence.get(sequence);
    if (!current || String(row.atISO) > String(current.atISO)) latestBySequence.set(sequence, row);
  }
  const missing: JournalGapView[] = highest > 0 ? missingNumbers(present, start, end).map((sequence) => {
    const row = latestBySequence.get(sequence);
    return {
      sequence,
      entryNumber: formatJournalNumber(sequence),
      explained: Boolean(row),
      deletedByName: row?.actorName ?? null,
      deletedAtISO: row?.atISO ?? null,
      description: row?.recordLabel ? row.recordLabel.replace(/^\S+\s+/, "") : null,
      entryDate: row?.ledgerDates?.[0] ?? null,
      reason: row?.reason ?? null,
    };
  }) : [];
  // Entries showing a number outside the run: the same number as another entry, or one the run does not use.
  const byNumber = new Map<string, number>();
  for (const row of outside) byNumber.set(journalNumberOf(row)!, (byNumber.get(journalNumberOf(row)!) ?? 0) + 1);
  const outsideViews: JournalOutsideView[] = [];
  for (const row of outside) {
    const number = journalNumberOf(row)!;
    const parsed = parseJournalNumber(number);
    const holder = parsed ? await entryWithSequence(ctx.db, societyId, parsed) : null;
    const duplicate = Boolean(holder) || (byNumber.get(number) ?? 0) > 1;
    outsideViews.push({
      entryId: String(row._id),
      entryNumber: number,
      date: String(row.date ?? ""),
      memo: String(row.memo ?? "").trim() || "Journal entry",
      kind: duplicate ? "duplicate" : "outside",
      sameAs: holder ? journalNumberOf(holder) : duplicate ? number : null,
    });
  }
  outsideViews.sort((a, b) => a.entryNumber.localeCompare(b.entryNumber) || a.date.localeCompare(b.date));
  return {
    highest: highest > 0 ? formatJournalNumber(highest) : null,
    from: highest > 0 ? formatJournalNumber(start) : null,
    to: highest > 0 ? formatJournalNumber(end) : null,
    numbered: present.size,
    missing,
    outside: outsideViews,
    outsideMore: outside.length >= OUTSIDE_LIMIT,
    previousFrom: start > 1 ? Math.max(1, start - GAP_WINDOW) : null,
    nextFrom: end < highest ? end + 1 : null,
  };
}

/* ------------------------------------------------------------ lookups */

/** The entry with this number ("JE-000123", "JE-123", "#123", "123", or a number from before the run), or null. */
export async function findByNumberPortable(ctx: PortableQueryCtx, { societyId, number }: { societyId: string; number: string }) {
  await requireFinancePermission(ctx, societyId, "financials:read");
  const text = String(number ?? "").trim().slice(0, 40);
  if (!text) return null;
  const sequence = parseJournalNumber(text, { allowBareDigits: true });
  let entry = sequence ? await entryWithSequence(ctx.db, societyId, sequence) : null;
  if (!entry) entry = await entryWithLegacyNumber(ctx.db, societyId, text) ?? (text.toUpperCase() !== text ? await entryWithLegacyNumber(ctx.db, societyId, text.toUpperCase()) : null);
  if (!entry || String(entry.societyId) !== societyId) return null;
  return { entryId: String(entry._id), entryNumber: journalNumberOf(entry), date: String(entry.date ?? ""), memo: String(entry.memo ?? "") };
}

/** The numbers of up to 100 of this workspace's entries; entries it can't find, or with no number yet, are left out. */
export async function numbersPortable(ctx: PortableQueryCtx, { societyId, ids }: { societyId: string; ids: string[] }) {
  await requireFinancePermission(ctx, societyId, "financials:read");
  const out: Array<{ entryId: string; entryNumber: string }> = [];
  for (const id of [...new Set((ids ?? []).map(String))].slice(0, 100)) {
    const entry = await ctx.db.get<EntryRow>(id, "journalEntries");
    const number = journalNumberOf(entry);
    if (entry && String(entry.societyId) === societyId && number) out.push({ entryId: String(entry._id), entryNumber: number });
  }
  return out;
}

/* ------------------------------------------------------------ backfill steps */

type JobLike = { societyId: string; driver: "server" | "client"; cursor?: string; total: number; scanned: number; processed: number; changed: number; skippedLocked: number };
type StepPatch = { phase?: "count" | "write"; status?: "done"; cursor?: string; total?: number; scanned?: number; processed?: number; changed?: number; skippedLocked?: number };

const byDateThenCreation = (a: EntryRow, b: EntryRow) =>
  String(a.date ?? "").localeCompare(String(b.date ?? ""))
  || Number(a._creationTime ?? 0) - Number(b._creationTime ?? 0)
  || String(a._id).localeCompare(String(b._id));

/**
 * Pass 1: entries numbered before the run existed ("JE-1001") take the place
 * their number names when nothing holds it (the counter moves past it); the
 * rest keep their number outside the run and are listed in the gaps report.
 * Counts the entries with no number, for the progress line.
 */
export async function countStep(ctx: PortableMutationCtx, job: JobLike): Promise<StepPatch> {
  const page = await ctx.db.query<EntryRow>("journalEntries")
    .withIndex("by_society", (q) => q.eq("societyId", job.societyId))
    .paginate({ numItems: job.driver === "client" ? NUMBER_JOB_PAGE.local : NUMBER_JOB_PAGE.count, cursor: job.cursor ?? null });
  const allocator = createJournalNumberAllocator(unwrappedLedgerDb(ctx.db));
  let unnumbered = 0;
  let claimed = 0;
  let outside = 0;
  let highestClaimed = 0;
  for (const entry of page.page) {
    if (sequenceOf(entry) !== null) continue;
    const number = journalNumberOf(entry);
    if (!number) {
      unnumbered += 1;
      continue;
    }
    const sequence = parseJournalNumber(number);
    if (sequence && !(await entryWithSequence(ctx.db, job.societyId, sequence))) {
      await ctx.db.patch(String(entry._id), numberAssignmentPatch({ entrySequence: sequence }));
      claimed += 1;
      highestClaimed = Math.max(highestClaimed, sequence);
    } else {
      outside += 1;
    }
  }
  if (highestClaimed) await allocator.atLeast(job.societyId, highestClaimed);
  const progress = { total: job.total + unnumbered, scanned: job.scanned + page.page.length, changed: job.changed + claimed, skippedLocked: job.skippedLocked + outside };
  if (!page.isDone) return { ...progress, cursor: page.continueCursor };
  if (progress.total === 0) return { ...progress, cursor: undefined, status: "done" };
  return { ...progress, cursor: undefined, phase: "write" };
}

/** Pass 2: every entry with no number gets the next one, in order of entry date and then creation. */
export async function writeStep(ctx: PortableMutationCtx, job: JobLike): Promise<StepPatch> {
  const page = await ctx.db.query<EntryRow>("journalEntries")
    .withIndex("by_society_date", (q) => q.eq("societyId", job.societyId))
    .paginate({ numItems: job.driver === "client" ? NUMBER_JOB_PAGE.local : NUMBER_JOB_PAGE.write, cursor: job.cursor ?? null });
  const allocator = createJournalNumberAllocator(unwrappedLedgerDb(ctx.db));
  // Hosted Convex pages in index order (date, then creation); the local runtimes read it all in one page, sorted here.
  const unnumbered = page.page.filter((entry) => !journalNumberOf(entry) && sequenceOf(entry) === null).sort(byDateThenCreation);
  for (const entry of unnumbered) {
    const sequence = await allocator.next(job.societyId);
    await ctx.db.patch(String(entry._id), numberAssignmentPatch({ entryNumber: formatJournalNumber(sequence), entrySequence: sequence }));
  }
  const progress = { processed: job.processed + unnumbered.length, changed: job.changed + unnumbered.length };
  return page.isDone ? { ...progress, cursor: undefined, status: "done" } : { ...progress, cursor: page.continueCursor };
}
