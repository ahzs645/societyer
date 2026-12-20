import { useEffect, useId, useMemo, useRef, useState } from "react";
import { usePickerPosition } from "../lib/usePickerPosition";
import { createPortal } from "react-dom";
import { Calendar as CalIcon, ChevronLeft, ChevronRight, Clock, X } from "lucide-react";
import { bottomSheetMediaQuery } from "../lib/breakpoints";
import { useSheetTitle } from "../lib/sheetTitle";
import { SheetHeader } from "./SheetHeader";
import { Select } from "./Select";
import { useSheetDrag } from "../lib/useSheetDrag";
import { useDialogFocus } from "../lib/useDialogFocus";
import { useFloatingLayerStack } from "../lib/overlayStack";
import { backdropDismissProps, isOutsidePointerEvent, swallowFollowingClick } from "../lib/floatingLayer";
import { useKeyboardInsetTracking } from "../lib/useVisualViewportBottomInset";
import { parseTypedDate, TYPED_DATE_HINT } from "../lib/typedDate";

type Props = {
  /** ISO-ish "YYYY-MM-DDTHH:mm" (matches native datetime-local). Empty string for no value. */
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  clearable?: boolean;
  size?: "md" | "sm";
  /** 12 or 24-hour clock. Default 24. */
  clock?: 12 | 24;
  step?: 1 | 5 | 10 | 15 | 30; // minute step
  className?: string;
  style?: React.CSSProperties;
  id?: string;
  /** Open the calendar popover immediately on mount (inline cell editors). */
  defaultOpen?: boolean;
  /** Fires whenever the popover closes (Done, outside click, Escape). */
  onClose?: () => void;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  /** Title of the phone bottom sheet. Defaults to the field's label. */
  sheetTitle?: string;
};

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
// The hour, minute and AM/PM pickers size to their two-digit values.
const TIME_SELECT_STYLE: React.CSSProperties = { width: "auto", fontVariantNumeric: "tabular-nums" };

function parse(v: string): { date: Date | null; hh: number; mm: number } {
  if (!v) return { date: null, hh: 9, mm: 0 };
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(v);
  if (!m) return { date: null, hh: 9, mm: 0 };
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return { date: d, hh: m[4] ? Number(m[4]) : 9, mm: m[5] ? Number(m[5]) : 0 };
}

function toISO(d: Date, hh: number, mm: number): string {
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const da = String(d.getDate()).padStart(2, "0");
  return `${y}-${mo}-${da}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

function sameDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export function DateTimeInput({
  value,
  onChange,
  placeholder: placeholderProp,
  disabled,
  clearable = true,
  size = "md",
  clock = 24,
  step = 5,
  className,
  style,
  id,
  defaultOpen = false,
  onClose,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  sheetTitle,
}: Props) {
  const placeholder = placeholderProp ?? "Pick date & time";
  const parsed = parse(value);
  const today = new Date();
  const [open, setOpen] = useState(defaultOpen);
  const wasOpenRef = useRef(defaultOpen);
  useEffect(() => {
    if (wasOpenRef.current && !open) onClose?.();
    wasOpenRef.current = open;
  }, [open, onClose]);
  const [view, setView] = useState(() => {
    const base = parsed.date ?? today;
    return new Date(base.getFullYear(), base.getMonth(), 1);
  });
  const [hh, setHH] = useState(parsed.hh);
  const [mm, setMM] = useState(parsed.mm);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popRef = useDialogFocus<HTMLDivElement>(open, () => setOpen(false));
  // Phones render the calendar as a viewport-pinned bottom sheet (same pattern
  // as Select/Menu/DatePicker) instead of an anchor-positioned popover.
  const [isBottomSheet, setIsBottomSheet] = useState(
    () => typeof window !== "undefined" && window.matchMedia(bottomSheetMediaQuery).matches,
  );
  // Closing by backdrop tap or swipe hands focus back to the trigger.
  const dismiss = () => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };
  useSheetDrag(popRef, { enabled: open && isBottomSheet, onDismiss: dismiss });
  const layer = useFloatingLayerStack(open);
  // Phones title the sheet with the field it was opened from.
  const sheetTitleId = `${useId()}-sheet-title`;
  const resolvedSheetTitle = useSheetTitle(open && isBottomSheet, () => ({
    explicit: sheetTitle,
    trigger: triggerRef.current,
    placeholder: placeholderProp,
    fallback: "Choose a date and time",
  }));
  useKeyboardInsetTracking(open && isBottomSheet);

  useEffect(() => {
    const media = window.matchMedia(bottomSheetMediaQuery);
    const update = () => setIsBottomSheet(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const p = parse(value);
    setHH(p.hh);
    setMM(p.mm);
    if (p.date) setView(new Date(p.date.getFullYear(), p.date.getMonth(), 1));
  }, [value]);

  const position = usePickerPosition({
    open: open && !isBottomSheet, trigger: triggerRef, panel: popRef,
    onAnchorLost: () => setOpen(false),
  });

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      // The hour and minute menus are portaled: a pick there stays inside.
      if (!layer.isTop() || !isOutsidePointerEvent(e, triggerRef, popRef)) return;
      setOpen(false);
      // One tap closes one layer: not also the dialog behind the calendar.
      swallowFollowingClick({ onlyBackdrops: true });
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open, popRef, layer.isTop]);

  const cells = useMemo(() => {
    const first = new Date(view.getFullYear(), view.getMonth(), 1);
    const pad = (first.getDay() + 6) % 7;
    const start = new Date(first);
    start.setDate(first.getDate() - pad);
    return Array.from({ length: 42 }, (_, i) => {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      return d;
    });
  }, [view]);

  const pickDay = (d: Date) => onChange(toISO(d, hh, mm));
  // Typed date (O-9): meetings recorded from old minutes would otherwise need
  // one click per month back to the meeting. Keeps the chosen time.
  const [typed, setTyped] = useState("");
  const [typedError, setTypedError] = useState<string | null>(null);
  const typedInputId = useMemo(() => `datetime-typed-${Math.random().toString(36).slice(2, 9)}`, []);
  useEffect(() => {
    if (!open) {
      setTyped("");
      setTypedError(null);
    }
  }, [open]);
  const applyTyped = () => {
    const result = parseTypedDate(typed);
    if (!result.ok) {
      setTypedError(result.error);
      return;
    }
    const [year, month, day] = result.value.split("-").map(Number);
    const date = new Date(year, month - 1, day);
    setTypedError(null);
    setTyped("");
    setView(new Date(year, month - 1, 1));
    pickDay(date);
  };
  const setTime = (nextHH: number, nextMM: number) => {
    setHH(nextHH);
    setMM(nextMM);
    const base = parsed.date ?? d(view.getFullYear(), view.getMonth(), 1);
    if (parsed.date) onChange(toISO(parsed.date, nextHH, nextMM));
    else onChange(toISO(base, nextHH, nextMM));
  };

  const display = parsed.date
    ? parsed.date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) +
      " · " +
      formatTime(hh, mm, clock)
    : null;

  const minuteOptions = useMemo(() => {
    const out: number[] = [];
    for (let m = 0; m < 60; m += step) out.push(m);
    return out;
  }, [step]);

  const hourOptions = useMemo(() => {
    if (clock === 24) return Array.from({ length: 24 }, (_, i) => i);
    return Array.from({ length: 12 }, (_, i) => i + 1); // 1..12
  }, [clock]);

  const currentHourDisplay = clock === 24 ? hh : ((hh % 12) || 12);
  const isPM = hh >= 12;

  const handleHourChange = (h: number) => {
    if (clock === 24) setTime(h, mm);
    else {
      const base = h % 12;
      setTime(isPM ? base + 12 : base, mm);
    }
  };

  return (
    <>
      <span
        className={`date-trigger-wrap${parsed.date && clearable && !disabled ? " has-clear" : ""}`}
        style={style}
      >
        <button
          ref={triggerRef}
          type="button"
          id={id}
          className={`select-trigger date-trigger${size === "sm" ? " select-trigger--sm" : ""}${open ? " is-open" : ""}${className ? ` ${className}` : ""}`}
          onClick={() => !disabled && setOpen((o) => !o)}
          disabled={disabled}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-describedby={ariaDescribedBy}
          aria-invalid={ariaInvalid}
        >
          <CalIcon size={size === "sm" ? 12 : 14} className="select-trigger__icon" />
          <span className="select-trigger__label">
            {display ?? <span className="select-trigger__placeholder">{placeholder}</span>}
          </span>
        </button>
        {parsed.date && clearable && !disabled && (
          <button
            type="button"
            aria-label="Clear date and time"
            className="date-trigger__clear"
            onClick={(e) => {
              e.stopPropagation();
              onChange("");
            }}
          >
            <X size={12} />
          </button>
        )}
      </span>
      {open
        ? createPortal(
            <>
            {isBottomSheet && (
              <div className="menu-backdrop" style={layer.backdrop} {...backdropDismissProps(dismiss)} />
            )}
            <div
              ref={popRef}
              role="dialog"
              aria-label={isBottomSheet ? undefined : "Date and time picker"}
              aria-labelledby={isBottomSheet ? sheetTitleId : undefined}
              aria-modal={isBottomSheet || undefined}
              className={`calendar calendar--with-time${isBottomSheet ? " calendar--sheet" : ""}`}
              style={{ ...layer.panel, ...position }}
            >
              {isBottomSheet && <SheetHeader id={sheetTitleId} title={resolvedSheetTitle} onClose={dismiss} />}
              <div className="calendar__typed">
                <label htmlFor={typedInputId} className="sr-only">Type a date</label>
                <input
                  id={typedInputId}
                  className="input calendar__typed-input"
                  value={typed}
                  placeholder="YYYY-MM-DD"
                  title={TYPED_DATE_HINT}
                  autoComplete="off"
                  aria-invalid={typedError ? true : undefined}
                  aria-describedby={typedError ? `${typedInputId}-error` : undefined}
                  onChange={(event) => {
                    setTyped(event.target.value);
                    if (typedError) setTypedError(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      event.stopPropagation();
                      applyTyped();
                    }
                  }}
                />
                <button type="button" className="btn btn--ghost btn--sm" onClick={applyTyped} disabled={!typed.trim()}>
                  Set
                </button>
                {typedError && (
                  <div id={`${typedInputId}-error`} className="calendar__typed-error" role="alert">
                    {typedError}
                  </div>
                )}
              </div>
              <div className="calendar__head">
                <button type="button" className="calendar__nav" aria-label="Previous month" onClick={() => setView((m) => new Date(m.getFullYear(), m.getMonth() - 1, 1))}>
                  <ChevronLeft size={14} />
                </button>
                <div className="calendar__title">
                  {MONTHS[view.getMonth()]} {view.getFullYear()}
                </div>
                <button type="button" className="calendar__nav" aria-label="Next month" onClick={() => setView((m) => new Date(m.getFullYear(), m.getMonth() + 1, 1))}>
                  <ChevronRight size={14} />
                </button>
              </div>
              <div className="calendar__grid">
                {WEEKDAYS.map((w) => <div key={w} className="calendar__wd">{w}</div>)}
                {cells.map((d2, i) => {
                  const inMonth = d2.getMonth() === view.getMonth();
                  const isSel = parsed.date && sameDay(d2, parsed.date);
                  const isToday = sameDay(d2, today);
                  return (
                    <button
                      key={i}
                      type="button"
                      className={`calendar__cell${!inMonth ? " is-out" : ""}${isSel ? " is-selected" : ""}${isToday ? " is-today" : ""}`}
                      onClick={() => pickDay(d2)}
                    >
                      {d2.getDate()}
                    </button>
                  );
                })}
              </div>
              <div className="calendar__time">
                <Clock size={12} />
                <Select
                  size="sm"
                  aria-label="Hour"
                  searchable={false}
                  style={TIME_SELECT_STYLE}
                  value={String(currentHourDisplay)}
                  onChange={(h) => handleHourChange(Number(h))}
                  options={hourOptions.map((h) => ({ value: String(h), label: String(h).padStart(2, "0") }))}
                />
                <span>:</span>
                <Select
                  size="sm"
                  aria-label="Minute"
                  searchable={false}
                  style={TIME_SELECT_STYLE}
                  value={String(mm)}
                  onChange={(m) => setTime(hh, Number(m))}
                  options={minuteOptions.map((m) => ({ value: String(m), label: String(m).padStart(2, "0") }))}
                />
                {clock === 12 && (
                  <Select<"AM" | "PM">
                    size="sm"
                    aria-label="AM or PM"
                    style={TIME_SELECT_STYLE}
                    value={isPM ? "PM" : "AM"}
                    onChange={(meridiem) => {
                      const base = hh % 12;
                      setTime(meridiem === "PM" ? base + 12 : base, mm);
                    }}
                    options={[{ value: "AM", label: "AM" }, { value: "PM", label: "PM" }]}
                  />
                )}
              </div>
              <div className="calendar__foot">
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() => {
                    const now = new Date();
                    setView(new Date(now.getFullYear(), now.getMonth(), 1));
                    onChange(toISO(now, now.getHours(), Math.floor(now.getMinutes() / step) * step));
                  }}
                >
                  Now
                </button>
                {clearable && value && (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => { onChange(""); setOpen(false); }}
                  >
                    Clear
                  </button>
                )}
                <button type="button" className="btn btn--accent btn--sm" onClick={() => setOpen(false)}>
                  Done
                </button>
              </div>
            </div>
            </>,
            document.body,
          )
        : null}
    </>
  );
}

function d(y: number, m: number, day: number) {
  return new Date(y, m, day);
}

function formatTime(hh: number, mm: number, clock: 12 | 24) {
  const mmStr = String(mm).padStart(2, "0");
  if (clock === 24) return `${String(hh).padStart(2, "0")}:${mmStr}`;
  const h = hh % 12 || 12;
  return `${h}:${mmStr} ${hh >= 12 ? "PM" : "AM"}`;
}
