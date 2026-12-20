/**
 * Shared task form fields + form-state utilities.
 *
 * Single source of truth for the task create/edit schema. Every surface that
 * captures a task (the popup TaskCreateDrawer launched from the command
 * palette, the inline drawer on the Tasks page, and any future caller) renders
 * these same fields so the shape and parity are guaranteed.
 *
 * Surfaces own their own form state and pass a `value` + `onChange` patch
 * callback — this component is presentational. Status/priority constants and
 * the dropdown-data hook live here too so callers never re-declare them.
 */
import { useInterfaceMode } from "@/hooks/useInterfaceMode";
import { useMediaQuery } from "../../lib/useSheetDrag";
import { usePermissions } from "@/hooks/usePermissions";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../convex/_generated/dataModel";
import { Field } from "../../components/ui";
import { MarkdownEditor } from "../../components/MarkdownEditor";
import { Select } from "../../components/Select";
import { DatePicker } from "../../components/DatePicker";
import { formatDate } from "../../lib/format";
import { PersonPicker, useDirectoryPeople, type DirectoryPersonOption } from "../../components/PersonPicker";
import { TASK_CREATE_STATUSES, TASK_STATUSES as ALL_TASK_STATUSES, taskStatusLabel } from "../../../shared/taskStatus";
import { taskScheduleProblem } from "../../../shared/taskSchedule";
import type { TaskRecurrence } from "../../../shared/taskRecurrence";
import { TaskRepeatField, repeatFormDefaults, type TaskRepeatFormValue } from "./TaskRepeat";

/** Every status a task can hold (B6: Unknown and Cancelled come from imported history). */
export const TASK_STATUSES = ALL_TASK_STATUSES;
export const TASK_PRIORITIES = ["Low", "Medium", "High", "Urgent"] as const;

export type TaskFormValue = {
  title: string;
  description: string;
  status: string;
  priority: string;
  assignee: string;
  dueDate: string;
  startDate: string;
  responsibleUserIds: string[];
  committeeId: string;
  goalId: string;
  meetingId: string;
  agendaItemId: string;
  assigneePersonId: string;
  /** Read-only: the owner exactly as the source wrote it. */
  sourceAssignee: string;
  filingId: string;
  workflowId: string;
  documentId: string;
  commitmentId: string;
  eventId: string;
  completionNote: string;
} & TaskRepeatFormValue;

export type TaskFormInitialValues = Partial<TaskFormValue> & {
  /** Legacy create callers. */ responsibleUserId?: string;
  /** A stored task's repeat rule; filled into the Repeats fields. */
  recurrence?: TaskRecurrence | null;
};

export function makeTaskFormDefaults(initial?: TaskFormInitialValues): TaskFormValue {
  return {
    title: initial?.title ?? "",
    description: initial?.description ?? "",
    status: initial?.status ?? "Todo",
    priority: initial?.priority ?? "Medium",
    assignee: initial?.assignee ?? "",
    dueDate: initial?.dueDate ?? "",
    startDate: initial?.startDate ?? "",
    responsibleUserIds: [...new Set(initial?.responsibleUserIds ?? (initial?.responsibleUserId ? [initial.responsibleUserId] : []))],
    committeeId: initial?.committeeId ?? "",
    goalId: initial?.goalId ?? "",
    meetingId: initial?.meetingId ?? "",
    agendaItemId: initial?.agendaItemId ?? "",
    assigneePersonId: initial?.assigneePersonId ?? "",
    sourceAssignee: initial?.sourceAssignee ?? "",
    filingId: initial?.filingId ?? "",
    workflowId: initial?.workflowId ?? "",
    documentId: initial?.documentId ?? "",
    commitmentId: initial?.commitmentId ?? "",
    eventId: initial?.eventId ?? "",
    completionNote: initial?.completionNote ?? "",
    ...repeatFormDefaults(initial?.recurrence),
    ...(initial?.repeat !== undefined ? { repeat: initial.repeat } : {}),
    ...(initial?.repeatInterval !== undefined ? { repeatInterval: initial.repeatInterval } : {}),
    ...(initial?.repeatUnit !== undefined ? { repeatUnit: initial.repeatUnit } : {}),
    ...(initial?.repeatUntil !== undefined ? { repeatUntil: initial.repeatUntil } : {}),
  };
}

export type TaskFormData = {
  committees: any[] | undefined;
  goals: any[] | undefined;
  users: any[] | undefined;
  filings: any[] | undefined;
  workflows: any[] | undefined;
  documents: any[] | undefined;
  commitments: any[] | undefined;
  meetings: any[] | undefined;
  people: DirectoryPersonOption[] | undefined;
};

/** Load every dropdown source the task form needs. Centralized so callers
 * never miss one and every surface sees the same option set. Accepts a
 * nullable societyId so callers can call this above an early-return for
 * still-loading workspaces without violating hook ordering. */
export function useTaskFormData(societyId: Id<"societies"> | null | undefined): TaskFormData {
  const { can } = usePermissions();
  const args = (permission: string) => societyId && can(permission) ? { societyId } : "skip";
  const committees = useQuery(api.committees.list, args("committees:read"));
  const goals = useQuery(api.goals.list, args("commitments:read"));
  const users = useQuery(api.users.list, args("users:read"));
  const filings = useQuery(api.filings.list, args("filings:read"));
  const workflows = useQuery(api.workflows.list, args("tasks:read"));
  const documents = useQuery(api.documents.listSummaries, args("documents:read"));
  const commitments = useQuery(api.commitments.list, args("commitments:read"));
  const meetings = useQuery(api.meetings.list, args("meetings:read"));
  const people = useDirectoryPeople(societyId && can("members:read") ? societyId : undefined);
  return { committees, goals, users, filings, workflows, documents, commitments, meetings, people };
}

export function TaskFormFields({
  value,
  onChange,
  data,
  mode = "create",
  autoFocusTitle = true,
  readOnly = false,
}: {
  value: TaskFormValue;
  onChange: (patch: Partial<TaskFormValue>) => void;
  data: TaskFormData;
  /** "edit" reveals the completion-note field — only meaningful for tasks
   * that already exist. */
  mode?: "create" | "edit";
  autoFocusTitle?: boolean;
  readOnly?: boolean;
}) {
  const { committees, goals, users, filings, workflows, documents, commitments, meetings, people } = data;
  const advanced = useInterfaceMode() === "advanced";
  const finePointer = useMediaQuery("(pointer: fine)");
  const hasLinks = Boolean(value.committeeId || value.goalId || value.meetingId || value.filingId ||
    value.workflowId || value.documentId || value.commitmentId || value.eventId);
  const { can } = usePermissions();
  const agenda = useQuery(api.agendas.getForMeeting, value.meetingId && can("agendas:read") ? { meetingId: value.meetingId as Id<"meetings"> } : "skip") as { items: any[] } | null | undefined;
  // New tasks start in a working status; an existing Unknown/Cancelled task keeps its value selectable.
  const statusOptions = (mode === "create" ? TASK_CREATE_STATUSES : ALL_TASK_STATUSES).map((s) => ({ value: s, label: taskStatusLabel(s) }));
  return (
    <div className="task-form form-stack">
      <Field label="Title" required>
        <input
          className="input"
          autoFocus={autoFocusTitle && finePointer}
          value={value.title}
          onChange={(e) => onChange({ title: e.target.value })}
        />
      </Field>
      <Field label="Description" className="field--grow">
        <MarkdownEditor
          readOnly={readOnly}
          rows={4}
          value={value.description}
          onChange={(markdown) => onChange({ description: markdown })}
        />
      </Field>
      <div className="task-form__schedule mobile-pair">
        <Field label="Status">
          <Select
            value={value.status}
            onChange={(v) => onChange({ status: v })}
            options={statusOptions}
          />
        </Field>
        <Field label="Priority">
          <Select
            value={value.priority}
            onChange={(v) => onChange({ priority: v })}
            options={TASK_PRIORITIES.map((p) => ({ value: p, label: p }))}
          />
        </Field>
        <Field label="Due">
          <DatePicker
            value={value.dueDate}
            onChange={(v) => onChange({ dueDate: v })}
          />
        </Field>
        <Field label="Start date" error={taskScheduleProblem(value.startDate, value.dueDate) ?? undefined}>
          <DatePicker
            value={value.startDate}
            onChange={(v) => onChange({ startDate: v })}
          />
        </Field>
      </div>
      <TaskRepeatField value={value} dueDate={value.dueDate} onChange={onChange} readOnly={readOnly} />
      <Field label="Assignee (person)">
        <PersonPicker
          people={people}
          value={value.assigneePersonId}
          onChange={(v) => onChange({ assigneePersonId: v, ...(v && !value.assignee ? { assignee: people?.find((p) => p._id === v)?.fullName ?? "" } : {}) })}
          sourceName={value.sourceAssignee || value.assignee || undefined}
          clearLabel="No person linked"
          ariaLabel="Assignee person"
          disabled={readOnly}
        />
      </Field>
      {value.sourceAssignee && (
        <p className="muted" style={{ margin: "-4px 0 8px", fontSize: "var(--fs-sm)" }}>
          The source names “{value.sourceAssignee}”. People with that name are listed first; choose one only when the source makes the identity clear.
        </p>
      )}
      <Field label="Assignee as written (optional)">
        <input
          className="input"
          value={value.assignee}
          onChange={(e) => onChange({ assignee: e.target.value })}
        />
      </Field>
      <Field label="Responsible users">
        {value.responsibleUserIds.length > 0 && <div className="btn-row">
          {value.responsibleUserIds.map((id, index) => {
            const name = users?.find((user) => String(user._id) === id)?.displayName ?? `Responsible user ${index + 1}`;
            return <button key={id} type="button" className="btn-action" disabled={readOnly}
              aria-label={`Remove responsible user ${name}`}
              onClick={() => onChange({ responsibleUserIds: value.responsibleUserIds.filter((userId) => userId !== id) })}>
              {name} ×
            </button>;
          })}
        </div>}
        <Select value="" placeholder="Add responsible user" aria-label="Add responsible user"
          disabled={readOnly || users === undefined} searchable
          onChange={(id) => { if (id && !value.responsibleUserIds.includes(id)) onChange({ responsibleUserIds: [...value.responsibleUserIds, id] }); }}
          options={(users ?? []).filter((user) => !value.responsibleUserIds.includes(String(user._id))).map((user) => ({ value: String(user._id), label: user.displayName }))}
        />
      </Field>
      <details className="form-details" open={advanced || hasLinks}>
        <summary>Linked records</summary>
        <div className="form-stack">
          <Field label="Committee (optional)">
            <Select
              value={value.committeeId}
              onChange={(v) => onChange({ committeeId: v })}
              clearable
              searchable
              options={(committees ?? []).map((c: any) => ({ value: c._id, label: c.name }))}
            />
          </Field>
          <Field label="Meeting (optional)">
            <Select
              value={value.meetingId}
              onChange={(v) => onChange({ meetingId: v, agendaItemId: "" })}
              clearable
              searchable
              options={(meetings ?? [])
                .slice()
                .sort((a: any, b: any) => String(b.scheduledAt ?? "").localeCompare(String(a.scheduledAt ?? "")))
                .map((m: any) => ({ value: m._id, label: m.title, hint: m.scheduledAt ? formatDate(m.scheduledAt) : undefined }))}
            />
          </Field>
          {value.meetingId && (
            <Field label="Agenda item (optional)">
              <Select
                value={value.agendaItemId}
                onChange={(v) => onChange({ agendaItemId: v })}
                clearable
                searchable
                placeholder={agenda === undefined ? "Loading agenda…" : agenda === null || !agenda.items.length ? "This meeting has no agenda items" : "Choose an agenda item"}
                disabled={!agenda?.items.length}
                options={(agenda?.items ?? []).map((item: any) => ({ value: item._id, label: `${item.itemNumber ? `${item.itemNumber} ` : ""}${item.title}`, hint: item.type }))}
              />
            </Field>
          )}
          <Field label="Goal (optional)">
            <Select
              value={value.goalId}
              onChange={(v) => onChange({ goalId: v })}
              clearable
              searchable
              options={(goals ?? []).map((g: any) => ({ value: g._id, label: g.title }))}
            />
          </Field>
          <Field label="Filing (optional)">
            <Select
              value={value.filingId}
              onChange={(v) => onChange({ filingId: v })}
              clearable
              searchable
              options={(filings ?? []).map((f: any) => ({
                value: f._id,
                label: `${f.kind}${f.periodLabel ? ` - ${f.periodLabel}` : ""}`,
              }))}
            />
          </Field>
          <Field label="Workflow (optional)">
            <Select
              value={value.workflowId}
              onChange={(v) => onChange({ workflowId: v })}
              clearable
              searchable
              options={(workflows ?? []).map((w: any) => ({ value: w._id, label: w.name }))}
            />
          </Field>
          <Field label="Document (optional)">
            <Select
              value={value.documentId}
              onChange={(v) => onChange({ documentId: v })}
              clearable
              searchable
              options={(documents ?? []).map((d: any) => ({ value: d._id, label: d.title }))}
            />
          </Field>
          <Field label="Commitment (optional)">
            <Select
              value={value.commitmentId}
              onChange={(v) => onChange({ commitmentId: v })}
              clearable
              searchable
              options={(commitments ?? []).map((c: any) => ({
                value: c._id,
                label: c.title,
                hint: c.nextDueDate ? `Due ${formatDate(c.nextDueDate)}` : c.status,
              }))}
            />
          </Field>
          <Field label="Event ID (optional)">
            <input
              className="input mono"
              value={value.eventId}
              onChange={(e) => onChange({ eventId: e.target.value })}
              placeholder="Completion record ID or linked source key"
            />
          </Field>
        </div>
      </details>
      {mode === "edit" && (
        <Field label="Completion note">
          <MarkdownEditor
          readOnly={readOnly}
            rows={4}
            value={value.completionNote}
            onChange={(markdown) => onChange({ completionNote: markdown })}
            placeholder="Evidence captured, filed confirmation, or blocker resolution."
          />
        </Field>
      )}
    </div>
  );
}
