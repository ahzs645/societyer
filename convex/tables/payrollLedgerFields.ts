import { v } from "convex/values";

/**
 * Payroll journal accounts: the original five, then one payable per party
 * owed (shared/payrollLedgerAccounts.ts). `deductionsLiabilityAccountId` is the
 * CRA source deductions payable. Used by the employer year, a run's ledger
 * snapshot and the workspace's payroll settings.
 */
export const payrollLedgerAccountsFields = {
  wagesExpenseAccountId: v.optional(v.id("financialAccounts")),
  employerExpenseAccountId: v.optional(v.id("financialAccounts")),
  netPayLiabilityAccountId: v.optional(v.id("financialAccounts")),
  deductionsLiabilityAccountId: v.optional(v.id("financialAccounts")),
  benefitsLiabilityAccountId: v.optional(v.id("financialAccounts")),
  registeredPlanLiabilityAccountId: v.optional(v.id("financialAccounts")),
  unionDuesLiabilityAccountId: v.optional(v.id("financialAccounts")),
  garnishmentLiabilityAccountId: v.optional(v.id("financialAccounts")),
  otherDeductionsLiabilityAccountId: v.optional(v.id("financialAccounts")),
  vacationLiabilityAccountId: v.optional(v.id("financialAccounts")),
  workSafeLiabilityAccountId: v.optional(v.id("financialAccounts")),
  ehtLiabilityAccountId: v.optional(v.id("financialAccounts")),
};
export const payrollLedgerAccountsValidator = v.object(payrollLedgerAccountsFields);
