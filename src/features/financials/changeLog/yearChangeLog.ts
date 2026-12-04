import type { ConvexReactClient } from "convex/react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { collectServerCsv, type CsvPage } from "./serverCsvExport";

/**
 * The hand-off pack's `change-log.csv`: every change to the books from the
 * first day of the fiscal year until now (so adjustments made after year end
 * are in it), exported on the server page by page. When the year has more
 * changes than one file can carry, the pack says so instead of failing.
 */
export async function yearChangeLogFiles(convex: ConvexReactClient, societyId: Id<"societies">, fiscalYearStart: string): Promise<Record<string, string>> {
  try {
    const { csv } = await collectServerCsv(async (cursor) =>
      (await convex.query(api.ledgerChanges.exportPage, { societyId, from: fiscalYearStart, cursor })) as CsvPage);
    return { "change-log.csv": csv };
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : "The change log could not be exported.";
    return { "change-log-not-included.txt": `The change log was not included: ${reason}\nExport it from Books, Change log, for a narrower date range.\n` };
  }
}
