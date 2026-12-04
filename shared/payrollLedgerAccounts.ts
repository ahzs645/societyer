/**
 * The accounts a payroll journal posts to, one per kind of cost and one per
 * party the organization owes. Each payable is cleared by paying that party:
 * the CRA remittance clears "CRA source deductions payable" only, so union
 * dues, RRSP contributions and garnishments each wait in their own payable
 * for their own payment, and vacation pay, WorkSafeBC and the Employer Health
 * Tax can be reconciled from the ledger.
 *
 * The first five keys are the original mapping (kept, with the same meaning
 * for the CRA and benefits payables). Every key is optional: an unchosen
 * account is found by its default name, or created in the chart of accounts
 * the first time a journal needs it.
 */

export type PayrollLedgerRoleKey =
  | "wagesExpenseAccountId"
  | "employerExpenseAccountId"
  | "netPayLiabilityAccountId"
  | "deductionsLiabilityAccountId"
  | "registeredPlanLiabilityAccountId"
  | "unionDuesLiabilityAccountId"
  | "garnishmentLiabilityAccountId"
  | "otherDeductionsLiabilityAccountId"
  | "vacationLiabilityAccountId"
  | "workSafeLiabilityAccountId"
  | "ehtLiabilityAccountId"
  | "benefitsLiabilityAccountId";

export type PayrollLedgerRole = {
  key: PayrollLedgerRoleKey;
  /** The account's default name, and the label in the mapping setting. */
  name: string;
  /** What it's for, in a line. */
  hint: string;
  accountType: "Expense" | "Liability";
  /** Marks an account Societyer created for this role, so it's found again. */
  subtype: string;
  codes: string[];
  /** Needed for a pay run to post automatically when it's finalized. */
  core: boolean;
};

export const PAYROLL_LEDGER_ROLES: readonly PayrollLedgerRole[] = [
  { key: "wagesExpenseAccountId", name: "Wages and salaries", hint: "Gross pay earned by employees.", accountType: "Expense", subtype: "payroll_wages", codes: ["6100", "6101", "6102"], core: true },
  { key: "employerExpenseAccountId", name: "Employer payroll costs", hint: "The employer's CPP and EI, WorkSafeBC, Employer Health Tax, vacation accrual and benefits.", accountType: "Expense", subtype: "payroll_employer_costs", codes: ["6110", "6111", "6112"], core: true },
  { key: "netPayLiabilityAccountId", name: "Net wages payable", hint: "Take-home pay owed to employees until it's paid.", accountType: "Liability", subtype: "payroll_net_pay", codes: ["2200", "2201", "2202"], core: true },
  { key: "deductionsLiabilityAccountId", name: "CRA source deductions payable", hint: "Income tax, CPP and EI withheld, plus the employer's CPP and EI. Cleared by the CRA remittance.", accountType: "Liability", subtype: "payroll_cra", codes: ["2210", "2211", "2212"], core: true },
  { key: "registeredPlanLiabilityAccountId", name: "RRSP and pension deductions payable", hint: "Employee contributions withheld for a registered plan.", accountType: "Liability", subtype: "payroll_registered_plan", codes: ["2215", "2216", "2217"], core: false },
  { key: "unionDuesLiabilityAccountId", name: "Union dues payable", hint: "Dues withheld for the union.", accountType: "Liability", subtype: "payroll_union_dues", codes: ["2220", "2221", "2222"], core: false },
  { key: "garnishmentLiabilityAccountId", name: "Garnishments and support payable", hint: "Court-ordered support and garnishments withheld.", accountType: "Liability", subtype: "payroll_garnishments", codes: ["2225", "2226", "2227"], core: false },
  { key: "otherDeductionsLiabilityAccountId", name: "Other employee deductions payable", hint: "Any other amount withheld from pay.", accountType: "Liability", subtype: "payroll_other_deductions", codes: ["2230", "2231", "2232"], core: false },
  { key: "vacationLiabilityAccountId", name: "Vacation pay payable", hint: "Vacation pay earned and not yet paid out.", accountType: "Liability", subtype: "payroll_vacation", codes: ["2240", "2241", "2242"], core: false },
  { key: "workSafeLiabilityAccountId", name: "WorkSafeBC payable", hint: "Workers' compensation premiums owed to WorkSafeBC.", accountType: "Liability", subtype: "payroll_worksafe", codes: ["2250", "2251", "2252"], core: false },
  { key: "ehtLiabilityAccountId", name: "Employer Health Tax payable", hint: "B.C. Employer Health Tax owed on this year's remuneration.", accountType: "Liability", subtype: "payroll_eht", codes: ["2260", "2261", "2262"], core: false },
  { key: "benefitsLiabilityAccountId", name: "Benefits and pension payable", hint: "The employer's share of benefit premiums and pension contributions.", accountType: "Liability", subtype: "payroll_benefits", codes: ["2270", "2271", "2272"], core: false },
];

export const PAYROLL_LEDGER_ROLE_KEYS = PAYROLL_LEDGER_ROLES.map((role) => role.key);
export type PayrollLedgerMapping = Partial<Record<PayrollLedgerRoleKey, string>>;
export type ResolvedPayrollLedger = Record<PayrollLedgerRoleKey, string>;

export function payrollLedgerRole(key: PayrollLedgerRoleKey): PayrollLedgerRole {
  return PAYROLL_LEDGER_ROLES.find((role) => role.key === key)!;
}

/** Only known keys with a value, so a mapping can be stored or compared. */
export function cleanPayrollLedgerMapping(value: unknown): PayrollLedgerMapping {
  const mapping: PayrollLedgerMapping = {};
  if (!value || typeof value !== "object") return mapping;
  for (const key of PAYROLL_LEDGER_ROLE_KEYS) {
    const id = (value as Record<string, unknown>)[key];
    if (typeof id === "string" && id.trim()) mapping[key] = id.trim();
  }
  return mapping;
}

/**
 * The accounts a journal uses: the workspace's payroll accounts first, then
 * the calculator's employer-year accounts (the original five), then nothing
 * (found by default name or created when posted).
 */
export function mergePayrollLedgerMappings(...layers: Array<PayrollLedgerMapping | null | undefined>): PayrollLedgerMapping {
  const merged: PayrollLedgerMapping = {};
  for (const layer of layers) {
    for (const [key, id] of Object.entries(cleanPayrollLedgerMapping(layer)) as Array<[PayrollLedgerRoleKey, string]>) {
      if (!merged[key]) merged[key] = id;
    }
  }
  return merged;
}

/** One journal line before it's given an account: which payable or expense, how much, which side. */
export type PayrollLedgerAmount = {
  role: PayrollLedgerRoleKey;
  amountCents: number;
  side: "debit" | "credit";
  description?: string;
  programCode?: string;
  grantId?: string;
  fundRestrictionId?: string;
};

/** Total owed to each party (credits less debits on each liability role). */
export function payableByRole(lines: readonly PayrollLedgerAmount[]): Partial<Record<PayrollLedgerRoleKey, number>> {
  const totals: Partial<Record<PayrollLedgerRoleKey, number>> = {};
  for (const line of lines) {
    if (payrollLedgerRole(line.role).accountType !== "Liability") continue;
    totals[line.role] = (totals[line.role] ?? 0) + (line.side === "credit" ? line.amountCents : -line.amountCents);
  }
  return totals;
}

/** Debits less credits; zero for a balanced journal. */
export function journalImbalance(lines: ReadonlyArray<{ amountCents: number; side: "debit" | "credit" }>): number {
  return lines.reduce((sum, line) => sum + (line.side === "debit" ? line.amountCents : -line.amountCents), 0);
}

/** A register run's totals, as entered or imported. */
export type RegisterRunTotals = {
  grossCents: number;
  nonCashTaxableCents?: number;
  nonTaxableCashCents?: number;
  cppEmployeeCents: number;
  cpp2EmployeeCents?: number;
  eiEmployeeCents: number;
  incomeTaxCents: number;
  otherDeductionsCents?: number;
  cppEmployerCents: number;
  cpp2EmployerCents?: number;
  eiEmployerCents: number;
  netCents: number;
};

/**
 * The journal for a pay run entered by hand or imported, from its totals:
 * cash pay and the employer's CPP and EI as expense; net pay, CRA amounts and
 * other deductions as payables. With a payroll provider's clearing account,
 * what the provider pays out of its bank draw (net pay, and the CRA amounts
 * when it remits them) is credited to that clearing account instead, so the
 * draw clears it. Non-cash taxable benefits aren't expensed again here.
 */
export function registerRunLedgerAmounts(
  run: RegisterRunTotals,
  options: { clearingThroughProvider?: boolean; providerRemits?: boolean } = {},
): { lines: PayrollLedgerAmount[]; clearing: { netCents: number; craCents: number } } {
  const n = (value: number | undefined) => Math.round(Number(value ?? 0));
  const cashPay = n(run.grossCents) - n(run.nonCashTaxableCents) + n(run.nonTaxableCashCents);
  const employer = n(run.cppEmployerCents) + n(run.cpp2EmployerCents) + n(run.eiEmployerCents);
  const cra = n(run.cppEmployeeCents) + n(run.cpp2EmployeeCents) + n(run.eiEmployeeCents) + n(run.incomeTaxCents) + employer;
  const other = n(run.otherDeductionsCents);
  const net = n(run.netCents);
  const viaClearing = Boolean(options.clearingThroughProvider);
  const clearing = { netCents: viaClearing ? net : 0, craCents: viaClearing && options.providerRemits ? cra : 0 };
  const lines: PayrollLedgerAmount[] = [
    { role: "wagesExpenseAccountId", amountCents: cashPay, side: "debit", description: "Wages for the pay period" },
    { role: "employerExpenseAccountId", amountCents: employer, side: "debit", description: "Employer CPP and EI" },
  ];
  if (!clearing.netCents) lines.push({ role: "netPayLiabilityAccountId", amountCents: net, side: "credit", description: "Net wages payable" });
  if (!clearing.craCents) lines.push({ role: "deductionsLiabilityAccountId", amountCents: cra, side: "credit", description: "CRA source deductions payable" });
  lines.push({ role: "otherDeductionsLiabilityAccountId", amountCents: other, side: "credit", description: "Other employee deductions payable" });
  return { lines, clearing };
}
