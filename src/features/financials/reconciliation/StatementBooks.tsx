import { useMemo, useState } from "react";
import { useMutation } from "convex/react";
import { Link, useNavigate } from "react-router-dom";
import { BookCheck, BookX, Check, FileText, Link2, NotebookPen, Undo2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { FIELD_TYPES, RecordListTable, RecordTableEmpty, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import { Banner } from "../../../components/ui";
import { Money } from "../../../components/Money";
import { Menu, type MenuSection } from "../../../components/Menu";
import { Tabs } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { formatDate, pluralize } from "../../../lib/format";
import { NOT_RECORDED_REASONS } from "../../../../shared/reconciliationBooks";
import type { StatementBookItem, StatementData, StatementUnrecordedRow } from "./types";
import { JournalNumber } from "../components/JournalNumber";
import { useOutstandingCheques } from "../cheques/useOutstandingCheques";
import { chequeHref } from "../cheques/types";

type BooksTab = "outstanding" | "unrecorded" | "cleared";

const OUTSTANDING_TABLE = staticRecordTable({
  id: "reconciliation:outstanding",
  nameSingular: "reconciliationOutstandingItem",
  namePlural: "reconciliationOutstandingItems",
  labelSingular: "Outstanding item",
  labelPlural: "Outstanding items",
  labelIdentifierFieldName: "description",
  viewName: "All outstanding items",
  sorts: [{ field: "date", direction: "asc" }],
  fields: [
    { name: "description", label: "Book entry", fieldType: FIELD_TYPES.TEXT, size: 260, config: { groupable: false } },
    { name: "date", label: "Date", fieldType: FIELD_TYPES.DATE, size: 120 },
    {
      name: "kind",
      label: "Kind",
      fieldType: FIELD_TYPES.SELECT,
      size: 150,
      config: { options: [{ value: "payment", label: "Outstanding payment", color: "amber" }, { value: "deposit", label: "Deposit in transit", color: "blue" }] },
    },
    { name: "amountCents", label: "Amount", fieldType: FIELD_TYPES.CURRENCY, size: 130, config: { isCents: true } },
    { name: "clears", label: "At the bank", fieldType: FIELD_TYPES.TEXT, size: 180 },
  ],
});

const UNRECORDED_TABLE = staticRecordTable({
  id: "reconciliation:not-recorded",
  nameSingular: "reconciliationUnrecordedLine",
  namePlural: "reconciliationUnrecordedLines",
  labelSingular: "Bank line",
  labelPlural: "Bank lines",
  labelIdentifierFieldName: "description",
  viewName: "All bank lines not in the books",
  sorts: [{ field: "date", direction: "asc" }],
  fields: [
    { name: "description", label: "Bank line", fieldType: FIELD_TYPES.TEXT, size: 240, config: { groupable: false } },
    { name: "date", label: "Date", fieldType: FIELD_TYPES.DATE, size: 120 },
    { name: "reason", label: "In the books", fieldType: FIELD_TYPES.TEXT, size: 220 },
    { name: "unrecordedCents", label: "Not recorded", fieldType: FIELD_TYPES.CURRENCY, size: 130, config: { isCents: true } },
    { name: "where", label: "Statement", fieldType: FIELD_TYPES.TEXT, size: 140, isVisible: false },
  ],
});

type OutstandingRecord = StatementBookItem & { _id: string; clears: string };
type UnrecordedRecord = StatementUnrecordedRow & { _id: string; where: string; reasonLabel: string; candidates: StatementBookItem[] };

/**
 * The statement against the books: the accountant's summary (statement
 * ending balance, less outstanding payments, plus deposits in transit,
 * equals the adjusted bank balance, against the book balance) and the two
 * lists that explain any difference: book entries the bank hasn't cleared
 * yet, and bank lines the books don't carry. On phones the lists sit under
 * tabs and the summary stays in view above them.
 */
export function StatementBooks({
  data,
  societyId,
  canWrite,
  canManage,
}: {
  data: StatementData;
  societyId: string;
  canWrite: boolean;
  canManage: boolean;
}) {
  const [tab, setTab] = useState<BooksTab>("outstanding");
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const navigate = useNavigate();
  const setCleared = useMutation(api.reconciliation.setBookLineCleared);
  const matchBookEntry = useMutation(api.reconciliation.matchBookEntry);
  const backfill = useMutation(api.accounting.backfillFinancialTransactionsToJournal);
  const books = data.books;
  const open = data.period.status === "in_progress";
  const currency = data.account.currency;

  // Outstanding payments that are cheques link to their row in the cheque register.
  const cheques = useOutstandingCheques(societyId, data.account._id);
  const outstanding = useMemo<OutstandingRecord[]>(
    () => (books?.outstanding ?? []).map((item) => ({
      ...item,
      _id: item.journalLineId,
      clears: item.clearingDate ? `Cleared ${formatDate(item.clearingDate)}, on a later statement` : cheques.get(item.journalLineId) ? `Cheque ${cheques.get(item.journalLineId)!.number}, not through the bank yet` : "Not through the bank yet",
    })),
    [books, cheques],
  );
  const unrecorded = useMemo<UnrecordedRecord[]>(
    () => (books?.notRecorded ?? []).map((row) => ({
      ...row,
      _id: row.transactionId,
      where: row.inThisStatement ? "This statement" : "An earlier statement",
      reasonLabel: NOT_RECORDED_REASONS[row.reason],
      candidates: (books?.outstanding ?? []).filter((item) => !item.clearingTransactionId && item.amountCents === row.unrecordedCents && row.reason === "not_recorded"),
    })),
    [books],
  );

  if (!books) {
    return (
      <section className="card recon-books recon-books--off" aria-labelledby="recon-books-title">
        <div className="card__head">
          <h2 className="card__title" id="recon-books-title">Against the books</h2>
        </div>
        <div className="card__body">
          <p className="muted recon-books__off-text">
            {data.booksUnavailable ? (
              <>
                {data.booksUnavailable}{" "}
                {data.ledger && (
                  <Link to={`/app/financials/reports/general-ledger?preset=custom&from=${data.period.startDate}&to=${data.period.endDate}&account=${encodeURIComponent(data.ledger._id)}`}>
                    Open the general ledger for these dates
                  </Link>
                )}
              </>
            ) : (
              <>
                {data.account.name}'s transactions aren't in the books yet, so this statement checks the bank lines only.
                Post them from <Link to="/app/financials/accounting">Accounting</Link> (Post bank transactions to journal), or link the account
                to a ledger account on <Link to="/app/financials/accounts">Accounts</Link>, to compare the statement with the books.
              </>
            )}
          </p>
        </div>
      </section>
    );
  }

  const run = async (label: string, action: () => Promise<unknown>, success: string) => {
    setBusy(true);
    try {
      await action();
      toast.success(success);
    } catch (error) {
      toast.error(`Could not ${label}`, error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };
  const markCleared = (item: StatementBookItem, cleared: boolean) =>
    run(
      cleared ? "mark it cleared" : "undo",
      () => setCleared({ id: data.period._id as Id<"reconciliationPeriods">, journalLineId: item.journalLineId as Id<"journalLines">, cleared }),
      cleared ? "Marked cleared on this statement" : "Back on the outstanding list",
    );
  const match = (row: UnrecordedRecord, item: StatementBookItem) =>
    run(
      "match it",
      () => matchBookEntry({ txnId: row.transactionId as Id<"financialTransactions">, journalLineId: item.journalLineId as Id<"journalLines"> }),
      "Matched to the entry in the books",
    );
  const record = (row: UnrecordedRecord) =>
    run(
      "record it",
      async () => {
        const result = await backfill({ societyId: societyId as Id<"societies">, transactionIds: [row.transactionId as Id<"financialTransactions">] });
        if (!result?.posted) throw new Error("Give the bank line a category first, then record it.");
      },
      "Recorded in the books",
    );
  const openEntry = (item: StatementBookItem) => navigate(`/app/financials/journal-entries?entry=${encodeURIComponent(item.journalEntryId)}`);
  const categorizeHref = (row: UnrecordedRecord) => `/app/financials?tab=transactions&transaction=${encodeURIComponent(row.transactionId)}`;

  const outstandingMenu = (item: OutstandingRecord): MenuSection[] => [{
    id: "item",
    items: [
      { id: "open", label: "Open the book entry", icon: <FileText size={14} />, onSelect: () => openEntry(item) },
      ...(cheques.get(item.journalLineId) ? [{ id: "cheque", label: `Open cheque ${cheques.get(item.journalLineId)!.number} in the register`, icon: <FileText size={14} />, onSelect: () => navigate(chequeHref(cheques.get(item.journalLineId)!.chequeId)) }] : []),
      ...(open && !item.clearingTransactionId
        ? [{ id: "clear", label: "Mark cleared on this statement", icon: <Check size={14} />, disabled: !canWrite || busy, onSelect: () => void markCleared(item, true) }]
        : []),
    ],
  }];
  const unrecordedMenu = (row: UnrecordedRecord): MenuSection[] => [
    ...(row.candidates.length && open
      ? [{
          id: "match",
          label: "Match to an entry already in the books",
          items: row.candidates.slice(0, 8).map((item) => ({
            id: `match-${item.journalLineId}`,
            label: item.description,
            hint: formatDate(item.date),
            icon: <Link2 size={14} />,
            disabled: !canWrite || busy,
            onSelect: () => void match(row, item),
          })),
        }]
      : []),
    {
      id: "record",
      items: [
        { id: "categorize", label: "Categorize the bank line", icon: <NotebookPen size={14} />, onSelect: () => navigate(categorizeHref(row)) },
        ...(row.reason === "not_recorded"
          ? [{ id: "record", label: "Record it in the books", icon: <BookCheck size={14} />, disabled: !canManage || busy, onSelect: () => void record(row) }]
          : []),
      ],
    },
  ];

  const balanced = books.differenceCents === 0;
  return (
    <section className="card recon-books" aria-labelledby="recon-books-title">
      <div className="card__head">
        <h2 className="card__title" id="recon-books-title">Against the books</h2>
        <span className="card__subtitle">{data.ledger?.label ?? data.account.name}</span>
      </div>
      <div className="card__body recon-books__body">
        {data.booksChangedSinceCompletion && (
          <Banner tone="warn" title="The books changed after this statement was completed">
            An entry on {data.ledger?.label ?? "the ledger account"} dated in or before this statement was added, changed or
            matched since. The figures below are today's; the report keeps the figures from completion.
          </Banner>
        )}
        <dl className="recon-books__figures" aria-label="Statement against the books">
          <div className="recon-books__figure">
            <dt>Statement ending balance</dt>
            <dd><Money cents={books.statementEndingBalanceCents} currency={currency} /></dd>
          </div>
          <div className="recon-books__figure">
            <dt>Less outstanding payments</dt>
            <dd><Money cents={-books.outstandingPaymentsCents} currency={currency} signDisplay="exceptZero" /></dd>
          </div>
          <div className="recon-books__figure">
            <dt>Plus deposits in transit</dt>
            <dd><Money cents={books.depositsInTransitCents} currency={currency} signDisplay="exceptZero" /></dd>
          </div>
          <div className="recon-books__figure recon-books__figure--total">
            <dt>Adjusted bank balance</dt>
            <dd><Money cents={books.adjustedBankBalanceCents} currency={currency} /></dd>
          </div>
          <div className="recon-books__figure recon-books__figure--total">
            <dt>Book balance</dt>
            <dd><Money cents={books.bookBalanceCents} currency={currency} /></dd>
          </div>
          <div className={`recon-books__figure recon-books__figure--difference ${balanced ? "is-zero" : "is-off"}`}>
            <dt>Difference</dt>
            <dd><Money cents={books.differenceCents} currency={currency} signDisplay="exceptZero" /></dd>
          </div>
        </dl>
        {books.notRecorded.length > 0 && (
          <p className="recon-books__note" role="status">
            <BookX size={14} aria-hidden="true" />
            {/* One text run: the note is a flex row, and loose text nodes would each become a spaced item. */}
            <span>
              {pluralize(books.notRecorded.length, "bank line")} (<Money cents={books.notRecordedCents} currency={currency} />) {books.notRecorded.length === 1 ? "isn't" : "aren't"} in the books
              yet. Record or categorize {books.notRecorded.length === 1 ? "it" : "them"} under Not in the books.
            </span>
          </p>
        )}
        <div className="recon-books__tabs">
          <Tabs<BooksTab>
            value={tab}
            onChange={setTab}
            tabRoles
            ariaLabel="Statement against the books"
            items={[
              { id: "outstanding", label: "Outstanding", count: books.outstanding.length },
              { id: "unrecorded", label: "Not in the books", count: books.notRecorded.length },
              ...(books.clearedHere.length ? [{ id: "cleared" as const, label: "Cleared by hand", count: books.clearedHere.length }] : []),
            ]}
          />
        </div>
        {tab === "outstanding" && (
          <RecordListTable<OutstandingRecord>
            variant="card"
            table={OUTSTANDING_TABLE}
            tableId="reconciliation-outstanding"
            label="Outstanding items"
            records={outstanding}
            onOpen={openEntry}
            renderCell={({ record, field }) => {
              if (field.name === "amountCents") return <Money cents={record.amountCents} currency={currency} />;
              if (field.name === "description" && record.entryNumber) return <span className="recon-books__entry"><JournalNumber number={record.entryNumber} /> {record.description}</span>;
              if (field.name === "clears" && cheques.get(record.journalLineId) && !record.clearingDate) {
                const cheque = cheques.get(record.journalLineId)!;
                return <span><Link to={chequeHref(cheque.chequeId)}>Cheque {cheque.number}</Link>, not through the bank yet</span>;
              }
              return undefined;
            }}
            renderRowActions={(record) =>
              open && !record.clearingTransactionId ? (
                <button type="button" className="btn btn--ghost btn--sm" disabled={!canWrite || busy} onClick={() => void markCleared(record, true)}>
                  <Check size={12} aria-hidden="true" /> Mark cleared
                </button>
              ) : null
            }
            rowMenuSections={outstandingMenu}
            renderPhoneCard={(record, { open: openCard, selecting }) => (
              <RecordTablePhoneCard
                title={record.description}
                badge={<Money cents={record.amountCents} currency={currency} />}
                meta={[record.entryNumber ? <JournalNumber key="number" number={record.entryNumber} /> : "", formatDate(record.date), record.kind === "payment" ? "Outstanding payment" : "Deposit in transit"]}
                detail={[record.clears]}
                onOpen={openCard}
                selecting={selecting}
              />
            )}
            emptyState={
              <RecordTableEmpty
                title="Nothing outstanding"
                description="Every book entry on this account up to the statement end has cleared the bank. Cheques and deposits recorded in the books but not yet through the bank show up here and carry forward."
              />
            }
          />
        )}
        {tab === "unrecorded" && (
          <RecordListTable<UnrecordedRecord>
            variant="card"
            table={UNRECORDED_TABLE}
            tableId="reconciliation-not-recorded"
            label="Not in the books"
            records={unrecorded}
            renderCell={({ record, field }) => {
              if (field.name === "unrecordedCents") return <Money cents={record.unrecordedCents} currency={currency} />;
              if (field.name === "reason") return record.reasonLabel;
              return undefined;
            }}
            renderRowActions={(record) => (
              <Menu
                align="right"
                trigger={<button type="button" className="btn btn--ghost btn--sm"><BookCheck size={12} aria-hidden="true" /> Record</button>}
                sections={unrecordedMenu(record)}
              />
            )}
            rowMenuSections={unrecordedMenu}
            renderPhoneCard={(record, { selecting }) => (
              <RecordTablePhoneCard
                title={record.description}
                badge={<Money cents={record.unrecordedCents} currency={currency} />}
                meta={[formatDate(record.date), record.reasonLabel]}
                detail={[record.where, record.candidates.length ? "Matches an entry already in the books" : ""]}
                selecting={selecting}
              />
            )}
            emptyState={
              <RecordTableEmpty
                title="Every bank line is in the books"
                description="Bank lines on this statement, or still unrecorded from an earlier one, that the books don't carry show up here with a way to record or categorize them."
              />
            }
          />
        )}
        {tab === "cleared" && (
          <ul className="recon-books__cleared">
            {books.clearedHere.map((item) => (
              <li key={item.journalLineId} className="recon-books__cleared-item">
                <span className="recon-books__cleared-text">{item.description}<span className="muted"> · {formatDate(item.date)}</span></span>
                <Money cents={item.amountCents} currency={currency} />
                {open && (
                  <button type="button" className="btn btn--ghost btn--sm" disabled={!canWrite || busy} onClick={() => void markCleared(item, false)}>
                    <Undo2 size={12} aria-hidden="true" /> Undo
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
