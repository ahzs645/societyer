import { useCallback, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { api } from "@/lib/convexApi";
import { Banner, Drawer, Field } from "../../../components/ui";
import { useConfirm } from "../../../components/Modal";
import { useCurrentUserId } from "../../../hooks/useCurrentUser";
import { formatDate, pluralize } from "../../../lib/format";
import {
  BOOKS_SYSTEM_LABELS, looksLikeChart, parseChartRows, parseLedgerRows,
  type BooksSystem, type ChartFileParse, type LedgerFileParse,
} from "../../../../shared/financeImport/ledgerFile";
import { BOOKS_FILE_LIMITS, parseCsv, stableHash } from "../../../../shared/financeImport/tabular";
import type { contextPortable } from "../../../../shared/functions/booksImport";
import { booksErrorMessage } from "../settings/booksSettings";
import { ImportFilePicker } from "./ImportFilePicker";
import { readImportText } from "./readImportText";
import { BooksImportReview } from "./BooksImportReview";

type BooksContext = Awaited<ReturnType<typeof contextPortable>>;
export type BooksFile = { name: string; hash: string; parsed: ChartFileParse | LedgerFileParse };

const EXPORT_HINT: Record<BooksSystem, string> = {
  quickbooks: "Use the Account List, General Ledger or Journal report.",
  xero: "Use the Chart of Accounts, General Ledger Detail or Journal report.",
  wave: "Use the Account Transactions export or an account list with account names and types.",
};

export function BooksImportDrawer({ societyId, canImport, onClose }: { societyId: string; canImport: boolean; onClose: () => void }) {
  const actingUserId = useCurrentUserId() ?? undefined;
  const confirm = useConfirm();
  const undo = useMutation(api.booksImport.undo);
  const [system, setSystem] = useState<BooksSystem | "">("");
  const [file, setFile] = useState<BooksFile | null>(null);
  const [reading, setReading] = useState(false);
  const [undoing, setUndoing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [undoNotice, setUndoNotice] = useState("");
  const ctx = useQuery(api.booksImport.context, { societyId, system: system || "quickbooks" }) as BooksContext | undefined;
  const close = useCallback(() => { if (!busy && !undoing) onClose(); }, [busy, undoing, onClose]);

  const read = async (selected: File) => {
    setError("");
    setFile(null);
    setReading(true);
    try {
      if (/\.xlsx?$/i.test(selected.name)) throw new Error("Save the report sheet as CSV before importing it.");
      if (selected.size > BOOKS_FILE_LIMITS.maxChars) throw new Error("Choose a report file under 20 MB.");
      const text = await readImportText(selected);
      const rows = parseCsv(text, BOOKS_FILE_LIMITS);
      const parsed = looksLikeChart(rows) ? parseChartRows(rows) : parseLedgerRows(rows);
      if (!parsed.accounts.length) throw new Error("No accounts were found in the report.");
      setSystem(parsed.systemGuess ?? "");
      setFile({ name: selected.name, hash: stableHash(text), parsed });
    } catch (cause) {
      setError(booksErrorMessage(cause) ?? "Could not read the export.");
    } finally {
      setReading(false);
    }
  };

  const reverse = async (id: string, name: string) => {
    if (!(await confirm({
      title: `Undo ${name}?`,
      message: "This voids the journal entries from this import, including any opening balance entry it posted. Accounts and saved mappings created during import stay in the chart.",
      confirmLabel: "Void imported entries",
      tone: "warn",
    }))) return;
    setUndoNotice("");
    setError("");
    setUndoing(id);
    try {
      let total = 0;
      let remaining: number;
      do {
        const result: { voided: number; remaining: number } = await undo({ societyId, importId: id, ...(actingUserId ? { actingUserId } : {}) });
        total += result.voided;
        remaining = result.remaining;
      } while (remaining > 0);
      setUndoNotice(`Voided ${pluralize(total, "journal entry", "journal entries")} from ${name}.`);
    } catch (cause) {
      setError(booksErrorMessage(cause) ?? "Could not undo this import.");
    } finally {
      setUndoing(null);
    }
  };

  return (
    <Drawer open title={canImport ? "Import books" : "Books import history"} size="wide" bodyClassName="finance-import__stack" onClose={close}
      footer={<button type="button" className="btn" onClick={close} disabled={busy || Boolean(undoing)}>Close</button>}>
      {canImport && (
        <>
          <p className="muted">Choose a chart of accounts, general ledger, journal or Wave Account Transactions export in CSV or TSV. If the report downloads as Excel, save the report sheet as CSV first.</p>
          <ImportFilePicker accept=".csv,.tsv,text/csv,text/tab-separated-values" name={file?.name} disabled={busy || reading || Boolean(undoing)} onFile={(selected) => void read(selected)} />
          {file && (
            <Field label="Source software" required hint={system ? EXPORT_HINT[system] : "Choose the software where you exported this file."}>
              <select className="input" value={system} disabled={busy || reading || Boolean(undoing)} onChange={(event) => setSystem(event.target.value as BooksSystem | "")}>
                <option value="">Choose software</option>
                {Object.entries(BOOKS_SYSTEM_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </Field>
          )}
          {reading && <p role="status">Reading export…</p>}
        </>
      )}
      {error && <Banner tone="danger">{error}</Banner>}
      {undoNotice && <Banner tone="success">{undoNotice}</Banner>}
      {!ctx && <p role="status">Loading the chart and import history…</p>}
      {canImport && system && file && ctx && (
        <BooksImportReview
          key={`${file.hash}-${system}`}
          file={file}
          context={ctx}
          system={system}
          societyId={societyId}
          actingUserId={actingUserId}
          disabled={Boolean(undoing)}
          onBusy={setBusy}
        />
      )}
      <section className="finance-import__stack" aria-label="Books import history">
        <h3>Recent books imports</h3>
        {ctx?.imports.length === 0 && <p className="muted">No books imports yet.</p>}
        <ul className="finance-import__history">
          {ctx?.imports.map((entry) => (
            <li key={entry._id}>
              <div>
                <strong>{entry.fileName}</strong>
                <p className="muted">{BOOKS_SYSTEM_LABELS[entry.system as BooksSystem] ?? entry.system} · {formatDate(entry.createdAtISO.slice(0, 10))} · {entry.status === "undone" ? "Undone" : entry.status === "in_progress" ? "Incomplete" : "Completed"}</p>
                <p className="muted">{entry.kind === "chart" ? pluralize(entry.accountsCreated, "account") + " created" : pluralize(entry.entriesPosted, "journal entry", "journal entries") + " posted"}</p>
                {entry.status === "in_progress" && <p className="muted">Reopen the file to post any remaining entries, or undo entries from this run.</p>}
              </div>
              {canImport && entry.kind === "ledger" && entry.status !== "undone" && (
                <button type="button" className="btn btn--sm" aria-label={`Undo ${entry.fileName}`} disabled={busy || Boolean(undoing)} onClick={() => void reverse(entry._id, entry.fileName)}>
                  {undoing === entry._id ? "Undoing…" : "Undo"}
                </button>
              )}
            </li>
          ))}
        </ul>
        {ctx?.imports.some((entry) => entry.entriesPosted > 0) && <Link to="/app/financials/journal-entries">Open journal entries</Link>}
      </section>
    </Drawer>
  );
}
