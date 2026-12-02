import { useState, type ReactNode } from "react";
import { useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { CheckCircle2, Circle, Settings2, Wallet, X } from "lucide-react";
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
 * Safe planning readiness only. Actual pay runs and employee private fields
 * are never queried here. Four checks in one row (staff, provider, CRA,
 * workers' compensation). It can be dismissed on this device; it comes back
 * when a check that was done stops being done, or a new one needs attention.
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
  const providerReady = Boolean(readiness?.providerName);
  // A provider that remits (Wave Payroll) needs only the RP account on record here.
  const providerRemits = readiness?.providerRemits === true;
  const remitter = readiness?.providerName || readiness?.importedProviderName || "The provider";
  const remittanceReady = Boolean(readiness?.settingsSaved && (readiness.hasPayrollAccount || providerRemits) && (readiness.scheduleComplete || providerRemits));
  const workersCompReady = Boolean(readiness?.workersCompProvider && readiness.hasWorkersCompAccount && readiness.workersCompCadence && readiness.workersCompFirstDueDate);
  const activeStaff = employees ? employees.page.filter((row) => row.status !== "ended").length : 0;
  const staffReady = activeStaff > 0;
  // What still needs attention; the panel returns when this gains an item it didn't have when dismissed.
  const open = readiness ? [
    !staffReady && "staff",
    !providerReady && "provider",
    !remittanceReady && "cra",
    !workersCompReady && "wcb",
    live.externalRecorded < live.externalTotal && "external-arrangements",
    !live.comparisonRecorded && "pdoc",
    !live.signoffRecorded && "professional-review",
  ].filter((item): item is string => Boolean(item)) : [];
  if (workspace && dismissed && open.every((item) => dismissed.includes(item))) return null;
  const dismiss = () => {
    setDismissed(open);
    writeDismissed(dismissKey, open);
  };
  const mark = (ready: boolean) => ready ? <CheckCircle2 size={16} aria-hidden="true" className="payroll-setup-panel__done" /> : <Circle size={16} aria-hidden="true" />;
  const settingsAction = onOpenSettings
    ? <button type="button" className="btn btn--sm" onClick={onOpenSettings}><Settings2 size={14} aria-hidden="true" />Payroll settings</button>
    : <Link className="btn btn--sm" to="/app/payroll?setup=1"><Settings2 size={14} aria-hidden="true" />Payroll settings</Link>;
  const needs = open.length;
  const summary = readiness ? needs ? `${pluralize(needs, "item")} to review` : "Payroll setup records complete" : "Employees, provider, CRA and workers' compensation";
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
        <div>{mark(staffReady)}<h3>Staff</h3><p>{employees ? staffReady ? `${pluralize(activeStaff, "active employee")}${employees.isDone ? "" : "+"}` : employees.isDone ? "No active employees" : "Loading…" : canReadEmployees ? "Loading…" : "Needs employee access"}</p><p className="muted">{canReadEmployees ? <Link to="/app/employees">Employee records</Link> : null}</p></div>
        <div>{mark(providerReady)}<h3>Provider</h3><p>{readiness.providerName || (readiness.importedProviderName ? `${readiness.importedProviderName} (not saved in settings)` : "Not recorded")}</p><p className="muted">{providerReady
          ? readiness.clearingAccountName ? `Draws clear through ${readiness.clearingAccountName}` : "Choose its clearing account in settings"
          : "Record who prepares actual pay runs"}</p></div>
        <div>{mark(remittanceReady)}<h3>CRA</h3><p>{providerRemits ? `Remitted by ${remitter}` : remittanceReady ? `${REMITTER_TYPE_LABEL[readiness.remitterType as RemitterType] ?? readiness.remitterType ?? "Remittance"} schedule` : "Account and schedule needed"}</p><p className="muted">{readiness.hasPayrollAccount ? "Payroll account (RP) recorded" : providerRemits ? "Add the RP account for reference" : "Add the RP account and the schedule from the CRA notice"}</p></div>
        <div>{mark(workersCompReady)}<h3>Workers’ comp</h3><p>{workersCompReady ? `${readiness.workersCompProvider} recorded` : readiness.workersCompProvider ? `${readiness.workersCompProvider}: finish details` : "Not recorded"}</p><p className="muted">{workersCompReady ? `Next report ${formatDate(readiness.workersCompFirstDueDate!)}` : "Board, account and reporting dates, when coverage applies"}</p></div>
      </div>}
      {readiness && <p className="muted">External arrangements {live.externalRecorded}/{live.externalTotal} · {live.comparisonRecorded ? "PDOC comparison recorded" : live.differencesOpen ? "PDOC differences open" : "PDOC comparison pending"} · {live.signoffRecorded ? "Professional sign-off recorded" : "Professional sign-off pending"}</p>}
      {context === "planning" && <>
        <p className="muted">Staff cost assumptions do not update employee compensation or create pay runs, remittances or payments. Review actual payroll results against the forecast separately.</p>
        <div className="btn-row"><Link className="btn btn--sm" to="/app/payroll">Payroll records</Link></div>
      </>}
    </div>
  </section>, summary);
}
