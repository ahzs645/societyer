import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { Select } from "../../../components/Select";
import { useIsBottomSheet } from "../../../lib/useSheetDrag";
import { Segmented, type SegmentedItem } from "../../../components/primitives";

/**
 * A money list's status choice for its table toolbar (`quickFilters`): the
 * list's states as one Segmented with counts, and, when a summary tile has
 * narrowed the list, that filter as a chip ahead of it with its ×. When the
 * row is narrower than its choices it scrolls sideways, fades at the cut
 * edge, and keeps the chosen state in view. Phones use a status picker
 * beside the table tools so every choice is discoverable without swiping.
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
  const isPhone = useIsBottomSheet();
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
  }, [items.length, chip?.label, isPhone]);
  useLayoutEffect(() => {
    const row = ref.current;
    const active = row?.querySelector<HTMLElement>(".segmented__btn.is-active");
    if (!row || !active || row.scrollWidth <= row.clientWidth) return;
    const rowLeft = row.getBoundingClientRect().left;
    const left = active.getBoundingClientRect().left - rowLeft + row.scrollLeft;
    if (left < row.scrollLeft || left + active.offsetWidth > row.scrollLeft + row.clientWidth) {
      row.scrollLeft = Math.max(0, left - 16);
    }
  }, [value, chip?.label, isPhone]);
  const activeChip = chip && (
    <span className="money-status-filter__chip" role="status">
      {chip.label}
      <button type="button" aria-label={`Clear filter: ${chip.label}`} onClick={chip.onClear}>
        <X size={12} aria-hidden="true" />
      </button>
    </span>
  );
  if (isPhone) {
    const options = items.map((item) => ({
      value: item.id,
      label: item.label,
      hint: item.count?.toLocaleString("en-CA"),
      disabled: item.disabled,
    }));
    const active = options.find((option) => option.value === value);
    return (
      <>
        <Select<T>
          className="money-status-filter__picker"
          value={value}
          onChange={onChange}
          aria-label={[label, active?.label, active?.hint].filter(Boolean).join(", ")}
          sheetTitle={label}
          options={options}
          triggerLabel={active && (
            <>
              <span>{active.label}</span>
              {active.hint && <span className="record-table__view-count">{active.hint}</span>}
            </>
          )}
        />
        {activeChip}
      </>
    );
  }
  const className = ["money-status-filter", cut.start && "is-cut-start", cut.end && "is-cut-end"].filter(Boolean).join(" ");
  return (
    <span className={className} ref={ref}>
      {activeChip}
      <Segmented<T> aria-label={label} value={value} onChange={onChange} items={items} />
    </span>
  );
}
