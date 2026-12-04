import { Badge } from "../../components/ui";
import type { PayrollCalculationStatus, PayrollRunType } from "../../../shared/payrollCalculation";

/** Plain words for a calculation's lifecycle, shown as the shared status badge. */
export const PAYROLL_STATUS: Record<PayrollCalculationStatus, { label: string; tone: "neutral" | "info" | "success" | "danger" }> = {
  draft: { label: "Draft", tone: "neutral" },
  approved: { label: "Approved", tone: "info" },
  finalized: { label: "Finalized", tone: "success" },
  reversed: { label: "Reversed", tone: "danger" },
};

export const PAYROLL_RUN_TYPE_LABELS: Record<PayrollRunType, string> = {
  regular: "Regular pay",
  bonus: "Bonus",
  off_cycle: "Off-cycle pay",
  final: "Final pay",
  correction: "Correction",
};

export function payrollRunTypeLabel(value: string) {
  return PAYROLL_RUN_TYPE_LABELS[value as PayrollRunType] ?? value.replaceAll("_", " ");
}

export function PayrollStatusBadge({ status }: { status: string }) {
  const entry = PAYROLL_STATUS[status as PayrollCalculationStatus];
  return <Badge tone={entry?.tone ?? "neutral"}>{entry?.label ?? status}</Badge>;
}
