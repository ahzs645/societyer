import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "convex/react";
import { Lock, NotebookPen, Plus } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { ObjectRecordTable, RecordTableEmpty, RecordTablePhoneCard, saveAndAddShortcutSection, type RecordTableCardHelpers, type RecordTableCellRenderer } from "@/platform/record-engine";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { useCreateIntent } from "@/hooks/useCreateIntent";
import { useSociety } from "../../../hooks/useSociety";
import { useUrlTab } from "../../../hooks/useUrlTab";
import { PageHeader, SeedPrompt } from "../../../pages/_helpers";
import { Badge } from "../../../components/ui";
import { Money } from "../../../components/Money";
import { formatDate } from "../../../lib/format";
import { organizationTodayISO } from "../../../lib/dateRanges";
import { BooksNav } from "../components/BooksNav";
import { FinanceCreateMenu } from "../components/FinanceCreateMenu";
import { AccountRefList } from "../registers/AccountRefList";
import { JournalEntryDrawer, STATUS_TONE, type AccountLookup, type JournalEntryDetail } from "../registers/JournalEntryDrawer";
import { JournalEntryEditor, type GridAccount } from "../registers/JournalEntryEditor";
import { SectionTabs } from "../registers/SectionTabs";
import { REVIEW_FLAG_HINT, REVIEW_FLAG_LABEL, humanise, SECTION_TAB_IDS, sectionCounts, sourceLabel, type SectionTab } from "../registers/registerModel";
import { toJournalRecords, type JournalRecord, type JournalRegisterView } from "../registers/registerRecords";
import { useJournalLinkOptions } from "../registers/useJournalLinkOptions";
import { JournalNumber } from "../components/JournalNumber";
import { JournalNumberGaps } from "../registers/JournalNumberGaps";
import { useToast } from "../../../components/Toast";

type ChartAccountRow = GridAccount & { currency?: string | null };
type EditorState = { open: boolean; entry: JournalEntryDetail | null; copyOf?: JournalEntryDetail | null };

/** Beside an open entry the register keeps its description, number, date, amount and status. */
const JOURNAL_KEEP_COLUMNS = ["memo", "entryNumber", "date", "amountCents", "status"] as const;
const JOURNAL_SUM_COLUMNS = ["amountCents"] as const;
const JOURNAL_FORM_SHORTCUTS = [saveAndAddShortcutSection("journal entry")];

/** Description cell: the memo and a lock for closed periods (the number has its own column). */
function MemoCell({ record }: { record: JournalRecord }) {
  return (
    <span className="books-register__memo">
      <span className="books-register__memo-text">{record.memo}</span>
      {record.locked && (
        <span className="books-register__lock" title="Dated on or before the books close date">
          <Lock size={12} aria-label="Closed period" />
        </span>
      )}
    </span>
  );
}

const renderJournalCell: RecordTableCellRenderer = ({ record, field }) => {
  const row = record as JournalRecord;
  switch (field.name) {
    case "memo":
      return <MemoCell record={row} />;
    case "entryNumber":
      return row.entryNumber ? <JournalNumber number={row.entryNumber} /> : <span className="muted" title="Older entries get their numbers in Books settings">—</span>;
    case "debitAccountNames":
      return <AccountRefList accounts={row.debitAccounts} />;
    case "creditAccountNames":
      return <AccountRefList accounts={row.creditAccounts} />;
    case "amountCents":
      return <Money cents={row.amountCents} currency={row.currency ?? undefined} />;
    case "status":
      return <Badge tone={STATUS_TONE[row.status] ?? "neutral"}>{humanise(row.status)}</Badge>;
    case "source":
      return <span>{sourceLabel(row.source)}</span>;
    case "reviewFlags":
      if (row.reviewFlags.length === 0) return <span className="muted">—</span>;
      return (
        <span className="books-register__tags">
          {row.reviewFlags.map((flag) => (
            <span key={flag} title={REVIEW_FLAG_HINT[flag]}><Badge tone="warn">{REVIEW_FLAG_LABEL[flag] ?? humanise(flag)}</Badge></span>
          ))}
        </span>
      );
    default:
      return undefined;
  }
};

/**
 * Phones: the description and amount on the first line, then the date, the
 * accounts debited and credited, and the status when it isn't "Posted".
 */
function renderJournalPhoneCard(record: JournalRecord, helpers?: RecordTableCardHelpers) {
  return (
    <RecordTablePhoneCard
      title={<>{record.memo}{record.locked && <Lock size={12} aria-label="Closed period" className="books-register__card-lock" />}</>}
      recordName={record.memo}
      badge={<Money cents={record.amountCents} currency={record.currency ?? undefined} />}
      meta={[
        record.entryNumber ? <JournalNumber key="number" number={record.entryNumber} /> : "",
        formatDate(record.date),
        record.status === "posted" ? "" : <Badge key="status" tone={STATUS_TONE[record.status] ?? "neutral"}>{humanise(record.status)}</Badge>,
      ]}
      detail={[`${record.debitAccountNames || "—"} → ${record.creditAccountNames || "—"}`]}
      onOpen={helpers?.open}
      selecting={helpers?.selecting}
    />
  );
}

/**
 * Journal entries register: every entry with its debit and credit accounts,
 * amount, status and source, tabbed by the statement sections it touches.
 * Opens an entry in a drawer (also from `?entry=<id>`, which the general
 * ledger links to); manual entries are posted, edited and voided here.
 */
export function JournalEntriesPage() {
  const society = useSociety();
  const { canWrite } = useFinancePermissions();
  const [searchParams, setSearchParams] = useSearchParams();
  const societyArgs = society ? { societyId: society._id } : "skip";
  const register = useQuery(api.accounting.journalEntryRegister, societyArgs) as JournalRegisterView | undefined;
  const chartAccounts = useQuery(api.accounting.chartAccounts, societyArgs) as ChartAccountRow[] | undefined;
  const links = useJournalLinkOptions(society?._id);
  const [tab, setTab] = useUrlTab<SectionTab>(SECTION_TAB_IDS, "all");
  const [editor, setEditor] = useState<EditorState>({ open: false, entry: null });

  const records = useMemo(() => (register ? toJournalRecords(register.rows) : []), [register]);
  const counts = useMemo(() => (register ? sectionCounts(records, (row) => row.sections) : null), [register, records]);
  const visible = useMemo(() => (tab === "all" ? records : records.filter((row) => row.sections.includes(tab))), [records, tab]);
  const accounts = useMemo(() => chartAccounts ?? [], [chartAccounts]);
  const accountLookup = useMemo<AccountLookup>(() => new Map(accounts.map((account) => [String(account._id), account])), [accounts]);
  const closeDate = register?.closeDate ?? null;

  const entryParam = searchParams.get("entry");
  const selected = entryParam ? records.find((row) => row._id === entryParam) ?? null : null;
  const setEntryParam = useCallback((id: string | null) => {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      if (id) next.set("entry", id);
      else next.delete("entry");
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  // A deep link to an entry this register doesn't have (another workspace, deleted) is dropped.
  useEffect(() => {
    if (register && entryParam && !records.some((row) => row._id === entryParam)) setEntryParam(null);
  }, [register, entryParam, records, setEntryParam]);

  // ?number=JE-000123 opens the same panel as ?entry=<id>.
  const toast = useToast();
  const numberParam = searchParams.get("number");
  const byNumber = useQuery(api.accounting.findJournalEntryByNumber, society && numberParam ? { societyId: society._id, number: numberParam } : "skip") as { entryId: string } | null | undefined;
  const handledNumber = useRef<string | null>(null);
  useEffect(() => {
    if (!numberParam) handledNumber.current = null;
    if (!numberParam || byNumber === undefined || handledNumber.current === numberParam) return;
    handledNumber.current = numberParam;
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete("number");
      if (byNumber) next.set("entry", byNumber.entryId);
      return next;
    }, { replace: true });
    if (!byNumber) toast.info(`No journal entry ${numberParam.trim().slice(0, 40)}`, "Check the number, or search the list.");
  }, [numberParam, byNumber, setSearchParams, toast]);

  const openNew = useCallback(() => setEditor({ open: true, entry: null }), []);
  useCreateIntent("new-journal", "financials:write", openNew);
  const openRecord = useCallback((id: string) => setEntryParam(id), [setEntryParam]);
  const closeRecord = useCallback(() => setEntryParam(null), [setEntryParam]);
  const editEntry = useCallback((entry: JournalEntryDetail) => {
    setEntryParam(null);
    setEditor({ open: true, entry });
  }, [setEntryParam]);
  const duplicateEntry = useCallback((entry: JournalEntryDetail) => {
    setEntryParam(null);
    setEditor({ open: true, entry: null, copyOf: entry });
  }, [setEntryParam]);
  const closeEditor = useCallback(() => {
    // After editing, return to the entry it came from.
    if (editor.entry) setEntryParam(editor.entry._id);
    setEditor((current) => ({ ...current, open: false }));
  }, [editor.entry, setEntryParam]);

  // "Edit" from a report's side panel arrives as ?entry=<id>&edit=1: open the editor once the entry loads.
  const editParam = searchParams.get("edit") === "1";
  const editTarget = useQuery(api.accounting.journalEntry, editParam && selected ? { id: selected._id as Id<"journalEntries"> } : "skip") as JournalEntryDetail | null | undefined;
  useEffect(() => {
    if (!editParam || editTarget === undefined) return;
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.delete("edit");
      if (editTarget) next.delete("entry");
      return next;
    }, { replace: true });
    if (editTarget && canWrite) setEditor({ open: true, entry: editTarget });
  }, [editParam, editTarget, canWrite, setSearchParams]);

  if (society === undefined) return <div className="page">Loading…</div>;
  if (society === null) return <SeedPrompt />;

  return (
    <div className="page page--wide books-register-page">
      <PageHeader
        title="Journal entries"
        icon={<NotebookPen size={16} />}
        iconColor="green"
        description="Every entry in the books, with the accounts it debits and credits."
        info={
          <>
            <p>
              Manual entries and closed-period adjustments are posted, edited and voided here. Entries imported or posted from
              another source (bank transactions, expense claims, opening balances) are changed where they came from.
            </p>
            <p>
              Once the books are closed through a date in Books settings, entries dated on or before it can't be posted, edited
              or voided until an admin moves the close date.
            </p>
          </>
        }
        actions={
          <>
            <FinanceCreateMenu hideOnPhone />
            <button type="button" className="btn-action btn-action--primary" disabled={!canWrite || chartAccounts === undefined} onClick={openNew}>
              <Plus size={12} aria-hidden="true" /> New journal entry
            </button>
          </>
        }
      />
      <BooksNav />

      {closeDate && (
        <div className="notice notice--info books-register__notice" role="status">
          <Lock size={14} aria-hidden="true" />
          <span>
            Books closed through <strong>{formatDate(closeDate)}</strong>. Entries dated on or before it are locked.{" "}
            <Link to="/app/financials/books-settings">Books settings</Link>
          </span>
        </div>
      )}

      <SectionTabs value={tab} onChange={setTab} counts={counts} ariaLabel="Statement sections" />

      <ObjectRecordTable
        societyId={society._id}
        nameSingular="journalEntryRegister"
        label="Journal entries"
        objectLabel="journal entry"
        icon={<NotebookPen size={14} />}
        records={visible}
        loading={register === undefined}
        onRecordClick={openRecord}
        openRecordId={selected?._id ?? null}
        keepColumns={JOURNAL_KEEP_COLUMNS}
        sumColumns={JOURNAL_SUM_COLUMNS}
        shortcuts={JOURNAL_FORM_SHORTCUTS}
        renderCell={renderJournalCell}
        renderPhoneCard={renderJournalPhoneCard}
        emptyState={
          records.length === 0 ? (
            <RecordTableEmpty
              title="No journal entries yet"
              description="Entries appear here as bank transactions, expense claims and opening balances are posted, or when you post one by hand."
              action={canWrite ? <button type="button" className="btn btn--accent btn--sm" onClick={openNew}><Plus size={12} aria-hidden="true" /> New journal entry</button> : undefined}
            />
          ) : (
            <RecordTableEmpty variant="filtered" title="No entries touch this section" description="Choose another tab to see more entries." />
          )
        }
      />

      <JournalNumberGaps societyId={society._id} onOpenEntry={openRecord} />

      {selected && (
        <JournalEntryDrawer
          key={selected._id}
          record={selected}
          accounts={accountLookup}
          links={links}
          canWrite={canWrite}
          closeDate={closeDate}
          onEdit={editEntry}
          onDuplicate={canWrite ? duplicateEntry : undefined}
          onClose={closeRecord}
        />
      )}

      <JournalEntryEditor
        open={editor.open}
        entry={editor.entry}
        copyOf={editor.copyOf ?? null}
        societyId={society._id}
        accounts={accounts}
        links={links}
        canWrite={canWrite}
        today={organizationTodayISO(society)}
        onClose={closeEditor}
      />
    </div>
  );
}
