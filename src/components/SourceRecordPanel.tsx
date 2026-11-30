import { useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { Copy, Database, Lock } from "lucide-react";
import { api } from "@/lib/convexApi";
import { Badge, type ToneVariant } from "./ui";
import { useToast } from "./Toast";
import { formatDate, formatDateTime } from "../lib/format";
import { providerLabel } from "../../shared/bills";
import type { SourceRecordView } from "../../shared/functions/recordLinks";

/** How the panel sits in its host: a drawer section, the transaction side panel, or a page card. */
export type SourceRecordPanelVariant = "drawer" | "panel" | "card";

const STATUS_TONE: Record<string, ToneVariant> = { Linked: "success", Verified: "success", NeedsReview: "warn", Rejected: "danger" };
const STATUS_LABEL: Record<string, string> = { NeedsReview: "Needs review" };

/** The raw payload as stored, pretty-printed when it is JSON. */
export function formatSourcePayload(excerpt: string): string {
  try {
    return JSON.stringify(JSON.parse(excerpt), null, 2);
  } catch {
    return excerpt;
  }
}

/**
 * "Source record": where an imported record came from. For each provenance
 * row: the system (Wave, Vancity…), the record's id there, the source
 * document, review status, when it was imported and the raw payload
 * (collapsed, pretty-printed). Restricted payloads say they are withheld
 * rather than showing nothing. Renders nothing for a record with no source
 * rows, so it can sit on any record's detail view.
 */
export function SourceRecordPanel({
  societyId,
  targetTable,
  targetId,
  variant = "drawer",
  title = "Source record",
}: {
  societyId: string;
  /** The record's table, e.g. "bills", "financialTransactions", "payRuns", "employees", "documents". */
  targetTable: string;
  targetId: string;
  variant?: SourceRecordPanelVariant;
  title?: string;
}) {
  const rows = useQuery(api.recordLinks.sourceRecords, { societyId, targetTable, targetId }) as SourceRecordView[] | undefined;
  if (!rows || rows.length === 0) return null;
  const headingId = `source-record-${targetTable}-${targetId}`;
  const systems = [...new Set(rows.map((row) => providerLabel(row.externalSystem)))].join(", ");
  const body = (
    <ul className="source-record__list">
      {rows.map((row) => <SourceRecordItem key={row._id} row={row} />)}
    </ul>
  );
  if (variant === "card") {
    return (
      <div className="card source-record">
        <div className="card__head">
          <h2 className="card__title" id={headingId}><Database size={14} aria-hidden="true" /> {title}</h2>
          <span className="card__subtitle">Imported from {systems}</span>
        </div>
        <div className="card__body">{body}</div>
      </div>
    );
  }
  const sectionClass = variant === "panel" ? "transaction-panel__section" : "claim-drawer__section";
  const headingClass = variant === "panel" ? "transaction-panel__heading" : "claim-drawer__section-title";
  return (
    <section className={`${sectionClass} source-record`} aria-labelledby={headingId}>
      <h3 className={headingClass} id={headingId}>{title}</h3>
      {body}
    </section>
  );
}

function SourceRecordItem({ row }: { row: SourceRecordView }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const payload = useMemo(() => (row.excerpt === undefined ? undefined : formatSourcePayload(row.excerpt)), [row.excerpt]);
  const copy = async () => {
    if (payload === undefined) return;
    try {
      await navigator.clipboard.writeText(payload);
      toast.success("Source payload copied");
    } catch {
      toast.info("Couldn't copy", "Select the text and copy it instead.");
    }
  };
  return (
    <li className="source-record__item">
      <div className="source-record__head">
        <Badge tone="info">{providerLabel(row.externalSystem) || row.externalSystem}</Badge>
        <Badge tone={STATUS_TONE[row.status] ?? "neutral"}>{STATUS_LABEL[row.status] ?? row.status}</Badge>
        <span className="source-record__title">{row.sourceTitle}</span>
      </div>
      <dl className="document-facts source-record__facts">
        {row.externalId && <><dt>{providerLabel(row.externalSystem) || "Source"} id</dt><dd className="mono">{row.externalId}</dd></>}
        {row.sourceDate && <><dt>Source date</dt><dd>{formatDate(row.sourceDate)}</dd></>}
        <dt>Imported</dt><dd>{formatDateTime(row.createdAtISO)}</dd>
        {(row.sourceDocument || row.sourceDocumentWithheld) && (
          <>
            <dt>Source document</dt>
            <dd>
              {row.sourceDocument
                ? <Link to={`/app/documents/${row.sourceDocument._id}`}>{row.sourceDocument.title}</Link>
                : <span className="muted"><Lock size={11} aria-hidden="true" /> You don't have access to it</span>}
            </dd>
          </>
        )}
        {row.summary && row.summary !== row.sourceTitle && <><dt>Summary</dt><dd>{row.summary}</dd></>}
        {row.notes && <><dt>Notes</dt><dd>{row.notes}</dd></>}
      </dl>
      {row.excerptWithheld ? (
        <p className="muted source-record__withheld"><Lock size={12} aria-hidden="true" /> The raw record holds payroll details. Only people who manage employee records can open it.</p>
      ) : payload !== undefined ? (
        <details className="source-record__payload" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
          <summary>Raw source data</summary>
          <pre>{payload}</pre>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => void copy()}>
            <Copy size={12} aria-hidden="true" /> Copy
          </button>
        </details>
      ) : null}
    </li>
  );
}
