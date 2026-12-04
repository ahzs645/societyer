/**
 * Keeps the transactions snapshot (useCompleteBankTransactions, a one-time
 * download of every bank line) in step with edits made on the page.
 *
 * A write announces itself here: the snapshot applies the change to its copy
 * at once (optimistic), then, once the server has the write, fetches fresh
 * copies of just those lines (`financeHome:transactionsByIds`) and swaps them
 * in. A failed write drops the optimistic change. Anything that writes bank
 * lines outside the hooks below can call `notifyTransactionsChanged` after
 * its mutation to have the table re-read those lines.
 */

export type TransactionWritePhase = "pending" | "settled" | "failed";

export type TransactionWriteEvent = {
  societyId: string;
  ids: readonly string[];
  /** The fields as they will read once the write lands (pending only). */
  patch?: Readonly<Record<string, unknown>>;
  phase: TransactionWritePhase;
};

type Listener = (event: TransactionWriteEvent) => void;

const listeners = new Set<Listener>();

export function subscribeTransactionWrites(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emit(event: TransactionWriteEvent) {
  for (const listener of [...listeners]) listener(event);
}

/**
 * Runs one write on bank lines: the snapshot shows `patch` on `ids` straight
 * away, then re-reads those lines from the server when `run` resolves, or
 * drops the change when it throws (the error is rethrown).
 */
export async function trackTransactionWrite<T>(
  societyId: string | undefined,
  ids: readonly string[],
  patch: Readonly<Record<string, unknown>> | undefined,
  run: () => Promise<T>,
): Promise<T> {
  if (!societyId || ids.length === 0) return run();
  emit({ societyId, ids, patch, phase: "pending" });
  try {
    const result = await run();
    emit({ societyId, ids, phase: "settled" });
    return result;
  } catch (error) {
    emit({ societyId, ids, phase: "failed" });
    throw error;
  }
}

/** After a write made elsewhere: the snapshot re-reads these lines. */
export function notifyTransactionsChanged(societyId: string | undefined, ids: readonly string[]) {
  if (!societyId || ids.length === 0) return;
  emit({ societyId, ids, phase: "settled" });
}

export type LocalBulkPatch = { category?: string; fundRestrictionId?: string | null; reviewed?: boolean; spendBudgetId?: string | null };

/** How a bulk change reads on the snapshot before the server answers. */
export function optimisticBulkPatch(patch: LocalBulkPatch, nowISO: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (patch.reviewed === true) out.reviewedAtISO = nowISO;
  if (patch.reviewed === false) out.reviewedAtISO = undefined;
  if (patch.category !== undefined) out.category = patch.category;
  if (patch.fundRestrictionId !== undefined) out.fundRestrictionId = patch.fundRestrictionId ?? undefined;
  if (patch.spendBudgetId !== undefined) out.spendBudgetId = patch.spendBudgetId ?? undefined;
  return out;
}

/**
 * The snapshot rows with pending changes laid over them and fresh rows
 * swapped in (by id). Rows not in `rows` (a line just added) are appended.
 */
export function mergeTransactionSnapshot<T extends { _id?: unknown }>(
  rows: readonly T[],
  fresh: ReadonlyMap<string, T>,
  pending: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
): T[] {
  if (fresh.size === 0 && pending.size === 0) return rows as T[];
  const seen = new Set<string>();
  const out = rows.map((row) => {
    const id = String(row._id);
    seen.add(id);
    const base = fresh.get(id) ?? row;
    const patch = pending.get(id);
    return patch ? ({ ...base, ...patch } as T) : base;
  });
  for (const [id, row] of fresh) if (!seen.has(id)) out.unshift(row);
  return out;
}
