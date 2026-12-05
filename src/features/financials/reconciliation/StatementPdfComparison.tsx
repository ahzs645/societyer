import { useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Link, useNavigate } from "react-router-dom";
import { FileCheck2, FilePlus2, FileWarning, Undo2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { FIELD_TYPES, RecordListTable, RecordTableEmpty, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import { Banner } from "../../../components/ui";
import { Money } from "../../../components/Money";
import { Tabs } from "../../../components/primitives";
import { useConfirm } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { formatDate, pluralize } from "../../../lib/format";
import { statementRangeLabel } from "../../../../shared/reconciliationPeriods";
import type { ComparableBankLine, StoredStatementLine } from "../../../../shared/statementPdf";
import { useUndoImport, type StatementImportRecord } from "../dataImports/ImportHistory";
import { importLinesHref } from "../transactions/transactionFilters";
import type { StatementData, StatementPdfData } from "./types";

type CompareTab = "missing" | "extra" | "amounts";

const MISSING_TABLE = staticRecordTable({
  id: "reconciliation:pdf-missing",
  nameSingular: "statementPdfMissingLine",
  namePlural: "statementPdfMissingLines",
  labelSingular: "Statement line",
  labelPlural: "Statement lines",
  labelIdentifierFieldName: "description",
  viewName: "On the statement only",
  sorts: [{ field: "date", direction: "asc" }],
  fields: [
    { name: "description", label: "On the statement", fieldType: FIELD_TYPES.TEXT, size: 280, config: { groupable: false } },
    { name: "date", label: "Date", fieldType: FIELD_TYPES.DATE, size: 120 },
    { name: "amountCents", label: "Amount", fieldType: FIELD_TYPES.CURRENCY, size: 130, config: { isCents: true } },
  ],
});

const EXTRA_TABLE = staticRecordTable({
  id: "reconciliation:pdf-not-on-statement",
  nameSingular: "statementPdfExtraLine",
  namePlural: "statementPdfExtraLines",
  labelSingular: "Bank line",
  labelPlural: "Bank lines",
  labelIdentifierFieldName: "description",
  viewName: "Not on the statement",
  sorts: [{ field: "date", direction: "asc" }],
  fields: [
    { name: "description", label: "Bank line", fieldType: FIELD_TYPES.TEXT, size: 280, config: { groupable: false } },
    { name: "date", label: "Date", fieldType: FIELD_TYPES.DATE, size: 120 },
    { name: "amountCents", label: "Amount", fieldType: FIELD_TYPES.CURRENCY, size: 130, config: { isCents: true } },
  ],
});

const AMOUNTS_TABLE = staticRecordTable({
  id: "reconciliation:pdf-amounts",
  nameSingular: "statementPdfAmountDifference",
  namePlural: "statementPdfAmountDifferences",
  labelSingular: "Amount difference",
  labelPlural: "Amount differences",
  labelIdentifierFieldName: "description",
  viewName: "Different amounts",
  sorts: [{ field: "date", direction: "asc" }],
  fields: [
    { name: "description", label: "Bank line", fieldType: FIELD_TYPES.TEXT, size: 240, config: { groupable: false } },
    { name: "date", label: "Date", fieldType: FIELD_TYPES.DATE, size: 120 },
    { name: "statementCents", label: "On the statement", fieldType: FIELD_TYPES.CURRENCY, size: 140, config: { isCents: true } },
    { name: "amountCents", label: "Bank line", fieldType: FIELD_TYPES.CURRENCY, size: 130, config: { isCents: true } },
    { name: "differenceCents", label: "Difference", fieldType: FIELD_TYPES.CURRENCY, size: 130, config: { isCents: true } },
  ],
});

type MissingRecord = StoredStatementLine & { _id: string };
type ExtraRecord = ComparableBankLine;
type AmountRecord = ComparableBankLine & { statementCents: number; statementDescription: string; differenceCents: number };

const CHECK_TEXT: Record<string, string> = {
  off: "The lines read from the PDF didn't add up to its closing balance, so they weren't compared. The period and balances were still used.",
  no_lines: "No transaction lines could be read from the PDF, so there is nothing to compare.",
  no_balances: "The PDF didn't print both an opening and a closing balance, so its lines couldn't be checked and weren't compared.",
};

/**
 * "Compared with the statement PDF": the lines read from the statement the
 * reconciliation was started from, against the bank lines in the account
 * for its dates. Three lists (on the statement only, not on the statement,
 * different amounts) and, while the statement is open, one step to add the
 * missing lines as bank lines, marked as coming from this statement so the
 * import can be undone. It lists only: nothing is ticked off from the PDF.
 */
export function StatementPdfComparison({ data, societyId, canWrite }: { data: StatementData; societyId: string; canWrite: boolean }) {
  const pdf = data.statementPdf as StatementPdfData;
  const comparison = pdf.comparison;
  const currency = data.account.currency;
  const open = data.period.status === "in_progress";
  const [tab, setTab] = useState<CompareTab>("missing");
  const [busy, setBusy] = useState(false);
  const importStatement = useMutation(api.bankImports.importStatement);
  const recent = useQuery(api.bankImports.recentImports, { societyId: societyId as Id<"societies">, accountId: data.account._id as Id<"financialAccounts">, limit: 40 }) as Array<StatementImportRecord & { reconciliationPeriodId?: string }> | undefined;
  const undoImport = useUndoImport();
  const confirm = useConfirm();
  const toast = useToast();
  const navigate = useNavigate();

  const missing = useMemo<MissingRecord[]>(() => (comparison?.missing ?? []).map((line, index) => ({ ...line, _id: `missing-${index}` })), [comparison]);
  const extra = useMemo<ExtraRecord[]>(() => comparison?.notOnStatement ?? [], [comparison]);
  const amounts = useMemo<AmountRecord[]>(
    () => (comparison?.amountMismatches ?? []).map((entry) => ({ ...entry.bank, statementCents: entry.statement.amountCents, statementDescription: entry.statement.description, differenceCents: entry.differenceCents })),
    [comparison],
  );
  const added = (recent ?? []).filter((row) => row.reconciliationPeriodId === data.period._id && !row.undoneAtISO && row.inserted > 0);
  const lineHref = (id: string) => `/app/financials?tab=transactions&transaction=${encodeURIComponent(id)}`;
  const source = [pdf.fileName, pdf.institution, pdf.accountDigits ? `•••• ${pdf.accountDigits}` : null].filter(Boolean).join(" · ");
  const noBankLines = comparison ? comparison.bankLineCount === 0 : false;

  const addMissing = async () => {
    if (!comparison || !missing.length) return;
    const ok = await confirm({
      title: noBankLines ? `Import ${pluralize(missing.length, "line")} from the statement?` : missing.length === 1 ? "Add the missing line as a bank line?" : `Add the ${missing.length} missing lines as bank lines?`,
      message: `${noBankLines ? "This account has no bank lines for these dates yet. " : ""}The ${missing.length === 1 ? "line is" : "lines are"} added to ${data.account.name} as read from ${pdf.fileName}, then categorized and posted like any imported line. Nothing is ticked off: match ${missing.length === 1 ? "it" : "them"} as usual. You can undo the import.`,
      confirmLabel: noBankLines ? "Import lines" : "Add lines",
    });
    if (!ok) return;
    setBusy(true);
    try {
      const result = (await importStatement({
        societyId: societyId as Id<"societies">,
        accountId: data.account._id as Id<"financialAccounts">,
        format: "pdf",
        fileName: pdf.fileName,
        reconciliationPeriodId: data.period._id as Id<"reconciliationPeriods">,
        lines: missing.map((line) => ({ date: line.date, description: line.description, amountCents: line.amountCents })),
      })) as { inserted: number; duplicates: number; possibleDuplicates: number; closedBooks: number };
      const skipped = result.duplicates + result.possibleDuplicates + result.closedBooks;
      toast.success(`Added ${pluralize(result.inserted, "bank line")} from the statement`, skipped ? `${pluralize(skipped, "line")} looked like lines already on the account or fell in closed books, and weren't added.` : "They're listed on this statement, where the import can be undone.");
    } catch (error) {
      toast.error("Could not add the lines", error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card recon-pdf-compare" aria-labelledby="recon-pdf-compare-title">
      <div className="card__head">
        <h2 className="card__title" id="recon-pdf-compare-title">Compared with the statement PDF</h2>
        <span className="card__subtitle">{source}</span>
      </div>
      <div className="card__body recon-pdf-compare__body">
        <dl className="recon-pdf-compare__figures" aria-label="What the statement PDF says">
          <div className="recon-pdf-compare__figure">
            <dt>Period</dt>
            <dd>{pdf.periodEnd ? (pdf.periodStart ? statementRangeLabel(pdf.periodStart, pdf.periodEnd) : `Ends ${formatDate(pdf.periodEnd)}`) : "Not read"}</dd>
          </div>
          <div className="recon-pdf-compare__figure">
            <dt>Opening balance</dt>
            <dd>{pdf.openingBalanceCents !== undefined ? <Money cents={pdf.openingBalanceCents} currency={currency} /> : "Not read"}</dd>
          </div>
          <div className="recon-pdf-compare__figure">
            <dt>Closing balance</dt>
            <dd>{pdf.closingBalanceCents !== undefined ? <Money cents={pdf.closingBalanceCents} currency={currency} /> : "Not read"}</dd>
          </div>
          <div className="recon-pdf-compare__figure">
            <dt>Lines read</dt>
            <dd>{pdf.lineCount}</dd>
          </div>
        </dl>
        {!comparison ? (
          <Banner tone="warn" icon={<FileWarning size={16} />}>
            {CHECK_TEXT[pdf.checkStatus] ?? CHECK_TEXT.off}
            {pdf.checkStatus === "off" && pdf.checkDifferenceCents !== undefined && pdf.checkDifferenceCents !== 0 && (
              <> They were <Money cents={Math.abs(pdf.checkDifferenceCents)} currency={currency} /> off.</>
            )}
          </Banner>
        ) : (
          <>
            <p className="recon-pdf-compare__note" role="status">
              <FileCheck2 size={14} aria-hidden="true" />
              <span>
                The statement's lines add up. {comparison.matchedCount} of its {comparison.compared} lines match a bank line here
                {comparison.outside ? `; ${pluralize(comparison.outside, "line")} dated outside this reconciliation ${comparison.outside === 1 ? "wasn't" : "weren't"} compared` : ""}.
                Nothing is ticked off from the PDF.
              </span>
            </p>
            {open && canWrite && missing.length > 0 && (
              <div className="recon-pdf-compare__action">
                <button type="button" className="btn btn--accent" disabled={busy} onClick={() => void addMissing()}>
                  <FilePlus2 size={14} aria-hidden="true" />
                  {busy ? "Adding…" : noBankLines ? `Import ${missing.length === 1 ? "the line" : `all ${missing.length} lines`} from the statement` : missing.length === 1 ? "Add the missing line as a bank line" : `Add the ${missing.length} missing lines as bank lines`}
                </button>
              </div>
            )}
            {added.map((row) => (
              <div key={row._id} className="recon-pdf-compare__added">
                <span>
                  Added {pluralize(row.inserted, "line")} from {row.fileName} on {formatDate(row.createdAtISO)}
                  {row.importedByName ? ` by ${row.importedByName}` : ""}.
                </span>
                <span className="recon-pdf-compare__added-actions">
                  <Link className="btn btn--ghost btn--sm" to={importLinesHref(row._id)}>View lines</Link>
                  {canWrite && row.undoJob?.status !== "running" && (
                    <button type="button" className="btn btn--ghost btn--sm" onClick={() => void undoImport(row)}>
                      <Undo2 size={12} aria-hidden="true" /> Undo
                    </button>
                  )}
                </span>
              </div>
            ))}
            <div className="recon-pdf-compare__tabs">
              <Tabs<CompareTab>
                value={tab}
                onChange={setTab}
                tabRoles
                ariaLabel="Statement PDF against the bank lines"
                items={[
                  { id: "missing", label: "On the statement only", count: missing.length },
                  { id: "extra", label: "Not on the statement", count: extra.length },
                  { id: "amounts", label: "Different amounts", count: amounts.length },
                ]}
              />
            </div>
            {tab === "missing" && (
              <RecordListTable<MissingRecord>
                variant="card"
                table={MISSING_TABLE}
                tableId="reconciliation-pdf-missing"
                label="On the statement only"
                records={missing}
                renderCell={({ record, field }) => (field.name === "amountCents" ? <Money cents={record.amountCents} currency={currency} signDisplay="exceptZero" /> : undefined)}
                renderPhoneCard={(record) => (
                  <RecordTablePhoneCard title={record.description} badge={<Money cents={record.amountCents} currency={currency} signDisplay="exceptZero" />} meta={[formatDate(record.date), "No bank line"]} />
                )}
                emptyState={
                  <RecordTableEmpty
                    title="Every statement line has a bank line"
                    description="Lines printed on the statement that the account's feed or imports don't have show up here, with a way to add them."
                  />
                }
              />
            )}
            {tab === "extra" && (
              <RecordListTable<ExtraRecord>
                variant="card"
                table={EXTRA_TABLE}
                tableId="reconciliation-pdf-not-on-statement"
                label="Not on the statement"
                records={extra}
                onOpen={(record) => navigate(lineHref(record._id))}
                renderCell={({ record, field }) => (field.name === "amountCents" ? <Money cents={record.amountCents} currency={currency} signDisplay="exceptZero" /> : undefined)}
                renderPhoneCard={(record, { open: openCard, selecting }) => (
                  <RecordTablePhoneCard title={record.description} badge={<Money cents={record.amountCents} currency={currency} signDisplay="exceptZero" />} meta={[formatDate(record.date), "Not on the statement"]} onOpen={openCard} selecting={selecting} />
                )}
                emptyState={
                  <RecordTableEmpty
                    title="Every bank line is on the statement"
                    description="Bank lines dated in this reconciliation that the statement doesn't list show up here: a duplicate, or a line the bank dated into the next statement."
                  />
                }
              />
            )}
            {tab === "amounts" && (
              <RecordListTable<AmountRecord>
                variant="card"
                table={AMOUNTS_TABLE}
                tableId="reconciliation-pdf-amounts"
                label="Different amounts"
                records={amounts}
                onOpen={(record) => navigate(lineHref(record._id))}
                renderCell={({ record, field }) => {
                  if (field.name === "statementCents") return <Money cents={record.statementCents} currency={currency} signDisplay="exceptZero" />;
                  if (field.name === "amountCents") return <Money cents={record.amountCents} currency={currency} signDisplay="exceptZero" />;
                  if (field.name === "differenceCents") return <Money cents={record.differenceCents} currency={currency} signDisplay="exceptZero" />;
                  return undefined;
                }}
                renderPhoneCard={(record, { open: openCard, selecting }) => (
                  <RecordTablePhoneCard
                    title={record.description}
                    badge={<Money cents={record.differenceCents} currency={currency} signDisplay="exceptZero" />}
                    meta={[formatDate(record.date), <>Statement <Money cents={record.statementCents} currency={currency} signDisplay="exceptZero" /></>]}
                    detail={[<>Bank line <Money cents={record.amountCents} currency={currency} signDisplay="exceptZero" /></>]}
                    onOpen={openCard}
                    selecting={selecting}
                  />
                )}
                emptyState={
                  <RecordTableEmpty
                    title="No amounts differ"
                    description="A statement line and a bank line on the same day whose amounts don't agree show up here."
                  />
                }
              />
            )}
          </>
        )}
      </div>
    </section>
  );
}

