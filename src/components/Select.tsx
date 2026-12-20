import { ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePickerPosition } from "../lib/usePickerPosition";
import { createPortal } from "react-dom";
import { ChevronDown, Check, Search, Square, SquareCheck } from "lucide-react";
import { MenuRow } from "./ui";
import { Tag, type TagColor } from "./Tag";
import { SheetHeader } from "./SheetHeader";
import { bottomSheetMediaQuery } from "../lib/breakpoints";
import { SHEET_MIN_ITEMS, SHEET_SEARCH_MIN_ITEMS, useSheetDrag } from "../lib/useSheetDrag";
import { useSheetTitle } from "../lib/sheetTitle";
import { focusAdjacentTo } from "../lib/useDialogFocus";
import { keyboardSheetStyle, useVisualViewportFrame } from "../lib/useVisualViewportBottomInset";
import { useFloatingLayerStack } from "../lib/overlayStack";
import { backdropDismissProps, swallowFollowingClick } from "../lib/floatingLayer";

export type SelectOption<T extends string = string> = {
  value: T;
  label: string;
  icon?: ReactNode;
  hint?: string;
  /**
   * Other words the search should find this option by, which the label
   * doesn't show: an older name, an abbreviation ("RFQ"). Never displayed.
   */
  keywords?: string;
  disabled?: boolean;
  /**
   * When set, the option's label renders as a colored `<Tag />` inside
   * the menu (and the trigger, when selected). Matches Twenty CRM's
   * SELECT-cell dropdown pattern — the chip you see in the row is the
   * same chip you click on in the menu.
   */
  color?: TagColor;
};

type SelectProps<T extends string> = {
  value: T | "";
  /** Keep the list open after a toggle. onChange receives the toggled key. */
  multiple?: { values: readonly T[]; rows?: number };
  onChange: (value: T) => void;
  options: SelectOption<T>[];
  placeholder?: string;
  size?: "md" | "sm";
  className?: string;
  disabled?: boolean;
  /**
   * Show a search field over the options. Defaults on for tagged options,
   * and for lists of more than SHEET_SEARCH_MIN_ITEMS options; pass
   * `false` to opt out.
   */
  searchable?: boolean;
  /**
   * Title of the phone bottom sheet. Defaults to the field's label (its
   * `<label for>`, `aria-labelledby` or enclosing `<Field>`), then
   * `aria-label`, then a page-supplied `placeholder`.
   */
  sheetTitle?: string;
  /** Allow an empty selection rendered as `clearLabel`. */
  clearable?: boolean;
  clearLabel?: string;
  /** Min width of the popup menu in px. Defaults to the trigger width. */
  menuMinWidth?: number;
  /**
   * What the closed trigger shows in place of the selected option's label,
   * e.g. "PST" for a time zone whose menu row reads "Pacific time".
   */
  triggerLabel?: ReactNode;
  /**
   * When true, the menu is open on first render. Used for cell-edit
   * inputs in the record table, where clicking the cell should drop
   * straight into an open menu (no extra click on the trigger).
   */
  defaultOpen?: boolean;
  /**
   * Fires every time the menu closes — whether by selection, click-
   * outside, or Escape. Cell-edit inputs use this to distinguish a
   * "user cancelled" close from a "user picked something" close.
   */
  onClose?: () => void;
  /** Hide the trigger entirely — used when we want the menu to float
   * above a custom anchor (like a table cell). */
  triggerless?: boolean;
  /** External anchor rect for triggerless mode (pageX/Y coords). */
  anchorRect?: { top: number; bottom: number; left: number; width: number };
  style?: React.CSSProperties;
  id?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
};

export function Select<T extends string>({
  value,
  multiple,
  onChange,
  options,
  placeholder: placeholderProp,
  size = "md",
  className,
  disabled,
  searchable,
  sheetTitle,
  clearable,
  clearLabel = "— none —",
  menuMinWidth,
  triggerLabel,
  defaultOpen = false,
  onClose,
  triggerless = false,
  anchorRect,
  style,
  id,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
}: SelectProps<T>) {
  const placeholder = placeholderProp ?? "Select…";
  const [open, setOpen] = useState(defaultOpen);
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const sheetTitleId = `${generatedId}-sheet-title`;
  const [isPhone, setIsPhone] = useState(
    () => typeof window !== "undefined" && window.matchMedia(bottomSheetMediaQuery).matches,
  );
  // Sentence-length hints read as descriptions: stack them under the label
  // and keep the menu to the trigger's width instead of one very long line.
  const described = useMemo(() => options.some((o) => (o.hint?.length ?? 0) > 28), [options]);
  // Phones use a bottom sheet for long, searchable or described option lists;
  // a short list (Yes / No, a few statuses) stays an anchored popover.
  const isBottomSheet = isPhone && (
    Boolean(multiple) || described
    || Boolean(searchable ?? options.some((o) => o.color))
    || options.length + (clearable ? 1 : 0) > SHEET_MIN_ITEMS
  );
  // Keeps the bottom sheet above the on-screen keyboard: iOS overlays the
  // keyboard on the layout viewport, so a `bottom: 0` sheet disappears
  // behind it the moment the search input is focused.
  const keyboardFrame = useVisualViewportFrame(open && isBottomSheet);
  // Closing by backdrop tap or swipe hands focus back to the trigger, like Esc.
  const dismiss = () => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };
  useSheetDrag(menuRef, { enabled: open && isBottomSheet, onDismiss: dismiss });
  const layer = useFloatingLayerStack(open);
  // The sheet is titled with the field it was opened from.
  const resolvedSheetTitle = useSheetTitle(open, () => ({
    explicit: sheetTitle,
    trigger: triggerRef.current,
    ariaLabel,
    placeholder: placeholderProp,
    fallback: "Choose an option",
  }));
  // Notify parents exactly once per open→close cycle. We don't want
  // `onClose` to fire when we first mount with `defaultOpen=true`.
  const wasOpenRef = useRef(defaultOpen);
  useEffect(() => {
    if (wasOpenRef.current && !open) {
      onClose?.();
    }
    wasOpenRef.current = open;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const selected = options.find((o) => o.value === value);

  // Large lists are searchable at any width. The field stays unfocused
  // when a sheet opens so the keyboard won't hide the available choices.
  const renderedSearchable = searchable ?? (options.length > SHEET_SEARCH_MIN_ITEMS || options.some(o => o.color));
  const searchRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(
    () => (renderedSearchable ? searchOptions(options, query) : options),
    [options, query, renderedSearchable],
  );

  const visibleItems: (SelectOption<T> | { value: ""; label: string; _clear: true })[] = useMemo(() => {
    // The clear row only earns its place when there is something to clear,
    // and it is noise in a filtered result list.
    if (!multiple && clearable && value && !query.trim()) {
      return [{ value: "" as const, label: clearLabel, _clear: true }, ...filtered];
    }
    return filtered;
  }, [multiple, clearable, clearLabel, filtered, query, value]);

  const enabled = useMemo(() => visibleItems.flatMap((item, index) =>
    "disabled" in item && item.disabled ? [] : [index]), [visibleItems]);
  const activeId = enabled.includes(activeIdx) ? `${controlId}-option-${activeIdx}` : undefined;

  useEffect(() => {
    const media = window.matchMedia(bottomSheetMediaQuery);
    const update = () => setIsPhone(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const position = usePickerPosition({
    open: open && !isBottomSheet, trigger: triggerRef, panel: menuRef,
    anchor: triggerless ? anchorRect : undefined, menuMinWidth: menuMinWidth ?? 0,
    onAnchorLost: () => setOpen(false),
  });

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!layer.isTop() || triggerRef.current?.contains(t)) return;
      if (menuRef.current?.contains(t)) return;
      setOpen(false);
      // One tap closes one layer: not also the dialog behind the menu.
      swallowFollowingClick({ onlyBackdrops: true });
    };
    // Capture phase: the open menu owns Esc, so the drawer or dialog it sits
    // in never sees it, wherever focus is. A layer stacked above it (a
    // select in a sheet opened from this one) handles its own Esc first.
    const onKey = (e: KeyboardEvent) => {
      // Tab from outside the list (focus still on the trigger) moves on
      // as usual and takes the list with it; inside, onMenuKey handles it.
      if (e.key === "Tab" && !triggerless && layer.isTop() && !menuRef.current?.contains(e.target as Node)) {
        setOpen(false);
        return;
      }
      if (e.key === "Escape" && layer.isTop()) {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- layer.isTop is stable
  }, [open, triggerless, layer.isTop]);

  // Track the index rather than the options array. Toggling a check box can
  // rerender the form with a new array and should leave the cursor in place.
  const selectedIndex = multiple || query.trim() ? undefined : enabled.find(i => visibleItems[i].value === value);
  const initialIndex = selectedIndex ?? enabled[0] ?? -1;
  useLayoutEffect(() => {
    if (!open) setQuery("");
    else setActiveIdx(initialIndex);
  }, [open, initialIndex, query]);

  useLayoutEffect(() => {
    if (!open || menuRef.current?.contains(document.activeElement)) return;
    const target = !isBottomSheet && renderedSearchable ? searchRef.current : listRef.current;
    target?.focus({ preventScroll: true });
  }, [open, renderedSearchable, isBottomSheet]);

  // Keep the keyboard-focused option visible as the user moves through the menu.
  useEffect(() => {
    if (!open || !menuRef.current) return;
    const items = menuRef.current.querySelectorAll<HTMLElement>(".menu__list .menu__item");
    const list = menuRef.current.querySelector<HTMLElement>(".menu__list");
    const item = items[activeIdx];
    if (!list || !item) return;
    // scrollIntoView can move the page while a low trigger's portal is being
    // flipped above it, firing the page-scroll dismissal. Scroll only the list.
    const bounds = list.getBoundingClientRect();
    const active = item.getBoundingClientRect();
    if (active.top < bounds.top) list.scrollTop -= bounds.top - active.top;
    else if (active.bottom > bounds.bottom) list.scrollTop += active.bottom - bounds.bottom;
  }, [activeIdx, open, query, position?.maxHeight]);

  const commit = (idx: number) => {
    const item = visibleItems[idx];
    if (!item || (!("_clear" in item) && item.disabled)) return;
    onChange(item.value as T);
    if (multiple) {
      setActiveIdx(idx);
      if (document.activeElement !== searchRef.current) {
        listRef.current?.focus({ preventScroll: true });
      }
      return;
    }
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };

  const onTriggerKey = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      setOpen(true);
    }
  };

  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing || !layer.isTop()) return;
    const typing = e.target === searchRef.current;
    const choose = e.key === "Enter" || (e.key === " " && !typing && e.target === listRef.current);
    if (e.target !== listRef.current && !typing) return;
    if (typing && query && (e.key === "Home" || e.key === "End")) return;
    if (choose || ["ArrowDown", "ArrowUp", "Home", "End", "Escape", "Tab"].includes(e.key)) e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    } else if (e.key === "Tab") {
      e.preventDefault();
      setOpen(false);
      focusAdjacentTo(triggerRef.current, e.shiftKey);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActiveIdx(i => enabled[enabled.indexOf(i) + step] ?? i);
    } else if (choose) {
      e.preventDefault();
      commit(activeIdx);
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      setActiveIdx(enabled[e.key === "Home" ? 0 : enabled.length - 1] ?? -1);
    } else if (!typing && e.target === listRef.current && searchRef.current &&
        e.key.length === 1 && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      searchRef.current.focus({ preventScroll: true });
      setQuery(e.key);
    }
  };

  const searchField = renderedSearchable ? (
    <div className="menu__search">
      <Search size={12} />
      <input
        ref={searchRef}
        aria-label={`Search ${resolvedSheetTitle}`}
        aria-autocomplete="list"
        aria-controls={`${controlId}-menu`}
        aria-activedescendant={activeId}
        className="menu__search-input"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search…"
      />
    </div>
  ) : null;

  const triggerClass = [
    "select-trigger",
    size === "sm" ? "select-trigger--sm" : "",
    open ? "is-open" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <>
      {!triggerless && (
        <button
          ref={triggerRef}
          type="button"
          className={triggerClass}
          id={id}
          onClick={() => !disabled && setOpen((o) => !o)}
          onKeyDown={onTriggerKey}
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? `${controlId}-menu` : undefined}
          aria-label={ariaLabel}
          aria-describedby={ariaDescribedBy}
          aria-invalid={ariaInvalid}
          style={style}
        >
          <span className="select-trigger__label">
            {triggerLabel !== undefined ? triggerLabel : selected ? (
              selected.color ? (
                <Tag color={selected.color} text={selected.label} />
              ) : (
                <>
                  {selected.icon && <span className="select-trigger__icon">{selected.icon}</span>}
                  {selected.label}
                </>
              )
            ) : (
              <span className="select-trigger__placeholder">{placeholder}</span>
            )}
          </span>
          <ChevronDown size={size === "sm" ? 12 : 14} className="select-trigger__chev" />
        </button>
      )}
      {open
        ? createPortal(
            <>
              {isBottomSheet && (
                <div className="menu-backdrop" style={layer.backdrop} {...backdropDismissProps(dismiss)} />
              )}
              <div
                ref={menuRef}
                data-floating-layer=""
                id={isBottomSheet ? `${controlId}-sheet` : undefined}
                className={`menu${isBottomSheet ? " menu--sheet" : ""}${described ? " menu--described" : ""}`}
                role={isBottomSheet ? "dialog" : undefined}
                aria-modal={isBottomSheet || undefined}
                aria-labelledby={isBottomSheet ? sheetTitleId : undefined}
                onKeyDown={onMenuKey}
                style={{
                  ...layer.panel, ...position,
                  ...(isBottomSheet ? keyboardSheetStyle(keyboardFrame)
                    : described ? { width: Math.max(menuMinWidth ?? 0, 280) } : null),
                }}
              >
                {isBottomSheet ? (
                  <SheetHeader id={sheetTitleId} title={resolvedSheetTitle} onClose={dismiss}>
                    {searchField}
                  </SheetHeader>
                ) : searchField}
                <div
                  ref={listRef}
                  className="menu__list"
                  role="listbox"
                  aria-multiselectable={multiple ? true : undefined}
                  style={!isBottomSheet && multiple?.rows
                    ? { maxHeight: `calc(var(--control-h-action) * ${multiple.rows})` }
                    : undefined}
                  id={`${controlId}-menu`}
                  aria-label={isBottomSheet ? undefined : resolvedSheetTitle}
                  aria-labelledby={isBottomSheet ? sheetTitleId : undefined}
                  aria-activedescendant={activeId}
                  tabIndex={-1}
                >
                  {visibleItems.length === 0 && <div className="menu__empty" role="status">No results</div>}
                  {visibleItems.map((o, i) => {
                    const isActive = i === activeIdx;
                    const isSelected = multiple ? multiple.values.includes(o.value as T) : o.value === value;
                    const isClear = "_clear" in o;
                    const hasColor = !isClear && "color" in o && o.color;
                    // A "clear" row is plain muted text (see
                    // `.menu__item--clear`), not a chip, so it never reads
                    // as one of the choices.
                    const label = hasColor ? (
                      <Tag color={(o as SelectOption<T>).color!} text={o.label} />
                    ) : (
                      o.label
                    );
                    return (
                      <MenuRow
                        key={`${o.value}-${i}`}
                        id={`${controlId}-option-${i}`}
                        role="option"
                        ariaSelected={isSelected}
                        icon={multiple
                          ? isSelected ? <SquareCheck className="menu__item-check" /> : <Square />
                          : !isClear && !hasColor ? o.icon : undefined}
                        label={label}
                        hint={!isClear && !hasColor ? o.hint : undefined}
                        right={!multiple && isSelected ? <Check size={12} className="menu__item-check" /> : undefined}
                        active={isActive}
                        disabled={!isClear && o.disabled}
                        subtle={isClear}
                        onMouseEnter={() => { if (isClear || !o.disabled) setActiveIdx(i); }}
                        onClick={() => commit(i)}
                      />
                    );
                  })}
                </div>
                {multiple && (
                  <button type="button" className="btn" style={{ flexShrink: 0, marginTop: 4 }} onClick={dismiss}>
                    Done ({multiple.values.length})
                  </button>
                )}
              </div>
            </>,
            document.body,
          )
        : null}
    </>
  );
}

/**
 * The options a search finds, best first. Every word typed has to appear in
 * the label or the option's `keywords`, in any order, so "proposal request"
 * finds "Request for Proposal" and "quotation" finds an option that lists it
 * as a keyword. Best first: labels that start with what was typed, then
 * labels with words that start with each word typed, then labels that merely
 * contain the words, then whole-word matches in the keywords, then anything
 * else. Equal matches put the shorter label first (the closer fit), then keep
 * the list's own order.
 */
export function searchOptions<O extends { label: string; keywords?: string }>(options: readonly O[], query: string): O[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...options];
  const words = q.split(/\s+/);
  const wordsOf = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const rank = (option: O): number => {
    const label = option.label.toLowerCase();
    const keywords = option.keywords?.toLowerCase() ?? "";
    if (!words.every((word) => label.includes(word) || keywords.includes(word))) return -1;
    if (label.startsWith(q)) return 0;
    const labelWords = wordsOf(label);
    if (words.every((word) => labelWords.some((part) => part.startsWith(word)))) return 1;
    if (words.every((word) => label.includes(word))) return 2;
    const keywordWords = [...labelWords, ...wordsOf(keywords)];
    if (words.every((word) => keywordWords.some((part) => part.startsWith(word)))) return 3;
    return 4;
  };
  return options
    .map((option, index) => ({ option, index, rank: rank(option) }))
    .filter((entry) => entry.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.option.label.length - b.option.label.length || a.index - b.index)
    .map((entry) => entry.option);
}
