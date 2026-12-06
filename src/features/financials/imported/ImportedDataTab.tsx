import { useMemo, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "convex/react";
import { FileText, RefreshCw } from "lucide-react";
import { api } from "@/lib/convexApi";
import { Badge, Drawer, EmptyState } from "../../../components/ui";
import { Money } from "../../../components/Money";
import { StatusPill, type StatusMeaning } from "../../../components/StatusPill";
import { Segmented } from "../../../components/primitives";
import { formatDate } from "../../../lib/format";
import { evidenceReviewStatusLabel, evidenceReviewStatusTone } from "../../../../shared/documentReviewStatus";
import { FIELD_TYPES, RecordListTable, RecordTableEmpty, staticRecordTable } from "@/platform/record-engine";
import { isWaveLedgerArtifactAccount, waveResourceBadgeLabel } from "../lib/waveResources";
import { financeRecordHref } from "../financeRecordLinks";
import { employeeHref } from "../../businessRegisters/payrollLinks";

/** One imported line, as `recordLinks:importedLines` returns it. */
type ImportedLine = {
  _id: string;
  externalSystem: string;
  sourceFile: { _id: string; title: string } | null;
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

/** A row of the live Wave connection's cache (accounts, vendors, products…). */
type WaveCacheRow = {
  _id: string;
  resourceType?: string;
  label?: string;
  status?: string;
  amountValue?: number | string | null;
  currencyCode?: string;
  fetchedAtISO?: string;
  subtypeValue?: string;
};

/** One row of the table: an imported line or a live Wave record, tagged with where it came from. */
type ImportedRecord = Record<string, unknown> & {
  _id: string;
  origin: { kind: "line"; line: ImportedLine } | { kind: "live"; resource: WaveCacheRow };
};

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

/** One name per system: the live Wave connection and the Wave export are both "Wave". */
const SYSTEM_LABEL: Record<string, string> = { wave: "Wave", vancity: "Vancity", csv: "CSV", paperless: "Paperless" };
const systemLabel = (system: string) => SYSTEM_LABEL[system] ?? system.charAt(0).toUpperCase() + system.slice(1);

const LIVE_FILE = "Live connection";

/** Where the record an imported line became opens. */
function recordHref(line: ImportedLine): string | null {
  if (!line.targetId) return null;
  const id = encodeURIComponent(line.targetId);
  switch (line.targetTable) {
    case "accountingCounterparties": return `/app/bills/vendors?vendor=${id}`;
    case "financialAccounts": return `/app/financials/accounts?account=${id}`;
    case "employees": return employeeHref(line.targetId);
    default: return financeRecordHref(line.targetTable, line.targetId);
  }
}

function amountCents(value: WaveCacheRow["amountValue"]) {
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(number) ? Math.round(number * 100) : null;
}

const IMPORTED_TABLE = staticRecordTable({
  id: "imported-data:all",
  nameSingular: "importedLine",
  namePlural: "importedLines",
  labelSingular: "Imported record",
  labelPlural: "Imported records",
  labelIdentifierFieldName: "line",
  openRecordIn: "drawer",
  fields: [
    { name: "line", label: "Record", fieldType: FIELD_TYPES.TEXT, size: 300, config: { groupable: false } },
    { name: "source", label: "Source", fieldType: FIELD_TYPES.TEXT, size: 110 },
    { name: "kind", label: "Type", fieldType: FIELD_TYPES.TEXT, size: 140 },
    { name: "date", label: "Date", fieldType: FIELD_TYPES.DATE, size: 120 },
    { name: "status", label: "Status", fieldType: FIELD_TYPES.TEXT, size: 120 },
    { name: "amountCents", label: "Amount", fieldType: FIELD_TYPES.CURRENCY, size: 130, config: { isCents: true } },
    { name: "file", label: "File", fieldType: FIELD_TYPES.TEXT, size: 240 },
  ],
  sorts: [{ field: "date", direction: "desc" }],
  groupBy: { field: "source", sort: "label", direction: "asc" },
});

/**
 * Financials › Imported data: one table of everything brought in from
 * outside, each row tagged with its source (Wave, Vancity, Paperless, a CSV…)
 * and file. A system is one source however it arrived: the live Wave
 * connection's accounts, vendors and products and the Wave history export's
 * lines are all "Wave". A line shows what it became (a bill, a bank line, a
 * pay run…) and whether it still needs review; new import sources appear on
 * their own, from their provenance rows.
 */
export function ImportedDataTab({ societyId, liveWave, onOpenWaveResource, onRefreshWave, refreshingWave, importForm, statements }: {
  societyId: string;
  /** Include the live Wave connection's records. */
  liveWave: boolean;
  onOpenWaveResource: (id: string) => void;
  onRefreshWave?: () => void;
  refreshingWave?: boolean;
  /** Bring in more bank or card statements. */
  importForm: ReactNode | null;
  /** Imported statements, budgets and reports awaiting verification. */
  statements: ReactNode;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const openLineId = searchParams.get("record");
  const requested = searchParams.get("view");
  const view: ImportedView = requested === "statements" || (requested === "import" && importForm) ? requested : "records";
  const setView = (next: ImportedView) => {
    const params = new URLSearchParams(searchParams);
    if (next === "records") params.delete("view");
    else {
      params.set("view", next);
      params.delete("record");
    }
    setSearchParams(params, { replace: true });
  };
  const setOpenLineId = (id: string | null) => {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      if (id) {
        next.delete("view");
        next.set("record", id);
      } else next.delete("record");
      return next;
    }, { replace: !id });
  };
  const lines = useQuery(api.recordLinks.importedLines, { societyId: societyId as never }) as { rows: ImportedLine[]; truncated: boolean } | undefined;
  const resources = useQuery(api.waveCache.resources, liveWave ? { societyId: societyId as never, limit: 2000 } : "skip") as WaveCacheRow[] | undefined;

  const records = useMemo<ImportedRecord[]>(() => {
    const fromLines: ImportedRecord[] = (lines?.rows ?? []).map((line) => ({
      _id: line._id,
      line: line.sourceTitle,
      source: systemLabel(line.externalSystem),
      kind: line.targetTable ? RECORD_KIND[line.targetTable] ?? line.targetTable : "Source file",
      date: line.sourceDate ?? null,
      status: evidenceReviewStatusLabel(line.status),
      amountCents: null,
      file: line.sourceFile?.title ?? "",
      origin: { kind: "line", line },
    }));
    // Wave's own ledger rows (a payable per bill, a clearing row per transfer) aren't records anyone opens.
    const fromLive: ImportedRecord[] = (resources ?? []).filter((resource) => !isWaveLedgerArtifactAccount(resource)).map((resource) => ({
      _id: `live:${resource._id}`,
      line: resource.label ?? "Wave record",
      source: "Wave",
      kind: waveResourceBadgeLabel(resource),
      date: resource.fetchedAtISO?.slice(0, 10) ?? null,
      status: resource.status ? importedStatus(resource.status).label : "",
      amountCents: amountCents(resource.amountValue),
      file: LIVE_FILE,
      origin: { kind: "live", resource },
    }));
    return [...fromLive, ...fromLines];
  }, [lines, resources]);

  const counts = useMemo(() => {
    const bySource = new Map<string, number>();
    for (const record of records) bySource.set(String(record.source), (bySource.get(String(record.source)) ?? 0) + 1);
    return [...bySource.entries()].sort((a, b) => b[1] - a[1]);
  }, [records]);
  const toReview = (lines?.rows ?? []).filter((line) => line.status === "NeedsReview").length;
  const openLine = openLineId ? (lines?.rows ?? []).find((line) => line._id === openLineId) ?? null : null;
  const loading = lines === undefined || (liveWave && resources === undefined);

  const views: Array<{ id: ImportedView; label: string; count?: number }> = [
    { id: "records", label: "Records", count: records.length || undefined },
    { id: "statements", label: "Statements to verify" },
    ...(importForm ? [{ id: "import" as const, label: "Import a file" }] : []),
  ];

  return (
    <div className="imported-data">
      <Segmented className="imported-data__views" aria-label="Imported data views" value={view} onChange={setView} items={views} />
      {view === "statements" && statements}
      {view === "import" && importForm}
      {view === "records" && <>
      <div className="imported-data__head">
        <p className="imported-data__summary">
          {counts.map(([source, count]) => `${source} ${count.toLocaleString()}`).join(" · ")}
          {toReview > 0 && <Badge tone="warn">{toReview.toLocaleString()} to review</Badge>}
        </p>
        {onRefreshWave && (
          <button type="button" className="btn btn--ghost btn--sm" onClick={onRefreshWave} disabled={refreshingWave}>
            <RefreshCw size={12} aria-hidden="true" /> Refresh Wave
          </button>
        )}
      </div>
      {!loading && records.length === 0 ? (
        <EmptyState icon={<FileText size={18} />} title="Nothing imported yet" description="Imported statements, provider exports and connected bookkeeping show up here, each record with where it came from." />
      ) : (
        <RecordListTable<ImportedRecord>
          table={IMPORTED_TABLE}
          tableId="imported-data"
          label="Imported records"
          records={records}
          loading={loading}
          onOpen={(record) => {
            if (record.origin.kind === "live") onOpenWaveResource(record.origin.resource._id);
            else setOpenLineId(record.origin.line._id);
          }}
          renderCell={({ record, field }) => {
            if (field.name === "status") {
              if (record.origin.kind === "line") return <Badge tone={evidenceReviewStatusTone(record.origin.line.status)}>{evidenceReviewStatusLabel(record.origin.line.status)}</Badge>;
              if (!record.origin.resource.status) return <span className="muted">—</span>;
              const shown = importedStatus(record.origin.resource.status);
              return <StatusPill meaning={shown.meaning}>{shown.label}</StatusPill>;
            }
            if (field.name === "amountCents") {
              if (record.origin.kind !== "live") return <span className="muted">—</span>;
              const cents = amountCents(record.origin.resource.amountValue);
              return cents === null ? <span className="muted">—</span> : <Money cents={cents} currency={record.origin.resource.currencyCode} />;
            }
            return undefined;
          }}
          emptyState={<RecordTableEmpty title="No imported records match" />}
        />
      )}
      {lines?.truncated && <p className="muted imported-data__note">Only the most recent imported lines are listed.</p>}
      <Drawer open={Boolean(openLine)} onClose={() => setOpenLineId(null)} title={openLine?.sourceTitle ?? "Imported record"}>
        {openLine && <ImportedLineDetails line={openLine} />}
      </Drawer>
      </>}
    </div>
  );
}

type ImportedView = "records" | "statements" | "import";

function ImportedLineDetails({ line }: { line: ImportedLine }) {
  const href = recordHref(line);
  const pretty = useMemo(() => {
    if (!line.excerpt) return null;
    try {
      return JSON.stringify(JSON.parse(line.excerpt), null, 2);
    } catch {
      return line.excerpt;
    }
  }, [line.excerpt]);
  return (
    <div className="col" style={{ gap: 12 }}>
      <dl className="document-facts">
        <dt>Source</dt><dd>{systemLabel(line.externalSystem)}</dd>
        {line.sourceFile && <><dt>File</dt><dd><Link to={`/app/documents/${line.sourceFile._id}`}>{line.sourceFile.title}</Link></dd></>}
        <dt>Status</dt><dd><Badge tone={evidenceReviewStatusTone(line.status)}>{evidenceReviewStatusLabel(line.status)}</Badge></dd>
        {line.sourceDate && <><dt>Date</dt><dd>{formatDate(line.sourceDate)}</dd></>}
        {line.targetTable && <><dt>Became</dt><dd>{href ? <Link to={href}>Open {(RECORD_KIND[line.targetTable] ?? line.targetTable).toLowerCase()}</Link> : RECORD_KIND[line.targetTable] ?? line.targetTable}</dd></>}
        {line.externalId && <><dt>Source id</dt><dd className="mono">{line.externalId}</dd></>}
        <dt>Summary</dt><dd>{line.summary}</dd>
        {line.notes && <><dt>Note</dt><dd>{line.notes}</dd></>}
      </dl>
      {line.excerptWithheld && <p className="muted">The source details are restricted to people who can open payroll records.</p>}
      {pretty && (
        <details className="disclosure">
          <summary>Source data as imported</summary>
          <pre className="imported-source__excerpt">{pretty}</pre>
        </details>
      )}
    </div>
  );
}

/**
 * A status as the other program stored it ("active", "PAID", "PARTIAL") in
 * words and with the shared pill's meaning, so imported rows read like ours.
 */
const IMPORTED_STATUSES: Record<string, { label: string; meaning: StatusMeaning }> = {
  active: { label: "Active", meaning: "open" },
  archived: { label: "Archived", meaning: "void" },
  inactive: { label: "Inactive", meaning: "void" },
  deleted: { label: "Deleted", meaning: "void" },
  draft: { label: "Draft", meaning: "draft" },
  saved: { label: "Draft", meaning: "draft" },
  sent: { label: "Sent", meaning: "open" },
  viewed: { label: "Viewed", meaning: "open" },
  unpaid: { label: "Unpaid", meaning: "open" },
  partial: { label: "Partly paid", meaning: "partial" },
  partially_paid: { label: "Partly paid", meaning: "partial" },
  overdue: { label: "Overdue", meaning: "overdue" },
  paid: { label: "Paid", meaning: "paid" },
  void: { label: "Void", meaning: "void" },
  voided: { label: "Void", meaning: "void" },
};

export function importedStatus(raw: string): { label: string; meaning: StatusMeaning } {
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const known = IMPORTED_STATUSES[key];
  if (known) return known;
  const words = key.replace(/_/g, " ");
  return { label: words.charAt(0).toUpperCase() + words.slice(1), meaning: "open" };
}
