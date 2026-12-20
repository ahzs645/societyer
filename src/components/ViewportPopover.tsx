import { useLayoutEffect, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { AUTOFOCUS_SELECTOR, getDialogFocusables, useDialogFocus } from "../lib/useDialogFocus";
import { useFloatingLayerStack } from "../lib/overlayStack";
import { pickerFrame } from "../lib/usePickerPosition";
import { isOutsidePointerEvent, swallowFollowingClick } from "../lib/floatingLayer";

/** Anchor mixed form controls to their trigger without clipping narrow screens. */
export function ViewportPopover({ open, onClose, anchorRef, label, className, align = "end", children }: {
  open: boolean;
  /** Which trigger edge the panel lines up with: its right ("end", the default) or its left ("start"). */
  align?: "start" | "end";
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  label: string;
  className: string;
  children: ReactNode;
}) {
  const ref = useDialogFocus<HTMLDivElement>(open, onClose);
  const layer = useFloatingLayerStack(open);
  const [placement, setPlacement] = useState<CSSProperties>({ visibility: "hidden" });
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = anchorRef.current?.getBoundingClientRect();
      const node = ref.current;
      if (!anchor || !node) return;
      // Layout size, not getBoundingClientRect: the entrance animation scales the
      // panel down for its first frames, which under-measured it and let a
      // full-width panel run off the edge on phones.
      const panel = { width: node.offsetWidth, height: node.offsetHeight };
      const { x, y, maxWidth, maxHeight: viewportHeight } = pickerFrame();
      const preferred = align === "start" ? anchor.left : anchor.right - panel.width;
      const left = Math.max(x, Math.min(preferred, x + maxWidth - panel.width));
      // The fixed phone bottom navigation covers the end of the viewport and sits
      // above page popovers, so it is the effective bottom edge when shown.
      const bottomNav = document.querySelector<HTMLElement>(".bottom-nav");
      // (offsetParent is always null for position: fixed, so test for a rendered box instead.)
      const navTop = bottomNav && bottomNav.getClientRects().length > 0 ? bottomNav.getBoundingClientRect().top : window.innerHeight;
      const limit = Math.min(y + viewportHeight, navTop - 8);
      // Decide on the natural height, not the capped one, so capping cannot flip the placement back and forth.
      const natural = Math.max(panel.height, ref.current?.scrollHeight ?? 0);
      const below = anchor.bottom + 4;
      const spaceBelow = limit - below;
      const spaceAbove = anchor.top - 4 - y;
      let top: number;
      let maxHeight: number;
      if (natural <= spaceBelow) { top = below; maxHeight = spaceBelow; }
      else if (natural <= spaceAbove) { top = anchor.top - 4 - natural; maxHeight = spaceAbove; }
      else if (spaceBelow >= spaceAbove) { top = below; maxHeight = Math.max(120, spaceBelow); }
      else { top = y; maxHeight = Math.max(120, spaceAbove); }
      maxHeight = Math.max(1, Math.min(maxHeight, limit - y));
      top = Math.max(y, Math.min(top, limit - Math.min(natural, maxHeight)));
      const next = { left, top, maxHeight, maxWidth, minWidth: Math.min(240, maxWidth), visibility: "visible" as const };
      setPlacement(current => current.left === left && current.top === top && current.maxHeight === maxHeight &&
        current.maxWidth === maxWidth && current.visibility === "visible" ? current : next);
    };
    place();
    const observer = new ResizeObserver(place);
    if (ref.current) observer.observe(ref.current);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    const onDown = (event: PointerEvent) => {
      // Nested portalled Select/DatePicker controls own their outside handling.
      if (!layer.isTop() || !isOutsidePointerEvent(event, ref, anchorRef)) return;
      swallowFollowingClick({ onlyBackdrops: true });
      onClose();
    };
    document.addEventListener("pointerdown", onDown);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open, anchorRef, onClose, ref, align, layer.isTop]);
  // The dialog starts hidden until measured. A focus attempt during that frame
  // can leave focus on the trigger inside its parent sheet.
  useLayoutEffect(() => {
    const panel = ref.current;
    if (!open || !panel || placement.visibility !== "visible" || document.activeElement !== anchorRef.current) return;
    const target = panel.querySelector<HTMLElement>(AUTOFOCUS_SELECTOR) ?? getDialogFocusables(panel)[0] ?? panel;
    target.focus({ preventScroll: true });
  }, [open, placement.visibility, anchorRef, ref]);
  if (!open) return null;
  return <div ref={ref} className={className} role="dialog" aria-label={label} tabIndex={-1}
    onKeyDown={event => {
      if (event.key !== "Escape" || event.defaultPrevented || !layer.isTop()) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }}
    style={{ ...placement, ...layer.panel, position: "fixed", right: "auto", overflowY: "auto" }}>{children}</div>;
}
