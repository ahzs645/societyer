import { AUDIT_EXPORT_MAX_PAGES } from "../../../../shared/auditExport";

export type CsvPage = { csv: string; rowCount: number; nextCursor: string | null };

/**
 * Run a server-side CSV export to the end: each call returns one bounded page
 * of CSV text produced on the server, and the pages are joined in order. Stops
 * with a plain message when the filters match more than one export can carry.
 */
export async function collectServerCsv(
  fetchPage: (cursor: string | null) => Promise<CsvPage>,
  onProgress?: (rows: number) => void,
): Promise<{ csv: string; rows: number }> {
  const parts: string[] = [];
  let rows = 0;
  let cursor: string | null = null;
  for (let page = 0; page < AUDIT_EXPORT_MAX_PAGES; page += 1) {
    const result: CsvPage = await fetchPage(cursor);
    parts.push(result.csv);
    rows += result.rowCount;
    onProgress?.(rows);
    if (!result.nextCursor) return { csv: parts.join(""), rows };
    cursor = result.nextCursor;
  }
  throw new Error("Too many entries match these filters for one file. Narrow the date range and export again.");
}

export function downloadCsvText(csv: string, filename: string) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
