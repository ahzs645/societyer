import { useToast } from "./Toast";
import { MeetingDraftRecovery, useMeetingDraft } from "../features/meetings/useMeetingDraft";
import type { AutosaveDraft } from "../features/meetings/lib/meetingDraftStore";
import { createMotionAutosave } from "../features/meetings/lib/motionAutosave";
import { createContext, forwardRef, useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Check, X, Plus, Trash2, MinusCircle, PlusCircle, Pencil, Clock, Unlink, CalendarClock } from "lucide-react";
import {
  MOTION_OUTCOMES,
  isPostponedOutcome,
  isAdjournmentMotion,
  thresholdFor,
  motionMeetsThreshold,
  motionCarriesForRules,
  resolveResolutionTypes,
  classifyProceduralMotion,
  isDecidedWithoutVote,
  motionCompletionGaps,
  DECIDED_BY_VALUES,
  DECIDED_BY_LABELS,
  type DecidedBy,
} from "../lib/motionGovernance";
import { usePermissions } from "../hooks/usePermissions";
import { useBylawRules } from "../hooks/useBylawRules";
import { hasOutcomeOverride, motionOutcomeConsistencyIssues, motionVoteIssues } from "../../shared/motionValidation";
import { motionNumberLabel, motionNumbers } from "../lib/motionDisplay";
// Re-export the pure governance helpers so existing importers can keep pulling
// them from MotionEditor; the implementations now live in lib/motionGovernance.
export { isAdjournmentMotion, thresholdFor, motionMeetsThreshold };

function DinnerTableIcon({ size = 12 }: { size?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 26 26"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M25.484,7.114l-4.278-3.917C21.034,3.069,20.825,3,20.61,3H5.38C5.165,3,4.956,3.069,4.783,3.197l-4.38,4C0.403,7.197,0,7.453,0,8v2c0,0.551,0.449,1,1,1h24c0.551,0,1-0.449,1-1V8C26,7.469,25.484,7.114,25.484,7.114z" />
      <path d="M2,23c-0.551,0-1-0.449-1-1V10h3v12c0,0.551-0.449,1-1,1H2z" />
      <path d="M23,23c-0.551,0-1-0.449-1-1V10h3v12c0,0.551-0.449,1-1,1H23z" />
      <path d="M20,18c-0.551,0-1-0.449-1-1v-5h2v5C21,17.551,20.551,18,20,18L20,18z" />
      <path d="M6,18c-0.551,0-1-0.449-1-1v-5h2v5C7,17.551,6.551,18,6,18L6,18z" />
    </svg>
  );
}
import { Badge, Field } from "./ui";
import { MarkdownEditor, type MarkdownEditorHandle } from "./MarkdownEditor";
import { NameAutocomplete } from "./NameAutocomplete";
import { Select, type SelectOption } from "./Select";
import { Tooltip } from "./Tooltip";
import { Modal, useConfirm } from "./Modal";
import { UnsupportedDetailsBadge } from "./UnsupportedDetailsBadge";
import { PersonNameLinkField, type DirectoryPerson } from "./PersonNameLinkField";
import { matchDirectoryPerson } from "../../shared/meetingAttendanceGrid";

export type Motion = {
  /** Stable id of the backing `motions` table row, back-linked into the display
   *  shape by the resolver (motionRowToEmbedded). Present on saved motions,
   *  absent on newly-added ones; the reconcile dual-write keys on it to update a
   *  row in place instead of regenerating it. */
  motionId?: string;
  name?: string;
  text: string;
  movedBy?: string;
  movedByMemberId?: string;
  movedByDirectorId?: string;
  secondedBy?: string;
  secondedByMemberId?: string;
  secondedByDirectorId?: string;
  outcome: "Carried" | "Defeated" | "Tabled" | string;
  votesFor?: number;
  votesAgainst?: number;
  abstentions?: number;
  /** G-04: why a recorded outcome stands despite the tally (consensus, chair ruling). */
  outcomeOverrideNote?: string;
  resolutionType?: "Ordinary" | "Special" | "Unanimous" | string;
  /** How the motion was decided. Procedural motions (adjournment,
   *  approve-minutes) default to "consent" — carried without a recorded tally. */
  decidedBy?: DecidedBy;
  sectionIndex?: number;
  sectionTitle?: string;
  /** Free-form labels on the first-class motion row, used for filtering on the
   *  Motions page. Editable here; the save path preserves them (procedural tags
   *  are merged in automatically by the backend). */
  tags?: string[];
  /** Which minutes record this motion adopts. When the motion carries, the
   *  referenced minutes are automatically stamped approved (backend). */
  adoptsMinutesId?: string;
  /** A1: mover / seconder as people-directory persons. */
  movedByPersonId?: string;
  secondedByPersonId?: string;
  /** A11: named abstainers and dissenters, and a retained dissent report. */
  abstainedBy?: NamedMotionPerson[];
  opposedBy?: NamedMotionPerson[];
  dissentDocumentId?: string;
  /** C1: the outcome exactly as the source worded it. */
  sourceOutcomeText?: string;
  sourceLocator?: { voteSummary?: string; pageRef?: string; evidenceText?: string; sectionReference?: string; quote?: string; sourceExternalIds?: string[] };
  /** Where the motion was said in the recording; set from the Transcript tab. */
  transcriptRef?: { startSec: number; endSec: number };
};

export type NamedMotionPerson = { name: string; personId?: string; notes?: string };

/** People-directory rows and document choices for the motion editors (A1/A11). */
type MotionEditorExtras = {
  directoryPeople?: DirectoryPerson[];
  documentOptions?: Array<{ value: string; label: string }>;
  renderMotionAccessory?: (motion: Motion, number: number | null) => ReactNode;
};
const MotionEditorExtrasContext = createContext<MotionEditorExtras>({});

/** Mover / seconder field: a people-directory picker when the directory is
 *  available, the plain name autocomplete otherwise. */
function MotionPersonField({
  role,
  motion,
  nameOptions,
  people,
  ariaLabel,
  placeholder,
  onPatch,
}: {
  role: "movedBy" | "secondedBy";
  motion: Motion;
  nameOptions: string[];
  people: MotionPerson[];
  ariaLabel: string;
  placeholder?: string;
  onPatch: (patch: Partial<Motion>) => void;
}) {
  const { directoryPeople } = useContext(MotionEditorExtrasContext);
  const personKey = role === "movedBy" ? "movedByPersonId" : "secondedByPersonId";
  if (directoryPeople && directoryPeople.length) {
    return (
      <PersonNameLinkField
        value={{ name: motion[role] ?? "", personId: motion[personKey] }}
        people={directoryPeople}
        ariaLabel={ariaLabel}
        placeholder={placeholder ?? "Name as written"}
        onChange={(next) => onPatch({ [role]: next.name, [personKey]: next.personId, ...motionPersonPatch(role, resolveMotionPerson(next.name, people)) } as Partial<Motion>)}
      />
    );
  }
  return (
    <NameInput
      nameOptions={nameOptions}
      value={motion[role]}
      onChange={(v) => onPatch({ [role]: v, ...motionPersonPatch(role, resolveMotionPerson(v, people)) } as Partial<Motion>)}
      placeholder={placeholder}
      ariaLabel={ariaLabel}
    />
  );
}

/** A11: named abstainers / dissenters with people-directory links. */
function NamedPeopleField({
  label,
  value,
  onChange,
  nameOptions,
}: {
  label: string;
  value: NamedMotionPerson[] | undefined;
  onChange: (next: NamedMotionPerson[] | undefined) => void;
  nameOptions: string[];
}) {
  const { directoryPeople } = useContext(MotionEditorExtrasContext);
  const [draft, setDraft] = useState("");
  const rows = value ?? [];
  const options = useMemo(() => [...new Set([...nameOptions, ...(directoryPeople ?? []).map((person) => person.fullName)])].filter(Boolean).sort(), [nameOptions, directoryPeople]);
  const add = (name: string) => {
    const trimmed = name.trim();
    if (!trimmed || rows.some((row) => row.name.toLowerCase() === trimmed.toLowerCase())) { setDraft(""); return; }
    const match = matchDirectoryPerson(trimmed, directoryPeople ?? []);
    onChange([...rows, { name: trimmed, ...(match ? { personId: String(match._id) } : {}) }]);
    setDraft("");
  };
  return (
    <Field label={label}>
      <div className="row" style={{ gap: 4, flexWrap: "wrap", alignItems: "center" }}>
        {rows.map((row) => (
          <Badge key={row.name} tone={row.personId ? "info" : "neutral"}>
            <span className="row" style={{ gap: 2, alignItems: "center" }} title={row.personId ? "Linked to the people directory" : "Not linked"}>
              {row.name}
              <button
                type="button"
                className="btn btn--ghost btn--icon"
                style={{ padding: 0, height: 14 }}
                aria-label={`Remove ${row.name} from ${label.toLowerCase()}`}
                onClick={() => { const next = rows.filter((candidate) => candidate.name !== row.name); onChange(next.length ? next : undefined); }}
              >
                <X size={10} />
              </button>
            </span>
          </Badge>
        ))}
        <div style={{ minWidth: 160, flex: "1 1 160px" }}>
          <NameAutocomplete value={draft} onChange={setDraft} options={options} onCommit={add} placeholder="Add a name…" ariaLabel={`Add to ${label.toLowerCase()}`} />
        </div>
      </div>
    </Field>
  );
}

export type MotionAdoptionTarget = {
  id: string;
  label: string;
};

export type MotionPerson = {
  id: string;
  kind: "member" | "director";
  name: string;
  aliases?: string[];
};

export type MotionAgendaSection = {
  title: string;
  discussion?: string;
  decisions?: string[];
};

// Resolution-type picker driven by the society's configured catalogue: the
// three built-ins (thresholds from the bylaw rules) plus any custom types the
// society defined on the Bylaw Rules page, then Procedural (no threshold).
function ResolutionTypeSelect({
  value,
  onChange,
  size,
}: {
  value: string;
  onChange: (value: string) => void;
  size?: "sm";
}) {
  const { rules } = useBylawRules();
  const options = useMemo<SelectOption<string>[]>(() => {
    const opts = resolveResolutionTypes(rules).map((type) => ({
      value: type.label,
      label: `${type.label} (≥${type.thresholdPct}%)`,
    }));
    opts.push({ value: "Procedural", label: "Procedural" });
    return opts;
  }, [rules]);
  return <Select value={value} onChange={onChange} options={options} size={size} aria-label="Resolution type" />;
}

/** Director/member name autocomplete. Uses the shared NameAutocomplete so the
 * dropdown is themed instead of using the browser's native datalist. */
function NameInput({
  value,
  onChange,
  placeholder,
  nameOptions,
  ariaLabel,
}: {
  value?: string;
  onChange: (v: string) => void;
  placeholder?: string;
  nameOptions: string[];
  ariaLabel: string;
}) {
  return (
    <NameAutocomplete
      value={value ?? ""}
      onChange={onChange}
      options={nameOptions}
      placeholder={placeholder}
      ariaLabel={ariaLabel}
    />
  );
}

/** Pause after the last keystroke before a motion text edit is saved (MA-10). */
const MOTION_TEXT_SAVE_DELAY_MS = 600;
/** Motion fields edited by typing; a patch touching only these is debounced. */
const MOTION_TEXT_KEYS = new Set([
  "name", "text", "movedBy", "secondedBy", "outcomeOverrideNote",
  "movedByMemberId", "movedByDirectorId", "movedByPersonId",
  "secondedByMemberId", "secondedByDirectorId", "secondedByPersonId",
]);

function OutcomePicker({
  value,
  onChange,
  compact = false,
  stretch = false,
  canCarry = true,
}: {
  value: string;
  onChange: (v: Motion["outcome"]) => void;
  compact?: boolean;
  /** Buttons grow to fill the available row width and only collapse to
   *  icon-only when the labels can't stay on a single line. */
  stretch?: boolean;
  canCarry?: boolean;
}) {
  const outcomeIcons: Record<string, () => React.ReactNode> = {
    Pending: () => <Clock size={12} aria-hidden="true" />,
    Carried: () => <Check size={12} aria-hidden="true" />,
    Defeated: () => <X size={12} aria-hidden="true" />,
    Tabled: () => <DinnerTableIcon size={12} />,
    Deferred: () => <CalendarClock size={12} aria-hidden="true" />,
  };
  const opts = MOTION_OUTCOMES.map((meta) => ({
    ...meta,
    renderIcon: outcomeIcons[meta.id] ?? (() => <Clock size={12} aria-hidden="true" />),
  }));
  return (
    <div className={`motion-outcome-picker${compact ? " motion-outcome-picker--compact" : ""}${stretch ? " motion-outcome-picker--stretch" : ""}`} role="radiogroup" aria-label="Outcome">
      {opts.map(({ id, label, toneClass, renderIcon }) => {
        const isSelected = value === id;
        return (
          <Tooltip key={id} content={label}>
            <button
              type="button"
              role="radio"
              aria-checked={isSelected}
              className={`btn-action ${toneClass}${isSelected ? " is-active" : ""}`.trim()}
              disabled={id === "Carried" && !canCarry}
              onClick={() => { if (id !== "Carried" || canCarry) onChange(id); }}
              aria-label={label}
            >
              {renderIcon()}
              <span className="btn-action__label">{label}</span>
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}

function VoteProgress({ motion }: { motion: Motion }) {
  const { rules } = useBylawRules();
  const f = motion.votesFor ?? 0;
  const a = motion.votesAgainst ?? 0;
  const s = motion.abstentions ?? 0;
  const total = f + a + s;
  const pct = (n: number) => (total === 0 ? 0 : (n / total) * 100);
  // Whether the motion currently meets its resolution type's threshold, per the
  // society's configured catalogue (built-ins + custom types; falls back to
  // statutory defaults). Procedural motions don't carry a vote → null.
  const carries = motionCarriesForRules(motion, rules);
  return (
    <div style={{ marginTop: 6 }}>
      <div
        style={{
          display: "flex",
          height: 6,
          borderRadius: 3,
          overflow: "hidden",
          background: "var(--bg-subtle)",
          border: "1px solid var(--border)",
        }}
      >
        {f > 0 && <div style={{ width: `${pct(f)}%`, background: "var(--success)" }} />}
        {s > 0 && <div style={{ width: `${pct(s)}%`, background: "var(--warn)" }} />}
        {a > 0 && <div style={{ width: `${pct(a)}%`, background: "var(--danger)" }} />}
      </div>
      <div className="muted" style={{ fontSize: "var(--fs-xs)", marginTop: 2 }}>
        {total === 0
          ? isDecidedWithoutVote(motion.decidedBy)
            ? motion.decidedBy === "automatic"
              ? "Closed automatically — no tally required"
              : "Adopted by general consent — no tally recorded"
            : "No votes recorded yet"
          : `For ${f} · Against ${a} · Abstain ${s} · (${total} voting)`}
        {carries !== null && (
          <span
            style={{
              marginLeft: 6,
              fontWeight: 600,
              color: carries ? "var(--success)" : "var(--danger)",
            }}
          >
            · {carries ? "Carries" : "Would not carry"}
          </span>
        )}
      </div>
    </div>
  );
}

/** "Decided by" control for procedural motions — lets the recorder mark a
 *  motion as carried by general consent (the common case for adjournment and
 *  approving the previous minutes) instead of forcing a vote tally, or record an
 *  actual ballot / automatic close. Surfaced only for motions the catalogue
 *  recognises as procedural; substantive motions always take a recorded vote. */
function DecidedByPicker({
  motion,
  onChange,
}: {
  motion: Motion;
  onChange: (decidedBy: DecidedBy) => void;
}) {
  const kind = classifyProceduralMotion(motion);
  if (!kind) return null;
  const value: DecidedBy = (motion.decidedBy as DecidedBy) ?? kind.defaultDecidedBy;
  return (
    <Field label="Decided by">
      <div className="row" style={{ gap: 6, alignItems: "center" }}>
        <Select
          value={value}
          onChange={(v) => onChange(v as DecidedBy)}
          options={DECIDED_BY_VALUES.map((id) => ({ value: id, label: DECIDED_BY_LABELS[id] }))}
        />
        <Tooltip content={kind.citation}>
          <span style={{ display: "inline-flex" }}><Badge tone="neutral">{kind.label}</Badge></span>
        </Tooltip>
      </div>
    </Field>
  );
}

/** G-04: an outcome that contradicts the recorded tally can only be recorded
 *  as a consensus / unanimous-consent / chair's-ruling decision with a note. */
function OutcomeOverridePanel({
  motion,
  outcome,
  onApply,
  onCancel,
}: {
  motion: Motion;
  outcome: string;
  onApply: (patch: Partial<Motion>) => void;
  onCancel: () => void;
}) {
  const [decidedBy, setDecidedBy] = useState<string>(motion.decidedBy && motion.decidedBy !== "vote" ? motion.decidedBy : "consent");
  const [note, setNote] = useState(motion.outcomeOverrideNote ?? "");
  const issues = motionOutcomeConsistencyIssues({ ...motion, outcome });
  return (
    <div className="motion-override" role="alert" data-testid="motion-outcome-override">
      {issues.map((issue) => <p key={issue} className="field__error" style={{ margin: "4px 0" }}>{issue}</p>)}
      <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
        <Field label="Decided by">
          <Select
            value={decidedBy}
            onChange={(value) => setDecidedBy(value)}
            options={(["consent", "chair_ruling"] as DecidedBy[]).map((id) => ({ value: id, label: DECIDED_BY_LABELS[id] }))}
          />
        </Field>
        <Field label="Override note" required className="field--grow">
          <input className="input" value={note} placeholder="e.g. Decided by consensus before the vote was counted" onChange={(event) => setNote(event.target.value)} />
        </Field>
      </div>
      <div className="row" style={{ gap: 6, marginTop: 6 }}>
        <button type="button" className="btn-action btn-action--primary" disabled={!note.trim()} onClick={() => onApply({ outcome, decidedBy: decidedBy as DecidedBy, outcomeOverrideNote: note.trim() })}>
          Record {outcome} with override
        </button>
        <button type="button" className="btn-action" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

export type MotionEditorHandle = {
  startAdding: () => void;
  /** Commit any in-progress motion draft. Returns true if a non-empty draft
   * was committed, false if there was nothing to commit; waits for all pending
   * saves and rejects on failure. Used by parents that
   * own a "Save" button outside the editor — they can flush a pending draft
   * before persisting their own state so it doesn't get silently dropped. */
  commitDraft: () => Promise<boolean>;
};

export const MotionEditor = forwardRef<MotionEditorHandle, {
  motions: Motion[];
  /** Read access preserves motion details while disabling all writes and imperative add/commit. */
  readOnly?: boolean;
  onChange: (next: Motion[], expected?: Motion[]) => void | Promise<Motion[] | void>;
  /** Director full names used to autofill movedBy/secondedBy. */
  directorNames: string[];
  people?: MotionPerson[];
  agendaSections?: Array<string | MotionAgendaSection>;
  onAddToBacklog?: (motion: Motion, index: number) => void | Promise<void>;
  /** Hide the inline "Add motion" button; parent provides its own trigger via ref. */
  hideInlineAdd?: boolean;
  /** Restrict the editor to a single agenda section: only motions assigned to
   * that section are listed, new drafts are pre-assigned to it, and the
   * adjournment block is hidden (not relevant within an agenda item). */
  sectionScope?: number;
  /** Fires whenever the in-progress draft toggles between "empty/closed" and
   * "open with text". Lets parents reflect the pending state in their own
   * UI (e.g. an outer Save button that should also flush the draft). */
  onPendingDraftChange?: (hasPending: boolean) => void;
  /** Prior meetings' minutes this meeting could adopt. When provided, motions
   * get an "Adopts minutes of" picker; a carried adoption motion auto-stamps
   * the referenced minutes approved. */
  adoptionTargets?: MotionAdoptionTarget[];
  /** People-directory rows: mover/seconder/abstainer pickers link to them (A1). */
  directoryPeople?: DirectoryPerson[];
  /** Documents that can be linked as a retained dissent report (A11). */
  documentOptions?: Array<{ value: string; label: string }>;
  /** Extra inline content after each motion's outcome badge (e.g. a recording time link). `number` is the motion's display number (`motionNumbers`), null for the adjournment. */
  renderMotionAccessory?: (motion: Motion, number: number | null) => ReactNode;
}>(function MotionEditor({
  motions: motionsProp,
  readOnly = false,
  onChange: onChangeProp,
  directorNames,
  people = [],
  agendaSections = [],
  onAddToBacklog: onAddToBacklogProp,
  hideInlineAdd = false,
  sectionScope,
  onPendingDraftChange,
  adoptionTargets = [],
  directoryPeople,
  documentOptions,
  renderMotionAccessory,
}, ref) {
  const { can } = usePermissions();
  const toast = useToast();
  const newMotionDirty = useRef(false);
  const onChangePropRef = useRef(onChangeProp);
  onChangePropRef.current = onChangeProp;
  const validMotions = (value: unknown): value is Motion[] => Array.isArray(value) && value.every((row) => !!row && typeof row.text === "string");
  const recovery = useMeetingDraft<AutosaveDraft<Motion[]>>("motions", (value): value is AutosaveDraft<Motion[]> => {
    const row = value as AutosaveDraft<Motion[]> | null;
    return !!row && validMotions(row.value) && validMotions(row.baseline);
  });
  type NewMotionDraft = { value: Motion; baseline: AutosaveDraft<Motion[]> };
  const newMotionRecovery = useMeetingDraft<NewMotionDraft>("new-motion", (value): value is NewMotionDraft => {
    const row = value as NewMotionDraft | null;
    return !!row && validMotions([row.value]) && !!row.baseline && validMotions(row.baseline.value) && validMotions(row.baseline.baseline);
  });
  const [saveController] = useState(() => createMotionAutosave(motionsProp, async (next, expected) => {
    const canonical = await onChangePropRef.current(next, expected);
    return canonical ?? next;
  }, recovery.journal ?? undefined));
  const saveState = useSyncExternalStore(saveController.subscribe, saveController.getSnapshot, saveController.getSnapshot);
  const motions = saveState.value;
  useEffect(() => { saveController.receiveServer(motionsProp); }, [saveController, motionsProp]);
  const queuedTimer = useRef<number | null>(null);
  const flushQueuedSave = useCallback(() => {
    if (queuedTimer.current !== null) {
      window.clearTimeout(queuedTimer.current);
      queuedTimer.current = null;
    }
    return saveController.flush();
  }, [saveController]);
  const flushInBackground = useCallback(() => { void flushQueuedSave().catch(() => undefined); }, [flushQueuedSave]);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (saveController.getSnapshot().saveState === "saved" && !(newMotionDirty.current && !newMotionRecovery.journal?.getSnapshot().savedOnDevice)) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("pagehide", flushInBackground);
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      window.removeEventListener("pagehide", flushInBackground);
      window.removeEventListener("beforeunload", beforeUnload);
      flushInBackground();
    };
  }, [saveController, flushInBackground, newMotionRecovery.journal]);
  const authority = useRef({ readOnly, canAddToBacklog: can("motions:write"), canApprove: can("minutes:approve") });
  authority.current = { readOnly, canAddToBacklog: can("motions:write"), canApprove: can("minutes:approve") };
  const onChange = (next: Motion[], options: { debounce?: boolean } = {}) => {
    if (authority.current.readOnly) return false;
    const previouslyCarried = new Set(motions.filter(motion => motion.adoptsMinutesId && String(motion.outcome).toLowerCase() === "carried").map(motion => motion.adoptsMinutesId));
    if (!authority.current.canApprove && next.some(motion => motion.adoptsMinutesId && String(motion.outcome).toLowerCase() === "carried" && !previouslyCarried.has(motion.adoptsMinutesId))) return false;
    // A confirmation dialog may outlive a subscription update or further
    // typing. Refuse its stale list and retain the current editor contents.
    if (!saveController.change(next, motions)) {
      toast.error("Motions changed while you were reviewing", "Review the current list and try the action again. Your draft has been kept.");
      return false;
    }
    if (queuedTimer.current !== null) window.clearTimeout(queuedTimer.current);
    if (options.debounce) {
      queuedTimer.current = window.setTimeout(flushInBackground, MOTION_TEXT_SAVE_DELAY_MS);
      return true;
    }
    // This save carries every queued text edit, so the queue is spent.
    queuedTimer.current = null;
    flushInBackground();
    return true;
  };
  const onAddToBacklog = !readOnly && can("motions:write") && onAddToBacklogProp
    ? (motion: Motion, index: number) => {
      if (authority.current.readOnly || !authority.current.canAddToBacklog) return;
      return onAddToBacklogProp(motion, index);
    }
    : undefined;
  const scopedSectionTitle = sectionScope == null ? "" : agendaSectionTitle(agendaSections[sectionScope]);
  const isAdjournmentScope = sectionScope != null && isAdjournmentSectionTitle(scopedSectionTitle);
  const sectionPatchForScope = (): Partial<Motion> =>
    sectionScope != null ? motionSectionPatch(String(sectionScope), agendaSections) : {};
  // The resolution type select shows "Ordinary" by default; store it so the
  // saved motion says what the form showed (MA-5).
  const makeDraft = (): Motion => ({ text: "", outcome: "Pending", resolutionType: "Ordinary", ...sectionPatchForScope() });
  const [adding, setAdding] = useState(false);
  const confirm = useConfirm();
  const [draft, setDraftState] = useState<Motion>(makeDraft);
  const draftRef = useRef(draft);
  const newMotionBaseline = useRef(saveController.getDraft());
  const setDraft = (next: Motion | ((previous: Motion) => Motion)) => {
    const value = typeof next === "function" ? next(draftRef.current) : next;
    draftRef.current = value;
    setDraftState(value);
    newMotionDirty.current = JSON.stringify(value) !== JSON.stringify(makeDraft());
    if (newMotionDirty.current) newMotionRecovery.journal?.write({ value, baseline: newMotionBaseline.current });
    else newMotionRecovery.journal?.discardCurrent();
  };
  // Index of the motion the user is editing inline. Lifted out of MotionRow
  // so the parent can enforce one-at-a-time editing and so the bottom
  // "Add motion" button can swap to "Done" while an edit is open.
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const beginAdding = () => {
    if (authority.current.readOnly) return;
    if (!adding) newMotionBaseline.current = saveController.getDraft();
    // When scoped to a section, force the draft's sectionIndex/sectionTitle to
    // that section every time the user opens the add form — otherwise stale
    // values from a previous cancelled draft could leak in.
    if (sectionScope != null) setDraft((current) => ({ ...current, ...sectionPatchForScope() }));
    setAdding(true);
  };
  // Tallies start empty ("no votes recorded"). Filling in a mover and
  // seconder says nothing about how anyone voted, so it must not count as
  // two votes For (MA-1).
  const updateDraftPerson = (
    key: "movedBy" | "secondedBy",
    value: string,
    extra: Partial<Motion> = {},
  ) => {
    setDraft((current) => ({ ...current, [key]: value, ...extra }));
  };

  const resetDraft = (committed = false) => {
    const empty = makeDraft();
    draftRef.current = empty;
    newMotionDirty.current = false;
    setDraftState(empty);
    // Move the recovery copy into the full motion queue only after that copy
    // is durable. A quota failure must not delete the add form's last backup.
    if (!committed || !recovery.journal || recovery.journal.getSnapshot().savedOnDevice) newMotionRecovery.journal?.discardCurrent();
  };

  const nameOptions = useMemo(
    () => Array.from(new Set([...directorNames, ...people.flatMap((person) => [person.name, ...(person.aliases ?? [])])])).filter(Boolean).sort(),
    [directorNames, people],
  );
  // Numbered across the whole list (adjournment excluded), so a section-scoped
  // editor and the transcript show the same "Motion 3" as the Motions tab.
  const numbers = motionNumbers(motions);
  const allMotionRows = motions.map((motion, index) => ({ motion, index }));
  // Filter to the scoped section when embedded inside the section editor; the
  // onChange callback still emits the full motions array, so array indexes
  // remain stable and the parent stays the source of truth.
  const motionRows = sectionScope == null
    ? allMotionRows
    : allMotionRows.filter(({ motion }) =>
        assignedSectionIndexForMotion(motion, agendaSections) === sectionScope,
      );
  const businessMotionRows = motionRows.filter(({ motion }) => !isAdjournmentMotion(motion));
  const adjournmentRows = motionRows.filter(({ motion }) => isAdjournmentMotion(motion));

  const draftIssues = motionVoteIssues(draft);
  const saveDraft = async () => {
    if (authority.current.readOnly) return;
    if (!draft.text.trim()) return;
    if (draftIssues.length) return;
    const gaps = motionCompletionGaps(draft);
    if (gaps.length) {
      const ok = await confirm({
        title: "Record an incomplete motion outcome?",
        message: `This decided motion is missing ${gaps.join(", ")}. You can record it now, but final minutes export will remain blocked until those fields are complete.`,
        confirmLabel: "Record incomplete outcome",
        tone: "warn",
      });
      if (!ok) return;
    }
    if (!onChange([...motions, { ...draft, text: draft.text.trim() }])) return;
    resetDraft(true);
    setAdding(false);
  };

  // Notify the parent whenever the in-progress draft has typed text. Used by
  // outer save buttons (e.g. "Save section") to flip their label and to know
  // when to call commitDraft() before persisting their own state.
  const hasPendingDraft = !readOnly && adding && draft.text.trim().length > 0;
  useEffect(() => {
    onPendingDraftChange?.(hasPendingDraft);
  }, [hasPendingDraft, onPendingDraftChange]);
  // Make sure the parent's "pending" indicator clears when MotionEditor goes
  // away — otherwise a stale "+ add motion" label could stick around.
  useEffect(() => {
    return () => onPendingDraftChange?.(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useImperativeHandle(ref, () => ({
    startAdding: beginAdding,
    commitDraft: async () => {
      const text = draft.text.trim();
      let committed = false;
      if (!authority.current.readOnly && adding && text) {
        if (!onChange([...motions, { ...draft, text }])) throw new Error("Motions changed. Review the current list before saving the section.");
        resetDraft(true);
        setAdding(false);
        committed = true;
      }
      // Even without an add form, a section cannot close over a pending or
      // failed inline motion save.
      await flushQueuedSave();
      return committed;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [adding, draft, motions, onChange, sectionScope, agendaSections]);

  const patch = (idx: number, diff: Partial<Motion>) => {
    if (authority.current.readOnly) return;
    if ("outcome" in diff) setVoteNotice((notice) => (notice?.index === idx ? null : notice));
    const next = motions.map((m, i) => (i === idx ? { ...m, ...diff } : m));
    onChange(next, { debounce: Object.keys(diff).every((key) => MOTION_TEXT_KEYS.has(key)) });
  };

  // When a tally change contradicts the recorded outcome, the outcome goes
  // back to Pending (the vote must be re-recorded) rather than silently
  // standing against the count — the server rejects that combination (G-04).
  const [voteNotice, setVoteNotice] = useState<{ index: number; text: string } | null>(null);
  const setVote = (idx: number, key: "votesFor" | "votesAgainst" | "abstentions", next: number) => {
    const current = motions[idx];
    if (!current) return;
    const diff: Partial<Motion> = { [key]: Math.max(0, Math.round(next)) } as Partial<Motion>;
    const candidate = { ...current, ...diff };
    const reset = motionOutcomeConsistencyIssues(candidate).length > 0 && !hasOutcomeOverride(candidate);
    if (reset) diff.outcome = "Pending";
    patch(idx, diff);
    // Set after patch(): patch() clears a notice whenever the outcome changes.
    if (reset) setVoteNotice({ index: idx, text: `Outcome reset to Pending: the recorded votes no longer support “${current.outcome}”. Record the outcome again.` });
  };

  // Remove the motion at index `i`. editingIndex is an index into `motions`, so
  // when a lower-indexed row is removed the open editor must follow the same
  // motion down — otherwise it collapses, or (rows key by array index) retargets
  // and silently edits the wrong motion. Clearing only on `i === editingIndex`
  // left editingIndex stale for any earlier deletion.
  const deleteMotionAt = (i: number) => {
    if (authority.current.readOnly) return;
    if (onChange(motions.filter((_, j) => j !== i))) setEditingIndex((cur) => (cur == null ? cur : cur === i ? null : i < cur ? cur - 1 : cur));
  };

  const addAdjournmentRecord = () => {
    if (authority.current.readOnly) return;
    onChange([
      ...motions,
      {
        text: "Adjourn the meeting",
        outcome: "Carried",
        resolutionType: "Procedural",
        // Adjournment is privileged and carries by majority, but in practice is
        // adopted by general consent — recorded as carried with no tally. See
        // shared/proceduralMotions.ts.
        decidedBy: "consent",
        ...sectionPatchForScope(),
        sectionTitle: scopedSectionTitle || "Adjournment",
      },
    ]);
  };

  useEffect(() => {
    if (!isAdjournmentScope || adjournmentRows.length > 0) return;
    addAdjournmentRecord();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdjournmentScope, adjournmentRows.length]);

  const extras = useMemo(
    () => ({ directoryPeople, documentOptions, renderMotionAccessory }),
    [directoryPeople, documentOptions, renderMotionAccessory],
  );
  return (
    <MotionEditorExtrasContext.Provider value={extras}>
    <div onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) flushInBackground();
    }}>
      <MeetingDraftRecovery draft={recovery} label="motions" onRestore={saveController.restore} disabled={readOnly || saveState.saveState !== "saved" || adding || sectionScope != null} disabledReason={sectionScope != null ? "Open the Motions tab to restore and review the complete motion list." : undefined} />
      <MeetingDraftRecovery draft={newMotionRecovery} label="new motion" onRestore={(payload) => {
        saveController.restore({ value: [...payload.baseline.value, payload.value], baseline: payload.baseline.baseline });
        if (recovery.journal?.getSnapshot().savedOnDevice) newMotionRecovery.journal?.discardCurrent();
      }} disabled={readOnly || saveState.saveState !== "saved" || adding || sectionScope != null} disabledReason={sectionScope != null ? "Open the Motions tab to restore and review the complete motion list." : undefined} />
      {saveState.recovered && <div className="flag flag--warn" role="status">
        <p>Review the recovered motions before saving. Their original server version is kept for conflict checking.</p>
        <button type="button" className="btn-action" disabled={readOnly} onClick={() => { void saveController.saveRecovered().catch(() => undefined); }}>Save recovered draft</button>
        <button type="button" className="btn-action" onClick={saveController.useLatestServer}>Discard restored motions</button>
      </div>}
      {saveState.saveState === "error" && (
        <div className="flag flag--warn" role="alert">
          <p>{saveState.error} Your motion changes are still shown below.</p>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="btn-action" disabled={readOnly} onClick={flushInBackground}>Retry motion save</button>
            <button type="button" className="btn-action" onClick={async () => {
              const discard = await confirm({
                title: "Load the latest saved motions?",
                message: "This replaces your unsaved motion changes with the latest saved list. Copy any text you want to keep before continuing.",
                confirmLabel: "Load saved motions",
                tone: "warn",
              });
              if (discard) saveController.useLatestServer();
            }}>Load saved motions</button>
          </div>
        </div>
      )}
      {(saveState.saveState === "saving" || saveState.saveState === "pending") && (
        <p className="muted" role="status">{saveState.saveState === "saving" ? "Saving motions…" : "Unsaved motion changes"}</p>
      )}
      {businessMotionRows.length === 0 && !adding && (
        <div className="muted">
          {isAdjournmentScope
            ? "Adjournment is tracked as a procedural motion below."
            : sectionScope != null
            ? "No motions assigned to this agenda item yet."
            : "No business motions recorded yet."}
        </div>
      )}

      {businessMotionRows.map(({ motion: m, index: i }) => (
        <MotionRow
          key={i}
          anchorId={`motion-${i}`}
          motion={m}
          number={numbers[i]}
          readOnly={readOnly}
          canApproveAdoption={can("minutes:approve")}
          nameOptions={nameOptions}
          directorNames={directorNames}
          people={people}
          agendaSections={agendaSections}
          adoptionTargets={adoptionTargets}
          expanded={editingIndex === i}
          onSetExpanded={(next) => setEditingIndex(next ? i : null)}
          onPatch={(diff) => patch(i, diff)}
          onSetVote={(k, n) => setVote(i, k, n)}
            voteNotice={voteNotice?.index === i ? voteNotice.text : undefined}
          onDelete={() => deleteMotionAt(i)}
          onAddToBacklog={onAddToBacklog ? () => onAddToBacklog(m, i) : undefined}
        />
      ))}

      {!readOnly && !adding && !hideInlineAdd && editingIndex == null && (
        <div className="motion-add-before-adjournment">
          <button className="btn-action" onClick={beginAdding}>
            <Plus size={12} /> Add motion
          </button>
        </div>
      )}

      {!readOnly && adding && (
        <div className="motion motion-draft" style={{ borderColor: "var(--accent)" }}>
          <div className="motion-draft__header">
            <div>
              <strong>Add motion</strong>
              <div className="muted">Record the wording first, then capture movers and outcome.</div>
            </div>
            <div className="motion-draft__actions">
              <button className="btn-action" onClick={() => { setAdding(false); resetDraft(); }}>
                <X size={12} /> Cancel
              </button>
              <button className="btn-action btn-action--primary" onClick={saveDraft} disabled={!draft.text.trim() || draftIssues.length > 0 || (!!draft.adoptsMinutesId && draft.outcome === "Carried" && !can("minutes:approve"))}>
                <Check size={12} /> Add
              </button>
            </div>
          </div>

          <div className="motion-draft__motion-field">
            <input
              className="input motion-draft__name-input"
              autoFocus
              value={draft.name ?? ""}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              placeholder="Motion name — e.g. Approve 2024–25 financial statements"
              aria-label="New motion name"
            />
            <textarea
              className="textarea"
              value={draft.text}
              onChange={(e) => setDraft({ ...draft, text: e.target.value })}
              placeholder="Details — extra context, e.g. That the board approve the 2024–25 financial statements as presented."
              aria-label="Details"
            />
          </div>

          <details className="motion-draft__details">
            <summary className="motion-draft__details-summary">Details</summary>
            <div className="motion-draft__grid">
              <Field label="Moved by">
              <MotionPersonField
                role="movedBy"
                motion={draft}
                nameOptions={nameOptions}
                people={people}
                onPatch={(diff) => updateDraftPerson("movedBy", String(diff.movedBy ?? ""), diff)}
                placeholder="Start typing…"
                ariaLabel="New motion mover"
              />
            </Field>
            <Field label="Seconded by">
              <MotionPersonField
                role="secondedBy"
                motion={draft}
                nameOptions={nameOptions}
                people={people}
                onPatch={(diff) => updateDraftPerson("secondedBy", String(diff.secondedBy ?? ""), diff)}
                placeholder="Optional"
                ariaLabel="New motion seconder"
              />
            </Field>

            <Field label="Resolution type">
              <ResolutionTypeSelect
                value={draft.resolutionType ?? "Ordinary"}
                onChange={(resolutionType) => setDraft({ ...draft, resolutionType })}
                size="sm"
              />
            </Field>

            {agendaSections.length > 0 && (
              <Field label="Agenda item">
                <Select
                  value={draft.sectionIndex == null ? "" : String(draft.sectionIndex)}
                  onChange={(value) => setDraft((current) => ({ ...current, ...motionSectionPatch(value, agendaSections) }))}
                  options={agendaSectionOptions(agendaSections)}
                  size="sm"
                />
              </Field>
            )}

            {adoptionTargets.length > 0 && (
              <Field label="Adopts minutes of" hint="When this motion carries, the linked minutes are marked approved automatically.">
                <Select
                  value={draft.adoptsMinutesId ?? ""}
                  onChange={(value) => setDraft({ ...draft, adoptsMinutesId: value || undefined })}
                  options={adoptionTargetOptions(adoptionTargets, draft.adoptsMinutesId)}
                  size="sm"
                />
              </Field>
            )}

            <OutcomePicker stretch canCarry={!draft.adoptsMinutesId || can("minutes:approve")} value={draft.outcome} onChange={(v) => setDraft({ ...draft, outcome: v })} />
            {draftIssues.length > 0 && (
              <div role="alert" data-testid="motion-draft-vote-issues">
                {draftIssues.map((issue) => <p key={issue} className="field__error" style={{ margin: "4px 0" }}>{issue}</p>)}
                {motionOutcomeConsistencyIssues(draft).length > 0 && (
                  <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
                    <Field label="Decided by">
                      <Select
                        value={draft.decidedBy && draft.decidedBy !== "vote" ? draft.decidedBy : ""}
                        onChange={(value) => setDraft({ ...draft, decidedBy: (value || undefined) as DecidedBy | undefined })}
                        options={[{ value: "", label: "Recorded vote" }, ...(["consent", "chair_ruling"] as DecidedBy[]).map((id) => ({ value: id, label: DECIDED_BY_LABELS[id] }))]}
                        size="sm"
                      />
                    </Field>
                    <Field label="Override note" className="field--grow">
                      <input className="input" value={draft.outcomeOverrideNote ?? ""} onChange={(event) => setDraft({ ...draft, outcomeOverrideNote: event.target.value })} />
                    </Field>
                  </div>
                )}
              </div>
            )}

            <div className="motion-draft__votes">
              <div className="motion-draft__vote-row">
                <VoteStepper
                  label="For"
                  value={draft.votesFor ?? 0}
                  onChange={(n) => setDraft((current) => ({ ...current, votesFor: n }))}
                  tone="success"
                />
                <VoteStepper
                  label="Against"
                  value={draft.votesAgainst ?? 0}
                  onChange={(n) => setDraft((current) => ({ ...current, votesAgainst: n }))}
                  tone="danger"
                />
                <VoteStepper
                  label="Abstain"
                  value={draft.abstentions ?? 0}
                  onChange={(n) => setDraft((current) => ({ ...current, abstentions: n }))}
                  tone="warn"
                />
              </div>
            </div>
          </div>
          </details>
        </div>
      )}

      {(sectionScope == null || isAdjournmentScope) && (
      <div className="motion-adjournment">
        <div className="motion-adjournment__head">
          <div>
            <strong>Adjournment</strong>
            <div className="muted">Procedural close of the meeting.</div>
          </div>
          {!readOnly && !adjournmentRows.length && (
            <button className="btn-action" type="button" onClick={addAdjournmentRecord}>
              <Plus size={12} /> Add adjournment record
            </button>
          )}
        </div>
        {adjournmentRows.map(({ motion: m, index: i }) => (
          <MotionRow
            key={`adjournment-${i}`}
            motion={m}
            readOnly={readOnly}
            canApproveAdoption={can("minutes:approve")}
            nameOptions={nameOptions}
            directorNames={directorNames}
            people={people}
            agendaSections={agendaSections}
            procedural
            expanded={editingIndex === i}
            onSetExpanded={(next) => setEditingIndex(next ? i : null)}
            onPatch={(diff) => patch(i, diff)}
            onSetVote={(k, n) => setVote(i, k, n)}
            voteNotice={voteNotice?.index === i ? voteNotice.text : undefined}
            onDelete={() => deleteMotionAt(i)}
          />
        ))}
      </div>
      )}
    </div>
    </MotionEditorExtrasContext.Provider>
  );
});

/** A11: link a retained dissent report from the documents offered to the editor. */
function DissentDocumentField({ value, onChange }: { value?: string; onChange: (value: string | undefined) => void }) {
  const { documentOptions } = useContext(MotionEditorExtrasContext);
  if (!documentOptions?.length && !value) return null;
  const options = [
    { value: "", label: "None" },
    ...(documentOptions ?? []),
    ...(value && !(documentOptions ?? []).some((option) => option.value === value) ? [{ value, label: "Linked document" }] : []),
  ];
  return (
    <Field label="Dissent report" hint="A dissenting director's written statement, if one is kept on file.">
      <Select value={value ?? ""} onChange={(next) => onChange(next || undefined)} options={options} searchable aria-label="Dissent report document" />
    </Field>
  );
}

/**
 * One- or two-line summary under a collapsed motion (MA-3): a named motion
 * still shows its wording, and every motion shows who moved and seconded it,
 * so the collapsed card says what was decided without opening it.
 */
function motionMoverSummary(motion: Pick<Motion, "movedBy" | "secondedBy" | "movedByMemberId" | "movedByDirectorId" | "secondedByMemberId" | "secondedByDirectorId">, people: MotionPerson[] = []): string {
  const parts: string[] = [];
  if (motion.movedBy?.trim()) parts.push(`Moved by ${motionPersonDisplayName(motion.movedBy, people, { memberId: motion.movedByMemberId, directorId: motion.movedByDirectorId })}`);
  if (motion.secondedBy?.trim()) parts.push(`seconded by ${motionPersonDisplayName(motion.secondedBy, people, { memberId: motion.secondedByMemberId, directorId: motion.secondedByDirectorId })}`);
  if (!parts.length) return "";
  const joined = parts.join(", ");
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}

function MotionCollapsedSummary({ motion, people, showWording }: { motion: Motion; people: MotionPerson[]; showWording: boolean }) {
  const wording = showWording ? plainMotionWording(motion.text) : "";
  const movers = motionMoverSummary(motion, people);
  if (!wording && !movers) return null;
  return (
    <div className="motion__summary" data-testid="motion-collapsed-summary">
      {wording && <p className="motion__summary-wording">{wording}</p>}
      {movers && <p className="motion__summary-movers muted">{movers}</p>}
    </div>
  );
}

function plainMotionWording(text: string | undefined) {
  return String(text ?? "")
    .replace(/[*_`#>]+/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function MotionRow({
  motion,
  readOnly = false,
  canApproveAdoption = false,
  nameOptions,
  directorNames,
  people,
  agendaSections,
  adoptionTargets = [],
  procedural = false,
  expanded = false,
  onSetExpanded,
  onPatch,
  onSetVote,
  onDelete,
  onAddToBacklog,
  anchorId,
  voteNotice,
  number = null,
}: {
  motion: Motion;
  readOnly?: boolean;
  canApproveAdoption?: boolean;
  nameOptions: string[];
  directorNames: string[];
  people: MotionPerson[];
  agendaSections: Array<string | MotionAgendaSection>;
  adoptionTargets?: MotionAdoptionTarget[];
  procedural?: boolean;
  expanded?: boolean;
  onSetExpanded?: (next: boolean) => void;
  onPatch: (diff: Partial<Motion>) => void;
  onSetVote: (k: "votesFor" | "votesAgainst" | "abstentions", next: number) => void;
  onDelete: () => void;
  onAddToBacklog?: () => void | Promise<void>;
  /** DOM id for scroll-to deep-linking (e.g. from the Motions master page). */
  anchorId?: string;
  /** Shown when a tally change reset the recorded outcome (G-04). */
  voteNotice?: string;
  /** Display number (`motionNumbers`); null for the adjournment, which has its own heading. */
  number?: number | null;
}) {
  const { renderMotionAccessory } = useContext(MotionEditorExtrasContext);
  const [showRemoveDialog, setShowRemoveDialog] = useState(false);
  const [pendingOverrideOutcome, setPendingOverrideOutcome] = useState<string | null>(null);
  const confirm = useConfirm();
  // The rich editor reports changes after a short delay; "Done" right after
  // typing used to close it first and drop the last edit.
  const detailsRef = useRef<MarkdownEditorHandle | null>(null);
  const finishEditing = () => {
    const latest = (detailsRef.current?.getMarkdown() ?? motion.text ?? "").trimEnd();
    if (latest !== motion.text) onPatch({ text: latest });
    onSetExpanded?.(false);
  };

  const tone =
    motion.outcome === "Carried" ? "success" :
    motion.outcome === "Defeated" ? "danger" :
    motion.outcome === "Pending" ? "warn" : "warn";
  const isPending = motion.outcome === "Pending";
  const assignedAgendaLabel = agendaLabelForMotion(motion, agendaSections);
  const selectedAgendaIndex = assignedSectionIndexForMotion(motion, agendaSections);
  // Heuristic: title is "long" when it has more than ~80 chars or contains an
  // unbroken run of >30 non-space chars (URLs, ids, junk strings). When that's
  // the case, the action buttons stack below the title so the title gets the
  // full card width to breathe instead of wrapping inside a narrow column.
  // Most seeded/imported motions only carry `text` (the full wording); `name`
  // is an optional short label added later. When there's no name, fall back to
  // showing the wording so the headline isn't blank. Because the wording can be
  // long, the fallback renders as a wrapping, tap-to-edit heading rather than
  // the single-line name input (which would clip on narrow screens).
  const hasName = !!motion.name?.trim();
  // Keep the name input while it has focus: clearing the name to retype it
  // used to swap the input for the wording headline mid-edit.
  const [nameFocused, setNameFocused] = useState(false);
  const showTextHeadline = !expanded && !hasName && !nameFocused && !!motion.text?.trim();
  const titleText = hasName ? motion.name! : (motion.text ?? "");
  const isLongTitle =
    titleText.length > 80 ||
    titleText.split(/\s+/).some((word) => word.length > 30);

  const motionHasContent =
    !!motion.name?.trim() ||
    !!motion.text?.trim() ||
    !!motion.movedBy?.trim() ||
    !!motion.secondedBy?.trim() ||
    (motion.votesFor ?? 0) > 0 ||
    (motion.votesAgainst ?? 0) > 0 ||
    (motion.abstentions ?? 0) > 0 ||
    (motion.outcome != null && motion.outcome !== "Pending");

  const handleRemoveClick = async () => {
    // Attached motions deserve an unlink-vs-delete prompt so users don't
    // accidentally lose the motion when they just wanted to detach it from
    // an agenda item. Empty unattached motions delete with no prompt.
    if (selectedAgendaIndex != null) {
      setShowRemoveDialog(true);
      return;
    }
    if (!motionHasContent) {
      onDelete();
      return;
    }
    const ok = await confirm({
      title: "Delete this motion?",
      message: "The motion text, votes, and outcome will be removed.",
      confirmLabel: "Delete motion",
      tone: "danger",
    });
    if (ok) onDelete();
  };

  const setOutcomeWithReview = async (outcome: Motion["outcome"]) => {
    // G-04: an outcome that contradicts the recorded tally needs an explicit
    // consensus / chair's-ruling override with a note.
    if (motionOutcomeConsistencyIssues({ ...motion, outcome }).length && !hasOutcomeOverride({ ...motion, outcome })) {
      setPendingOverrideOutcome(outcome);
      return;
    }
    setPendingOverrideOutcome(null);
    const gaps = motionCompletionGaps({ ...motion, outcome });
    if (gaps.length) {
      const ok = await confirm({
        title: "Record an incomplete motion outcome?",
        message: `This decided motion is missing ${gaps.join(", ")}. You can record it now, but final minutes export will remain blocked until those fields are complete.`,
        confirmLabel: "Record incomplete outcome",
        tone: "warn",
      });
      if (!ok) return;
    }
    onPatch({ outcome });
  };

  if (readOnly) {
    return (
      <div id={anchorId} className="motion">
        <details open={expanded}>
          <summary className="motion__head">
            {number != null && <span className="motion__number">{motionNumberLabel(number)}</span>}
            <strong>{titleText || "Untitled motion"}</strong>
            <Badge tone={tone as any}>{motion.outcome}</Badge>
            {renderMotionAccessory?.(motion, number)}
          </summary>
          <div style={{ marginTop: 10 }}>
            <MarkdownEditor rows={4} value={motion.text} onChange={() => {}} readOnly />
            {motion.movedBy && <p>Moved by {motionPersonDisplayName(motion.movedBy, people, { memberId: motion.movedByMemberId, directorId: motion.movedByDirectorId })}</p>}
            {motion.secondedBy && <p>Seconded by {motionPersonDisplayName(motion.secondedBy, people, { memberId: motion.secondedByMemberId, directorId: motion.secondedByDirectorId })}</p>}
            <p>{motion.resolutionType || "Ordinary"} · For {motion.votesFor ?? 0} · Against {motion.votesAgainst ?? 0} · Abstain {motion.abstentions ?? 0}</p>
            {motion.decidedBy && <p>Decided by {DECIDED_BY_LABELS[motion.decidedBy]}</p>}
            {assignedAgendaLabel && <p>Agenda item: {assignedAgendaLabel}</p>}
            {motion.adoptsMinutesId && <p>Adopts minutes of: {adoptionTargets.find(target => target.id === motion.adoptsMinutesId)?.label || motion.adoptsMinutesId}</p>}
            {(motion.abstainedBy ?? []).length > 0 && <p>Abstained: {motion.abstainedBy!.map((row) => row.name).join(", ")}</p>}
            {(motion.opposedBy ?? []).length > 0 && <p>Opposed / dissent: {motion.opposedBy!.map((row) => row.name).join(", ")}</p>}
            {motion.sourceOutcomeText && <p>Outcome as written in the source: “{motion.sourceOutcomeText}”</p>}
            {motion.outcomeOverrideNote && <p>Outcome override: {motion.outcomeOverrideNote}</p>}
            {(motion.tags ?? []).length > 0 && <p>Tags: {motion.tags!.join(", ")}</p>}
          </div>
        </details>
        {!expanded && <MotionCollapsedSummary motion={motion} people={people} showWording={hasName} />}
        <VoteProgress motion={motion} />
      </div>
    );
  }

  return (
    <div
      id={anchorId}
      className="motion"
      style={isPending ? { borderStyle: "dotted", borderColor: "var(--warn)" } : undefined}
    >
      <div className={`motion__head${isLongTitle ? " motion__head--stacked" : ""}`}>
        <div className="motion__head-main">
          {number != null && <span className="motion__number">{motionNumberLabel(number)}</span>}
          {showTextHeadline ? (
            <div
              className="motion__name-input motion__name-display"
              role="button"
              tabIndex={0}
              title="Edit motion"
              onClick={() => onSetExpanded?.(true)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSetExpanded?.(true);
                }
              }}
            >
              {motion.text}
            </div>
          ) : (
            <input
              className="motion__name-input"
              value={motion.name ?? ""}
              onChange={(event) => onPatch({ name: event.target.value })}
              onFocus={() => setNameFocused(true)}
              onBlur={() => setNameFocused(false)}
              placeholder="Motion name"
              aria-label={`Motion name for ${titleText.trim() || "untitled motion"}`}
            />
          )}
          <div className="motion__meta motion__meta--inline">
            {!expanded && <Badge tone={tone as any}>{motion.outcome}</Badge>}
            {renderMotionAccessory?.(motion, number)}
            {motion.motionId && <UnsupportedDetailsBadge table="motions" id={motion.motionId} />}
          </div>
        </div>
        <div className="motion__actions">
          <div className="motion__action-strip">
            {isPending && !expanded && (
              <>
                <button
                  className="btn-action btn-action--success"
                  onClick={() => { void setOutcomeWithReview("Carried"); }}
                  disabled={!!motion.adoptsMinutesId && !canApproveAdoption}
                  title="Record as Carried"
                >
                  <Check size={12} />
                  <span className="btn-action__label">Carried</span>
                </button>
                <button
                  className="btn-action btn-action--danger"
                  onClick={() => { void setOutcomeWithReview("Defeated"); }}
                  title="Record as Defeated"
                >
                  <X size={12} />
                  <span className="btn-action__label">Defeated</span>
                </button>
                <button
                  className="btn-action btn-action--warn"
                  onClick={() => onPatch({ outcome: "Tabled" })}
                  title="Record as Tabled"
                >
                  <DinnerTableIcon size={12} />
                  <span className="btn-action__label">Tabled</span>
                </button>
              </>
            )}
            {onAddToBacklog && isPostponedOutcome(motion.outcome) && (
              <button className="btn-action" onClick={onAddToBacklog} title="Add to motion backlog">
                <Plus size={12} />
                <span className="btn-action__label">Add to backlog</span>
              </button>
            )}
            {!expanded && (
              <button
                className="btn-action"
                onClick={() => onSetExpanded?.(true)}
                title="Edit motion"
              >
                <Pencil size={12} />
                <span className="btn-action__label">Edit</span>
              </button>
            )}
            {selectedAgendaIndex != null && (
              <Tooltip content="Unlink from agenda item">
                <button
                  className="btn-action"
                  onClick={() => onPatch({ sectionIndex: undefined, sectionTitle: undefined })}
                  aria-label="Unlink motion from agenda item"
                >
                  <Unlink size={12} />
                </button>
              </Tooltip>
            )}
            <Tooltip content="Remove motion">
              <button className="btn-action" onClick={handleRemoveClick} aria-label="Remove motion">
                <Trash2 size={12} />
              </button>
            </Tooltip>
          </div>
          {!expanded && (
            <div className="motion__meta motion__meta--actions">
              <Badge tone={tone as any}>{motion.outcome}</Badge>
            </div>
          )}
        </div>
      </div>

      {!expanded && <MotionCollapsedSummary motion={motion} people={people} showWording={hasName} />}

      <VoteProgress motion={motion} />

      {expanded && (
        <div style={{ marginTop: 10, borderTop: "1px dashed var(--border)", paddingTop: 10 }}>
          <Field label="Details">
            <MarkdownEditor ref={detailsRef} rows={4} value={motion.text} onChange={(markdown) => onPatch({ text: markdown })} />
          </Field>
          <div className="row mobile-pair" style={{ gap: 12 }}>
            <Field label="Moved by">
              <MotionPersonField
                role="movedBy"
                motion={motion}
                nameOptions={nameOptions}
                people={people}
                onPatch={onPatch}
                ariaLabel={`Mover for ${titleText.trim() || "untitled motion"}`}
              />
            </Field>
            <Field label="Seconded by">
              <MotionPersonField
                role="secondedBy"
                motion={motion}
                nameOptions={nameOptions}
                people={people}
                onPatch={onPatch}
                ariaLabel={`Seconder for ${titleText.trim() || "untitled motion"}`}
              />
            </Field>
          </div>
          <Field label="Resolution type">
            <ResolutionTypeSelect
              value={motion.resolutionType ?? "Ordinary"}
              onChange={(resolutionType) => onPatch({ resolutionType })}
            />
          </Field>
          <DecidedByPicker
            motion={motion}
            onChange={(decidedBy) => {
              // Adoption by general consent / automatic close carries by
              // definition — flip a not-yet-decided motion to Carried so the
              // record isn't left as Pending with no tally to explain it.
              const patch: Partial<Motion> = { decidedBy };
              if (
                isDecidedWithoutVote(decidedBy) &&
                motion.outcome !== "Carried" &&
                motion.outcome !== "Defeated"
              ) {
                patch.outcome = "Carried";
              }
              onPatch(patch);
            }}
          />
          {agendaSections.length > 0 && (
            <Field label="Agenda item">
              <Select
                value={selectedAgendaIndex == null ? "" : String(selectedAgendaIndex)}
                onChange={(value) => onPatch(motionSectionPatch(value, agendaSections))}
                options={agendaSectionOptions(agendaSections)}
              />
            </Field>
          )}
          {(adoptionTargets.length > 0 || motion.adoptsMinutesId) && (
            <Field label="Adopts minutes of" hint="When this motion carries, the linked minutes are marked approved automatically.">
              <Select
                value={motion.adoptsMinutesId ?? ""}
                onChange={(value) => onPatch({ adoptsMinutesId: value || undefined })}
                options={adoptionTargetOptions(adoptionTargets, motion.adoptsMinutesId)}
              />
            </Field>
          )}
          <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
            <NamedPeopleField label="Abstained (named)" value={motion.abstainedBy} onChange={(abstainedBy) => onPatch({ abstainedBy })} nameOptions={nameOptions} />
            <NamedPeopleField label="Opposed / dissent recorded" value={motion.opposedBy} onChange={(opposedBy) => onPatch({ opposedBy })} nameOptions={nameOptions} />
          </div>
          <DissentDocumentField value={motion.dissentDocumentId} onChange={(dissentDocumentId) => onPatch({ dissentDocumentId })} />
          {motion.sourceOutcomeText && (
            <p className="muted" style={{ margin: "4px 0", fontSize: 12 }} data-testid="motion-source-outcome">
              Outcome as written in the source: “{motion.sourceOutcomeText}”
            </p>
          )}
          <OutcomePicker stretch canCarry={!motion.adoptsMinutesId || canApproveAdoption} value={motion.outcome} onChange={(v) => { void setOutcomeWithReview(v); }} />
          {pendingOverrideOutcome && (
            <OutcomeOverridePanel
              motion={motion}
              outcome={pendingOverrideOutcome}
              onApply={(diff) => { setPendingOverrideOutcome(null); onPatch(diff); }}
              onCancel={() => setPendingOverrideOutcome(null)}
            />
          )}
          {voteNotice && <p className="field__error" role="status" data-testid="motion-vote-notice" style={{ margin: "4px 0" }}>{voteNotice}</p>}
          {motion.outcomeOverrideNote && !pendingOverrideOutcome && (
            <p className="muted" style={{ margin: "4px 0", fontSize: 12 }}>Outcome override ({DECIDED_BY_LABELS[(motion.decidedBy as DecidedBy) ?? "consent"] ?? motion.decidedBy}): {motion.outcomeOverrideNote}</p>
          )}
          <div className="row" style={{ gap: 12, alignItems: "flex-end" }}>
            <VoteStepper label="For" value={motion.votesFor ?? 0} onChange={(n) => onSetVote("votesFor", n)} tone="success" />
            <VoteStepper label="Against" value={motion.votesAgainst ?? 0} onChange={(n) => onSetVote("votesAgainst", n)} tone="danger" />
            <VoteStepper label="Abstain" value={motion.abstentions ?? 0} onChange={(n) => onSetVote("abstentions", n)} tone="warn" />
          </div>
          <Field label="Labels" hint="Tag this motion for filtering on the Motions page (e.g. finance, bylaws). Routine labels are added automatically.">
            <div className="row" style={{ gap: 4, flexWrap: "wrap", alignItems: "center" }}>
              {(motion.tags ?? []).map((tag) => (
                <Badge key={tag} tone="neutral">
                  <span className="row" style={{ gap: 2, alignItems: "center" }}>
                    {tag}
                    <button
                      className="btn btn--ghost btn--icon"
                      style={{ padding: 0, height: 14 }}
                      aria-label={`Remove label ${tag}`}
                      onClick={() => onPatch({ tags: (motion.tags ?? []).filter((t) => t !== tag) })}
                    >
                      <X size={10} />
                    </button>
                  </span>
                </Badge>
              ))}
              <input
                className="input input--compact"
                style={{ width: 120, height: 24 }}
                placeholder="Add label…"
                aria-label="Add label"
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  const value = event.currentTarget.value.trim().toLowerCase();
                  event.currentTarget.value = "";
                  if (value && !(motion.tags ?? []).includes(value)) {
                    onPatch({ tags: [...(motion.tags ?? []), value] });
                  }
                }}
              />
            </div>
          </Field>
          <div className="row" style={{ gap: 6, justifyContent: "flex-end", marginTop: 10 }}>
            <button className="btn-action btn-action--primary" onClick={finishEditing}>
              <Check size={12} /> Done
            </button>
          </div>
        </div>
      )}
      <Modal
        open={showRemoveDialog}
        onClose={() => setShowRemoveDialog(false)}
        title="Remove motion?"
        size="md"
        footer={
          <>
            <button className="btn" onClick={() => setShowRemoveDialog(false)}>Cancel</button>
            <button
              className="btn btn--accent"
              onClick={() => {
                setShowRemoveDialog(false);
                onPatch({ sectionIndex: undefined, sectionTitle: undefined });
              }}
            >
              Unlink
            </button>
            <button
              className="btn btn--danger"
              onClick={() => {
                setShowRemoveDialog(false);
                onDelete();
              }}
            >
              Delete
            </button>
          </>
        }
      >
        <p>
          This motion is attached to <strong>{assignedAgendaLabel || "an agenda item"}</strong>.
          Unlink it to keep the motion on the meeting without an agenda assignment, or delete it
          to remove the motion entirely.
        </p>
      </Modal>
    </div>
  );
}

export function motionPersonDisplayName(
  value: string | undefined,
  people: MotionPerson[],
  ids: { memberId?: string; directorId?: string } = {},
) {
  return resolveMotionPerson(value, people, ids)?.name ?? value ?? "";
}

function motionPersonPatch(prefix: "movedBy" | "secondedBy", person: MotionPerson | null): Partial<Motion> {
  return {
    [`${prefix}MemberId`]: person?.kind === "member" ? person.id : undefined,
    [`${prefix}DirectorId`]: person?.kind === "director" ? person.id : undefined,
  } as Partial<Motion>;
}

function motionSectionPatch(value: string, agendaSections: Array<string | MotionAgendaSection>): Partial<Motion> {
  if (value === "") {
    return { sectionIndex: undefined, sectionTitle: undefined };
  }
  const sectionIndex = Number(value);
  if (!Number.isInteger(sectionIndex) || sectionIndex < 0 || sectionIndex >= agendaSections.length) {
    return {};
  }
  return {
    sectionIndex,
    sectionTitle: agendaSectionTitle(agendaSections[sectionIndex]) || undefined,
  };
}

function agendaLabelForMotion(motion: Motion, agendaSections: Array<string | MotionAgendaSection>) {
  const sectionIndex = assignedSectionIndexForMotion(motion, agendaSections);
  if (sectionIndex != null && agendaSections[sectionIndex]) {
    return `${sectionIndex + 1}. ${agendaSectionTitle(agendaSections[sectionIndex])}`;
  }
  return motion.sectionTitle ? `Agenda: ${motion.sectionTitle}` : "";
}

function assignedSectionIndexForMotion(motion: Motion, agendaSections: Array<string | MotionAgendaSection>) {
  if (motion.sectionIndex != null && agendaSections[motion.sectionIndex]) return motion.sectionIndex;
  if (motion.sectionTitle) {
    const titleMatch = agendaSections.findIndex((section) => normalizeMotionText(agendaSectionTitle(section)) === normalizeMotionText(motion.sectionTitle));
    if (titleMatch >= 0) return titleMatch;
  }
  const inferred = agendaSections.findIndex((section) => motionBelongsToAgendaSection(motion, section));
  return inferred >= 0 ? inferred : null;
}

function motionBelongsToAgendaSection(motion: Motion, section: string | MotionAgendaSection) {
  if (isAdjournmentMotion(motion)) return isAdjournmentSectionTitle(agendaSectionTitle(section));
  const haystackRaw = agendaSectionSearchText(section);
  const haystack = normalizeMotionText(haystackRaw);
  const motionText = normalizeMotionText(motion.text);
  if (!haystack || !motionText) return false;
  if (
    haystack.includes("agenda") &&
    /\b(approve|adopt|approval)\b/.test(motionText) &&
    motionText.includes("agenda")
  ) {
    return true;
  }
  if (
    /\b(previous )?minutes?\b/.test(haystack) &&
    /\b(approve|adopt|approval)\b/.test(motionText) &&
    /\bminutes?\b/.test(motionText)
  ) {
    return true;
  }

  const amounts = moneyAmounts(motion.text);
  if (amounts.length && !amounts.some((amount) => haystackRaw.replace(/\s+/g, "").includes(amount))) return false;
  if (haystack.includes(motionText.slice(0, 32))) return true;

  const words = motionText.split(" ").filter((word) => word.length > 3 && !["motion", "approve", "approved", "purchase", "payment", "payments"].includes(word));
  if (!words.length) return false;
  const hits = words.filter((word) => haystack.includes(word)).length;
  return hits >= Math.min(2, words.length);
}

function agendaSectionTitle(section: string | MotionAgendaSection | undefined) {
  return typeof section === "string" ? section : section?.title ?? "";
}

function agendaSectionOptions(agendaSections: Array<string | MotionAgendaSection>): SelectOption<string>[] {
  return [
    { value: "", label: "Unassigned" },
    ...agendaSections.map((section, index) => ({
      value: String(index),
      label: `${index + 1}. ${agendaSectionTitle(section) || "Untitled section"}`,
    })),
  ];
}

function adoptionTargetOptions(
  targets: MotionAdoptionTarget[],
  currentId: string | undefined,
): SelectOption<string>[] {
  const options: SelectOption<string>[] = [
    { value: "", label: "Not linked" },
    ...targets.map((target) => ({ value: target.id, label: target.label })),
  ];
  // A stored link to minutes that are no longer offered as a target (e.g. the
  // meeting was deleted) still needs to show as selected rather than blank.
  if (currentId && !targets.some((target) => target.id === currentId)) {
    options.push({ value: currentId, label: "Linked minutes (no longer on record)" });
  }
  return options;
}

function agendaSectionSearchText(section: string | MotionAgendaSection) {
  if (typeof section === "string") return section;
  return [section.title, section.discussion ?? "", ...(section.decisions ?? [])].filter(Boolean).join(" ");
}

function isAdjournmentSectionTitle(title: string) {
  return /\badjourn(?:ment|ed|s)?\b/i.test(title);
}

function moneyAmounts(text: string) {
  return String(text ?? "").match(/\$\s?\d[\d,]*(?:\.\d{2})?/g)?.map((amount) => amount.replace(/\s+/g, "")) ?? [];
}

function normalizeMotionText(value: string | undefined | null) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function resolveMotionPerson(
  value: string | undefined,
  people: MotionPerson[],
  ids: { memberId?: string; directorId?: string } = {},
) {
  if (ids.memberId || ids.directorId) {
    const id = ids.memberId ?? ids.directorId;
    const kind = ids.memberId ? "member" : "director";
    return people.find((person) => person.id === id && person.kind === kind) ?? null;
  }
  const key = normalizePersonName(value ?? "");
  if (!key) return null;
  const matches = people.filter((person) =>
    personLookupKeys(person).some((candidate) => candidate === key),
  );
  return matches.length === 1 ? matches[0] : null;
}

function personLookupKeys(person: MotionPerson) {
  const values = [person.name, ...(person.aliases ?? [])];
  const firstNames = values.map((value) => normalizePersonName(value).split(" ")[0]).filter(Boolean);
  return Array.from(new Set([...values.map(normalizePersonName), ...firstNames].filter(Boolean)));
}

function normalizePersonName(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function VoteStepper({
  label,
  value,
  onChange,
  tone,
  compact = false,
}: {
  label: string;
  value: number;
  onChange: (next: number) => void;
  tone: "success" | "danger" | "warn";
  compact?: boolean;
}) {
  return (
    <div className={`field vote-stepper${compact ? " vote-stepper--compact" : ""}`} style={{ marginBottom: 0 }}>
      <label className="field__label" style={{ color: `var(--${tone})` }}>{label}</label>
      <div className="row" style={{ gap: 4 }}>
        <button
          className="btn-action btn-action--icon vote-stepper__btn"
          onClick={() => onChange(Math.max(0, value - 1))}
          aria-label={`Decrease ${label}`}
          style={{ color: `var(--${tone})` }}
        >
          <MinusCircle size={12} />
        </button>
        <input
          className="mono vote-stepper__input"
          type="number"
          min={0}
          value={value}
          onChange={(e) => {
            const parsed = e.target.value === "" ? 0 : Number(e.target.value);
            if (Number.isFinite(parsed)) onChange(Math.max(0, parsed));
          }}
          aria-label={label}
          style={{
            width: 56, textAlign: "center",
            padding: "2px 4px",
            background: "var(--bg-subtle)",
            border: "1px solid var(--border)",
            borderRadius: 4,
            fontVariantNumeric: "tabular-nums",
            color: "inherit",
          }}
        />
        <button
          className="btn-action btn-action--icon vote-stepper__btn"
          onClick={() => onChange(value + 1)}
          aria-label={`Increase ${label}`}
          style={{ color: `var(--${tone})` }}
        >
          <PlusCircle size={12} />
        </button>
      </div>
    </div>
  );
}
