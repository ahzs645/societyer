import { useEffect, useState } from "react";
import { useQuery } from "convex/react";
import { useConfirm } from "../components/Modal";
import { usePermissions } from "../hooks/usePermissions";
import { usePermissionedMutation } from "../hooks/usePermissionedMutation";
import { api } from "@/lib/convexApi";
import { useSociety } from "../hooks/useSociety";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Drawer, Field, Badge } from "../components/ui";
import { Select } from "../components/Select";
import { Plus, ShieldCheck, Trash2 } from "lucide-react";
import { formatDate } from "../lib/format";
import { appliesBcPrivacyRules } from "../../shared/entityRuleScope";
import { RecordTableMetadataEmpty } from "../components/RecordTableMetadataEmpty";
import { MarkdownEditor } from "../components/MarkdownEditor";
import { DatePicker } from "../components/DatePicker";
import {
  RecordTable,
  RecordTableScope,
  RecordTableViewToolbar,
  RecordTableFilterChips,
  RecordTableFilterPopover,
  useObjectRecordTableData,
} from "@/platform/record-engine";
import type { Id } from "../../convex/_generated/dataModel";
import { todayDateOnly } from "../../shared/dateOnly";

/**
 * PIPA + CASL training records. The record table shows the date
 * columns as plain ISO; the "next due" chip (overdue / in N days) is
 * kept as a `renderCell` override so the muted/warn/danger styling
 * continues to reflect the days-left heuristic.
 */
export function PipaTrainingPage() {
  const society = useSociety();
  const permissions = usePermissions();
  const canWrite = permissions.loaded && permissions.can("attestations:write");
  const items = useQuery(api.pipaTraining.list, society ? { societyId: society._id } : "skip");
  const create = usePermissionedMutation(api.pipaTraining.create, canWrite);
  const update = usePermissionedMutation(api.pipaTraining.update, canWrite);
  const confirm = useConfirm();
  const remove = usePermissionedMutation(api.pipaTraining.remove, canWrite);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<any>(null);
  const [currentViewId, setCurrentViewId] = useState<Id<"views"> | undefined>(undefined);
  const [filterOpen, setFilterOpen] = useState(false);

  useEffect(() => {
    if (!canWrite) setOpen(false);
  }, [canWrite]);

  const tableData = useObjectRecordTableData({
    societyId: society?._id,
    nameSingular: "pipaTraining",
    viewId: currentViewId,
  });

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  // The saved activity assessment controls the BC-specific training label.
  const bcPrivacy = appliesBcPrivacyRules(society);

  const openNew = () => {
    if (!canWrite) return;
    setForm({
      participantName: "",
      role: "Staff",
      topic: bcPrivacy ? "PIPA" : "Privacy-refresh",
      completedAtISO: todayDateOnly(),
      nextDueAtISO: new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10),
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

  return (
    <div className="page">
      <PageHeader
        title={bcPrivacy ? "PIPA training" : "Privacy training"}
        icon={<ShieldCheck size={16} />}
        iconColor="green"
        subtitle="Privacy and anti-spam training for directors, staff and volunteers."
        info={bcPrivacy
          ? <p>Training records for BC's Personal Information Protection Act (PIPA) and Canada's anti-spam law (CASL). Set refresher dates from the roles, risks and organizational policy; annual renewal is an optional practice.</p>
          : <p>Privacy and Canada's anti-spam law (CASL) training records. Confirm the applicable rules and set refresher dates from the roles, risks and organizational policy; annual renewal is an optional practice.</p>}
        actions={
          <button className="btn-action btn-action--primary" onClick={openNew} disabled={!canWrite}>
            <Plus size={12} /> Log training
          </button>
        }
      />

      {showMetadataWarning ? (
        <RecordTableMetadataEmpty societyId={society?._id} objectLabel={bcPrivacy ? "PIPA-training" : "privacy-training"} />
      ) : tableData.objectMetadata ? (
        <RecordTableScope
          tableId="pipa-training"
          objectMetadata={tableData.objectMetadata}
          hydratedView={tableData.hydratedView}
          records={records}
          onUpdate={canWrite ? async ({ recordId, fieldName, value }) => {
            if (!canWrite) return;
            await update({
              id: recordId as Id<"pipaTrainings">,
              patch: { [fieldName]: value } as any,
            });
          } : undefined}
        >
          <RecordTableViewToolbar
            societyId={society._id}
            objectMetadataId={tableData.objectMetadata._id as Id<"objectMetadata">}
            icon={<ShieldCheck size={14} />}
            label="All training records"
            views={tableData.views}
            currentViewId={currentViewId ?? tableData.views[0]?._id ?? null}
            onChangeView={(viewId) => setCurrentViewId(viewId as Id<"views">)}
            onOpenFilter={() => setFilterOpen((x) => !x)}
          />
          <RecordTableFilterPopover open={filterOpen} onClose={() => setFilterOpen(false)} />
          <RecordTableFilterChips />
          <RecordTable
            loading={tableData.loading || items === undefined}
            renderCell={({ field, value }) => {
              if (field.name === "nextDueAtISO") {
                if (!value) return <span className="muted">—</span>;
                const days = Math.floor(
                  (new Date(String(value)).getTime() - Date.now()) / 86_400_000,
                );
                return (
                  <span className="row" style={{ gap: 6, alignItems: "center" }}>
                    <span>{formatDate(String(value))}</span>
                    <Badge tone={days < 0 ? "danger" : days <= 30 ? "warn" : "info"}>
                      {days < 0 ? `${-days}d overdue` : `in ${days}d`}
                    </Badge>
                  </span>
                );
              }
              return undefined;
            }}
            renderRowActions={(r) => (
              <button
                className="btn btn--ghost btn--sm btn--icon"
                aria-label={`Delete training record for ${r.participantName}`}
                data-row-action-label="Delete training record"
                disabled={!canWrite}
                onClick={async () => {
                  const ok = await confirm({
                    title: "Delete training record?",
                    message: `Permanently delete the training record for ${r.participantName}?`,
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
        title="Log training"
        footer={<><button className="btn" onClick={() => setOpen(false)}>Cancel</button><button className="btn btn--accent" onClick={save} disabled={!canWrite}>Save</button></>}
      >
        {form && (
          <div>
            <Field label="Participant"><input className="input" value={form.participantName} onChange={(e) => setForm({ ...form, participantName: e.target.value })} /></Field>
            <Field label="Email"><input className="input" value={form.participantEmail ?? ""} onChange={(e) => setForm({ ...form, participantEmail: e.target.value })} /></Field>
            <div className="row" style={{ gap: 12 }}>
              <Field label="Role">
                <Select value={form.role} onChange={(value) => setForm({ ...form, role: value })}
                  options={[{ value: "Director", label: "Director" }, { value: "Staff", label: "Staff" }, { value: "Volunteer", label: "Volunteer" }]} />
              </Field>
              <Field label="Topic">
                <Select value={form.topic} onChange={(value) => setForm({ ...form, topic: value })}
                  options={[{ value: "PIPA", label: "PIPA" }, { value: "CASL", label: "CASL" }, { value: "Privacy-refresh", label: "Privacy-refresh" }]} />
              </Field>
            </div>
            <div className="row" style={{ gap: 12 }}>
              <Field label="Completed"><DatePicker value={form.completedAtISO} onChange={(value) => setForm({ ...form, completedAtISO: value })} /></Field>
              <Field label="Next due"><DatePicker value={form.nextDueAtISO ?? ""} onChange={(value) => setForm({ ...form, nextDueAtISO: value })} /></Field>
            </div>
            <Field label="Trainer"><input className="input" value={form.trainer ?? ""} onChange={(e) => setForm({ ...form, trainer: e.target.value })} /></Field>
            <Field label="Notes"><MarkdownEditor rows={4} value={form.notes ?? ""} onChange={(markdown) => setForm({ ...form, notes: markdown })} /></Field>
          </div>
        )}
      </Drawer>
    </div>
  );
}
