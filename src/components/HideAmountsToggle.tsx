import { useEffect } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Tooltip } from "./Tooltip";
import { ShortcutHint } from "./ShortcutHint";
import { isHideAmountsShortcut, toggleAmountsHidden, useHideAmounts } from "../lib/hideAmounts";

const CLASSES = {
  sidebar: "sidebar__icon-btn",
  rail: "sidebar-rail__tool",
  topbar: "",
} as const;

/**
 * The eye switch that hides every dollar amount on screen (lib/hideAmounts),
 * for a treasurer sharing their screen. In the sidebar header, the icon rail
 * and the phone top bar.
 */
export function HideAmountsToggle({ variant }: { variant: keyof typeof CLASSES }) {
  const [hidden, setHidden] = useHideAmounts();
  const label = hidden ? "Show dollar amounts" : "Hide dollar amounts";
  return (
    <Tooltip content={<>{label} <ShortcutHint id="hideAmounts" tone="inverse" /></>} placement={variant === "rail" ? "right" : "bottom"}>
      <button
        type="button"
        className={`${CLASSES[variant]} hide-amounts-toggle${hidden ? " is-on" : ""}`.trim()}
        aria-pressed={hidden}
        aria-label="Hide dollar amounts"
        onClick={() => setHidden(!hidden)}
        {...(variant === "rail" ? { "data-nav-row": "" } : {})}
      >
        {hidden ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
      </button>
    </Tooltip>
  );
}

/**
 * While amounts are hidden, a floating "Amounts hidden" note with a Show
 * button, so nobody mistakes the masked figures for missing ones. Also
 * listens for the keyboard shortcut (Alt+Shift+H), so mount it once in the
 * app shell.
 */
export function HiddenAmountsIndicator() {
  const [hidden, setHidden] = useHideAmounts();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isHideAmountsShortcut(event)) return;
      // In a text field ⌥⇧H types a character on a Mac: leave it to the field.
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      event.preventDefault();
      toggleAmountsHidden();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  if (!hidden) return null;
  return (
    <div className="hidden-amounts-indicator" role="status">
      <EyeOff size={14} aria-hidden="true" />
      <span>Amounts hidden</span>
      <button type="button" className="hidden-amounts-indicator__show" onClick={() => setHidden(false)}>
        Show
      </button>
    </div>
  );
}
