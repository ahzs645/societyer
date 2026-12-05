/**
 * The cash-movement part of the ledger writer (shared/functions/ledgerWriter.ts).
 *
 * Whether an entry touches cash depends on all its lines, so a change to one
 * line can move every line of its entry in or out of the stored cash
 * movements (`ledgerCashFlows`, shared/cashFlowRollup.ts). The writer tells
 * this tracker about each entry before it changes it (the tracker reads the
 * entry's lines once per mutation, or none for an entry inserted in it) and
 * after; the tracker works out the entry's contribution before and after with
 * `entryCashFlows` and stores the difference, in the same transaction.
 *
 * Only lines the build has counted (`rollupGeneration` is the live one) are
 * in the sums, exactly as for the balances; every line decides whether its
 * entry touches cash. Nothing is kept until a workspace's stored balances are
 * built with cash movements (`cashFlowVersion` on the state row).
 *
 * An account that becomes, or stops being, a cash or bank account changes
 * which past entries touch cash: with no lines it simply joins or leaves the
 * build's set; with lines the cash movements are marked stale until the next
 * build (reports then read the lines).
 */
import type { PortableDoc, PortableDbWriter } from "../portable/ctx";
import { isCashAccount, type BooksAccount } from "../booksReports";
import {
  CASH_FLOW_VERSION,
  ZERO_CASH_AMOUNTS,
  addCashAmounts,
  cashAmountsOf,
  cashFlowDelta,
  cashFlowKeyString,
  cashFlowMap,
  entryCashFlows,
  isZeroCashAmounts,
  type CashFlowAmounts,
  type CashFlowKey,
} from "../cashFlowRollup";
import type { RollupStateRow } from "./ledgerWriter";

/** The live generation of a state row (as ledgerWriter.ts liveGeneration; repeated here to keep the import one-way). */
function liveGeneration(state: RollupStateRow | null): number | null {
  return state && typeof state.generation === "number" && state.phase !== "none" ? state.generation : null;
}

export type CashFlowStateFields = {
  cashFlowVersion?: number;
  cashAccountIds?: string[];
  cashFlowStale?: boolean;
};

type CashRowDoc = PortableDoc & CashFlowKey & CashFlowAmounts & { societyId: string; generation: number };
type Contribution = Map<string, { key: CashFlowKey; amounts: CashFlowAmounts }>;
type Tracked = { societyId: string; entry: PortableDoc | null; lines: Map<string, PortableDoc>; contribution: Contribution };

/** Whether a build keeps cash movements (and they are not stale). */
export function cashFlowsKept(state: (RollupStateRow & CashFlowStateFields) | null): boolean {
  return Boolean(state && liveGeneration(state) !== null && state.cashFlowVersion === CASH_FLOW_VERSION && Array.isArray(state.cashAccountIds) && !state.cashFlowStale);
}

/** Apply one signed change to a cash-movement row (insert, or add to it). */
export async function applyCashFlowDelta(db: PortableDbWriter, cache: Map<string, CashRowDoc | null> | null, societyId: string, generation: number, key: CashFlowKey, delta: CashFlowAmounts, nowISO: string) {
  if (isZeroCashAmounts(delta)) return;
  const id = `${societyId}\u0001${generation}\u0001${cashFlowKeyString(key)}`;
  let row = cache?.get(id);
  if (row === undefined) {
    row = await db
      .query<CashRowDoc>("ledgerCashFlows")
      .withIndex("by_key", (q) => q.eq("societyId", societyId).eq("generation", generation).eq("accountId", key.accountId).eq("month", key.month).eq("basis", key.basis).eq("opening", key.opening).eq("cashKey", key.cashKey).eq("fundKey", key.fundKey).eq("programKey", key.programKey))
      .first();
  }
  if (row) {
    const next = addCashAmounts(cashAmountsOf(row), delta);
    await db.patch(String(row._id), { ...next, updatedAtISO: nowISO });
    cache?.set(id, { ...row, ...next });
    return;
  }
  const doc = { societyId, generation, ...key, ...addCashAmounts(ZERO_CASH_AMOUNTS, delta), updatedAtISO: nowISO };
  const newId = await db.insert("ledgerCashFlows", doc);
  cache?.set(id, { ...doc, _id: newId } as CashRowDoc);
}

export function cashFlowTracker(base: PortableDbWriter, deps: { stateFor: (societyId: string) => Promise<RollupStateRow | null>; entryFor: (entryId: string) => Promise<PortableDoc | null> }) {
  const tracked = new Map<string, Tracked>();
  /** Entries inserted in this mutation: they have no lines yet, so nothing is read for them. */
  const fresh = new Set<string>();
  const rowCache = new Map<string, CashRowDoc | null>();
  /** Changes this mutation made to the build's set of cash accounts, or its staleness. */
  const overrides = new Map<string, CashFlowStateFields>();

  const stateOf = async (societyId: string) => {
    const state = (await deps.stateFor(societyId)) as (RollupStateRow & CashFlowStateFields) | null;
    if (!state) return null;
    const override = overrides.get(societyId);
    return override ? { ...state, ...override } : state;
  };

  /** The generation and cash accounts writes are attributed with, or null when cash movements aren't kept. */
  const keptFor = async (societyId: string) => {
    const state = await stateOf(societyId);
    if (!state || !cashFlowsKept(state)) return null;
    return { generation: liveGeneration(state) as number, cash: new Set(state.cashAccountIds ?? []), state };
  };

  const contributionOf = (item: Tracked, kept: { generation: number; cash: Set<string> }): Contribution =>
    cashFlowMap(entryCashFlows(item.entry, [...item.lines.values()], kept.cash, (line) => line.rollupGeneration === kept.generation));

  /** Read an entry and its lines before the first change to it in this mutation. */
  const beforeEntry = async (entryId: string, societyId: string, entry?: PortableDoc | null) => {
    if (!entryId || tracked.has(entryId)) return;
    const kept = await keptFor(societyId);
    if (!kept) return;
    const doc = entry !== undefined ? entry : await deps.entryFor(entryId);
    const lines = fresh.has(entryId) ? [] : await base.query("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", entryId)).omitFields("rawJson").collect();
    const item: Tracked = { societyId, entry: doc, lines: new Map(lines.map((line) => [String(line._id), line])), contribution: new Map() };
    item.contribution = contributionOf(item, kept);
    tracked.set(entryId, item);
  };

  /** Store the difference an entry's changes made to its contribution. */
  const settle = async (entryId: string) => {
    const item = tracked.get(entryId);
    if (!item) return;
    const kept = await keptFor(item.societyId);
    if (!kept) return;
    const next = contributionOf(item, kept);
    const nowISO = new Date().toISOString();
    for (const { key, amounts } of cashFlowDelta(item.contribution, next)) await applyCashFlowDelta(base, rowCache, item.societyId, kept.generation, key, amounts, nowISO);
    item.contribution = next;
  };

  return {
    beforeEntry,
    /** An entry was inserted (no lines yet). */
    entryInserted(entryId: string, societyId: string, doc: PortableDoc) {
      fresh.add(entryId);
      return beforeEntry(entryId, societyId, doc);
    },
    /** A line of `entryId` was written (`row`) or deleted (null). */
    async afterLine(entryId: string, lineId: string, row: PortableDoc | null) {
      const item = tracked.get(entryId);
      if (!item) return;
      if (row) item.lines.set(lineId, row);
      else item.lines.delete(lineId);
      await settle(entryId);
    },
    /** An entry was changed (`doc`) or deleted (null); `restamped` when the writer stamped its lines again (all now counted). */
    async afterEntry(entryId: string, doc: PortableDoc | null, restamped: boolean) {
      const item = tracked.get(entryId);
      if (!item) return;
      item.entry = doc;
      if (restamped) {
        const kept = await keptFor(item.societyId);
        if (kept) for (const [id, line] of item.lines) item.lines.set(id, { ...line, rollupGeneration: kept.generation });
      }
      await settle(entryId);
    },
    /** An account was added, changed or deleted: keep the build's set of cash accounts, or mark the movements stale. */
    async accountChanged(societyId: string, accountId: string, before: PortableDoc | null, after: PortableDoc | null) {
      if (!societyId || !accountId) return;
      const kept = await keptFor(societyId);
      if (!kept) return;
      const wasCash = before ? isCashAccount(before as unknown as BooksAccount) : false;
      const nowCash = after ? isCashAccount(after as unknown as BooksAccount) : false;
      if (wasCash === nowCash) return;
      const hasLines = await base.query("journalLines").withIndex("by_account", (q) => q.eq("accountId", accountId)).first();
      let patch: CashFlowStateFields;
      if (hasLines) {
        patch = { cashFlowStale: true };
      } else {
        const ids = new Set(kept.state.cashAccountIds ?? []);
        if (nowCash) ids.add(accountId);
        else ids.delete(accountId);
        patch = { cashAccountIds: [...ids].sort() };
      }
      await base.patch(String(kept.state._id), patch);
      overrides.set(societyId, { ...(overrides.get(societyId) ?? {}), ...patch });
    },
    reset() {
      tracked.clear();
      fresh.clear();
      rowCache.clear();
      overrides.clear();
    },
  };
}

export type CashFlowTracker = ReturnType<typeof cashFlowTracker>;
