import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { useConvex, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import type { CommerceSourcePage } from "../../../../shared/commerceReports";
import { goneAfterReread, mergeTransactionSnapshot, subscribeTransactionWrites } from "../transactions/transactionSnapshotSync";

/** A projected bank line, as `commerceReports:sourcePage` returns it. */
type Row = CommerceSourcePage["page"][number];

/**
 * Complete paginated transaction history. Consumers share one snapshot for graphs and export.
 * Edits made on the page show at once and are then re-read from the server
 * (transactions/transactionSnapshotSync.ts), so the snapshot never goes stale
 * after a change; `refresh({ quiet: true })` reloads without blanking the table.
 */
export function useCompleteBankTransactions(societyId?: string, enabled = true, watchIds?: readonly string[]) {
  const client = useConvex(), [revision, setRevision] = useState({ count: 0, quiet: false }), [transactions, setTransactions] = useState<Row[]>(), [progress, setProgress] = useState(0), [error, setError] = useState("");
  const [fresh, setFresh] = useState<ReadonlyMap<string, Row>>(() => new Map());
  const [pending, setPending] = useState<ReadonlyMap<string, Readonly<Record<string, unknown>>>>(() => new Map());
  // Lines re-read after a write and not found (deleted, or their import undone).
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());
  const quietRef = useRef(false);
  quietRef.current = revision.quiet;
  useEffect(() => {
    let cancelled = false;
    // A quiet refresh keeps the rows on screen until the new snapshot is in.
    if (!quietRef.current) { setTransactions(undefined); setProgress(0); }
    setError("");
    if (!societyId || !enabled) return () => { cancelled = true; };
    const run = async () => { const rows: Row[] = []; let cursor: string | null = null; const seen = new Set<string>(); do { if (cancelled) return; const page = await client.query(api.commerceReports.sourcePage, { societyId, sourceTable: "financialTransactions", cursor, pageSize: 200 }) as CommerceSourcePage; rows.push(...page.page); if (!cancelled && !quietRef.current) setProgress(rows.length); if (page.isDone) break; if (!page.continueCursor || seen.has(page.continueCursor)) throw new Error("Transaction pagination did not advance."); seen.add(page.continueCursor); cursor = page.continueCursor; } while (true); if (!cancelled) { setTransactions(rows.sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(a._id).localeCompare(String(b._id)))); setFresh(new Map()); setGone(new Set()); setProgress(rows.length); } };
    void run().catch((cause) => { if (!cancelled) setError(cause instanceof Error ? cause.message : "Could not load transaction history."); });
    return () => { cancelled = true; };
  }, [client, societyId, enabled, revision]);

  // Writes made on the page: show them now, then swap in the server's copy of those lines.
  useEffect(() => {
    if (!societyId || !enabled) return;
    return subscribeTransactionWrites((event) => {
      if (event.societyId !== societyId) return;
      // A batch change this screen can't name lines for: reload, keeping the rows on screen meanwhile.
      if (event.phase === "reload") {
        setRevision((value) => ({ count: value.count + 1, quiet: true }));
        return;
      }
      const ids = [...new Set(event.ids.map(String))];
      if (event.phase === "pending") {
        if (!event.patch) return;
        const patch = event.patch;
        setPending((current) => {
          const next = new Map(current);
          for (const id of ids) next.set(id, { ...(next.get(id) ?? {}), ...patch });
          return next;
        });
        return;
      }
      const clear = () => setPending((current) => {
        if (!ids.some((id) => current.has(id))) return current;
        const next = new Map(current);
        for (const id of ids) next.delete(id);
        return next;
      });
      if (event.phase === "failed") {
        clear();
        return;
      }
      const chunks: string[][] = [];
      for (let index = 0; index < ids.length; index += 200) chunks.push(ids.slice(index, index + 200));
      void Promise.all(chunks.map((chunk) => client.query(api.financeHome.transactionsByIds, { societyId, ids: chunk }) as Promise<Row[]>))
        .then((pages) => {
          const rows = pages.flat();
          setFresh((current) => {
            const next = new Map(current);
            for (const row of rows) next.set(String(row._id), row);
            return next;
          });
          const removed = goneAfterReread(ids, rows);
          if (removed.length) {
            setGone((current) => {
              const next = new Set(current);
              for (const id of removed) next.add(id);
              return next;
            });
          }
        })
        .catch(() => undefined)
        .finally(clear);
    });
  }, [client, societyId, enabled]);

  // Lines being worked on (the open side panel) stay live: any change to them, from any panel section, shows.
  const watchKey = [...new Set((watchIds ?? []).map(String))].slice(0, 20).join(",");
  const watched = useQuery(api.financeHome.transactionsByIds, societyId && enabled && watchKey ? { societyId, ids: watchKey.split(",") } : "skip") as Row[] | undefined;
  useEffect(() => {
    if (!watched?.length) return;
    setFresh((current) => {
      const next = new Map(current);
      for (const row of watched) next.set(String(row._id), row);
      return next;
    });
  }, [watched]);

  const merged = useMemo(() => (transactions ? mergeTransactionSnapshot(transactions, fresh, pending, gone) : undefined), [transactions, fresh, pending, gone]);
  const refresh = useCallback((options?: { quiet?: boolean }) => setRevision((value) => ({ count: value.count + 1, quiet: Boolean(options?.quiet) })), []);
  return { transactions: merged, progress, error, refresh };
}
