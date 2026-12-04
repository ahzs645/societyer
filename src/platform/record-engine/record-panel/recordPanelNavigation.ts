import { useSyncExternalStore } from "react";

/**
 * Previous / next for an open record panel: where the panel's record sits in
 * the rows of the table it was opened from (in that table's current search,
 * filters and sort), and how to step to the row before or after it.
 *
 * The table publishes it (RecordTableScope's panel bridge) while it knows
 * which record the panel shows, whether the panel is the table's own preview
 * or a page's drawer it was told about through `openRecordId`. The panel
 * reads it by record id, so a drawer rendered anywhere on the page gets the
 * same buttons, and a record opened from a link that is not in the table
 * (another tab, filtered out) simply gets none.
 */
export type RecordPanelNavigation = {
  recordId: string;
  /** Zero-based row index in the table's current order; -1 when the record is not among the rows. */
  position: number;
  /** Rows in the table's current order. */
  count: number;
  /** Opens the row before (-1) or after (+1). Does nothing at either end. */
  step: (delta: -1 | 1) => void;
};

const published = new Map<symbol, RecordPanelNavigation>();
const listeners = new Set<() => void>();
let version = 0;

function emit() {
  version += 1;
  for (const listener of listeners) listener();
}

/** Called by a table for the record it has open; `null` withdraws it. */
export function publishRecordPanelNavigation(owner: symbol, navigation: RecordPanelNavigation | null) {
  const previous = published.get(owner);
  if (!navigation) {
    if (!previous) return;
    published.delete(owner);
    emit();
    return;
  }
  if (
    previous &&
    previous.recordId === navigation.recordId &&
    previous.position === navigation.position &&
    previous.count === navigation.count &&
    previous.step === navigation.step
  ) {
    return;
  }
  published.set(owner, navigation);
  emit();
}

/** The navigation a table published for this record, if any. */
export function recordPanelNavigationFor(recordId: string | null | undefined): RecordPanelNavigation | null {
  if (!recordId) return null;
  for (const navigation of published.values()) {
    if (navigation.recordId === recordId) return navigation;
  }
  return null;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function snapshot() {
  return version;
}

export function useRecordPanelNavigation(recordId: string | null | undefined): RecordPanelNavigation | null {
  useSyncExternalStore(subscribe, snapshot, snapshot);
  return recordPanelNavigationFor(recordId);
}

const guards = new Map<string, () => boolean>();

/**
 * A panel with unsaved edits holds its record: while `guard` returns true,
 * previous / next, ↑ / ↓ and moving through the table leave the panel where
 * it is (the guard says why, e.g. with a toast). Returns the unregister.
 */
export function registerRecordPanelStepGuard(recordId: string, guard: () => boolean): () => void {
  guards.set(recordId, guard);
  return () => {
    if (guards.get(recordId) === guard) guards.delete(recordId);
  };
}

/** True when the panel showing this record is holding it (unsaved edits). */
export function recordPanelHeld(recordId: string | null | undefined): boolean {
  if (!recordId) return false;
  return guards.get(recordId)?.() ?? false;
}

/** Whether the panel can step that way: inside the table's rows and not at that end. */
export function canStep(navigation: RecordPanelNavigation | null, delta: -1 | 1): boolean {
  if (!navigation || navigation.position < 0) return false;
  const next = navigation.position + delta;
  return next >= 0 && next < navigation.count;
}
