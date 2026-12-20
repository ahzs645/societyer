import { ContextHelp } from "@/components/ContextHelp";
import { meetingRecordKind } from "../../shared/meetingRecordKind";
import { formatMeetingDate } from "../../shared/meetingDates";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { usePermissionedMutation } from "../hooks/usePermissionedMutation";
import { usePermissions } from "../hooks/usePermissions";
import { useSociety } from "../hooks/useSociety";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { CreateMenu } from "../components/CreateMenu";
import { ArrowDown, ArrowUp, ClipboardList, ExternalLink, IndentDecrease, IndentIncrease, Plus, Save, Trash2, X } from "lucide-react";
import { useToast } from "../components/Toast";
import { MarkdownEditor } from "../components/MarkdownEditor";
import { formatDate } from "../lib/format";
import { Checkbox } from "../components/Controls";
import { Select } from "../components/Select";
import { Badge, EmptyState } from "../components/ui";
import { Tooltip } from "../components/Tooltip";

const ITEM_TYPES = ["discussion", "motion", "report", "break", "executive_session"] as const;
const STATUS_OPTIONS = ["Draft", "Published", "Finalized"] as const;

function formatItemType(type: string): string {
  const text = type.replace(/_/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Imported and older agendas say "Final"; the editor's status is "Finalized". */
function normalizeAgendaStatus(status: string | null | undefined): string {
  const value = String(status ?? "").trim();
  if (!value) return "Draft";
  const match = STATUS_OPTIONS.find((option) => option.toLowerCase() === value.toLowerCase());
  if (match) return match;
  return /^final/i.test(value) ? "Finalized" : value;
}

type AgendaDraftItem = {
  title: string;
  depth: 0 | 1;
  type: string;
  presenter: string;
  details: string;
  timeAllottedMinutes: string;
  motionTemplateId: string;
  motionId: string;
  motionText: string;
};

export function AgendaBuilderPage() {
  const society = useSociety();
  const { can } = usePermissions();
  const canWrite = can("agendas:write");
  const canApplyTemplate = can("meetings:write");
  const canAddBacklog = can("motions:write");
  const toast = useToast();

  const agendas = useQuery(
    api.agendas.listForSociety,
    society ? { societyId: society._id } : "skip",
  );
  const meetings = useQuery(
    api.meetings.list,
    society ? { societyId: society._id } : "skip",
  );
  const templates = useQuery(
    api.motionTemplates.list,
    society ? { societyId: society._id } : "skip",
  );
  const meetingTemplates = useQuery(
    api.meetingTemplates.list,
    society ? { societyId: society._id } : "skip",
  );

  const [selectedAgendaId, setSelectedAgendaId] = useState<Id<"agendas"> | null>(null);
  const [newMeetingId, setNewMeetingId] = useState<string>("");
  const [newTitle, setNewTitle] = useState("");
  const [draftStatus, setDraftStatus] = useState<string>("Draft");
  const [draftItems, setDraftItems] = useState<AgendaDraftItem[]>([]);
  const [applyTemplateId, setApplyTemplateId] = useState<string>("");
  const [replaceExisting, setReplaceExisting] = useState(false);
  // The create form opens from the header "+" (it was always on screen).
  const [createOpen, setCreateOpen] = useState(false);

  const selected = useQuery(
    api.agendas.get,
    selectedAgendaId ? { agendaId: selectedAgendaId } : "skip",
  );

  // Tabled / deferred motions to pull onto THIS meeting's agenda as unfinished
  // business. Excludes motions already on the agenda; planned-for-this-meeting
  // motions rank first.
  const suggestions = useQuery(
    api.motionBacklog.suggestForMeeting,
    selected ? { meetingId: selected.agenda.meetingId } : "skip",
  );

  const createAgenda = usePermissionedMutation(api.agendas.create, canWrite);
  const syncAgenda = usePermissionedMutation(api.agendas.syncForMeeting, canWrite);
  const startMinutesFromAgenda = usePermissionedMutation(api.agendas.startMinutesFromAgenda, canWrite);
  const applyMeetingTemplate = usePermissionedMutation(api.meetings.applyTemplate, canApplyTemplate);
  const addBacklogToAgenda = usePermissionedMutation(api.motionBacklog.addToAgenda, canAddBacklog);

  const meetingById = useMemo(() => {
    const map = new Map<string, any>();
    (meetings ?? []).forEach((m: any) => map.set(m._id, m));
    return map;
  }, [meetings]);

  useEffect(() => {
    if (!selected) return;
    setDraftStatus(normalizeAgendaStatus(selected.agenda.status));
    setDraftItems((selected.items ?? []).map((item: any) => ({
      title: item.title ?? "",
      depth: item.depth === 1 ? 1 : 0,
      type: item.type ?? "discussion",
      presenter: item.presenter ?? "",
      details: item.details ?? "",
      timeAllottedMinutes: item.timeAllottedMinutes == null ? "" : String(item.timeAllottedMinutes),
      motionTemplateId: item.motionTemplateId ? String(item.motionTemplateId) : "",
      motionId: item.motionId ? String(item.motionId) : "",
      motionText: item.motionText ?? "",
    })));
  }, [selected?.agenda?._id, selected?.agenda?.updatedAtISO, selected?.items?.length]);

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const handleCreate = async () => {
    if (!canWrite) return;
    if (!newMeetingId || !newTitle.trim()) {
      toast.info("Pick a meeting and give the agenda a title.");
      return;
    }
    const id = await createAgenda({
      societyId: society._id,
      meetingId: newMeetingId as Id<"meetings">,
      title: newTitle.trim(),
    });
    setSelectedAgendaId(id);
    setNewTitle("");
    setNewMeetingId("");
    setCreateOpen(false);
    toast.success("Agenda created");
  };

  const handleApplyTemplate = async () => {
    if (!canApplyTemplate) return;
    if (!newMeetingId || !applyTemplateId) {
      toast.info("Pick a meeting and a template to apply.");
      return;
    }
    try {
      const result = await applyMeetingTemplate({
        meetingId: newMeetingId as Id<"meetings">,
        meetingTemplateId: applyTemplateId as Id<"meetingTemplates">,
        replace: replaceExisting,
      });
      if (result?.agendaId) setSelectedAgendaId(result.agendaId as Id<"agendas">);
      toast.success(`Applied template — ${result?.items ?? 0} agenda items added.`);
    } catch (err: any) {
      toast.error(err?.message ?? "Could not apply template.");
    }
  };

  const handleAddItem = (type: string, extra: Partial<{
    title: string;
    motionTemplateId: Id<"motionTemplates">;
    motionId: Id<"motions">;
    motionText: string;
  }> = {}) => {
    if (!canWrite) return;
    setDraftItems((current) => [...current, {
      type,
      title: extra.title ?? defaultTitleForType(type),
      depth: 0,
      presenter: "",
      details: "",
      timeAllottedMinutes: "",
      motionTemplateId: extra.motionTemplateId ? String(extra.motionTemplateId) : "",
      motionId: extra.motionId ? String(extra.motionId) : "",
      motionText: extra.motionText ?? "",
    }]);
  };

  const handleMove = (index: number, direction: -1 | 1) => {
    if (!canWrite) return;
    const next = draftItems.slice();
    const target = index + direction;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setDraftItems(next);
  };

  const patchDraftItem = (index: number, patch: Partial<AgendaDraftItem>) => {
    if (!canWrite) return;
    setDraftItems((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item));
  };

  const removeDraftItem = (index: number) => {
    if (!canWrite) return;
    setDraftItems((current) => current.filter((_, itemIndex) => itemIndex !== index));
  };

  // Pull a tabled/deferred motion straight onto this agenda. Uses the
  // status-transitioning addToAgenda mutation (Tabled → Agenda, links the
  // agenda item, sets targetMeetingId) rather than the in-memory draft path, so
  // the motion's lifecycle stays correct. The agenda requery re-hydrates the
  // editor with the new item.
  const handleAddSuggestion = async (row: any) => {
    if (!canAddBacklog) return;
    if (!selected) return;
    try {
      await addBacklogToAgenda({ backlogId: row._id, agendaId: selected.agenda._id });
      toast.success(`Added "${row.title || "motion"}" to the agenda`);
    } catch (err: any) {
      toast.error(err?.message ?? "Could not add motion to agenda");
    }
  };

  const saveSelectedAgenda = async () => {
    if (!canWrite) return;
    if (!selected || !society) return;
    const items = draftItems
      .map((item) => ({
        title: item.title.trim(),
        depth: item.depth,
        type: item.type,
        presenter: item.presenter.trim() || undefined,
        details: item.details.trim() || undefined,
        timeAllottedMinutes: item.timeAllottedMinutes ? Number(item.timeAllottedMinutes) : undefined,
        motionTemplateId: item.motionTemplateId ? item.motionTemplateId as Id<"motionTemplates"> : undefined,
        motionId: item.motionId ? item.motionId as Id<"motions"> : undefined,
        motionText: item.motionText.trim() || undefined,
      }))
      .filter((item) => item.title);
    await syncAgenda({
      societyId: society._id,
      meetingId: selected.agenda.meetingId,
      title: selected.agenda.title,
      status: draftStatus,
      items,
    });
    if (items.length > 0 && meetingRecordKind(meetingById.get(selected.agenda.meetingId)) === "minutes") {
      const result = await startMinutesFromAgenda({ agendaId: selected.agenda._id });
      toast.success(result.reused ? "Agenda saved; meeting minutes record is ready" : "Agenda saved; minutes record created");
      return;
    }
    toast.success("Agenda saved");
  };

  const finalized = draftStatus === "Finalized";
  const editingLocked = !canWrite || finalized;

  return (
    <div className="page agenda-builder">
      <PageHeader
        title="Agenda builder"
        icon={<ClipboardList size={16} />}
        iconColor="orange"
        description="Draft agendas against meeting records."
        info={<p>Formal meetings use the saved agenda to prepare their minutes.</p>}
        actions={<CreateMenu items={[{ id: "agenda", label: "New agenda", onSelect: () => setCreateOpen((open) => !open), disabled: !canWrite }]} />}
      />

      {(createOpen || (agendas !== undefined && agendas.length === 0)) && (
      <div className="card">
        <div className="card__head">
          <h2 className="card__title">New agenda</h2>
          {createOpen && (
            <button className="btn-action btn-action--icon" style={{ marginLeft: "auto" }} type="button" aria-label="Close new agenda form" onClick={() => setCreateOpen(false)}>
              <X size={12} />
            </button>
          )}
        </div>
        <div className="card__body agenda-create">
          <Select
            aria-label="Meeting"
            value={newMeetingId}
            onChange={setNewMeetingId}
            options={[
              { value: "", label: "Select meeting…" },
              ...(meetings ?? []).map((meeting: Doc<"meetings">) => ({
                value: meeting._id,
                label: [meeting.title, "—", formatDate(meeting.scheduledAt)].join(" "),
              })),
            ]}
            className="input"
            disabled={!canWrite}
          />
          <input
            className="input"
            aria-label="Agenda title"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="Agenda title"
            disabled={!canWrite}
          />
          <button type="button" className="btn btn--accent" onClick={handleCreate} disabled={!canWrite}>
            <Plus size={14} /> Create
          </button>
        </div>
        <div className="card__body agenda-template">
          <span className="muted">Meeting template</span>
          <Select
            aria-label="Meeting template"
            value={applyTemplateId}
            onChange={setApplyTemplateId}
            options={[
              { value: "", label: "Select meeting template…" },
              ...(meetingTemplates ?? []).map((template: Doc<"meetingTemplates">) => ({ value: template._id, label: template.name })),
            ]}
            className="input"
            disabled={!canApplyTemplate}
          />
          <div className="agenda-template__actions">
            <Checkbox label="Replace existing items" checked={replaceExisting} onChange={setReplaceExisting} disabled={!canApplyTemplate} />
            <button type="button" className="btn" aria-label="Apply to meeting" onClick={handleApplyTemplate}
              disabled={!canApplyTemplate || !newMeetingId || !applyTemplateId}>
              <ClipboardList size={14} aria-hidden="true" />
              <span>Apply<span className="agenda-template__target"> to meeting</span></span>
            </button>
          </div>
        </div>
      </div>
      )}

      <div className="agenda-builder__workspace">
        <aside className="agenda-builder__sidebar">
          <div className="card">
            <div className="card__head">
              <h2 className="card__title">Your agendas</h2>
            </div>
            <div className="card__body col" style={{ gap: 4 }}>
              {(agendas ?? []).length === 0 && <div className="muted">No agendas yet.</div>}
              {[...(agendas ?? [])]
                // Newest meeting first, like the meetings list.
                .sort((x: any, y: any) => String(meetingById.get(y.meetingId)?.scheduledAt ?? "").localeCompare(String(meetingById.get(x.meetingId)?.scheduledAt ?? "")))
                .map((a: any) => {
                const meeting = meetingById.get(a.meetingId);
                const active = a._id === selectedAgendaId;
                return (
                  <button
                    key={a._id}
                    onClick={() => setSelectedAgendaId(a._id)}
                    className="btn btn--align-start agenda-builder__agenda-button"
                    style={{
                      background: active ? "var(--bg-subtle)" : undefined,
                    }}
                  >
                    <span className="agenda-builder__agenda-copy">
                      <strong className="agenda-builder__agenda-title">{a.title}</strong>
                      {meeting && <span className="muted agenda-builder__agenda-date">{formatMeetingDate(meeting, { withTime: false })}</span>}
                    </span>
                    <span className="muted agenda-builder__agenda-status">{normalizeAgendaStatus(a.status)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </aside>

        <main className="agenda-builder__main">
          {selected ? (
            <div className="card">
          <div className="card__head">
            <h2 className="card__title">{selected.agenda.title}</h2>
            <span className="card__subtitle">
              {draftItems.length} items · {draftStatus}
            </span>
            <div className="row" style={{ gap: 8, marginLeft: "auto", flexWrap: "wrap" }}>
              <Select value={draftStatus} disabled={!canWrite} onChange={value => setDraftStatus(value)} options={[...STATUS_OPTIONS.map(status => ({
  value: status,
  label: status
}))]} className="input" />
              <Link className="btn" to={`/app/meetings/${selected.agenda.meetingId}?tab=${meetingRecordKind(meetingById.get(selected.agenda.meetingId)) === "minutes" ? "minutes" : "overview"}`}>
                <ExternalLink size={12} /> Open meeting
              </Link>
              <button className="btn btn--accent" onClick={saveSelectedAgenda} disabled={!canWrite}>
                <Save size={12} /> Save agenda
              </button>
            </div>
          </div>
          <div className="card__body col" style={{ gap: 12 }}>
            {finalized && (
              <div className="notice notice--info">
                This agenda is finalized. Change the status back to Draft or Published before editing agenda items.
              </div>
            )}
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              {ITEM_TYPES.map((t) => (
                <button key={t} className="btn" onClick={() => handleAddItem(t)} disabled={editingLocked}>
                  <Plus size={12} /> {formatItemType(t)}
                </button>
              ))}
              <Select
                value=""
                onChange={(value) => {
                  const templateId = value as Id<"motionTemplates"> | "";
                  if (!templateId) return;
                  const t = (templates ?? []).find((x: any) => x._id === templateId);
                  handleAddItem("motion", {
                    title: t?.title ?? "Motion",
                    motionTemplateId: templateId,
                    motionText: t?.body ?? "",
                  });
                }}
                disabled={editingLocked}
                options={[
                  { value: "", label: "Add from motion library..." },
                  ...(templates ?? []).map((template: any) => ({ value: template._id, label: template.title })),
                ]}
                className="input"
              />
            </div>

            {(suggestions ?? []).length > 0 && (
              <div
                className="card"
                style={{ padding: 12, border: "1px solid var(--border)", background: "var(--bg-subtle)" }}
              >
                <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
                  <strong>Unfinished business</strong>
                  <span className="muted" style={{ fontSize: "var(--fs-sm)" }}>
                    <ContextHelp label="About unfinished business">Add tabled or deferred motions to this agenda.</ContextHelp>
                  </span>
                </div>
                <div className="col" style={{ gap: 6, marginTop: 8 }}>
                  {(suggestions ?? []).map((row: any) => (
                    <div
                      key={row._id}
                      className="row"
                      style={{ gap: 8, alignItems: "center", justifyContent: "space-between" }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row" style={{ gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                          <span style={{ fontWeight: 600 }}>{row.title || truncateText(row.motionText, 70)}</span>
                          <Badge tone="warn">{row.status}</Badge>
                          {row.isPlanned && <Badge tone="info">Planned for this meeting</Badge>}
                          {row.priority === "high" && <Badge tone="neutral">High priority</Badge>}
                        </div>
                        {row.title && (
                          <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>
                            {truncateText(row.motionText, 110)}
                          </div>
                        )}
                      </div>
                      <button className="btn" onClick={() => handleAddSuggestion(row)} disabled={!canAddBacklog || editingLocked}>
                        <Plus size={12} /> Add
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="col" style={{ gap: 8 }}>
              {draftItems.length === 0 && (
                <div className="muted">No agenda items yet.</div>
              )}
              {draftItems.map((item, i) => (
                <div
                  key={`${i}-${item.title}`}
                  className="card"
                  style={{ padding: 12, border: "1px solid var(--border)" }}
                >
                  <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
                    <div style={{ flex: 1 }}>
                      <div className="row" style={{ gap: 6, alignItems: "center" }}>
                        <span className="muted" style={{ fontSize: "var(--fs-sm)" }}>#{i + 1}</span>
                        <Select value={item.type} onChange={value => patchDraftItem(i, {
  type: value
})} options={[...ITEM_TYPES.map(type => ({
  value: type,
  label: formatItemType(type)
}))]} className="input" disabled={editingLocked} />
                        <Tooltip content="Outdent item">
                          <button aria-label="Outdent item" className="btn" onClick={() => patchDraftItem(i, { depth: 0 })} disabled={editingLocked || item.depth === 0}>
                            <IndentDecrease size={12} />
                          </button>
                        </Tooltip>
                        <Tooltip content="Indent item">
                          <button aria-label="Indent item" className="btn" onClick={() => patchDraftItem(i, { depth: 1 })} disabled={editingLocked || item.depth === 1 || i === 0}>
                            <IndentIncrease size={12} />
                          </button>
                        </Tooltip>
                        {item.timeAllottedMinutes && (
                          <span className="muted" style={{ fontSize: "var(--fs-sm)" }}>
                            · {item.timeAllottedMinutes} min
                          </span>
                        )}
                      </div>
                      <input
                        className="input"
                        value={item.title}
                        disabled={editingLocked}
                        onChange={(e) => patchDraftItem(i, { title: e.target.value })}
                        style={{ width: "100%", marginTop: 4 }}
                      />
                      <div className="row" style={{ gap: 8, marginTop: 6, flexWrap: "wrap" }}>
                        <input
                          className="input"
                          value={item.presenter}
                          disabled={editingLocked}
                          onChange={(e) => patchDraftItem(i, { presenter: e.target.value })}
                          placeholder="Presenter"
                          style={{ flex: "1 1 180px" }}
                        />
                        <input
                          className="input"
                          value={item.timeAllottedMinutes}
                          disabled={editingLocked}
                          onChange={(e) => patchDraftItem(i, { timeAllottedMinutes: e.target.value.replace(/[^\d]/g, "") })}
                          placeholder="Minutes"
                          inputMode="numeric"
                          style={{ flex: "0 1 110px" }}
                        />
                      </div>
                      <div style={{ marginTop: 6 }}>
                        <MarkdownEditor
                          value={item.details}
                          readOnly={editingLocked}
                          onChange={(markdown) => patchDraftItem(i, { details: markdown })}
                          placeholder="Agenda details / starter minutes notes"
                          rows={2}
                        />
                      </div>
                      {item.type === "motion" && (
                        <div style={{ marginTop: 6 }}>
                          <MarkdownEditor
                            value={item.motionText ?? ""}
                            readOnly={editingLocked}
                            onChange={(markdown) => patchDraftItem(i, { motionText: markdown })}
                            placeholder="Motion text"
                            rows={3}
                          />
                        </div>
                      )}
                    </div>
                    <div className="col" style={{ gap: 4 }}>
                      <button className="btn" onClick={() => handleMove(i, -1)} disabled={editingLocked || i === 0}>
                        <ArrowUp size={12} />
                      </button>
                      <button
                        className="btn"
                        onClick={() => handleMove(i, 1)}
                        disabled={editingLocked || i === draftItems.length - 1}
                      >
                        <ArrowDown size={12} />
                      </button>
                      <button className="btn" onClick={() => removeDraftItem(i)} disabled={editingLocked}>
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
            </div>
          ) : (
            <div className="card agenda-builder__empty-main">
              <div className="card__body">
                <EmptyState
                  icon={<ClipboardList size={20} />}
                  title="Choose an agenda"
                  description="Pick an agenda from the list to edit its items, or start a new one from a meeting."
                />
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

function truncateText(value: string | undefined, max: number): string {
  const text = String(value ?? "").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function defaultTitleForType(type: string): string {
  switch (type) {
    case "motion": return "New motion";
    case "report": return "Report";
    case "break": return "Break";
    case "executive_session": return "In-camera session";
    default: return "Discussion item";
  }
}
