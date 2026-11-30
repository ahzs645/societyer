import type { PortableDoc, PortableQueryCtx } from "../portable/ctx";
import { INTERNAL_DOCUMENT_CATEGORIES, isInternalDocumentRecord } from "../documentCategories";

// Convex orders index strings by code point; these names are ASCII, so a plain sort matches.
const SKIPPED_CATEGORIES = [...INTERNAL_DOCUMENT_CATEGORIES].sort();

/**
 * A workspace's documents without Societyer's bookkeeping rows (import
 * sessions and their candidates, org-history sources and items).
 *
 * An import can leave tens of thousands of candidate rows in `documents`.
 * Reading `by_society` and discarding them afterwards makes every document
 * list read them all, which exceeds a query's limits on a large workspace.
 * This reads `by_society_category` only in the gaps between the internal
 * categories, then still applies the record filter, which also catches
 * internal tags and differently spelled categories. One query per gap.
 */
export function workspaceDocumentQueries(ctx: PortableQueryCtx, societyId: string) {
  return Array.from({ length: SKIPPED_CATEGORIES.length + 1 }, (_, index) => {
    const after = SKIPPED_CATEGORIES[index - 1];
    const before = SKIPPED_CATEGORIES[index];
    return ctx.db
      .query("documents")
      .withIndex("by_society_category", (q) => {
        let range = q.eq("societyId", societyId);
        if (after !== undefined) range = range.gt("category", after);
        if (before !== undefined) range = range.lt("category", before);
        return range;
      })
      .filter((doc) => !isInternalDocumentRecord(doc));
  });
}

/** `workspaceDocumentQueries`, collected, with `omitted` fields projected away. */
export async function readWorkspaceDocuments(
  ctx: PortableQueryCtx,
  societyId: string,
  omitted: readonly string[] = [],
): Promise<PortableDoc[]> {
  const pages = await Promise.all(workspaceDocumentQueries(ctx, societyId).map((query) => query.omitFields(...omitted).collect()));
  return pages.flat();
}
