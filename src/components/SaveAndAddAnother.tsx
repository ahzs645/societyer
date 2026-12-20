import { useEffect, useRef } from "react";
import { Tooltip } from "./Tooltip";
import { ShortcutHint } from "./ShortcutHint";

/**
 * ⌘⇧Enter (Ctrl+Shift+Enter elsewhere) inside a "New …" form drawer runs
 * `onSaveAndAdd`: save, keep the drawer open and start the next one. Only
 * from inside the element matching `scope` (the drawer's class), and not
 * while a dialog opened over it (a duplicate warning) has focus.
 */
export function useSaveAndAddShortcut({ enabled, scope, onSaveAndAdd }: { enabled: boolean; scope: string; onSaveAndAdd: () => void }) {
  const run = useRef(onSaveAndAdd);
  run.current = onSaveAndAdd;
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.key !== "Enter" || !event.shiftKey || event.altKey || !(event.metaKey || event.ctrlKey)) return;
      const target = event.target instanceof Element ? event.target : null;
      const form = target?.closest(scope);
      if (!form || (target instanceof HTMLElement && target.isContentEditable)) return;
      if (target?.closest('[inert], [role="menu"], [role="listbox"], [aria-expanded="true"][aria-haspopup], [role="combobox"][aria-expanded="true"]')) return;
      // A dialog over the form (a confirm) keeps its own keys.
      if (target?.closest('[role="dialog"], [role="alertdialog"]') !== form.closest('[role="dialog"]')) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) run.current();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [enabled, scope]);
}

/** The "Save and add another" button for a "New …" form's footer, with its shortcut in the tooltip. */
export function SaveAndAddButton({ onClick, disabled, title }: { onClick: () => void; disabled?: boolean; title?: string }) {
  return (
    <Tooltip content={<>{title ?? "Save, then start another"} <ShortcutHint keys={["Mod", "Shift", "Enter"]} tone="inverse" /></>}>
      <button type="button" className="btn save-and-add" aria-label="Save and add another" onClick={onClick} disabled={disabled} aria-keyshortcuts="Meta+Shift+Enter Control+Shift+Enter">
        <span className="save-and-add__long">Save and add another</span>
        <span className="save-and-add__short">Save &amp; add</span>
      </button>
    </Tooltip>
  );
}
