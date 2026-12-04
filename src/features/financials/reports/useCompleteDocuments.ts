import { useCallback, useEffect, useState } from "react";
import { useConvex } from "convex/react";
import { api } from "@/lib/convexApi";
import type { CommerceSourcePage } from "../../../../shared/commerceReports";

type SourceRow = CommerceSourcePage["page"][number];
export type CompleteDocuments = { rows: SourceRow[]; loadedAtISO: string };

/**
 * Every invoice (receivables) or bill (payables) of the workspace, read in
 * bounded pages through the report builder's source query, for the aging
 * reports. Like useCompleteBooks it keeps one snapshot until Refresh.
 */
export function useCompleteDocuments(societyId: string, kind: "receivable" | "payable") {
  const client = useConvex();
  const [revision, setRevision] = useState(0);
  const [documents, setDocuments] = useState<CompleteDocuments>();
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    setDocuments(undefined);
    setProgress(0);
    setError("");
    if (!societyId) return () => { cancelled = true; };
    const source = kind === "payable" ? "ap_aging" : "ar_aging";
    const sourceTable = kind === "payable" ? "bills" : "invoices";
    const run = async () => {
      const rows: SourceRow[] = [];
      const seen = new Set<string>();
      let cursor: string | null = null;
      while (!cancelled) {
        const page = (await client.query(api.commerceReports.sourcePage, { societyId, source, sourceTable, cursor, pageSize: 200 })) as CommerceSourcePage;
        rows.push(...page.page);
        if (!cancelled) setProgress((count) => count + page.page.length);
        if (page.isDone) break;
        if (!page.continueCursor || seen.has(page.continueCursor)) throw new Error("Loading stopped part way. Refresh to try again.");
        seen.add(page.continueCursor);
        cursor = page.continueCursor;
      }
      if (!cancelled) setDocuments({ rows, loadedAtISO: new Date().toISOString() });
    };
    void run().catch((cause) => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : "Could not load the documents.");
    });
    return () => { cancelled = true; };
  }, [client, societyId, kind, revision]);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  return { documents, progress, error, refresh };
}
