import {
  cloneElement,
  ReactElement,
  ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePickerPosition } from "../lib/usePickerPosition";
import { createPortal } from "react-dom";
import { MenuRow, MenuSectionLabel } from "./ui";
import { SheetHeader } from "./SheetHeader";
import { useSheetTitle } from "../lib/sheetTitle";
import { bottomSheetMediaQuery } from "../lib/breakpoints";
import { SHEET_MIN_ITEMS, useSheetDrag } from "../lib/useSheetDrag";
import { focusAdjacentTo } from "../lib/useDialogFocus";
import { useFloatingLayerStack } from "../lib/overlayStack";
import { backdropDismissProps, swallowFollowingClick } from "../lib/floatingLayer";

export type MenuItem = {
  id: string;
  label: ReactNode;
  icon?: ReactNode;
  hint?: ReactNode;
  /** Shown at the row's end and never cut off, such as a count; a long label wraps or shortens before it does. */
  right?: ReactNode;
  disabled?: boolean;
  destructive?: boolean;
  onSelect?: () => void;
};

export type MenuSection = {
  id: string;
  /** Optional section header label. */
  label?: string;
  items: MenuItem[];
};

type Props = (
  | { trigger: ReactElement; contextPoint?: never }
  | { trigger?: never; contextPoint: { x: number; y: number } }
) & {
  sections: MenuSection[];
  /** Min width in px for the menu. Default trigger width. */
  minWidth?: number;
  /** Additional styling for the anchored menu or phone sheet. */
  menuClassName?: string;
  /** Align menu to the trigger left or right edge. Default "left". */
  align?: "left" | "right";
  /** Accessible name of the anchored menu (e.g. the record it acts on). */
  label?: string;
  /**
   * Title of the phone bottom sheet. Defaults to the trigger's label,
   * `aria-label`, `title` or visible text.
   */
  sheetTitle?: string;
  /** Told when the menu opens or closes, however it was dismissed. */
  onOpenChange?: (open: boolean) => void;
  /** Non-interactive content above the first section (an account's name and email). */
  header?: ReactNode;
  /** Items have sentence-length hints: wrap each hint under its label instead of cutting it off. */
  described?: boolean;
};

export function Menu({ trigger, contextPoint, sections, minWidth, menuClassName, align = "left", label, sheetTitle, onOpenChange, header, described = false }: Props) {
  // Context menus are mounted only while open. Remember the originating
  // cell so dismissing the menu or opening a dialog has a focus target.
  const [open, setOpen] = useState(Boolean(contextPoint));
  const [origin] = useState(() => contextPoint && document.activeElement instanceof HTMLElement
    ? document.activeElement : null);
  const anchor = useMemo(() => contextPoint && ({
    left: contextPoint.x, top: contextPoint.y, bottom: contextPoint.y, width: 0,
  }), [contextPoint?.x, contextPoint?.y]);
  const openChange = useRef(onOpenChange);
  openChange.current = onOpenChange;
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current === open) return;
    wasOpen.current = open;
    openChange.current?.(open);
  }, [open]);
  const triggerRef = useRef<HTMLElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [isPhone, setIsPhone] = useState(
    () => typeof window !== "undefined" && window.matchMedia(bottomSheetMediaQuery).matches,
  );
  // Short action menus stay anchored popovers on phones too; only long ones
  // become a bottom sheet.
  const itemCount = sections.reduce((n, s) => n + s.items.length, 0);
  const isBottomSheet = isPhone && itemCount > SHEET_MIN_ITEMS;

  // Closing by Esc, backdrop or swipe hands focus back to the trigger.
  const dismiss = () => {
    setOpen(false);
    (triggerRef.current ?? origin)?.focus({ preventScroll: true });
  };
  useSheetDrag(menuRef, { enabled: open && isBottomSheet, onDismiss: dismiss });
  const layer = useFloatingLayerStack(open);
  const sheetTitleId = `${useId()}-sheet-title`;
  const resolvedSheetTitle = useSheetTitle(open && isBottomSheet, () => ({
    explicit: sheetTitle,
    trigger: triggerRef.current,
    useTriggerText: true,
    fallback: "Actions",
  }));

  const flat = useMemo(() => sections.flatMap((s) => s.items.filter((i) => !i.disabled)), [sections]);
  const [cursor, setActiveIdx] = useState(0);
  // Pinned record rows build their actions lazily on the trigger click.
  const activeIdx = cursor === -1 ? Math.max(0, flat.length - 1) : cursor;

  const position = usePickerPosition({
    open: open && !isBottomSheet, panel: menuRef, trigger: triggerRef, anchor,
    menuMinWidth: minWidth ?? 0, align, onAnchorLost: () => setOpen(false),
  });

  useEffect(() => {
    const media = window.matchMedia(bottomSheetMediaQuery);
    const update = () => setIsPhone(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!layer.isTop() || triggerRef.current?.contains(t)) return;
      if (menuRef.current?.contains(t)) return;
      setOpen(false);
      // The same tap must not also dismiss the dialog behind the menu.
      swallowFollowingClick({ onlyBackdrops: true });
    };
    // Capture phase, and the keys stop here: the open menu owns them, so
    // Esc closes only the menu (not the panel or dialog it sits in) and the
    // arrows don't also page through stacked cards behind it.
    const onKey = (e: KeyboardEvent) => {
      // A layer opened above this menu handles its own keys.
      if (!layer.isTop()) return;
      const own = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      if (e.key === "Escape") {
        own();
        dismiss();
      } else if (e.key === "Tab") {
        own();
        setOpen(false);
        focusAdjacentTo(triggerRef.current ?? origin, e.shiftKey);
      } else if (e.key === "ArrowDown") {
        own();
        setActiveIdx(Math.min(activeIdx + 1, flat.length - 1));
      } else if (e.key === "ArrowUp") {
        own();
        setActiveIdx(Math.max(activeIdx - 1, 0));
      } else if (e.key === "Home") {
        own();
        setActiveIdx(0);
      } else if (e.key === "End") {
        own();
        setActiveIdx(flat.length - 1);
      } else if (e.key === "Enter" && !(e.target instanceof Element && e.target.closest(".sheet-head"))) {
        own();
        const item = flat[activeIdx];
        if (item) select(item);
      }
    };
    document.addEventListener("mousedown", onDoc);
    // Capture leaves the right click that opened the menu alone.
    document.addEventListener("contextmenu", onDoc, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("contextmenu", onDoc, true);
      document.removeEventListener("keydown", onKey, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, flat, activeIdx, layer.isTop, origin]);

  // Focus, keyboard shortcuts and scrolling are the same for the trigger
  // button and for the record's right-click menu.
  useEffect(() => {
    if (!open) return;
    const rows = menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)');
    const row = rows?.[activeIdx];
    if (!row) {
      if (!rows?.length) menuRef.current?.focus({ preventScroll: true });
      else setActiveIdx(0);
      return;
    }
    row.focus({ preventScroll: true });
    const menu = menuRef.current!;
    const bounds = row.getBoundingClientRect();
    const panel = menu.getBoundingClientRect();
    const top = menu.querySelector(".sheet-head")?.getBoundingClientRect().bottom ?? panel.top;
    if (bounds.top < top) menu.scrollTop -= top - bounds.top;
    else if (bounds.bottom > panel.bottom) menu.scrollTop += bounds.bottom - panel.bottom;
  }, [open, activeIdx, flat.length, isBottomSheet]);

  const cloned = trigger && cloneElement(trigger, {
    ref: (node: HTMLElement | null) => {
      (triggerRef as React.MutableRefObject<HTMLElement | null>).current = node;
      const childRef = (trigger as ReactElement & { ref?: React.Ref<HTMLElement> }).ref;
      if (typeof childRef === "function") childRef(node);
      else if (childRef) {
        (childRef as React.MutableRefObject<HTMLElement | null>).current = node;
      }
    },
    onClick: (e: React.MouseEvent) => {
      trigger.props.onClick?.(e);
      if (e.defaultPrevented) return;
      setActiveIdx(0);
      setOpen((o) => !o);
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      trigger.props.onKeyDown?.(e);
      if (e.defaultPrevented || open || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
      e.preventDefault();
      e.stopPropagation();
      triggerRef.current?.click();
      if (e.key === "ArrowUp") setActiveIdx(-1);
    },
    "aria-haspopup": "menu",
    "aria-expanded": open,
  });

  const select = (item: MenuItem) => {
    if (item.disabled) return;
    // Back on the trigger first: an action that opens a dialog records the
    // trigger as the control to return to, not a menu row about to unmount.
    dismiss();
    item.onSelect?.();
  };

  const renderSections = () => {
    let runningIdx = 0;
    const rendered = sections.map((section, sIdx) => (
      <div key={section.id} className="menu__section">
        {section.label && <MenuSectionLabel>{section.label}</MenuSectionLabel>}
        {section.items.map((item) => {
          const isEnabled = !item.disabled;
          const myIdx = isEnabled ? runningIdx++ : -1;
          const isActive = isEnabled && myIdx === activeIdx;
          return (
            <MenuRow
              key={item.id}
              role="menuitem"
              icon={item.icon}
              label={item.label}
              hint={item.hint}
              right={item.right}
              active={isActive}
              disabled={item.disabled}
              destructive={item.destructive}
              onMouseEnter={() => isEnabled && setActiveIdx(myIdx)}
              onClick={() => select(item)}
            />
          );
        })}
        {sIdx < sections.length - 1 && <div className="menu__separator" />}
      </div>
    ));
    if (!header) return rendered;
    return (
      <>
        <div className="menu__header">{header}</div>
        <div className="menu__separator" />
        {rendered}
      </>
    );
  };

  return (
    <>
      {cloned}
      {open
        ? createPortal(
            <>
              {isBottomSheet && (
                <div className="menu-backdrop" style={layer.backdrop} {...backdropDismissProps(dismiss)} />
              )}
              <div
                ref={menuRef}
                tabIndex={-1}
                className={`menu menu--actions${menuClassName ? " " + menuClassName : ""}${isBottomSheet ? " menu--sheet" : ""}${described ? " menu--described" : ""}`}
                // Phones: a titled dialog around the menu. Desktop: the
                // anchored popover is the menu.
                role={isBottomSheet ? "dialog" : "menu"}
                aria-modal={isBottomSheet || undefined}
                aria-labelledby={isBottomSheet ? sheetTitleId : undefined}
                aria-label={isBottomSheet ? undefined : label}
                style={{ ...layer.panel, ...position }}
              >
                {isBottomSheet ? (
                  <>
                    <SheetHeader id={sheetTitleId} title={resolvedSheetTitle} onClose={dismiss} />
                    <div role="menu" aria-labelledby={sheetTitleId}>{renderSections()}</div>
                  </>
                ) : renderSections()}
              </div>
            </>,
            document.body,
          )
        : null}
    </>
  );
}
