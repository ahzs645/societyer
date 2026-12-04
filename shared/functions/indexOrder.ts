/**
 * Reads that depend on an index's order.
 *
 * Hosted Convex returns an index range in index order, so "the newest 1,000
 * lines by date" is one bounded read there. The local runtimes (browser and
 * desktop) order every range by creation time instead and have no read
 * limits (docs/portable-functions-architecture.md, fidelity boundary), so
 * there the whole range is read and sorted by the index's fields. Either way
 * the caller gets the same rows.
 */
import type { PortableDoc, PortableQuery, PortableQueryCtx } from "../portable/ctx";

/** Compare two rows by these fields in order (strings and numbers; missing values sort first, as in Convex). */
export function compareByFields(fields: readonly string[]) {
  return (a: PortableDoc, b: PortableDoc) => {
    for (const field of fields) {
      const left = a[field];
      const right = b[field];
      if (left === right) continue;
      if (left === undefined || left === null) return -1;
      if (right === undefined || right === null) return 1;
      if (left < right) return -1;
      if (left > right) return 1;
    }
    return String(a._id).localeCompare(String(b._id));
  };
}

/**
 * Up to `limit` rows of an index range in index order (`fields` are the
 * index's fields after the equality prefix), ascending or descending.
 */
export async function takeInIndexOrder<T extends PortableDoc>(
  ctx: PortableQueryCtx,
  range: () => PortableQuery<T>,
  fields: readonly string[],
  direction: "asc" | "desc",
  limit: number,
): Promise<T[]> {
  if (ctx.principal.runtime === "convex-hosted") return range().order(direction).take(limit);
  const compare = compareByFields(fields);
  const rows = (await range().collect()).sort((a, b) => (direction === "asc" ? compare(a, b) : compare(b, a)));
  return rows.slice(0, limit);
}
