import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "convex/react";
import { FileText } from "lucide-react";
import { api } from "@/lib/convexApi";
import { Badge, Drawer, EmptyState } from "../../../components/ui";
import { Segmented } from "../../../components/primitives";
import { Select } from "../../../components/Select";
import { formatDate, pluralize } from "../../../lib/format";
import { evidenceReviewStatusLabel, evidenceReviewStatusTone } from "../../../../shared/documentReviewStatus";
import { FIELD_TYPES, RecordListTable, RecordTableEmpty, staticRecordTable } from "@/platform/record-engine";

/** One finance import, as `recordLinks:importedSources` returns it. */
type ImportedSource = {
  key: string;
  externalSystem: string;
  title: string;
  sourceDocument: { _id: string; title: string } | null;
  rows: number;
  linked: number;
  needsReview: number;
  firstDate?: string;
  lastDate?: string;
  tables: Record<string, number>;
};

/** One source line and what it became, as `recordLinks:importedRows` returns it. */
type ImportedRow = {
  _id: string;
  externalId?: string;
  sourceTitle: string;
  sourceDate?: string;
  targetTable?: string;
  targetId?: string;
  status: string;
  summary: string;
  excerpt?: string;
  excerptWithheld: boolean;
  notes?: string;
};

type ImportedRecord = Record<string, unknown> & { _id: string; row: ImportedRow };

const LIVE_KEY = "live";

/** What an imported line became, in words. */
const RECORD_KIND: Record<string, string> = {
  bills: "Bill",
  accountingCounterparties: "Vendor",
  financialTransactions: "Bank line",
  financialAccounts: "Account",
  financialConnections: "Connection",
  journalEntries: "Journal entry",
  payRuns: "Pay run",
  payStatements: "Pay statement",
  employees: "Employee",
  documents: "Document",
};

const SYSTEM_LABEL: Record<string, string> = { wave: "Wave", vancity: "Vancity", csv: "CSV", paperless: "Paperless" };

/** Where the record an imported line became opens. */
function recordHref(row: ImportedRow): string | null {
  if (!row.targetId) return null;
  const id = encodeURIComponent(row.targetId);
  switch (row.targetTable) {
    case "bills": return `/app/bills?record=${id}`;
    case "accountingCounterparties": return `/app/bills/vendors?record=${id}`;
    case "financialTransactions": return `/app/financials?tab=transactions&transaction=${id}`;
    case "financialAccounts": return `/app/financials/accounts?record=${id}`;
    case "payRuns": return `/app/payroll?record=${id}`;
    case "employees": return `/app/employees?record=${id}`;
    case "documents": return `/app/documents/${id}`;
    default: return null;
  }
}

const ROWS_TABLE = staticRecordTable({
  id: "imported-data:rows",
  nameSingular: "importedSourceRow",
  namePlural: "importedSourceRows",
  labelSingular: "Imported line",
  labelPlural: "Imported lines",
  labelIdentifierFieldName: "sourceTitle",
  openRecordIn: "drawer",
  fields: [
    { name: "sourceTitle", label: "Source line", fieldType: FIELD_TYPES.TEXT, size: 320, config: { groupable: false } },
    { name: "sourceDate", label: "Date", fieldType: FIELD_TYPES.DATE, size: 120 },
    { name: "kind", label: "Became", fieldType: FIELD_TYPES.TEXT, size: 140 },
    { name: "status", label: "Status", fieldType: FIELD_TYPES.TEXT, size: 130 },
    { name: "summary", label: "Summary", fieldType: FIELD_TYPES.TEXT, size: 260, isVisible: false },
  ],
  sorts: [{ field: "sourceDate", direction: "desc" }],
});

/**
 * Financials › Imported data: everything brought in from outside, by source.
 * The live Wave connection (its cached accounts, vendors and products) and
 * every imported file (the Wave history export, a Vancity statement, a later
 * CSV) each get a view; a source's lines show what each became (a bill, a
 * bank line, a pay run…) and whether it still needs review. New import
 * sources appear here on their own, from their provenance rows.
 */
export function ImportedDataTab({ societyId, liveWave, importForm }: {
  societyId: string;
  /** The live Wave connection's data, when one is connected. */
  liveWave: ReactNode | null;
  /** Bring in more (bank or card CSV). */
  importForm: ReactNode | null;
}) {
  const data = useQuery(api.recordLinks.importedSources, { societyId: societyId as never }) as { sources: ImportedSource[]; truncated: boolean } | undefined;
  const sources = useMemo(() => data?.sources ?? [], [data]);
  // One choice per system (Wave, Vancity, Paperless…); a system with several files picks one inside.
  const systems = useMemo(() => {
    const bySystem = new Map<string, ImportedSource[]>();
    for (const source of sources) bySystem.set(source.externalSystem, [...(bySystem.get(source.externalSystem) ?? []), source]);
    return [...bySystem.entries()]
      .map(([system, members]) => ({ system, members: [...members].sort((a, b) => b.rows - a.rows), rows: members.reduce((sum, member) => sum + member.rows, 0) }))
      .sort((a, b) => b.rows - a.rows);
  }, [sources]);
  const [systemChoice, setSystemChoice] = useState<string | null>(null);
  const [sourceChoice, setSourceChoice] = useState<Record<string, string>>({});
  const selected = systemChoice ?? (liveWave ? LIVE_KEY : systems[0]?.system ?? LIVE_KEY);
  const system = systems.find((item) => item.system === selected) ?? null;
  const source = system ? system.members.find((member) => member.key === sourceChoice[system.system]) ?? system.members[0] : null;

  const items = [
    ...(liveWave ? [{ id: LIVE_KEY, label: "Wave (live)" }] : []),
    ...systems.map((item) => ({ id: item.system, label: systemLabel(item.system, Boolean(liveWave)), count: item.rows })),
  ];

  return (
    <div className="imported-data">
      {items.length > 1 && (
        <Segmented className="imported-data__sources" aria-label="Import sources" value={selected} onChange={setSystemChoice} items={items} />
      )}
      {data === undefined && !liveWave && <p className="muted" role="status">Loading imports…</p>}
      {selected === LIVE_KEY && liveWave}
      {system && system.members.length > 1 && source && (
        <label className="imported-data__file">
          <span className="muted">File</span>
          <Select
            aria-label={`${systemLabel(system.system, false)} file`}
            value={source.key}
            onChange={(key) => setSourceChoice((current) => ({ ...current, [system.system]: key }))}
            options={system.members.map((member) => ({ value: member.key, label: `${member.title} (${member.rows.toLocaleString()})` }))}
          />
        </label>
      )}
      {selected !== LIVE_KEY && source && <ImportedSourceView societyId={societyId} source={source} />}
      {data && !sources.length && !liveWave && (
        <EmptyState icon={<FileText size={18} />} title="Nothing imported yet" description="Imported statements, provider exports and connected bookkeeping show up here, each line with the record it became." />
      )}
      {data?.truncated && <p className="muted imported-data__note">Only the most recent imports are summarised here.</p>}
      {importForm}
    </div>
  );
}

/** A system's chip: a file-based Wave import reads "Wave export" beside the live connection. */
function systemLabel(system: string, liveWave: boolean) {
  const label = SYSTEM_LABEL[system] ?? system;
  return system === "wave" && liveWave ? `${label} export` : label;
}

function sourceLabel(source: ImportedSource) {
  const system = SYSTEM_LABEL[source.externalSystem] ?? source.externalSystem;
  return source.title.toLowerCase().includes(system.toLowerCase()) ? source.title : `${system} · ${source.title}`;
}

function ImportedSourceView({ societyId, source }: { societyId: string; source: ImportedSource }) {
  const data = useQuery(api.recordLinks.importedRows, { societyId: societyId as never, sourceKey: source.key }) as { rows: ImportedRow[]; truncated: boolean } | undefined;
  const [openId, setOpenId] = useState<string | null>(null);
  const records = useMemo<ImportedRecord[]>(() => (data?.rows ?? []).map((row) => ({
    _id: row._id,
    sourceTitle: row.sourceTitle,
    sourceDate: row.sourceDate ?? null,
    kind: row.targetTable ? RECORD_KIND[row.targetTable] ?? row.targetTable : "",
    status: evidenceReviewStatusLabel(row.status),
    summary: row.summary,
    row,
  })), [data]);
  const open = openId ? records.find((record) => record._id === openId)?.row ?? null : null;
  const kinds = Object.entries(source.tables).sort((a, b) => b[1] - a[1]).map(([table, count]) => pluralize(count, (RECORD_KIND[table] ?? table).toLowerCase()));

  return (
    <section className="imported-source" aria-label={source.title}>
      <div className="imported-source__head">
        <div style={{ minWidth: 0 }}>
          <h2 className="imported-source__title">{sourceLabel(source)}</h2>
          <p className="imported-source__meta">
            {kinds.join(" · ")}
            {source.firstDate && source.lastDate ? ` · ${formatDate(source.firstDate)} – ${formatDate(source.lastDate)}` : ""}
          </p>
        </div>
        <div className="imported-source__facts">
          <Badge tone="success">{pluralize(source.linked, "linked line")}</Badge>
          {source.needsReview > 0 && <Badge tone="warn">{source.needsReview.toLocaleString()} to review</Badge>}
          {source.sourceDocument && <Link className="btn btn--ghost btn--sm" to={`/app/documents/${source.sourceDocument._id}`}><FileText size={12} aria-hidden="true" /> Source file</Link>}
        </div>
      </div>
      <RecordListTable<ImportedRecord>
        table={ROWS_TABLE}
        tableId={`imported-data-${source.externalSystem}`}
        label="Imported lines"
        records={records}
        loading={data === undefined}
        onOpen={(record) => setOpenId(record._id)}
        renderCell={({ record, field }) => {
          if (field.name === "status") return <Badge tone={evidenceReviewStatusTone(record.row.status)}>{evidenceReviewStatusLabel(record.row.status)}</Badge>;
          return undefined;
        }}
        emptyState={<RecordTableEmpty title="No lines you can open in this import" />}
      />
      {data?.truncated && <p className="muted imported-data__note">Showing the first {records.length.toLocaleString()} lines.</p>}
      <Drawer open={Boolean(open)} onClose={() => setOpenId(null)} title={open?.sourceTitle ?? "Imported line"}>
        {open && <ImportedRowDetails row={open} />}
      </Drawer>
    </section>
  );
}

function ImportedRowDetails({ row }: { row: ImportedRow }) {
  const href = recordHref(row);
  const pretty = useMemo(() => {
    if (!row.excerpt) return null;
    try {
      return JSON.stringify(JSON.parse(row.excerpt), null, 2);
    } catch {
      return row.excerpt;
    }
  }, [row.excerpt]);
  return (
    <div className="col" style={{ gap: 12 }}>
      <dl className="document-facts">
        <dt>Status</dt><dd><Badge tone={evidenceReviewStatusTone(row.status)}>{evidenceReviewStatusLabel(row.status)}</Badge></dd>
        {row.sourceDate && <><dt>Date</dt><dd>{formatDate(row.sourceDate)}</dd></>}
        {row.targetTable && <><dt>Became</dt><dd>{href ? <Link to={href}>Open {(RECORD_KIND[row.targetTable] ?? row.targetTable).toLowerCase()}</Link> : RECORD_KIND[row.targetTable] ?? row.targetTable}</dd></>}
        {row.externalId && <><dt>Source id</dt><dd className="mono">{row.externalId}</dd></>}
        <dt>Summary</dt><dd>{row.summary}</dd>
        {row.notes && <><dt>Note</dt><dd>{row.notes}</dd></>}
      </dl>
      {row.excerptWithheld && <p className="muted">The source details are restricted to people who can open payroll records.</p>}
      {pretty && (
        <details className="disclosure">
          <summary>Source data as imported</summary>
          <pre className="imported-source__excerpt">{pretty}</pre>
        </details>
      )}
    </div>
  );
}
