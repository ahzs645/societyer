/**
 * One cached copy of a workspace's books and bank lines for the whole session.
 *
 * The dashboard card, the Financials page, the accounting workbench and every
 * report read the same snapshot instead of each downloading the ledger and
 * every bank line again. A snapshot is read once (its tables in parallel, in
 * pages of 1,000) and then kept fresh:
 *
 * - edits made on this screen arrive through transactions/transactionSnapshotSync.ts
 *   (shown at once, then re-read from the server line by line);
 * - every finance write moves the workspace's change counters
 *   (`financeSnapshots:revision`, one small document each screen follows).
 *   The counters list the entries and bank lines changed recently, so the
 *   snapshot re-reads just those; when more changed than the list holds, or
 *   accounts, funds, budgets or counterparties changed, the snapshot reloads
 *   in the background and keeps showing the old copy until the new one is in.
 *
 * Coming back to a page finds the snapshot already loaded; the counters say
 * whether anything changed meanwhile.
 */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useConvex, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import type { CommerceSourcePage, CommerceSourceTable } from "../../../../shared/commerceReports";
import type { CompleteBooks } from "./useCompleteBooks";
import type { FinanceRevision } from "../../../../shared/functions/financeSnapshots";
import { useCurrentUserId } from "../../../hooks/useCurrentUser";
import { goneAfterReread, mergeTransactionSnapshot, subscribeTransactionWrites } from "../transactions/transactionSnapshotSync";

type SourceRow = CommerceSourcePage["page"][number];
type Client = ReturnType<typeof useConvex>;

/** Rows per page of a snapshot read (the source query reads at most 8 MB a page). */
const PAGE_SIZE = 1000;
/** Ids per re-read of changed rows. */
const REREAD_CHUNK = 100;
/** A burst of changes is followed by one refresh, this long after the last. */
const SETTLE_MS = 400;

type Listener = () => void;

type BooksState = { books?: CompleteBooks; progress: number; error: string; loading: boolean };
type BankState = { rows?: SourceRow[]; fresh: ReadonlyMap<string, SourceRow>; pending: ReadonlyMap<string, Readonly<Record<string, unknown>>>; gone: ReadonlySet<string>; progress: number; error: string; loading: boolean };

type Entry = {
  client: Client;
  societyId: string;
  books: BooksState;
  bank: BankState;
  listeners: Set<Listener>;
  /** Counters the loaded copies are current to (null until known). */
  seen: { ledger: number | null; transactions: number | null; structure: number | null };
  latest: FinanceRevision | null;
  booksRun: number;
  bankRun: number;
  booksWanted: boolean;
  bankWanted: boolean;
  timer?: ReturnType<typeof setTimeout>;
  unsubscribeWrites?: () => void;
};

const entries = new Map<string, Entry>();

function entryFor(client: Client, societyId: string, userKey: string): Entry {
  const key = `${societyId}\u0001${userKey}`;
  let entry = entries.get(key);
  if (entry && entry.client !== client) {
    entry.unsubscribeWrites?.();
    entry = undefined;
  }
  if (!entry) {
    entry = {
      client,
      societyId,
      books: { progress: 0, error: "", loading: false },
      bank: { fresh: new Map(), pending: new Map(), gone: new Set(), progress: 0, error: "", loading: false },
      listeners: new Set(),
      seen: { ledger: null, transactions: null, structure: null },
      latest: null,
      booksRun: 0,
      bankRun: 0,
      booksWanted: false,
      bankWanted: false,
    };
    entry.unsubscribeWrites = subscribeTransactionWrites((event) => {
      if (event.societyId === societyId) onTransactionWrite(entry!, event);
    });
    entries.set(key, entry);
  }
  return entry;
}

function emit(entry: Entry) {
  for (const listener of [...entry.listeners]) listener();
}

function setBooks(entry: Entry, patch: Partial<BooksState>) {
  entry.books = { ...entry.books, ...patch };
  emit(entry);
}

function setBank(entry: Entry, patch: Partial<BankState>) {
  entry.bank = { ...entry.bank, ...patch };
  emit(entry);
}

/** Every page of one source table, in order. */
async function readTable(entry: Entry, args: { sourceTable: CommerceSourceTable; source?: "ledger" }, stale: () => boolean, onPage: (count: number) => void) {
  const rows: SourceRow[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  while (!stale()) {
    const page = (await entry.client.query(api.commerceReports.sourcePage, { societyId: entry.societyId, ...args, cursor, pageSize: PAGE_SIZE })) as CommerceSourcePage;
    rows.push(...page.page);
    onPage(page.page.length);
    if (page.isDone) break;
    if (!page.continueCursor || seen.has(page.continueCursor)) throw new Error("Loading stopped part way. Refresh to try again.");
    seen.add(page.continueCursor);
    cursor = page.continueCursor;
  }
  return rows;
}

const BOOK_TABLES = ["financialAccounts", "journalEntries", "journalLines", "accountingCounterparties", "budgets"] as const;

/** Read the whole books snapshot (its tables in parallel). `quiet` keeps the old copy on screen meanwhile. */
function loadBooks(entry: Entry, quiet: boolean) {
  const run = (entry.booksRun += 1);
  const stale = () => entry.booksRun !== run;
  const baseline = entry.latest;
  setBooks(entry, quiet && entry.books.books ? { loading: true, error: "" } : { books: undefined, progress: 0, loading: true, error: "" });
  let progress = 0;
  void Promise.all(
    BOOK_TABLES.map((sourceTable) => readTable(entry, { source: "ledger", sourceTable }, stale, (count) => {
      progress += count;
      if (!quiet && !stale()) setBooks(entry, { progress });
    })),
  )
    .then(([accounts, journalEntries, lines, counterparties, budgets]) => {
      if (stale()) return;
      entry.seen.ledger = baseline?.ledgerRevision ?? null;
      entry.seen.structure = baseline?.structureRevision ?? null;
      setBooks(entry, {
        loading: false,
        progress,
        books: {
          accounts: accounts as CompleteBooks["accounts"],
          entries: journalEntries as CompleteBooks["entries"],
          lines: lines as CompleteBooks["lines"],
          budgets,
          counterpartyNames: new Map(counterparties.map((row) => [String(row._id), String(row.name)])),
          loadedAtISO: new Date().toISOString(),
        },
      });
      // Changes made while it loaded.
      if (entry.latest) scheduleSync(entry);
    })
    .catch((cause: unknown) => {
      if (stale()) return;
      setBooks(entry, { loading: false, error: cause instanceof Error ? cause.message : "Could not load the complete ledger." });
    });
}

function loadBank(entry: Entry, quiet: boolean) {
  const run = (entry.bankRun += 1);
  const stale = () => entry.bankRun !== run;
  const baseline = entry.latest;
  setBank(entry, quiet && entry.bank.rows ? { loading: true, error: "" } : { rows: undefined, progress: 0, loading: true, error: "" });
  let progress = 0;
  void readTable(entry, { sourceTable: "financialTransactions" }, stale, (count) => {
    progress += count;
    if (!quiet && !stale()) setBank(entry, { progress });
  })
    .then((rows) => {
      if (stale()) return;
      entry.seen.transactions = baseline?.transactionRevision ?? null;
      const sorted = rows.sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(a._id).localeCompare(String(b._id)));
      setBank(entry, { rows: sorted, fresh: new Map(), gone: new Set(), progress: rows.length, loading: false });
      if (entry.latest) scheduleSync(entry);
    })
    .catch((cause: unknown) => {
      if (stale()) return;
      setBank(entry, { loading: false, error: cause instanceof Error ? cause.message : "Could not load transaction history." });
    });
}

/* ------------------------------------------------------------ keeping it fresh */

/** The ids changed after `since` up to the latest counter, or null when the list doesn't cover them all. */
function changedSince(changes: FinanceRevision["ledgerChanges"], since: number, latest: number): string[] | null {
  if (latest <= since) return [];
  const covered = changes.filter((change) => change.revision > since && change.revision <= latest);
  if (covered.length !== latest - since || covered.some((change) => change.all)) return null;
  return [...new Set(covered.flatMap((change) => change.ids))];
}

function scheduleSync(entry: Entry) {
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    entry.timer = undefined;
    void syncFromRevision(entry);
  }, SETTLE_MS);
}

async function syncFromRevision(entry: Entry) {
  const latest = entry.latest;
  if (!latest) return;
  // Books: changed entries re-read; anything else (or too much) reloads quietly.
  if (entry.books.books && !entry.books.loading) {
    const { ledger, structure } = entry.seen;
    if (ledger === null || structure === null) {
      entry.seen.ledger = latest.ledgerRevision;
      entry.seen.structure = latest.structureRevision;
    } else if (latest.structureRevision !== structure) {
      loadBooks(entry, true);
    } else if (latest.ledgerRevision !== ledger) {
      const ids = changedSince(latest.ledgerChanges, ledger, latest.ledgerRevision);
      if (ids === null) loadBooks(entry, true);
      else await rereadEntries(entry, ids, latest.ledgerRevision);
    }
  }
  if (entry.bank.rows && !entry.bank.loading) {
    const seen = entry.seen.transactions;
    if (seen === null) entry.seen.transactions = latest.transactionRevision;
    else if (latest.transactionRevision !== seen) {
      const ids = changedSince(latest.transactionChanges, seen, latest.transactionRevision);
      if (ids === null) loadBank(entry, true);
      else {
        entry.seen.transactions = latest.transactionRevision;
        await rereadTransactions(entry, ids);
      }
    }
  }
}

async function rereadEntries(entry: Entry, ids: readonly string[], revision: number) {
  const run = entry.booksRun;
  const chunks: string[][] = [];
  for (let index = 0; index < ids.length; index += REREAD_CHUNK) chunks.push(ids.slice(index, index + REREAD_CHUNK));
  try {
    const pages = await Promise.all(chunks.map((chunk) => entry.client.query(api.financeSnapshots.ledgerEntries, { societyId: entry.societyId, ids: chunk }) as Promise<{ entries: SourceRow[]; lines: SourceRow[]; missing: string[] }>));
    const books = entry.books.books;
    if (!books || run !== entry.booksRun) return;
    const touched = new Set(ids.map(String));
    const newEntries = pages.flatMap((page) => page.entries);
    const newLines = pages.flatMap((page) => page.lines);
    entry.seen.ledger = revision;
    setBooks(entry, {
      books: {
        ...books,
        entries: [...books.entries.filter((row) => !touched.has(String(row._id))), ...(newEntries as CompleteBooks["entries"])],
        lines: [...books.lines.filter((row) => !touched.has(String(row.journalEntryId))), ...(newLines as CompleteBooks["lines"])],
        loadedAtISO: new Date().toISOString(),
      },
    });
  } catch {
    loadBooks(entry, true);
  }
}

async function rereadTransactions(entry: Entry, ids: readonly string[]) {
  if (!ids.length) return;
  const chunks: string[][] = [];
  for (let index = 0; index < ids.length; index += 200) chunks.push(ids.slice(index, index + 200));
  try {
    const pages = await Promise.all(chunks.map((chunk) => entry.client.query(api.financeHome.transactionsByIds, { societyId: entry.societyId, ids: chunk }) as Promise<SourceRow[]>));
    const rows = pages.flat();
    const fresh = new Map(entry.bank.fresh);
    for (const row of rows) fresh.set(String(row._id), row);
    const removed = goneAfterReread(ids, rows);
    const gone = removed.length ? new Set([...entry.bank.gone, ...removed]) : entry.bank.gone;
    setBank(entry, { fresh, gone });
  } catch {
    loadBank(entry, true);
  }
}

/** Edits made on this screen: shown at once, then re-read (transactions/transactionSnapshotSync.ts). */
function onTransactionWrite(entry: Entry, event: Parameters<Parameters<typeof subscribeTransactionWrites>[0]>[0]) {
  if (event.phase === "reload") {
    if (entry.bank.rows) loadBank(entry, true);
    return;
  }
  const ids = [...new Set(event.ids.map(String))];
  if (event.phase === "pending") {
    if (!event.patch) return;
    const pending = new Map(entry.bank.pending);
    for (const id of ids) pending.set(id, { ...(pending.get(id) ?? {}), ...event.patch });
    setBank(entry, { pending });
    return;
  }
  const clear = () => {
    if (!ids.some((id) => entry.bank.pending.has(id))) return;
    const pending = new Map(entry.bank.pending);
    for (const id of ids) pending.delete(id);
    setBank(entry, { pending });
  };
  if (event.phase === "failed") {
    clear();
    return;
  }
  void rereadTransactions(entry, ids).finally(clear);
}

/* ------------------------------------------------------------ hooks */

function useEntry(societyId: string | undefined) {
  const client = useConvex();
  const userId = useCurrentUserId();
  return societyId ? entryFor(client, societyId, String(userId ?? "")) : null;
}

function useEntryState<T>(entry: Entry | null, read: (entry: Entry) => T, fallback: T): T {
  const subscribe = useCallback((listener: Listener) => {
    if (!entry) return () => undefined;
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
    };
  }, [entry]);
  return useSyncExternalStore(subscribe, () => (entry ? read(entry) : fallback), () => fallback);
}

/** Follow the workspace's change counters while a snapshot is on screen. */
function useRevisionFollower(entry: Entry | null, enabled: boolean) {
  const revision = useQuery(api.financeSnapshots.revision, entry && enabled ? { societyId: entry.societyId } : "skip") as FinanceRevision | undefined;
  useEffect(() => {
    if (!entry || !revision) return;
    entry.latest = revision;
    scheduleSync(entry);
  }, [entry, revision]);
}

const EMPTY_BOOKS: BooksState = { progress: 0, error: "", loading: false };
const EMPTY_BANK: BankState = { fresh: new Map(), pending: new Map(), gone: new Set(), progress: 0, error: "", loading: false };

/** The workspace's books, shared by every screen in this session. */
export function useCompleteBooks(societyId: string, enabled = true) {
  const entry = useEntry(societyId || undefined);
  const state = useEntryState(entry, (current) => current.books, EMPTY_BOOKS);
  useRevisionFollower(entry, enabled);
  useEffect(() => {
    if (!entry || !enabled) return;
    entry.booksWanted = true;
    if (!entry.books.books && !entry.books.loading) loadBooks(entry, false);
  }, [entry, enabled]);
  const refresh = useCallback(() => {
    if (entry) loadBooks(entry, true);
  }, [entry]);
  return { books: enabled ? state.books : undefined, progress: state.progress, error: enabled ? state.error : "", refresh };
}

/**
 * Every bank line of the workspace, shared by every screen in this session.
 * Lines being worked on (`watchIds`, the open side panel) stay live.
 */
export function useCompleteBankTransactions(societyId?: string, enabled = true, watchIds?: readonly string[]) {
  const entry = useEntry(societyId);
  const state = useEntryState(entry, (current) => current.bank, EMPTY_BANK);
  useRevisionFollower(entry, enabled);
  useEffect(() => {
    if (!entry || !enabled) return;
    entry.bankWanted = true;
    if (!entry.bank.rows && !entry.bank.loading) loadBank(entry, false);
  }, [entry, enabled]);
  const watchKey = [...new Set((watchIds ?? []).map(String))].slice(0, 20).join(",");
  const watched = useQuery(api.financeHome.transactionsByIds, entry && enabled && watchKey ? { societyId: entry.societyId, ids: watchKey.split(",") } : "skip") as SourceRow[] | undefined;
  useEffect(() => {
    if (!entry || !watched?.length) return;
    const fresh = new Map(entry.bank.fresh);
    for (const row of watched) fresh.set(String(row._id), row);
    setBank(entry, { fresh });
  }, [entry, watched]);
  const merged = useMemo(() => (state.rows ? mergeTransactionSnapshot(state.rows, state.fresh, state.pending, state.gone) : undefined), [state.rows, state.fresh, state.pending, state.gone]);
  const refresh = useCallback((options?: { quiet?: boolean }) => {
    if (entry) loadBank(entry, options?.quiet ?? true);
  }, [entry]);
  return { transactions: enabled ? merged : undefined, progress: state.progress, error: enabled ? state.error : "", refresh };
}
