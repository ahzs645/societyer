/**
 * Finance seats and the segregation-of-duties rules that go with them.
 *
 * The roles themselves live in shared/functions/access.ts (ROLES) and their
 * permissions in shared/functions/permissions.ts (ROLE_MATRIX). This module
 * holds what people read about them and the pure checks the finance handlers
 * share, so the Users page, the permission check script and the handlers
 * describe one policy.
 *
 * | Seat       | Books | Approve | Close / lock | Finance settings | Propose adjustments | Export | Governance and members |
 * |------------|-------|---------|--------------|------------------|---------------------|--------|------------------------|
 * | Treasurer  | edit  | yes     | yes          | yes              | yes                 | yes    | read, as a director    |
 * | Bookkeeper | edit  | no      | no           | no               | yes                 | yes    | none                   |
 * | Accountant | read  | no      | no           | no               | yes                 | yes    | none                   |
 *
 * Payroll: Bookkeepers and Accountants hold no `employees:read`, so they see
 * payroll as totals per pay run and period only (gross, deductions by kind,
 * employer costs, net, amounts owed to each agency), never a figure tied to a
 * person (shared/payrollPeopleAccess.ts). An accountant needs those totals to
 * tie the payroll journal and CRA remittances out at year end, and the journal
 * shows them anyway.
 *
 * Segregation of duties, enforced on the server:
 * - By default people cannot approve their own claims or bills. A temporary
 *   admin setup exception only applies to individual claim votes. Adjusting
 *   entries always require a different approver.
 * - Approving needs `financials:approve`, which Bookkeepers and Accountants
 *   never hold.
 * - Closing or reopening a period, moving the books lock and posting the
 *   year-end closing entry need `financials:close`.
 * - Posting into a closed period (an approved adjustment) needs
 *   `financials:close` as well; a Bookkeeper can't backdate into a close.
 */
import type { Permission } from "./functions/permissions";

export const FINANCE_ROLES = ["Treasurer", "Bookkeeper", "Accountant"] as const;
export type FinanceRole = (typeof FINANCE_ROLES)[number];

export const FINANCE_PERMISSIONS = [
  "financials:read",
  "financials:write",
  "financials:approve",
  "financials:close",
  "financials:manage",
  "financials:adjust",
  "financials:export",
] as const satisfies readonly Permission[];
export type FinancePermission = (typeof FINANCE_PERMISSIONS)[number];

/** Plain descriptions for the role picker and the access viewer. */
export const ROLE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  Owner: "Everything, including deleting the workspace and who can be an Owner or Admin.",
  Admin: "Runs the workspace: people, settings and every record.",
  Director: "Reads everything and keeps meetings, minutes and documents.",
  Member: "Sees meetings, minutes, documents and their own membership.",
  Viewer: "Reads everything, changes nothing.",
  Treasurer: "A director who keeps the books: edits them, approves bills and adjustments, closes periods and sets up finance.",
  Bookkeeper: "Enters and categorizes transactions, bills and invoices. Can't approve or close the books. Sees payroll as totals per pay run, never what one person is paid. No access to members or governance records.",
  Accountant: "An outside accountant: reads the books, proposes adjusting entries for the treasurer to approve and exports the year-end pack. Sees payroll as totals per pay run, never what one person is paid. No access to members or governance records.",
};

/** What a finance permission lets someone do, for the access viewer. */
export const FINANCE_PERMISSION_LABELS: Readonly<Record<FinancePermission, string>> = {
  "financials:read": "Read the books",
  "financials:write": "Enter and categorize",
  "financials:approve": "Approve bills, claims and adjustments",
  "financials:close": "Close periods and lock the books",
  "financials:manage": "Finance settings",
  "financials:adjust": "Propose adjusting entries",
  "financials:export": "Export the books",
};

export type SegregationCheck = { allowed: true } | { allowed: false; reason: string };

/** The person who entered or proposed an item never approves it. */
export function approvalSeparation(approverUserId: string | null | undefined, enteredByUserId: string | null | undefined): SegregationCheck {
  if (approverUserId && enteredByUserId && String(approverUserId) === String(enteredByUserId)) {
    return { allowed: false, reason: "Someone other than the person who entered this has to approve it." };
  }
  return { allowed: true };
}
