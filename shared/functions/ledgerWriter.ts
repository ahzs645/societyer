/**
 * The one ledger writer.
 *
 * Every portable mutation's `ctx.db` is wrapped by `ledgerAwareDb` (in
 * convex/lib/portable.ts and shared/portable/define.ts), so each insert,
 * change and delete of a journal line or entry, wherever it is written
 * (journal entries, bank-line postings, bills, invoices, payroll, imports,
 * year-end closing, account merges, rule runs, undo), goes through here in
 * the same transaction:
 *
 * - each line gets its entry's date, status and basis (`entryDate`,
 *   `entryStatus`, `entryBasis`, shared/ledgerRollup.ts), and when an entry's
 *   date, status, basis or source changes its lines are stamped again;
 * - once a workspace's stored balances exist (a `ledgerRollupStates` row),
 *   each change is applied to its `ledgerBalances` row as a signed amount.
 *   A line counts in the balances when it carries the build's
 *   `rollupGeneration`; a rebuild (shared/functions/ledgerRollup.ts) counts
 *   the lines it has not seen and leaves the ones written meanwhile;
 * - the workspace's change counters (`financeRevisions`) move, with the
 *   entries and bank lines changed, so open screens can refresh just those
 *   (src/features/financials/reports/financeSnapshotStore.ts);
 * - the documents an entry (`sourceDocumentIds`) or a line (`documentIds`)
 *   cites are kept as `financeDocumentCitations` rows, added and removed with
 *   the entry or line, so the finance document grant can find them by index
 *   (shared/functions/financeCitations.ts);
 * - each new entry gets the next number of its workspace's run, a number
 *   never changes, and a deleted entry's number is recorded as a gap
 *   (shared/functions/journalNumbering.ts, applied around this writer).
 *
 * Caches live for one mutation. A nested mutation gets its own writer, so the
 * outer one drops its caches after a nested call (`invalidateLedgerCaches`).
 */
import type { PortableDoc, PortableDbWriter, PortableGetOptions, TableName } from "../portable/ctx";
import {
  ZERO_AMOUNTS,
  addAmounts,
  amountsOf,
  contributionOf,
  isZeroAmounts,
  keyString,
  sameAmounts,
  sameStamp,
  scaledAmounts,
  stampFields,
  stampOf,
  storedStampOf,
  type BalanceAmounts,
  type BalanceKey,
  type LineStamp,
} from "../ledgerRollup";
import { citedIds, syncCitations, type CitingRecordTable } from "./financeCitations";
import { cashFlowTracker } from "./ledgerCashWriter";
import { withJournalNumbers, type LedgerWriterContext } from "./journalNumbering";

/** Ids of entries or bank lines kept per recorded change, and changes kept per workspace. */
const CHANGE_ID_LIMIT = 100;
const CHANGES_KEPT = 20;

/** Tables whose rows change the books snapshot only as a whole (names and structure). */
const STRUCTURE_TABLES = new Set(["financialAccounts", "accountingCounterparties", "budgets", "fundRestrictions"]);

export type RollupStateRow = PortableDoc & { societyId: string; generation: number; phase: string };
type BalanceRowDoc = PortableDoc & BalanceKey & BalanceAmounts & { societyId: string; generation: number };
type RevisionChange = { revision: number; ids: string[]; all?: boolean };
type RevisionRow = PortableDoc & {
  societyId: string;
  ledgerRevision: number;
  transactionRevision: number;
  structureRevision: number;
  ledgerChanges?: RevisionChange[];
  transactionChanges?: RevisionChange[];
};

export type LedgerAwareDb = PortableDbWriter & {
  /** The database without the writer, for the roll-up build itself. */
  withoutLedgerRollup(): PortableDbWriter;
  /** Forget cached rows (after a nested mutation wrote through its own writer). */
  invalidateLedgerCaches(): void;
};

/** The underlying database of a wrapped one (or the one given). */
export function unwrappedLedgerDb(db: PortableDbWriter): PortableDbWriter {
  const maybe = db as Partial<LedgerAwareDb>;
  return typeof maybe.withoutLedgerRollup === "function" ? maybe.withoutLedgerRollup() : db;
}

export function invalidateLedgerCaches(db: unknown) {
  const maybe = db as Partial<LedgerAwareDb>;
  if (typeof maybe.invalidateLedgerCaches === "function") maybe.invalidateLedgerCaches();
}

/** The state row of a workspace's stored balances, if they were ever built. */
export async function rollupStateRow(db: PortableDbWriter | { query: PortableDbWriter["query"] }, societyId: string): Promise<RollupStateRow | null> {
  return db.query<RollupStateRow>("ledgerRollupStates").withIndex("by_society", (q) => q.eq("societyId", societyId)).first();
}

/** The generation whose balances the writer keeps, or null (never built: lines are only stamped). */
export function liveGeneration(state: RollupStateRow | null): number | null {
  return state && typeof state.generation === "number" && state.phase !== "none" ? state.generation : null;
}

/** Apply one signed change to a balance row (insert, or add to it). */
export async function applyBalanceDelta(db: PortableDbWriter, cache: Map<string, BalanceRowDoc | null> | null, societyId: string, generation: number, key: BalanceKey, delta: BalanceAmounts, nowISO: string) {
  if (isZeroAmounts(delta)) return;
  const id = `${societyId}\u0001${generation}\u0001${keyString(key)}`;
  let row = cache?.get(id);
  if (row === undefined) {
    row = await db
      .query<BalanceRowDoc>("ledgerBalances")
      .withIndex("by_key", (q) => q.eq("societyId", societyId).eq("generation", generation).eq("accountId", key.accountId).eq("month", key.month).eq("basis", key.basis).eq("status", key.status).eq("fundKey", key.fundKey).eq("programKey", key.programKey))
      .first();
  }
  if (row) {
    const next = addAmounts(amountsOf(row), delta);
    await db.patch(String(row._id), { ...next, updatedAtISO: nowISO });
    cache?.set(id, { ...row, ...next });
    return;
  }
  const doc = { societyId, generation, ...key, ...addAmounts(ZERO_AMOUNTS, delta), updatedAtISO: nowISO };
  const newId = await db.insert("ledgerBalances", doc);
  cache?.set(id, { ...doc, _id: newId } as BalanceRowDoc);
}

export function ledgerAwareDb<D extends PortableDbWriter>(base: D, context?: LedgerWriterContext): D & LedgerAwareDb {
  const entryCache = new Map<string, PortableDoc | null>();
  const stateCache = new Map<string, Promise<RollupStateRow | null>>();
  const balanceCache = new Map<string, BalanceRowDoc | null>();
  const revisionCache = new Map<string, RevisionRow>();
  const nowISO = () => new Date().toISOString();

  const entryFor = async (entryId: string): Promise<PortableDoc | null> => {
    if (entryCache.has(entryId)) return entryCache.get(entryId) ?? null;
    const entry = await base.get(entryId, "journalEntries");
    entryCache.set(entryId, entry);
    return entry;
  };
  const stateFor = (societyId: string) => {
    let pending = stateCache.get(societyId);
    if (!pending) {
      pending = rollupStateRow(base, societyId);
      stateCache.set(societyId, pending);
    }
    return pending;
  };
  const generationFor = async (societyId: string) => liveGeneration(await stateFor(societyId));
  // Stored cash movements: each entry before and after a change (shared/functions/ledgerCashWriter.ts).
  const cash = cashFlowTracker(base, { stateFor, entryFor });
  const apply = (societyId: string, generation: number, key: BalanceKey, delta: BalanceAmounts) =>
    applyBalanceDelta(base, balanceCache, societyId, generation, key, delta, nowISO());

  /* ------------------------------------------------ document citations */

  /** Keep an entry's or line's citation rows in step with the documents it cites (no reads when nothing cites or changed). */
  const cite = async (recordTable: CitingRecordTable, recordId: string, societyId: string, before: unknown, after: unknown) => {
    const was = citedIds(before), now = citedIds(after);
    if (!was.length && !now.length) return;
    if (was.length === now.length && was.every((id) => now.includes(id))) return;
    await syncCitations(base, { societyId, recordTable, recordId, before: was, after: now });
  };

  /* ------------------------------------------------ change counters */

  const touch = async (societyId: string, kind: "ledger" | "transaction" | "structure", ids: readonly string[]) => {
    if (!societyId) return;
    let row: RevisionRow | null | undefined = revisionCache.get(societyId);
    if (!row) row = await base.query<RevisionRow>("financeRevisions").withIndex("by_society", (q) => q.eq("societyId", societyId)).first();
    const current: RevisionRow = row ?? ({ _id: "", societyId, ledgerRevision: 0, transactionRevision: 0, structureRevision: 0, ledgerChanges: [], transactionChanges: [] } as RevisionRow);
    // One mutation moves each counter once; later writes in it add their ids to that change.
    const bumped = (revisionKey: "ledgerRevision" | "transactionRevision" | "structureRevision", changesKey?: "ledgerChanges" | "transactionChanges") => {
      const previousRevision = Number(current[revisionKey] ?? 0);
      const mark = `__bumped_${revisionKey}`;
      const already = (current as Record<string, unknown>)[mark] === true;
      const revision = already ? previousRevision : previousRevision + 1;
      const patch: Record<string, unknown> = { [revisionKey]: revision };
      if (changesKey) {
        const changes = [...(current[changesKey] ?? [])];
        const last = already ? changes[changes.length - 1] : undefined;
        const merged = new Set([...(last?.ids ?? []), ...ids.map(String)]);
        const entry: RevisionChange = merged.size > CHANGE_ID_LIMIT || last?.all ? { revision, ids: [], all: true } : { revision, ids: [...merged] };
        if (already && last) changes[changes.length - 1] = entry;
        else changes.push(entry);
        patch[changesKey] = changes.slice(-CHANGES_KEPT);
      }
      return { patch, mark };
    };
    const { patch, mark } =
      kind === "ledger" ? bumped("ledgerRevision", "ledgerChanges") : kind === "transaction" ? bumped("transactionRevision", "transactionChanges") : bumped("structureRevision");
    const updatedAtISO = nowISO();
    if (!row) {
      const doc = { societyId, ledgerRevision: 0, transactionRevision: 0, structureRevision: 0, ledgerChanges: [], transactionChanges: [], ...patch, updatedAtISO };
      const id = await base.insert("financeRevisions", doc);
      revisionCache.set(societyId, { ...(doc as unknown as RevisionRow), _id: id, [mark]: true });
      return;
    }
    await base.patch(String(row._id), { ...patch, updatedAtISO });
    revisionCache.set(societyId, { ...current, ...(patch as Partial<RevisionRow>), [mark]: true });
  };

  /* ------------------------------------------------ lines */

  /** Remove a counted line's amounts (by its stored stamp) and add the new line's. */
  const moveContribution = async (societyId: string, generation: number | null, before: { line: PortableDoc; stamp: LineStamp | null; counted: boolean } | null, after: { line: PortableDoc; stamp: LineStamp } | null) => {
    if (generation === null) return;
    const removed = before && before.counted && before.stamp ? contributionOf(before.line, before.stamp) : null;
    const added = after ? contributionOf(after.line, after.stamp) : null;
    if (removed && added && keyString(removed.key) === keyString(added.key)) {
      if (sameAmounts(removed.amounts, added.amounts)) return;
      await apply(societyId, generation, added.key, addAmounts(added.amounts, scaledAmounts(removed.amounts, -1)));
      return;
    }
    if (removed) await apply(societyId, generation, removed.key, scaledAmounts(removed.amounts, -1));
    if (added) await apply(societyId, generation, added.key, added.amounts);
  };

  const insertLine = async (doc: Record<string, any>) => {
    const societyId = String(doc.societyId ?? "");
    const entryId = String(doc.journalEntryId ?? "");
    const stamp = stampOf(await entryFor(entryId));
    const generation = await generationFor(societyId);
    const row = { ...doc, ...stampFields(stamp), ...(generation !== null ? { rollupGeneration: generation } : {}) };
    await cash.beforeEntry(entryId, societyId);
    const id = await base.insert("journalLines", row);
    await moveContribution(societyId, generation, null, { line: row as unknown as PortableDoc, stamp });
    await cash.afterLine(entryId, id, { ...row, _id: id } as PortableDoc);
    await cite("journalLines", id, societyId, undefined, doc.documentIds);
    await touch(societyId, "ledger", [entryId]);
    return id;
  };

  const updateLine = async (old: PortableDoc, next: Record<string, any>, write: (doc: Record<string, any>) => Promise<void>) => {
    const societyId = String(old.societyId ?? next.societyId ?? "");
    const generation = await generationFor(societyId);
    const oldStamp = storedStampOf(old);
    const entryChanged = String(next.journalEntryId ?? "") !== String(old.journalEntryId ?? "");
    const stamp = !entryChanged && oldStamp ? oldStamp : stampOf(await entryFor(String(next.journalEntryId ?? "")));
    const counted = generation !== null && old.rollupGeneration === generation;
    const extra = { ...stampFields(stamp), ...(generation !== null ? { rollupGeneration: generation } : {}) };
    const oldEntryId = String(old.journalEntryId ?? ""), newEntryId = String(next.journalEntryId ?? "");
    await cash.beforeEntry(oldEntryId, societyId);
    if (entryChanged) await cash.beforeEntry(newEntryId, societyId);
    await write({ ...next, ...extra });
    await moveContribution(societyId, generation, { line: old, stamp: oldStamp, counted }, { line: { ...old, ...next } as PortableDoc, stamp });
    if (entryChanged) await cash.afterLine(oldEntryId, String(old._id), null);
    await cash.afterLine(newEntryId, String(old._id), { ...next, ...extra, _id: old._id } as PortableDoc);
    await cite("journalLines", String(old._id), societyId, old.documentIds, next.documentIds);
    await touch(societyId, "ledger", [String(old.journalEntryId ?? ""), ...(entryChanged ? [String(next.journalEntryId ?? "")] : [])]);
  };

  const deleteLine = async (old: PortableDoc) => {
    const societyId = String(old.societyId ?? "");
    const generation = await generationFor(societyId);
    await cash.beforeEntry(String(old.journalEntryId ?? ""), societyId);
    await base.delete(String(old._id));
    await moveContribution(societyId, generation, { line: old, stamp: storedStampOf(old), counted: generation !== null && old.rollupGeneration === generation }, null);
    await cash.afterLine(String(old.journalEntryId ?? ""), String(old._id), null);
    await cite("journalLines", String(old._id), societyId, old.documentIds, undefined);
    await touch(societyId, "ledger", [String(old.journalEntryId ?? "")]);
  };

  /** Stamp every line of an entry again (its date, status, basis or source changed, or it was deleted). */
  const restampEntryLines = async (entryId: string, societyId: string, stamp: LineStamp) => {
    const generation = await generationFor(societyId);
    const lines = await base.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", entryId)).collect();
    for (const line of lines) {
      const oldStamp = storedStampOf(line);
      const counted = generation !== null && line.rollupGeneration === generation;
      if (sameStamp(oldStamp, stamp) && (generation === null || counted)) continue;
      await base.patch(String(line._id), { ...stampFields(stamp), ...(generation !== null ? { rollupGeneration: generation } : {}) });
      await moveContribution(String(line.societyId ?? societyId), generation, { line, stamp: oldStamp, counted }, { line, stamp });
    }
  };

  /* ------------------------------------------------ which table */

  const ledgerRowOf = async (id: string): Promise<{ table: "journalLines" | "journalEntries" | "financialTransactions" | "structure"; row: PortableDoc; structureTable?: string } | null> => {
    const line = await base.get(id, "journalLines");
    if (line) return { table: "journalLines", row: line };
    const entry = await base.get(id, "journalEntries");
    if (entry) return { table: "journalEntries", row: entry };
    const txn = await base.get(id, "financialTransactions");
    if (txn) return { table: "financialTransactions", row: txn };
    for (const table of STRUCTURE_TABLES) {
      const row = await base.get(id, table);
      if (row) return { table: "structure", row, structureTable: table };
    }
    return null;
  };

  const entryStampChanged = (old: PortableDoc, next: Record<string, any>) =>
    !sameStamp(stampOf(old), stampOf(next));

  const writeEntry = async (id: string, old: PortableDoc, next: Record<string, any>, write: () => Promise<void>) => {
    const societyId = String(old.societyId ?? next.societyId ?? "");
    await cash.beforeEntry(id, societyId, old);
    await write();
    entryCache.set(id, { ...next, _id: id } as PortableDoc);
    const restamped = entryStampChanged(old, next);
    if (restamped) await restampEntryLines(id, societyId, stampOf(next));
    await cash.afterEntry(id, { ...next, _id: id } as PortableDoc, restamped);
    await cite("journalEntries", id, societyId, old.sourceDocumentIds, next.sourceDocumentIds);
    await touch(societyId, "ledger", [id]);
  };

  const writer: LedgerAwareDb = {
    get<T extends PortableDoc = PortableDoc>(id: string, expectedTable?: TableName, options?: PortableGetOptions) {
      return base.get<T>(id, expectedTable, options);
    },
    query<T extends PortableDoc = PortableDoc>(table: TableName) {
      return base.query<T>(table);
    },
    async insert(table: TableName, doc: Record<string, any>) {
      if (table === "journalLines") return insertLine(doc);
      const id = await base.insert(table, doc);
      if (table === "journalEntries") {
        entryCache.set(id, { ...doc, _id: id } as PortableDoc);
        await cash.entryInserted(id, String(doc.societyId ?? ""), { ...doc, _id: id } as PortableDoc);
        await cite("journalEntries", id, String(doc.societyId ?? ""), undefined, doc.sourceDocumentIds);
        await touch(String(doc.societyId ?? ""), "ledger", [id]);
      } else if (table === "financialTransactions") {
        await touch(String(doc.societyId ?? ""), "transaction", [id]);
      } else if (STRUCTURE_TABLES.has(table)) {
        if (table === "financialAccounts") await cash.accountChanged(String(doc.societyId ?? ""), id, null, { ...doc, _id: id } as PortableDoc);
        await touch(String(doc.societyId ?? ""), "structure", []);
      }
      return id;
    },
    async patch(id: string, patch: Record<string, any>) {
      const found = await ledgerRowOf(id);
      if (!found) return base.patch(id, patch);
      const { table, row } = found;
      if (table === "journalLines") return updateLine(row, { ...row, ...patch }, (doc) => base.patch(id, { ...patch, ...pickStamp(doc) }));
      if (table === "journalEntries") return writeEntry(id, row, { ...row, ...patch }, () => base.patch(id, patch));
      await base.patch(id, patch);
      if (found.structureTable === "financialAccounts") await cash.accountChanged(String(row.societyId ?? ""), id, row, { ...row, ...patch } as PortableDoc);
      await touch(String(row.societyId ?? ""), table === "financialTransactions" ? "transaction" : "structure", table === "financialTransactions" ? [id] : []);
    },
    async replace(id: string, doc: Record<string, any>) {
      const found = await ledgerRowOf(id);
      if (!found) return base.replace(id, doc);
      const { table, row } = found;
      if (table === "journalLines") return updateLine(row, doc, (next) => base.replace(id, next));
      if (table === "journalEntries") return writeEntry(id, row, doc, () => base.replace(id, doc));
      await base.replace(id, doc);
      if (found.structureTable === "financialAccounts") await cash.accountChanged(String(row.societyId ?? ""), id, row, { ...doc, _id: id } as PortableDoc);
      await touch(String(row.societyId ?? ""), table === "financialTransactions" ? "transaction" : "structure", table === "financialTransactions" ? [id] : []);
    },
    async delete(id: string) {
      const found = await ledgerRowOf(id);
      if (!found) return base.delete(id);
      const { table, row } = found;
      if (table === "journalLines") return deleteLine(row);
      const societyId = String(row.societyId ?? "");
      if (table === "journalEntries") await cash.beforeEntry(id, societyId, row);
      await base.delete(id);
      if (found.structureTable === "financialAccounts") await cash.accountChanged(societyId, id, row, null);
      if (table === "journalEntries") {
        entryCache.set(id, null);
        await cite("journalEntries", id, societyId, row.sourceDocumentIds, undefined);
        // Lines left behind read as not posted, as reports treat lines without an entry.
        await restampEntryLines(id, societyId, stampOf(null));
        await cash.afterEntry(id, null, true);
        await touch(societyId, "ledger", [id]);
        return;
      }
      await touch(societyId, table === "financialTransactions" ? "transaction" : "structure", table === "financialTransactions" ? [id] : []);
    },
    withoutLedgerRollup: () => base,
    invalidateLedgerCaches() {
      entryCache.clear();
      stateCache.clear();
      balanceCache.clear();
      revisionCache.clear();
      cash.reset();
    },
  };

  const wrapped = new Proxy(base, {
    get(target, property, receiver) {
      if (Object.prototype.hasOwnProperty.call(writer, property)) return (writer as unknown as Record<PropertyKey, unknown>)[property];
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as D & LedgerAwareDb;
  // Journal entry numbers: given on insert, never changed, gaps recorded (journalNumbering.ts).
  return withJournalNumbers(wrapped, base, context);
}

/** The stamp and generation fields of a line document (what the writer adds to a patch). */
function pickStamp(doc: Record<string, any>) {
  const out: Record<string, unknown> = { entryDate: doc.entryDate, entryStatus: doc.entryStatus, entryBasis: doc.entryBasis };
  if (doc.rollupGeneration !== undefined) out.rollupGeneration = doc.rollupGeneration;
  return out;
}
