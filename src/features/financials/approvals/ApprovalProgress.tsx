import type { ToneVariant } from "../../../components/ui";
import { STATUS_MEANING_TONE, StatusPill, type StatusMeaning } from "../../../components/StatusPill";
import type { QueueRow } from "./types";

/** "1 of 2 approvals" with one dot per required approval. */
export function ApprovalProgress({ row }: { row: Pick<QueueRow, "approvals" | "requiredApprovals" | "status"> }) {
  const required = Math.max(1, row.requiredApprovals);
  const count = Math.min(row.approvals.length, required);
  const complete = row.status === "Approved" || row.status === "Paid" || count >= required;
  return (
    <span className={`approval-progress${complete ? " is-complete" : ""}`}>
      <span className="approval-progress__dots" aria-hidden="true">
        {Array.from({ length: required }).map((_, index) => (
          <span key={index} className={`approval-progress__dot${index < count ? " is-filled" : ""}`} />
        ))}
      </span>
      <span className="approval-progress__label">
        {count} of {required} approval{required === 1 ? "" : "s"}
      </span>
    </span>
  );
}

/** What each claim status means; its colour comes from StatusPill's one map. */
export const CLAIM_STATUS_MEANING: Record<string, StatusMeaning> = {
  Draft: "draft",
  Submitted: "waiting",
  Approved: "open",
  Paid: "paid",
  Rejected: "declined",
  Recalled: "returned",
};

export const CLAIM_STATUS_TONE: Record<string, ToneVariant> = Object.fromEntries(
  Object.entries(CLAIM_STATUS_MEANING).map(([status, meaning]) => [status, STATUS_MEANING_TONE[meaning]]),
);

/** A claim's status pill ("Changes requested" when sent back). */
export function ClaimStatusPill({ status, changesRequested }: { status: string; changesRequested?: boolean }) {
  return (
    <StatusPill meaning={changesRequested ? "returned" : CLAIM_STATUS_MEANING[status] ?? "draft"}>
      {changesRequested ? "Changes requested" : CLAIM_STATUS_LABEL[status] ?? status}
    </StatusPill>
  );
}

export const CLAIM_STATUS_LABEL: Record<string, string> = {
  Draft: "Draft",
  Submitted: "Awaiting approval",
  Approved: "Approved, to pay",
  Paid: "Paid",
  Rejected: "Declined",
  Recalled: "Recalled",
};
