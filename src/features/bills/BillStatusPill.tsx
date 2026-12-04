import { AlertTriangle, Ban, CalendarCheck, CheckCircle2, CircleDashed, Clock3, PieChart, UserCheck } from "lucide-react";
import type { ToneVariant } from "../../components/ui";
import { STATUS_MEANING_TONE, StatusPill, type StatusMeaning } from "../../components/StatusPill";
import { BILL_STATUS_LABEL, type BillStatus } from "../../../shared/bills";

const ICONS = {
  draft: CircleDashed,
  awaiting_approval: UserCheck,
  open: Clock3,
  scheduled: CalendarCheck,
  partially_paid: PieChart,
  paid: CheckCircle2,
  overdue: AlertTriangle,
  canceled: Ban,
} as const;

/** What each bill status means (its colour comes from StatusPill's one map). */
export const BILL_STATUS_MEANING: Record<BillStatus, StatusMeaning> = {
  draft: "draft",
  awaiting_approval: "waiting",
  open: "open",
  scheduled: "scheduled",
  partially_paid: "partial",
  paid: "paid",
  overdue: "overdue",
  canceled: "void",
};

export const BILL_STATUS_TONE: Record<BillStatus, ToneVariant> = Object.fromEntries(
  Object.entries(BILL_STATUS_MEANING).map(([status, meaning]) => [status, STATUS_MEANING_TONE[meaning]]),
) as Record<BillStatus, ToneVariant>;

/** Status pill. Overdue reads with the days past due. */
export function BillStatusPill({ status, daysOverdue }: { status: BillStatus; daysOverdue?: number }) {
  const Icon = ICONS[status] ?? CircleDashed;
  const label = status === "overdue" && daysOverdue ? `Overdue ${daysOverdue}d` : BILL_STATUS_LABEL[status] ?? status;
  return (
    <StatusPill
      meaning={BILL_STATUS_MEANING[status] ?? "draft"}
      icon={<Icon size={12} aria-hidden="true" />}
      title={status === "overdue" && daysOverdue ? `${daysOverdue} days past due` : undefined}
    >
      {label}
    </StatusPill>
  );
}
