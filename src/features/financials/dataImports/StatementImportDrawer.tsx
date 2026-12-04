import { useCallback, useMemo, useState } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { api } from "@/lib/convexApi";
import { Money } from "../../../components/Money";
import { Banner, Drawer, Field } from "../../../components/ui";
import { useConfirm } from "../../../components/Modal";
import { formatDate, pluralize } from "../../../lib/format";
import {
  applyBankCsvMapping, cleanBankCsvMapping, detectBankCsv, KNOWN_BANK_LAYOUTS, validateBankCsvMapping,
  type BankCsvMapping, type SavedBankCsvMapping,
} from "../../../../shared/financeImport/bankCsv";
import { MAX_STATEMENT_LINES, type StatementLineStatus } from "../../../../shared/financeImport/bankImportPlan";
import { lastFourDigits, looksLikeOfx, parseOfx, type OfxFile } from "../../../../shared/financeImport/ofx";
import { BANK_FILE_LIMITS, normalizeHeader, stableHash } from "../../../../shared/financeImport/tabular";
import type {
  importStatementPortable, previewStatementPortable, StatementLineInput,
} from "../../../../shared/functions/bankImports";
import type { BankAccountRow, BankAccountsOverview } from "../banking/types";
import { booksErrorMessage } from "../settings/booksSettings";
import { CsvLayoutFields } from "./CsvLayoutFields";
import { ImportFilePicker } from "./ImportFilePicker";
import { readImportText } from "./readImportText";
import { ImportResultActions, StatementImportHistory, type StatementImportRecord } from "./ImportHistory";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";

type Account = Pick<BankAccountRow, "_id" | "name" | "currency">;
type CsvFile = ReturnType<typeof detectBankCsv>;
type DraftFile = { name: string; hash: string } & ({ format: "csv"; csv: CsvFile } | { format: "ofx" | "qfx" | "qbo"; file: OfxFile });
type Preview = Awaited<ReturnType<typeof previewStatementPortable>>;
type ImportResult = Awaited<ReturnType<typeof importStatementPortable>>;
type RecentImport = StatementImportRecord;
type Statement = {
  lines: StatementLineInput[];
  skipped: { row: number; reason: string }[];
  error?: string;
  currency?: string;
  balance?: number;
  balanceDate?: string;
};

const STATUS_LABELS: Record<StatementLineStatus, string> = {
  new: "New", duplicate: "Duplicate", possible_duplicate: "Possible duplicate", closed_books: "Closed books", invalid: "Invalid",
};
const DEFAULT_MAPPING: BankCsvMapping = {
  skipRows: 0, hasHeaderRow: false, dateColumn: -1, descriptionColumns: [], dateOrder: "auto", amountMode: "signed",
};

function prepare(file: DraftFile | null, mapping: BankCsvMapping | null, statementIndex: number): Statement | null {
  if (!file) return null;
  if (file.format !== "csv") {
    const statement = file.file.statements[statementIndex];
    return {
      lines: statement.transactions.map(({ name, fitId, checkNumber, referenceNumber, type, date, amountCents, description }) => ({
        date, amountCents, description,
        ...(name ? { payee: name } : {}), ...(fitId ? { fitId } : {}), ...(checkNumber ? { checkNumber } : {}),
        ...(referenceNumber ? { reference: referenceNumber } : {}), ...(type ? { type } : {}),
      })),
      skipped: [], currency: statement.currency, balance: statement.ledgerBalanceCents, balanceDate: statement.ledgerBalanceDate,
    };
  }
  if (!mapping) return null;
  const { rows, columnCount } = file.csv;
  const [error] = validateBankCsvMapping(mapping, columnCount);
  if (error) return { lines: [], skipped: [], error };
  const parsed = applyBankCsvMapping(rows, mapping);
  const header = mapping.hasHeaderRow ? rows[mapping.skipRows] : undefined;
  const currencies = new Set<string>();
  if (header) {
    for (const { sourceRow } of parsed.rows) {
      const row = rows[sourceRow - 1];
      const columns = mapping.amountMode === "split"
        ? [mapping.debitColumn, mapping.creditColumn]
        : [mapping.amountColumn !== undefined && row[mapping.amountColumn]?.trim() ? mapping.amountColumn : mapping.fallbackAmountColumn];
      for (const index of columns) {
        if (index === undefined || !row[index]?.trim()) continue;
        const code = /^([a-z]{3})\$$/.exec(normalizeHeader(header[index] ?? ""))?.[1];
        if (code) currencies.add(code.toUpperCase());
      }
    }
  }
  return {
    lines: parsed.rows.map(({ sourceRow: _sourceRow, ...line }) => line),
    skipped: parsed.skipped, currency: [...currencies][0],
    ...(currencies.size > 1 ? { error: "This file contains amounts in more than one currency. Export one currency at a time." } : {}),
  };
}

function StatementRows({ statement, preview, currency }: { statement: Statement; preview: Preview; currency: string }) {
  const visible = preview.lines.slice(0, 30);
  return (
    <>
      <div className="finance-import__table" role="region" aria-label="Statement preview" tabIndex={0}>
        <table>
          <thead><tr><th scope="col">Date</th><th scope="col">Description</th><th scope="col">Amount</th><th scope="col">Status</th></tr></thead>
          <tbody>
            {visible.map(({ index, status, reason }) => {
              const line = statement.lines[index];
              return (
                <tr key={index}>
                  <td>{formatDate(line.date)}</td><td>{line.description}</td>
                  <td><Money cents={line.amountCents} currency={currency} signDisplay="exceptZero" /></td>
                  <td title={reason}>{STATUS_LABELS[status]}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {visible.length < preview.lines.length && <p className="muted">Showing the first {visible.length} of {preview.lines.length} transactions.</p>}
    </>
  );
}

export function StatementImportDrawer({ account: initialAccount, societyId, onClose, onImported }: {
  account?: Account;
  societyId: string;
  onClose: () => void;
  onImported?: () => void;
}) {
  const convex = useConvex();
  const confirm = useConfirm();
  const { canWrite } = useFinancePermissions();
  const overview = useQuery(api.bankAccounts.overview, initialAccount ? "skip" : { societyId }) as BankAccountsOverview | undefined;
  const saved = useQuery(api.bankImports.csvMappings, { societyId }) as SavedBankCsvMapping[] | undefined;
  const importStatement = useMutation(api.bankImports.importStatement);
  const saveMapping = useMutation(api.bankImports.saveCsvMapping);
  const deleteMapping = useMutation(api.bankImports.removeCsvMapping);
  const [accountId, setAccountId] = useState(initialAccount?._id ?? "");
  const [file, setFile] = useState<DraftFile | null>(null);
  const [mapping, setMapping] = useState<BankCsvMapping | null>(null);
  const [layout, setLayout] = useState("auto");
  const [layoutName, setLayoutName] = useState("");
  const [editLayout, setEditLayout] = useState(false);
  const [statementIndex, setStatementIndex] = useState(0);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [includePossible, setIncludePossible] = useState(false);
  const [busy, setBusy] = useState<"read" | "review" | "import" | "layout" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [result, setResult] = useState<ImportResult | null>(null);

  const recent = useQuery(api.bankImports.recentImports, accountId ? { societyId, accountId, limit: 8 } : "skip") as RecentImport[] | undefined;
  const available = overview?.rows.filter((row) => !row.archived);
  const account = initialAccount ?? available?.find((row) => row._id === accountId);
  const csv = file?.format === "csv" ? file.csv : null;
  const statement = useMemo(() => prepare(file, mapping, statementIndex), [file, mapping, statementIndex]);
  const currency = statement?.currency ?? account?.currency ?? "CAD";
  const tooMany = Boolean(statement && statement.lines.length > MAX_STATEMENT_LINES);
  const count = preview ? preview.counts.new + (includePossible ? preview.counts.possible_duplicate : 0) : 0;
  const close = useCallback(() => { if (busy !== "import" && busy !== "layout") onClose(); }, [busy, onClose]);

  const clearReview = () => {
    setPreview(null);
    setResult(null);
    setIncludePossible(false);
    setError("");
    setNotice("");
  };
  const read = async (selected: File) => {
    clearReview();
    setFile(null);
    setBusy("read");
    try {
      if (selected.size > BANK_FILE_LIMITS.maxChars) throw new Error("Choose a statement file under 5 MB.");
      const text = await readImportText(selected);
      const common = { name: selected.name, hash: stableHash(text) };
      if (looksLikeOfx(text)) {
        const extension = selected.name.toLowerCase().split(".").pop();
        const format = extension === "qfx" || extension === "qbo" ? extension : "ofx";
        setFile({ ...common, format, file: parseOfx(text) });
        setStatementIndex(0);
      } else {
        if (/\.(ofx|qfx|qbo)$/i.test(selected.name)) throw new Error("The file does not contain an OFX statement.");
        const detected = detectBankCsv(text, saved);
        setFile({ ...common, format: "csv", csv: detected });
        setLayout("auto");
        setMapping(detected.mapping ?? DEFAULT_MAPPING);
        setLayoutName(detected.source === "saved" ? detected.label : "");
        setEditLayout(!detected.mapping);
      }
    } catch (cause) {
      setError(booksErrorMessage(cause) ?? "Could not read the statement.");
    } finally {
      setBusy(null);
    }
  };

  const selectLayout = (value: string) => {
    if (!csv) return;
    clearReview();
    setLayout(value);
    const known = KNOWN_BANK_LAYOUTS.find((entry) => entry.id === value);
    if (value === "auto") setMapping(csv.mapping ?? DEFAULT_MAPPING);
    else if (known) setMapping(known.mapping);
    setEditLayout(value === "custom" || (value === "auto" && !csv.mapping));
  };

  const submit = async () => {
    if (!file || !account || !statement?.lines.length) return;
    setError("");
    setBusy(preview ? "import" : "review");
    const args = {
      societyId, accountId: account._id, lines: statement.lines,
      fileHash: file.format === "csv" ? file.hash : `${file.hash}-${statementIndex}`,
      ...(statement.currency ? { currency: statement.currency } : {}),
    };
    try {
      if (!preview) {
        setPreview(await convex.query(api.bankImports.previewStatement, args) as Preview);
        return;
      }
      const savedResult: ImportResult = await importStatement({
        ...args, format: file.format, fileName: file.name, includePossibleDuplicates: includePossible,
        ...(csv ? { layout: layout === "auto" ? csv.layoutId ?? csv.source : layout } : {}),
        ...(statement.balance !== undefined ? { statementBalanceCents: statement.balance } : {}),
        ...(statement.balanceDate ? { statementBalanceDate: statement.balanceDate } : {}),
      });
      setResult(savedResult);
      onImported?.();
    } catch (cause) {
      setError(booksErrorMessage(cause) ?? "The statement could not be processed.");
    } finally {
      setBusy(null);
    }
  };

  const saveLayout = async () => {
    if (!csv || !mapping) return;
    setBusy("layout");
    setNotice("");
    setError("");
    try {
      await saveMapping({
        societyId, name: layoutName.trim(), signature: csv.signature, mapping: cleanBankCsvMapping(mapping), columnCount: csv.columnCount,
        ...(accountId ? { accountId } : {}),
      });
      setNotice(`Saved “${layoutName.trim()}” for CSV files with these columns.`);
    } catch (cause) {
      setError(booksErrorMessage(cause) ?? "Could not save the layout.");
    } finally {
      setBusy(null);
    }
  };

  const removeLayout = async (entry: SavedBankCsvMapping) => {
    if (!(await confirm({ title: `Remove “${entry.name}”?`, message: "Future statements with these columns will use automatic detection.", confirmLabel: "Remove layout", tone: "warn" }))) return;
    setBusy("layout");
    setError("");
    setNotice("");
    try {
      await deleteMapping({ id: entry._id });
      setNotice(`Removed “${entry.name}”.`);
    } catch (cause) {
      setError(booksErrorMessage(cause) ?? "Could not remove the layout.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Drawer open title={initialAccount ? `Import statement into ${initialAccount.name}` : "Import bank statement"} onClose={close} size="wide"
      bodyClassName="finance-import__stack" footer={
        <>
          <button type="button" className="btn" onClick={close} disabled={busy === "import" || busy === "layout"}>{result ? "Done" : "Close"}</button>
          {!result && (
            <button type="button" className="btn btn--accent" disabled={Boolean(busy || !account || !statement?.lines.length || statement.error || tooMany || (preview && (!count || preview.currencyError)))} onClick={() => void submit()}>
              {busy === "review" ? "Checking…" : busy === "import" ? "Importing…" : preview ? count ? `Import ${pluralize(count, "transaction")}` : "Import transactions" : "Review statement"}
            </button>
          )}
        </>
      }>
      <p className="muted">Choose an OFX, QFX, QBO or CSV download from your bank or card provider. Review the transactions before importing.</p>
      {!initialAccount && (
        <Field label="Bank or card account" required>
          <select className="input" value={accountId} disabled={Boolean(busy) || !available?.length} onChange={(event) => { setAccountId(event.target.value); clearReview(); }}>
            <option value="">{available ? "Choose an account" : "Loading accounts…"}</option>
            {available?.map((row) => <option key={row._id} value={row._id}>{row.name} ({row.currency})</option>)}
          </select>
        </Field>
      )}
      {available?.length === 0 && <p>Add a bank or card account before importing. <Link to="/app/financials/accounts?intent=new-account">Add an account</Link></p>}
      <ImportFilePicker name={file?.name} accept=".ofx,.qfx,.qbo,.csv,text/csv" disabled={Boolean(busy) || !saved} onFile={(selected) => void read(selected)} />
      {!csv && file && file.format !== "csv" && (
        <>
          {file.file.statements.length > 1 && (
            <Field label="Statement in this file">
              <select className="input" value={statementIndex} disabled={Boolean(busy)} onChange={(event) => { setStatementIndex(Number(event.target.value)); clearReview(); }}>
                {file.file.statements.map((entry, index) => (
                  <option key={index} value={index}>{index + 1}. {entry.kind === "creditcard" ? "Card" : "Bank"} {lastFourDigits(entry.accountId) ?? ""} · {entry.currency ?? "Currency unspecified"}</option>
                ))}
              </select>
            </Field>
          )}
          {file.file.warnings.map((warning) => <Banner key={warning} tone="warn">{warning}</Banner>)}
        </>
      )}
      {csv && mapping && (
        <fieldset className="finance-import__fieldset finance-import__stack" disabled={Boolean(busy)}>
          <legend>CSV layout</legend>
          <Field label="Use layout">
            <select className="input" value={layout} onChange={(event) => selectLayout(event.target.value)}>
              <option value="auto">{csv.label}</option>
              {KNOWN_BANK_LAYOUTS.filter((entry) => entry.id !== csv.layoutId).map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
              <option value="custom">Map columns manually</option>
            </select>
          </Field>
          <button type="button" className="btn btn--sm" aria-expanded={editLayout} onClick={() => setEditLayout(!editLayout)}>{editLayout ? "Hide columns" : "Edit columns"}</button>
          {editLayout && <CsvLayoutFields csv={csv} mapping={mapping} onChange={(next) => { setMapping(next); setLayout("custom"); clearReview(); }} />}
          {editLayout && (
            <div className="finance-import__grid">
              <Field label="Name to save this layout">
                <input className="input" value={layoutName} maxLength={80} onChange={(event) => setLayoutName(event.target.value)} placeholder="e.g. Chequing export" />
              </Field>
              <button className="btn" type="button" disabled={!layoutName.trim() || validateBankCsvMapping(mapping, csv.columnCount).length > 0} onClick={() => void saveLayout()}>Save layout</button>
            </div>
          )}
        </fieldset>
      )}
      {busy === "read" && <p role="status">Reading statement…</p>}
      {error && <Banner tone="danger">{error}</Banner>}
      {notice && <Banner tone="success">{notice}</Banner>}
      {statement?.error && <Banner tone="warn">{statement.error}</Banner>}
      {statement && !statement.lines.length && !statement.error && <Banner tone="warn">No transactions were found. Check the file or column layout.</Banner>}
      {tooMany && <Banner tone="warn">Choose a statement with at most {MAX_STATEMENT_LINES.toLocaleString("en-CA")} transactions.</Banner>}
      {statement && statement.lines.length > 0 && !preview && <p role="status">{pluralize(statement.lines.length, "transaction")} ready to review{statement.currency ? ` in ${currency}` : ""}.</p>}
      {statement?.skipped.length ? (
        <details><summary>{pluralize(statement.skipped.length, "unreadable row")}</summary>
          <ul>{statement.skipped.slice(0, 15).map(({ row, reason }) => <li key={row}>Row {row} · {reason}</li>)}</ul>
          {statement.skipped.length > 15 && <p className="muted">Showing the first 15 rows.</p>}
        </details>
      ) : null}
      {preview && statement && !result && (
        <section className="finance-import__stack" aria-label="Review statement">
          {preview.currencyError && <Banner tone="danger">{preview.currencyError}</Banner>}
          {preview.routed && <Banner tone="info">This account was merged. The transactions will go into {preview.account.name}.</Banner>}
          {preview.previousImport && <Banner tone="info">This file was previously imported on {formatDate(preview.previousImport.createdAtISO.slice(0, 10))}.</Banner>}
          <dl className="finance-import__metrics">
            {Object.entries(STATUS_LABELS).map(([status, label]) => (
              <div key={status}><dt>{label}</dt><dd>{preview.counts[status as StatementLineStatus]}</dd></div>
            ))}
            {statement.balance !== undefined && <div><dt>Closing balance{statement.balanceDate ? ` · ${formatDate(statement.balanceDate)}` : ""}</dt><dd><Money cents={statement.balance} currency={currency} /></dd></div>}
          </dl>
          {preview.counts.possible_duplicate > 0 && (
            <label className="finance-import__check"><input type="checkbox" checked={includePossible} disabled={Boolean(busy)} onChange={(event) => setIncludePossible(event.target.checked)} /> Include possible duplicates</label>
          )}
          <StatementRows statement={statement} preview={preview} currency={currency} />
        </section>
      )}
      {result && (
        <Banner tone="success" title={`Imported ${pluralize(result.inserted, "transaction")}`}>
          {result.accountName} · {result.categorized} categorized by rules · {result.duplicates + result.possibleDuplicates} duplicates skipped · {result.closedBooks} in closed books · {result.invalid} invalid
        </Banner>
      )}
      {result && file && <ImportResultActions result={{ ...result, importId: String(result.importId) }} fileName={file.name} onUndone={onImported} onNavigate={onClose} />}
      {Boolean(saved?.length) && (
        <details><summary>Saved CSV layouts ({saved?.length})</summary>
          <ul className="finance-import__history">
            {saved?.map((entry) => <li key={entry._id}><span>{entry.name}</span><button className="btn btn--sm" type="button" disabled={Boolean(busy)} aria-label={`Remove layout ${entry.name}`} onClick={() => void removeLayout(entry)}>Remove</button></li>)}
          </ul>
        </details>
      )}
      {Boolean(recent?.length) && accountId && (
        <details open={Boolean(recent?.some((entry) => entry.undoJob?.status === "running" || entry.undoJob?.status === "blocked"))}>
          <summary>Recent statement imports</summary>
          <StatementImportHistory societyId={societyId} accountId={accountId} canWrite={canWrite} />
        </details>
      )}
    </Drawer>
  );
}
