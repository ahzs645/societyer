/**
 * Which finance records cite which documents, for the finance-seat document
 * grant (shared/functions/documents.ts `financeRecordCitesDocument`).
 *
 * Journal entry attachments (`journalEntries.sourceDocumentIds`), journal
 * line documents (`journalLines.documentIds`) and the receipts on a claim's
 * expense items (`expenseReports.lines[].receiptDocumentId`) live in arrays
 * on large tables that no index can search by document. Each citation is
 * also kept as one small row here, indexed by workspace and document, so the
 * grant finds it with one bounded read.
 *
 * - Journal entries and lines: written by the ledger writer
 *   (shared/functions/ledgerWriter.ts), which every portable mutation's
 *   `ctx.db` goes through, so every insert, change and delete of an entry or
 *   line keeps its rows in step, whatever path wrote it.
 * - Claims: written by the claim save and delete (shared/functions/expenseReports.ts).
 * - Existing rows: a bounded, resumable backfill run as a batch job
 *   (`cite_documents`, shared/functions/transactionJobs.ts), a page at a time.
 *
 * A row is only a fact about the record that cites the document: its
 * workspace is the citing record's own, so a record in another workspace
 * never counts (the lookup is by the document's workspace). Whether the
 * person who added the citation could open the document is checked where
 * the person chooses it (`requireCitableDocument` in the attach, journal
 * entry, opening balance, bank-line allocation and claim paths); documents
 * that are never finance source material (payroll, meetings, in-camera,
 * restricted, governance) stay refused by `financeSourceDocumentEligible`
 * whatever cites them.
 */
import type { PortableDbWriter, PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";

export const CITATION_TABLE = "financeDocumentCitations";
export const CITING_RECORD_TABLES = ["journalEntries", "journalLines", "expenseReports"] as const;
export type CitingRecordTable = (typeof CITING_RECORD_TABLES)[number];

/** At most this many documents are kept per citing record (more is not a real attachment list). */
const MAX_PER_RECORD = 200;

type CitationRow = PortableDoc & { societyId: string; documentId: string; recordTable: string; recordId: string };

/** The document ids a value holds (an array of ids, possibly absent). */
export function citedIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is string => typeof id === "string" && id.length > 0))].slice(0, MAX_PER_RECORD);
}

/** The receipts on a claim's expense items. */
export function claimLineReceiptIds(lines: unknown): string[] {
  if (!Array.isArray(lines)) return [];
  return citedIds(lines.map((line) => (line && typeof line === "object" ? (line as { receiptDocumentId?: unknown }).receiptDocumentId : undefined)));
}

export function claimCitationIds(claim: Record<string, unknown>): string[] {
  return citedIds([...claimLineReceiptIds(claim.lines), ...citedIds(claim.supportingDocumentIds)]);
}

/**
 * Bring one record's citation rows in line with the documents it now cites.
 * Writes only what changed; `db` should be the underlying database (the
 * ledger writer passes its own base so this never re-enters it).
 */
export async function syncCitations(
  db: PortableDbWriter,
  args: { societyId: string; recordTable: CitingRecordTable; recordId: string; before: readonly string[]; after: readonly string[] },
) {
  const before = new Set(args.before), after = new Set(args.after);
  const removed = [...before].filter((id) => !after.has(id));
  const added = [...after].filter((id) => !before.has(id));
  if (!removed.length && !added.length) return;
  const rows = await db.query<CitationRow>(CITATION_TABLE).withIndex("by_record", (q) => q.eq("recordTable", args.recordTable).eq("recordId", args.recordId)).take(MAX_PER_RECORD * 2);
  const have = new Set<string>();
  for (const row of rows) {
    // A record's rows follow the record; one left from another workspace (never expected) goes too.
    if (!after.has(String(row.documentId)) || String(row.societyId) !== args.societyId) await db.delete(String(row._id));
    else if (have.has(String(row.documentId))) await db.delete(String(row._id));
    else have.add(String(row.documentId));
  }
  const at = new Date().toISOString();
  for (const documentId of after) {
    if (have.has(documentId) || !args.societyId) continue;
    await db.insert(CITATION_TABLE, { societyId: args.societyId, documentId, recordTable: args.recordTable, recordId: args.recordId, createdAtISO: at });
  }
}

/** Whether any finance record in this workspace cites the document through the link table. */
export async function citationLinkExists(ctx: PortableQueryCtx, societyId: string, documentId: string) {
  const row = await ctx.db.query<CitationRow>(CITATION_TABLE).withIndex("by_society_document", (q) => q.eq("societyId", societyId).eq("documentId", documentId)).first();
  return Boolean(row && String(row.societyId) === societyId);
}

/* --------------------------------------------------------------- backfill */

/** Rows read per backfill step: most rows carry no documents and cost one read. */
export const CITATION_BACKFILL_PAGE = 200;
const STAGES: readonly CitingRecordTable[] = ["journalEntries", "journalLines", "expenseReports"];
type BackfillCursor = { stage: CitingRecordTable; cursor: string | null };

export function parseBackfillCursor(raw: string | undefined): BackfillCursor {
  if (!raw) return { stage: STAGES[0], cursor: null };
  try {
    const parsed = JSON.parse(raw) as Partial<BackfillCursor>;
    if (parsed && STAGES.includes(parsed.stage as CitingRecordTable) && (parsed.cursor === null || typeof parsed.cursor === "string")) return { stage: parsed.stage as CitingRecordTable, cursor: parsed.cursor ?? null };
  } catch {
    // An unreadable cursor starts the backfill again; doing a page twice is harmless.
  }
  return { stage: STAGES[0], cursor: null };
}

function idsFor(stage: CitingRecordTable, row: PortableDoc): string[] {
  if (stage === "journalEntries") return citedIds(row.sourceDocumentIds);
  if (stage === "journalLines") return citedIds(row.documentIds);
  return claimCitationIds(row);
}

/**
 * One page of the backfill: the next rows of the current table in this
 * workspace, each record's citation rows brought in line (adding what is
 * missing; a record already in step costs one read). Returns where to go on,
 * or `done`. Running a page twice changes nothing.
 */
export async function citationBackfillStep(ctx: PortableMutationCtx, societyId: string, rawCursor: string | undefined) {
  const { stage, cursor } = parseBackfillCursor(rawCursor);
  const page = await ctx.db.query(stage).withIndex("by_society", (q) => q.eq("societyId", societyId)).paginate({ numItems: CITATION_BACKFILL_PAGE, cursor, maximumBytesRead: 4_000_000 });
  let cited = 0;
  for (const row of page.page) {
    const ids = idsFor(stage, row);
    if (!ids.length) continue;
    const existing = await ctx.db.query<CitationRow>(CITATION_TABLE).withIndex("by_record", (q) => q.eq("recordTable", stage).eq("recordId", String(row._id))).take(MAX_PER_RECORD * 2);
    await syncCitations(ctx.db, { societyId: String(row.societyId), recordTable: stage, recordId: String(row._id), before: existing.map((r) => String(r.documentId)), after: ids });
    cited += 1;
  }
  const next = STAGES[STAGES.indexOf(stage) + 1];
  const nextCursor = !page.isDone ? JSON.stringify({ stage, cursor: page.continueCursor }) : next ? JSON.stringify({ stage: next, cursor: null }) : undefined;
  return { scanned: page.page.length, cited, cursor: nextCursor, done: page.isDone && !next };
}
