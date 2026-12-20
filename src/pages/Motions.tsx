import { useRecycleRecords } from "@/hooks/useRecycleRecords";
import { recordSaveShortcut } from "@/lib/dialogForm";
import { MotionTagField, withMotionTag } from "@/features/motions/MotionTagField";
import { useRegisterDraft } from "@/features/governance/useRegisterDraft";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "convex/react";
import { BookOpen, CalendarPlus, ClipboardCheck, Gavel, Layers, Pencil, Plus, Tag as TagIcon, X } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../convex/_generated/dataModel";
import { usePermissionedMutation } from "../hooks/usePermissionedMutation";
import { usePermissions } from "../hooks/usePermissions";
import { useSociety } from "../hooks/useSociety";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Badge, Drawer, Field } from "../components/ui";
import { Select } from "../components/Select";
import { useToast } from "../components/Toast";
import { formatDate } from "../lib/format";
import { isRoutineMotion, motionTagLabel } from "../lib/motionGovernance";
import { canPrepareBoardEvidence } from "../lib/siteBoardEvidence";
import { DECIDED_BY_LABELS, DECIDED_BY_VALUES, ROUTINE_MOTION_TAGS } from "../../shared/proceduralMotions";
import { OUTCOME_OVERRIDE_DECIDED_BY, motionOutcomeConsistencyIssues, motionVoteIssues } from "../../shared/motionValidation";
import { RecordTableMetadataEmpty } from "../components/RecordTableMetadataEmpty";
import {
  RecordTable,
  RecordTableScope,
  RecordTableViewToolbar,
  RecordTableFilterChips,
  RecordTableFilterPopover,
  RecordTablePhoneCard,
  useObjectRecordTableData,
} from "@/platform/record-engine";
import { Tabs } from "../components/primitives";
import { useIsMobile } from "../lib/useIsMobile";
import { CreateMenu } from "../components/CreateMenu";
import { MotionBacklogPage } from "./MotionBacklog";
import { MotionLibraryPage } from "./MotionLibrary";
import { UnsupportedDetailsBadge } from "../components/UnsupportedDetailsBadge";

const MOTION_STATUSES = ["Backlog", "Draft", "Agenda", "Moved", "Tabled", "Deferred", "Withdrawn", "Voted", "Archived"];
const MOTION_OUTCOMES = [
  { value: "", label: "—" },
  { value: "Carried", label: "Carried" },
  { value: "Defeated", label: "Defeated" },
];

type MotionForm = {
  title: string;
  text: string;
  status: string;
  outcome: string;
  movedBy: string;
  secondedBy: string;
  votesFor: string;
  votesAgainst: string;
  abstentions: string;
  decidedBy: string;
  outcomeOverrideNote: string;
};

/** G-04: the same vote/outcome rules the server enforces. */
function motionFormIssues(form: MotionForm, resolutionTypeLabel?: string): string[] {
  const num = (v: string) => (v.trim() === "" ? undefined : Number(v));
  return motionVoteIssues({
    outcome: form.outcome || undefined,
    votesFor: num(form.votesFor),
    votesAgainst: num(form.votesAgainst),
    abstentions: num(form.abstentions),
    decidedBy: form.decidedBy || undefined,
    outcomeOverrideNote: form.outcomeOverrideNote || undefined,
    resolutionTypeLabel,
  });
}

// A motion is safely editable from this master page only if it's a genuine
// first-class row that doesn't mirror a meeting's minutes: motions with
// `minutesId` set get overwritten on the next minutes sync, so they must be
// edited in the meeting instead (via the meeting link).
function canEditMotion(m: any): boolean {
  return !m.minutesId;
}

const MOTIONS_TABS = ["motions", "tabled", "templates"] as const;
type MotionsTab = (typeof MOTIONS_TABS)[number];

// The Motions area consolidates the master motions table, the Tabled/backlog
// workflow, and the template library into one tabbed page (driven by ?tab=).
export function MotionsPage() {
  const { can } = usePermissions();
  const canWrite = can("motions:write");
  const [searchParams, setSearchParams] = useSearchParams();
  const tabFromUrl = searchParams.get("tab") as MotionsTab | null;
  const tab: MotionsTab = tabFromUrl && MOTIONS_TABS.includes(tabFromUrl) ? tabFromUrl : "motions";
  const setTab = (next: MotionsTab) =>
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        if (next === "motions") params.delete("tab");
        else params.set("tab", next);
        return params;
      },
      { replace: true },
    );
  // The Backlog and Templates tabs open their composer from the header "+".
  const openComposer = () =>
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        params.set("intent", "add");
        return params;
      },
      { replace: true },
    );

  return (
    <div className="page motions">
      <PageHeader
        title="Motions"
        icon={<Gavel size={16} />}
        iconColor="orange"
        description="Motions with their meetings and outcomes."
        info={
          <p>Motions that exist only inside minutes text appear here once they are extracted or reviewed.</p>
        }
        actions={
          tab === "tabled" ? (
            <CreateMenu items={[{ id: "backlog", label: "New backlog motion", onSelect: openComposer, disabled: !canWrite }]} />
          ) : tab === "templates" ? (
            <CreateMenu items={[{ id: "template", label: "New template", onSelect: openComposer, disabled: !canWrite }]} />
          ) : canPrepareBoardEvidence(can) ? (
            <Link className="btn-action" to="/app/motions/site-evidence"><ClipboardCheck size={14} aria-hidden="true" /> Site evidence</Link>
          ) : undefined
        }
      />
      <Tabs<MotionsTab>
        value={tab}
        onChange={setTab}
        items={[
          { id: "motions", label: "Motions", icon: <Gavel size={13} /> },
          { id: "tabled", label: "Backlog", icon: <Layers size={13} /> },
          { id: "templates", label: "Templates", icon: <BookOpen size={13} /> },
        ]}
      />
      {tab === "motions" && <MotionsTableTab />}
      {tab === "tabled" && <MotionBacklogPage embedded />}
      {tab === "templates" && <MotionLibraryPage embedded />}
    </div>
  );
}

// The master motions table (object-record RecordTable). The seeded "Motions"
// view hides routine bookkeeping (adjournment, accept-previous-minutes, …) via a
// notIn filter on the labels field; switch to "All motions" to see them. Labels
// are free-form and editable inline.
function MotionsTableTab() {
  const society = useSociety();
  const { can } = usePermissions();
  const canWrite = can("motions:write");
  const toast = useToast();
  const [currentViewId, setCurrentViewId] = useState<Id<"views"> | undefined>(undefined);
  const [filterOpen, setFilterOpen] = useState(false);
  const isMobile = useIsMobile();
  const [tagDraft, setTagDraft] = useState<Record<string, string>>({});
  const [savingTags, setSavingTags] = useState<Record<string, boolean>>({});
  const labelEditorDraft = useRegisterDraft<{ id: Id<"motions">; tags: string[]; tagDraft: string }>("motion labels");
  const labels = labelEditorDraft.selected;
  const editor = useRegisterDraft<MotionForm & { _id: string; resolutionTypeLabel?: string }>("motion edits");
  const { selected: form, setSelected: setForm, saving, setSaving } = editor;

  const motions = useQuery(api.motions.list, society ? { societyId: society._id } : "skip");
  const meetings = useQuery(api.meetings.list, society ? { societyId: society._id } : "skip");
  const { moveOne } = useRecycleRecords();
  const removeDraft = usePermissionedMutation(api.motions.remove, canWrite);
  const setTags = usePermissionedMutation(api.motions.setTags, canWrite);
  const update = usePermissionedMutation(api.motions.update, canWrite);

  const tableData = useObjectRecordTableData({
    societyId: society?._id,
    nameSingular: "motion",
    viewId: currentViewId,
  });
  const showMetadataWarning = !tableData.loading && !tableData.objectMetadata;
  // The stored label options use slugs ("previous-minutes"); show their names in
  // filter chips and pickers, and give "Outcome" room for its header.
  const hydratedView = useMemo(() => tableData.hydratedView ? {
    ...tableData.hydratedView,
    columns: tableData.hydratedView.columns.map((column) => {
      if (column.field.name === "outcome") return { ...column, size: Math.max(column.size, 130) };
      if (column.field.name !== "tags") return column;
      const options = (column.field.config as any)?.options;
      return Array.isArray(options) ? {
        ...column,
        field: {
          ...column.field,
          config: { ...column.field.config, options: options.map((option: any) => ({ ...option, label: motionTagLabel(String(option.value)) })) },
        },
      } : column;
    }),
  } : null, [tableData.hydratedView]);

  const meetingById = useMemo(() => {
    const map = new Map<string, any>();
    (meetings ?? []).forEach((m: any) => map.set(String(m._id), m));
    return map;
  }, [meetings]);

  const records = useMemo(() => {
    return (motions ?? []).map((m: any) => {
      const tags = Array.isArray(m.tags) ? m.tags.map(String) : [];
      // Ensure routine motions carry a routine label so the seeded default view's
      // notIn(tags) filter hides them — parity with the old isRoutineMotion(),
      // which also classified by proceduralKind/wording, not just stored tags
      // (a safety net for any imported/legacy row missing procedural tags).
      const tagsForFilter =
        isRoutineMotion(m) && !tags.some((t: string) => ROUTINE_MOTION_TAGS.includes(t))
          ? [...tags, "routine"]
          : tags;
      const meeting = m.primaryMeetingId ? meetingById.get(String(m.primaryMeetingId)) : null;
      return {
        ...m,
        title: m.title || truncate(m.text, 70),
        tags: tagsForFilter,
        meeting: meeting ? `${meeting.title} (${formatDate(meeting.scheduledAt)})` : "",
      };
    });
  }, [motions, meetingById]);

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const updateInlineLabels = async (row: { _id: Id<"motions">; tags: string[] }, remove?: string) => {
    const id = row._id;
    if (!canWrite || savingTags[id]) return;
    const value = (tagDraft[id] ?? "").trim().toLowerCase();
    if (!remove && !value) return;
    const tags = remove ? row.tags.filter(tag => tag !== remove) : withMotionTag(row.tags, value);
    setSavingTags(prev => ({ ...prev, [id]: true }));
    try {
      await setTags({ motionId: id, tags });
      if (!remove) {
        setTagDraft(prev => ({ ...prev, [id]: "" }));
        if (ROUTINE_MOTION_TAGS.includes(value)) {
          toast.info("Labelled as routine", "Find this motion in the All motions view.");
        }
      }
    } catch (error) {
      toast.error("Labels not saved", error instanceof Error ? error.message : "Please try again.");
    } finally {
      setSavingTags(prev => ({ ...prev, [id]: false }));
    }
  };

  const openEdit = (row: any) => {
    if (!canWrite) return;
    void editor.begin({
      _id: row._id,
      resolutionTypeLabel: row.resolutionTypeLabel,
      title: row.title ?? "",
      text: row.text ?? "",
      status: row.status ?? "Draft",
      outcome: row.outcome ?? "",
      movedBy: row.movedBy ?? "",
      secondedBy: row.secondedBy ?? "",
      votesFor: row.votesFor != null ? String(row.votesFor) : "",
      votesAgainst: row.votesAgainst != null ? String(row.votesAgainst) : "",
      abstentions: row.abstentions != null ? String(row.abstentions) : "",
      decidedBy: row.decidedBy ?? "",
      outcomeOverrideNote: row.outcomeOverrideNote ?? "",
    });
  };
  const saveEdit = async () => {
    if (!canWrite || saving || !form || !form.text.trim()) return;
    const num = (v: string) => (v.trim() === "" ? undefined : Number(v));
    const issues = motionFormIssues(form, form.resolutionTypeLabel);
    if (issues.length) {
      toast.error(issues[0]);
      return;
    }
    setSaving(true);
    try {
      await update({
        motionId: form._id as Id<"motions">,
        patch: {
          title: form.title.trim() || undefined,
          text: form.text.trim(),
          status: form.status,
          outcome: form.outcome || undefined,
          movedBy: form.movedBy.trim() || undefined,
          secondedBy: form.secondedBy.trim() || undefined,
          votesFor: num(form.votesFor),
          votesAgainst: num(form.votesAgainst),
          abstentions: num(form.abstentions),
          decidedBy: form.decidedBy || undefined,
          outcomeOverrideNote: form.outcomeOverrideNote.trim() || undefined,
        },
      });
      toast.success("Motion updated");
      editor.finish();
    } catch (err: any) {
      toast.error(err?.message ?? "Could not update motion");
    } finally {
      setSaving(false);
    }
  };

  const formIssues = form ? motionFormIssues(form, form.resolutionTypeLabel) : [];
  const overrideAvailable = form ? (OUTCOME_OVERRIDE_DECIDED_BY as readonly string[]).includes(form.decidedBy) : false;
  const tallyConflict = form ? motionOutcomeConsistencyIssues({
    outcome: form.outcome || undefined,
    votesFor: form.votesFor.trim() === "" ? undefined : Number(form.votesFor),
    votesAgainst: form.votesAgainst.trim() === "" ? undefined : Number(form.votesAgainst),
    resolutionTypeLabel: form.resolutionTypeLabel,
  }).length > 0 : false;

  const labelEditor = (row: { _id: Id<"motions">; tags: string[] }) => {
    const draft = tagDraft[row._id] ?? "";
    return (
      <div className="motion-tag-field motion-tag-field--inline" onClick={event => event.stopPropagation()}>
        {row.tags.map(tag => (
          <div key={tag} className="motion-tag-field__label">
            <Badge tone="neutral">{motionTagLabel(tag)}</Badge>
            {canWrite && (
              <button type="button" className="btn btn--ghost btn--icon" aria-label={`Remove label ${motionTagLabel(tag)}`}
                onClick={() => void updateInlineLabels(row, tag)} disabled={savingTags[row._id]}>
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        ))}
        {canWrite && (
          <div className="motion-tag-field__add">
            <input
              className="input"
              value={draft}
              onChange={event => setTagDraft({ ...tagDraft, [row._id]: event.target.value })}
              onKeyDown={event => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.stopPropagation();
                void updateInlineLabels(row);
              }}
              placeholder="Add label"
              aria-label="Add label"
              enterKeyHint="done"
              title="Type a label and press Enter"
              readOnly={savingTags[row._id]}
            />
            {draft.trim() && (
              <button type="button" className="btn btn--icon" aria-label="Add label" disabled={savingTags[row._id]}
                onClick={() => void updateInlineLabels(row)}>
                <Plus size={15} aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </div>
    );
  };
  const saveLabels = async () => {
    if (!labels || !canWrite || labelEditorDraft.saving) return;
    labelEditorDraft.setSaving(true);
    const tags = withMotionTag(labels.tags, labels.tagDraft);
    try {
      await setTags({ motionId: labels.id, tags });
      if (tags.some(tag => ROUTINE_MOTION_TAGS.includes(tag) && !labelEditorDraft.original?.tags.includes(tag))) {
        toast.info("Labelled as routine", "Find this motion in the All motions view.");
      }
      labelEditorDraft.finish();
    } catch (error) {
      toast.error("Labels not saved", error instanceof Error ? error.message : "Please try again.");
    } finally {
      labelEditorDraft.setSaving(false);
    }
  };

  return (
    <>
      {showMetadataWarning ? (
        <RecordTableMetadataEmpty societyId={society?._id} objectLabel="motion" />
      ) : tableData.objectMetadata ? (
        <RecordTableScope
          tableId="motions"
          objectMetadata={tableData.objectMetadata}
          hydratedView={hydratedView}
          records={records}
          recordPreview={isMobile}
        >
          <RecordTableViewToolbar
            societyId={society._id}
            objectMetadataId={tableData.objectMetadata._id as Id<"objectMetadata">}
            icon={<Gavel size={14} />}
            label="Motions"
            views={tableData.views}
            currentViewId={currentViewId ?? tableData.views[0]?._id ?? null}
            onChangeView={(viewId) => setCurrentViewId(viewId as Id<"views">)}
            onOpenFilter={() => setFilterOpen((x) => !x)}
          />
          <RecordTableFilterPopover open={filterOpen} onClose={() => setFilterOpen(false)} />
          <RecordTableFilterChips />
          <RecordTable
            loading={tableData.loading || motions === undefined}
            renderCell={({ record: row, field }) => {
              if (field.name === "title") return (
                <strong>{row.title || truncate(row.text, 70)}</strong>
              );
              if (field.name === "meeting") {
                if (!row.primaryMeetingId) return <span className="muted">—</span>;
                return (
                  <Link
                    to={`/app/meetings/${row.primaryMeetingId}?tab=motions&motion=${encodeURIComponent(String(row._id))}`}
                    className="row"
                    style={{ gap: 4, alignItems: "center" }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <CalendarPlus size={12} /> {row.meeting || "Open meeting"}
                  </Link>
                );
              }
              if (field.name === "tags") return labelEditor({ _id: row._id as Id<"motions">, tags: row.tags ?? [] });
              return undefined;
            }}
            renderPhoneCard={(row, helpers) => (
              <RecordTablePhoneCard
                title={String(row.title || truncate(String(row.text ?? ""), 70))}
                badge={<Badge tone="neutral">{String(row.status ?? "Draft")}</Badge>}
                meta={[row.outcome ? String(row.outcome) : "", row.meeting ? String(row.meeting) : ""]}
                onOpen={helpers.open}
                selecting={helpers.selecting}
              />
            )}
            renderRowActions={(row) => (
              <>
                {canWrite && canEditMotion(row) ? (
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={(e) => { e.stopPropagation(); openEdit(row); }}
                  disabled={!canWrite}
                 >
                    <Pencil size={12} /> Edit
                  </button>
                ) : row.primaryMeetingId ? (
                  <Link
                    className="btn btn--ghost btn--sm"
                    to={`/app/meetings/${row.primaryMeetingId}?tab=motions&motion=${encodeURIComponent(String(row._id))}`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    Open meeting
                  </Link>
                ) : null}
                {/* Cards have no Labels cell, so phones edit them from here. */}
                {isMobile && (
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={(event) => {
                      event.stopPropagation();
                      void labelEditorDraft.begin({ id: row._id as Id<"motions">, tags: row.tags ?? [], tagDraft: "" });
                    }}
                  >
                    <TagIcon size={12} /> Labels
                  </button>
                )}
              </>
            )}
          />
        </RecordTableScope>
      ) : (
        <PageLoading />
      )}

      <Drawer
        open={!!labels}
        onClose={labelEditorDraft.cancel}
        title="Labels"
        footer={canWrite && (
          <>
            <button type="button" className="btn" onClick={labelEditorDraft.cancel} disabled={labelEditorDraft.saving}>Cancel</button>
            <button type="button" className="btn btn--accent" onClick={saveLabels} {...recordSaveShortcut}
              disabled={!labelEditorDraft.dirty || labelEditorDraft.saving}>{labelEditorDraft.saving ? "Saving…" : "Save"}</button>
          </>
        )}
      >
        {labels && (canWrite ? (
          <fieldset className="motion-form" disabled={labelEditorDraft.saving}>
            <MotionTagField kind="label" value={labels} display={motionTagLabel}
              onChange={changes => labelEditorDraft.setSelected({ ...labels, ...changes })} />
          </fieldset>
        ) : labels.tags.map(motionTagLabel).join(", ") || "No labels")}
      </Drawer>

      <Drawer
        open={!!form}
        onClose={editor.cancel}
        title="Edit motion"
        footer={
          <>
            {canWrite && form && ["Backlog","Draft"].includes(form.status) && (
              <button className="btn" disabled={saving || editor.dirty} title={editor.dirty ? "Save or discard changes first" : "Move to Recycle Bin"}
                onClick={async () => { if (await moveOne(() => removeDraft({motionId:form._id}))) editor.finish(); }}>
                Move to bin
              </button>
            )}
            <button className="btn" onClick={editor.cancel} disabled={saving}>Cancel</button>
            <button className="btn btn--accent" onClick={saveEdit} disabled={!canWrite || saving || !form?.text.trim() || formIssues.length > 0}>
              {saving ? "Saving…" : "Save"}
            </button>
          </>
        }
      >
        {form && (
          <fieldset className="motion-form" disabled={!canWrite || saving}>
            {form._id && (
              <div style={{ marginBottom: 8 }}>
                <UnsupportedDetailsBadge table="motions" id={String(form._id)} />
              </div>
            )}
            <Field label="Title (optional)">
              <input className="input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
            </Field>
            <Field label="Motion text" required>
              <textarea
                className="input"
                rows={3}
                value={form.text}
                onChange={(e) => setForm({ ...form, text: e.target.value })}
              />
            </Field>
            <div className="row mobile-pair" style={{ gap: 12 }}>
              <Field label="Status">
                <Select
                  value={form.status}
                  // An outcome only exists for a voted motion.
                  onChange={(value) => setForm({ ...form, status: value, outcome: value === "Voted" ? form.outcome : "" })}
                  options={MOTION_STATUSES.map((s) => ({ value: s, label: s }))}
                />
              </Field>
              <Field label="Outcome">
                <Select
                  value={form.outcome}
                  onChange={(value) => setForm({ ...form, outcome: value, status: value ? "Voted" : form.status })}
                  options={MOTION_OUTCOMES}
                />
              </Field>
            </div>
            <div className="row mobile-pair" style={{ gap: 12 }}>
              <Field label="Moved by">
                <input className="input" value={form.movedBy} onChange={(e) => setForm({ ...form, movedBy: e.target.value })} />
              </Field>
              <Field label="Seconded by">
                <input className="input" value={form.secondedBy} onChange={(e) => setForm({ ...form, secondedBy: e.target.value })} />
              </Field>
            </div>
            <div className="row" style={{ gap: 12 }}>
              <Field label="For">
                <input className="input" type="number" min={0} value={form.votesFor} onChange={(e) => setForm({ ...form, votesFor: e.target.value })} />
              </Field>
              <Field label="Against">
                <input className="input" type="number" min={0} value={form.votesAgainst} onChange={(e) => setForm({ ...form, votesAgainst: e.target.value })} />
              </Field>
              <Field label="Abstain">
                <input className="input" type="number" min={0} value={form.abstentions} onChange={(e) => setForm({ ...form, abstentions: e.target.value })} />
              </Field>
            </div>
            <Field label="Decided by" hint="Consensus, unanimous consent or a chair's ruling can stand against a recorded tally, with a note.">
              <Select
                value={form.decidedBy}
                onChange={(value) => setForm({ ...form, decidedBy: value })}
                options={[{ value: "", label: "—" }, ...DECIDED_BY_VALUES.map((value) => ({ value, label: DECIDED_BY_LABELS[value] }))]}
              />
            </Field>
            {(overrideAvailable && tallyConflict) || form.outcomeOverrideNote ? (
              <Field label="Override note" required={overrideAvailable && tallyConflict}>
                <textarea
                  className="input"
                  rows={2}
                  value={form.outcomeOverrideNote}
                  placeholder="Why the recorded outcome stands despite the vote count"
                  onChange={(e) => setForm({ ...form, outcomeOverrideNote: e.target.value })}
                />
              </Field>
            ) : null}
            {formIssues.length > 0 && (
              <div role="alert" data-testid="motion-vote-issues" style={{ marginTop: 8 }}>
                {formIssues.map((issue) => <p key={issue} className="field__error" style={{ margin: "4px 0" }}>{issue}</p>)}
              </div>
            )}
          </fieldset>
        )}
      </Drawer>
    </>
  );
}

function truncate(value: string | undefined, max: number) {
  const text = String(value ?? "").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
