import { useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { api } from "@/lib/convexApi";
import { financeRecordHref } from "../financeRecordLinks";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Badge, SkeletonRows } from "../../../components/ui";
import { formatDateTime } from "../../../lib/format";
import { ACTION_LABELS, type LedgerChangeAction } from "../../../../shared/ledgerChanges";

/** One row of `ledgerChanges.forRecord` / `afterClose` (the Convex wrappers are typed `any`). */
export type LedgerChangeRow = {
  _id: string;
  recordTable: string;
  recordId: string;
  recordLabel: string | null;
  action: string;
  actorName: string;
  atISO: string;
  reason: string | null;
  summary: string;
  ledgerDates: string[];
  changedFields: string[];
  before: unknown;
  after: unknown;
  afterClose: boolean;
  closedContext: string[];
};

const FIELD_LABELS: Record<string, string> = {
  accountingAccountId: "Account",
  amountCents: "Amount",
  basis: "Basis",
  category: "Category",
  closeDate: "Books locked through",
  counterparty: "Payee",
  date: "Date",
  description: "Description",
  entryNumber: "Entry number",
  fundRestrictionId: "Fund",
  gifiCode: "GIFI code",
  lines: "Lines",
  memo: "Memo",
  name: "Name",
  parentAccountId: "Parent account",
  status: "Status",
  t3010Line: "T3010 line",
  tagIds: "Tags",
  accountType: "Type",
  subtype: "Subtype",
  subtypeId: "Subtype",
  subtypeConfirmedAtISO: "Subtype confirmed",
  normalBalance: "Normal balance",
  archivedAtISO: "Archived",
  archivedByUserId: "Archived by",
  code: "Code",
};

export function actionLabel(action: string): string {
  return ACTION_LABELS[action as LedgerChangeAction] ?? action;
}

/** A stored field name in words: "postedAtISO" reads "Posted at", "approvedByUserId" reads "Approved by". */
function fieldLabel(field: string): string {
  if (FIELD_LABELS[field]) return FIELD_LABELS[field];
  const words = field
    .replace(/ISO$/, "")
    .replace(/(UserId|Ids|Id|Cents)$/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase();
  return words.replace(/^./, (letter) => letter.toUpperCase());
}

function valueText(field: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "none";
  // Times read as times; record ids mean nothing to a reader, so say only whether one is set.
  if (/ISO$/.test(field) && typeof value === "string") return formatDateTime(value);
  if (/(Id|Ids)$/.test(field)) return Array.isArray(value) ? `${value.length} set` : "set";
  if (/Cents$/.test(field) && typeof value === "number") return (value / 100).toLocaleString("en-CA", { style: "currency", currency: "CAD" });
  if (field === "amountCents" && typeof value === "number") return (value / 100).toLocaleString("en-CA", { style: "currency", currency: "CAD" });
  if (field === "lines" && Array.isArray(value)) {
    return value
      .map((line) => {
        if (!line || typeof line !== "object") return "";
        const row = line as Record<string, unknown>;
        const amount = typeof row.amountCents === "number" ? (row.amountCents / 100).toFixed(2) : "";
        return `${row.side === "credit" ? "Cr" : "Dr"} ${amount}${row.description ? ` ${String(row.description)}` : ""}`;
      })
      .join("; ");
  }
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function field(snapshot: unknown, key: string): unknown {
  return snapshot && typeof snapshot === "object" ? (snapshot as Record<string, unknown>)[key] : undefined;
}

/** One change: who, when, what, why, and what was already closed. */
export function LedgerChangeItem({ change, showRecord = false }: { change: LedgerChangeRow & { subjectTable?: string | null; subjectId?: string | null }; showRecord?: boolean }) {
  const hasSnapshots = change.changedFields.length > 0 && (change.before !== null || change.after !== null);
  // The record the change is about (a bill or invoice behind its posting, else the record itself), as a link.
  const recordHref = showRecord ? financeRecordHref(change.subjectTable || change.recordTable, change.subjectId || change.recordId) : null;
  return (
    <li className="ledger-history__item">
      <div className="ledger-history__head">
        <Badge tone={change.afterClose ? "warn" : "neutral"}>{actionLabel(change.action)}</Badge>
        <span className="ledger-history__when">{formatDateTime(change.atISO)}</span>
        <span className="ledger-history__who">{change.actorName}</span>
      </div>
      <p className="ledger-history__summary">{change.summary}</p>
      {showRecord && (change.recordLabel || recordHref) && (
        <p className="ledger-history__meta">
          Record: {recordHref ? <Link to={recordHref}>{change.recordLabel || "Open the record"}</Link> : change.recordLabel}
        </p>
      )}
      {change.reason && <p className="ledger-history__meta">Why: {change.reason}</p>}
      {change.closedContext.length > 0 && (
        <p className="ledger-history__closed">After close: {change.closedContext.join("; ")}</p>
      )}
      {hasSnapshots ? (
        <details className="ledger-history__details">
          <summary>What changed ({change.changedFields.map(fieldLabel).join(", ")})</summary>
          <dl>
            {change.changedFields.map((key) => (
              <div key={key}>
                <dt>{fieldLabel(key)}</dt>
                <dd>
                  <span className="ledger-history__before">{valueText(key, field(change.before, key))}</span>
                  <span aria-hidden="true"> → </span>
                  <span className="sr-only">changed to</span>
                  <span>{valueText(key, field(change.after, key))}</span>
                </dd>
              </div>
            ))}
          </dl>
        </details>
      ) : change.changedFields.length > 0 ? (
        <p className="ledger-history__meta">Changed: {change.changedFields.map(fieldLabel).join(", ")}</p>
      ) : null}
    </li>
  );
}

/**
 * The change history of one books record (a journal entry, account, bank
 * transaction, bill or invoice), newest first. Read-only.
 */
export function LedgerHistory({ societyId, recordTable, recordId, title = "History" }: { societyId: string; recordTable: string; recordId: string; title?: string }) {
  const rows = useQuery(api.ledgerChanges.forRecord, { societyId: societyId as Id<"societies">, recordTable, recordId }) as LedgerChangeRow[] | undefined;
  return (
    <section className="ledger-history" aria-label={title}>
      <h3 className="books-register__section-title">{title}</h3>
      {rows === undefined ? (
        <SkeletonRows rows={2} columns={2} />
      ) : rows.length === 0 ? (
        <p className="muted">No changes recorded yet. Changes made from now on are listed here.</p>
      ) : (
        <ol className="ledger-history__list">
          {rows.map((change) => <LedgerChangeItem key={change._id} change={change} />)}
        </ol>
      )}
    </section>
  );
}
