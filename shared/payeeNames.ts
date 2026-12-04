/**
 * One way to compare the names of vendors and payees, used everywhere a name
 * decides something: matching a bill to a vendor (shared/receiptDrafts.ts),
 * matching payouts and claims to a T4A vendor (shared/t4aSlips.ts), and the
 * "only for these payees" condition on approval rules
 * (shared/expenseApprovals.ts). "Coastal Hydro Inc." and "COASTAL HYDRO" are
 * the same name.
 *
 * Pure TypeScript: no Convex, DOM or Node imports.
 */

const COMPANY_WORDS = /\b(?:the|inc|incorporated|ltd|limited|corp|corporation|co|company|llc|llp|lp|plc|ltee|ltée|enr|society|association)\b/g;

/** "Coastal Hydro Inc." and "COASTAL HYDRO" are the same name. */
export function normalizeVendorName(name: string | null | undefined): string {
  return String(name ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(COMPANY_WORDS, " ")
    .replace(/\s+/g, " ")
    .trim();
}
