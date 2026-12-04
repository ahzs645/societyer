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

/** Run `call` on each chunk in turn and add up the numeric counts and `previous` snapshots of the results. */
export async function runInChunks<R extends { previous?: Array<{ id: string; values: Record<string, unknown> }> }>(
  items: readonly string[],
  call: (chunk: string[]) => Promise<R>,
  size = BULK_CHUNK,
): Promise<R> {
  let total: R | undefined;
  for (const chunk of chunked(items, size)) {
    const result = await call(chunk);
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
