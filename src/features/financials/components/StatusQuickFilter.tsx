import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { Segmented, type SegmentedItem } from "../../../components/primitives";

/**
 * A money list's status choice for its table toolbar (`quickFilters`): the
 * list's states as one Segmented with counts, and, when a summary tile has
 * narrowed the list, that filter as a chip ahead of it with its ×. When the
 * row is narrower than its choices it scrolls sideways, fades at the cut
 * edge, and keeps the chosen state in view.
 */
export function StatusQuickFilter<T extends string>({
  label,
  value,
  onChange,
  items,
  chip,
}: {
  /** Names the group for screen readers ("Bill status"). */
  label: string;
  value: T;
  onChange: (next: T) => void;
  items: SegmentedItem<T>[];
  /** A tile's filter on top of the status: what it shows and how to clear it. */
  chip?: { label: string; onClear: () => void } | null;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState({ start: false, end: false });
  useEffect(() => {
    const row = ref.current;
    if (!row) return;
    const measure = () => {
      const start = row.scrollLeft > 2;
      const end = row.scrollLeft + row.clientWidth < row.scrollWidth - 2;
      setCut((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
    };
    measure();
    row.addEventListener("scroll", measure, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(row);
    return () => {
      row.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
  }, [items.length, chip?.label]);
  useLayoutEffect(() => {
    const row = ref.current;
    const active = row?.querySelector<HTMLElement>(".segmented__btn.is-active");
    if (!row || !active || row.scrollWidth <= row.clientWidth) return;
    const rowLeft = row.getBoundingClientRect().left;
    const left = active.getBoundingClientRect().left - rowLeft + row.scrollLeft;
    if (left < row.scrollLeft || left + active.offsetWidth > row.scrollLeft + row.clientWidth) {
      row.scrollLeft = Math.max(0, left - 16);
    }
  }, [value, chip?.label]);
  const className = ["money-status-filter", cut.start && "is-cut-start", cut.end && "is-cut-end"].filter(Boolean).join(" ");
  return (
    <span className={className} ref={ref}>
      {chip && (
        <span className="money-status-filter__chip" role="status">
          {chip.label}
          <button type="button" aria-label={`Clear filter: ${chip.label}`} onClick={chip.onClear}>
            <X size={12} aria-hidden="true" />
          </button>
        </span>
      )}
      <Segmented<T> aria-label={label} value={value} onChange={onChange} items={items} />
    </span>
  );
}
