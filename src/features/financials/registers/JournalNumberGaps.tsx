/**
 * The numbering section of the journal entries page: the run of numbers so
 * far, and the gaps report an auditor asks for. Numbers missing from the run
 * are listed with what the books change log recorded about each (the deleted
 * entry, who deleted it and when); entries showing a number outside the run
 * (numbered before the run existed, or repeating another entry's number) are
 * listed too. The table downloads like any other (shared/journalNumbers.ts,
 * shared/functions/journalNumberReports.ts).
 */
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "convex/react";
import { ChevronLeft, ChevronRight, Hash } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { FIELD_TYPES, RecordListTable, RecordTableEmpty, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import { SkeletonRows } from "../../../components/ui";
import { formatDate, formatDateTime, pluralize } from "../../../lib/format";
import { JournalNumber } from "../components/JournalNumber";
import type { JournalGapView, JournalOutsideView } from "../../../../shared/functions/journalNumberReports";

type Status = { highest: string | null; unnumbered: number; unnumberedMore: boolean; outside: number; runningJob: { kind: string } | null };
type Gaps = {
  highest: string | null;
  from: string | null;
  to: string | null;
  numbered: number;
  missing: JournalGapView[];
  outside: JournalOutsideView[];
  outsideMore: boolean;
  previousFrom: number | null;
  nextFrom: number | null;
};

const FINDINGS = {
  deleted: "Missing: entry deleted",
  unexplained: "Missing: no record why",
  duplicate: "Same number as another entry",
  outside: "Not in the run",
} as const;
type FindingKind = keyof typeof FINDINGS;

type FindingRecord = {
  _id: string;
  entryNumber: string;
  sequence: number;
  finding: FindingKind;
  description: string;
  who: string;
  atISO: string;
  date: string;
  reason: string;
  entryId: string | null;
};

const FINDINGS_TABLE = staticRecordTable({
  id: "journal-entries:numbering",
  nameSingular: "journalNumberFinding",
  namePlural: "journalNumberFindings",
  labelSingular: "Numbering finding",
  labelPlural: "Numbering findings",
  labelIdentifierFieldName: "entryNumber",
  viewName: "All numbering findings",
  sorts: [{ field: "entryNumber", direction: "asc" }],
  fields: [
    { name: "entryNumber", label: "Number", fieldType: FIELD_TYPES.TEXT, size: 120, config: { groupable: false } },
    {
      name: "finding",
      label: "Finding",
      fieldType: FIELD_TYPES.SELECT,
      size: 210,
      config: {
        options: [
          { value: "deleted", label: FINDINGS.deleted, color: "gray" },
          { value: "unexplained", label: FINDINGS.unexplained, color: "red" },
          { value: "duplicate", label: FINDINGS.duplicate, color: "amber" },
          { value: "outside", label: FINDINGS.outside, color: "blue" },
        ],
      },
    },
    { name: "description", label: "Entry", fieldType: FIELD_TYPES.TEXT, size: 260 },
    { name: "who", label: "Deleted by", fieldType: FIELD_TYPES.TEXT, size: 160 },
    { name: "atISO", label: "Deleted on", fieldType: FIELD_TYPES.DATE_TIME, size: 170 },
    { name: "date", label: "Entry date", fieldType: FIELD_TYPES.DATE, size: 120 },
    { name: "reason", label: "Recorded reason", fieldType: FIELD_TYPES.TEXT, size: 300 },
  ],
});

function findingsOf(gaps: Gaps): FindingRecord[] {
  const missing = gaps.missing.map((gap): FindingRecord => ({
    _id: `missing:${gap.sequence}`,
    entryNumber: gap.entryNumber,
    sequence: gap.sequence,
    finding: gap.explained ? "deleted" : "unexplained",
    description: gap.description ?? "",
    who: gap.deletedByName ?? "",
    atISO: gap.deletedAtISO ?? "",
    date: gap.entryDate ?? "",
    reason: gap.reason ?? (gap.explained ? "" : "The books change log has no deletion for this number."),
    entryId: null,
  }));
  const outside = gaps.outside.map((row): FindingRecord => ({
    _id: `outside:${row.entryId}`,
    entryNumber: row.entryNumber,
    sequence: Number.MAX_SAFE_INTEGER,
    finding: row.kind,
    description: row.memo,
    who: "",
    atISO: "",
    date: row.date,
    reason: row.kind === "duplicate"
      ? `Numbered before the books gave numbers; ${row.sameAs && row.sameAs !== row.entryNumber ? `${row.sameAs} holds that number` : "another entry shows the same number"}. It keeps the number it shows.`
      : "Numbered before the books gave numbers, in another form. It keeps the number it shows.",
    entryId: row.entryId,
  }));
  return [...missing, ...outside];
}

/** One line on what the run looks like: its range and how many numbers are missing. */
function summaryOf(status: Status | undefined, gaps: Gaps | undefined) {
  if (!status) return "Loading…";
  if (!status.highest) return status.unnumbered ? "Entries have no numbers yet" : "No numbered entries yet";
  const range = `JE-000001 to ${status.highest}`;
  if (!gaps) return range;
  const unexplained = gaps.missing.filter((gap) => !gap.explained).length;
  const issues = gaps.missing.length
    ? `${pluralize(gaps.missing.length, "missing number")}${unexplained ? `, ${unexplained} without a reason` : ""}`
    : "no missing numbers";
  return `${range} · ${issues}`;
}

export function JournalNumberGaps({ societyId, onOpenEntry }: { societyId: Id<"societies">; onOpenEntry: (entryId: string) => void }) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState<number | undefined>(undefined);
  const status = useQuery(api.accounting.journalNumberStatus, { societyId }) as Status | undefined;
  const gaps = useQuery(api.accounting.journalNumberGaps, open ? { societyId, ...(from ? { from } : {}) } : "skip") as Gaps | undefined;
  const records = useMemo(() => (gaps ? findingsOf(gaps) : []), [gaps]);
  const windowed = gaps && (gaps.previousFrom !== null || gaps.nextFrom !== null);

  return (
    <details className="journal-numbers" onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}>
      <summary className="journal-numbers__summary">
        <Hash size={14} aria-hidden="true" />
        <span className="journal-numbers__title">Entry numbers</span>
        <span className="journal-numbers__line muted">{summaryOf(status, gaps)}</span>
      </summary>
      <div className="journal-numbers__body">
        <p className="muted journal-numbers__note">
          The books number every entry when it is created, in one run for the life of the books. A number never changes:
          a posted draft, a voided entry and a reversed entry keep theirs, and a reversal gets its own. A deleted entry's
          number is not used again, and the deletion is recorded in the <Link to="/app/financials/change-log">books change log</Link>.
        </p>
        {status && status.unnumbered > 0 && (
          <p className="notice notice--warn journal-numbers__notice" role="status">
            {status.unnumberedMore ? "More than 1,000" : status.unnumbered.toLocaleString("en-CA")} older {status.unnumbered === 1 && !status.unnumberedMore ? "entry has" : "entries have"} no number yet.{" "}
            <Link to="/app/financials/books-settings#journal-numbers">Number existing entries</Link> in Books settings.
          </p>
        )}
        {windowed && gaps && (
          <div className="journal-numbers__window" role="group" aria-label="Which numbers to check">
            <button type="button" className="btn btn--sm" disabled={gaps.previousFrom === null} onClick={() => setFrom(gaps.previousFrom ?? undefined)}>
              <ChevronLeft size={12} aria-hidden="true" /> Earlier
            </button>
            <span className="muted">Checking {gaps.from} to {gaps.to}</span>
            <button type="button" className="btn btn--sm" disabled={gaps.nextFrom === null} onClick={() => setFrom(gaps.nextFrom ?? undefined)}>
              Later <ChevronRight size={12} aria-hidden="true" />
            </button>
          </div>
        )}
        {open && gaps === undefined ? (
          <SkeletonRows rows={3} columns={4} />
        ) : gaps ? (
          <RecordListTable<FindingRecord>
            variant="card"
            table={FINDINGS_TABLE}
            tableId="journal-number-findings"
            label="Numbering findings"
            records={records}
            onOpen={(record) => { if (record.entryId) onOpenEntry(record.entryId); }}
            renderCell={({ record, field }) => {
              if (field.name === "entryNumber") return <JournalNumber number={record.entryNumber} />;
              if (field.name === "atISO") return record.atISO ? formatDateTime(record.atISO) : <span className="muted">—</span>;
              if (field.name === "date") return record.date ? formatDate(record.date) : <span className="muted">—</span>;
              return undefined;
            }}
            renderPhoneCard={(record, { open: openCard, selecting }) => (
              <RecordTablePhoneCard
                title={<JournalNumber number={record.entryNumber} />}
                recordName={record.entryNumber}
                badge={<span className={`journal-numbers__finding journal-numbers__finding--${record.finding}`}>{FINDINGS[record.finding]}</span>}
                meta={[record.description, record.who, record.atISO ? formatDateTime(record.atISO) : record.date ? formatDate(record.date) : ""]}
                detail={[record.reason]}
                onOpen={record.entryId ? openCard : undefined}
                selecting={selecting}
              />
            )}
            emptyState={
              <RecordTableEmpty
                title="No gaps"
                description={gaps.highest
                  ? `Every number from ${gaps.from} to ${gaps.to} belongs to an entry, and no entry repeats another's number.`
                  : "Numbers appear here once entries are posted. Missing numbers and repeated numbers are listed for review."}
              />
            }
          />
        ) : null}
        {gaps?.outsideMore && <p className="muted journal-numbers__note">Showing the first 200 entries numbered outside the run.</p>}
      </div>
    </details>
  );
}
