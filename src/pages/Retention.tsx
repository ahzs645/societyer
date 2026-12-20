import { useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { usePermissionedMutation } from "../hooks/usePermissionedMutation";
import { usePermissions } from "../hooks/usePermissions";
import { useSociety } from "../hooks/useSociety";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Archive } from "lucide-react";
import { EmptyState } from "../components/ui";
import { usePrompt } from "../components/Modal";
import { useToast } from "../components/Toast";
import { RecordTableMetadataEmpty } from "../components/RecordTableMetadataEmpty";
import { organizationVocabulary } from "../lib/organizationVocabulary";
import {
  RecordTable,
  RecordTableScope,
  RecordTableViewToolbar,
  RecordTableFilterChips,
  RecordTableFilterPopover,
  useObjectRecordTableData,
} from "@/platform/record-engine";
import type { Id } from "../../convex/_generated/dataModel";

/**
 * Records-due-for-review page. The rows are entirely *derived* from
 * the `retention.expiredForSociety` query (each row flattens the doc
 * + overdue metadata). All six columns are read-only in the seed, so
 * the record table has no `onUpdate` handler — flag / archive stay
 * as row action buttons that call `documents.flagForDeletion` and
 * `documents.archive`.
 */
export function RetentionPage() {
  const society = useSociety();
  const { can } = usePermissions();
  const canWrite = can("documents:write");
  const expired = useQuery(
    api.retention.expiredForSociety,
    society ? { societyId: society._id } : "skip",
  );
  const flag = usePermissionedMutation(api.documents.flagForDeletion, canWrite);
  const archive = usePermissionedMutation(api.documents.archive, canWrite);
  const prompt = usePrompt();
  const toast = useToast();
  const [currentViewId, setCurrentViewId] = useState<Id<"views"> | undefined>(undefined);
  const [filterOpen, setFilterOpen] = useState(false);

  const tableData = useObjectRecordTableData({
    societyId: society?._id,
    nameSingular: "retentionRow",
    viewId: currentViewId,
  });

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const rows = (expired ?? []).map((r: any) => ({
    _id: r.doc._id,
    title: r.doc.title,
    category: r.doc.category,
    createdAtISO: r.doc.createdAtISO,
    retentionYears: r.doc.retentionYears,
    daysOverdue: r.daysOverdue,
    flagged: r.doc.flaggedForDeletion,
    doc: r.doc,
  }));

  const showMetadataWarning = !tableData.loading && !tableData.objectMetadata;

  return (
    <div className="page">
      <PageHeader
        title="Records retention"
        icon={<Archive size={16} />}
        iconColor="gray"
        description="Documents past their retention period, due for review."
        info={
          <p>Defaults: 10 years for most records, 7 years for financial records (CRA), and indefinitely for the {organizationVocabulary(society).governingDocuments}. Review before purging.</p>
        }
      />

      {showMetadataWarning ? (
        <RecordTableMetadataEmpty societyId={society?._id} objectLabel="retention-row" />
      ) : tableData.objectMetadata ? (
        <RecordTableScope
          tableId="retention"
          objectMetadata={tableData.objectMetadata}
          hydratedView={tableData.hydratedView}
          records={rows}
        >
          <RecordTableViewToolbar
            societyId={society._id}
            objectMetadataId={tableData.objectMetadata._id as Id<"objectMetadata">}
            icon={<Archive size={14} />}
            label="Expired records"
            views={tableData.views}
            currentViewId={currentViewId ?? tableData.views[0]?._id ?? null}
            onChangeView={(viewId) => setCurrentViewId(viewId as Id<"views">)}
            onOpenFilter={() => setFilterOpen((x) => !x)}
          />
          <RecordTableFilterPopover open={filterOpen} onClose={() => setFilterOpen(false)} />
          <RecordTableFilterChips />
          <RecordTable
            loading={tableData.loading || expired === undefined}
            emptyState={
              <EmptyState
                variant="caught-up"
                icon={<Archive size={18} />}
                title="No records past retention"
                description="Documents appear here once their retention period ends, ready for review."
              />
            }
            renderRowActions={(r) => (
              <>
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!canWrite) return;
                    flag({ id: r._id as any, flagged: !r.flagged });
                  }}
                disabled={!canWrite}
               >
                  {r.flagged ? "Keep record" : "Flag for purge review"}
                </button>
                <button
                  className="btn btn--ghost btn--sm btn--icon"
                  aria-label={`Archive ${r.title}`}
                  onClick={async (e) => {
                    e.stopPropagation();
                    if (!canWrite) return;
                    const reason = await prompt({
                      title: "Archive retained document",
                      message: `"${r.title}" will stay in the audit trail as archived instead of being permanently deleted.`,
                      placeholder: "Reason (required)",
                      confirmLabel: "Archive",
                      required: true,
                    });
                    if (!reason) return;
                    await archive({ id: r._id as any, reason });
                    toast.success("Document archived");
                  }}
                disabled={!canWrite}
               >
                  <Archive size={12} />
                </button>
              </>
            )}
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
