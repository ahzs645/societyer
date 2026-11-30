import { daysBetween, formatDayShort, formatMonth } from "./dates";
import { thinIndexes } from "./scales";

export type AxisTick = { index: number; label: string };

/**
 * X-axis ticks for evenly spaced date rows. Short spans tick by day, medium
 * spans by month (year shown on January and the first tick), long spans by
 * year. Labels keep at least `minGap` pixels apart.
 */
export function timeTicks(dates: string[], plotWidth: number, minGap = 64): AxisTick[] {
  const n = dates.length;
  if (n === 0) return [];
  if (n === 1) return [{ index: 0, label: formatDayShort(dates[0]) }];
  const span = daysBetween(dates[0], dates[n - 1]);
  const pxPerRow = plotWidth / Math.max(1, n - 1);

  if (span <= 62) {
    return thinIndexes(n, plotWidth, minGap).map((index) => ({ index, label: formatDayShort(dates[index]) }));
  }

  // Candidate rows: the first row of each month (or year for long spans).
  const yearly = span > 365 * 3;
  const candidates: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const prev = i === 0 ? null : dates[i - 1];
    const changed = prev === null || (yearly ? prev.slice(0, 4) !== dates[i].slice(0, 4) : prev.slice(0, 7) !== dates[i].slice(0, 7));
    if (changed) candidates.push(i);
  }
  // Drop a leading partial-period tick that would crowd the next one.
  const partialStart = yearly ? dates[0].slice(5) !== "01-01" : dates[0].slice(8) !== "01";
  if (partialStart && candidates.length > 1 && (candidates[1] - candidates[0]) * pxPerRow < minGap) candidates.shift();

  const every = Math.max(1, Math.ceil(minGap / Math.max(1, avgGap(candidates) * pxPerRow)));
  const picked = candidates.filter((_, i) => i % every === 0);
  const ticks = picked.map((index, i) => {
    const date = dates[index];
    if (yearly) return { index, label: date.slice(0, 4) };
    const withYear = i === 0 || date.slice(5, 7) === "01" || picked[i - 1] === undefined || dates[picked[i - 1]].slice(0, 4) !== date.slice(0, 4);
    return { index, label: formatMonth(date, withYear) };
  });
  return withoutOverlaps(ticks, pxPerRow, plotWidth);
}

/** Rough width of an axis label at the chart's 11px type. */
const LABEL_CHAR_PX = 6.5;
const LABEL_GAP_PX = 8;

/**
 * Drops ticks whose labels would touch the one before: labels with a year
 * ("Dec 2025", "Mar 2026") are wider than the spacing `minGap` assumed, and
 * the first label is start-anchored, so it reaches further right. Mirrors the
 * chart's anchoring: the first label starts at its tick, one near the right
 * edge ends at it, the rest are centred.
 */
function withoutOverlaps(ticks: AxisTick[], pxPerRow: number, plotWidth: number): AxisTick[] {
  const kept: AxisTick[] = [];
  let lastRight = Number.NEGATIVE_INFINITY;
  ticks.forEach((tick, i) => {
    const x = tick.index * pxPerRow;
    const width = tick.label.length * LABEL_CHAR_PX;
    const left = i === 0 ? x : x > plotWidth - 28 ? x - width : x - width / 2;
    if (left < lastRight + LABEL_GAP_PX) return;
    kept.push(tick);
    lastRight = left + width;
  });
  return kept;
}

function avgGap(indexes: number[]) {
  if (indexes.length < 2) return Number.POSITIVE_INFINITY;
  return (indexes[indexes.length - 1] - indexes[0]) / (indexes.length - 1);
}
