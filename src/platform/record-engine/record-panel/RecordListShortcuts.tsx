import { useEffect, useRef, useState } from "react";
import { Modal } from "../../../components/Modal";
import { ShortcutHint } from "../../../components/ShortcutHint";
import { openShortcutHelp } from "../../../components/ShortcutHelp";
import { isTypingTarget, type ShortcutSection } from "../../../lib/shortcutsRegistry";

/** Open popups (menus, listboxes) own their keys. */
const POPUP_SELECTOR = '[role="menu"], [role="listbox"], [role="combobox"], [aria-haspopup][aria-expanded="true"]';

/**
 * The keys a list with a record panel answers: the table's, the panel's,
 * and any the page adds (a form's "Save and add another").
 */
export function recordListShortcutSections({
  noun,
  nounPlural,
  selectable,
  extra = [],
}: {
  noun: string;
  nounPlural: string;
  selectable: boolean;
  extra?: ShortcutSection[];
}): ShortcutSection[] {
  return [
    {
      id: "record-list",
      label: `${nounPlural.charAt(0).toUpperCase()}${nounPlural.slice(1)} list`,
      items: [
        { keys: ["↑", "↓"], label: "Move between rows" },
        { keys: ["J", "K"], label: "Move to the next or previous row" },
        { keys: ["Enter"], label: `Open the focused ${noun}` },
        ...(selectable
          ? [
              { keys: ["X"], label: "Select or deselect the focused row" },
              { keys: ["Shift", "Click"], label: "Select a run of rows" },
            ]
          : []),
        { keys: ["Mod", "C"], label: "Copy the selected cells or rows" },
        { keys: ["Esc"], label: selectable ? "Clear the focus or the selection" : "Clear the focus" },
        { keys: ["?"], label: "Show these shortcuts" },
      ],
    },
    {
      id: "record-panel",
      label: `${noun.charAt(0).toUpperCase()}${noun.slice(1)} panel`,
      items: [
        { keys: ["↑", "↓"], label: `Show the previous or next ${noun}` },
        { keys: ["K", "J"], label: `Show the previous or next ${noun}` },
        { keys: ["Mod", "Enter"], label: "Expand or narrow the panel" },
        { keys: ["Esc"], label: "Close the panel (leaving a field first)" },
      ],
    },
    ...extra,
  ];
}

/** The keys of a "New …" form that offers "Save and add another" (useSaveAndAddAnother). */
export function saveAndAddShortcutSection(noun: string): ShortcutSection {
  return {
    id: "record-form",
    label: `New ${noun} form`,
    items: [
      { keys: ["Mod", "Enter"], label: `Save the ${noun}` },
      { keys: ["Mod", "Shift", "Enter"], label: `Save and start another ${noun}` },
      { keys: ["Esc"], label: "Leave the field, then close the form" },
    ],
  };
}

export function RecordShortcutsSheet({
  open,
  onClose,
  title,
  sections,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  sections: ShortcutSection[];
}) {
  return (
    <Modal open={open} onClose={onClose} title={title} size="md" className="record-shortcuts">
      <div className="shortcut-help">
        <div className="shortcut-help__sections">
          {sections.map((section) => (
            <section key={section.id} className="shortcut-help__section" aria-labelledby={`record-shortcuts-${section.id}`}>
              <h3 id={`record-shortcuts-${section.id}`} className="shortcut-help__section-label">{section.label}</h3>
              <ul className="shortcut-help__list">
                {section.items.map((item, index) => (
                  <li key={`${item.label}-${index}`} className="shortcut-help__row">
                    <span className="shortcut-help__label">{item.label}</span>
                    <ShortcutHint keys={item.keys} className="shortcut-help__keys" />
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        <p className="shortcut-help__foot">
          Shortcuts pause while you type in a field.{" "}
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => {
              onClose();
              openShortcutHelp();
            }}
          >
            All keyboard shortcuts
          </button>
        </p>
      </div>
    </Modal>
  );
}

/**
 * `?` on a list whose records open in a RecordPanel shows that list's keys
 * instead of the app-wide list (which stays one click away). Works from the
 * page and from the open panel; other dialogs and open menus keep the key.
 * ObjectRecordTable and RecordListTable mount it for tables given
 * `openRecordId`.
 */
export function RecordListShortcuts({
  noun,
  nounPlural,
  selectable,
  extra,
}: {
  noun: string;
  nounPlural: string;
  selectable: boolean;
  extra?: ShortcutSection[];
}) {
  const [open, setOpen] = useState(false);
  const toggle = useRef(() => setOpen((value) => !value));
  useEffect(() => {
    // Capture phase: before the app-wide `?` help (ShortcutHelp).
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "?" || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(POPUP_SELECTOR)) return;
      const dialog = target?.closest('dialog, [role="dialog"]');
      // The panel and this sheet itself (? closes it) count as the list.
      if (dialog && !dialog.classList.contains("record-panel") && !dialog.classList.contains("record-shortcuts")) return;
      event.preventDefault();
      // Only one list answers (the first mounted), and the app-wide list stays shut.
      event.stopImmediatePropagation();
      toggle.current();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);
  return (
    <RecordShortcutsSheet
      open={open}
      onClose={() => setOpen(false)}
      title={`${noun.charAt(0).toUpperCase()}${noun.slice(1)} shortcuts`}
      sections={recordListShortcutSections({ noun, nounPlural, selectable, extra })}
    />
  );
}
