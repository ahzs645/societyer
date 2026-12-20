import { ReactNode, useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useScrollOverflow } from "../hooks/useScrollOverflow";
import { Pill } from "./ui";

function moveChoiceFocus(event: ReactKeyboardEvent<HTMLDivElement>, selector: string) {
  const { key, currentTarget } = event;
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(key) || event.altKey || event.ctrlKey || event.metaKey) return;
  const buttons = Array.from(currentTarget.querySelectorAll<HTMLButtonElement>(`:scope > ${selector}:not(:disabled)`));
  const current = buttons.indexOf(event.target as HTMLButtonElement);
  if (current < 0) return;
  event.preventDefault();
  const forward = getComputedStyle(currentTarget).direction === "rtl" ? "ArrowLeft" : "ArrowRight";
  const next = key === "Home" ? 0 : key === "End" ? buttons.length - 1
    : (current + (key === forward ? 1 : -1) + buttons.length) % buttons.length;
  buttons[next]?.focus();
  return next;
}

export function Tabs<T extends string>({
  value,
  onChange,
  items,
  trailing,
  tabRoles = false,
  ariaLabel,
}: {
  value: T;
  onChange: (v: T) => void;
  items: { id: T; label: string; count?: number | null; icon?: ReactNode }[];
  trailing?: ReactNode;
  /** Expose ARIA tablist/tab roles and selection state (opt-in per page). */
  tabRoles?: boolean;
  ariaLabel?: string;
}) {
  // The tab row never wraps: it scrolls sideways once the tabs outgrow it
  // (tablet detail pages, phones). Keep the active tab in view without
  // touching the page's vertical scroll position, and fade whichever edge
  // has tabs scrolled out of sight.
  const listRef = useRef<HTMLDivElement>(null);
  const overflow = useScrollOverflow(listRef, [items.length]);
  // Counts usually arrive after the first paint and widen the tabs, so a
  // deep link to a late tab has to be measured again once they do.
  const tabWidthsKey = items.map((item) => `${item.id}:${item.count ?? ""}`).join("|");
  useEffect(() => {
    const list = listRef.current;
    const active = list?.querySelector<HTMLElement>(".tab.is-active");
    if (!list || !active || list.scrollWidth <= list.clientWidth) return;
    const listRect = list.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    const left = activeRect.left - listRect.left + list.scrollLeft;
    const right = left + activeRect.width;
    if (left < list.scrollLeft + 24 || right > list.scrollLeft + list.clientWidth - 24) {
      const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      list.scrollTo({ left: Math.max(0, left - 24), behavior: reduceMotion ? "auto" : "smooth" });
    }
  }, [value, tabWidthsKey]);
  // Arrow keys / Home / End move between tabs. With tab roles this is the
  // ARIA tablist pattern: one tab stop (the selected tab) and arrows select.
  const hasSelected = items.some((it) => it.id === value);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const next = moveChoiceFocus(event, ".tab");
    if (tabRoles && next != null && items[next]) onChange(items[next].id);
  };
  return (
    <div
      ref={listRef}
      className="tabs"
      role={tabRoles ? "tablist" : undefined}
      aria-label={ariaLabel}
      data-overflow={overflow}
      onKeyDown={onKeyDown}
    >
      {items.map((it, index) => (
        <button
          key={it.id}
          type="button"
          role={tabRoles ? "tab" : undefined}
          aria-selected={tabRoles ? value === it.id : undefined}
          tabIndex={tabRoles && (hasSelected ? value !== it.id : index > 0) ? -1 : undefined}
          className={`tab${value === it.id ? " is-active" : ""}`}
          onClick={() => onChange(it.id)}
        >
          {it.icon}
          <span className="tab__label">{it.label}</span>
          {it.count != null && <Pill size="sm" className="tab__count">{it.count.toLocaleString()}</Pill>}
        </button>
      ))}
      {trailing != null && <div className="tabs__trailing">{trailing}</div>}
    </div>
  );
}

export function Progress({ value, tone }: { value: number; tone?: "success" | "warn" | "danger" }) {
  const v = Math.max(0, Math.min(100, value));
  const klass = tone ? `progress progress--${tone}` : "progress";
  return (
    <div className={klass}>
      <div className="progress__fill" style={{ width: `${v}%` }} />
    </div>
  );
}

export type SegmentedItem<T extends string> = {
  id: T;
  label: string;
  icon?: ReactNode;
  title?: string;
  disabled?: boolean;
  /**
   * How many records the choice holds, after the label in quieter tabular
   * figures with thousands separators, so a queue's states read the same
   * wherever a list has them.
   */
  count?: number | null;
  /** A note after the count ("12 new"). Decorative: say it in `ariaLabel` too. */
  badge?: ReactNode;
  /** The button's accessible name, where the visible text says less (a badge). */
  ariaLabel?: string;
};

/**
 * A row of mutually exclusive choices (a queue's states, a report's
 * period). Each segment is a toggle button with its pressed state; a value
 * none of them holds leaves all of them unpressed, as when a list shows a
 * view chosen from a menu in `trailing`. `trailing` sits inside the row's
 * frame, after the segments: give it the `segmented__btn` class to match.
 */
export function Segmented<T extends string>({
  value,
  onChange,
  items,
  trailing,
  className,
  "aria-label": ariaLabel,
}: {
  value: T;
  onChange: (v: T) => void;
  items: SegmentedItem<T>[];
  trailing?: ReactNode;
  className?: string;
  /** Names the row as a group ("Views"), for a row that isn't labelled by what's beside it. */
  "aria-label"?: string;
}) {
  const choices = useRef<HTMLDivElement>(null);
  const widthsKey = items.map(item => `${item.label}:${item.count ?? ""}`).join("|");
  useEffect(() => {
    const row = choices.current;
    if (!row || row.scrollWidth <= row.clientWidth) return;
    const active = row.querySelector<HTMLButtonElement>(":scope > [aria-pressed=true]");
    if (!active) return;
    const bounds = row.getBoundingClientRect();
    const option = active.getBoundingClientRect();
    if (option.left < bounds.left) row.scrollLeft += option.left - bounds.left;
    else if (option.right > bounds.right) row.scrollLeft += option.right - bounds.right;
  }, [value, widthsKey]);
  return (
    <div
      ref={choices}
      onKeyDown={event => moveChoiceFocus(event, ".segmented__btn")}
      className={className ? `segmented ${className}` : "segmented"}
      role={ariaLabel ? "group" : undefined}
      aria-label={ariaLabel}
    >
      {items.map((it) => {
        const counted = it.count != null || it.badge != null;
        return (
          <button
            key={it.id}
            type="button"
            aria-pressed={value === it.id}
            title={it.title}
            disabled={it.disabled}
            aria-label={it.ariaLabel}
            className={`segmented__btn${counted ? " segmented__btn--counted" : ""}${value === it.id ? " is-active" : ""}`}
            onClick={() => onChange(it.id)}
          >
            {it.icon && <span className="segmented__icon" aria-hidden="true">{it.icon}</span>}
            {counted ? (
              <>
                <span className="segmented__label">{it.label}</span>
                {it.count != null && <span className="segmented__count">{it.count.toLocaleString("en-CA")}</span>}
                {it.badge}
              </>
            ) : (
              it.label
            )}
          </button>
        );
      })}
      {trailing}
    </div>
  );
}

export function AvatarGroup({ names, max = 4 }: { names: string[]; max?: number }) {
  const shown = names.slice(0, max);
  const rest = names.length - shown.length;
  return (
    <div className="avatar-stack">
      {shown.map((n, i) => (
        <span key={i} className="avatar" title={n}>
          {n
            .split(" ")
            .map((p) => p[0])
            .join("")
            .slice(0, 2)
            .toUpperCase()}
        </span>
      ))}
      {rest > 0 && <span className="avatar">+{rest}</span>}
    </div>
  );
}
