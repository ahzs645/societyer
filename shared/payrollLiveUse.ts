import { isCalendarDate } from "./businessRegisters";

export const PAYROLL_EXTERNAL_PROCESSES = {
  deposits: "Employee deposits",
  remittances: "CRA remittance payments",
  craFilings: "CRA slip submissions",
  roeFilings: "Service Canada ROE submissions",
} as const;

export const PDOC_OUTCOMES = {
  matched: "Figures matched",
  reconciled: "Differences explained and reconciled",
  differences: "Differences still open",
} as const;

const FIELDS = [
  "deposits", "remittances", "craFilings", "roeFilings",
  "pdocDate", "pdocOutcome", "pdocReference",
  "reviewer", "signoffDate", "signoffReference",
] as const;
export type PayrollLiveUseField = typeof FIELDS[number];
export type PayrollLiveUseSetup = Partial<Record<PayrollLiveUseField, string>>;

/** Merge only the changed fields. An empty string clears a previous entry. */
export function applyPayrollLiveUseChanges(previous: PayrollLiveUseSetup | undefined, changes: PayrollLiveUseSetup, today: string): PayrollLiveUseSetup {
  const next = { ...previous };
  for (const key of FIELDS) {
    const raw = changes[key];
    if (raw === undefined) continue;
    if (typeof raw !== "string") throw new Error("Enter payroll setup references as text.");
    const value = raw.trim();
    if (!value) {
      delete next[key];
      continue;
    }
    if (value.length > 500) throw new Error("Keep each payroll setup reference within 500 characters.");
    if ((key === "pdocDate" || key === "signoffDate") && (!isCalendarDate(value) || value > today)) throw new Error("Use the actual review date, on or before today.");
    if (key === "pdocOutcome" && !Object.hasOwn(PDOC_OUTCOMES, value)) throw new Error("Choose a listed PDOC comparison result.");
    next[key] = value;
  }
  return next;
}

export function payrollLiveUseStatus(setup: PayrollLiveUseSetup = {}) {
  const processes = Object.keys(PAYROLL_EXTERNAL_PROCESSES) as Array<keyof typeof PAYROLL_EXTERNAL_PROCESSES>;
  const externalRecorded = processes.filter((key) => setup[key]?.trim()).length;
  const comparisonRecorded = Boolean(setup.pdocDate && setup.pdocReference?.trim() && (setup.pdocOutcome === "matched" || setup.pdocOutcome === "reconciled"));
  const signoffRecorded = Boolean(setup.reviewer?.trim() && setup.signoffDate && setup.signoffReference?.trim());
  return { externalRecorded, externalTotal: processes.length, comparisonRecorded, differencesOpen: setup.pdocOutcome === "differences", signoffRecorded };
}
