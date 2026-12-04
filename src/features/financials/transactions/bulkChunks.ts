/**
 * Bulk edits on bank lines go to the server in chunks: one call may change
 * at most BULK_TRANSACTION_LIMIT lines (shared/functions/financialHub.ts), a
 * size that stays inside the database's per-call read limits even when every
 * line is posted to the journal.
 */
export const BULK_CHUNK = 150;

export function chunked<T>(items: readonly T[], size = BULK_CHUNK): T[][] {
  const out: T[][] = [];
  for (let start = 0; start < items.length; start += size) out.push(items.slice(start, start + size));
  return out;
}

type ChunkResult = { previous?: Array<{ id: string; values: Record<string, unknown> }> };

/** The chunks' results as one: numeric counts added up, `previous` snapshots joined. */
export function mergeChunkResults<R extends ChunkResult>(results: readonly R[]): R {
  let total: R | undefined;
  for (const result of results) {
    if (!total) {
      total = { ...result, previous: [...(result.previous ?? [])] };
      continue;
    }
    const merged: Record<string, unknown> = { ...total };
    for (const [key, value] of Object.entries(result)) {
      if (typeof value === "number") merged[key] = Number(merged[key] ?? 0) + value;
    }
    merged.previous = [...(total.previous ?? []), ...(result.previous ?? [])];
    total = merged as R;
  }
  return total as R;
}

/** Run `call` on each chunk in turn and add up the numeric counts and `previous` snapshots of the results. */
export async function runInChunks<R extends ChunkResult>(
  items: readonly string[],
  call: (chunk: string[]) => Promise<R>,
  size = BULK_CHUNK,
): Promise<R> {
  const results: R[] = [];
  for (const chunk of chunked(items, size)) results.push(await call(chunk));
  return mergeChunkResults(results);
}
