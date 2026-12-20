import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";

type Anchor = Pick<DOMRect, "top" | "left" | "bottom" | "width">;
type Options = {
  open: boolean;
  panel: RefObject<HTMLElement | null>;
  trigger: RefObject<HTMLElement | null>;
  /** A table cell or pointer position instead of a live trigger. */
  anchor?: Anchor;
  align?: "left" | "right";
  /** Menus are at least as wide as their trigger, within the viewport. */
  menuMinWidth?: number;
  onAnchorLost?: () => void;
};

/** Layout viewport coordinates bounded by the on-screen keyboard. */
export function pickerFrame() {
  const viewport = window.visualViewport;
  const margin = 8;
  return {
    x: (viewport?.offsetLeft ?? 0) + margin,
    y: (viewport?.offsetTop ?? 0) + margin,
    maxWidth: Math.max(1, (viewport?.width ?? window.innerWidth) - margin * 2),
    maxHeight: Math.max(1, (viewport?.height ?? window.innerHeight) - margin * 2),
  };
}

/** Place an anchored picker inside the visible frame, including while a
 * touch keyboard is open. Phone sheets have their own layout and opt out. */
export function usePickerPosition({ open, panel, trigger, anchor, align = "left", menuMinWidth, onAnchorLost }: Options): CSSProperties | undefined {
  const [position, setPosition] = useState<CSSProperties | null>(null);
  const lost = useRef(onAnchorLost);
  lost.current = onAnchorLost;
  useLayoutEffect(() => {
    const node = panel.current;
    if (!open || !node) {
      setPosition(null);
      return;
    }
    const viewport = window.visualViewport;
    const place = () => {
      const rect = anchor ?? trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const { x, y, maxWidth, maxHeight } = pickerFrame();
      const minWidth = menuMinWidth == null ? undefined : Math.min(maxWidth, Math.max(rect.width, menuMinWidth));
      // Entrance transforms scale the bounding rect. Measure the final size
      // instead, and re-check when the content or viewport changes.
      const width = Math.min(maxWidth, Math.max(minWidth ?? 0, node.offsetWidth));
      const height = Math.min(maxHeight, node.offsetHeight);
      const preferred = align === "right" ? rect.left + rect.width - width : rect.left;
      const left = Math.max(x, Math.min(preferred, x + maxWidth - width));
      const gap = rect.top === rect.bottom ? 0 : 4;
      const below = rect.bottom + gap;
      const above = rect.top - height - gap;
      const end = y + maxHeight - height;
      const top = Math.max(y, Math.min(end, below <= end ? below : above >= y ? above : end));
      // Action menus can set their own caps (e.g. meeting sections).
      // Only override them when the keyboard reduces the visible frame.
      const heightLimit = menuMinWidth == null || (viewport && viewport.height < window.innerHeight)
        ? maxHeight : undefined;
      const widthLimit = menuMinWidth == null || (viewport && viewport.width < window.innerWidth)
        ? maxWidth : undefined;
      setPosition(old => old && old.left === left && old.top === top && old.minWidth === minWidth &&
        old.maxWidth === widthLimit && old.maxHeight === heightLimit
        ? old : { left, top, minWidth, maxWidth: widthLimit, maxHeight: heightLimit, overflowY: "auto" });
    };
    const scroll = (event: Event) => {
      if (event.target instanceof Node && node.contains(event.target)) return;
      const rect = trigger.current?.getBoundingClientRect();
      // A snapshot anchor cannot be tracked after the surrounding table scrolls.
      if (lost.current && (anchor || !rect || rect.bottom <= 0 || rect.top >= window.innerHeight)) {
        lost.current();
        return;
      }
      place();
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(node);
    if (trigger.current) observer.observe(trigger.current);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", scroll, true);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", scroll, true);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
    };
  }, [open, anchor, trigger, panel, align, menuMinWidth]);
  return open ? position ?? { left: -9999, top: -9999 } : undefined;
}
