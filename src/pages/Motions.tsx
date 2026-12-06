import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "convex/react";
import { BookOpen, CalendarPlus, ClipboardCheck, Gavel, Layers, Pencil, Tag as TagIcon, X } from "lucide-react";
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
        subtitle="Motions with their meetings and outcomes."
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
  const [labelsRowId, setLabelsRowId] = useState<string | null>(null);
  const [editing, setEditing] = useState<any | null>(null);
  const [form, setForm] = useState<MotionForm | null>(null);

  const motions = useQuery(api.motions.list, society ? { societyId: society._id } : "skip");
  const meetings = useQuery(api.meetings.list, society ? { societyId: society._id } : "skip");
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

  const addTag = async (row: any) => {
    if (!canWrite) return;
    const value = (tagDraft[String(row._id)] ?? "").trim().toLowerCase();
    if (!value) return;
    const next = Array.from(new Set([...(row.tags ?? []).map((t: string) => String(t)), value]));
    setTagDraft({ ...tagDraft, [String(row._id)]: "" });
    try {
      await setTags({ motionId: row._id, tags: next });
      // The default view hides routine motions; say so instead of letting
      // the row silently disappear (G-28).
      if (ROUTINE_MOTION_TAGS.includes(value)) {
        toast.info("Labelled as routine", "Routine motions are hidden in the default Motions view. Switch to the All motions view to see it.");
      }
    } catch (err: any) {
      toast.error(err?.message ?? "Could not update labels");
    }
  };
  const removeTag = async (row: any, tag: string) => {
    if (!canWrite) return;
    const next = (row.tags ?? []).map((t: string) => String(t)).filter((t: string) => t !== tag);
    try {
      await setTags({ motionId: row._id, tags: next });
    } catch (err: any) {
      toast.error(err?.message ?? "Could not update labels");
    }
  };

  const openEdit = (row: any) => {
    if (!canWrite) return;
    setEditing(row);
    setForm({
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
  const closeEdit = () => {
    setEditing(null);
    setForm(null);
  };
  const saveEdit = async () => {
    if (!canWrite) return;
    if (!editing || !form) return;
    const num = (v: string) => (v.trim() === "" ? undefined : Number(v));
    const issues = motionFormIssues(form, editing.resolutionTypeLabel);
    if (issues.length) {
      toast.error(issues[0]);
      return;
    }
    try {
      await update({
        motionId: editing._id as Id<"motions">,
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
      closeEdit();
    } catch (err: any) {
      toast.error(err?.message ?? "Could not update motion");
    }
  };

  const formIssues = form ? motionFormIssues(form, editing?.resolutionTypeLabel) : [];
  const overrideAvailable = form ? (OUTCOME_OVERRIDE_DECIDED_BY as readonly string[]).includes(form.decidedBy) : false;
  const tallyConflict = form ? motionOutcomeConsistencyIssues({
    outcome: form.outcome || undefined,
    votesFor: form.votesFor.trim() === "" ? undefined : Number(form.votesFor),
    votesAgainst: form.votesAgainst.trim() === "" ? undefined : Number(form.votesAgainst),
    resolutionTypeLabel: editing?.resolutionTypeLabel,
  }).length > 0 : false;

  const labelEditor = (row: any) => (
    <div
      className="row"
      style={{ gap: 4, flexWrap: "wrap", alignItems: "center" }}
      onClick={(e) => e.stopPropagation()}
    >
      {(row.tags ?? []).map((tag: string) => (
        <Badge key={tag} tone="neutral">
          <span className="row" style={{ gap: 2, alignItems: "center" }}>
            <TagIcon size={10} /> {motionTagLabel(tag)}
            <button
              className="btn btn--ghost btn--icon"
              style={{ padding: 0, height: 14 }}
              aria-label={`Remove label ${motionTagLabel(tag)}`}
              onClick={() => removeTag(row, tag)}
            disabled={!canWrite}
           >
              <X size={10} />
            </button>
          </span>
        </Badge>
      ))}
      <input
        className="input input--compact"
        style={{ width: 90, height: 24 }}
        value={tagDraft[String(row._id)] ?? ""}
        onChange={(e) => setTagDraft({ ...tagDraft, [String(row._id)]: e.target.value })}
        onKeyDown={(e) => { if (e.key === "Enter") addTag(row); }}
        placeholder="+ label"
        aria-label="Add label"
        enterKeyHint="done"
        title="Type a label and press Enter"
        disabled={!canWrite}
      />
    </div>
  );
  const labelsRow = labelsRowId ? records.find((row: any) => String(row._id) === labelsRowId) : undefined;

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
              if (field.name === "tags") return labelEditor(row);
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
                    onClick={(e) => { e.stopPropagation(); setLabelsRowId(String(row._id)); }}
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

      <Drawer open={!!labelsRow} onClose={() => setLabelsRowId(null)} title="Labels">
        {labelsRow ? labelEditor(labelsRow) : null}
      </Drawer>

      <Drawer
        open={!!editing}
        onClose={closeEdit}
        title="Edit motion"
        footer={
          <>
            <button className="btn" onClick={closeEdit}>Cancel</button>
            <button className="btn btn--accent" onClick={saveEdit} disabled={!canWrite || (!form?.text.trim()) || formIssues.length > 0}>
              Save
            </button>
          </>
        }
      >
        {form && (
          <div>
            {editing?._id && (
              <div style={{ marginBottom: 8 }}>
                <UnsupportedDetailsBadge table="motions" id={String(editing._id)} />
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
            <div className="row" style={{ gap: 12 }}>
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
            <div className="row" style={{ gap: 12 }}>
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
          </div>
        )}
      </Drawer>
    </>
  );
}

function truncate(value: string | undefined, max: number) {
  const text = String(value ?? "").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
