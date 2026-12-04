import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, Link2, Maximize2, Minimize2, MoreHorizontal } from "lucide-react";
import { Drawer } from "../../../components/ui";
import { Menu, type MenuItem } from "../../../components/Menu";
import { Tooltip } from "../../../components/Tooltip";
import { ShortcutHint } from "../../../components/ShortcutHint";
import { useToast } from "../../../components/Toast";
import { canStep, registerRecordPanelStepGuard, useRecordPanelNavigation } from "./recordPanelNavigation";

export type RecordPanelProps = {
  /** The record's id: previous / next come from the table that has it open (recordPanelNavigation). */
  recordId: string;
  /** What the record is, in a small line above its title ("Bill", "Invoice", "Journal entry"). */
  kind: string;
  /** The record's name. A string also names the dialog for screen readers. */
  title: ReactNode;
  /** The dialog's name when `title` is not plain text. */
  titleText?: string;
  /** The status pill, beside the title. */
  status?: ReactNode;
  /** One short line under the title (dates, a badge). */
  meta?: ReactNode;
  onClose: () => void;
  /** The header's "…" menu: everything that is not the primary or a secondary action. */
  menu?: MenuItem[];
  /** A record's own "…" control, in place of `menu` (it builds its menu itself). */
  headerMenu?: ReactNode;
  /** Runs before moving to another row (previous / next, ↑ / ↓, the table's focus); return true to stay on this record (unsaved edits). */
  beforeStep?: () => boolean;
  /**
   * The one action that moves the record along, chosen by its status
   * (Approve, Record payment, Finalize, Reconcile, Edit). Right-most in the
   * footer.
   */
  primaryAction?: ReactNode;
  /** Up to two other actions, left of the primary one. */
  secondaryActions?: ReactNode;
  /** A short note in the footer (why the actions are turned off). */
  footerNote?: ReactNode;
  /** The link "Copy link" copies (default: this page's address, which names the record). */
  link?: () => string;
  /** Lower-case noun for button labels: "Previous bill", "Next bill". */
  noun: string;
  className?: string;
  bodyClassName?: string;
  /** The body: titled sections (RecordPanelSection), then anything the record needs. */
  children: ReactNode;
};

/**
 * The one side panel finance records open in (bills, invoices, accounts,
 * journal entries, pay runs, bank transactions).
 *
 * - **Header:** the kind of record in small text, its title and status pill;
 *   two icon actions (Copy link, Expand) and the record's "…" menu; then,
 *   past a divider, Close.
 * - **Body:** scrolls; made of titled sections.
 * - **Footer:** fixed at the bottom. Previous / next on the left (↑ / ↓ or
 *   J / K too, from anywhere in the panel), disabled at either end and
 *   hidden when the record is not among the table's rows; the secondary
 *   actions and the status-driven primary action on the right.
 * - **Keys:** Escape closes (leaving a field first), ⌘Enter / Ctrl+Enter
 *   expands or narrows the panel. Focus moves into the panel when it opens
 *   and back to the row when it closes (the shared Drawer).
 *
 * Desktop: a column at the right edge of the page (the inspector, 480px by
 * default and resizable), the table beside it folding its optional columns.
 * Expanded, it covers the page area and centres its content. Phones: a
 * full-height sheet from the bottom whose footer stays above the keyboard
 * and the home indicator.
 *
 * Pages keep the record in their own URL parameter (`?bill=<id>`), so a
 * reload or a copied link opens it again, and tell their table which record
 * is open (`openRecordId`) so it can mark the row and step through the rows.
 */
export function RecordPanel({
  recordId,
  kind,
  title,
  titleText,
  status,
  meta,
  onClose,
  menu,
  headerMenu,
  beforeStep,
  primaryAction,
  secondaryActions,
  footerNote,
  link,
  noun,
  className,
  bodyClassName,
  children,
}: RecordPanelProps) {
  const toast = useToast();
  const navigation = useRecordPanelNavigation(recordId);
  const [expanded, setExpanded] = useState(false);
  const panelRef = useRef<HTMLSpanElement>(null);
  const name = titleText ?? (typeof title === "string" ? title : kind);

  // Unsaved edits hold the record against previous / next, ↑ / ↓ and table moves.
  const beforeStepRef = useRef(beforeStep);
  beforeStepRef.current = beforeStep;
  const guarded = Boolean(beforeStep);
  useEffect(() => {
    if (!guarded) return;
    return registerRecordPanelStepGuard(recordId, () => beforeStepRef.current?.() ?? false);
  }, [guarded, recordId]);

  // ⌘Enter / Ctrl+Enter from inside the panel expands or narrows it.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      const panel = panelRef.current?.closest(".record-panel");
      const target = event.target instanceof Element ? event.target : null;
      if (!panel || !target || !panel.contains(target)) return;
      // A form in the panel submits with ⌘Enter; let it.
      if (target.closest("form, textarea, input, [contenteditable='true']")) return;
      event.preventDefault();
      setExpanded((value) => !value);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const copyLink = async () => {
    const href = link ? link() : window.location.href;
    try {
      await navigator.clipboard.writeText(href);
      toast.success(
        "Link copied",
        href.startsWith("file:") ? "This is a link on this computer, not a web address others can open." : `It opens this ${noun} for anyone with access to this workspace.`,
      );
    } catch {
      toast.info("Copy this link", href);
    }
  };

  const header = (
    <span className="record-panel__heading" ref={panelRef}>
      <span className="record-panel__kind">{kind}</span>
      <span className="record-panel__title-row">
        <span className="record-panel__title">{title}</span>
        {status ? <span className="record-panel__status">{status}</span> : null}
      </span>
      {meta ? <span className="record-panel__meta">{meta}</span> : null}
    </span>
  );

  const headerActions = (
    <span className="record-panel__head-actions">
      <Tooltip content="Copy link">
        <button type="button" className="btn btn--ghost btn--icon" aria-label={`Copy a link to this ${noun}`} onClick={() => void copyLink()}>
          <Link2 size={14} aria-hidden="true" />
        </button>
      </Tooltip>
      <Tooltip content={<>{expanded ? "Narrow the panel" : "Expand the panel"} <ShortcutHint keys={["Mod", "Enter"]} tone="inverse" /></>}>
        <button
          type="button"
          className="btn btn--ghost btn--icon record-panel__expand"
          aria-label={expanded ? "Narrow the panel" : "Expand the panel"}
          aria-pressed={expanded}
          aria-keyshortcuts="Meta+Enter Control+Enter"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
        </button>
      </Tooltip>
      {headerMenu}
      {!headerMenu && menu && menu.length > 0 && (
        <Menu
          align="right"
          label={`More actions for ${name}`}
          trigger={
            <button type="button" className="btn btn--ghost btn--icon" aria-label={`More actions for ${name}`}>
              <MoreHorizontal size={14} aria-hidden="true" />
            </button>
          }
          sections={[{ id: "more", items: menu }]}
        />
      )}
      <span className="record-panel__divider" aria-hidden="true" />
    </span>
  );

  const footer = (
    <>
      {navigation && navigation.position >= 0 && (
        <span className="record-panel__nav" role="group" aria-label={`Step through the ${noun} list`}>
          <Tooltip content={<>Previous {noun} <ShortcutHint keys={["↑"]} tone="inverse" /></>}>
            <button type="button" className="btn btn--icon record-panel__step" aria-label={`Previous ${noun}`} aria-keyshortcuts="ArrowUp K" disabled={!canStep(navigation, -1)} onClick={() => navigation.step(-1)}>
              <ChevronUp size={14} aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip content={<>Next {noun} <ShortcutHint keys={["↓"]} tone="inverse" /></>}>
            <button type="button" className="btn btn--icon record-panel__step" aria-label={`Next ${noun}`} aria-keyshortcuts="ArrowDown J" disabled={!canStep(navigation, 1)} onClick={() => navigation.step(1)}>
              <ChevronDown size={14} aria-hidden="true" />
            </button>
          </Tooltip>
          <span className="record-panel__position" aria-live="polite">
            {navigation.position + 1} of {navigation.count}
          </span>
        </span>
      )}
      {footerNote ? <span className="record-panel__note" role="status">{footerNote}</span> : null}
      <span className="record-panel__actions">
        {secondaryActions}
        {primaryAction}
      </span>
    </>
  );

  return (
    <Drawer
      open
      onClose={onClose}
      title={name}
      header={header}
      headerActions={headerActions}
      footer={footer}
      size="wide"
      className={`record-panel record-side-panel${expanded ? " record-side-panel--fullscreen record-panel--expanded" : ""}${className ? ` ${className}` : ""}`}
      bodyClassName={`record-panel__body${bodyClassName ? ` ${bodyClassName}` : ""}`}
      footerClassName="record-panel__footer"
    >
      {children}
    </Drawer>
  );
}

/** One titled part of a record panel's body (Amounts, Payments, Attachments, Activity). */
export function RecordPanelSection({
  title,
  actions,
  children,
  className,
}: {
  title: ReactNode;
  /** Small controls at the end of the heading. */
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const headingId = `record-panel-section-${useId().replace(/:/g, "")}`;
  return (
    <section className={`record-panel__section${className ? ` ${className}` : ""}`} aria-labelledby={headingId}>
      <div className="record-panel__section-head">
        <h3 className="record-panel__section-title" id={headingId}>{title}</h3>
        {actions ? <span className="record-panel__section-actions">{actions}</span> : null}
      </div>
      {children}
    </section>
  );
}
