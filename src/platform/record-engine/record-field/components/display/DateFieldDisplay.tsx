import { useContext, useSyncExternalStore } from "react";
import type { FieldDisplayProps } from "../FieldDisplay";
import type { DateFieldConfig } from "../../../types";
import { formatDate, formatShortDate } from "../../../../../lib/format";
import { todayDateOnly } from "../../../../../../shared/dateOnly";
import { RecordTableStoreContext } from "../../../record-table/state/recordTableStore";

const FULL_DATE = "EEEE, MMMM d, yyyy";
const noSubscribe = () => () => {};

/**
 * The organization's today, from the table's date context (set from the
 * organization's time zone), so the year boundary follows the organization.
 * Outside a table: the browser's today.
 */
function useTableToday(): string {
  const store = useContext(RecordTableStoreContext);
  return useSyncExternalStore(
    store ? store.subscribe : noSubscribe,
    () => (store ? store.getState().dateContext.today : todayDateOnly()),
    () => (store ? store.getState().dateContext.today : todayDateOnly()),
  );
}

/**
 * A calendar date in a table cell a page draws itself (a pay date with a
 * badge beside it): the same short form and full-date tooltip as the date
 * column. Use inside a record table's `renderCell`.
 */
export function TableDate({ value, className }: { value: string | null | undefined; className?: string }) {
  const today = useTableToday();
  if (!value) return <span className="record-cell__empty">—</span>;
  const short = formatShortDate(value, today);
  return <span className={`record-cell__date${className ? ` ${className}` : ""}`} title={short === "—" ? undefined : formatDate(value, FULL_DATE)}>{short === "—" ? value : short}</span>;
}

/**
 * The one date cell for tables (design-system.md, Tables): "Mar 3" in the
 * current year, "Mar 3, 2025" otherwise, with the full date ("Monday, March
 * 3, 2026") in the tooltip. Date-times add the local time.
 */
export function DateFieldDisplay({ value, field }: FieldDisplayProps) {
  const today = useTableToday();
  if (value === null || value === undefined || value === "") {
    return <span className="record-cell__empty">—</span>;
  }
  const config = field.config as DateFieldConfig;
  const includeTime = config.includeTime ?? field.fieldType === "DATE_TIME";
  try {
    if (includeTime) {
      const d = new Date(String(value));
      if (Number.isNaN(d.getTime())) throw new RangeError("Invalid date");
      // The day as the clock beside it reads it (local), not the UTC day: 11 PM in Vancouver is still that day.
      const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
      return (
        <span className="record-cell__date" title={`${formatDate(day, FULL_DATE)}, ${time}`}>
          {formatShortDate(day, today)}
          <span className="record-cell__date-time"> {time}</span>
        </span>
      );
    }
    const text = String(value);
    const short = formatShortDate(text, today);
    if (short === "—") return <span className="record-cell__date">{text}</span>;
    return <span className="record-cell__date" title={formatDate(text, FULL_DATE)}>{short}</span>;
  } catch {
    return <span className="record-cell__date">{String(value)}</span>;
  }
}
