/**
 * Where the procurement reader gets its data. Hosted workspaces read bounded
 * Convex queries (convexSource.ts); the no-login demo reads its bundled
 * snapshot (snapshotSource.ts). The reader's pages only see this contract, so
 * the demo shows exactly what a signed-in reviewer sees.
 *
 * Each `use*` member is a React hook: call it unconditionally, and keep the
 * source object stable for the life of the page.
 */
import { createContext, useContext, useSyncExternalStore } from "react";
import type { StoredProcurementDocument } from "../lib/documents";
import type { ReviewRow } from "../lib/review";
import type { DocumentTipNames } from "../lib/notice";
import type { AnalysisRequest, AnalysisState } from "../../../../shared/procurementAnalytics";

export type RecordSummary = { recordKey: string; kind: string; title: string; organization: string; date: string; status: string; dateText?: string };
export type DocumentPage = { page: StoredProcurementDocument[]; isDone: boolean; continueCursor: string };
export type ReaderCatalog = { generation: string; publishedAt: string; counts: Record<string, number>; publicationId?: string };

/**
 * One record as the list, the buyer pages and the analytics see it. A kind's
 * whole list is loaded (it is small: no notice bodies, no file contents), so
 * the shared table sorts, filters and groups the entire catalog, not a page.
 */
export type { ListRow } from "../../../../shared/procurementListRow";
import type { ListRow } from "../../../../shared/procurementListRow";
/** A kind's list as it loads: rows so far, how many there are in all, and whether it's complete. */
export type RecordList = { rows: ListRow[]; total: number; done: boolean };
/** A published review row with the record it belongs to (for the catalog-wide insights). */
export type CatalogReviewRow = ReviewRow & { recordKey: string };

/**
 * A commodity classification's full code list: [code, title] pairs, the
 * parent implied by the code (UNSPSC 72101500 sits under 72100000, under
 * 72000000). Licensed data: a signed-in reader's catalog service serves it;
 * it is never bundled into the app.
 */
export type TaxonomyCodeList = { scheme: "UNSPSC"; version: string; terms: [code: string, title: string][] };

export type ReaderSource = {
  catalog: ReaderCatalog;
  /** A subscribed publication carries notices and attachments. Its publisher keeps review evidence private. */
  sharedFeed?: boolean;
  /** Publication metrics prepared once on the server; drill-downs return at most 50 records. */
  useAnalysis?: (request: AnalysisRequest) => AnalysisState & { retry: () => void };
  /** Hosted interactive page; absent for the offline snapshot host. */
  /** `request` is null until the table has settled; nothing is read until then. */
  usePage?: (kind: string, request: string | null, cursor: string | null) => { page: ListRow[]; isDone: boolean; continueCursor: string; scanned: number; relevance: boolean; restart?: boolean } | undefined;
  /**
   * Every record of a kind, loaded progressively; `undefined` until the first
   * rows arrive. A kind loads the first time it is asked for and stays loaded
   * for the life of the source, so returning to the list doesn't reload it.
   */
  useList(kind: string): RecordList | undefined;
  /** Every published review row in the catalog (bounded; `truncated` past the bound); for the insights. Loaded once, on first use. */
  useReviews(): { rows: CatalogReviewRow[]; truncated: boolean } | undefined;
  useRecord(recordKey: string): { summary: RecordSummary; dataJson: string; removed?: boolean } | null | undefined;
  prefetchRecord?: (recordKey: string) => void;
  searchText?: (query: string, kind: string, signal?: AbortSignal) => Promise<{ matches: { recordKey: string; title: string; snippet: string }[]; truncated: boolean }>;
  useDocuments(recordKey: string, cursor: string | null): DocumentPage | undefined;
  /**
   * The list's paperclip tooltip names, prepared on the server (a few names
   * rather than the notice); `null` once the record is gone. Absent for the
   * offline snapshot host, which reads its local files instead.
   */
  useDocumentTip?: (recordKey: string) => DocumentTipNames | null | undefined;
  /** Every published review row for the record (bounded); `truncated` when there were more. */
  useReview(recordKey: string): { rows: ReviewRow[]; truncated: boolean } | undefined;
  /**
   * The full code list for the commodity code picker, read once when the
   * picker first opens; null when this source has none (the demo, the older
   * hosted reader, a service not yet serving it). The picker then lists the
   * codes the loaded notices carry.
   */
  loadTaxonomy?: (scheme: "UNSPSC") => Promise<TaxonomyCodeList | null>;
  readDocument(document: StoredProcurementDocument, signal?: AbortSignal): Promise<ArrayBuffer>;
  /** Stable id for the shared file preview's cache. */
  previewId(document: StoredProcurementDocument): string;
};

export const ReaderSourceContext = createContext<ReaderSource | null>(null);

export function useReaderSource(): ReaderSource {
  const source = useContext(ReaderSourceContext);
  if (!source) throw new Error("The procurement reader needs a data source.");
  return source;
}

/**
 * A value that loads in steps the first time a component subscribes, then
 * stays: every reader of it shares one load. `read` throws the load's failure
 * to the page's error boundary rather than loading forever.
 */
export type Progressive<T> = { read: () => T | undefined; subscribe: (listener: () => void) => () => void };

export function progressive<T>(load: (emit: (value: T) => void) => Promise<void>): Progressive<T> {
  let value: T | undefined;
  let failure: { error: unknown } | null = null;
  let started = false;
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };
  return {
    read: () => { if (failure) throw failure.error; return value; },
    subscribe: (listener) => {
      listeners.add(listener);
      if (!started) {
        started = true;
        load((next) => { value = next; notify(); }).catch((error: unknown) => { failure = { error }; notify(); });
      }
      return () => { listeners.delete(listener); };
    },
  };
}

export function useProgressive<T>(store: Progressive<T>): T | undefined {
  return useSyncExternalStore(store.subscribe, store.read);
}
