import { useState, type ReactNode } from "react";
import { useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { CalendarClock, Landmark, Settings2, Users, Wallet, X } from "lucide-react";
import { api } from "@/lib/convexApi";
import { usePermissions } from "../../../hooks/usePermissions";
import { REMITTER_TYPE_LABEL, type RemitterType } from "../../../../shared/businessRegisters";
import { formatDate, pluralize } from "../../../lib/format";
import { payrollLiveUseStatus } from "../../../../shared/payrollLiveUse";

export type PayrollPlanningReadiness = {
  settingsSaved: boolean; providerName?: string; hasPayrollAccount: boolean;
  remitterType?: string; scheduleComplete: boolean;
  workersCompProvider?: string; hasWorkersCompAccount: boolean;
  workersCompCadence?: string; workersCompFirstDueDate?: string;
  /** Payroll settings' clearing account, by name. */
  clearingAccountName?: string;
  /** The provider of the latest imported pay run, and what it handles. */
  importedProviderName?: string; providerRemits?: boolean; providerFilesSlips?: boolean;
  liveUseStatus?: ReturnType<typeof payrollLiveUseStatus>;
};
type PlanningReadinessWorkspace = { payrollReadiness: PayrollPlanningReadiness | null };
type EmployeeReadinessPage = { page: Array<{ _id: string; name: string; status?: string }>; isDone: boolean };

const DISMISS_PREFIX = "societyer:payroll-setup-dismissed";

function readDismissed(key: string): string[] | null {
  try {
    const raw = window.localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : null;
  } catch {
    return null;
  }
}

function writeDismissed(key: string, open: string[]) {
  try {
    window.localStorage.setItem(key, JSON.stringify(open));
  } catch {
    // Storage blocked: dismissed for this visit only.
  }
}

/**
 * The planner receives summary fields only. A dismissed panel reappears
 * when a saved arrangement or comparison needs attention.
 */
export function PayrollSetupPanel({ societyId, onOpenSettings, context = "planning", frame = (panel) => panel }: {
  societyId: string;
  onOpenSettings?: () => void;
  /** Wraps the panel when it shows (a phone fold), so a dismissed panel leaves no empty frame. */
  frame?: (panel: ReactNode, summary: string) => ReactNode;
  /** Where it shows: the cost planner explains forecasts and links to Payroll; the Payroll page doesn't. */
  context?: "planning" | "payroll";
}) {
  const permissions = usePermissions();
  const canReadFinance = permissions.loaded && permissions.can("financials:read");
  const canReadEmployees = permissions.loaded && permissions.can("employees:read");
  const workspace = useQuery(api.costPlanning.workspace, canReadFinance ? { societyId } : "skip") as PlanningReadinessWorkspace | undefined;
  const employees = useQuery(api.costPlanning.sourcePage, canReadFinance && canReadEmployees ? { societyId, collection: "employees", cursor: null } : "skip") as EmployeeReadinessPage | undefined;
  const dismissKey = `${DISMISS_PREFIX}:${societyId}:${context}`;
  const [dismissed, setDismissed] = useState<string[] | null>(() => readDismissed(dismissKey));
  if (!permissions.loaded) return null;
  if (!canReadFinance) return null;
  const readiness = workspace?.payrollReadiness;
  const live = readiness?.liveUseStatus ?? payrollLiveUseStatus();
  const provider = readiness?.providerName || readiness?.importedProviderName;
  const activeStaff = employees ? employees.page.filter((row) => row.status !== "ended").length : 0;
  const staffReady = activeStaff > 0;
  const open = readiness ? [
    readiness.remitterType && !readiness.scheduleComplete && "cra",
    readiness.workersCompCadence && !readiness.workersCompFirstDueDate && "wcb",
    live.differencesOpen && "pdoc-differences",
  ].filter((item): item is string => Boolean(item)) : [];
  if (workspace && dismissed && open.every((item) => dismissed.includes(item))) return null;
  const dismiss = () => {
    setDismissed(open);
    writeDismissed(dismissKey, open);
  };
  const settingsAction = onOpenSettings
    ? <button type="button" className="btn btn--sm" onClick={onOpenSettings}><Settings2 size={14} aria-hidden="true" />Payroll settings</button>
    : <Link className="btn btn--sm" to="/app/payroll?setup=1"><Settings2 size={14} aria-hidden="true" />Payroll settings</Link>;
  const summary = open.length ? `${pluralize(open.length, "saved item")} to review · Manual entry available` : "Manual entry is available without setup.";
  const reviews = [
    live.externalRecorded > 0 && `${pluralize(live.externalRecorded, "external arrangement")} recorded`,
    live.differencesOpen && "PDOC differences open",
    live.comparisonRecorded && "PDOC comparison recorded",
    live.signoffRecorded && "Professional sign-off recorded",
  ].filter(Boolean).join(" · ");
  return frame(<section className="card payroll-setup-panel" aria-labelledby={`${context}-payroll-setup`}>
    <div className="card__head">
      <div>
        <h2 className="card__title" id={`${context}-payroll-setup`}><Wallet size={16} aria-hidden="true" /> Payroll setup</h2>
        <p className="card__subtitle">{summary}</p>
      </div>
      <div className="payroll-setup-panel__actions">
        {settingsAction}
        <button type="button" className="btn btn--ghost btn--sm btn--icon" aria-label="Dismiss payroll setup" title="Hide until something new needs attention" onClick={dismiss}><X size={14} aria-hidden="true" /></button>
      </div>
    </div>
    <div className="card__body form-stack">
      {!workspace ? <p className="muted" role="status">Loading payroll setup…</p> : readiness == null ? <p className="muted">Employee read permission is required to view payroll setup details. You can still plan manual or vacant positions using reviewed cost assumptions.</p> : <div className="payroll-setup-panel__checks">
        <div><Users size={16} aria-hidden="true" /><h3>Staff</h3><p>{employees ? staffReady ? `${pluralize(activeStaff, "active employee")}${employees.isDone ? "" : "+"}` : employees.isDone ? "No active employees" : "Loading…" : canReadEmployees ? "Loading…" : "Needs employee access"}</p><p className="muted">{canReadEmployees ? <Link to="/app/employees">Employee records</Link> : null}</p></div>
        <div><Wallet size={16} aria-hidden="true" /><h3>Pay runs</h3><p>{provider || "Manual entry"}</p><p className="muted">{readiness.clearingAccountName ? `Draws clear through ${readiness.clearingAccountName}` : "Enter totals or import a register"}</p></div>
        <div><Landmark size={16} aria-hidden="true" /><h3>CRA</h3><p>{readiness.scheduleComplete ? `${REMITTER_TYPE_LABEL[readiness.remitterType as RemitterType] ?? "Remittance"} schedule` : readiness.remitterType ? "Review the saved schedule" : "Remittance schedule"}</p><p className="muted">{readiness.providerRemits && readiness.importedProviderName ? `Latest imported run remitted by ${readiness.importedProviderName}` : readiness.hasPayrollAccount ? "Payroll account (RP) recorded" : "Use the schedule from your CRA notice"}</p></div>
        <div><CalendarClock size={16} aria-hidden="true" /><h3>Workers’ comp</h3><p>{readiness.workersCompProvider ?? "Coverage and reporting"}</p><p className="muted">{readiness.workersCompFirstDueDate ? `Next report ${formatDate(readiness.workersCompFirstDueDate)}` : readiness.workersCompCadence ? "Set the first reporting date for the reminder" : "Record reporting dates when coverage applies"}</p></div>
      </div>}
      {readiness && reviews && <p className="muted">{reviews}</p>}
      {context === "planning" && <>
        <p className="muted">Staff cost assumptions do not update employee compensation or create pay runs, remittances or payments. Review actual payroll results against the forecast separately.</p>
        <div className="btn-row"><Link className="btn btn--sm" to="/app/payroll">Payroll records</Link></div>
      </>}
    </div>
  </section>, summary);
}
