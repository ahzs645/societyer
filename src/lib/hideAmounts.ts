/**
 * "Hide amounts": for a treasurer sharing their screen at a meeting. While on,
 * every amount drawn through <Money>, the money figures on stat tiles and
 * charts' value labels are masked on screen (styles/_hide-amounts.scss). The
 * text stays in place, only unseen, so nothing changes width and layouts do
 * not jump. Exports and printed documents are untouched: exports never read
 * the screen, and the mask applies to the screen only, not to print.
 *
 * Remembered per browser. The switch is a `data-hide-amounts` attribute on
 * <html>, set before the first paint (applyStoredHideAmounts in main.tsx's
 * boot), so masked pages never flash their figures.
 */
import { useSyncExternalStore } from "react";

export const HIDE_AMOUNTS_STORAGE_KEY = "societyer.hideAmounts";
export const HIDE_AMOUNTS_ATTRIBUTE = "data-hide-amounts";
/** Fired on window whenever the switch changes (other tabs hear `storage`). */
const CHANGE_EVENT = "societyer:hide-amounts";

function readStored(): boolean {
  try {
    return globalThis.localStorage?.getItem(HIDE_AMOUNTS_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

let hidden = typeof window === "undefined" ? false : readStored();

function reflect(value: boolean) {
  if (typeof document === "undefined") return;
  if (value) document.documentElement.setAttribute(HIDE_AMOUNTS_ATTRIBUTE, "on");
  else document.documentElement.removeAttribute(HIDE_AMOUNTS_ATTRIBUTE);
}

/** Puts the remembered choice on <html> (call once at boot). */
export function applyStoredHideAmounts() {
  hidden = readStored();
  reflect(hidden);
}

export function amountsHidden(): boolean {
  return hidden;
}

export function setAmountsHidden(value: boolean) {
  hidden = value;
  try {
    if (value) globalThis.localStorage?.setItem(HIDE_AMOUNTS_STORAGE_KEY, "1");
    else globalThis.localStorage?.removeItem(HIDE_AMOUNTS_STORAGE_KEY);
  } catch {
    /* storage unavailable: the choice lasts for this page only */
  }
  reflect(value);
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function toggleAmountsHidden() {
  setAmountsHidden(!hidden);
}

function subscribe(onChange: () => void) {
  if (typeof window === "undefined") return () => undefined;
  const onStorage = (event: StorageEvent) => {
    if (event.key !== HIDE_AMOUNTS_STORAGE_KEY) return;
    hidden = readStored();
    reflect(hidden);
    onChange();
  };
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

/** Whether amounts are hidden, and the switch. */
export function useHideAmounts(): readonly [boolean, (value: boolean) => void] {
  const value = useSyncExternalStore(subscribe, amountsHidden, () => false);
  return [value, setAmountsHidden] as const;
}

/** Alt+Shift+H (⌥⇧H): the physical key, so it works on every keyboard layout. */
export function isHideAmountsShortcut(event: Pick<KeyboardEvent, "altKey" | "shiftKey" | "metaKey" | "ctrlKey" | "code">): boolean {
  return event.altKey && event.shiftKey && !event.metaKey && !event.ctrlKey && event.code === "KeyH";
}

/**
 * A money figure written as text (a stat tile given a formatted string):
 * a currency sign or code beside digits. Counts, dates and names are not.
 */
export function looksLikeMoneyText(value: unknown): boolean {
  if (typeof value !== "string") return false;
  return /(?:[$€£¥]|\b(?:CAD|USD|EUR|GBP)\b)\s?-?\(?\d|\d[\d,.\s]*\s?(?:[$€£]|\b(?:CAD|USD|EUR|GBP)\b)/.test(value);
}
