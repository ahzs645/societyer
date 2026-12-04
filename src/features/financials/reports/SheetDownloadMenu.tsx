import { useState } from "react";
import { Download, FileSpreadsheet, FileText } from "lucide-react";
import { Menu, type MenuItem } from "../../../components/Menu";
import { useToast } from "../../../components/Toast";
import { downloadTableExport, rememberExportFormat, type TableExportFormat } from "../../../lib/tableExport";
import { sheetTextRows } from "../../../lib/xlsx/textRows";
import type { XlsxSheet } from "../../../lib/xlsx/types";

/**
 * Excel and CSV items for a report built as a sheet, for a page that lists
 * them in its own menu (a page header's "More"). The sheet is built only when
 * a format is picked.
 */
export function useSheetDownloadItems(fileName: string, sheet: (() => XlsxSheet) | undefined, labelPrefix = "Download"): MenuItem[] {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async (format: TableExportFormat) => {
    if (busy || !sheet) return;
    setBusy(true);
    try {
      const built = sheet();
      const name = await downloadTableExport(fileName, format, { title: built.title?.[0] ?? fileName, textRows: () => sheetTextRows(built), sheet: () => built });
      rememberExportFormat(format);
      toast.success("Downloaded", name);
    } catch (error) {
      toast.error("Download failed", error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };
  return [
    { id: "xlsx", label: `${labelPrefix} Excel (.xlsx)`, icon: <FileSpreadsheet size={14} />, disabled: busy || !sheet, onSelect: () => void run("xlsx") },
    { id: "csv", label: `${labelPrefix} CSV`, icon: <FileText size={14} />, disabled: busy || !sheet, onSelect: () => void run("csv") },
  ];
}

/**
 * Excel / CSV download of a report built as a sheet (the general ledger, the
 * aging reports, the chart of accounts). The sheet is built only when a format
 * is picked, so a long report costs nothing until it is downloaded.
 */
export function SheetDownloadMenu({ fileName, sheet, label, disabled }: { fileName: string; sheet: (() => XlsxSheet) | undefined; label: string; disabled?: boolean }) {
  const items = useSheetDownloadItems(fileName, sheet, "");
  const busy = items.some((item) => item.disabled) && Boolean(sheet);
  return (
    <Menu
      align="right"
      trigger={
        <button type="button" className="btn btn--ghost btn--sm" disabled={disabled || !sheet || busy} aria-label={label} aria-busy={busy || undefined}>
          <Download size={14} aria-hidden="true" /> Download
        </button>
      }
      sections={[{ id: "download", items: items.map((item) => ({ ...item, label: String(item.label).trim() })) }]}
    />
  );
}
