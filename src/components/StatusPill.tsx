import type { ReactNode } from "react";
import { Badge, type ToneVariant } from "./ui";

/**
 * What a record's status means, whatever the record calls it. Every status
 * pill takes its colour from its meaning, so "overdue" is the same red on a
 * bill and an invoice, and "partly paid" the same amber.
 */
export type StatusMeaning =
  /** Being entered; nothing has happened yet. */
  | "draft"
  /** Waiting on someone: an approval, the bank. */
  | "waiting"
  /** Live and not settled: approved, issued, sent, in progress. */
  | "open"
  /** Planned for a date. */
  | "scheduled"
  /** Partly paid or partly done. */
  | "partial"
  /** Past its date and not settled. */
  | "overdue"
  /** Settled: paid, completed, balanced. */
  | "paid"
  /** No longer counts: void, canceled, reversed. */
  | "void"
  /** Turned down. */
  | "declined"
  /** Sent back for changes, or bounced back (a returned payment). */
  | "returned";

/** The one colour for each meaning. */
export const STATUS_MEANING_TONE: Record<StatusMeaning, ToneVariant> = {
  draft: "neutral",
  waiting: "purple",
  open: "info",
  scheduled: "turquoise",
  partial: "warn",
  overdue: "danger",
  paid: "success",
  void: "gray",
  declined: "danger",
  returned: "orange",
};

/**
 * A status as a pill: the colour comes from its meaning (STATUS_MEANING_TONE),
 * the words and icon from the record. `title` explains more on hover
 * ("16 days past due").
 */
export function StatusPill({
  meaning,
  icon,
  title,
  children,
}: {
  meaning: StatusMeaning;
  icon?: ReactNode;
  title?: string;
  children: ReactNode;
}) {
  return (
    <span className="status-pill" title={title} data-meaning={meaning}>
      <Badge tone={STATUS_MEANING_TONE[meaning]}>
        {icon}
        {icon ? " " : null}
        {children}
      </Badge>
    </span>
  );
}
