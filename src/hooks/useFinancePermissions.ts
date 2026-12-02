import { usePermissions } from "./usePermissions";

/**
 * Match the server's finance, integration and export policies
 * (shared/financeRoles.ts). The server checks every action again.
 */
export function useFinancePermissions() {
  const { loaded, can, role } = usePermissions();
  return {
    canRead: loaded && can("financials:read"),
    canWrite: loaded && can("financials:write"),
    /** Approve bills, claims and the accountant's adjusting entries. */
    canApprove: loaded && can("financials:approve"),
    /** Close and reopen periods, move the books lock, post the year-end close. */
    canClose: loaded && can("financials:close"),
    /** Finance settings: books setup, approval rules. */
    canManage: loaded && can("financials:manage"),
    /** Propose adjusting entries for review. */
    canAdjust: loaded && can("financials:adjust"),
    canExport: loaded && can("financials:export"),
    canEditSettings: loaded && can("settings:write"),
    canManageIntegration: loaded && can("financials:write") && (role === "Owner" || role === "Admin"),
  };
}
