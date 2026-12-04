import {
  ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { ArrowLeft } from "lucide-react";
import { mobileMediaQuery, mobileSidebarMediaQuery } from "../lib/breakpoints";
import { useMediaQuery, useSheetDrag } from "../lib/useSheetDrag";
import { useKeyboardInsetTracking } from "../lib/useVisualViewportBottomInset";
import { leaveTextFieldOnEscape } from "../lib/useDialogFocus";

type HistoryEntry = { id: string; restore: () => void };

type InspectorContextValue = {
  activePanelId: string | null;
  portalTarget: HTMLDivElement | null;
  headerTarget: HTMLDivElement | null;
  setPortalTarget: (node: HTMLDivElement | null) => void;
  setHeaderTarget: (node: HTMLDivElement | null) => void;
  activate: (id: string, onClose: () => void) => void;
  deactivate: (id: string) => void;
  closeActive: () => void;
  /** Push the current panel onto the stack so a later `back()` can restore it. */
  pushHistory: (entry: HistoryEntry) => void;
  /** Pop the most recent history entry and invoke its restore callback. */
  back: () => void;
  historyDepth: number;
};

const InspectorContext = createContext<InspectorContextValue | null>(null);

export function InspectorProvider({ children }: { children: ReactNode }) {
  const [activePanelId, setActivePanelId] = useState<string | null>(null);
  const [portalTarget, setPortalTarget] = useState<HTMLDivElement | null>(null);
  const [headerTarget, setHeaderTarget] = useState<HTMLDivElement | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  // Tracked synchronously (not inside a state updater): a panel whose
  // onClose identity changes re-runs deactivate → activate in one commit,
  // and clearing the handler from a deferred updater wiped out the handler
  // activate had just installed — leaving backdrop taps, swipe-to-dismiss
  // and Escape-via-host as silent no-ops.
  const activeCloseRef = useRef<{ id: string; onClose: () => void } | null>(null);

  const activate = useCallback((id: string, onClose: () => void) => {
    activeCloseRef.current = { id, onClose };
    setActivePanelId((current) => (current === id ? current : id));
  }, []);

  const deactivate = useCallback((id: string) => {
    if (activeCloseRef.current?.id === id) activeCloseRef.current = null;
    setActivePanelId((current) => (current === id ? null : current));
    // A full close drops any pending history — users don't expect Back to
    // survive an Escape/backdrop dismissal.
    setHistory([]);
  }, []);

  const closeActive = useCallback(() => {
    activeCloseRef.current?.onClose();
  }, []);

  const pushHistory = useCallback((entry: HistoryEntry) => {
    setHistory((prev) => [...prev, entry]);
  }, []);

  const back = useCallback(() => {
    setHistory((prev) => {
      if (prev.length === 0) return prev;
      const next = prev.slice(0, -1);
      prev[prev.length - 1].restore();
      return next;
    });
  }, []);

  const value = useMemo(
    () => ({
      activePanelId,
      portalTarget,
      headerTarget,
      setPortalTarget,
      setHeaderTarget,
      activate,
      deactivate,
      closeActive,
      pushHistory,
      back,
      historyDepth: history.length,
    }),
    [activePanelId, portalTarget, headerTarget, activate, deactivate, closeActive, pushHistory, back, history.length],
  );

  return (
    <InspectorContext.Provider value={value}>
      {children}
    </InspectorContext.Provider>
  );
}

export function useInspectorPanel() {
  return useContext(InspectorContext);
}

/**
 * True inside content rendered in the inspector column (a drawer's body), so
 * a list shown inside a panel does not fold its own columns as if the panel
 * were open beside it.
 */
export const InsideInspectorContext = createContext(false);

/** Renders a ← Back button inside the inspector header whenever the panel has
 * history to restore. Place inside any inspector body — it self-portals. */
export function InspectorBackButton() {
  const inspector = useInspectorPanel();
  if (!inspector || inspector.historyDepth === 0 || !inspector.headerTarget) return null;
  return createPortal(
    <button
      type="button"
      className="inspector__back"
      onClick={inspector.back}
      aria-label="Back"
    >
      <ArrowLeft size={14} />
      Back
    </button>,
    inspector.headerTarget,
  );
}

/** Emitted when Alt+O is pressed with no inspector open; pages that wish to
 * expose a default "open inspector" action listen for this event (e.g., open
 * the first selected row's detail drawer). */
export const INSPECTOR_REQUEST_OPEN_EVENT = "societyer:inspector-request-open";

const INSPECTOR_WIDTH_STORAGE_KEY = "societyer.inspector.width";
const INSPECTOR_MIN_WIDTH = 320;
const INSPECTOR_MAX_WIDTH = 1200;
const INSPECTOR_DEFAULT_WIDTH = 480;

function readStoredInspectorWidth() {
  if (typeof window === "undefined") return null;
  const raw = window.localStorage.getItem(INSPECTOR_WIDTH_STORAGE_KEY);
  if (!raw) return null;
  const value = Number(raw);
  if (!Number.isFinite(value)) return null;
  return Math.max(INSPECTOR_MIN_WIDTH, Math.min(INSPECTOR_MAX_WIDTH, value));
}

export function InspectorHost({ onOpenChange }: { onOpenChange?: (isOpen: boolean) => void } = {}) {
  const inspector = useInspectorPanel();
  const isOpen = Boolean(inspector?.activePanelId);
  const [inspectorWidth, setInspectorWidth] = useState<number>(
    () => readStoredInspectorWidth() ?? INSPECTOR_DEFAULT_WIDTH,
  );
  const dragStateRef = useRef<{ startX: number; startWidth: number } | null>(null);
  // Phones: the inspector is a page sheet; pulling its header down closes it.
  const sheetRef = useRef<HTMLElement>(null);
  const isPhone = useMediaQuery(mobileMediaQuery);
  useSheetDrag(sheetRef, {
    enabled: isOpen && isPhone,
    onDismiss: () => inspector?.closeActive(),
    handle: ".inspector__header, .drawer__head, [data-sheet-handle]",
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(INSPECTOR_WIDTH_STORAGE_KEY, String(inspectorWidth));
  }, [inspectorWidth]);

  // Phones and tablets: the inspector (and every drawer in it) keeps its
  // footer above the on-screen keyboard; the CSS reads --keyboard-inset.
  useKeyboardInsetTracking();

  // Desktop: the open inspector is a column at the right edge of the page.
  // Floating page chrome anchored bottom-right (the minimised record dock)
  // reads --inspector-inset to sit beside the column instead of over its
  // footer.
  const isOverlayInspector = useMediaQuery(mobileSidebarMediaQuery);
  useEffect(() => {
    const root = document.documentElement;
    if (isOpen && !isOverlayInspector) root.style.setProperty("--inspector-inset", `${inspectorWidth}px`);
    else root.style.removeProperty("--inspector-inset");
    return () => {
      root.style.removeProperty("--inspector-inset");
    };
  }, [isOpen, isOverlayInspector, inspectorWidth]);

  useEffect(() => {
    onOpenChange?.(isOpen);
  }, [isOpen, onOpenChange]);

  const onResizeStart = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragStateRef.current = { startX: event.clientX, startWidth: inspectorWidth };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const onMove = (moveEvent: MouseEvent) => {
      const drag = dragStateRef.current;
      if (!drag) return;
      // Inspector lives on the right edge — dragging LEFT widens the panel,
      // dragging RIGHT narrows it. delta is positive when moving left.
      const delta = drag.startX - moveEvent.clientX;
      const next = Math.max(
        INSPECTOR_MIN_WIDTH,
        Math.min(INSPECTOR_MAX_WIDTH, drag.startWidth + delta),
      );
      setInspectorWidth(next);
    };
    const onUp = () => {
      dragStateRef.current = null;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }, [inspectorWidth]);

  useEffect(() => {
    if (!inspector) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape" && isOpen) {
        // Typing in the panel: leave the field first (it saves on blur);
        // the next Escape closes the panel.
        if (leaveTextFieldOnEscape(event.target, sheetRef.current)) return;
        inspector.closeActive();
        return;
      }
      // Alt+O toggles the inspector. When open → close; when closed → ask the
      // page (via a custom event) to open its default inspector target.
      if (event.altKey && (event.key === "o" || event.key === "O")) {
        // Don't hijack the shortcut while typing in a text input.
        const target = event.target as HTMLElement | null;
        if (target && /^(input|textarea|select)$/i.test(target.tagName)) return;
        if (target?.isContentEditable) return;
        event.preventDefault();
        if (isOpen) {
          inspector.closeActive();
        } else {
          window.dispatchEvent(new Event(INSPECTOR_REQUEST_OPEN_EVENT));
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inspector, isOpen]);

  if (!inspector) return null;

  return (
    <div
      className={`inspector-host${isOpen ? " is-open" : ""}`}
      style={isOpen ? ({ "--inspector-width": `${inspectorWidth}px` } as React.CSSProperties) : undefined}
    >
      {isOpen && (
        <button
          className="inspector-host__backdrop"
          onClick={inspector.closeActive}
          aria-label="Close inspector"
        />
      )}
      {/* `inert` instead of `aria-hidden` — the latter is blocked by the browser
        * when a descendant has focus (e.g. closing the inspector while the user
        * is typing in an input inside it). `inert` removes the element from the
        * a11y tree AND prevents focus, which is the correct semantics here. */}
      <aside ref={sheetRef} className="inspector" {...(!isOpen ? { inert: "" } : {})}>
        {isOpen && (
          <div
            className="inspector__resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize inspector panel"
            onMouseDown={onResizeStart}
          />
        )}
        <div className="inspector__header" ref={inspector.setHeaderTarget} />
        <div className="inspector__portal" ref={inspector.setPortalTarget} />
      </aside>
    </div>
  );
}
