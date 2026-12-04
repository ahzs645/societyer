import { Link } from "react-router-dom";
import { AlertTriangle, CheckCircle2, Undo2, Users } from "lucide-react";
import { FIELD_TYPES, RecordListTable, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import { Badge, EmptyState } from "../../components/ui";
import { Money } from "../../components/Money";
import { formatDate, formatDateTime } from "../../lib/format";
import { PAYABLE_ISSUE_LABEL } from "../../../shared/payables/consolidation";
import type { PayableItemView, PayablesWorkspace } from "./types";

/**
 * The Problems, By person and Linked tabs of the Payouts page, each on the
 * shared record table: search, sortable columns, column choice and phone
 * cards with the amount on the first line.
 */

type ItemsById = ReadonlyMap<string, PayableItemView>;

const itemNames = (ids: readonly string[], itemsById: ItemsById) => ids.map((id) => itemsById.get(id)?.description || "Untitled item").join(" · ");

/* ---------------------------------------------------------------- problems */

const PROBLEMS_TABLE = staticRecordTable({
  id: "payout-problems",
  nameSingular: "payoutProblem",
  namePlural: "payoutProblems",
  labelSingular: "Problem",
  labelPlural: "Problems",
  labelIdentifierFieldName: "payeeName",
  fields: [
    { name: "kindLabel", label: "Problem", fieldType: FIELD_TYPES.TEXT, size: 180 },
    { name: "payeeName", label: "Person", fieldType: FIELD_TYPES.TEXT, size: 180 },
    { name: "message", label: "What happened", fieldType: FIELD_TYPES.TEXT, size: 360, config: { groupable: false } },
    { name: "items", label: "Items", fieldType: FIELD_TYPES.TEXT, size: 260, isVisible: false, config: { groupable: false } },
    { name: "amountCents", label: "Amount", fieldType: FIELD_TYPES.CURRENCY, size: 130, config: { isCents: true }, aggregate: "sum" },
  ],
});

type ProblemRecord = { _id: string; kind: string; kindLabel: string; payeeName: string; message: string; items: string; amountCents: number };

export function PayoutProblems({ workspace, itemsById }: { workspace: PayablesWorkspace; itemsById: ItemsById }) {
  const records: ProblemRecord[] = workspace.issues.map((issue, index) => ({
    _id: `${issue.kind}-${issue.itemIds.join(",")}-${index}`,
    kind: issue.kind,
    kindLabel: PAYABLE_ISSUE_LABEL[issue.kind],
    payeeName: issue.payeeName,
    message: issue.message,
    items: itemNames(issue.itemIds, itemsById),
    amountCents: issue.amountCents,
  }));
  return (
    <RecordListTable<ProblemRecord>
      table={PROBLEMS_TABLE}
      tableId="payout-problems"
      label="Where the app and the bank disagree"
      icon={<AlertTriangle size={14} />}
      records={records}
      renderCell={({ record, field }) => {
        if (field.name === "kindLabel") return <Badge tone={record.kind === "long_unpaid" ? "gray" : "warn"}>{record.kindLabel}</Badge>;
        if (field.name === "message") return <span>{record.message}<span className="muted payout-items"> {record.items}</span></span>;
        return undefined;
      }}
      renderPhoneCard={(record) => (
        <RecordTablePhoneCard
          title={<span className="bill-card__head"><span className="bill-card__vendor">{record.payeeName}</span><Money cents={record.amountCents} /><Badge tone={record.kind === "long_unpaid" ? "gray" : "warn"}>{record.kindLabel}</Badge></span>}
          recordName={`${record.kindLabel}: ${record.payeeName}`}
          meta={[record.message]}
          detail={[record.items]}
        />
      )}
      emptyState={<EmptyState icon={<CheckCircle2 size={20} />} title="Nothing to look at" description="Every paid item has a bank payment, and every linked payment matches its items." />}
    />
  );
}

/* -------------------------------------------------------------- by person */

const PEOPLE_TABLE = staticRecordTable({
  id: "payout-people",
  nameSingular: "payoutPerson",
  namePlural: "payoutPeople",
  labelSingular: "Person and month",
  labelPlural: "People and months",
  labelIdentifierFieldName: "payeeName",
  fields: [
    { name: "payeeName", label: "Person", fieldType: FIELD_TYPES.TEXT, size: 200 },
    { name: "month", label: "Month", fieldType: FIELD_TYPES.DATE, size: 120 },
    { name: "itemCount", label: "Items", fieldType: FIELD_TYPES.NUMBER, size: 90 },
    { name: "owedCents", label: "Owed", fieldType: FIELD_TYPES.CURRENCY, size: 130, config: { isCents: true }, aggregate: "sum" },
    { name: "sourcePaidCents", label: "Paid (app says)", fieldType: FIELD_TYPES.CURRENCY, size: 140, config: { isCents: true }, aggregate: "sum" },
    { name: "bankPaidCents", label: "Paid (bank)", fieldType: FIELD_TYPES.CURRENCY, size: 130, config: { isCents: true }, aggregate: "sum" },
    { name: "openCents", label: "Still open", fieldType: FIELD_TYPES.CURRENCY, size: 130, config: { isCents: true }, aggregate: "sum" },
    { name: "issueCount", label: "Problems", fieldType: FIELD_TYPES.NUMBER, size: 100 },
  ],
});

type PersonRecord = { _id: string; payeeName: string; month: string | null; itemCount: number; owedCents: number; sourcePaidCents: number; bankPaidCents: number; openCents: number; issueCount: number };

export function PayoutPeople({ workspace }: { workspace: PayablesWorkspace }) {
  const records: PersonRecord[] = workspace.rows.map((row) => ({
    _id: row.key,
    payeeName: row.payeeName,
    month: row.period ? `${row.period}-01` : null,
    itemCount: row.itemCount,
    owedCents: row.owedCents,
    sourcePaidCents: row.sourcePaidCents,
    bankPaidCents: row.bankPaidCents,
    openCents: row.openCents,
    issueCount: row.issueCount,
  }));
  return (
    <RecordListTable<PersonRecord>
      table={PEOPLE_TABLE}
      tableId="payout-people"
      label="Totals by person and month"
      icon={<Users size={14} />}
      records={records}
      renderCell={({ record, field }) => {
        if (field.name === "month") return record.month ? formatDate(record.month, "MMM yyyy") : <span className="muted">No date</span>;
        if (field.name === "issueCount") return record.issueCount ? <Badge tone="warn">{record.issueCount}</Badge> : <span className="muted">—</span>;
        return undefined;
      }}
      renderPhoneCard={(record) => (
        <RecordTablePhoneCard
          title={<span className="bill-card__head"><span className="bill-card__vendor">{record.payeeName}</span><Money cents={record.openCents} />{record.issueCount ? <Badge tone="warn">{record.issueCount} to check</Badge> : null}</span>}
          recordName={record.payeeName}
          meta={[record.month ? formatDate(record.month, "MMM yyyy") : "No date", <span key="owed">Owed <Money cents={record.owedCents} /></span>, <span key="bank">Bank paid <Money cents={record.bankPaidCents} /></span>]}
        />
      )}
      emptyState={<EmptyState icon={<Users size={20} />} title="Nothing imported yet" description="Import what's owed from a source above to see totals for each person and month." />}
    />
  );
}

/* ------------------------------------------------------------------ linked */

const LINKED_TABLE = staticRecordTable({
  id: "payout-linked",
  nameSingular: "payoutLink",
  namePlural: "payoutLinks",
  labelSingular: "Linked payment",
  labelPlural: "Linked payments",
  labelIdentifierFieldName: "description",
  fields: [
    { name: "date", label: "Paid", fieldType: FIELD_TYPES.DATE, size: 120 },
    { name: "description", label: "Bank line", fieldType: FIELD_TYPES.TEXT, size: 240 },
    { name: "payeeName", label: "Paid to", fieldType: FIELD_TYPES.TEXT, size: 180 },
    { name: "items", label: "Paid for", fieldType: FIELD_TYPES.TEXT, size: 280, config: { groupable: false } },
    { name: "paidCents", label: "Bank amount", fieldType: FIELD_TYPES.CURRENCY, size: 130, config: { isCents: true }, aggregate: "sum" },
    { name: "itemsCents", label: "Items", fieldType: FIELD_TYPES.CURRENCY, size: 120, config: { isCents: true }, aggregate: "sum" },
    { name: "decidedByName", label: "Linked by", fieldType: FIELD_TYPES.TEXT, size: 160 },
    { name: "decidedOn", label: "Linked on", fieldType: FIELD_TYPES.DATE, size: 120, isVisible: false },
  ],
});

type LinkedRecord = { _id: string; transactionId: string; date: string | null; description: string; payeeName: string; items: string; itemParts: Array<{ label: string; cents?: number }>; paidCents: number; itemsCents: number; decidedByName: string; decidedOn: string; decidedAtISO: string; removed: boolean };

export function PayoutLinked({ workspace, itemsById, canWrite, busy, onUndo }: {
  workspace: PayablesWorkspace;
  itemsById: ItemsById;
  canWrite: boolean;
  busy: boolean;
  onUndo: (id: string) => void;
}) {
  const records: LinkedRecord[] = workspace.confirmed.map((row) => {
    const items = row.itemIds.map((id) => itemsById.get(id)).filter((item): item is PayableItemView => Boolean(item));
    return {
      _id: row._id,
      transactionId: row.transactionId,
      date: row.transaction?.date ?? null,
      description: row.transaction?.description ?? "The bank line was removed",
      payeeName: items[0]?.payeeName ?? "",
      // Item names for search; the cell and card draw each part with its amount through <Money>.
      items: (row.allocations?.length ? row.allocations.map(({ itemId }) => itemsById.get(itemId)?.description || "Untitled item") : items.map((item) => item.description || "Untitled item")).join(" · "),
      itemParts: row.allocations?.length
        ? row.allocations.map(({ itemId, amountCents }) => ({ label: itemsById.get(itemId)?.description || "Untitled item", cents: amountCents }))
        : items.map((item) => ({ label: item.description || "Untitled item" })),
      paidCents: row.paidCents,
      itemsCents: row.itemsCents,
      decidedByName: row.decidedByName ?? "",
      decidedOn: row.decidedAtISO.slice(0, 10),
      decidedAtISO: row.decidedAtISO,
      removed: !row.transaction,
    };
  });
  const undo = (record: LinkedRecord) => canWrite ? (
    <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={(event) => { event.stopPropagation(); onUndo(record._id); }} aria-label={`Undo the link for ${record.description}`}>
      <Undo2 size={12} aria-hidden="true" /> Undo
    </button>
  ) : null;
  return (
    <RecordListTable<LinkedRecord>
      table={LINKED_TABLE}
      tableId="payout-linked"
      label="Linked bank payments"
      icon={<CheckCircle2 size={14} />}
      records={records}
      renderCell={({ record, field }) => {
        if (field.name === "date") return record.date ? formatDate(record.date) : <span className="muted">Removed</span>;
        if (field.name === "description" && record.removed) return <span className="muted">{record.description}</span>;
        // The bank line that paid these, opened in its panel.
        if (field.name === "description") return <Link to={`/app/financials/transactions?transaction=${encodeURIComponent(record.transactionId)}`} onClick={(event) => event.stopPropagation()}>{record.description}</Link>;
        if (field.name === "decidedByName") return <span>{record.decidedByName || "—"}<span className="muted"> · {formatDateTime(record.decidedAtISO)}</span></span>;
        if (field.name === "items") return <LinkedItemParts parts={record.itemParts} />;
        return undefined;
      }}
      renderRowActions={(record) => undo(record)}
      renderPhoneCard={(record) => (
        <RecordTablePhoneCard
          title={<span className="bill-card__head"><span className="bill-card__vendor">{record.payeeName || record.description}</span><Money cents={record.paidCents} /></span>}
          recordName={record.description}
          meta={[record.date ? formatDate(record.date) : "Bank line removed", record.description]}
          detail={[<LinkedItemParts key="items" parts={record.itemParts} />]}
        />
      )}
      emptyState={<EmptyState icon={<CheckCircle2 size={20} />} title="No linked payments yet" description="Payments you confirm on the To check tab are listed here, with what they paid." />}
    />
  );
}

/** "November cleaning $630.00 · Layout $40.00": what a linked payment paid, each amount through <Money>. */
function LinkedItemParts({ parts }: { parts: ReadonlyArray<{ label: string; cents?: number }> }) {
  return <span>{parts.map((part, index) => <span key={index}>{index > 0 ? " · " : ""}{part.label}{part.cents !== undefined ? <> <Money cents={part.cents} /></> : null}</span>)}</span>;
}
