/**
 * Keeps the transactions snapshot (useCompleteBankTransactions, a one-time
 * download of every bank line) in step with edits made on the page.
 *
 * A write announces itself here: the snapshot applies the change to its copy
 * at once (optimistic), then, once the server has the write, fetches fresh
 * copies of just those lines (`financeHome:transactionsByIds`) and swaps them
 * in. A failed write drops the optimistic change. Anything that writes bank
 * lines outside the hooks below can call `notifyTransactionsChanged` after
 * its mutation to have the table re-read those lines (a line no longer found
 * is dropped from the table), or `notifyTransactionsReloaded` after a batch
 * job whose lines it can't name.
 */

export type TransactionWritePhase = "pending" | "settled" | "failed" | "reload";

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

/** A chunked write stopped part-way: `completed` holds the results of the calls that landed. */
export class PartialTransactionWriteError<T> extends Error {
  readonly completed: T[];
  readonly original: unknown;
  constructor(original: unknown, completed: T[]) {
    super(original instanceof Error ? original.message : String(original));
    this.name = "PartialTransactionWriteError";
    this.original = original;
    this.completed = completed;
  }
}

/**
 * One change to many bank lines sent as several calls (bulkChunks.ts): every
 * line shows `patch` at once, each chunk is re-read as its call lands, and if
 * a call fails the lines not yet written are re-read as well, so the table
 * shows what the server holds. A failure rethrows as a
 * PartialTransactionWriteError carrying the results of the calls that landed.
 */
export async function trackChunkedTransactionWrite<T>(
  societyId: string | undefined,
  chunks: ReadonlyArray<readonly string[]>,
  patch: Readonly<Record<string, unknown>> | undefined,
  run: (chunk: string[]) => Promise<T>,
): Promise<T[]> {
  const all = chunks.flat();
  if (societyId && all.length) emit({ societyId, ids: all, patch, phase: "pending" });
  const completed: T[] = [];
  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = [...chunks[index]];
    try {
      completed.push(await run(chunk));
    } catch (error) {
      // This chunk (atomic on the server) and the rest were not written: re-read them.
      if (societyId) emit({ societyId, ids: chunks.slice(index).flat(), phase: "settled" });
      throw new PartialTransactionWriteError(error, completed);
    }
    if (societyId) emit({ societyId, ids: chunk, phase: "settled" });
  }
  return completed;
}

/** After a write made elsewhere: the snapshot re-reads these lines (and drops any that no longer exist). */
export function notifyTransactionsChanged(societyId: string | undefined, ids: readonly string[]) {
  if (!societyId || ids.length === 0) return;
  emit({ societyId, ids, phase: "settled" });
}

/**
 * After a change to lines this screen can't name (a rule run or an import
 * undone, done in batches on the server): the snapshot reloads quietly.
 */
export function notifyTransactionsReloaded(societyId: string | undefined) {
  if (!societyId) return;
  emit({ societyId, ids: [], phase: "reload" });
}

export type LocalBulkPatch = { category?: string; accountingAccountId?: string; fundRestrictionId?: string | null; reviewed?: boolean; spendBudgetId?: string | null };

/** How a bulk change reads on the snapshot before the server answers. */
export function optimisticBulkPatch(patch: LocalBulkPatch, nowISO: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (patch.reviewed === true) out.reviewedAtISO = nowISO;
  if (patch.reviewed === false) out.reviewedAtISO = undefined;
  if (patch.category !== undefined) out.category = patch.category;
  if (patch.accountingAccountId !== undefined) out.accountingAccountId = patch.accountingAccountId;
  if (patch.fundRestrictionId !== undefined) out.fundRestrictionId = patch.fundRestrictionId ?? undefined;
  if (patch.spendBudgetId !== undefined) out.spendBudgetId = patch.spendBudgetId ?? undefined;
  return out;
}

/**
 * The snapshot rows with pending changes laid over them and fresh rows
 * swapped in (by id). Rows not in `rows` (a line just added) are appended;
 * rows in `gone` (re-read and found deleted) are left out.
 */
export function mergeTransactionSnapshot<T extends { _id?: unknown }>(
  rows: readonly T[],
  fresh: ReadonlyMap<string, T>,
  pending: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
  gone: ReadonlySet<string> = new Set(),
): T[] {
  if (fresh.size === 0 && pending.size === 0 && gone.size === 0) return rows as T[];
  const seen = new Set<string>();
  const out: T[] = [];
  for (const row of rows) {
    const id = String(row._id);
    seen.add(id);
    if (gone.has(id)) continue;
    const base = fresh.get(id) ?? row;
    const patch = pending.get(id);
    out.push(patch ? ({ ...base, ...patch } as T) : base);
  }
  for (const [id, row] of fresh) if (!seen.has(id) && !gone.has(id)) out.unshift(row);
  return out;
}

/** Of the ids re-read, those the server no longer returned (deleted, or an import undone). */
export function goneAfterReread(requested: readonly string[], returned: ReadonlyArray<{ _id?: unknown }>): string[] {
  const found = new Set(returned.map((row) => String(row._id)));
  return requested.filter((id) => !found.has(id));
}
