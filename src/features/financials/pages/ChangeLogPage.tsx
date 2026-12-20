import { useEffect, useMemo, useState } from "react";
import { useConvex, useQuery } from "convex/react";
import { Download, History } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { FIELD_TYPES, RecordListTable, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import { useSociety } from "../../../hooks/useSociety";
import { useFinancePermissions } from "../../../hooks/useFinancePermissions";
import { PageHeader, SeedPrompt } from "../../../pages/_helpers";
import { Badge, Drawer, EmptyState, Field } from "../../../components/ui";
import { DatePicker } from "../../../components/DatePicker";
import { Select } from "../../../components/Select";
import { Toggle } from "../../../components/Controls";
import { useToast } from "../../../components/Toast";
import { formatDateTime } from "../../../lib/format";
import { todayDateOnly } from "../../../../shared/dateOnly";
import { ledgerRecordLabel } from "../../../../shared/auditExport";
import { BooksNav } from "../components/BooksNav";
import { LedgerChangeItem, actionLabel, type LedgerChangeRow } from "../components/LedgerHistory";
import { collectServerCsv, downloadCsvText, type CsvPage } from "../changeLog/serverCsvExport";

type Filters = { from: string; to: string; recordTable: string; actorUserId: string; afterCloseOnly: boolean };
type LogPage = {
  rows: (LedgerChangeRow & { subjectTable: string | null; subjectId: string | null })[];
  nextCursor: string | null;
  people: { _id: string; name: string }[];
  recordTables: { value: string; label: string }[];
};
type ChangeRecord = LedgerChangeRow & { kindLabel: string; actionText: string; _searchText: string };

const EMPTY_FILTERS: Filters = { from: "", to: "", recordTable: "", actorUserId: "", afterCloseOnly: false };

const CHANGE_LOG_TABLE = staticRecordTable({
  id: "books-change-log",
  nameSingular: "booksChange",
  namePlural: "booksChanges",
  labelSingular: "Change",
  labelPlural: "Changes",
  labelIdentifierFieldName: "summary",
  density: "comfortable",
  fields: [
    { name: "summary", label: "What changed", fieldType: FIELD_TYPES.TEXT, size: 340, config: { groupable: false } },
    { name: "atISO", label: "When", fieldType: FIELD_TYPES.DATE_TIME, size: 170 },
    { name: "actorName", label: "Who", fieldType: FIELD_TYPES.TEXT, size: 170 },
    { name: "kindLabel", label: "Record", fieldType: FIELD_TYPES.TEXT, size: 150 },
    { name: "actionText", label: "Action", fieldType: FIELD_TYPES.TEXT, size: 140 },
    { name: "reason", label: "Reason", fieldType: FIELD_TYPES.TEXT, size: 240 },
  ],
});

function serverArgs(societyId: Id<"societies">, filters: Filters) {
  return {
    societyId,
    ...(filters.from ? { from: filters.from } : {}),
    ...(filters.to ? { to: filters.to } : {}),
    ...(filters.recordTable ? { recordTable: filters.recordTable } : {}),
    ...(filters.actorUserId ? { actorUserId: filters.actorUserId } : {}),
    ...(filters.afterCloseOnly ? { afterCloseOnly: true } : {}),
  };
}

/**
 * The books change log: every change to ledger records, filtered on the
 * server by date, kind of record, person and changes after close, paged, and
 * exported in full as CSV for an auditor (who, when, what record, the reason,
 * and the values before and after).
 */
export function ChangeLogPage() {
  const society = useSociety();
  const { canRead, canExport } = useFinancePermissions();
  const convex = useConvex();
  const toast = useToast();
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [more, setMore] = useState<{ rows: LogPage["rows"]; cursor: string | null }>({ rows: [], cursor: null });
  const [loadingMore, setLoadingMore] = useState(false);
  const [exporting, setExporting] = useState<number | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const args = society && canRead ? serverArgs(society._id, filters) : null;
  const first = useQuery(api.ledgerChanges.log, args ?? "skip") as LogPage | undefined;
  const filterKey = JSON.stringify(filters);
  useEffect(() => {
    setMore({ rows: [], cursor: null });
  }, [filterKey]);

  const cursor = more.cursor ?? first?.nextCursor ?? null;
  const hasMore = more.rows.length ? more.cursor !== null : Boolean(first?.nextCursor);
  const records = useMemo<ChangeRecord[]>(
    () => [...(first?.rows ?? []), ...more.rows].map((row) => ({
      ...row,
      kindLabel: ledgerRecordLabel(row.subjectTable ?? row.recordTable),
      actionText: actionLabel(row.action),
      _searchText: [row.recordLabel, row.reason, row.actorName].filter(Boolean).join(" "),
    })),
    [first, more.rows],
  );
  const open = records.find((row) => row._id === openId) ?? null;

  if (society === undefined) return <div className="page">Loading…</div>;
  if (society === null) return <SeedPrompt />;

  const loadMore = async () => {
    if (!args || !cursor) return;
    setLoadingMore(true);
    try {
      const page = (await convex.query(api.ledgerChanges.log, { ...args, cursor })) as LogPage;
      setMore((current) => ({ rows: [...current.rows, ...page.rows], cursor: page.nextCursor }));
    } catch (error: unknown) {
      toast.error("Could not load more changes", error instanceof Error ? error.message : undefined);
    } finally {
      setLoadingMore(false);
    }
  };

  const exportAll = async () => {
    if (!args) return;
    setExporting(0);
    try {
      const { csv, rows } = await collectServerCsv(
        async (pageCursor) => (await convex.query(api.ledgerChanges.exportPage, { ...args, cursor: pageCursor })) as CsvPage,
        (count) => setExporting(count),
      );
      downloadCsvText(csv, `books-change-log-${todayDateOnly()}.csv`);
      toast.success("Change log exported", `${rows.toLocaleString()} change${rows === 1 ? "" : "s"}.`);
    } catch (error: unknown) {
      toast.error("Change log not exported", error instanceof Error ? error.message : undefined);
    } finally {
      setExporting(null);
    }
  };

  const set = (patch: Partial<Filters>) => setFilters((current) => ({ ...current, ...patch }));
  const filtered = filterKey !== JSON.stringify(EMPTY_FILTERS);
  const people = first?.people ?? [];
  const recordTables = first?.recordTables ?? [];

  return (
    <div className="page change-log-page">
      <PageHeader
        title="Change log"
        icon={<History size={16} />}
        iconColor="blue"
        description="Every change to the books: who made it, when, why, and what it was before and after."
        actions={canExport ? (
          <button type="button" className="btn-action" disabled={exporting !== null || !first} onClick={() => void exportAll()}>
            <Download size={12} aria-hidden="true" />
            {exporting !== null ? `Exporting… ${exporting.toLocaleString()}` : filtered ? "Export filtered (CSV)" : "Export all (CSV)"}
          </button>
        ) : undefined}
      />
      <BooksNav />
      {!canRead ? (
        <EmptyState title="The change log is for people who can read the books" description="Ask an owner or the treasurer for finance access." />
      ) : (
        <>
          <section className="change-log-filters" aria-label="Filter the change log">
            <Field label="From">
              <DatePicker value={filters.from} onChange={(value) => set({ from: value })} max={filters.to || undefined} />
            </Field>
            <Field label="To">
              <DatePicker value={filters.to} onChange={(value) => set({ to: value })} min={filters.from || undefined} />
            </Field>
            <Field label="Record">
              <Select
                value={filters.recordTable}
                onChange={(value) => set({ recordTable: value })}
                options={[{ value: "", label: "All records" }, ...recordTables]}
                aria-label="Kind of record"
              />
            </Field>
            <Field label="Who">
              <Select
                value={filters.actorUserId}
                onChange={(value) => set({ actorUserId: value })}
                options={[{ value: "", label: "Anyone" }, ...people.map((person) => ({ value: person._id, label: person.name }))]}
                searchable={people.length > 8}
                aria-label="Who made the change"
              />
            </Field>
            <div className="change-log-filters__toggle">
              <Toggle checked={filters.afterCloseOnly} onChange={(afterCloseOnly) => set({ afterCloseOnly })} label="Only changes after close" />
            </div>
            {filtered && (
              <button type="button" className="btn btn--ghost btn--sm change-log-filters__clear" onClick={() => setFilters(EMPTY_FILTERS)}>
                Clear filters
              </button>
            )}
          </section>

          <RecordListTable<ChangeRecord>
            table={CHANGE_LOG_TABLE}
            tableId="books-change-log"
            label="Changes"
            icon={<History size={14} />}
            records={records}
            loading={first === undefined}
            onOpen={(record) => setOpenId(record._id)}
            renderCell={({ record, field }) => {
              if (field.name === "atISO") return <span className="change-log__when">{formatDateTime(record.atISO)}</span>;
              if (field.name === "actionText") return <Badge tone={record.afterClose ? "warn" : "neutral"}>{record.actionText}</Badge>;
              if (field.name === "reason") return <span className="change-log__reason">{record.reason ?? "—"}</span>;
              return undefined;
            }}
            renderPhoneCard={(record, { selecting }) => (
              <RecordTablePhoneCard
                title={record.summary}
                recordName={record.summary}
                badge={<Badge tone={record.afterClose ? "warn" : "neutral"}>{record.actionText}</Badge>}
                meta={[formatDateTime(record.atISO), record.actorName]}
                detail={[record.kindLabel, record.reason ? `Why: ${record.reason}` : ""]}
                selecting={selecting}
                onOpen={() => setOpenId(record._id)}
                wrapTitle
              />
            )}
            emptyState={
              <EmptyState
                icon={<History size={18} />}
                title={filtered ? "No changes match these filters" : "No changes to the books yet"}
                description={filtered
                  ? "Widen the dates or clear a filter."
                  : "Edits to journal entries, transactions, accounts, periods and the books lock are listed here as they happen."}
                action={filtered ? <button type="button" className="btn btn--sm" onClick={() => setFilters(EMPTY_FILTERS)}>Clear filters</button> : undefined}
              />
            }
          />
          {hasMore && (
            <div className="change-log__more">
              <button type="button" className="btn btn--sm" disabled={loadingMore} onClick={() => void loadMore()}>
                {loadingMore ? "Loading…" : "Load older changes"}
              </button>
            </div>
          )}
        </>
      )}
      <Drawer open={!!open} onClose={() => setOpenId(null)} title={open ? `${open.kindLabel}: ${actionLabel(open.action)}` : "Change"}>
        {open && (
          <ol className="ledger-history__list">
            <LedgerChangeItem change={open} showRecord />
          </ol>
        )}
      </Drawer>
    </div>
  );
}
