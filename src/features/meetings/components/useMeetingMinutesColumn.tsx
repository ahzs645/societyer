import { MeetingDraftRecovery } from "../useMeetingDraft";
import { useMeetingFormDraft } from "../useMeetingFormDraft";
// MeetingMinutesColumn state + behavior extracted into a hook so the component
// file is presentation-focused. Verbatim body move.

import { type DragEvent as ReactDragEvent, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePermissions } from "@/hooks/usePermissions";
import { api } from "@/lib/convexApi";
import { usePermissionedMutation } from "@/hooks/usePermissionedMutation";
import { useToast } from "@/components/Toast";
import { ArrowDown, ArrowUp, ChevronDown, ClipboardList, Eye, EyeOff, FileText, GripVertical, IndentDecrease, IndentIncrease, ListChecks, Mic, MoreHorizontal, Pencil, Plus, Save, Trash2, Unlink, X } from "lucide-react";
import { Badge, Field, MenuRow } from "../../../components/ui";
import { MarkdownEditor, type MarkdownEditorHandle } from "../../../components/MarkdownEditor";
import { LineListEditor } from "../../../components/LineListEditor";
import { ListEditor } from "../../../components/ListEditor";
import { useConfirm } from "../../../components/Modal";
import { Checkbox } from "../../../components/Controls";
import { LegalGuideInline } from "../../../components/LegalGuide";
import { Segmented } from "../../../components/primitives";
import { MotionEditor, isAdjournmentMotion, motionPersonDisplayName, type Motion, type MotionAdoptionTarget, type MotionEditorHandle } from "../../../components/MotionEditor";
import { minutesMotionsForDisplay } from "../../../../shared/minutesMotions";
import { NameAutocomplete } from "../../../components/NameAutocomplete";
import { DatePicker } from "../../../components/DatePicker";
import { SignaturePanel } from "../../../components/SignaturePanel";
import { QuickAddTaskForm } from "../../tasks/QuickAddTaskForm";
import {
  AttendanceDetails,
  formatSourceReferences,
  personLinkCandidates,
  type AgendaItemEntry,
} from "./MeetingDetailSupport";

import {
  SECTION_TASK_STATUS_ITEMS,
  AGENDA_NUMBERING_PREF_KEY,
  SECTION_TYPE_PILLS,
  AGENDA_NUMBERING_ITEMS,
  readStoredAgendaNumberingMode,
  agendaAlphaLabel,
  agendaNumberingLabel,
  agendaEntryLabel,
  AttendanceRoster,
  cleanOptional,
  normalizeActionDrafts,
  emptyActionDraft,
  renderMinutesMarkdown,
  renderInlineMarkdown,
  relatedMotionsForSection,
  isAdjournmentSection,
  assignedSectionIndexForMotion,
  sectionSummaryMeta,
  isDeferredSection,
  moneyAmounts,
  remapMotionsByIndexOrder,
  normalize,
} from "./MeetingMinutesColumn.internal";
import { agendaSequenceLabel } from "../lib/agendaNumbering";
import { minuteSectionIndexForAgendaEntry, unchangedSourceDumpSection } from "../lib/sourceAgendaNavigation";
import type {
  AgendaNumberingMode,
  SectionDraft,
  SectionEditorTab,
  SectionActionDraft,
  AttendancePerson,
} from "./MeetingMinutesColumn.internal";

import { minutesPresentCount } from "../../../../shared/meetingAttendanceGrid";
import { meetingAgendaSnapshot, meetingExpectedFields, type MeetingExpectedFields } from "../../../../shared/meetingConcurrency";
import { Tooltip } from "../../../components/Tooltip";
import { motionTranscriptChip } from "../transcript/TranscriptTimeChip";

export type MeetingMinutesColumnProps = {
  minutes: any;
  agenda: string[];
  agendaTree: AgendaItemEntry[];
  agendaEdit: AgendaItemEntry[] | null;
  setAgendaEdit: (value: AgendaItemEntry[] | null) => void;
  agendaRecovery?: import("react").ReactNode;
  agendaInitializing?: boolean;
  saveAgenda: () => void | Promise<void>;
  attendanceEdit: any;
  setAttendanceEdit: (value: any) => void;
  startAttendanceEdit: () => void;
  autofillCurrentDirectors: () => void;
  attendanceAutofillLabel: string;
  saveAttendance: () => void | Promise<void>;
  quorumSnapshot: any;
  activeProxyCount: number;
  quorumLegalGuides: any[];
  members: any;
  directors: any;
  saveMinuteSections: (next: any[], expected?: MeetingExpectedFields, expectedAgenda?: ReturnType<typeof meetingAgendaSnapshot>) => Promise<{ sections: any[]; agenda: ReturnType<typeof meetingAgendaSnapshot> } | undefined>;
  saveMinuteMotions: (next: Motion[], expected?: Motion[]) => Promise<Motion[]>;
  resolvedMotions?: Motion[];
  addSectionToBacklog: (section: any) => void | Promise<void>;
  onOpenMotions?: () => void;
  meetingTasks: any[];
  applyTaskUpdate: (taskId: string, patch: { status?: string; completionNote?: string }) => void | Promise<void>;
  createTaskForMeeting?: (input: { title: string; priority: string; status: string; dueDate?: string }) => Promise<string | undefined | void> | string | undefined | void;
  transcriptOnFile: string;
  transcriptEdit: string | null;
  setTranscriptEdit: (value: string | null) => void;
  saveTranscriptEditText: () => Promise<void> | void;
  savingTranscript: boolean;
  /** Prior meetings' minutes offered by the "Adopts minutes of" picker on the
   *  section editor's embedded motion editor. */
  adoptionTargets?: MotionAdoptionTarget[];
  /** The meeting row (attendance grid, agenda item details). */
  meeting?: any;
  /** People-directory rows for person pickers. */
  directoryPeople?: Array<{ _id: string; fullName: string; aliases?: string[] | null }>;
  /** Names offered by "Add current directors / committee members". */
  expectedAttendees?: string[];
  /** Save the minutes' top-level action items (status, assignee, task link). */
  saveTopLevelActionItems?: (items: any[]) => Promise<void>;
  /** Create a task from an action item; returns the new task id. */
  createTaskFromAction?: (draft: any) => Promise<string | undefined>;
  /** Agenda item rows (with ids and A9 fields) for the details editor. */
  agendaItemRecords?: any[];
  /** The agenda read alongside the sections, used to protect concurrent metadata edits. */
  agendaRecord?: any;
}; 

export function useMeetingMinutesColumn(props: MeetingMinutesColumnProps) {
  const {
  minutes,
  agenda,
  agendaTree,
  agendaEdit,
  setAgendaEdit: setAgendaEditProp,
  saveAgenda: saveAgendaProp,
  attendanceEdit,
  setAttendanceEdit: setAttendanceEditProp,
  startAttendanceEdit: startAttendanceEditProp,
  autofillCurrentDirectors: autofillCurrentDirectorsProp,
  attendanceAutofillLabel,
  saveAttendance: saveAttendanceProp,
  quorumSnapshot,
  activeProxyCount,
  quorumLegalGuides,
  members,
  directors,
  saveMinuteSections: saveMinuteSectionsProp,
  saveMinuteMotions: saveMinuteMotionsProp,
  resolvedMotions,
  addSectionToBacklog: addSectionToBacklogProp,
  onOpenMotions,
  meetingTasks,
  applyTaskUpdate: applyTaskUpdateProp,
  createTaskForMeeting: createTaskForMeetingProp,
  transcriptOnFile,
  transcriptEdit,
  setTranscriptEdit: setTranscriptEditProp,
  saveTranscriptEditText: saveTranscriptEditTextProp,
  savingTranscript,
  adoptionTargets,
  } = props;
  const { can } = usePermissions();
  // Adopted minutes are frozen on the server ("Start an amendment…"); offering
  // edit controls only produced errors. Reopen them from the approval dialog.
  const minutesFrozen = !!(minutes?.approvedAt || minutes?.adoptedSnapshot);
  const canEditMinutes = can("minutes:write") && !minutesFrozen;
  // These callbacks save both records; gate both before the first write.
  const canEditAgenda = canEditMinutes && can("agendas:write") && props.agendaRecord !== undefined;
  const canEditSections = canEditAgenda;
  const canTransposeSource = canEditAgenda && !minutes?.approvedAt && !minutes?.adoptedSnapshot && !Array.isArray(minutes?.motionSnapshots);
  const transposeSourceMutation = usePermissionedMutation(api.minutes.transposeSource, canTransposeSource);
  const toast = useToast();
  const [transposingSource, setTransposingSource] = useState(false);
  const transposeSource = async () => {
    if (!canTransposeSource || !minutes?._id || transposingSource) return;
    setTransposingSource(true);
    try {
      const result = await transposeSourceMutation({ id: minutes._id });
      if (result?.skipped) toast.info("Source reconstruction kept existing minute sections");
      else toast.success("Source wording copied into agenda sections");
    } catch (error) {
      toast.error("Could not reconstruct source minutes", error instanceof Error ? error.message : String(error));
    } finally {
      setTransposingSource(false);
    }
  };
  const canEditAttendance = canEditMinutes && can("meetings:write");
  const canEditMotions = canEditMinutes; // Parent saves embedded motions with minutes.update.
  const canEditTasks = can("tasks:write");
  const canEditTranscript = can("meetings:write");
  const canAddToBacklog = can("motions:write");
  const authority = useRef(can);
  authority.current = can;
  const allowed = (...permissions: string[]) => permissions.every(permission => authority.current(permission));
  const guard = <T extends (...args: any[]) => any>(permissions: string[], callback: T): T =>
    ((...args: Parameters<T>) => {
      if (!allowed(...permissions)) return Promise.reject(new Error("Your workspace role cannot perform this action."));
      return callback(...args);
    }) as T;
  const setAgendaEdit = (value: AgendaItemEntry[] | null) => { if (value === null || allowed("agendas:write", "minutes:write")) setAgendaEditProp(value); };
  const saveAgenda = guard(["agendas:write", "minutes:write"], saveAgendaProp);
  const setAttendanceEdit = (value: any) => { if (value === null || allowed("minutes:write", "meetings:write")) setAttendanceEditProp(value); };
  const startAttendanceEdit = guard(["minutes:write", "meetings:write"], startAttendanceEditProp);
  const autofillCurrentDirectors = guard(["minutes:write", "meetings:write"], autofillCurrentDirectorsProp);
  const saveAttendance = guard(["minutes:write", "meetings:write"], saveAttendanceProp);
  const saveMinuteSections = guard(["minutes:write", "agendas:write"], saveMinuteSectionsProp);
  const saveMinuteMotions = guard(["minutes:write"], saveMinuteMotionsProp);
  const addSectionToBacklog = guard(["motions:write"], addSectionToBacklogProp);
  const applyTaskUpdate = guard(["tasks:write"], applyTaskUpdateProp);
  const createTaskForMeeting = createTaskForMeetingProp ? guard(["tasks:write"], createTaskForMeetingProp) : undefined;
  const setTranscriptEdit = (value: string | null) => { if (value === null || allowed("meetings:write")) setTranscriptEditProp(value); };
  const saveTranscriptEditText = guard(["meetings:write"], saveTranscriptEditTextProp);
  const sections = Array.isArray(minutes?.sections) ? minutes.sections : [];
  // Resolved motions (table-sourced for drafts, snapshots for approved) so the
  // section editor + its index-based remaps operate on the same list the rest of
  // the UI shows and the backend resolves. See Phase 4B. Each carries motionId,
  // so save-remaps reconcile in place instead of regenerating rows.
  const motions = resolvedMotions ?? (minutesMotionsForDisplay(minutes) as Motion[]);
  const sectionHasDetails = (section: any) =>
    !!(
      section?.discussion ||
      section?.motionText ||
      section?.presenter ||
      (section?.decisions ?? []).length ||
      (section?.actionItems ?? []).length ||
      (section?.linkedTaskIds ?? []).length
    );
  const detailedSectionTitles = useMemo(() => {
    const set = new Set<string>();
    sections.forEach((section: any, index: number) => {
      const hasMotion = relatedMotionsForSection(section, index, motions).length > 0;
      if (!sectionHasDetails(section) && !hasMotion) return;
      const title = String(section?.title ?? "").trim().toLowerCase();
      if (title) set.add(title);
    });
    return set;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sections, motions]);
  const [sectionEditIndex, setSectionEditIndex] = useState<number | null>(null);
  type SectionBaseline = { index: number; expected: MeetingExpectedFields; agenda: ReturnType<typeof meetingAgendaSnapshot> };
  const sectionForm = useMeetingFormDraft<SectionDraft, SectionBaseline>("section", (value): value is SectionDraft => {
    const row = value as SectionDraft | null;
    return !!row && typeof row.title === "string" && typeof row.type === "string" && typeof row.presenter === "string" && typeof row.discussion === "string"
      && Array.isArray(row.decisions) && row.decisions.every((item) => typeof item === "string") && Array.isArray(row.actionItems)
      && Array.isArray(row.linkedTaskIds) && row.linkedTaskIds.every((item) => typeof item === "string") && !!row.taskUpdates && typeof row.taskUpdates === "object" && typeof row.publicVisible === "boolean";
  }, (value): value is SectionBaseline => {
    const row = value as SectionBaseline | null;
    return !!row && Number.isInteger(row.index) && row.index >= 0 && !!row.expected && "sections" in row.expected && "agenda" in row;
  });
  const sectionDraft = sectionForm.value;
  const setSectionDraft = (value: SectionDraft | null) => value === null ? sectionForm.controller.discard() : sectionForm.controller.change(value);
  const sectionEditBaseline = useRef<MeetingExpectedFields>({});
  const sectionAgendaBaseline = useRef<ReturnType<typeof meetingAgendaSnapshot>>(null);
  const [savingSection, setSavingSection] = useState(false);
  const [agendaNumberingMode, setAgendaNumberingMode] = useState<AgendaNumberingMode>(readStoredAgendaNumberingMode);
  // Drag-to-reorder + right-click menu state for root sections in the agenda
  // record. Both work on root indices (position in `rootGroups`), not the
  // raw section index, so children move with their parent.
  const [dragRootIndex, setDragRootIndex] = useState<number | null>(null);
  const [dropRootIndex, setDropRootIndex] = useState<number | null>(null);
  // Section index drives the menu — depth/position are derived from it at
  // render time so the menu stays accurate if sections shift while it's open.
  const [sectionContextMenu, setSectionContextMenu] = useState<
    { sectionIndex: number; top: number; left: number } | null
  >(null);
  const sectionContextMenuRef = useRef<HTMLDivElement | null>(null);
  const [sectionEditorTab, setSectionEditorTab] = useState<SectionEditorTab>("notes");
  const confirm = useConfirm();
  // The attendance grid owns its edit rows; the column reports what is saved.
  const attendancePresentCount = minutesPresentCount(minutes);
  const [newAgendaIndices, setNewAgendaIndices] = useState<Set<number>>(() => new Set());
  const agendaInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const pendingFocusIndex = useRef<number | null>(null);

  useEffect(() => {
    window.localStorage.setItem(AGENDA_NUMBERING_PREF_KEY, agendaNumberingMode);
  }, [agendaNumberingMode]);
  const sectionTitleRef = useRef<HTMLInputElement | null>(null);
  const sectionMobileTitleRef = useRef<HTMLInputElement | null>(null);
  const sectionDiscussionRef = useRef<MarkdownEditorHandle | null>(null);
  const focusSectionTitleOnEdit = useRef(false);
  const [isMobileSectionEditor, setIsMobileSectionEditor] = useState(false);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 760px)");
    const update = () => setIsMobileSectionEditor(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (agendaEdit === null) setNewAgendaIndices(new Set());
  }, [agendaEdit]);

  // Re-runs when the agenda items array changes — that's the only state path
  // that sets pendingFocusIndex, so the previous "no deps" version was firing
  // on every render and just early-returning.
  useEffect(() => {
    if (pendingFocusIndex.current == null) return;
    const target = agendaInputRefs.current[pendingFocusIndex.current];
    pendingFocusIndex.current = null;
    target?.focus();
  }, [agendaEdit]);

  // Same idea: focusSectionTitleOnEdit is only flipped when entering section
  // edit mode, which always coincides with a sectionEditIndex change.
  useEffect(() => {
    if (!focusSectionTitleOnEdit.current) return;
    if (sectionEditIndex == null) return;
    const node = isMobileSectionEditor ? sectionMobileTitleRef.current : sectionTitleRef.current;
    if (!node) return;
    focusSectionTitleOnEdit.current = false;
    node.focus();
    node.select();
  }, [isMobileSectionEditor, sectionEditIndex]);

  const addSection = async () => {
    if (!allowed("minutes:write", "agendas:write") || sectionForm.controller.dirty()) return;
    const editSession = sectionForm.controller.generation();
    const newTitle = "New section";
    const newIndex = sections.length;
    const next = [
      ...sections,
      {
        title: newTitle,
        type: "discussion",
        discussion: "",
        decisions: [],
        actionItems: [],
      },
    ];
    const saved = await saveMinuteSections(next);
    if (sectionForm.controller.generation() !== editSession || sectionForm.controller.dirty()) return;
    sectionEditBaseline.current = meetingExpectedFields({ sections: saved?.sections ?? next }, ["sections"]);
    sectionAgendaBaseline.current = meetingAgendaSnapshot(saved?.agenda);
    if (agendaEdit !== null) {
      // Sections are root agenda items; never auto-add as a child.
      setAgendaEdit([...agendaEdit, { title: newTitle, depth: 0 }]);
    }
    setOpenSectionIndexes((current) => new Set(current).add(newIndex));
    focusSectionTitleOnEdit.current = true;
    setSectionEditIndex(newIndex);
    setSectionEditorTab("notes");
    sectionForm.controller.begin({
      title: "New section",
      type: "discussion",
      presenter: "",
      discussion: "",
      decisions: [],
      actionItems: [],
      linkedTaskIds: [],
      taskUpdates: {},
      publicVisible: true,
    }, { index: newIndex, expected: sectionEditBaseline.current, agenda: sectionAgendaBaseline.current });
  };

  const removeSection = async (index: number) => {
    if (!allowed("minutes:write", "agendas:write")) return;
    const removed = sections[index];
    // Removing a root drops its trailing children too — leaving them parentless
    // would break the agenda invariant on the next save and surprise the user.
    let removeCount = 1;
    if ((removed?.depth ?? 0) === 0) {
      while ((sections[index + removeCount]?.depth ?? 0) === 1) removeCount += 1;
    }
    const removedTitleSet = new Set<string>();
    const removedIndexSet = new Set<number>();
    for (let i = index; i < index + removeCount; i += 1) {
      const t = String(sections[i]?.title ?? "").trim().toLowerCase();
      if (t) removedTitleSet.add(t);
      removedIndexSet.add(i);
    }
    const next = sections.slice();
    next.splice(index, removeCount);
    await saveMinuteSections(next);

    // Motions live on minutes.motions, not inside the section. A motion on a
    // removed section stays in the minutes, unassigned (deleting a section
    // used to delete its motions without saying so); motions on later
    // sections shift down.
    const cleanedMotions = motions.map((motion) => {
      const onRemoved = (motion.sectionIndex != null && removedIndexSet.has(motion.sectionIndex))
        || (motion.sectionIndex == null && motion.sectionTitle && removedTitleSet.has(String(motion.sectionTitle).trim().toLowerCase()));
      if (onRemoved) {
        const { sectionIndex: _sectionIndex, sectionTitle: _sectionTitle, ...rest } = motion;
        return rest as Motion;
      }
      return motion.sectionIndex != null && motion.sectionIndex >= index + removeCount
        ? { ...motion, sectionIndex: motion.sectionIndex - removeCount }
        : motion;
    });
    const motionsChanged =
      cleanedMotions.length !== motions.length ||
      cleanedMotions.some((m, i) => m !== motions[i]);
    if (motionsChanged) await saveMinuteMotions(cleanedMotions);

    if (sectionEditIndex === index) {
      setSectionEditIndex(null);
      setSectionDraft(null);
    }
  };

  const agendaItems: AgendaItemEntry[] = agendaEdit ?? [];
  const writeAgendaItems = (next: AgendaItemEntry[]) => setAgendaEdit(next);
  const updateAgendaItem = (index: number, value: string) => {
    const next = agendaItems.slice();
    if (!next[index]) return;
    next[index] = { ...next[index], title: value };
    writeAgendaItems(next);
  };
  const addAgendaItem = (afterIndex?: number, depth?: 0 | 1) => {
    const next = agendaItems.slice();
    const insertAt = afterIndex == null ? next.length : afterIndex + 1;
    // New row inherits the depth of the row it's spawned from when not
    // explicitly told otherwise — Enter on a sub-item makes another sub-item.
    const inferredDepth: 0 | 1 = depth ?? (afterIndex != null ? next[afterIndex]?.depth ?? 0 : 0);
    // A child is only legal if a root precedes it; otherwise demote.
    const safeDepth: 0 | 1 = inferredDepth === 1 && next.slice(0, insertAt).some((item) => item.depth === 0) ? 1 : 0;
    next.splice(insertAt, 0, { title: "", depth: safeDepth });
    writeAgendaItems(next);
    setNewAgendaIndices((prev) => {
      const out = new Set<number>();
      for (const i of prev) out.add(i >= insertAt ? i + 1 : i);
      out.add(insertAt);
      return out;
    });
    pendingFocusIndex.current = insertAt;
  };
  const startFreshAgendaSection = () => {
    pendingFocusIndex.current = 0;
    setNewAgendaIndices(new Set([0]));
    setAgendaEdit([{ title: "", depth: 0 }]);
  };
  const removeAgendaItem = (index: number) => {
    const next = agendaItems.slice();
    const target = next[index];
    if (!target) return;
    // Removing a root drops its trailing children too — children without a
    // parent would otherwise re-promote on save and silently change order.
    let removedCount = 1;
    if (target.depth === 0) {
      while (next[index + removedCount]?.depth === 1) removedCount += 1;
    }
    next.splice(index, removedCount);
    writeAgendaItems(next);
    setNewAgendaIndices((prev) => {
      const out = new Set<number>();
      const removeRange = new Set<number>();
      for (let i = index; i < index + removedCount; i += 1) removeRange.add(i);
      for (const i of prev) {
        if (removeRange.has(i)) continue;
        out.add(i > index ? i - removedCount : i);
      }
      return out;
    });
  };
  const indentAgendaItem = (index: number) => {
    const item = agendaItems[index];
    if (!item || item.depth === 1) return;
    // Need a root above to attach to.
    const hasRootAbove = agendaItems.slice(0, index).some((entry) => entry.depth === 0);
    if (!hasRootAbove) return;
    const next = agendaItems.slice();
    next[index] = { ...item, depth: 1 };
    writeAgendaItems(next);
    pendingFocusIndex.current = index;
  };
  const outdentAgendaItem = (index: number) => {
    const item = agendaItems[index];
    if (!item || item.depth === 0) return;
    const next = agendaItems.slice();
    next[index] = { ...item, depth: 0 };
    writeAgendaItems(next);
    pendingFocusIndex.current = index;
  };
  const groupSizeAt = (index: number, list: AgendaItemEntry[]) => {
    // Roots travel with their immediate children when reordered.
    if (!list[index]) return 0;
    if (list[index].depth === 1) return 1;
    let size = 1;
    while (list[index + size]?.depth === 1) size += 1;
    return size;
  };
  /** Walk backwards from a child row to find its owning root. Returns -1 if
   * the index isn't a child or no root precedes it. */
  const findParentRootIndex = (index: number, list: AgendaItemEntry[]) => {
    if (list[index]?.depth !== 1) return -1;
    let parent = index - 1;
    while (parent >= 0 && list[parent].depth === 1) parent -= 1;
    return parent;
  };
  const moveAgendaItem = (index: number, direction: -1 | 1) => {
    const item = agendaItems[index];
    if (!item) return;
    const next = agendaItems.slice();
    if (item.depth === 0) {
      const groupSize = groupSizeAt(index, next);
      if (direction === -1) {
        // Find previous root; swap groups.
        let prev = index - 1;
        while (prev >= 0 && next[prev].depth === 1) prev -= 1;
        if (prev < 0) return;
        const ourGroup = next.splice(index, groupSize);
        next.splice(prev, 0, ...ourGroup);
        pendingFocusIndex.current = prev;
      } else {
        const after = index + groupSize;
        if (after >= next.length) return;
        const nextGroupSize = groupSizeAt(after, next);
        const otherGroup = next.splice(after, nextGroupSize);
        next.splice(index, 0, ...otherGroup);
        pendingFocusIndex.current = index + nextGroupSize;
      }
    } else {
      // Child reorders within its parent's group only — won't escape upward.
      const target = index + direction;
      if (target < 0 || target >= next.length) return;
      if (next[target].depth !== 1) return;
      [next[index], next[target]] = [next[target], next[index]];
      pendingFocusIndex.current = target;
    }
    writeAgendaItems(next);
  };

  // Reordering an imported agenda one step at a time took dozens of clicks:
  // move a top-level item (with its sub-items) straight to the top or bottom.
  const moveAgendaItemToEdge = (index: number, edge: "top" | "bottom") => {
    const item = agendaItems[index];
    if (!item || item.depth !== 0) return;
    const next = agendaItems.slice();
    const group = next.splice(index, groupSizeAt(index, agendaItems));
    if (edge === "top") {
      next.splice(0, 0, ...group);
      pendingFocusIndex.current = 0;
    } else {
      next.push(...group);
      pendingFocusIndex.current = next.length - group.length;
    }
    writeAgendaItems(next);
  };

  // Drag-to-reorder for agenda items. Roots reorder among other roots (their
  // children travel along via groupSizeAt). Children reorder only within their
  // own parent's group — they can't escape upward or jump into a sibling
  // group via drag (Tab/Shift-Tab is still the way to change depth).
  const agendaDragSourceRef = useRef(false);
  const [agendaDragIndex, setAgendaDragIndex] = useState<number | null>(null);
  const [agendaDropIndex, setAgendaDropIndex] = useState<number | null>(null);

  const reorderAgendaRoot = (fromIndex: number, toIndex: number) => {
    const list = agendaItems;
    if (!list[fromIndex] || list[fromIndex].depth !== 0) return;
    const groupSize = groupSizeAt(fromIndex, list);
    // No-op when dropping back into the same slot or onto the slot right after
    // (which is the same position once the source is removed).
    if (toIndex === fromIndex || toIndex === fromIndex + groupSize) return;
    const next = list.slice();
    const removed = next.splice(fromIndex, groupSize);
    let insertAt = toIndex;
    if (toIndex > fromIndex) insertAt -= groupSize;
    next.splice(Math.max(0, Math.min(insertAt, next.length)), 0, ...removed);
    pendingFocusIndex.current = Math.min(insertAt, next.length - 1);
    writeAgendaItems(next);
  };

  const reorderAgendaChild = (fromIndex: number, toIndex: number) => {
    const list = agendaItems;
    if (!list[fromIndex] || list[fromIndex].depth !== 1) return;
    const parent = findParentRootIndex(fromIndex, list);
    if (parent < 0) return;
    // Valid drop slots span from just after the parent (parent + 1) through
    // just after the last child (parent + groupSize). Anything outside that
    // range would migrate the child into another group, which drag mustn't do.
    const parentGroupSize = groupSizeAt(parent, list);
    const minDrop = parent + 1;
    const maxDrop = parent + parentGroupSize;
    if (toIndex < minDrop || toIndex > maxDrop) return;
    if (toIndex === fromIndex || toIndex === fromIndex + 1) return;
    const next = list.slice();
    const [removed] = next.splice(fromIndex, 1);
    let insertAt = toIndex;
    if (toIndex > fromIndex) insertAt -= 1;
    next.splice(insertAt, 0, removed);
    pendingFocusIndex.current = insertAt;
    writeAgendaItems(next);
  };

  const onAgendaDragStart = (index: number) => (event: ReactDragEvent) => {
    // Only the grip mousedown sets the source flag — clicking inside the input
    // shouldn't trigger a drag, even though the row is `draggable`.
    const depth = agendaItems[index]?.depth;
    if (!agendaDragSourceRef.current || (depth !== 0 && depth !== 1)) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", String(index));
    setAgendaDragIndex(index);
  };

  const onAgendaDragOver = (rowIndex: number) => (event: ReactDragEvent) => {
    if (agendaDragIndex === null) return;
    // Always preventDefault while a drag is active so the browser doesn't
    // flash the "not allowed" cursor whenever we cross a row we can't drop
    // onto. Whether the row is actually a valid drop is decided below by
    // looking at whether we set agendaDropIndex.
    event.preventDefault();

    const sourceDepth = agendaItems[agendaDragIndex]?.depth;
    const rowDepth = agendaItems[rowIndex]?.depth;
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const isTopHalf = event.clientY < rect.top + rect.height / 2;

    if (sourceDepth === 0) {
      // Roots ride with their whole group. When the pointer is over a child
      // row, treat it as "near that child's parent" so the drop indicator
      // still resolves to a sensible slot instead of feeling broken.
      let targetRoot = rowIndex;
      let landAfter = !isTopHalf;
      if (rowDepth === 1) {
        const parent = findParentRootIndex(rowIndex, agendaItems);
        if (parent < 0) return;
        targetRoot = parent;
        landAfter = true; // children inherit a single "after this group" slot
      }
      const targetGroupSize = groupSizeAt(targetRoot, agendaItems);
      const dropIndex = landAfter ? targetRoot + targetGroupSize : targetRoot;
      const sourceGroup = groupSizeAt(agendaDragIndex, agendaItems);
      if (dropIndex === agendaDragIndex || dropIndex === agendaDragIndex + sourceGroup) {
        if (agendaDropIndex !== null) setAgendaDropIndex(null);
        return;
      }
      if (agendaDropIndex !== dropIndex) setAgendaDropIndex(dropIndex);
      return;
    }

    if (sourceDepth === 1) {
      const sourceParent = findParentRootIndex(agendaDragIndex, agendaItems);
      if (sourceParent < 0) return;
      // Hovering the child's own parent row → drop at the top of the group.
      // Any other root is ignored (leaves the last valid drop slot in place).
      if (rowDepth === 0) {
        if (rowIndex !== sourceParent) return;
        const dropIndex = sourceParent + 1;
        if (dropIndex === agendaDragIndex || dropIndex === agendaDragIndex + 1) {
          if (agendaDropIndex !== null) setAgendaDropIndex(null);
          return;
        }
        if (agendaDropIndex !== dropIndex) setAgendaDropIndex(dropIndex);
        return;
      }
      if (rowDepth === 1) {
        const targetParent = findParentRootIndex(rowIndex, agendaItems);
        if (sourceParent !== targetParent) return;
        const dropIndex = isTopHalf ? rowIndex : rowIndex + 1;
        if (dropIndex === agendaDragIndex || dropIndex === agendaDragIndex + 1) {
          if (agendaDropIndex !== null) setAgendaDropIndex(null);
          return;
        }
        if (agendaDropIndex !== dropIndex) setAgendaDropIndex(dropIndex);
      }
    }
  };

  const onAgendaDrop = (event: ReactDragEvent) => {
    event.preventDefault();
    const from = agendaDragIndex;
    const to = agendaDropIndex;
    setAgendaDragIndex(null);
    setAgendaDropIndex(null);
    agendaDragSourceRef.current = false;
    if (from === null || to === null) return;
    const depth = agendaItems[from]?.depth;
    if (depth === 0) reorderAgendaRoot(from, to);
    else if (depth === 1) reorderAgendaChild(from, to);
  };

  const onAgendaDragEnd = () => {
    setAgendaDragIndex(null);
    setAgendaDropIndex(null);
    agendaDragSourceRef.current = false;
  };

  // Per-row overflow menu — replaces the inline outdent/indent/remove buttons
  // with a single "More" button that opens a menu with Move up / Move down /
  // Indent or Outdent / Remove. Keeps the row chrome quiet.
  const [agendaItemMenu, setAgendaItemMenu] = useState<
    { index: number; top: number; left: number } | null
  >(null);
  const agendaItemMenuRef = useRef<HTMLDivElement | null>(null);

  const closeAgendaItemMenu = () => setAgendaItemMenu(null);

  useEffect(() => {
    if (!agendaItemMenu) return;
    const onDown = (event: MouseEvent) => {
      if (agendaItemMenuRef.current?.contains(event.target as Node)) return;
      closeAgendaItemMenu();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeAgendaItemMenu();
    };
    const close = () => closeAgendaItemMenu();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [agendaItemMenu]);

  const canMoveAgendaUp = (index: number) => {
    const item = agendaItems[index];
    if (!item) return false;
    if (item.depth === 0) {
      let prev = index - 1;
      while (prev >= 0 && agendaItems[prev].depth === 1) prev -= 1;
      return prev >= 0;
    }
    return index > 0 && agendaItems[index - 1]?.depth === 1;
  };

  const canMoveAgendaDown = (index: number) => {
    const item = agendaItems[index];
    if (!item) return false;
    if (item.depth === 0) {
      const groupSize = groupSizeAt(index, agendaItems);
      return index + groupSize < agendaItems.length;
    }
    return index + 1 < agendaItems.length && agendaItems[index + 1]?.depth === 1;
  };

  const openAgendaItemMenu = (index: number, anchor: HTMLElement) => {
    const rect = anchor.getBoundingClientRect();
    const gap = 4;
    const menuWidth = 200;
    const margin = 8;
    let left = rect.right - menuWidth;
    if (left < margin) left = margin;
    if (left + menuWidth > window.innerWidth - margin) {
      left = window.innerWidth - menuWidth - margin;
    }
    // Open upwards when the menu would run past the bottom of the window
    // (items near the end of a long agenda left it unreachable).
    const estimatedHeight = 300;
    let top = rect.bottom + gap;
    if (top + estimatedHeight > window.innerHeight - margin) {
      top = Math.max(margin, rect.top - gap - estimatedHeight);
    }
    setAgendaItemMenu({ index, top, left });
  };

  // F22: open the sections that carry substance (discussion, decisions,
  // actions), not just the first two (usually 'Call to order' boilerplate).
  const [openSectionIndexes, setOpenSectionIndexes] = useState<Set<number>>(() => {
    const substantive = ((minutes?.sections ?? []) as any[])
      .map((section, index) => ({ index, weight: String(section?.discussion ?? '').trim().length + 80 * ((section?.decisions ?? []).length + (section?.actionItems ?? []).length) }))
      .filter((row) => row.weight > 120)
      .slice(0, 4)
      .map((row) => row.index);
    return new Set(substantive.length ? substantive : [0, 1]);
  });
  const sourceDumpSectionIndexes = useMemo(() => new Set<number>(sections.flatMap((section: any, index: number) =>
    sectionEditIndex !== index && unchangedSourceDumpSection(section, minutes?.sourceMeetingRecord) ? [index] : [])), [sections, minutes?.sourceMeetingRecord, sectionEditIndex]);
  const visibleAgendaTree = useMemo(() => agendaTree.filter(entry => {
    const index = minuteSectionIndexForAgendaEntry(entry, sections);
    return index === null || !sourceDumpSectionIndexes.has(index);
  }), [agendaTree, sections, sourceDumpSectionIndexes]);
  // Handle to the section-scoped MotionEditor so saveSectionEdit can flush any
  // in-progress motion draft before persisting the section itself. Without
  // this, hitting "Save section" while typing a new motion would silently
  // discard the draft.
  const sectionMotionEditorRef = useRef<MotionEditorHandle | null>(null);
  const [hasPendingSectionMotion, setHasPendingSectionMotion] = useState(false);
  const motionPeople = useMemo(() => personLinkCandidates(members, directors), [members, directors]);
  const assigneeOptions = useMemo(
    () => Array.from(new Set(motionPeople.map((p) => p.name))).filter(Boolean).sort(),
    [motionPeople],
  );
  const motionMatchesBySection = useMemo(
    () => sections.map((section: any, index: number) => relatedMotionsForSection(section, index, motions)),
    [sections, motions],
  );
  // Merged section list: when the agenda is mid-edit, this reorders existing
  // sections to follow agendaEdit's positions and inserts placeholder rows for
  // not-yet-saved titles where they will land on save. When the agenda isn't
  // being edited, this is just `sections` with computed labels. Labels follow
  // the "1.", "1a.", "2." pattern based on depth in the merged sequence.
  type MergedRow =
    | { kind: "section"; section: any; sectionIndex: number; depth: 0 | 1; label: string }
    | { kind: "preview"; title: string; depth: 0 | 1; label: string };
  const mergedSectionRows = useMemo<MergedRow[]>(() => {
    const computeLabel = (rootCount: number, childCount: number) =>
      agendaSequenceLabel(rootCount, childCount, agendaNumberingMode);

    if (agendaEdit === null) {
      const rows: MergedRow[] = [];
      let rootCount = 0;
      let childCount = 0;
      sections.forEach((section: any, index: number) => {
        const depth: 0 | 1 = section?.depth === 1 ? 1 : 0;
        if (depth === 0 || rootCount === 0) {
          rootCount += 1;
          childCount = 0;
        } else {
          childCount += 1;
        }
        rows.push({
          kind: "section",
          section,
          sectionIndex: index,
          depth,
          label: computeLabel(rootCount, childCount),
        });
      });
      return rows;
    }

    // Agenda-edit mode: walk agendaEdit in order, matching titles to existing
    // sections so reordering shows immediately; insert previews for titles
    // that don't have a section yet. Append unused sections (orphans, plus
    // any that will be deleted on save) at the end.
    const sectionByTitle = new Map<string, number>();
    sections.forEach((section: any, i: number) => {
      const key = String(section?.title ?? "").trim().toLowerCase();
      if (key && !sectionByTitle.has(key)) sectionByTitle.set(key, i);
    });
    const usedSectionIndexes = new Set<number>();
    const rows: MergedRow[] = [];
    let rootCount = 0;
    let childCount = 0;
    let hasRoot = false;
    for (const entry of agendaEdit) {
      const title = entry.title.trim();
      if (!title) continue;
      const depth: 0 | 1 = entry.depth === 1 && hasRoot ? 1 : 0;
      if (depth === 0) {
        rootCount += 1;
        childCount = 0;
        hasRoot = true;
      } else {
        childCount += 1;
      }
      const label = computeLabel(rootCount, childCount);
      const matchIndex = sectionByTitle.get(title.toLowerCase());
      if (matchIndex != null && !usedSectionIndexes.has(matchIndex)) {
        usedSectionIndexes.add(matchIndex);
        rows.push({
          kind: "section",
          section: sections[matchIndex],
          sectionIndex: matchIndex,
          depth,
          label,
        });
      } else {
        rows.push({ kind: "preview", title, depth, label });
      }
    }
    sections.forEach((section: any, index: number) => {
      if (usedSectionIndexes.has(index)) return;
      const depth: 0 | 1 = section?.depth === 1 ? 1 : 0;
      if (depth === 0 || rootCount === 0) {
        rootCount += 1;
        childCount = 0;
      } else {
        childCount += 1;
      }
      rows.push({
        kind: "section",
        section,
        sectionIndex: index,
        depth,
        label: computeLabel(rootCount, childCount),
      });
    });
    return rows;
  }, [agendaEdit, agendaNumberingMode, sections]);
  // Hide children whose parent is collapsed, so the parent's `<details>`
  // disclosure also gates its sub-items — matches outline-tree intuition.
  // Previews (in-flight agenda additions) are always shown since they have no
  // saved open state to consult.
  const hiddenRowIndexes = useMemo(() => {
    const hidden = new Set<number>();
    mergedSectionRows.forEach((row, index) => { if (row.kind === "section" && sourceDumpSectionIndexes.has(row.sectionIndex)) hidden.add(index); });
    for (let i = 0; i < mergedSectionRows.length; i += 1) {
      const row = mergedSectionRows[i];
      if (row.depth !== 0) continue;
      const isOpen = row.kind === "section" ? openSectionIndexes.has(row.sectionIndex) : true;
      if (isOpen) continue;
      for (let j = i + 1; j < mergedSectionRows.length && mergedSectionRows[j].depth === 1; j += 1) {
        hidden.add(j);
      }
    }
    return hidden;
  }, [mergedSectionRows, openSectionIndexes, sourceDumpSectionIndexes]);
  // Root groups for drag-to-reorder: each entry holds the section indices that
  // belong to one root (the root itself plus any depth-1 children that follow
  // it). A leading depth-1 section (which shouldn't normally exist) gets its
  // own group so we never lose track of it.
  const rootGroups = useMemo(() => {
    const groups: number[][] = [];
    sections.forEach((section: any, index: number) => {
      const depth = section?.depth === 1 ? 1 : 0;
      if (depth === 1 && groups.length > 0) {
        groups[groups.length - 1].push(index);
      } else {
        groups.push([index]);
      }
    });
    return groups;
  }, [sections]);
  const rootIndexBySectionIndex = useMemo(() => {
    const map = new Map<number, number>();
    rootGroups.forEach((group, rootIdx) => {
      // Only the first index of a group is a "root" for drag/menu purposes.
      map.set(group[0], rootIdx);
    });
    return map;
  }, [rootGroups]);
  const reorderRoots = async (fromRootIndex: number, toRootIndex: number) => {
    if (!allowed("minutes:write", "agendas:write")) return;
    // toRootIndex is a "drop slot" — drop above index N means insert before
    // the group currently at N. Dropping at fromRootIndex (above self) or
    // fromRootIndex+1 (immediately below self) is a no-op.
    if (toRootIndex === fromRootIndex || toRootIndex === fromRootIndex + 1) return;
    if (fromRootIndex < 0 || fromRootIndex >= rootGroups.length) return;
    if (toRootIndex < 0 || toRootIndex > rootGroups.length) return;
    const remaining = rootGroups.filter((_, i) => i !== fromRootIndex);
    // Splicing into `remaining` shifts the target down by one if we removed
    // a group that came before it.
    const adjustedTo = fromRootIndex < toRootIndex ? toRootIndex - 1 : toRootIndex;
    remaining.splice(adjustedTo, 0, rootGroups[fromRootIndex]);
    const finalOldIndexes = remaining.flat();
    const newSections = finalOldIndexes.map((oldIdx) => sections[oldIdx]);
    const { motions: remappedMotions, changed: motionsChanged } =
      remapMotionsByIndexOrder(motions, finalOldIndexes);
    await saveMinuteSections(newSections);
    if (motionsChanged) await saveMinuteMotions(remappedMotions);
  };
  const moveRootUp = (rootIndex: number) => {
    if (rootIndex <= 0) return;
    void reorderRoots(rootIndex, rootIndex - 1);
  };
  const moveRootDown = (rootIndex: number) => {
    if (rootIndex >= rootGroups.length - 1) return;
    void reorderRoots(rootIndex, rootIndex + 2);
  };
  // Reorder a child within its parent's group only — children can't escape
  // their parent here. Same motion-remap logic as reorderRoots.
  const moveChild = async (childSectionIndex: number, direction: -1 | 1) => {
    if (!allowed("minutes:write", "agendas:write")) return;
    const groupIdx = rootGroups.findIndex((group) => group.includes(childSectionIndex));
    if (groupIdx < 0) return;
    const group = rootGroups[groupIdx];
    const position = group.indexOf(childSectionIndex);
    // Position 0 is the root; children occupy 1..length-1.
    if (position <= 0) return;
    const target = position + direction;
    if (target <= 0 || target >= group.length) return;
    const newGroup = group.slice();
    [newGroup[position], newGroup[target]] = [newGroup[target], newGroup[position]];
    const newRootGroups = rootGroups.map((g, i) => (i === groupIdx ? newGroup : g));
    const finalOldIndexes = newRootGroups.flat();
    const newSections = finalOldIndexes.map((oldIdx) => sections[oldIdx]);
    const { motions: remappedMotions, changed: motionsChanged } =
      remapMotionsByIndexOrder(motions, finalOldIndexes);
    await saveMinuteSections(newSections);
    if (motionsChanged) await saveMinuteMotions(remappedMotions);
  };
  // Single source for the "delete this section" interaction — empty sections
  // remove silently, populated ones go through the confirm modal first.
  const confirmAndRemoveSection = async (index: number) => {
    if (!allowed("minutes:write", "agendas:write")) return;
    const section = sections[index];
    if (!section) return;
    // When the user is mid-edit on this section, evaluate the in-progress
    // draft instead of the persisted section — otherwise unsaved notes,
    // decisions, or task changes would be silently discarded.
    const isEditingThis = sectionEditIndex === index && !!sectionDraft;
    const sectionContentEmpty = (candidate: any, candidateIndex: number) =>
      !candidate?.discussion &&
      !candidate?.motionText &&
      !candidate?.presenter &&
      !(candidate?.decisions ?? []).length &&
      !(candidate?.actionItems ?? []).length &&
      !(candidate?.linkedTaskIds ?? []).length &&
      !(motionMatchesBySection[candidateIndex]?.length);
    // Removing a root cascades to its trailing sub-sections (see removeSection),
    // so their content must count toward "is anything being lost?" too.
    const childIndexes: number[] = [];
    if ((section?.depth ?? 0) === 0) {
      for (let i = index + 1; (sections[i]?.depth ?? 0) === 1; i += 1) childIndexes.push(i);
    }
    const childrenWithContent = childIndexes.filter((i) => !sectionContentEmpty(sections[i], i));
    const sectionEmpty = sectionContentEmpty(section, index) && childrenWithContent.length === 0;
    const draftEmpty = !isEditingThis || (
      !sectionDraft?.discussion &&
      !sectionDraft?.presenter &&
      !(sectionDraft?.decisions ?? []).filter((line) => line.trim()).length &&
      !(sectionDraft?.actionItems ?? []).filter((item) => item.text.trim()).length &&
      !(sectionDraft?.linkedTaskIds ?? []).length &&
      Object.keys(sectionDraft?.taskUpdates ?? {}).length === 0
    );
    if (sectionEmpty && draftEmpty) {
      void removeSection(index);
      return;
    }
    // Compare against what is stored: an unchanged open editor is not "unsaved".
    const liveDiscussion = isEditingThis ? (sectionDiscussionRef.current?.getMarkdown() ?? sectionDraft?.discussion ?? "") : "";
    const hasUnsavedDraftChanges = isEditingThis && !draftEmpty && (
      String(sectionDraft?.title ?? "").trim() !== String(section.title ?? "").trim()
      || String(sectionDraft?.presenter ?? "").trim() !== String(section.presenter ?? "").trim()
      || String(liveDiscussion).trim() !== String(section.discussion ?? "").trim()
      || JSON.stringify((sectionDraft?.decisions ?? []).map((line) => line.trim()).filter(Boolean)) !== JSON.stringify(section.decisions ?? [])
      || JSON.stringify(sectionDraft?.linkedTaskIds ?? []) !== JSON.stringify(section.linkedTaskIds ?? [])
      || Object.keys(sectionDraft?.taskUpdates ?? {}).length > 0
    );
    const titleForPrompt = (isEditingThis ? sectionDraft?.title : section.title) || "Untitled section";
    const childWarning = childIndexes.length
      ? ` Its ${childIndexes.length} sub-item${childIndexes.length === 1 ? "" : "s"} will be removed too${childrenWithContent.length ? ", including recorded content" : ""}.`
      : "";
    const motionCount = [index, ...childIndexes].reduce((sum, i) => sum + (motionMatchesBySection[i]?.length ?? 0), 0);
    const motionNote = motionCount ? ` ${motionCount} motion${motionCount === 1 ? "" : "s"} on it stay${motionCount === 1 ? "s" : ""} in the minutes, no longer assigned to an agenda item.` : "";
    const ok = await confirm({
      title: `Delete "${titleForPrompt}"?`,
      message: hasUnsavedDraftChanges
        ? `This section has unsaved changes. Removing it will discard those edits along with any existing notes, decisions, and action items.${childWarning}${motionNote}`
        : `Notes, decisions, and action items in this section will be removed.${childWarning}${motionNote}`,
      confirmLabel: "Delete section",
      tone: "danger",
    });
    if (!ok) return;
    void removeSection(index);
  };
  const closeSectionContextMenu = () => setSectionContextMenu(null);
  // Dismiss the section context menu on outside click or Escape.
  useEffect(() => {
    if (!sectionContextMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (sectionContextMenuRef.current?.contains(event.target as Node)) return;
      closeSectionContextMenu();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeSectionContextMenu();
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [sectionContextMenu]);
  const agendaPreviewRemovals = useMemo(() => {
    if (agendaEdit === null) return new Set<number>();
    const upcoming = new Set<string>(
      agendaEdit
        .map((entry) => entry.title.trim().toLowerCase())
        .filter(Boolean),
    );
    const removals = new Set<number>();
    sections.forEach((section: any, index: number) => {
      const title = String(section?.title ?? "").trim().toLowerCase();
      if (!title) return;
      if (upcoming.has(title)) return;
      if (sectionHasDetails(section)) return;
      removals.add(index);
    });
    return removals;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agendaEdit, sections]);
  const agendaActionItems = useMemo(
    () => sections.flatMap((section: any, sectionIndex: number) =>
      (section.actionItems ?? [])
        // Map first so actionIndex stays the original index in section.actionItems
        // — we need that for write-backs (toggling done) regardless of what the
        // empty-text filter drops from the visible list.
        .map((item: any, actionIndex: number) => ({
          ...item,
          sectionIndex,
          actionIndex,
          sectionTitle: section.title || `Agenda item ${sectionIndex + 1}`,
        }))
        .filter((item: any) => String(item?.text ?? "").trim()),
    ),
    [sections],
  );

  const toggleActionItemDone = (sectionIndex: number, actionIndex: number) => {
    if (!allowed("minutes:write", "agendas:write")) return;
    const next = sections.map((section: any, idx: number) => {
      if (idx !== sectionIndex) return section;
      const items = (section.actionItems ?? []).map((item: any, aIdx: number) =>
        aIdx === actionIndex ? { ...item, done: !item.done } : item,
      );
      return { ...section, actionItems: items };
    });
    void saveMinuteSections(next);
  };

  const startSectionEdit = (index: number) => {
    if (!allowed("minutes:write", "agendas:write") || sectionForm.controller.dirty()) return;
    const section = sections[index] ?? {};
    sectionEditBaseline.current = meetingExpectedFields(minutes ?? {}, ["sections"]);
    sectionAgendaBaseline.current = meetingAgendaSnapshot(props.agendaRecord);
    setSectionEditIndex(index);
    setSectionEditorTab("notes");
    sectionForm.controller.begin({
      title: section.title ?? "",
      type: section.type ?? "discussion",
      presenter: section.presenter ?? "",
      discussion: section.discussion ?? "",
      decisions: Array.isArray(section.decisions) ? section.decisions : [],
      actionItems: normalizeActionDrafts(section.actionItems ?? []),
      linkedTaskIds: Array.isArray(section.linkedTaskIds) ? section.linkedTaskIds : [],
      taskUpdates: {},
      publicVisible: section.publicVisible !== false,
    }, { index, expected: sectionEditBaseline.current, agenda: sectionAgendaBaseline.current });
  };

  const saveSectionEdit = async () => {
    if (!allowed("minutes:write", "agendas:write") || (!!sectionDraft && Object.keys(sectionDraft.taskUpdates).length > 0 && !allowed("tasks:write"))) return;
    if (sectionEditIndex == null || !sectionDraft || savingSection) return;
    setSavingSection(true);
    try {
      // Read the editor's current markdown directly — Milkdown's onChange flows
      // through React state, and a fast Save click can land before that
      // re-render has flushed.
      const latestDiscussion =
        sectionDiscussionRef.current?.getMarkdown() ?? sectionDraft.discussion;
      const current = sectionForm.controller.getSnapshot();
      if (!current) return;
      if (latestDiscussion !== current.value.discussion) sectionForm.controller.change({ ...current.value, discussion: latestDiscussion });
      const submitted = sectionForm.controller.capture();
      if (!submitted) return;
      // Capture the section/session before awaiting any nested motion save.
      // Cancelling A and opening B must never retarget this save to B's draft.
      await sectionMotionEditorRef.current?.commitDraft();
      if (!sectionForm.controller.isCurrent(submitted)) return;
      const savedDraft = submitted.payload.value;
      const submittedIndex = submitted.payload.baseline.index;
      const originalSections = Array.isArray(submitted.payload.baseline.expected.sections) ? submitted.payload.baseline.expected.sections : [];
      const existing = originalSections[submittedIndex] ?? {};
      const next = [...originalSections];
      // Build the section explicitly rather than spreading `existing`, but preserve
      // the stored fields this editor doesn't manage. The agenda sync writes
      // motionText/motionTemplateId/motionId onto the section
      // (shared/functions/agendas.ts) and the `update` validator DOES accept them
      // (convex/minutes.ts `minuteSection`, added precisely so stored sections
      // round-trip). Dropping them here silently wiped the section↔motion linkage
      // and the `hasStartedMinutesDraft` motionText signal on every section save.
      // depth/reportSubmitted are likewise preserved.
      next[submittedIndex] = {
        title: savedDraft.title.trim() || existing.title || "Untitled section",
        type: savedDraft.type.trim() || undefined,
        presenter: cleanOptional(savedDraft.presenter),
        discussion: cleanOptional(latestDiscussion),
        reportSubmitted: existing.reportSubmitted,
        depth: existing.depth,
        motionText: existing.motionText,
        motionTemplateId: existing.motionTemplateId,
        motionId: existing.motionId,
        sourceReference: existing.sourceReference,
        sourceReviewStatus: existing.sourceReviewStatus,
        sourceKind: existing.sourceKind,
        sourceEvidence: existing.sourceEvidence,
        agendaItemId: existing.agendaItemId,
        decisions: savedDraft.decisions.map((d) => d.trim()).filter(Boolean),
        // Action items are edited in the Action items card (status, assignee,
        // task link); the section editor keeps them exactly as stored so A12
        // status, person links and task ids are never stripped.
        actionItems: Array.isArray(existing.actionItems) ? existing.actionItems : [],
        sourceTitle: existing.sourceTitle,
        linkedTaskIds: savedDraft.linkedTaskIds.length ? savedDraft.linkedTaskIds : undefined,
        publicVisible: savedDraft.publicVisible ? undefined : false,
      };
      const saved = await saveMinuteSections(next, submitted.payload.baseline.expected, submitted.payload.baseline.agenda);
      sectionEditBaseline.current = meetingExpectedFields({ sections: saved?.sections ?? next }, ["sections"]);
      sectionAgendaBaseline.current = meetingAgendaSnapshot(saved?.agenda);
      const acceptedBaseline = { index: submittedIndex, expected: sectionEditBaseline.current, agenda: sectionAgendaBaseline.current };
      if (!sectionForm.controller.checkpoint(submitted, acceptedBaseline)) return;
      for (const [taskId, patch] of Object.entries(savedDraft.taskUpdates)) {
        if (!sectionForm.controller.isCurrent(submitted)) return;
        const cleanPatch: { status?: string; completionNote?: string } = {};
        if (patch.status) cleanPatch.status = patch.status;
        if (patch.completionNote !== undefined) cleanPatch.completionNote = patch.completionNote;
        if (Object.keys(cleanPatch).length) {
          await applyTaskUpdate(taskId, cleanPatch);
        }
      }
      if (sectionForm.controller.complete(submitted, acceptedBaseline)) setSectionEditIndex(null);
    } catch (error) {
      toast.error("Could not save the section", error instanceof Error ? error.message : String(error));
    } finally {
      setSavingSection(false);
    }
  };

  const cancelSectionEdit = () => {
    setSectionEditIndex(null);
    setSectionDraft(null);
  };

  // Escape in the inline title editor used to drop every unsaved change in the
  // section without a word (MA-4). Close straight away only when nothing
  // changed; otherwise ask first, naming the section.
  const sectionDraftIsDirty = () => {
    if (sectionEditIndex == null || !sectionDraft) return false;
    const section = sections[sectionEditIndex] ?? {};
    const discussion = sectionDiscussionRef.current?.getMarkdown() ?? sectionDraft.discussion;
    const same = (a: unknown, b: unknown) => String(a ?? "").trim() === String(b ?? "").trim();
    return !same(sectionDraft.title, section.title)
      || !same(sectionDraft.type, section.type ?? "discussion")
      || !same(sectionDraft.presenter, section.presenter)
      || !same(discussion, section.discussion)
      || JSON.stringify(sectionDraft.decisions.map((d) => d.trim()).filter(Boolean)) !== JSON.stringify((Array.isArray(section.decisions) ? section.decisions : []).map((d: string) => String(d).trim()).filter(Boolean))
      || JSON.stringify(sectionDraft.linkedTaskIds) !== JSON.stringify(Array.isArray(section.linkedTaskIds) ? section.linkedTaskIds : [])
      || Object.keys(sectionDraft.taskUpdates).length > 0
      || sectionDraft.publicVisible !== (section.publicVisible !== false)
      || hasPendingSectionMotion;
  };
  const requestCancelSectionEdit = async () => {
    if (!sectionDraftIsDirty()) {
      cancelSectionEdit();
      return;
    }
    const title = (sections[sectionEditIndex ?? -1]?.title || sectionDraft?.title || "this section").trim();
    const ok = await confirm({
      title: "Discard changes to this section?",
      message: `Your unsaved edits to “${title}” will be lost.`,
      confirmLabel: "Discard changes",
      cancelLabel: "Keep editing",
      tone: "danger",
    });
    if (ok) cancelSectionEdit();
    else sectionTitleRef.current?.focus();
  };

  // Belt-and-suspenders: even though MotionEditor fires onPendingDraftChange
  // on unmount, clear the flag here too so the button label resets the moment
  // the section editor closes for any reason.
  useEffect(() => {
    if (sectionEditIndex == null) setHasPendingSectionMotion(false);
  }, [sectionEditIndex]);

  const assignMotionToSection = async (motionIndex: number, targetIndexValue: string) => {
    if (!allowed("minutes:write")) return;
    const existingMotion = motions[motionIndex];
    const existingIndex = assignedSectionIndexForMotion(existingMotion, sections);
    if (targetIndexValue === "") {
      if (existingIndex != null) {
        const ok = await confirm({
          title: "Unassign motion?",
          message: "This removes the agenda link from the motion. The motion itself will stay in the minutes.",
          confirmLabel: "Unassign",
          tone: "warn",
        });
        if (!ok) return;
      }
      const next = motions.map((motion, index) => {
        if (index !== motionIndex) return motion;
        const { sectionIndex: _sectionIndex, sectionTitle: _sectionTitle, ...rest } = motion;
        return rest;
      });
      await saveMinuteMotions(next);
      return;
    }
    const targetIndex = Number(targetIndexValue);
    if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= sections.length) return;
    if (existingIndex != null && existingIndex !== targetIndex) {
      const currentTitle = sections[existingIndex]?.title || "the current agenda item";
      const targetTitle = sections[targetIndex]?.title || "the new agenda item";
      const ok = await confirm({
        title: "Reassign motion?",
        message: `Move this motion from "${currentTitle}" to "${targetTitle}"? A motion can only belong to one agenda item.`,
        confirmLabel: "Reassign",
        tone: "warn",
      });
      if (!ok) return;
    }
    const target = sections[targetIndex] ?? {};
    const next = motions.map((motion, index) =>
      index === motionIndex
        ? {
            ...motion,
            sectionIndex: targetIndex,
            sectionTitle: cleanOptional(target.title) ?? undefined,
          }
        : motion,
    );
    await saveMinuteMotions(next);
  };

  const attachLinkedTask = (taskId: string) => {
    if (!sectionDraft || !taskId) return;
    if (sectionDraft.linkedTaskIds.includes(taskId)) return;
    setSectionDraft({
      ...sectionDraft,
      linkedTaskIds: [...sectionDraft.linkedTaskIds, taskId],
    });
  };
  const detachLinkedTask = (taskId: string) => {
    if (!sectionDraft) return;
    const nextUpdates = { ...sectionDraft.taskUpdates };
    delete nextUpdates[taskId];
    setSectionDraft({
      ...sectionDraft,
      linkedTaskIds: sectionDraft.linkedTaskIds.filter((id) => id !== taskId),
      taskUpdates: nextUpdates,
    });
  };
  const updateTaskDraft = (taskId: string, patch: { status?: string; completionNote?: string }) => {
    if (!allowed("tasks:write")) return;
    if (!sectionDraft) return;
    setSectionDraft({
      ...sectionDraft,
      taskUpdates: {
        ...sectionDraft.taskUpdates,
        [taskId]: { ...sectionDraft.taskUpdates[taskId], ...patch },
      },
    });
  };

  const meetingTaskById = useMemo(
    () => new Map<string, any>((meetingTasks ?? []).map((task: any) => [task._id, task])),
    [meetingTasks],
  );

  const renderSectionEditor = (mode: "inline" | "mobile" = "inline") => {
    if (!canEditSections || sectionEditIndex == null || !sectionDraft) return null;
    const index = sectionEditIndex;
    const motionRows = motions
      .map((motion, motionIndex) => ({
        motion,
        motionIndex,
        selectedIndex: assignedSectionIndexForMotion(motion, sections),
      }))
      .filter(({ motion, selectedIndex }) =>
        !isAdjournmentMotion(motion) || (selectedIndex != null && isAdjournmentSection(sections[selectedIndex])),
      );
    const assignedMotionRows = motionRows.filter((row) => row.selectedIndex === index);
    const availableMotionRows = motionRows.filter((row) => row.selectedIndex !== index);
    const linkedTaskRecords = sectionDraft.linkedTaskIds
      .map((taskId) => meetingTaskById.get(taskId))
      .filter(Boolean);
    const isMobile = mode === "mobile";

    const editor = (
      <div className={`meeting-minutes-section-editor${isMobile ? " meeting-minutes-section-editor--mobile" : ""}`}>
        {isMobile && (
          <>
            <div className="meeting-minutes-section-editor__mobile-head">
              <button className="btn-action btn-action--icon" type="button" onClick={cancelSectionEdit} aria-label="Cancel">
                <X size={14} />
              </button>
              <div className="meeting-minutes-section-editor__mobile-title">
                <h2>Edit agenda item</h2>
                <span>{[
                  (() => {
                    const number = agendaEntryLabel(sections.map((section: any) => ({ title: section.title ?? "", depth: section.depth === 1 ? 1 : 0 })), index, agendaNumberingMode);
                    return number ? `Item ${number}` : "";
                  })(),
                  sectionDraft.title.trim(),
                ].filter(Boolean).join(" · ")}</span>
              </div>
              <button
                className="btn-action btn-action--icon btn-action--danger"
                type="button"
                onClick={() => void confirmAndRemoveSection(index)}
                aria-label="Remove section"
                title="Remove section"
              >
                <Trash2 size={14} />
              </button>
              <button className="btn-action btn-action--primary" type="button" onClick={saveSectionEdit} disabled={savingSection}>
                <Save size={12} /> Save
              </button>
            </div>
            <div className="meeting-minutes-section-editor__top">
              <Field label="Title">
                <input
                  ref={sectionMobileTitleRef}
                  className="input"
                  value={sectionDraft.title}
                  onChange={(event) => setSectionDraft({ ...sectionDraft, title: event.target.value })}
                  placeholder="Section title"
                />
              </Field>
              <Field label="Kind">
                <div className="meeting-minutes-section-item__title-pills">
                  {SECTION_TYPE_PILLS.map((pill) => {
                    const active = sectionDraft.type === pill.value;
                    return (
                      <button
                        key={pill.value}
                        type="button"
                        className={`meeting-minutes-section-item__title-pill${active ? " is-active" : ""}`}
                        aria-pressed={active}
                        onClick={() => setSectionDraft({ ...sectionDraft, type: active ? "discussion" : pill.value })}
                      >
                        {active ? <X size={11} /> : <Plus size={11} />}
                        <span>{pill.label}</span>
                      </button>
                    );
                  })}
                </div>
              </Field>
              <Field label="Presenter">
                <NameAutocomplete
                  value={sectionDraft.presenter}
                  onChange={(next) => setSectionDraft({ ...sectionDraft, presenter: next })}
                  options={assigneeOptions}
                  placeholder="Presenter..."
                />
              </Field>
            </div>
          </>
        )}

        <div className="meeting-minutes-section-editor__tabs" role="group" aria-label="Section editor areas">
          <button type="button" className={`meeting-minutes-section-editor-tab${sectionEditorTab === "notes" ? " is-active" : ""}`} onClick={() => setSectionEditorTab("notes")}>
            Notes
          </button>
          <button type="button" className={`meeting-minutes-section-editor-tab${sectionEditorTab === "motions" ? " is-active" : ""}`} onClick={() => setSectionEditorTab("motions")}>
            Motions{assignedMotionRows.length ? ` (${assignedMotionRows.length})` : ""}
          </button>
          <button type="button" className={`meeting-minutes-section-editor-tab${sectionEditorTab === "tasks" ? " is-active" : ""}`} onClick={() => setSectionEditorTab("tasks")}>
            Actions{linkedTaskRecords.length ? ` (${linkedTaskRecords.length})` : ""}
          </button>
        </div>

        {sectionEditorTab === "notes" && (
          <div className="meeting-minutes-section-editor__panel">
            <button
              type="button"
              role="switch"
              aria-checked={sectionDraft.publicVisible}
              className={`meeting-minutes-section-editor__public-toggle${sectionDraft.publicVisible ? " is-public" : " is-private"}`}
              onClick={() => setSectionDraft({ ...sectionDraft, publicVisible: !sectionDraft.publicVisible })}
              title={sectionDraft.publicVisible
                ? "This item appears in the Public copy export. Click to hide it."
                : "This item is hidden from the Public copy export. Click to include it."}
            >
              <span className="meeting-minutes-section-editor__public-toggle-icon" aria-hidden>
                <Eye size={14} className="meeting-minutes-section-editor__public-toggle-eye is-on" />
                <EyeOff size={14} className="meeting-minutes-section-editor__public-toggle-eye is-off" />
              </span>
              <span className="meeting-minutes-section-editor__public-toggle-text">
                {sectionDraft.publicVisible ? "Visible in Public copy" : "Hidden from Public copy"}
              </span>
            </button>
            <Field label="Discussion notes" hint="Discussion/report points only. Use the toolbar for headings, lists, and more.">
              {/* Exactly one editor instance is mounted at a time (inline on
                  desktop, portal on mobile), so the flush ref always attaches
                  to the visible editor. */}
              <MarkdownEditor
                ref={sectionDiscussionRef}
                rows={8}
                value={sectionDraft.discussion}
                onChange={(markdown) => setSectionDraft({ ...sectionDraft, discussion: markdown })}
                placeholder="What was discussed or reported, e.g. The treasurer reported a surplus of $3,400 for the quarter."
              />
            </Field>
            <Field label="Decisions">
              <LineListEditor
                items={sectionDraft.decisions}
                onChange={(next) => setSectionDraft({ ...sectionDraft, decisions: next })}
                placeholder="Add a decision…"
                addLabel="Add decision"
                aria-label="Decisions"
              />
            </Field>
          </div>
        )}

        {sectionEditorTab === "motions" && (
          <div className="meeting-minutes-section-editor__panel">
            {/* Embedded motion editor scoped to this agenda item — adds, edits,
              * and votes happen inline so the user doesn't have to bounce to the
              * top-level Motions tab. The "Assign existing motion" picklist
              * below is still here for pulling unrelated motions into this
              * section. */}
            <MotionEditor
              key={minutes?._id ?? props.meeting?._id}
              ref={sectionMotionEditorRef}
              motions={motions}
              readOnly={!canEditMotions}
              onChange={saveMinuteMotions}
              directorNames={assigneeOptions}
              people={motionPeople}
              adoptionTargets={adoptionTargets}
              directoryPeople={props.directoryPeople as any}
              renderMotionAccessory={motionTranscriptChip}
              agendaSections={sections.map((section: any) => ({
                title: section.title || "Untitled section",
                discussion: section.discussion ?? "",
                decisions: section.decisions ?? [],
              }))}
              sectionScope={index}
              onPendingDraftChange={setHasPendingSectionMotion}
            />
            {availableMotionRows.length > 0 && (
              <details className="meeting-minutes-motion-picklist">
                <summary>Assign existing motion to this item</summary>
                <div className="meeting-minutes-motion-assignment__list">
                  {availableMotionRows.map(({ motion, motionIndex }) => (
                    <div
                      className="meeting-minutes-motion-assignment__row"
                      key={`${motion.text}-${motionIndex}`}
                    >
                      <div className="meeting-minutes-motion-assignment__text">
                        <p className="meeting-minutes-motion-assignment__motion">{motion.text}</p>
                        <span>
                          {motion.outcome || "Pending"}
                          {motion.movedBy ? ` · Moved by ${motionPersonDisplayName(motion.movedBy, motionPeople, { memberId: motion.movedByMemberId, directorId: motion.movedByDirectorId })}` : ""}
                          {motion.secondedBy ? ` · Seconded by ${motionPersonDisplayName(motion.secondedBy, motionPeople, { memberId: motion.secondedByMemberId, directorId: motion.secondedByDirectorId })}` : ""}
                        </span>
                      </div>
                      <button
                        className="btn-action meeting-minutes-motion-assignment__assign"
                        type="button"
                        onClick={() => assignMotionToSection(motionIndex, String(index))}
                        aria-label={`Assign to this item: ${motion.text}`}
                      >
                        <Plus size={12} /> Assign
                      </button>
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        )}

        {sectionEditorTab === "tasks" && (
          <div className="meeting-minutes-section-editor__panel">
            <div className="meeting-minutes-section-tasks">
              {linkedTaskRecords.length === 0 ? (
                <div className="muted">
                  Link a task to update its status here.
                </div>
              ) : (
                linkedTaskRecords.map((task) => {
                  const draft = sectionDraft.taskUpdates[task._id] ?? {};
                  const currentStatus = draft.status ?? task.status ?? "Todo";
                  const noteValue = draft.completionNote ?? task.completionNote ?? "";
                  // Default the note open when there's already content — users
                  // shouldn't have to hunt for an existing note. Empty notes
                  // stay collapsed so the row condenses to one line.
                  const hasNote = !!noteValue.trim();
                  return (
                    <div className="meeting-minutes-section-task" key={task._id}>
                      <div className="meeting-minutes-section-task__head">
                        <strong className="meeting-minutes-section-task__title">{task.title}</strong>
                        <fieldset disabled={!canEditTasks} style={{ border: 0, padding: 0, margin: 0 }}>
                          <Segmented
                            value={currentStatus}
                            onChange={(next) => updateTaskDraft(task._id, { status: next })}
                            items={SECTION_TASK_STATUS_ITEMS}
                          />
                        </fieldset>
                        {task.priority && (
                          <Badge tone={task.priority === "High" ? "danger" : task.priority === "Medium" ? "warn" : "neutral"}>
                            {task.priority}
                          </Badge>
                        )}
                        <Tooltip content="Unlink from this section">
                          <button
                            className="btn-action btn-action--icon"
                            type="button"
                            aria-label={`Unlink ${task.title}`}
                            onClick={() => detachLinkedTask(task._id)}
                          >
                            <Unlink size={12} />
                          </button>
                        </Tooltip>
                      </div>
                      <details className="meeting-minutes-section-task__note" open={hasNote}>
                        <summary className="meeting-minutes-section-task__note-toggle">
                          {hasNote ? "Completion note" : "Add completion note"}
                        </summary>
                        <MarkdownEditor
                          rows={2}
                          value={noteValue}
                          readOnly={!canEditTasks}
                          onChange={(markdown) => updateTaskDraft(task._id, { completionNote: markdown })}
                          placeholder="Outcome, blockers, or notes for the kanban card."
                        />
                      </details>
                    </div>
                  );
                })
              )}

              {canEditTasks && createTaskForMeeting && (
                <QuickAddTaskForm
                  onSubmit={createTaskForMeeting}
                  onCreated={(taskId) => attachLinkedTask(taskId)}
                />
              )}
            </div>
          </div>
        )}

        {!isMobile && (
          <div className="row" style={{ gap: 6, justifyContent: "space-between", alignItems: "center" }}>
            <button
              className="btn-action btn-action--danger"
              type="button"
              onClick={() => void confirmAndRemoveSection(index)}
            >
              <Trash2 size={12} /> Remove section
            </button>
            <div className="row" style={{ gap: 6 }}>
              <button className="btn-action" onClick={cancelSectionEdit}>Cancel</button>
              <button className="btn-action btn-action--primary" onClick={saveSectionEdit} disabled={savingSection}>
                <Save size={12} /> {hasPendingSectionMotion ? "Save section + add motion" : "Save section"}
              </button>
            </div>
          </div>
        )}
      </div>
    );

    if (!isMobile) return editor;

    return createPortal(
      <div className="meeting-minutes-section-editor-screen" role="dialog" aria-modal="true" aria-label="Edit agenda item">
        {editor}
      </div>,
      document.body,
    );
  };

  const toggleSection = (index: number, open: boolean) => {
    setOpenSectionIndexes((current) => {
      const next = new Set(current);
      if (open) next.add(index);
      else next.delete(index);
      return next;
    });
  };

  const sectionIndexForAgendaEntry = (entry: AgendaItemEntry) => {
    const index = minuteSectionIndexForAgendaEntry(entry, sections);
    return index !== null && sourceDumpSectionIndexes.has(index) ? null : index;
  };
  const [currentTopic, setCurrentTopic] = useState<number | null>(null);
  const topics = sections.flatMap((section: any, index: number) => sourceDumpSectionIndexes.has(index) ? [] : [{ index, title: section.title }]);
  const focusTopic = (index: number) => {
    if (sectionEditIndex !== null || agendaEdit !== null || !sections[index]) return;
    setCurrentTopic(index);
    // Reveal the parent as well. A collapsed group does not mount its children.
    const parent = rootGroups.find(group => group.includes(index))?.[0] ?? index;
    setOpenSectionIndexes(current => new Set(current).add(parent).add(index));
    window.requestAnimationFrame(() => {
      document.getElementById(`meeting-minutes-section-${index}`)?.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        block: "nearest",
      });
    });
  };
  const openAgendaSection = (entry: AgendaItemEntry) => {
    const index = sectionIndexForAgendaEntry(entry);
    if (index !== null) focusTopic(index);
  };
  const sectionRecovery = (sectionForm.recovery.error || sectionForm.recovery.savedOnDevice || sectionForm.recovery.recoveries.length > 0) ? <MeetingDraftRecovery draft={sectionForm.recovery} label="section" disabled={!canEditSections || sectionEditIndex !== null} onRestore={(payload) => {
    sectionEditBaseline.current = payload.baseline.expected;
    sectionAgendaBaseline.current = payload.baseline.agenda;
    sectionForm.controller.restore(payload);
    setSectionEditIndex(payload.baseline.index);
    setSectionEditorTab("notes");
  }} /> : null;
  return {
    sectionRecovery,
    canEditMinutes, canEditAgenda, canEditSections, canEditAttendance, canEditMotions, canEditTasks, canEditTranscript, canAddToBacklog,
    minutes,
    agenda,
    agendaTree: visibleAgendaTree,
    agendaEdit,
    setAgendaEdit,
    saveAgenda,
    attendanceEdit,
    setAttendanceEdit,
    startAttendanceEdit,
    autofillCurrentDirectors,
    attendanceAutofillLabel,
    saveAttendance,
    quorumSnapshot,
    activeProxyCount,
    quorumLegalGuides,
    members,
    directors,
    addSectionToBacklog,
    transcriptOnFile,
    transcriptEdit,
    setTranscriptEdit,
    saveTranscriptEditText,
    savingTranscript,
    sections,
    canTransposeSource,
    transposeSource,
    transposingSource,
    motions,
    detailedSectionTitles,
    sectionEditIndex,
    setSectionEditIndex,
    requestCancelSectionEdit,
    sectionDraft,
    setSectionDraft,
    agendaNumberingMode,
    setAgendaNumberingMode,
    dragRootIndex,
    setDragRootIndex,
    dropRootIndex,
    setDropRootIndex,
    sectionContextMenu,
    setSectionContextMenu,
    sectionContextMenuRef,
    sectionEditorTab,
    attendancePresentCount,
    newAgendaIndices,
    agendaInputRefs,
    sectionTitleRef,
    sectionDiscussionRef,
    isMobileSectionEditor,
    addSection,
    agendaItems,
    updateAgendaItem,
    addAgendaItem,
    startFreshAgendaSection,
    removeAgendaItem,
    indentAgendaItem,
    outdentAgendaItem,
    moveAgendaItem,
    moveAgendaItemToEdge,
    agendaDragSourceRef,
    agendaDragIndex,
    agendaDropIndex,
    onAgendaDragStart,
    onAgendaDragOver,
    onAgendaDrop,
    onAgendaDragEnd,
    agendaItemMenu,
    agendaItemMenuRef,
    closeAgendaItemMenu,
    canMoveAgendaUp,
    canMoveAgendaDown,
    openAgendaItemMenu,
    openSectionIndexes,
    motionPeople,
    assigneeOptions,
    motionMatchesBySection,
    mergedSectionRows,
    hiddenRowIndexes,
    rootGroups,
    rootIndexBySectionIndex,
    reorderRoots,
    moveRootUp,
    moveRootDown,
    moveChild,
    confirmAndRemoveSection,
    closeSectionContextMenu,
    agendaPreviewRemovals,
    agendaActionItems,
    toggleActionItemDone,
    startSectionEdit,
    saveSectionEdit,
    meetingTaskById,
    renderSectionEditor,
    toggleSection,
    openAgendaSection, currentTopic, topics, focusTopic,
    sectionIndexForAgendaEntry,
  };
}
