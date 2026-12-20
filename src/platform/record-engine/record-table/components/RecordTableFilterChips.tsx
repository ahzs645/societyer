import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowDownUp, ArrowUpRight, X } from "lucide-react";
import { computeIsSortEdited, useRecordTableState, useRecordTableStoreHandle } from "../state/recordTableStore";
import type { RecordField, ViewFilter, ViewFilterGroup } from "../../types";
import { describeFilter } from "../utils/filterLabels";
import { childFilterGroups, removeFilter, removeFilterGroup, rootFilterGroup } from "../utils/filterTree";
import { useIsBottomSheet } from "../../../../lib/useSheetDrag";

type Chip = {
  key: string;
  label: string;
  /** Phones: the view's sort, which reopens the "View options" sheet. */
  sort?: boolean;
  /** A page-level filter (`extraChips`): always applies, whatever the conditions' "Any of". */
  extra?: boolean;
  /** Index in `filters` of the condition the editor should focus. */
  focusIndex: number;
  remove: () => void;
  link?: RecordTableChipLink;
};

/**
 * A page the filtered-by value has, opened from its pill (a commodity code's
 * page, say): a real link, so a middle-click opens it in a new tab; a plain
 * click calls `onOpen`.
 */
export type RecordTableChipLink = { href: string; label: string; onOpen: () => void };
export type RecordTableExtraChip = { key: string; label: string; onRemove: () => void; link?: RecordTableChipLink };
const NO_EXTRA_CHIPS: readonly RecordTableExtraChip[] = [];
const NO_QUIET_FIELDS: readonly string[] = [];

const MORE_BUTTON_RESERVE = 84;
const CHIP_GAP = 6;

/** A pill's link to the page its value has; a modified click or a middle-click is the browser's (a new tab). */
function ChipLink({ link }: { link: RecordTableChipLink }) {
  return (
    <a
      className="record-table__chip-remove record-table__chip-link"
      href={link.href}
      title={link.label}
      aria-label={link.label}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        link.onOpen();
      }}
    >
      <ArrowUpRight size={11} aria-hidden="true" />
    </a>
  );
}

function groupChipLabel(group: ViewFilterGroup, filters: ViewFilter[], filterGroups: ViewFilterGroup[], columns: RecordField[]): string {
  const columnFor = (id: string) => columns.find((column) => column.fieldMetadataId === id);
  const parts = [
    ...filters.filter((filter) => filter.viewFilterGroupId === group.id).map((filter) => describeFilter(filter, columnFor(filter.fieldMetadataId))),
    ...childFilterGroups(filterGroups, group.id).map((child) => `(${groupChipLabel(child, filters, filterGroups, columns)})`),
  ];
  return parts.join(group.logicalOperator === "or" ? " or " : " and ");
}

/**
 * Active filters as pills above the table body. A pill reopens the filter
 * editor on its condition; pills that do not fit on one line fold into
 * "+N more" (which opens the editor with everything). Phones show every pill
 * in a row that swipes sideways instead: a narrow screen fits one or two, and
 * "+3 more" would hide what the list is filtered by.
 *
 * Phones also lead with the view's sort ("Sort: Last name ↑"), since the
 * toolbar folds Sort into its "View options" sheet; the pill opens that sheet.
 */
export function RecordTableFilterChips({
  extraChips = NO_EXTRA_CHIPS,
  onClearExtra,
  quietFieldIds = NO_QUIET_FIELDS,
}: {
  /**
   * Filters the page applies outside the table's own conditions (a source
   * facet kept in the URL, say), shown as pills in the same row. A pill opens
   * the filter editor, where the page offers them (the editor's `extra`).
   */
  extraChips?: readonly RecordTableExtraChip[];
  /** "Clear all" clears these with the table's conditions. */
  onClearExtra?: () => void;
  /**
   * Fields whose filter a page control already shows (a queue's segmented
   * choice beside the view picker): no pill of their own, and "Clear all"
   * leaves them as they are.
   */
  quietFieldIds?: readonly string[];
} = {}) {
  const filters = useRecordTableState((s) => s.filters);
  const filterGroups = useRecordTableState((s) => s.filterGroups);
  const columns = useRecordTableState((s) => s.columns);
  const sorts = useRecordTableState((s) => s.sorts);
  const sortEdited = useRecordTableState(computeIsSortEdited);
  const isPhone = useIsBottomSheet();
  const chipsSlot = useRecordTableState((s) => s.chipsSlot);
  const handle = useRecordTableStoreHandle();
  const containerRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [visibleCount, setVisibleCount] = useState<number>(Number.POSITIVE_INFINITY);

  const chips = useMemo<Chip[]>(() => {
    const root = rootFilterGroup(filterGroups);
    const columnFor = (id: string) => columns.find((column) => column.fieldMetadataId === id);
    const update = (next: { filters: ViewFilter[]; filterGroups: ViewFilterGroup[] }) => handle.set(next);
    const topLevel = filters
      .map((filter, index) => ({ filter, index }))
      .filter(({ filter }) => !filter.viewFilterGroupId || !root || filter.viewFilterGroupId === root.id || !filterGroups.some((group) => group.id === filter.viewFilterGroupId))
      .filter(({ filter }) => !quietFieldIds.includes(filter.fieldMetadataId));
    const result: Chip[] = topLevel.map(({ filter, index }) => ({
      key: filter.id ?? `${filter.fieldMetadataId}-${index}`,
      label: describeFilter(filter, columnFor(filter.fieldMetadataId)),
      focusIndex: index,
      remove: () => {
        const state = handle.get();
        update(removeFilter(state.filters, state.filterGroups, state.filters[index] ?? filter));
      },
    }));
    if (root) {
      for (const group of childFilterGroups(filterGroups, root.id)) {
        const firstIndex = filters.findIndex((filter) => filter.viewFilterGroupId === group.id);
        const label = groupChipLabel(group, filters, filterGroups, columns);
        if (!label) continue;
        result.push({
          key: group.id,
          label: `${group.logicalOperator === "or" ? "Any of" : "All of"}: ${label}`,
          focusIndex: Math.max(0, firstIndex),
          remove: () => {
            const state = handle.get();
            update(removeFilterGroup(state.filters, state.filterGroups, group.id));
          },
        });
      }
    }
    for (const extra of extraChips) {
      result.push({ key: `extra:${extra.key}`, label: extra.label, extra: true, focusIndex: -1, remove: extra.onRemove, link: extra.link });
    }
    // A view's own sort needs no row of its own on a phone.
    if (isPhone && sortEdited && sorts.length > 0) {
      const names = sorts.map((sort) => {
        const label = columnFor(sort.fieldMetadataId)?.field.label ?? "Field";
        return `${label} ${sort.direction === "desc" ? "↓" : "↑"}`;
      });
      result.unshift({
        key: "__sort",
        sort: true,
        label: `Sort: ${names.join(", ")}`,
        focusIndex: 0,
        remove: () => handle.get().setSorts([]),
      });
    }
    return result;
  }, [columns, extraChips, filterGroups, filters, handle, isPhone, quietFieldIds, sortEdited, sorts]);
  const filterChipCount = chips.filter((chip) => !chip.sort).length;
  // "Any of" describes the table's own conditions only.
  const conditionChipCount = chips.filter((chip) => !chip.sort && !chip.extra).length;

  const rootOperator = rootFilterGroup(filterGroups)?.logicalOperator;
  // Room kept for "Clear all" (and the "Any of" prefix when shown).
  const tailWidth = (filterChipCount > 0 ? 76 : 0) + (rootOperator === "or" && conditionChipCount > 1 ? 56 : 0);
  const signature = `${tailWidth}\u0000${chips.map((chip) => chip.label).join("\u0000")}`;
  useLayoutEffect(() => {
    const container = containerRef.current;
    const measure = measureRef.current;
    if (!container || !measure) return;
    const fit = () => {
      const available = container.clientWidth;
      const widths = Array.from(measure.children).map((child) => (child as HTMLElement).offsetWidth);
      let used = tailWidth;
      let count = 0;
      for (let index = 0; index < widths.length; index += 1) {
        const remaining = widths.length - index - 1;
        const next = used + widths[index] + CHIP_GAP;
        const reserve = remaining > 0 ? MORE_BUTTON_RESERVE : 0;
        if (next + reserve > available && count > 0) break;
        used = next;
        count += 1;
      }
      setVisibleCount((current) => (current === count ? current : count));
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(container);
    return () => observer.disconnect();
  }, [signature, tailWidth, isPhone, chipsSlot]);

  if (chips.length === 0) return null;

  const shown = isPhone ? chips : chips.slice(0, Math.max(1, visibleCount));
  const firstFilterChip = chips.find((chip) => !chip.sort && !chip.extra);
  const hiddenCount = chips.length - shown.length;

  const row = (
    <div className={`record-table__chips${isPhone ? " record-table__chips--swipe" : ""}`} ref={containerRef} role="group" aria-label={filterChipCount > 0 ? "Active filters" : "Active sort"}>
      {shown.map((chip) => (
        <Fragment key={chip.key}>
          {/* "Any of" leads the filter pills (after a phone's sort pill). */}
          {chip === firstFilterChip && rootOperator === "or" && conditionChipCount > 1 && <span className="record-table__chips-mode">Any of</span>}
          <span className={`record-table__chip${chip.sort ? " record-table__chip--sort" : ""}`}>
            <button
              type="button"
              className="record-table__chip-label"
              title={chip.sort ? `Change sort: ${chip.label}` : `Edit filter: ${chip.label}`}
              onClick={() => (chip.sort ? handle.get().requestViewOptions() : handle.get().requestFilterEditor(chip.focusIndex < 0 ? undefined : chip.focusIndex))}
            >
              {chip.sort && <ArrowDownUp size={11} aria-hidden="true" />}
              {chip.label}
            </button>
            {chip.link && <ChipLink link={chip.link} />}
            <button
              type="button"
              className="record-table__chip-remove"
              onClick={chip.remove}
              aria-label={chip.sort ? `Remove sort: ${chip.label}` : `Remove filter: ${chip.label}`}
            >
              <X size={11} />
            </button>
          </span>
        </Fragment>
      ))}
      {hiddenCount > 0 && (
        <button
          type="button"
          className="record-table__chip-more"
          onClick={() => handle.get().requestFilterEditor()}
          aria-label={`${hiddenCount} more ${hiddenCount === 1 ? "filter" : "filters"}`}
          title={chips.slice(shown.length).map((chip) => chip.label).join("\n")}
        >
          +{hiddenCount} more
        </button>
      )}
      {/* A single phone filter already has a dedicated remove target. */}
      {filterChipCount > (isPhone ? 1 : 0) && (
        <button
          type="button"
          className="record-table__chip-clear"
          onClick={() => {
            // Quiet filters (shown by a page control) stay; only top-level ones can be quiet.
            const kept = quietFieldIds.length ? handle.get().filters.filter((filter) => quietFieldIds.includes(filter.fieldMetadataId) && !filter.viewFilterGroupId) : [];
            handle.set({ filters: kept, filterGroups: [] });
            onClearExtra?.();
          }}
        >
          Clear all
        </button>
      )}
      {/* Phones show every chip. A hidden measuring row would add phantom scroll width. */}
      {!isPhone && <div ref={measureRef} className="record-table__chips-measure" aria-hidden="true">
        {chips.map((chip) => (
          <span key={chip.key} className="record-table__chip">
            <span className="record-table__chip-label">{chip.sort && <ArrowDownUp size={11} />}{chip.label}</span>
            {chip.link && <span className="record-table__chip-remove"><ArrowUpRight size={11} /></span>}
            <span className="record-table__chip-remove"><X size={11} /></span>
          </span>
        ))}
      </div>}
    </div>
  );
  // In the toolbar's own row when it offers one, else under it.
  return chipsSlot && !isPhone ? createPortal(row, chipsSlot) : row;
}
