/**
 * PORTABLE FUNCTION: `documents:pickerOptions`, a small read for document
 * pickers (a claim's receipt, a year's statements). It returns ids and titles
 * only, from at most a few dozen documents: the newest (optionally in one
 * category), or title matches through the search index, plus any documents
 * the picker already holds. Pickers used to load every document with its
 * extracted text just to fill one select.
 */
import type { PortableDoc, PortableQueryCtx } from "../portable/ctx";
import { requireSocietyMembership } from "./access";
import { documentAccessPredicate } from "./documents";
import { isInternalDocumentRecord } from "../documentCategories";

export const DOCUMENT_PICKER_LIMIT = 50;

export type DocumentPickerOption = { _id: string; title: string; category?: string; createdAtISO?: string };

export async function pickerOptionsPortable(
  ctx: PortableQueryCtx,
  args: { societyId: string; search?: string; category?: string; includeIds?: string[]; limit?: number },
): Promise<DocumentPickerOption[]> {
  await requireSocietyMembership(ctx, args.societyId);
  const limit = Math.min(DOCUMENT_PICKER_LIMIT, Math.max(1, Math.floor(Number(args.limit ?? DOCUMENT_PICKER_LIMIT)) || DOCUMENT_PICKER_LIMIT));
  const allows = await documentAccessPredicate(ctx, args.societyId);
  const search = String(args.search ?? "").trim();
  // Read a little over the limit, since internal and restricted rows drop out after the read.
  const read = limit * 2;
  const rows: PortableDoc[] = search
    ? await ctx.db.query("documents").withSearchIndex("search_title", (q) => q.search("title", search).eq("societyId", args.societyId)).take(read)
    : args.category
      ? await ctx.db.query("documents").withIndex("by_society_category", (q) => q.eq("societyId", args.societyId).eq("category", args.category)).order("desc").take(read)
      : await ctx.db.query("documents").withIndex("by_society", (q) => q.eq("societyId", args.societyId)).order("desc").take(read);
  const included = await Promise.all([...new Set((args.includeIds ?? []).map(String))].slice(0, 10).map((id) => ctx.db.get(id, "documents").catch(() => null)));
  const out: DocumentPickerOption[] = [];
  const seen = new Set<string>();
  const add = (doc: PortableDoc | null) => {
    if (!doc || seen.has(String(doc._id)) || String(doc.societyId) !== args.societyId || isInternalDocumentRecord(doc) || !allows(doc)) return;
    seen.add(String(doc._id));
    out.push({ _id: String(doc._id), title: String(doc.title ?? "Untitled document"), category: doc.category as string | undefined, createdAtISO: doc.createdAtISO as string | undefined });
  };
  for (const doc of included) add(doc);
  for (const doc of rows) {
    if (out.length >= limit + included.length) break;
    add(doc);
  }
  return out;
}
