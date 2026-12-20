import { useRecycleRecords } from "@/hooks/useRecycleRecords";
import { recordSaveShortcut } from "@/lib/dialogForm";
/** One staged, recoverable task editor for the register and global create action. */
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../convex/_generated/dataModel";
import { taskEditBaseline, taskOptionalPatch, type TaskEditBaseline } from "../../../shared/taskEditing";
import { isHistoricalSourceAction } from "../../../shared/taskStatus";
import { newTaskChecklistId, normalizeTaskChecklist, type TaskChecklistItem } from "../../../shared/taskChecklist";
import { Drawer } from "../../components/ui";
import { Modal, useConfirm } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { useInterfaceMode } from "../../hooks/useInterfaceMode";
import { useCurrentUserId } from "../../hooks/useCurrentUser";
import { usePermissionedMutation } from "../../hooks/usePermissionedMutation";
import { MeetingDraftRecovery, MeetingDraftScopeContext, useMeetingDraftScope } from "../meetings/useMeetingDraft";
import { useMeetingFormDraft } from "../meetings/useMeetingFormDraft";
import { meetingDraftIdentityKey } from "../meetings/lib/meetingDraftStore";
import { useDirtyCloseGuard } from "../../hooks/useDirtyCloseGuard";
import { TaskFormFields, makeTaskFormDefaults, type TaskFormData, type TaskFormInitialValues, type TaskFormValue } from "./TaskFormFields";
import { TaskChecklist } from "./TaskChecklist";
import { TaskAttachments } from "./TaskAttachments";
import { TaskDiscussion, TaskStateBanner } from "./TaskDetailExtras";
import { HistoricalActionSource } from "./HistoricalActionSource";
import { TaskSubtasksSection, useTaskFamily } from "./TaskSubtasks";
import { isoDay, startOfToday, type TaskRecord } from "./taskModel";
import { nextOccurrenceMessage, recurrenceFromForm } from "./TaskRepeat";
import { useSociety } from "../../hooks/useSociety";
import { organizationTodayISO } from "../../lib/dateRanges";

type Draft = TaskFormValue & { tags: string[]; checklist: TaskChecklistItem[]; checklistDraft: string };
type Props = {
  task?: TaskRecord | null;
  societyId: Id<"societies">;
  data: TaskFormData;
  canManage: boolean;
  initialValues?: TaskFormInitialValues;
  presentation?: "drawer" | "modal";
  onClose: () => void;
  onCreated?: (id: Id<"tasks">) => void;
  onPromote?: (task: TaskRecord) => Promise<void>;
  /** Open another task (a sub-task or its parent) in place of this one. */
  onOpenTask?: (id: string) => void;
};

export function TaskEditDrawer(props: Props) {
  const userId = useCurrentUserId();
  // Reuse the tested journal/controller. Prefix the record key to keep task and meeting drafts separate.
  const scope = useMeetingDraftScope(`task:${props.task?._id ?? "new"}`, props.societyId, userId, "task");
  if (!scope) return <Drawer open onClose={props.onClose} title="Task"><p>Verify your account and select this workspace before editing or recovering a task draft.</p></Drawer>;
  return <MeetingDraftScopeContext.Provider value={scope}>
    <TaskEditor key={meetingDraftIdentityKey(scope.identity)} {...props} />
  </MeetingDraftScopeContext.Provider>;
}

function isDraft(value: unknown): value is Draft {
  if (!value || typeof value !== "object") return false;
  const row = value as Draft;
  const defaults = makeTaskFormDefaults();
  return Object.keys(defaults).every((key) => key === "responsibleUserIds" || typeof row[key as keyof TaskFormValue] === "string")
    && Array.isArray(row.responsibleUserIds) && row.responsibleUserIds.every((id) => typeof id === "string")
    && typeof row.checklistDraft === "string"
    && Array.isArray(row.tags) && row.tags.every((tag) => typeof tag === "string")
    && Array.isArray(row.checklist) && row.checklist.every((item) => item && typeof item.id === "string" && typeof item.title === "string" && typeof item.done === "boolean");
}
function TaskEditor({ task, societyId, data, canManage, initialValues, presentation = "drawer", onClose, onCreated, onPromote, onOpenTask }: Props) {
  const advanced = useInterfaceMode() === "advanced";
  const update = usePermissionedMutation(api.tasks.update, canManage);
  const create = usePermissionedMutation(api.tasks.create, canManage);
  const { moved } = useRecycleRecords();
  const remove = usePermissionedMutation(api.tasks.remove, canManage);
  const toast = useToast();
  const confirm = useConfirm();
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const society = useSociety();
  const state = useMeetingFormDraft<Draft, TaskEditBaseline>("task-form", isDraft,
    (value): value is TaskEditBaseline => !!value && typeof value === "object" && !Array.isArray(value));
  const { controller } = state;
  const form = state.value;
  useEffect(() => {
    if (controller.getSnapshot()) return;
    controller.begin({
      ...makeTaskFormDefaults(task ? {
        ...task, responsibleUserIds: task.responsibleUserIds?.map(String) ?? [],
      } : initialValues),
      tags: task?.tags ?? [], checklist: task?.checklist ?? [], checklistDraft: "",
    }, task ? taskEditBaseline(task) : {});
    // This editor is keyed by identity and remounted when reopened. Query updates must never reset typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller]);
  const dirty = controller.dirty();
  const hasSource = Boolean(task && (isHistoricalSourceAction(task) || task.sourceObservations?.length || task.meetingId));
  const close = useDirtyCloseGuard(dirty, () => { controller.discard(); onClose(); }, "task edits");
  const guardedClose = () => { if (!inFlight.current) void close(); };
  const family = useTaskFamily(societyId, task ? String(task._id) : undefined);
  // Opening a sub-task or the parent leaves this task, so unsaved edits ask first.
  const openTarget = useRef<string | null>(null);
  const leaveForTask = useDirtyCloseGuard(dirty, () => { controller.discard(); if (openTarget.current) onOpenTask?.(openTarget.current); }, "task edits");
  const openOtherTask = onOpenTask ? (id: string) => { if (inFlight.current) return; openTarget.current = id; void leaveForTask(); } : undefined;
  const patch = (value: Partial<Draft>) => controller.change((current) => ({ ...current, ...value }));

  const save = async () => {
    if (!canManage || inFlight.current) return;
    const submitted = controller.capture();
    if (!submitted) return;
    const form = submitted.payload.value;
    if (!form.title.trim()) { toast.error("Title is required"); return; }
    inFlight.current = true; setSaving(true);
    try {
      if (form.checklist.some((item) => !item.title.trim())) throw new Error("Give each checklist step a title, or remove the blank step.");
      const checklist = normalizeTaskChecklist([...form.checklist, ...(form.checklistDraft.trim() ? [{ id: newTaskChecklistId(), title: form.checklistDraft, done: false }] : [])]);
      const optional = taskOptionalPatch(form);
      const { clearFields, ...values } = optional;
      const fields = {
        ...values,
        title: form.title.trim(), status: form.status, priority: form.priority,
        responsibleUserIds: form.responsibleUserIds as Id<"users">[],
        tags: form.tags, checklist,
      };
      const recurrence = recurrenceFromForm(form);
      if (task) {
        await update({ id: task._id, expected: submitted.payload.baseline, patch: { ...fields, clearFields, recurrence } });
      } else {
        // completionNote is edit-only. All other optional values share the same clear/set contract.
        const { completionNote: _completion, ...createFields } = fields;
        const id = await create({ societyId, ...createFields, ...(recurrence ? { recurrence } : {}) });
        if (controller.isCurrent(submitted)) onCreated?.(id as Id<"tasks">);
      }
      const active = controller.isCurrent(submitted);
      const closed = controller.complete(submitted, taskEditBaseline({ ...fields }));
      if (active) {
        // Completing a repeating task here says when the next one is due.
        const keepsAnchor = task?.recurrence && recurrence && task.recurrence.frequency === recurrence.frequency && task.dueDate === form.dueDate;
        const next = task && form.status === "Done" && task.status !== "Done"
          ? nextOccurrenceMessage({ dueDate: form.dueDate, recurrence: recurrence && keepsAnchor ? { ...recurrence, anchorDay: task.recurrence?.anchorDay } : recurrence }, organizationTodayISO(society))
          : null;
        toast.success(next ? "Task completed" : task ? "Task updated" : "Task created", next ? `${form.title}. ${next}` : form.title);
        if (closed) onClose();
      }
    } catch (error) {
      if (controller.isCurrent(submitted)) toast.error("Could not save task", error instanceof Error ? error.message : "Please try again.");
    } finally { inFlight.current = false; setSaving(false); }
  };

  const deleteTask = async () => {
    if (!task || !canManage || inFlight.current) return;
    const subtasks = family.children.length;
    if (!await confirm({ title: "Move task to Recycle Bin?", message: subtasks
      ? `"${task.title}" and its ${subtasks} sub-task${subtasks === 1 ? "" : "s"} will move to the Recycle Bin.`
      : `"${task.title}" will move to the Recycle Bin.`, confirmLabel: "Move to Recycle Bin", tone: "danger" })) return;
    if (!state.recovery.journal?.isActive()) return;
    inFlight.current = true; setSaving(true);
    try {
      await moved(await remove({ id: task._id }));
      if (state.recovery.journal?.isActive()) { controller.discard(); onClose(); }
    } catch (error) { toast.error("Could not move task", error instanceof Error ? error.message : "Please try again."); }
    finally { inFlight.current = false; setSaving(false); }
  };

  const title = task ? (canManage ? "Edit task" : "View task") : "New task";
  const footer = !canManage ? <button type="button" className="btn" onClick={guardedClose}>Close</button> : <>
    {task && <button type="button" className="btn btn--danger" style={{ marginRight: "auto" }} disabled={!canManage || saving} onClick={() => void deleteTask()}>Move to bin</button>}
    <button type="button" className="btn" onClick={guardedClose} disabled={saving}>Cancel</button>
    <button type="button" className="btn btn--accent" {...recordSaveShortcut} onClick={() => void save()} disabled={!canManage || saving || !form?.title.trim()}>
      {saving ? "Saving…" : task ? "Save" : "Create"}
    </button>
  </>;
  const content = form && <>
    <MeetingDraftRecovery draft={state.recovery} label="task" recordLabel="task" disabled={!canManage || dirty || saving} onRestore={controller.restore}
      recoveryNotice={task ? "A restored draft is tied to the version of this task it was started from. If the task has changed since, saving it will be refused; discard the recovery copy and make your edits on the latest version instead." : undefined} />
    {advanced && canManage && <p className="muted">Choose {task ? "Save" : "Create"} to save the task and its checklist together.</p>}
    {task && <TaskStateBanner task={{ ...task, status: form.status, dueDate: form.dueDate }} canManage={canManage && !saving}
      onReopen={() => patch({ status: "Todo" })}
      onRescheduleToday={() => patch({ dueDate: isoDay(startOfToday()) })} />}
    {task && hasSource &&
      <HistoricalActionSource task={task} meetingTitle={task.meetingIdLabel}
        onPromote={canManage && !dirty && !saving && isHistoricalSourceAction(task) && onPromote ? async () => { await onPromote(task); controller.discard(); onClose(); } : undefined} />}
    <fieldset disabled={!canManage || saving} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <TaskFormFields readOnly={!canManage || saving} value={form} onChange={patch} data={data} mode={task ? "edit" : "create"}
        autoFocusTitle={!hasSource} />
      <TaskChecklist draft={form.checklistDraft} onDraftChange={(checklistDraft) => patch({ checklistDraft })} items={form.checklist} onChange={(checklist) => patch({ checklist })} readOnly={!canManage || saving} />
    </fieldset>
    {task && <TaskSubtasksSection societyId={societyId} task={task} family={family} canManage={canManage && !saving} onOpenTask={openOtherTask} />}
    {task && <TaskAttachments taskId={String(task._id)} documents={data.documents} canManage={canManage} />}
    {task && <TaskDiscussion taskId={String(task._id)} />}
  </>;
  return presentation === "modal"
    ? <Modal open onClose={guardedClose} title={title} size="md" footer={footer}>{content}</Modal>
    : <Drawer open onClose={guardedClose} title={title} footer={footer}>{content}</Drawer>;
}
