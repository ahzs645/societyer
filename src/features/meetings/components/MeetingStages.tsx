import { useLayoutEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { AudioLines, CalendarDays, Check, ChevronDown, ClipboardCheck, FileText, Gavel,
  List, NotebookPen, PackageCheck, PanelsTopLeft, Paperclip, Send, SlidersHorizontal, Sparkles } from "lucide-react";
import { Menu } from "@/components/Menu";
import { Tabs } from "@/components/primitives";
import { useInterfaceMode, useSetInterfaceMode } from "@/hooks/useInterfaceMode";
import { taskDetailHref } from "../../tasks/taskLinks";
import { visibleMeetingTabs, type MeetingDetailTabId, type MeetingRecordKind } from "../../../../shared/meetingRecordKind";

type Stage = "Prepare" | "Capture" | "Review" | "Share";
type Section = {
  id: MeetingDetailTabId;
  label: string;
  icon: typeof CalendarDays;
  stage: Stage;
  count?: number;
};
const stageIcons = { Prepare: CalendarDays, Capture: NotebookPen, Review: ClipboardCheck, Share: Send };

/** One selection, two presentations. The first available section in each group
 * opens that stage. The remaining destinations are directly accessible in the menu. */
export function MeetingStages({ kind, tab, view, materialCount, sourceCount, motionCount, onSelect }: {
  kind: MeetingRecordKind;
  tab: MeetingDetailTabId;
  view?: string | null;
  materialCount: number;
  sourceCount: number;
  motionCount: number;
  onSelect: (tab: MeetingDetailTabId, also?: Record<string, string>) => unknown;
}) {
  const mode = useInterfaceMode();
  const setMode = useSetInterfaceMode();
  const { t } = useTranslation();
  const navigation = useRef<HTMLElement>(null);
  const restoreFocus = useRef(false);
  function switchView() {
    restoreFocus.current = true;
    setMode(mode === "simple" ? "advanced" : "simple");
  }
  useLayoutEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    navigation.current?.querySelector<HTMLButtonElement>('[aria-selected="true"], [aria-current="step"]')?.focus({ preventScroll: true });
  }, [mode]);

  const allowed = visibleMeetingTabs(kind);
  const sections: Section[] = [
    { id: "overview", label: "Overview", icon: CalendarDays, stage: "Prepare" },
    { id: "package", label: "Materials", icon: PackageCheck, stage: "Prepare", count: materialCount },
    { id: "capture", label: "Working notes", icon: NotebookPen, stage: "Capture" },
    { id: "notes", label: "Notes", icon: NotebookPen, stage: "Capture" },
    { id: "transcript", label: "Transcript", icon: AudioLines, stage: "Capture" },
    { id: "sources", label: "Sources", icon: Paperclip, stage: "Capture", count: sourceCount },
    { id: "minutes", label: "Agenda & minutes", icon: ClipboardCheck, stage: "Review" },
    { id: "motions", label: "Motions", icon: Gavel, stage: "Review", count: motionCount },
    { id: "export", label: "Export", icon: Send, stage: "Share" },
    { id: "share", label: "Recap", icon: FileText, stage: "Share" },
  ];
  const visible = sections.filter(item => allowed.includes(item.id));
  if (mode === "advanced") {
    return <nav ref={navigation} className="meeting-navigation meeting-navigation--advanced" aria-label="Meeting workflow">
      <Tabs<MeetingDetailTabId> tabRoles ariaLabel="Meeting sections" value={tab} onChange={id => onSelect(id)}
        items={visible.map(({ id, label, count, icon: Icon }) => ({ id, label, count: count || undefined, icon: <Icon size={15} /> }))} />
      <button className="meeting-navigation__switch" type="button" aria-label={t("interfaceMode.switchSimple")}
        title={t("interfaceMode.switchSimple")} onClick={switchView}><PanelsTopLeft size={16} /></button>
    </nav>;
  }
  const reviewNotes = tab === "notes" && (view === "ai" || view === "actions");
  const current = visible.find(item => item.id === tab);
  const active = reviewNotes ? "Review" : current?.stage;
  const groups = (Object.keys(stageIcons) as Stage[]).map(stage => {
    const items = visible.filter(item => item.stage === stage).map(item => ({
      id: item.id, label: item.label, icon: item.icon, count: item.count,
      selected: !reviewNotes && item.id === tab,
      open: () => onSelect(item.id, item.id === "notes" ? { view: "notes" } : undefined),
    }));
    if (stage === "Review" && kind === "notes") {
      items.push({ id: "notes", label: "AI notes & actions", icon: Sparkles, count: undefined,
        selected: reviewNotes, open: () => onSelect("notes", { view: "ai" }) });
    }
    return { stage, items };
  }).filter(group => group.items.length);

  const secondary = groups.find(group => group.stage === active)?.items.slice(1).find(item => item.selected);
  return <nav ref={navigation} className="meeting-navigation meeting-navigation--simple" aria-label="Meeting workflow">
    {groups.map(({ stage, items }) => {
      const Icon = stageIcons[stage];
      return <button key={stage} type="button" className="meeting-navigation__stage"
        aria-current={active === stage ? "step" : undefined} onClick={items[0].open}>
        <Icon aria-hidden="true" size={16} />{stage}
      </button>;
    })}
    <Menu menuClassName="meeting-sections-menu" label="Meeting sections" sheetTitle="Meeting sections" align="right" minWidth={240}
      trigger={<button type="button" className="meeting-navigation__switch"
        aria-label={secondary ? `Meeting sections, viewing ${secondary.label}` : "Meeting sections"}>
        <List aria-hidden="true" size={17} /><span>{secondary?.label ?? "Sections"}</span><ChevronDown size={13} aria-hidden="true" />
      </button>}
      sections={[
        ...groups.map(({ stage, items }) => ({
          id: stage, label: stage,
          items: items.map(({ id, icon: Icon, label, count, selected, open }) => ({
            id: stage + id, label, icon: <Icon size={15} />, onSelect: open,
            right: selected ? <Check aria-label="Current section" size={15} /> : count || undefined,
          })),
        })),
        { id: "mode", items: [{ id: "advanced", icon: <SlidersHorizontal size={15} />,
          label: t("interfaceMode.switchAdvanced"), onSelect: switchView }] },
      ]} />
  </nav>;
}

/** Only an explicit follow-up can supply a working meeting's history. */
export function MeetingBrief({ prior, minutes, tasks }: { prior: any; minutes: any; tasks: any[] }) {
  const formal = (prior.recordKind ?? "minutes") === "minutes";
  const decisions: string[] = formal ? [...(minutes?.decisions ?? []), ...(minutes?.sections ?? []).flatMap(s => s.decisions ?? [])] : prior.notesDraft?.decisions ?? [];
  const deferred = (minutes?.motionSnapshots ?? minutes?.motions ?? []).filter(m => /deferred|tabled/i.test(m.outcome));
  const open = tasks.filter(task => !/^(done|completed|cancelled|closed)$/i.test(task.status));
  const actions = (formal ? minutes?.actionItems : prior.noteActionItems) ?? [];
  const outstanding = actions.filter(item => !item.taskId && !item.done && !["completed","cancelled"].includes(item.status));
  return <section className="card meeting-brief">
    <div className="card__head"><h2 className="card__title">From the previous meeting</h2>
      <Link to={`/app/meetings/${prior._id}`}>{prior.title} · {String(prior.scheduledAt).slice(0,10)}</Link>
    </div>
    <div className="card__body">
      <div><strong>{formal ? (minutes?.approvedAt ? "Approved decisions" : "Draft decisions") : "Decisions to confirm"}</strong>
        <ul>{decisions.slice(0,5).map((text,i) => <li key={i}>{text}</li>)}</ul>
        {!decisions.length && <span className="muted">No recorded decisions</span>}
      </div>
      <div><strong>Open business</strong><ul>
        {open.map(task => <li key={task._id}><Link to={taskDetailHref(task._id)}>{task.title}</Link>{task.dueDate && " · " + task.dueDate}</li>)}
        {outstanding.map((item,i) => <li key={i}>{item.text}{item.assignee && " · " + item.assignee}</li>)}
        {deferred.map((m,i) => <li key={`m${i}`}>{m.outcome} · {m.text}</li>)}
      </ul>
      {!open.length && !outstanding.length && !deferred.length && <span className="muted">No open items</span>}</div>
    </div>
  </section>;
}
