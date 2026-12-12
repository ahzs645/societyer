import { LegalGovernanceGuidance } from "../components/LegalGovernanceGuidance";
import { useEffect, useState } from "react";
import { useQuery } from "convex/react";
import { useConfirm } from "../components/Modal";
import { usePermissions } from "../hooks/usePermissions";
import { usePermissionedMutation } from "../hooks/usePermissionedMutation";
import { api } from "@/lib/convexApi";
import { useSociety } from "../hooks/useSociety";
import { organizationVocabulary } from "../lib/organizationVocabulary";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Drawer, Field } from "../components/ui";
import { Select } from "../components/Select";
import { DatePicker } from "../components/DatePicker";
import { Plus, Gavel, Trash2 } from "lucide-react";
import { RecordTableMetadataEmpty } from "../components/RecordTableMetadataEmpty";
import {
  RecordTable,
  RecordTableScope,
  RecordTableViewToolbar,
  RecordTableFilterChips,
  RecordTableFilterPopover,
  useObjectRecordTableData,
} from "@/platform/record-engine";
import type { Id } from "../../convex/_generated/dataModel";
import { MarkdownEditor } from "../components/MarkdownEditor";
import { todayDateOnly } from "../../shared/dateOnly";

/**
 * Court orders affecting the society — required to be kept with
 * governance records under s.20. Detail table uses the metadata-driven
 * record grid; the page keeps its own "Record order" drawer so new rows
 * can attach a document.
 */
export function CourtOrdersPage() {
  const society = useSociety();
  const permissions = usePermissions();
  const canWrite = permissions.loaded && permissions.can("courtOrders:write");
  const items = useQuery(api.courtOrders.list, society ? { societyId: society._id } : "skip");
  const documents = useQuery(api.documents.list, society ? { societyId: society._id } : "skip");
  const create = usePermissionedMutation(api.courtOrders.create, canWrite);
  const update = usePermissionedMutation(api.courtOrders.update, canWrite);
  const confirm = useConfirm();
  const remove = usePermissionedMutation(api.courtOrders.remove, canWrite);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<any>(null);
  const [currentViewId, setCurrentViewId] = useState<Id<"views"> | undefined>(undefined);
  const [filterOpen, setFilterOpen] = useState(false);

  useEffect(() => {
    if (!canWrite) setOpen(false);
  }, [canWrite]);

  const tableData = useObjectRecordTableData({
    societyId: society?._id,
    nameSingular: "courtOrder",
    viewId: currentViewId,
  });

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const openNew = () => {
    if (!canWrite) return;
    setForm({
      title: "",
      orderDate: todayDateOnly(),
      court: "",
      description: "",
      status: "Active",
    });
    setOpen(true);
  };
  const save = async () => {
    if (!canWrite) return;
    await create({ societyId: society._id, ...form });
    setOpen(false);
  };

  const records = (items ?? []) as any[];
  const showMetadataWarning = !tableData.loading && !tableData.objectMetadata;
  // s.20 is the BC Societies Act records section; other entities get neutral wording.
  const vocab = organizationVocabulary(society);

  return (
    <div className="page">
      <PageHeader
        title="Court orders"
        icon={<Gavel size={16} />}
        iconColor="red"
        subtitle={`Orders affecting the ${vocab.organizationNoun}, with the actual terms and supporting record.`}
        actions={
          <button className="btn-action btn-action--primary" onClick={openNew} disabled={!canWrite}>
            <Plus size={12} /> Record order
          </button>
        }
      />

      <LegalGovernanceGuidance organization={society} topic="court_orders" />

      {showMetadataWarning ? (
        <RecordTableMetadataEmpty societyId={society?._id} objectLabel="court-order" />
      ) : tableData.objectMetadata ? (
        <RecordTableScope
          tableId="court-orders"
          objectMetadata={tableData.objectMetadata}
          hydratedView={tableData.hydratedView}
          records={records}
          onUpdate={canWrite ? async ({ recordId, fieldName, value }) => {
            if (!canWrite) return;
            await update({
              id: recordId as Id<"courtOrders">,
              patch: { [fieldName]: value } as any,
            });
          } : undefined}
        >
          <RecordTableViewToolbar
            societyId={society._id}
            objectMetadataId={tableData.objectMetadata._id as Id<"objectMetadata">}
            icon={<Gavel size={14} />}
            label="All court orders"
            views={tableData.views}
            currentViewId={currentViewId ?? tableData.views[0]?._id ?? null}
            onChangeView={(viewId) => setCurrentViewId(viewId as Id<"views">)}
            onOpenFilter={() => setFilterOpen((x) => !x)}
          />
          <RecordTableFilterPopover open={filterOpen} onClose={() => setFilterOpen(false)} />
          <RecordTableFilterChips />
          <RecordTable
            loading={tableData.loading || items === undefined}
            renderRowActions={(r) => (
              <button
                className="btn btn--ghost btn--sm btn--icon"
                aria-label={`Delete court order ${r.title}`}
                data-row-action-label="Delete court order"
                disabled={!canWrite}
                onClick={async () => {
                  const ok = await confirm({
                    title: "Delete court order?",
                    message: `Permanently delete the record for “${r.title}”?`,
                    confirmLabel: "Delete",
                    tone: "danger",
                  });
                  if (ok) await remove({ id: r._id });
                }}
              >
                <Trash2 size={12} />
              </button>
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

      <Drawer
        open={open && canWrite}
        onClose={() => setOpen(false)}
        title="Record court order"
        footer={<><button className="btn" onClick={() => setOpen(false)}>Cancel</button><button className="btn btn--accent" onClick={save} disabled={!canWrite}>Save</button></>}
      >
        {form && (
          <div>
            <Field label="Title"><input className="input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
            <div className="row" style={{ gap: 12 }}>
              <Field label="Court"><input className="input" value={form.court} onChange={(e) => setForm({ ...form, court: e.target.value })} /></Field>
              <Field label="File #"><input className="input" value={form.fileNumber ?? ""} onChange={(e) => setForm({ ...form, fileNumber: e.target.value })} /></Field>
              <Field label="Order date"><DatePicker value={form.orderDate} onChange={(value) => setForm({ ...form, orderDate: value })} /></Field>
            </div>
            <Field label="Description"><MarkdownEditor rows={4} value={form.description} onChange={(markdown) => setForm({ ...form, description: markdown })} /></Field>
            <Field label="Document (optional)">
              <Select value={form.documentId ?? ""} onChange={(value) => setForm({ ...form, documentId: value || undefined })}
                options={[{ value: "", label: "— none —" }, ...(documents ?? []).map((d: any) => ({ value: d._id, label: d.title }))]} />
            </Field>
            <Field label="Status">
              <Select value={form.status} onChange={(value) => setForm({ ...form, status: value })}
                options={[{ value: "Active", label: "Active" }, { value: "Satisfied", label: "Satisfied" }, { value: "Vacated", label: "Vacated" }]} />
            </Field>
          </div>
        )}
      </Drawer>
    </div>
  );
}
