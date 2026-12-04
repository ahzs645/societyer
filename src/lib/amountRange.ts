/**
 * An "is between" condition on an amount or number: both bounds in the
 * field's stored unit (cents for an `isCents` money field), inclusive, so an
 * amount equal to either bound matches. Saved in a view's filters as the
 * condition's value (`operator: "between"`), next to date ranges, which have
 * `start` / `end` / `preset` instead.
 */
export type AmountRangeValue = { min: number; max: number };

export function isAmountRangeValue(value: unknown): value is AmountRangeValue {
  if (!value || typeof value !== "object") return false;
  const { min, max } = value as { min?: unknown; max?: unknown };
  return typeof min === "number" && typeof max === "number" && Number.isFinite(min) && Number.isFinite(max);
}

/** Inclusive: an amount equal to either bound matches. */
export function amountInRange(amount: number, range: AmountRangeValue): boolean {
  return amount >= range.min && amount <= range.max;
}

/** What is wrong with a range a person typed, or null when it is usable. */
export function amountRangeProblem(min: number | undefined, max: number | undefined): string | null {
  if (min === undefined || max === undefined) return "Enter both amounts.";
  if (min > max) return "The first amount must not be larger than the second.";
  return null;
}
