import { formatShortcut } from "./shortcutsRegistry";
import type { FormEvent, KeyboardEvent, MouseEvent } from "react";

/** Add to a reversible form save action. Leave consequential actions explicit. */
export const recordSaveShortcut = {
  "data-submit-shortcut": true,
  "aria-keyshortcuts": "Meta+Enter Control+Enter",
  title: formatShortcut({ keys: ["Mod", "Enter"] }),
};

const DIALOG = 'dialog, [role="dialog"], [role="alertdialog"]';
const SAVE = 'button[data-submit-shortcut]:not([data-submit-shortcut="false"])';

// React bubbles through portals. The closest surface owns the event, even
// when a picker or confirmation was rendered by a field in another dialog.
function ownsTarget(root: HTMLElement, target: EventTarget): target is HTMLElement {
  return target instanceof HTMLElement && target.closest(DIALOG) === root;
}

function saveRecord(event: KeyboardEvent<HTMLDivElement>) {
  const { target, currentTarget: root } = event;
  if (event.defaultPrevented || event.key !== "Enter" || !(event.metaKey || event.ctrlKey) ||
      event.altKey || event.shiftKey || event.nativeEvent.isComposing || !ownsTarget(root, target)) return;
  if (target.isContentEditable || target.closest('[role="menu"], [role="listbox"], [aria-expanded="true"][aria-haspopup], [role="combobox"][aria-expanded="true"]')) return;
  // Explicit opt-in only. Never infer a save from a primary button's colour
  // or text, particularly in a review, payment or confirmation dialog.
  const actions = Array.from(root.querySelectorAll<HTMLButtonElement>(SAVE)).filter(button =>
    ownsTarget(root, button) && button.getClientRects().length && !button.closest('[inert], [hidden]'));
  if (actions.length !== 1) return;
  event.preventDefault();
  event.stopPropagation();
  const button = actions[0];
  if (!event.repeat && !button.matches(':disabled, [aria-disabled="true"], [aria-busy="true"]')) button.click();
}

function revealDetails(field: HTMLElement, root: HTMLElement) {
  for (let node = field.parentElement; node && node !== root; node = node.parentElement) {
    if (node instanceof HTMLDetailsElement && !node.open) node.open = true;
  }
}

function showFirstError(root: HTMLElement) {
  if (!root.isConnected) return;
  const active = document.activeElement;
  if (active && active !== document.body && !ownsTarget(root, active)) return;
  for (const error of root.querySelectorAll<HTMLElement>('[aria-invalid="true"], .field__error, .error-summary')) {
    if (!ownsTarget(root, error) || error.closest('[hidden], [inert], [aria-hidden="true"]')) continue;
    const field = error.closest('.field');
    const input = error.matches('.field__error')
      ? field?.querySelector<HTMLElement>('input:not([type=hidden]), textarea, select, button') ?? error
      : error;
    revealDetails(input, root);
    if (!input.getClientRects().length) continue;
    if (input.matches(".field__error")) input.tabIndex = -1;
    input.focus({ preventScroll: true });
    (field ?? input).scrollIntoView({ block: "nearest", inline: "nearest" });
    return;
  }
}

// Run after the save handler has rendered field errors. Typing corrections
// should never move focus, and custom forms can still focus an error summary.
function checkSave(event: MouseEvent<HTMLDivElement>) {
  const { currentTarget: root, target } = event;
  if (!(target instanceof Element) || !target.closest(SAVE) || target.closest(DIALOG) !== root) return;
  requestAnimationFrame(() => showFirstError(root));
}

function revealInvalid(event: FormEvent<HTMLDivElement>) {
  if (ownsTarget(event.currentTarget, event.target)) revealDetails(event.target, event.currentTarget);
}

export const dialogFormEvents = {
  onKeyDown: saveRecord,
  onClickCapture: checkSave,
  onSubmitCapture(event: FormEvent<HTMLDivElement>) {
    const root = event.currentTarget;
    if (ownsTarget(root, event.target)) requestAnimationFrame(() => showFirstError(root));
  },
  onInvalidCapture: revealInvalid,
};
