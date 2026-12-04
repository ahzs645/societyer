/**
 * An optional "access ends on" date for a finance seat (Treasurer, Bookkeeper,
 * Accountant): an accountant engaged for one year-end stops having access
 * without anyone remembering to remove them. The person can sign in through
 * the end of that day in the organization's own time zone; from the next day
 * every request is refused. Other roles ignore the date.
 */
import { FINANCE_ROLES } from "./financeRoles";
import { resolutionCalendarDate, resolutionTimeZone } from "./writtenResolutionEvidence";

export const FINANCE_ACCESS_REMINDER_DAYS = 7;

type SeatLike = Readonly<Record<string, unknown>> & { role?: unknown; accessEndsOn?: unknown };
type OrganizationLike = Parameters<typeof resolutionTimeZone>[0];

export function isFinanceSeat(role: unknown): boolean {
  return (FINANCE_ROLES as readonly string[]).includes(String(role ?? ""));
}

export function isAccessDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** Today's date where the organization is. */
export function organizationLocalDate(organization: OrganizationLike | Record<string, unknown> | null | undefined, nowISO = new Date().toISOString()): string {
  return resolutionCalendarDate(nowISO, resolutionTimeZone(organization as OrganizationLike)) ?? nowISO.slice(0, 10);
}

/** The finance seat's end date, when it applies to this membership. */
export function financeAccessEndsOn(user: SeatLike): string | null {
  return isFinanceSeat(user.role) && isAccessDate(user.accessEndsOn) ? user.accessEndsOn : null;
}

/** Whether a finance seat's access has ended (the day after its end date onward). */
export function financeAccessEnded(user: SeatLike, organization: OrganizationLike | Record<string, unknown> | null | undefined, nowISO = new Date().toISOString()): boolean {
  const endsOn = financeAccessEndsOn(user);
  return !!endsOn && organizationLocalDate(organization, nowISO) > endsOn;
}

export function financeAccessEndedMessage(endsOn: string): string {
  return `Your finance access to this workspace ended on ${endsOn}. Ask an owner to extend it.`;
}

/** Days from today to the end date (0 on the last day), or null. */
export function daysUntilAccessEnds(user: SeatLike, organization: OrganizationLike | Record<string, unknown> | null | undefined, nowISO = new Date().toISOString()): number | null {
  const endsOn = financeAccessEndsOn(user);
  if (!endsOn) return null;
  const today = organizationLocalDate(organization, nowISO);
  return Math.round((Date.parse(`${endsOn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

/** Validate an end date someone enters (empty clears it). */
export function validateAccessEndsOn(value: unknown, role: unknown, today: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (!isAccessDate(value)) return "Enter the date access ends as YYYY-MM-DD.";
  if (!isFinanceSeat(role)) return "An end date applies only to the Treasurer, Bookkeeper and Accountant roles.";
  if (value < today) return "Choose today or a later date for access to end.";
  return null;
}
