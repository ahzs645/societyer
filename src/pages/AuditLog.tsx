import { useMemo, useState } from "react";
import { useConvex, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { useSociety } from "../hooks/useSociety";
import { usePermissions } from "../hooks/usePermissions";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Badge } from "../components/ui";
import { Shield, Download } from "lucide-react";
import { RecordTableMetadataEmpty } from "../components/RecordTableMetadataEmpty";
import {
  RecordTable,
  RecordTableScope,
  RecordTableToolbar,
  RecordTableFilterChips,
  RecordTableFilterPopover,
  useObjectRecordTableData,
} from "@/platform/record-engine";
import type { Id } from "../../convex/_generated/dataModel";
import { todayDateOnly } from "../../shared/dateOnly";
import { formatDateTime } from "../lib/format";
import { useToast } from "../components/Toast";
import { collectServerCsv, downloadCsvText, type CsvPage } from "../features/financials/changeLog/serverCsvExport";

/** "written_resolution" / "opened" → "Written resolution" / "Opened". */
function sentenceLabel(value: unknown) {
  const text = String(value ?? "").replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1).toLowerCase() : "";
}

/**
 * Append-only activity log. Migrated to RecordTable so it shares the
 * uniform search/filter/sort/column-visibility UX with the rest of the
 * app — but all fields are seeded as `isReadOnly` so the inline editor
 * stays out of reach (every row is machine-written).
 *
 * Views are intentionally *not* saveable here (a log doesn't need
 * per-user view config), so we use the plain `RecordTableToolbar`
 * rather than `RecordTableViewToolbar`.
 */
export function AuditLogPage() {
  const society = useSociety();
  const activity = useQuery(
    api.activity.list,
    society ? { societyId: society._id, limit: 500 } : "skip",
  );
  const permissions = usePermissions();
  const users = useQuery(
    api.users.list,
    society && permissions.loaded && permissions.can("users:read") ? { societyId: society._id } : "skip",
  );
  const [currentViewId, setCurrentViewId] = useState<Id<"views"> | undefined>(undefined);
  const [filterOpen, setFilterOpen] = useState(false);
  const [exporting, setExporting] = useState<number | null>(null);
  const convex = useConvex();
  const toast = useToast();
  // Older membership entries stored the acting user's row id as `actor`.
  // Show the person's name instead of a raw id where it can be resolved.
  const records = useMemo(() => {
    const nameById = new Map<string, string>(
      ((users ?? []) as any[]).map((user) => [String(user._id), String(user.displayName || user.email || user._id)]),
    );
    return ((activity ?? []) as any[])
      .map((row) => nameById.has(String(row.actor)) ? { ...row, actor: nameById.get(String(row.actor)) } : row)
      // A local "Act as" preview records the workspace's own user too.
      .map((row) => row.realActorName ? { ...row, actor: `${row.actor} (by ${row.realActorName}, using Act as)` } : row)
      // Newest first: a log is read from the latest entry down.
      .sort((a, b) => String(b.createdAtISO ?? "").localeCompare(String(a.createdAtISO ?? "")));
  }, [activity, users]);

  const tableData = useObjectRecordTableData({
    societyId: society?._id,
    nameSingular: "auditLogEntry",
    viewId: currentViewId,
  });

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const showMetadataWarning = !tableData.loading && !tableData.objectMetadata;

  // The whole log, produced on the server page by page: not only the rows this screen loaded.
  const exportCsv = async () => {
    setExporting(0);
    try {
      const { csv, rows } = await collectServerCsv(
        async (cursor) => (await convex.query(api.activity.exportPage, { societyId: society._id, cursor })) as CsvPage,
        (count) => setExporting(count),
      );
      downloadCsvText(csv, `societyer-audit-${todayDateOnly()}.csv`);
      toast.success("Audit log exported", `${rows.toLocaleString()} entr${rows === 1 ? "y" : "ies"}.`);
    } catch (error: unknown) {
      toast.error("Audit log not exported", error instanceof Error ? error.message : undefined);
    } finally {
      setExporting(null);
    }
  };

  return (
    <div className="page">
      <PageHeader
        title="Audit log"
        icon={<Shield size={16} />}
        iconColor="red"
        description="Every change, signature and bot run, newest first."
        info={<p>Every create, update, signature and bot run is recorded here. Use it for compliance evidence and incident review.</p>}
        actions={
          <button className="btn-action" disabled={exporting !== null} onClick={() => void exportCsv()}>
            <Download size={12} /> {exporting !== null ? `Exporting… ${exporting.toLocaleString()}` : "Export all (CSV)"}
          </button>
        }
      />

      {showMetadataWarning ? (
        <RecordTableMetadataEmpty societyId={society?._id} objectLabel="audit log" />
      ) : tableData.objectMetadata ? (
        <RecordTableScope
          tableId="audit-log"
          objectMetadata={tableData.objectMetadata}
          hydratedView={tableData.hydratedView}
          records={records}
        >
          <RecordTableToolbar
            icon={<Shield size={14} />}
            label="Activity"
            views={tableData.views}
            currentViewId={currentViewId ?? tableData.views[0]?._id ?? null}
            onChangeView={(viewId) => setCurrentViewId(viewId as Id<"views">)}
            onOpenFilter={() => setFilterOpen((x) => !x)}
          />
          <RecordTableFilterPopover open={filterOpen} onClose={() => setFilterOpen(false)} />
          <RecordTableFilterChips />
          <RecordTable
            loading={tableData.loading || activity === undefined}
            renderCell={({ field, value }) => {
              // Entity type renders as a Badge to match the old DataTable
              // look. Everything else falls through to the default
              // metadata-driven display.
              if (field.name === "entityType") {
                // "society" is the stored name of the organization-profile record for every entity kind.
                return value ? <Badge>{value === "society" ? "Organization" : sentenceLabel(value)}</Badge> : null;
              }
              if (field.name === "action") {
                return <span>{sentenceLabel(value)}</span>;
              }
              if (field.name === "createdAtISO") {
                return value ? <span style={{ whiteSpace: "nowrap" }}>{formatDateTime(String(value))}</span> : null;
              }
              if (field.name === "summary") {
                return <span>{String(value ?? "")}</span>;
              }
              return undefined;
            }}
          />
        </RecordTableScope>
      ) : (
        <div className="record-table__loading">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="record-table__loading-row" />
          ))}
        </div>
      )}
    </div>
  );
}
