import { useRecycleRecords } from "@/hooks/useRecycleRecords";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { usePermissionedMutation } from "../hooks/usePermissionedMutation";
import { usePermissions } from "../hooks/usePermissions";
import { useSociety } from "../hooks/useSociety";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Badge, Field } from "../components/ui";
import { Select } from "../components/Select";
import { useToast } from "../components/Toast";
import { ArrowLeft, BookOpen, CalendarPlus, ChevronDown, Copy, MinusCircle, Pencil, Plus, Save, Sparkles, Star, Trash2, Upload, X } from "lucide-react";
import { formatDate } from "../lib/format";
import { MarkdownEditor } from "../components/MarkdownEditor";
import { MeetingTemplateImportDialog } from "../features/meetings/components/MeetingTemplateImportButton";
import { CreateMenu } from "../components/CreateMenu";
import { DateTimeInput } from "../components/DateTimeInput";
import { Modal, useConfirm } from "../components/Modal";
import { toDateTimeLocalValue } from "../lib/format";
import { useBylawRules } from "../hooks/useBylawRules";
import { noticeDaysUntil, isGeneralMeeting } from "../features/meetings/lib/noticeWindow";
import { RecordTableMetadataEmpty } from "../components/RecordTableMetadataEmpty";
import {
  RecordTable,
  RecordTableEmpty,
  RecordTableFilterChips,
  RecordTableFilterPopover,
  RecordTableScope,
  RecordTableViewToolbar,
  useObjectRecordTableData,
} from "@/platform/record-engine";
import { Tooltip } from "../components/Tooltip";

type TemplateItemDraft = {
  title: string;
  depth: 0 | 1;
  sectionType: string;
  presenter: string;
  details: string;
  motionTemplateId: string;
  motionText: string;
  /** Marks this item as the "adopt previous minutes" motion — meetings created
   *  from the template link the seeded motion to the actual previous meeting's
   *  minutes record, and carrying it stamps those minutes approved. */
  adoptsPreviousMinutes: boolean;
};

type TemplateDraft = {
  name: string;
  description: string;
  meetingType: string;
  isDefault: boolean;
  items: TemplateItemDraft[];
};

const EMPTY_ITEM: TemplateItemDraft = {
  title: "",
  depth: 0,
  sectionType: "discussion",
  presenter: "",
  details: "",
  motionTemplateId: "",
  motionText: "",
  adoptsPreviousMinutes: false,
};

const STANDARD_MOTIONS = {
  adoptAgenda: "BE IT RESOLVED THAT the agenda for this meeting be adopted as presented.",
  adoptPreviousMinutes: "BE IT RESOLVED THAT the minutes of the previous meeting, as circulated, be approved.",
  adjournment: "BE IT RESOLVED THAT the meeting be adjourned.",
};

type AgendaLibraryEntry = {
  id: string;
  label: string;
  summary: string;
  items: TemplateItemDraft[];
};

const AGENDA_ITEM_LIBRARY: AgendaLibraryEntry[] = [
  {
    id: "call-to-order",
    label: "Call to order",
    summary: "Opening section with call-to-order wording.",
    items: [
      { ...EMPTY_ITEM, title: "Call to order", sectionType: "discussion" },
      { ...EMPTY_ITEM, title: "Call to order", depth: 1, sectionType: "discussion", presenter: "Chair", details: "The chair called the meeting to order at {{calledToOrderTime}}." },
    ],
  },
  {
    id: "territory-acknowledgement-bc",
    label: "Territory acknowledgement",
    summary: "BC-specific acknowledgement, editable for your organization.",
    items: [
      {
        ...EMPTY_ITEM,
        title: "Indigenous acknowledgement",
        sectionType: "discussion",
        details: "Acknowledgement that the meeting is taking place on the unceded and ancestral territory of the Lheidli T'enneh, part of the Dakelh (Carrier) First Nations.",
      },
    ],
  },
  {
    id: "approval-of-agenda",
    label: "Approval of agenda",
    summary: "Standard recurring agenda adoption motion.",
    items: [
      { ...EMPTY_ITEM, title: "Approval of the Agenda", sectionType: "motion" },
      { ...EMPTY_ITEM, title: "Agenda to be approved as presented", depth: 1, sectionType: "motion", motionText: STANDARD_MOTIONS.adoptAgenda },
    ],
  },
  {
    id: "previous-minutes",
    label: "Previous minutes",
    summary: "Uses previous meeting title/date when instantiated.",
    items: [
      { ...EMPTY_ITEM, title: "Minutes", sectionType: "motion" },
      {
        ...EMPTY_ITEM,
        title: "Adoption of the minutes of {{previousMeetingTitle}} of {{previousMeetingDate}}, as presented",
        depth: 1,
        sectionType: "motion",
        motionText: "BE IT RESOLVED THAT the minutes of {{previousMeetingTitle}} of {{previousMeetingDate}}, as presented, be approved.",
        adoptsPreviousMinutes: true,
      },
    ],
  },
  {
    id: "board-reports",
    label: "Board reports",
    summary: "Board report section with public-session notes.",
    items: [
      { ...EMPTY_ITEM, title: "Reports", sectionType: "report" },
      {
        ...EMPTY_ITEM,
        title: "Reports from Board of Directors",
        depth: 1,
        sectionType: "report",
        presenter: "Board of Directors",
        details: "Updates from each board member. Public-session reports are shared in this section.",
      },
    ],
  },
  {
    id: "open-discussion",
    label: "Open discussion",
    summary: "Discussion space for those in attendance.",
    items: [
      {
        ...EMPTY_ITEM,
        title: "Open Discussion",
        depth: 1,
        sectionType: "discussion",
        presenter: "All members in attendance",
        details: "All members in attendance are provided an opportunity to discuss how they are feeling, how the semester is going, and other items as desired.",
      },
    ],
  },
  {
    id: "in-camera",
    label: "In-camera",
    summary: "Motion to move into closed session.",
    items: [
      { ...EMPTY_ITEM, title: "In-Camera", sectionType: "motion" },
      {
        ...EMPTY_ITEM,
        title: "Motion to move to the In-Camera portion of the meeting",
        depth: 1,
        sectionType: "motion",
        motionText: "BE IT RESOLVED THAT the meeting move to the in-camera portion of the meeting.",
      },
    ],
  },
  {
    id: "adjournment",
    label: "Adjournment",
    summary: "Standard adjournment motion with time placeholder.",
    items: [
      { ...EMPTY_ITEM, title: "Adjournment", sectionType: "motion" },
      {
        ...EMPTY_ITEM,
        title: "Motion that the meeting adjourn at {{adjournedAt}}",
        depth: 1,
        sectionType: "motion",
        motionText: "BE IT RESOLVED THAT the meeting be adjourned at {{adjournedAt}}.",
      },
    ],
  },
  {
    id: "nugss-board-meeting",
    label: "NUGSS-style board agenda",
    summary: "Call to order, acknowledgement, agenda, minutes, reports, in-camera, adjournment.",
    items: [],
  },
];

AGENDA_ITEM_LIBRARY[AGENDA_ITEM_LIBRARY.length - 1].items = AGENDA_ITEM_LIBRARY
  .filter((entry) => entry.id !== "nugss-board-meeting")
  .flatMap((entry) => entry.items);

const SECTION_TYPES = ["discussion", "motion", "report", "decision", "other"];
const MEETING_TYPES = ["Board", "Committee", "AGM", "SGM", "Working", "Other"];

type MeetingTemplate = Doc<"meetingTemplates">;
type MeetingTemplateRecord = MeetingTemplate & { itemCount: number };

function newDraft(): TemplateDraft {
  return {
    name: "",
    description: "",
    meetingType: "Board",
    isDefault: false,
    items: [
      { ...EMPTY_ITEM, title: "Welcome and call to order" },
      { ...EMPTY_ITEM, title: "Adopt agenda", sectionType: "motion", motionText: STANDARD_MOTIONS.adoptAgenda },
      { ...EMPTY_ITEM, title: "Adopt previous minutes", sectionType: "motion", motionText: STANDARD_MOTIONS.adoptPreviousMinutes, adoptsPreviousMinutes: true },
      { ...EMPTY_ITEM, title: "Adjournment", sectionType: "motion", motionText: STANDARD_MOTIONS.adjournment },
    ],
  };
}

export function MeetingTemplatesPage() {
  const society = useSociety();
  const { can } = usePermissions();
  const canWrite = can("meetings:write");
  const toast = useToast();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { rules } = useBylawRules();
  const templates = useQuery(
    api.meetingTemplates.list,
    society ? { societyId: society._id } : "skip",
  ) as MeetingTemplate[] | undefined;
  const { moveOne } = useRecycleRecords();
  const remove = usePermissionedMutation(api.meetingTemplates.remove, canWrite);
  const duplicate = usePermissionedMutation(api.meetingTemplates.duplicate, canWrite);
  const seed = usePermissionedMutation(api.meetingTemplates.seedDefaults, canWrite);
  const createMeeting = usePermissionedMutation(api.meetings.create, canWrite);
  const noticeMinDays = rules?.generalNoticeMinDays ?? 14;
  const [currentViewId, setCurrentViewId] = useState<Id<"views"> | undefined>(undefined);
  const [filterOpen, setFilterOpen] = useState(false);
  const tableData = useObjectRecordTableData({
    societyId: society?._id,
    nameSingular: "meetingTemplate",
    viewId: currentViewId,
  });
  const records = useMemo<MeetingTemplateRecord[]>(
    () => (templates ?? []).map((template) => ({
      ...template,
      itemCount: template.items.length,
    })),
    [templates],
  );
  const showMetadataWarning = !tableData.loading && !tableData.objectMetadata;
  const [importOpen, setImportOpen] = useState(false);
  // A "Default" chip on every row says nothing; show the column only when it tells templates apart.
  const allDefault = (templates?.length ?? 0) > 0 && (templates ?? []).every((template) => template.isDefault);
  const hydratedView = useMemo(() => tableData.hydratedView && allDefault ? {
    ...tableData.hydratedView,
    columns: tableData.hydratedView.columns.filter((column) => column.field.name !== "isDefault"),
  } : tableData.hydratedView, [tableData.hydratedView, allDefault]);

  const handleDeleteTemplate = async (template: MeetingTemplateRecord) => {
    if (!canWrite) return;
    const ok = await confirm({
      title: `Move "${template.name}" to Recycle Bin?`,
      message: "Meetings already created from this template keep their agendas; new meetings will no longer be able to use it. You can restore it from the Recycle Bin.",
      confirmLabel: "Move to Recycle Bin",
      tone: "danger",
    });
    if (!ok) return;
    if (!await moveOne(() => remove({ templateId: template._id }))) return;
  };

  // Schedule-from-template modal: prefilled from the chosen template, then
  // creates a meeting seeded with the template's agenda (meetings.create seeds
  // agendaItems from meetingTemplateId) and opens it.
  const [scheduleDraft, setScheduleDraft] = useState<{
    templateId: Id<"meetingTemplates">;
    title: string;
    type: string;
    scheduledAt: string;
  } | null>(null);
  const [scheduling, setScheduling] = useState(false);

  const openSchedule = (template: MeetingTemplateRecord) => {
    if (!canWrite) return;
    setScheduleDraft({
      templateId: template._id,
      title: template.name ?? "Meeting",
      type: template.meetingType || "Board",
      // Default two weeks out (typical notice window); the user can adjust.
      scheduledAt: toDateTimeLocalValue(new Date(Date.now() + 14 * 864e5)),
    });
  };

  const confirmSchedule = async () => {
    if (!canWrite) return;
    if (!society || !scheduleDraft || !scheduleDraft.title.trim()) return;
    // Same guard as the Meetings page: creating a general meeting with less
    // than the minimum notice is a compliance failure, so block it here too.
    if (isGeneralMeeting(scheduleDraft.type)) {
      const days = noticeDaysUntil(scheduleDraft.scheduledAt, rules);
      if (days == null || days < noticeMinDays) {
        toast.error(`General meetings need at least ${noticeMinDays} days of notice.`);
        return;
      }
    }
    setScheduling(true);
    try {
      const meetingId = await createMeeting({
        societyId: society._id,
        type: scheduleDraft.type,
        title: scheduleDraft.title.trim(),
        scheduledAt: scheduleDraft.scheduledAt,
        electronic: false,
        status: "Scheduled",
        attendeeIds: [],
        meetingTemplateId: scheduleDraft.templateId,
      });
      setScheduleDraft(null);
      toast.success("Meeting scheduled", "Seeded the agenda from this template.");
      if (meetingId) navigate(`/app/meetings/${meetingId}`);
    } catch (error: any) {
      toast.error(error?.message ? String(error.message).replace(/^.*Error:\s*/, "") : "Could not schedule meeting.");
    } finally {
      setScheduling(false);
    }
  };

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  return (
    <div className="page meeting-templates-page">
      <PageHeader
        title="Meeting templates"
        icon={<BookOpen size={16} />}
        iconColor="orange"
        description="Reusable agenda patterns for new meetings."
        actions={
          <CreateMenu
            label="New template"
            items={[
              canWrite && { id: "new", label: "Blank template", icon: <Plus size={12} />, onSelect: () => navigate("/app/meeting-templates/new") },
              canWrite && { id: "import", label: "Import from JSON…", icon: <Upload size={12} />, onSelect: () => setImportOpen(true) },
              canWrite && (templates?.length ?? 0) === 0 && {
                id: "seed",
                label: "Add starter templates",
                icon: <Sparkles size={12} />,
                onSelect: async () => {
                  const result = await seed({ societyId: society._id });
                  if (result.inserted > 0) {
                    toast.success(`Added ${result.inserted} starter template${result.inserted === 1 ? "" : "s"}`);
                  } else {
                    toast.info("Starter templates already exist.");
                  }
                },
              },
            ]}
          />
        }
      />
      <MeetingTemplateImportDialog
        societyId={society._id}
        existingNames={(templates ?? []).map(template => template.name)}
        open={importOpen}
        onClose={() => setImportOpen(false)}
      />

      {showMetadataWarning ? (
        <RecordTableMetadataEmpty societyId={society._id} objectLabel="meeting template" />
      ) : tableData.objectMetadata ? (
        <RecordTableScope
          tableId="meetingTemplates"
          objectMetadata={tableData.objectMetadata}
          hydratedView={hydratedView}
          records={records}
          onRecordClick={(recordId) => navigate(`/app/meeting-templates/${recordId}`)}
          onCreate={canWrite ? () => navigate("/app/meeting-templates/new") : undefined}
        >
          <RecordTableViewToolbar
            societyId={society._id}
            objectMetadataId={tableData.objectMetadata._id as Id<"objectMetadata">}
            icon={<BookOpen size={14} />}
            label="Saved templates"
            views={tableData.views}
            currentViewId={currentViewId ?? tableData.views[0]?._id ?? null}
            onChangeView={(viewId) => setCurrentViewId(viewId as Id<"views">)}
            onOpenFilter={() => setFilterOpen((open) => !open)}
          />
          <RecordTableFilterPopover open={filterOpen} onClose={() => setFilterOpen(false)} />
          <RecordTableFilterChips />
          <RecordTable
            loading={tableData.loading || templates === undefined}
            emptyState={
              <RecordTableEmpty
                title="No meeting templates yet"
                description="Create a reusable agenda pattern for future meetings."
                action={canWrite ?
                  <Link className="btn btn--accent" to="/app/meeting-templates/new">
                    <Plus size={14} /> Create template
                  </Link> : undefined
                }
              />
            }
            renderCell={({ record, field }) => {
              if (field.name === "updatedAtISO") {
                return record.updatedAtISO ? <span>{formatDate(record.updatedAtISO)}</span> : <span className="muted">—</span>;
              }
              if (field.name === "isDefault") {
                return record.isDefault
                  ? <Badge tone="success"><Star size={10} /> Default</Badge>
                  : <span className="muted">—</span>;
              }
              return undefined;
            }}
            renderRowActions={(record) => {
              const template = record as MeetingTemplateRecord;
              return (
                <>
                  <button
                    className="btn btn--ghost btn--sm"
                    type="button"
                    onClick={() => openSchedule(template)}
                    title="Schedule a meeting from this template"
                  disabled={!canWrite}
                 >
                    <CalendarPlus size={12} /> Schedule meeting
                  </button>
                  <Tooltip content="Edit template">
                    <button
                      className="btn btn--ghost btn--sm btn--icon"
                      type="button"
                      onClick={() => navigate(`/app/meeting-templates/${template._id}`)}
                      aria-label={`Edit ${template.name}`}
                    disabled={!canWrite}
                   >
                      <Pencil size={12} />
                    </button>
                  </Tooltip>
                  <Tooltip content="Duplicate template">
                    <button
                      className="btn btn--ghost btn--sm btn--icon"
                      type="button"
                      onClick={async () => {
                        const copiedId = await duplicate({ templateId: template._id });
                        toast.success("Template duplicated");
                        if (copiedId) navigate(`/app/meeting-templates/${copiedId}`);
                      }}
                      aria-label={`Duplicate ${template.name}`}
                    disabled={!canWrite}
                   >
                      <Copy size={12} />
                    </button>
                  </Tooltip>
                  <Tooltip content="Move to Recycle Bin">
                    <button
                      className="btn btn--ghost btn--sm btn--icon"
                      type="button"
                      onClick={() => { void handleDeleteTemplate(template); }}
                      aria-label={`Move ${template.name} to Recycle Bin`}
                    disabled={!canWrite}
                   >
                      <Trash2 size={12} />
                    </button>
                  </Tooltip>
                </>
              );
            }}
          />
        </RecordTableScope>
      ) : (
        <div className="record-table__loading">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="record-table__loading-row" />
          ))}
        </div>
      )}

      <Modal
        open={!!scheduleDraft}
        onClose={() => setScheduleDraft(null)}
        title="Schedule meeting from template"
        size="md"
        footer={
          <>
            <button className="btn" onClick={() => setScheduleDraft(null)}>Cancel</button>
            <button
              className="btn btn--accent"
              onClick={confirmSchedule}
              disabled={!canWrite || (scheduling || !scheduleDraft?.title.trim())}
            >
              <CalendarPlus size={14} /> Schedule meeting
            </button>
          </>
        }
      >
        {scheduleDraft && (
          <div>
            <p className="muted" style={{ marginTop: 0 }}>You can edit the new agenda without changing this template.</p>
            <Field label="Meeting title">
              <input
                className="input"
                value={scheduleDraft.title}
                onChange={(event) => setScheduleDraft({ ...scheduleDraft, title: event.target.value })} disabled={!canWrite} />
            </Field>
            <div className="row" style={{ gap: 12 }}>
              <Field label="Type">
                <Select
                  value={scheduleDraft.type}
                  onChange={(value) => setScheduleDraft({ ...scheduleDraft, type: value })}
                  options={MEETING_TYPES.map((meetingType) => ({ value: meetingType, label: meetingType }))} disabled={!canWrite} />
              </Field>
              <Field label="Date & time">
                <DateTimeInput
                  value={scheduleDraft.scheduledAt}
                  onChange={(value) => setScheduleDraft({ ...scheduleDraft, scheduledAt: value })}
                />
              </Field>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

export function MeetingTemplateBuilderPage() {
  const society = useSociety();
  const { can } = usePermissions();
  const canWrite = can("meetings:write");
  const toast = useToast();
  const navigate = useNavigate();
  const { templateId } = useParams<{ templateId: string }>();
  const isNew = !templateId || templateId === "new";
  const [draft, setDraft] = useState<TemplateDraft>(() => newDraft());
  const [activeItemIndex, setActiveItemIndex] = useState(0);
  const [activeItemTab, setActiveItemTab] = useState<"details" | "motion">("details");

  const templates = useQuery(api.meetingTemplates.list, society ? { societyId: society._id } : "skip");
  const motions = useQuery(api.motionTemplates.list, society ? { societyId: society._id } : "skip");
  const create = usePermissionedMutation(api.meetingTemplates.create, canWrite);
  const update = usePermissionedMutation(api.meetingTemplates.update, canWrite);

  const template = useMemo(
    () => (templates ?? []).find((row: any) => String(row._id) === templateId),
    [templateId, templates],
  );
  const motionById = useMemo(() => {
    return new Map<string, any>((motions ?? []).map((motion: any) => [String(motion._id), motion]));
  }, [motions]);

  useEffect(() => {
    if (isNew || !template) return;
    setDraft({
      name: template.name ?? "",
      description: template.description ?? "",
      meetingType: template.meetingType ?? "Board",
      isDefault: !!template.isDefault,
      items: (template.items ?? []).map((item: any) => ({
        title: item.title ?? "",
        depth: item.depth === 1 ? 1 : 0,
        sectionType: item.sectionType ?? "discussion",
        presenter: item.presenter ?? "",
        details: item.details ?? "",
        motionTemplateId: item.motionTemplateId ? String(item.motionTemplateId) : "",
        motionText: item.motionText ?? "",
        adoptsPreviousMinutes: item.adoptsPreviousMinutes === true,
      })),
    });
  }, [isNew, template]);

  if (society === undefined || (!isNew && templates === undefined)) return <PageLoading />;
  if (society === null) return <SeedPrompt />;
  if (!isNew && !template) return <div className="page">Template not found.</div>;

  const save = async () => {
    if (!canWrite) return;
    const name = draft.name.trim();
    const items = cleanItems(draft.items);
    if (!name) {
      toast.info("Template name is required.");
      return;
    }
    if (items.length === 0) {
      toast.info("Add at least one agenda item.");
      return;
    }
    const payload = {
      name,
      description: draft.description.trim() || undefined,
      meetingType: draft.meetingType || undefined,
      isDefault: draft.isDefault,
      items,
    };
    if (isNew) {
      const id = await create({ societyId: society._id, ...payload });
      toast.success("Meeting template created");
      navigate(id ? `/app/meeting-templates/${id}` : "/app/meeting-templates");
    } else {
      await update({ templateId: templateId as any, ...payload });
      toast.success("Meeting template updated");
      navigate("/app/meeting-templates");
    }
  };

  const updateItem = (index: number, patch: Partial<TemplateItemDraft>) => {
    if (!canWrite) return;
    setDraft((current) => ({
      ...current,
      items: current.items.map((item, i) => i === index ? { ...item, ...patch } : item),
    }));
  };

  const removeItem = (index: number) => {
    if (!canWrite) return;
    setDraft((current) => ({
      ...current,
      items: current.items.filter((_, i) => i !== index),
    }));
    setActiveItemIndex((current) => Math.max(0, Math.min(current >= index ? current - 1 : current, draft.items.length - 2)));
  };

  const addItem = (depth: 0 | 1 = 0) => {
    if (!canWrite) return;
    setDraft((current) => {
      const hasRoot = current.items.some((item) => item.depth === 0);
      const nextDepth: 0 | 1 = depth === 1 && hasRoot ? 1 : 0;
      const nextItems = [...current.items, { ...EMPTY_ITEM, depth: nextDepth }];
      setActiveItemIndex(nextItems.length - 1);
      setActiveItemTab("details");
      return { ...current, items: nextItems };
    });
  };

  const addLibraryEntry = (entry: AgendaLibraryEntry) => {
    if (!canWrite) return;
    setDraft((current) => {
      const hasRoot = current.items.some((item) => item.depth === 0);
      const nextItems = [
        ...current.items,
        ...entry.items.map((item, itemIndex) => ({
          ...item,
          depth: item.depth === 1 && (hasRoot || itemIndex > 0) ? 1 as const : 0 as const,
        })),
      ];
      setActiveItemIndex(Math.max(0, nextItems.length - entry.items.length));
      setActiveItemTab("details");
      return { ...current, items: nextItems };
    });
  };

  return (
    <div className="page meeting-templates-page">
      <Link to="/app/meeting-templates" className="row muted" style={{ marginBottom: 12, fontSize: "var(--fs-sm)" }}>
        <ArrowLeft size={12} /> Meeting templates
      </Link>
      <PageHeader
        title={isNew ? "New meeting template" : "Edit meeting template"}
        icon={<BookOpen size={16} />}
        iconColor="orange"
        description="Build the agenda sections, nesting, roles, and recurring motions."
        actions={
          <div className="row" style={{ gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
            <Link className="btn-action" to="/app/meeting-templates">
              <X size={12} /> Cancel
            </Link>
            <button className="btn-action btn-action--primary" type="button" onClick={save} disabled={!canWrite}>
              <Save size={12} /> Save template
            </button>
          </div>
        }
      />

      <div className="meeting-template-builder">
        <main className="card meeting-template-builder__main">
          <div className="card__head">
            <div>
              <h2 className="card__title">Agenda</h2>
              <div className="card__subtitle">{draft.items.length} item{draft.items.length === 1 ? "" : "s"}</div>
            </div>
            <button
              className="btn-action"
              type="button"
              onClick={() => addItem(0)}
            disabled={!canWrite}
           >
              <Plus size={12} /> Add item
            </button>
          </div>
          <div className="card__body">
            <div className="meeting-minutes-section-list meeting-template-section-list">
              {draft.items.map((item, index) => {
                const selectedMotion = motionById.get(item.motionTemplateId);
                const isActive = activeItemIndex === index;
                const label = agendaItemLabel(draft.items, index);
                const motionEnabled = item.sectionType === "motion" || item.motionTemplateId || item.motionText;
                return (
                  <details
                    key={index}
                    className={`meeting-minutes-section-item meeting-template-section-item${item.depth === 1 ? " meeting-minutes-section-item--child" : ""}`}
                    open={isActive}
                    onToggle={(event) => {
                      if (event.currentTarget.open) setActiveItemIndex(index);
                    }}
                  >
                    <summary className="meeting-minutes-section-item__summary">
                      <span className="meeting-minutes-section-item__title">
                        <ChevronDown size={13} aria-hidden="true" />
                        <span
                          className="meeting-minutes-section-item__title-edit"
                          onClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            setActiveItemIndex(index);
                          }}
                        >
                          <span className="meeting-minutes-section-item__title-index">{label}</span>
                          <input
                            className="meeting-minutes-section-item__title-input"
                            value={item.title}
                            onChange={(event) => updateItem(index, { title: event.target.value })}
                            placeholder="Agenda item title"
                            aria-label="Agenda item title" disabled={!canWrite} />
                          <span className="meeting-template-section-item__type">
                            <Select
                              value={item.sectionType}
                              onChange={(value) => updateItem(index, { sectionType: value })}
                              aria-label="Section type"
                              options={SECTION_TYPES.map((type) => ({ value: type, label: formatLabel(type) }))} disabled={!canWrite} />
                          </span>
                          <span className="meeting-minutes-section-item__title-presenter">
                            <input
                              className="input"
                              value={item.presenter}
                              onChange={(event) => updateItem(index, { presenter: event.target.value })}
                              placeholder="Presenter or role"
                              aria-label="Presenter" disabled={!canWrite} />
                          </span>
                        </span>
                      </span>
                      <span className="meeting-minutes-section-item__meta">
                        {motionEnabled ? "Motion" : formatLabel(item.sectionType)}
                      </span>
                      <span className="meeting-minutes-section-item__actions">
                        <Tooltip content="Remove agenda item">
                          <button
                            className="btn-action btn-action--icon"
                            type="button"
                            aria-label="Remove agenda item"
                            onClick={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              removeItem(index);
                            }}
                          disabled={!canWrite}
                         >
                            <MinusCircle size={12} />
                          </button>
                        </Tooltip>
                      </span>
                    </summary>

                    <div className="meeting-minutes-section-item__body">
                      <div className="meeting-minutes-section-editor">
                        <div className="meeting-minutes-section-editor__tabs" role="group" aria-label="Template agenda item editor">
                          <button type="button" className={`meeting-minutes-section-editor-tab${activeItemTab === "details" ? " is-active" : ""}`} onClick={() => setActiveItemTab("details")}>
                            Details
                          </button>
                          <button type="button" className={`meeting-minutes-section-editor-tab${activeItemTab === "motion" ? " is-active" : ""}`} onClick={() => setActiveItemTab("motion")}>
                            Motion
                          </button>
                        </div>
                        {activeItemTab === "details" && (
                          <div className="meeting-minutes-section-editor__panel meeting-template-section-editor__panel">
                            {/* Section type and presenter are edited on the item's own row above. */}
                            <Field label="Level">
                              <Select
                                value={String(item.depth)}
                                onChange={(value) => updateItem(index, { depth: Number(value) === 1 ? 1 : 0 })}
                                options={[
                                  { value: "0", label: "Top level" },
                                  { value: "1", label: "Sub-item" },
                                ]} disabled={!canWrite} />
                            </Field>
                            <Field label="Default notes">
                              <MarkdownEditor
                                rows={4}
                                value={item.details}
                                onChange={(markdown) => updateItem(index, { details: markdown })}
                                placeholder="Optional notes or speaking points for this agenda item."
                              readOnly={!canWrite} />
                            </Field>
                          </div>
                        )}
                        {activeItemTab === "motion" && (
                          <div className="meeting-minutes-section-editor__panel">
                            <Field label="Library motion">
                              <Select
                                value={item.motionTemplateId}
                                onChange={(value) => {
                                  const motion = motionById.get(value);
                                  updateItem(index, {
                                    motionTemplateId: value,
                                    motionText: motion?.body ?? item.motionText,
                                    sectionType: value ? "motion" : item.sectionType,
                                  });
                                }}
                                options={[
                                  { value: "", label: "No library motion" },
                                  ...(motions ?? []).map((motion: any) => ({ value: String(motion._id), label: motion.title })),
                                ]} disabled={!canWrite} />
                            </Field>
                            <Field label="Motion text">
                              <textarea
                                className="textarea"
                                rows={4}
                                value={item.motionText}
                                onChange={(event) => updateItem(index, { motionText: event.target.value, sectionType: event.target.value.trim() ? "motion" : item.sectionType })}
                                placeholder={selectedMotion ? "Using library wording" : "Optional recurring motion text"} disabled={!canWrite} />
                            </Field>
                            <label className="row" style={{ gap: 8, alignItems: "flex-start" }}>
                              <input
                                type="checkbox"
                                checked={item.adoptsPreviousMinutes}
                                onChange={(event) => updateItem(index, { adoptsPreviousMinutes: event.target.checked })}
                                style={{ marginTop: 3 }} disabled={!canWrite} />
                              <span>
                                Adopts the previous meeting's minutes
                                <span className="muted" style={{ display: "block", fontSize: "var(--fs-xs)" }}>
                                  Meetings created from this template link this motion to the actual
                                  previous meeting's minutes; recording it as Carried marks those
                                  minutes approved. Use {"{{previousMeetingTitle}}"} and {"{{previousMeetingDate}}"} in
                                  the wording to fill in the real title and date.
                                </span>
                              </span>
                            </label>
                          </div>
                        )}
                        <div className="meeting-template-section-editor__actions">
                          <button className="btn-action" type="button" onClick={() => addItem(1)} disabled={!canWrite}>
                            <Plus size={12} /> Add sub-item
                          </button>
                        </div>
                      </div>
                    </div>
                  </details>
                );
              })}
              {draft.items.length === 0 && (
                <div className="meeting-templates__empty">
                  <BookOpen size={18} aria-hidden="true" />
                  <strong>No agenda items yet.</strong>
                  <button className="btn btn--accent" type="button" onClick={() => addItem(0)} disabled={!canWrite}>
                    <Plus size={14} /> Add item
                  </button>
                </div>
              )}
            </div>
          </div>
        </main>

        <aside className="meeting-template-builder__sidebar">
          <section className="card">
            <div className="card__head">
              <h2 className="card__title">Template details</h2>
            </div>
            <div className="card__body meeting-templates__form">
              <Field label="Name">
                <input className="input" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} placeholder="Regular monthly board meeting" disabled={!canWrite} />
              </Field>
              <Field label="Meeting type">
                <Select value={draft.meetingType} onChange={(value) => setDraft({ ...draft, meetingType: value })}
                  options={MEETING_TYPES.map((type) => ({ value: type, label: type }))} disabled={!canWrite} />
              </Field>
              <Field label="Description">
                <MarkdownEditor rows={4} value={draft.description} onChange={(markdown) => setDraft({ ...draft, description: markdown })} placeholder="Used for recurring board meetings" readOnly={!canWrite} />
              </Field>
              <label className="meeting-templates__default-toggle">
                <input type="checkbox" checked={draft.isDefault} onChange={(event) => setDraft({ ...draft, isDefault: event.target.checked })} disabled={!canWrite} />
                Default template
              </label>
            </div>
          </section>

          <section className="card meeting-template-builder__library">
            <div className="card__head">
              <h2 className="card__title">Agenda library</h2>
            </div>
            <div className="card__body meeting-template-library">
              {AGENDA_ITEM_LIBRARY.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className="meeting-template-library__item"
                  onClick={() => addLibraryEntry(entry)}
                disabled={!canWrite}
               >
                  <strong>{entry.label}</strong>
                  <span>{entry.summary}</span>
                </button>
              ))}
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}

function cleanItems(items: TemplateItemDraft[]) {
  const cleaned: any[] = [];
  let hasRoot = false;
  for (const item of items) {
    const title = item.title.trim();
    if (!title) continue;
    const depth = item.depth === 1 && hasRoot ? 1 : 0;
    cleaned.push({
      title,
      depth,
      sectionType: item.sectionType || undefined,
      presenter: item.presenter.trim() || undefined,
      details: item.details.trim() || undefined,
      motionTemplateId: item.motionTemplateId || undefined,
      motionText: item.motionText.trim() || undefined,
      adoptsPreviousMinutes: item.adoptsPreviousMinutes || undefined,
    });
    if (depth === 0) hasRoot = true;
  }
  return cleaned;
}

function agendaItemLabel(items: TemplateItemDraft[], index: number) {
  let root = 0;
  let child = 0;
  for (let i = 0; i <= index; i++) {
    if (items[i]?.depth === 1 && root > 0) {
      child += 1;
    } else {
      root += 1;
      child = 0;
    }
  }
  if (items[index]?.depth === 1 && root > 0) {
    return `${root}${String.fromCharCode(96 + Math.min(child, 26))}.`;
  }
  return `${root}.`;
}

function formatLabel(value: string) {
  return value.replace(/_/g, " ").replace(/\b\w/g, (char) => char.toUpperCase());
}
