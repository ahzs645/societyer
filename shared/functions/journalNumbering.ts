/**
 * Journal entry numbers in the ledger writer (shared/journalNumbers.ts says
 * what the numbers are; this file is how they are given and kept).
 *
 * `withJournalNumbers` wraps the ledger writer's database (it is applied in
 * one place, at the end of `ledgerAwareDb` in ledgerWriter.ts), so every
 * mutation that writes a journal entry, in either runtime, goes through it:
 *
 * - insert: the entry gets the next number of its workspace's run. Any number
 *   a caller put on the document is dropped; numbers come only from here.
 * - patch / replace: a number never changes. Setting, changing or removing
 *   one is refused, except for the backfill giving an entry that has none its
 *   number (`numberAssignmentPatch`). A replace that leaves the number out
 *   keeps it.
 * - delete: an entry that had a number leaves a gap; who deleted it, when and
 *   what it was are recorded in the books change log (`ledgerChanges`, with
 *   `entrySequence`), which the gaps report reads.
 *
 * The counter is `financeRevisions.journalNumberLast`: that row is read and
 * written by every journal write already (the change counters), so on hosted
 * Convex numbering adds no second document for concurrent postings to
 * contend on. Two mutations numbering at once both read that row, so one of
 * them is retried by Convex and cannot take the same number. The local
 * runtimes run one mutation at a time (LocalStoreDb.transaction queues them).
 * A mutation that inserts many entries (an import, year-end, a rule run, a
 * pay run) takes consecutive numbers from the counter it read once; its
 * patches to the row land in the transaction's own copy, which commits once,
 * so the whole block is a single counter write.
 *
 * Where the counter is missing (a workspace copied from another deployment,
 * whose change counters are not copied) it starts after the highest number
 * already present, and a number already present is never given again.
 */
import type { PortableCapabilities } from "../portable/capabilities";
import type { PortableDbWriter, PortableDoc, PortablePrincipal, PortableQueryCtx, TableName } from "../portable/ctx";
import { formatJournalNumber, journalNumberOf, parseJournalNumber } from "../journalNumbers";
import { resolvePrincipalUser } from "./access";

/** Who is writing, for the change-log row of a deleted entry (optional: automation writes without one). */
export type LedgerWriterContext = { principal?: PortablePrincipal; capabilities?: PortableCapabilities };

type EntryRow = PortableDoc & { societyId?: string; entryNumber?: string; entrySequence?: number; date?: string; memo?: string; status?: string; source?: string };
type CounterRow = PortableDoc & { societyId: string; journalNumberLast?: number };
type Reader = { query: PortableDbWriter["query"] };

const NUMBER_FIELDS = ["entryNumber", "entrySequence"] as const;
const ASSIGNMENT = Symbol("journalNumberAssignment");

export const NUMBER_CHANGE_REFUSED = "A journal entry's number can't be set or changed: the books give each entry its number when it is created, and it stays with the entry for good.";

/**
 * The patch that gives an entry with no number its number (the backfill), or
 * an entry numbered before this existed its place in the run. The writer
 * refuses any other number change.
 */
export function numberAssignmentPatch(fields: { entryNumber?: string; entrySequence: number }): Record<string, unknown> {
  const patch: Record<string, unknown> = { ...fields };
  Object.defineProperty(patch, ASSIGNMENT, { value: true, enumerable: false });
  return patch;
}

const isAssignment = (patch: Record<string, unknown>) => (patch as Record<symbol, unknown>)[ASSIGNMENT] === true;

/* ------------------------------------------------------------ reading the run */

const sequenceOf = (row: PortableDoc | null | undefined): number | null => {
  const value = row?.entrySequence;
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
};

/** An entry of the workspace holding this place in the run, if any. */
export async function entryWithSequence(db: Reader, societyId: string, sequence: number): Promise<EntryRow | null> {
  return db.query<EntryRow>("journalEntries").withIndex("by_society_sequence", (q) => q.eq("societyId", societyId).eq("entrySequence", sequence)).first();
}

/** An entry showing this number outside the run (numbered before the run existed), if any. */
export async function entryWithLegacyNumber(db: Reader, societyId: string, entryNumber: string): Promise<EntryRow | null> {
  return db.query<EntryRow>("journalEntries")
    .withIndex("by_society_sequence", (q) => q.eq("societyId", societyId).eq("entrySequence", undefined).eq("entryNumber", entryNumber))
    .first();
}

async function anyAtOrAbove(db: Reader, societyId: string, sequence: number): Promise<boolean> {
  // The type check also keeps entries with no place in the run out on the
  // local runtimes, whose range comparison is not Convex's type order.
  const row = await db.query<EntryRow>("journalEntries")
    .withIndex("by_society_sequence", (q) => q.eq("societyId", societyId).gte("entrySequence", sequence))
    .filter((entry) => (sequenceOf(entry) ?? 0) >= sequence)
    .first();
  return row !== null;
}

/**
 * The highest place in the run any entry of the workspace holds (0 for none).
 * The newest entry is tried first (on hosted Convex the index gives the
 * highest at once); otherwise a search by halves, a few index reads.
 */
export async function highestJournalSequence(db: Reader, societyId: string): Promise<number> {
  const newest = await db.query<EntryRow>("journalEntries")
    .withIndex("by_society_sequence", (q) => q.eq("societyId", societyId).gte("entrySequence", 1))
    .filter((entry) => sequenceOf(entry) !== null)
    .order("desc")
    .first();
  let low = sequenceOf(newest) ?? 0;
  if (low === 0 && !(await anyAtOrAbove(db, societyId, 1))) return 0;
  if (low === 0) low = 1;
  if (!(await anyAtOrAbove(db, societyId, low + 1))) return low;
  let high = low + 1;
  while (await anyAtOrAbove(db, societyId, high * 2)) {
    high *= 2;
    if (high > Number.MAX_SAFE_INTEGER / 4) throw new Error("Journal entry numbers are out of range.");
  }
  // anyAtOrAbove(high) holds; anyAtOrAbove(high * 2) does not.
  let lowOk = high;
  let highNot = high * 2;
  while (highNot - lowOk > 1) {
    const middle = Math.floor((lowOk + highNot) / 2);
    if (await anyAtOrAbove(db, societyId, middle)) lowOk = middle;
    else highNot = middle;
  }
  return lowOk;
}

/** The workspace's counter row (the change counters), if it exists. */
export async function journalCounterRow(db: Reader, societyId: string): Promise<CounterRow | null> {
  return db.query<CounterRow>("financeRevisions").withIndex("by_society", (q) => q.eq("societyId", societyId)).first();
}

/**
 * Number allocation for one mutation: reads the counter once per workspace,
 * hands out consecutive numbers, and keeps the counter row in step.
 */
export function createJournalNumberAllocator(base: PortableDbWriter) {
  const counters = new Map<string, { rowId: string | null; last: number }>();

  const load = async (societyId: string) => {
    const cached = counters.get(societyId);
    if (cached) return cached;
    const row = await journalCounterRow(base, societyId);
    const stored = typeof row?.journalNumberLast === "number" ? row.journalNumberLast : null;
    const state = { rowId: row ? String(row._id) : null, last: stored ?? (await highestJournalSequence(base, societyId)) };
    counters.set(societyId, state);
    return state;
  };

  /** Whether a number is free: no entry holds its place, and none shows it from before the run. */
  const free = async (societyId: string, sequence: number) =>
    !(await entryWithSequence(base, societyId, sequence)) && !(await entryWithLegacyNumber(base, societyId, formatJournalNumber(sequence)));

  const write = async (societyId: string, state: { rowId: string | null; last: number }) => {
    if (state.rowId) {
      await base.patch(state.rowId, { journalNumberLast: state.last });
      return;
    }
    state.rowId = await base.insert("financeRevisions", {
      societyId,
      ledgerRevision: 0,
      transactionRevision: 0,
      structureRevision: 0,
      ledgerChanges: [],
      transactionChanges: [],
      journalNumberLast: state.last,
      updatedAtISO: new Date().toISOString(),
    });
  };

  return {
    /** The next free number of the workspace's run, recorded on the counter. */
    async next(societyId: string): Promise<number> {
      const state = await load(societyId);
      let candidate = state.last + 1;
      if (!(await free(societyId, candidate))) {
        // The counter is behind what is stored (entries copied in): continue after the highest.
        candidate = Math.max(candidate, (await highestJournalSequence(base, societyId)) + 1);
        while (!(await free(societyId, candidate))) candidate += 1;
      }
      state.last = candidate;
      await write(societyId, state);
      return candidate;
    },
    /** Move the counter to at least `sequence` (the backfill, after claiming older numbers). */
    async atLeast(societyId: string, sequence: number) {
      const state = await load(societyId);
      if (sequence <= state.last) return;
      state.last = sequence;
      await write(societyId, state);
    },
    async last(societyId: string) {
      return (await load(societyId)).last;
    },
    forget() {
      counters.clear();
    },
  };
}

/* ------------------------------------------------------------ the writer layer */

const withoutNumbers = (doc: Record<string, any>) => {
  const { entryNumber: _number, entrySequence: _sequence, ...rest } = doc;
  void _number;
  void _sequence;
  return rest;
};

/** Refuse a patch that would set, change or remove an entry's number (other than an assignment). */
export function checkNumberPatch(old: EntryRow, patch: Record<string, unknown>) {
  const touched = NUMBER_FIELDS.filter((field) => field in patch);
  if (!touched.length) return;
  const unchanged = touched.every((field) => patch[field] === old[field]);
  if (unchanged) return;
  if (isAssignment(patch)) {
    const sequence = patch.entrySequence;
    if (typeof sequence !== "number" || !Number.isSafeInteger(sequence) || sequence < 1) throw new Error(NUMBER_CHANGE_REFUSED);
    const fresh = !journalNumberOf(old) && sequenceOf(old) === null && patch.entryNumber === formatJournalNumber(sequence);
    // An entry numbered before the run existed takes the place its own number names.
    const claim = !("entryNumber" in patch) && sequenceOf(old) === null && parseJournalNumber(journalNumberOf(old)) === sequence;
    if (fresh || claim) return;
  }
  throw new Error(NUMBER_CHANGE_REFUSED);
}

export function withJournalNumbers<D extends PortableDbWriter>(inner: D, base: PortableDbWriter, context?: LedgerWriterContext): D {
  const allocator = createJournalNumberAllocator(base);
  const actors = new Map<string, Promise<{ id?: string; name: string }>>();

  const entryOf = (id: string) => base.get<EntryRow>(id, "journalEntries" as TableName);

  const actorFor = (societyId: string) => {
    let pending = actors.get(societyId);
    if (!pending) {
      pending = (async () => {
        const principal = context?.principal;
        if (!principal) return { name: "Automation" };
        if (principal.kind === "service") return { ...(principal.actorUserId ? { id: principal.actorUserId } : {}), name: `Automation (${principal.subject})` };
        try {
          const reader: PortableQueryCtx = {
            db: base,
            capabilities: context?.capabilities as PortableCapabilities,
            principal,
            runQuery: async () => { throw new Error("Nested queries are not available here."); },
          };
          const user = await resolvePrincipalUser(reader, societyId);
          if (!user || String(user._id).startsWith("local-workspace-owner:")) return { name: user ? "Workspace owner" : "System" };
          return { id: String(user._id), name: String(user.displayName ?? user.name ?? user.email ?? "Workspace member") };
        } catch {
          return { name: "System" };
        }
      })();
      actors.set(societyId, pending);
    }
    return pending;
  };

  /** The books change-log row for a numbered entry that was deleted: the gap it leaves, explained. */
  const recordGap = async (entry: EntryRow) => {
    const number = journalNumberOf(entry);
    const societyId = String(entry.societyId ?? "");
    if (!number || !societyId) return;
    const who = await actorFor(societyId);
    const memo = String(entry.memo ?? "").trim() || "Journal entry";
    const status = String(entry.status ?? "");
    const what = status === "draft" ? "draft" : status === "void" ? "voided entry" : "entry";
    await base.insert("ledgerChanges", {
      societyId,
      recordTable: "journalEntries",
      recordId: String(entry._id),
      recordLabel: `${number} ${memo}`.slice(0, 200),
      action: "deleted",
      ...(who.id ? { actorUserId: who.id } : {}),
      actorName: who.name,
      atISO: new Date().toISOString(),
      reason: `The ${what} was deleted, so its number is not used again.`,
      summary: `Deleted journal entry ${number} ${memo}`.slice(0, 500),
      ledgerDates: typeof entry.date === "string" ? [entry.date] : [],
      before: JSON.stringify({ entryNumber: number, date: entry.date, memo: entry.memo, status: entry.status, source: entry.source }).slice(0, 4000),
      afterClose: false,
      ...(sequenceOf(entry) !== null ? { entrySequence: sequenceOf(entry) } : {}),
    });
  };

  const layer = {
    async insert(table: TableName, doc: Record<string, any>) {
      if (table !== "journalEntries" || typeof doc.societyId !== "string" || !doc.societyId) return inner.insert(table, doc);
      const sequence = await allocator.next(doc.societyId);
      return inner.insert(table, { ...withoutNumbers(doc), entryNumber: formatJournalNumber(sequence), entrySequence: sequence });
    },
    async patch(id: string, patch: Record<string, any>) {
      if (NUMBER_FIELDS.some((field) => field in patch)) {
        const old = await entryOf(id);
        if (old) checkNumberPatch(old, patch);
      }
      return inner.patch(id, patch);
    },
    async replace(id: string, doc: Record<string, any>) {
      const old = await entryOf(id);
      if (!old) return inner.replace(id, doc);
      const kept: Record<string, any> = { ...doc };
      for (const field of NUMBER_FIELDS) {
        if (old[field] === undefined) {
          if (kept[field] !== undefined) throw new Error(NUMBER_CHANGE_REFUSED);
        } else if (kept[field] === undefined) kept[field] = old[field];
        else if (kept[field] !== old[field]) throw new Error(NUMBER_CHANGE_REFUSED);
      }
      return inner.replace(id, kept);
    },
    async delete(id: string) {
      const old = await entryOf(id);
      await inner.delete(id);
      if (old) await recordGap(old);
    },
    invalidateLedgerCaches() {
      allocator.forget();
      actors.clear();
      const maybe = inner as Partial<{ invalidateLedgerCaches(): void }>;
      if (typeof maybe.invalidateLedgerCaches === "function") maybe.invalidateLedgerCaches();
    },
  };

  return new Proxy(inner, {
    get(target, property, receiver) {
      if (Object.prototype.hasOwnProperty.call(layer, property)) return (layer as Record<PropertyKey, unknown>)[property];
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
