import { recordSaveShortcut } from "@/lib/dialogForm";
import { MotionTagField, withMotionTag } from "@/features/motions/MotionTagField";
import { useRegisterDraft } from "@/features/governance/useRegisterDraft";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "convex/react";
import { BookOpen, CalendarPlus, ClipboardList, FileText, Sparkles, Trash2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import { usePermissionedMutation } from "../hooks/usePermissionedMutation";
import { usePermissions } from "../hooks/usePermissions";
import { useSociety } from "../hooks/useSociety";
import { appliesBcPrivacyRules } from "../../shared/entityRuleScope";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { CreateMenu } from "../components/CreateMenu";
import { InfoPopover } from "../components/InfoPopover";
import { Badge, Drawer, Field } from "../components/ui";
import { Select } from "../components/Select";
import { MarkdownEditor } from "../components/MarkdownEditor";
import { useConfirm } from "../components/Modal";
import { useToast } from "../components/Toast";
import { formatDate } from "../lib/format";

const EMPTY_FORM = {
  title: "",
  motionText: "",
  tags: [] as string[],
  tagDraft: "",
  priority: "normal",
  notes: "",
};

export function MotionBacklogPage({ embedded = false }: { embedded?: boolean } = {}) {
  const society = useSociety();
  const { can } = usePermissions();
  const canWrite = can("motions:write");
  const toast = useToast();
  const confirm = useConfirm();
  const [searchParams, setSearchParams] = useSearchParams();
  const editor = useRegisterDraft<typeof EMPTY_FORM>("motion");
  const { begin, setSelected: setForm, saving, setSaving, cancel } = editor;
  const form = editor.selected ?? EMPTY_FORM;
  const [agendaTargets, setAgendaTargets] = useState<Record<string, string>>({});
  // Phones clamp long resolutions; these cards are expanded in full.
  const [expandedItems, setExpandedItems] = useState<Set<string>>(() => new Set());
  const [minutesMeetingId, setMinutesMeetingId] = useState("");

  const backlog = useQuery(api.motionBacklog.list, society ? { societyId: society._id } : "skip");
  const agendas = useQuery(api.agendas.listForSociety, society ? { societyId: society._id } : "skip");
  const meetings = useQuery(api.meetings.list, society ? { societyId: society._id } : "skip");

  const create = usePermissionedMutation(api.motionBacklog.create, canWrite);
  const remove = usePermissionedMutation(api.motionBacklog.remove, canWrite);
  const seedPipaSetup = usePermissionedMutation(api.motionBacklog.seedPipaSetup, canWrite);
  const addToAgenda = usePermissionedMutation(api.motionBacklog.addToAgenda, canWrite);
  const seedToMinutes = usePermissionedMutation(api.motionBacklog.seedToMinutes, canWrite);

  const meetingById = useMemo(() => {
    const map = new Map<string, any>();
    (meetings ?? []).forEach((meeting: any) => map.set(String(meeting._id), meeting));
    return map;
  }, [meetings]);

  // ?intent=add (from the "Add motion" command palette action) opens the
  // composer. The shared drawer manages focus for keyboards and touch.
  const addIntentHandled = useRef(false);
  useEffect(() => {
    if (searchParams.get("intent") !== "add") {
      addIntentHandled.current = false;
      return;
    }
    if (!canWrite || addIntentHandled.current) return;
    addIntentHandled.current = true;
    void begin(EMPTY_FORM);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("intent");
      return next;
    }, { replace: true });
  }, [canWrite, searchParams, setSearchParams, begin]);

  const openComposer = () => {
    if (!canWrite) return;
    void begin(EMPTY_FORM);
  };

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const save = async () => {
    if (!canWrite || saving) return;
    if (!form.title.trim() || !form.motionText.trim()) {
      toast.info("Title and motion text are required.");
      return;
    }
    setSaving(true);
    try {
      await create({
        societyId: society._id,
        title: form.title.trim(),
        motionText: form.motionText.trim(),
        tags: withMotionTag(form.tags, form.tagDraft),
        priority: form.priority,
        notes: form.notes.trim() || undefined,
      });
      editor.finish();
      toast.success("Motion added to backlog");
    } catch (error) {
      toast.error("Motion not saved", error instanceof Error ? error.message : "Please try again.");
    } finally {
      setSaving(false);
    }
  };

  // The seeded setup motions adopt a BC PIPA policy; other jurisdictions draft
  // their own privacy motions.
  const bcPrivacy = appliesBcPrivacyRules(society);
  const addPrivacySetupMotions = async () => {
    if (!canWrite || !bcPrivacy) return;
    const result = await seedPipaSetup({ societyId: society._id });
    toast.success(
      result.inserted ? `Added ${result.inserted} PIPA setup motions` : "PIPA setup motions already exist",
      result.existing ? `${result.existing} already in the backlog.` : undefined,
    );
  };

  const addBacklogItemToAgenda = async (item: any) => {
    if (!canWrite) return;
    const agendaId = agendaTargets[String(item._id)];
    if (!agendaId) {
      toast.info("Choose an agenda first.");
      return;
    }
    const result = await addToAgenda({ backlogId: item._id, agendaId });
    toast.success(result.reused ? "Motion already on that agenda" : "Motion added to agenda");
  };

  const seedAgendaMotionsToMinutes = async () => {
    if (!canWrite) return;
    if (!minutesMeetingId) {
      toast.info("Choose a meeting first.");
      return;
    }
    try {
      const result = await seedToMinutes({ meetingId: minutesMeetingId });
      toast.success(`Seeded ${result.inserted} motion${result.inserted === 1 ? "" : "s"} into minutes`);
    } catch (error: any) {
      toast.error(error?.message ?? "Could not seed motions into minutes");
    }
  };

  return (
    <div className={embedded ? "motion-backlog" : "page motion-backlog"}>
      {!embedded && (
        <PageHeader
          title="Motion backlog"
          icon={<ClipboardList size={16} />}
          iconColor="orange"
          description="Draft motions before a meeting, seed them into an agenda, then carry agenda motions into minutes."
          actions={(
            <>
              <CreateMenu items={[{ id: "backlog", label: "New backlog motion", onSelect: openComposer, disabled: !canWrite }]} />
              {bcPrivacy && (
                <button className="btn-action" onClick={addPrivacySetupMotions} disabled={!canWrite}>
                  <Sparkles size={12} /> Add PIPA setup motions
                </button>
              )}
              <Link className="btn-action" to="/app/agendas">
                <CalendarPlus size={12} /> Agendas
              </Link>
            </>
          )}
        />
      )}

      <Drawer
        open={!!editor.selected}
        title="New backlog motion"
        onClose={cancel}
        footer={
          <>
            <button type="button" className="btn" onClick={cancel} disabled={saving}>Cancel</button>
            <button type="button" className="btn btn--accent" onClick={save} {...recordSaveShortcut}
              disabled={!canWrite || saving || !form.title.trim() || !form.motionText.trim()}>
              {saving ? "Saving…" : "Add to backlog"}
            </button>
          </>
        }
      >
        <fieldset className="motion-form" disabled={!canWrite || saving}>
          <Field label="Title" required>
            <input className="input" value={form.title} onChange={event => setForm({ ...form, title: event.target.value })} />
          </Field>
          <Field label="Motion text" required>
            <MarkdownEditor rows={5} value={form.motionText} onChange={motionText => setForm({ ...form, motionText })}
              placeholder="BE IT RESOLVED THAT..." readOnly={!canWrite || saving} />
          </Field>
          <MotionTagField kind="label" value={form} onChange={changes => setForm({ ...form, ...changes })} />
          <Field label="Priority">
            <Select value={form.priority} onChange={priority => setForm({ ...form, priority })}
              options={[{ value: "high", label: "High" }, { value: "normal", label: "Normal" }, { value: "low", label: "Low" }]} />
          </Field>
          <Field label="Notes">
            <input className="input" value={form.notes} onChange={event => setForm({ ...form, notes: event.target.value })}
              placeholder="Threshold, attachment, or setup note" />
          </Field>
        </fieldset>
      </Drawer>

      <div className="two-col">
        <div className="col" style={{ gap: 16 }}>
          <div className="card">
            <div className="card__head">
              <h2 className="card__title">Backlog</h2>
              <span className="card__subtitle">{(backlog ?? []).length} motion{(backlog ?? []).length === 1 ? "" : "s"}</span>
              <InfoPopover label="About the backlog">
                <p>Draft motions before a meeting, add them to a future agenda, then carry them into the minutes:</p>
                <ol>
                  <li>Create or seed backlog motions.</li>
                  <li>Add backlog motions to a future agenda.</li>
                  <li>Hold the meeting and create the minutes.</li>
                  <li>Seed the agenda motions into the minutes and record outcomes.</li>
                </ol>
              </InfoPopover>
            </div>
            <div className="card__body col" style={{ gap: 10 }}>
              {(backlog ?? []).length === 0 ? (
                <div className="empty-state empty-state--sm">
                  <BookOpen size={18} />
                  <strong>No backlog motions yet.</strong>
                  {bcPrivacy && (
                    <button className="btn" onClick={addPrivacySetupMotions} disabled={!canWrite}>
                      <Sparkles size={14} /> Add PIPA setup motions
                    </button>
                  )}
                </div>
              ) : (
                (backlog ?? []).map((item: any) => {
                  const linkedMeeting = item.targetMeetingId ? meetingById.get(String(item.targetMeetingId)) : null;
                  return (
                    <article key={item._id} className="motion-backlog__item">
                      <div className="motion-backlog__item-head">
                        <div>
                          <strong>{item.title}</strong>
                          <div className="motion-backlog__badges">
                            {item.status !== "Backlog" && <Badge tone={statusTone(item.status)}>{item.status}</Badge>}
                            {(item.tags ?? []).map((tag: string) => (
                              <Badge key={tag} tone="neutral">{tag}</Badge>
                            ))}
                            {item.priority && <Badge tone={item.priority === "high" ? "warn" : "neutral"}>{formatLabel(item.priority)}</Badge>}
                          </div>
                        </div>
                        <button className="btn btn--ghost btn--icon" aria-label={`Remove ${item.title}`} disabled={!canWrite}
                          onClick={async () => {
                            if (!canWrite || !(await confirm({
                              title: "Remove backlog motion?",
                              message: `“${item.title}” will be removed from the backlog.`,
                              confirmLabel: "Remove",
                              tone: "danger",
                            }))) return;
                            try {
                              await remove({ backlogId: item._id });
                            } catch (error) {
                              toast.error("Motion not removed", error instanceof Error ? error.message : "Please try again.");
                            }
                          }}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                      <p className={`motion-backlog__text${expandedItems.has(String(item._id)) ? " is-expanded" : ""}`}>{item.motionText}</p>
                      {item.notes && <div className={`muted motion-backlog__notes${expandedItems.has(String(item._id)) ? " is-expanded" : ""}`}>{item.notes}</div>}
                      {(item.motionText.length > 140 || item.notes) && (
                        <button
                          type="button"
                          className="motion-backlog__more"
                          aria-expanded={expandedItems.has(String(item._id))}
                          onClick={() => setExpandedItems((current) => {
                            const next = new Set(current);
                            if (next.has(String(item._id))) next.delete(String(item._id)); else next.add(String(item._id));
                            return next;
                          })}
                        >
                          {expandedItems.has(String(item._id)) ? "Show less" : "Show full text"}
                        </button>
                      )}
                      {linkedMeeting && (
                        <div className="muted">
                          Linked meeting: {linkedMeeting.title} ({formatDate(linkedMeeting.scheduledAt)})
                        </div>
                      )}
                      <div className="motion-backlog__actions">
                        <Select
                          value={agendaTargets[String(item._id)] ?? ""}
                          onChange={(value) => setAgendaTargets({ ...agendaTargets, [String(item._id)]: value })}
                          options={[{ value: "", label: "Choose agenda..." }, ...(agendas ?? []).map((agenda: any) => {
                            const meeting = meetingById.get(String(agenda.meetingId));
                            return { value: agenda._id, label: `${agenda.title}${meeting ? ` - ${formatDate(meeting.scheduledAt)}` : ""}` };
                          })]} disabled={!canWrite} />
                        <button className="btn" onClick={() => addBacklogItemToAgenda(item)} disabled={!canWrite}>
                          <CalendarPlus size={12} /> Add to agenda
                        </button>
                      </div>
                    </article>
                  );
                })
              )}
            </div>
          </div>
        </div>

        <div className="col" style={{ gap: 16 }}>
          <div className="card">
            <div className="card__head">
              <h2 className="card__title">Agenda to minutes</h2>
              <InfoPopover label="About agenda to minutes">
                <p>After an agenda has backlog motions and minutes exist for the meeting, seed those agenda motions into the minutes as pending motions.</p>
              </InfoPopover>
            </div>
            <div className="card__body col" style={{ gap: 12 }}>
              <Field label="Meeting">
                <Select value={minutesMeetingId} onChange={(value) => setMinutesMeetingId(value)}
                  options={[{ value: "", label: "Choose meeting..." }, ...(meetings ?? [])
                    // Only meetings that have not happened yet can take new agenda items (G-28).
                    .filter((meeting: any) => !/^(held|completed|closed|cancelled|canceled)$/i.test(String(meeting.status ?? "")) && String(meeting.scheduledAt ?? "").slice(0, 10) >= new Date().toISOString().slice(0, 10))
                    .map((meeting: any) => ({ value: meeting._id, label: `${meeting.title} - ${formatDate(meeting.scheduledAt)}` }))]} disabled={!canWrite} />
              </Field>
              <button className="btn btn--accent" onClick={seedAgendaMotionsToMinutes} disabled={!canWrite}>
                <FileText size={12} /> Seed agenda motions into minutes
              </button>
            </div>
          </div>

        </div>
      </div>
    </div>
  );
}

function formatLabel(value?: string) {
  if (!value) return "";
  return value.replace(/[-_]/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function statusTone(status: string): "success" | "warn" | "info" | "neutral" {
  if (status === "Voted") return "success";
  if (status === "Agenda" || status === "Draft") return "info";
  if (status === "Deferred" || status === "Tabled") return "warn";
  return "neutral";
}
