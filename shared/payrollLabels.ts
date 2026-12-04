/**
 * Plain-language labels for payroll values that are stored as codes
 * (`off_cycle`, `FullTime`, `biweekly`, `draft`), so no screen shows the code.
 * Every label falls back to a tidied version of the code, never to blank.
 */
import { PAY_FREQUENCY_LABELS as SCHEDULE_PAY_FREQUENCY_LABELS } from "./payrollPaySchedule";

/** A stored code as words: `off_cycle` → "Off cycle", `FullTime` → "Full time". */
export function humanizeCode(value: string | undefined | null): string {
  const text = String(value ?? "").trim();
  if (!text) return "";
  const words = text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function labelFrom(labels: Record<string, string>, value: string | undefined | null) {
  const key = String(value ?? "");
  return Object.prototype.hasOwnProperty.call(labels, key) ? labels[key] : humanizeCode(key);
}

export const PAY_RUN_TYPE_LABELS: Record<string, string> = {
  regular: "Regular",
  bonus: "Bonus",
  off_cycle: "Off-cycle",
  final: "Final pay",
  correction: "Correction",
  reversal: "Reversal",
};
export const payRunTypeLabel = (value: string | undefined | null) => labelFrom(PAY_RUN_TYPE_LABELS, value || "regular");

export const EMPLOYMENT_TYPE_LABELS: Record<string, string> = {
  FullTime: "Full-time",
  PartTime: "Part-time",
  Casual: "Casual",
  Contractor: "Contractor",
};
export const employmentTypeLabel = (value: string | undefined | null) => labelFrom(EMPLOYMENT_TYPE_LABELS, value);

/** The pay schedule's own labels, so every frequency (quarterly and annual included) reads the same everywhere. */
export const PAY_FREQUENCY_LABELS: Record<string, string> = { ...SCHEDULE_PAY_FREQUENCY_LABELS };
export const payFrequencyLabel = (value: string | undefined | null) => labelFrom(PAY_FREQUENCY_LABELS, value);

export const PAYROLL_CALCULATION_STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  approved: "Approved",
  finalized: "Finalized",
  reversed: "Reversed",
};
export const payrollCalculationStatusLabel = (value: string | undefined | null) => labelFrom(PAYROLL_CALCULATION_STATUS_LABELS, value);

/** Where a pay run came from, as the pay runs list shows it. */
export function payRunSourceLabel(run: { source?: string; providerName?: string }): string {
  if (run.source === "native" || run.source === "native_reversal") return "Calculated in Societyer";
  if (run.source === "import") return run.providerName?.trim() || "Imported";
  return "Entered";
}

/** Where a recorded pay run stands, as the pay runs list shows it. */
export type PayRunStatus = "scheduled" | "recorded" | "finalized" | "partly_paid" | "paid" | "reversed" | "reversal";
export const PAY_RUN_STATUS_LABELS: Record<PayRunStatus, string> = {
  scheduled: "Scheduled",
  recorded: "Recorded",
  finalized: "Finalized",
  partly_paid: "Partly paid",
  paid: "Paid",
  reversed: "Reversed",
  reversal: "Reversal",
};
export const PAY_RUN_STATUS_TONES: Record<PayRunStatus, "neutral" | "success" | "warn" | "danger" | "info"> = {
  scheduled: "info",
  recorded: "neutral",
  finalized: "neutral",
  partly_paid: "warn",
  paid: "success",
  reversed: "danger",
  reversal: "neutral",
};

/**
 * A run's status: reversed or a reversal first, then scheduled (pay date
 * ahead), then paid from the bank (a calculated run's recorded payments, or
 * an entered run's linked bank line), else finalized (calculated) or recorded.
 */
export function payRunStatus(
  run: { payDate: string; source?: string; runType?: string; reversedDate?: string; calculationId?: string; transactionId?: string; netCents?: number; paidNetCents?: number },
  today: string,
): PayRunStatus {
  if (run.reversedDate) return "reversed";
  if (run.source === "native_reversal" || run.runType === "reversal") return "reversal";
  if (run.payDate > today) return "scheduled";
  if (run.calculationId) {
    const paid = Number(run.paidNetCents ?? 0);
    if (paid > 0 && paid >= Number(run.netCents ?? 0)) return "paid";
    if (paid > 0) return "partly_paid";
    return "finalized";
  }
  return run.transactionId ? "paid" : "recorded";
}

/**
 * A run that should be in the books and isn't: not posted, and neither
 * scheduled (pay date ahead), a reversal (it follows its original) nor
 * reversed. The pay runs list's "Not posted" badge and the payroll home's
 * to-do both use it.
 */
export function payRunAwaitingBooks(status: PayRunStatus, posted: boolean, expected = true): boolean {
  return expected && !posted && status !== "scheduled" && status !== "reversal" && status !== "reversed";
}

/**
 * Whether Societyer's own payroll journal is expected to put a run in the
 * books. Runs calculated or entered in Societyer are. An imported run is only
 * once the workspace has started posting payroll: on or after the pay date of
 * the earliest run it has posted (`postingStart`). Imported history before
 * that usually reached the books through the categorized bank payment or
 * imported books, so it is shown as not posted but isn't a to-do.
 */
export function payRunExpectedInBooks(run: { source?: string; calculationId?: string; payDate: string }, postingStart: string | null | undefined): boolean {
  if (run.calculationId || run.source !== "import") return true;
  return Boolean(postingStart) && run.payDate >= String(postingStart);
}

/** Which runs are in the books: by run id, by calculation id, and the first posted run's pay date. */
export type PayrollLedgerStatus = { runs: Record<string, string>; calculations: Record<string, string>; postingStart?: string | null };

/** Is this run's payroll journal posted. */
export function payRunPosted(run: { _id: string; calculationId?: string }, ledger: PayrollLedgerStatus): boolean {
  return Boolean(run.calculationId ? ledger.calculations[run.calculationId] : ledger.runs[run._id]);
}

/**
 * A run's place in the books, as the pay runs list, the payroll home's to-do
 * and the finance "Needs you" card all count it: posted, awaiting its journal,
 * or not expected (scheduled, a reversal, reversed, or imported history).
 */
export function payRunBooksState(
  run: Parameters<typeof payRunStatus>[0] & { _id: string },
  today: string,
  ledger: PayrollLedgerStatus,
): "posted" | "awaiting" | "not_expected" {
  if (payRunPosted(run, ledger)) return "posted";
  return payRunAwaitingBooks(payRunStatus(run, today), false, payRunExpectedInBooks(run, ledger.postingStart)) ? "awaiting" : "not_expected";
}

/**
 * Why employment ended. Each reason suggests a record of employment code
 * (Service Canada's ROE reason codes), which the treasurer can still change
 * on the record of employment itself.
 */
export const EMPLOYMENT_END_REASONS = [
  { value: "resigned", label: "They resigned", roeCode: "E" },
  { value: "retired", label: "They retired", roeCode: "E" },
  { value: "laid_off", label: "Not enough work, or the contract or season ended", roeCode: "A" },
  { value: "dismissed", label: "You ended their employment", roeCode: "M" },
  { value: "other", label: "Another reason", roeCode: "K" },
] as const;
export type EmploymentEndReason = (typeof EMPLOYMENT_END_REASONS)[number]["value"];
export const EMPLOYMENT_END_REASON_VALUES = EMPLOYMENT_END_REASONS.map((reason) => reason.value) as readonly EmploymentEndReason[];
export function employmentEndReasonLabel(value: string | undefined | null): string {
  return EMPLOYMENT_END_REASONS.find((reason) => reason.value === value)?.label ?? humanizeCode(value);
}

/** Current, leaving (last day still ahead) or former, from the stored last day. */
export type EmploymentState = "current" | "leaving" | "former";
export function employmentState(employee: { endDate?: string | null }, today: string): EmploymentState {
  if (!employee.endDate) return "current";
  return employee.endDate < today ? "former" : "leaving";
}

/** The CRA's two ways of working out income tax (T4127), as a person reads them. */
export const CRA_METHOD_LABELS: Record<string, string> = {
  option1: "Option 1, annualized current pay",
  option2: "Option 2, cumulative average",
};
export const craMethodLabel = (value: string | undefined | null) => labelFrom(CRA_METHOD_LABELS, value);
