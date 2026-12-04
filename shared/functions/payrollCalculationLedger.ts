import type { PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import type {
  EmployerSettingsFields,
  PayrollCalculationPreview,
  PayrollCalculatedEmployee,
} from "../payrollCalculation";
import { getOwned } from "./access";
import { periodLabel } from "../businessRegisters";
import {
  payrollActor,
  payrollBounded,
  type PayrollRow,
} from "./payrollCalculationData";
import { booksCurrency } from "./costPlanning";
import { cashLedgerAccountId } from "./bankAccounts";
import {
  cleanPayrollLedgerMapping,
  payrollLedgerRole,
  type PayrollLedgerAmount,
  type PayrollLedgerMapping,
  type PayrollLedgerRole,
  type PayrollLedgerRoleKey,
  type ResolvedPayrollLedger,
} from "../payrollLedgerAccounts";
export type PayrollLedgerLine = {
  accountId: string;
  amountCents: number;
  side: "debit" | "credit";
  description?: string;
  programCode?: string;
  grantId?: string;
  fundRestrictionId?: string;
  financialTransactionId?: string;
};
export async function assertPayrollBooksOpen(
  ctx: PortableQueryCtx,
  societyId: string,
  date: string,
) {
  const settings = await payrollBounded(
    ctx.db
      .query<PayrollRow>("booksSettings")
      .withIndex("by_society", (q) => q.eq("societyId", societyId)),
    10,
    "Books settings",
  );
  if (settings.some((s) => s.closeDate && date <= s.closeDate))
    throw new Error(
      "The posting date is in closed books. Reopen the date or use an open dated correction.",
    );
  const periods = await payrollBounded(
    ctx.db
      .query<PayrollRow>("accountingFiscalPeriods")
      .withIndex("by_society", (q) => q.eq("societyId", societyId)),
    200,
    "Fiscal periods",
  );
  const found = periods.filter((p) => p.startDate <= date && p.endDate >= date);
  if (found.some((p) => p.status !== "open"))
    throw new Error(
      "The posting date belongs to a closed or archived fiscal period.",
    );
  return found[0];
}
/** The workspace's chosen payroll accounts (Payroll settings), if any. */
export async function workspacePayrollLedger(ctx: PortableQueryCtx, societyId: string): Promise<PayrollLedgerMapping> {
  const rows = await payrollBounded(
    ctx.db
      .query<PayrollRow>("payrollSettings")
      .withIndex("by_society", (q) => q.eq("societyId", societyId)),
    10,
    "Payroll settings",
  );
  const settings = rows.sort((a, b) => String(a._id).localeCompare(String(b._id)))[0];
  return cleanPayrollLedgerMapping(settings?.ledgerAccounts);
}

/** The employer-year accounts the payroll calculator saved for a year, if any. */
export async function employerYearPayrollLedger(ctx: PortableQueryCtx, societyId: string, year: number): Promise<PayrollLedgerMapping> {
  const rows = await payrollBounded(
    ctx.db
      .query<PayrollRow>("payrollEmployerProfiles")
      .withIndex("by_society_year", (q) => q.eq("societyId", societyId).eq("year", year)),
    1,
    "Employer year settings",
  );
  return cleanPayrollLedgerMapping(rows[0]?.ledger);
}

async function assertCadBooks(ctx: PortableQueryCtx, societyId: string) {
  const books = await booksCurrency(ctx, societyId);
  if (books.baseCurrency !== "CAD")
    throw new Error(
      `Native payroll posting requires unambiguous CAD books; ${books.baseCurrency ?? "unknown"} books require an explicitly supported FX workflow.`,
    );
}

export type PayrollLedgerAccountState = {
  key: PayrollLedgerRoleKey;
  accountId: string | null;
  accountName: string;
  /** chosen: picked in settings; found: an existing account with the default name; new: created when first posted. */
  source: "chosen" | "found" | "new";
};

/**
 * Which account each payroll role uses: the chosen one (checked to be this
 * workspace's CAD expense or liability account), else one found by its
 * default name, else (when `create`) a new account in the chart. Without
 * `create`, the result says which accounts posting would add.
 */
export async function resolvePayrollLedger(
  ctx: PortableQueryCtx | PortableMutationCtx,
  societyId: string,
  mapping: PayrollLedgerMapping,
  needed: readonly PayrollLedgerRoleKey[],
  create: boolean,
): Promise<{ accounts: Partial<ResolvedPayrollLedger>; states: PayrollLedgerAccountState[] }> {
  await assertCadBooks(ctx, societyId);
  const chart = await payrollBounded(
    ctx.db
      .query<PayrollRow>("financialAccounts")
      .withIndex("by_society", (q) => q.eq("societyId", societyId)),
    3000,
    "Chart of accounts",
  );
  const accounts: Partial<ResolvedPayrollLedger> = {};
  const states: PayrollLedgerAccountState[] = [];
  for (const key of [...new Set(needed)]) {
    const role = payrollLedgerRole(key);
    const chosen = mapping[key];
    if (chosen) {
      const account = await getOwned<PayrollRow>(ctx, "financialAccounts", chosen, societyId);
      if (account.currency !== "CAD" || account.accountType !== role.accountType)
        throw new Error(
          `${role.name}: choose one of this workspace's CAD ${role.accountType === "Expense" ? "expense" : "liability"} accounts.`,
        );
      accounts[key] = account._id;
      states.push({ key, accountId: account._id, accountName: String(account.name ?? role.name), source: "chosen" });
      continue;
    }
    const found =
      chart.find((account) => account.subtype === role.subtype && account.currency === "CAD") ??
      chart.find(
        (account) =>
          account.accountType === role.accountType &&
          account.currency === "CAD" &&
          String(account.name ?? "").trim().toLowerCase() === role.name.toLowerCase(),
      );
    if (found) {
      accounts[key] = found._id;
      states.push({ key, accountId: found._id, accountName: String(found.name ?? role.name), source: "found" });
      continue;
    }
    if (!create) {
      states.push({ key, accountId: null, accountName: role.name, source: "new" });
      continue;
    }
    const id = await createPayrollAccount(ctx as PortableMutationCtx, societyId, role, chart);
    chart.push({ _id: id, societyId, name: role.name, accountType: role.accountType, subtype: role.subtype, currency: "CAD" });
    accounts[key] = id;
    states.push({ key, accountId: id, accountName: role.name, source: "new" });
  }
  return { accounts, states };
}

async function createPayrollAccount(ctx: PortableMutationCtx, societyId: string, role: PayrollLedgerRole, chart: PayrollRow[]): Promise<string> {
  const connections = await payrollBounded(
    ctx.db
      .query<PayrollRow>("financialConnections")
      .withIndex("by_society", (q) => q.eq("societyId", societyId)),
    200,
    "Financial connections",
  );
  const connectionId =
    connections.find((row) => row.provider === "societyer")?._id ??
    (await ctx.db.insert("financialConnections", {
      societyId,
      provider: "societyer",
      status: "connected",
      accountLabel: "Societyer internal ledger",
      syncMode: "internal",
      connectedAtISO: new Date().toISOString(),
      demo: false,
    }));
  const used = new Set(chart.map((account) => account.code).filter(Boolean));
  const code = role.codes.find((candidate) => !used.has(candidate));
  return ctx.db.insert("financialAccounts", {
    societyId,
    connectionId,
    externalId: `societyer:${role.subtype}`,
    ...(code ? { code } : {}),
    name: role.name,
    currency: "CAD",
    accountType: role.accountType,
    subtype: role.subtype,
    balanceCents: 0,
    isRestricted: false,
    sourceSystem: "societyer",
    normalBalance: role.accountType === "Expense" ? "debit" : "credit",
  });
}

/**
 * Accounts recorded with a journal posted before payables were split carry
 * only the original five. Their later entries (payment, cash recognition)
 * use the same lumped payables, so the books stay consistent with them.
 */
const LEGACY_FALLBACK: Partial<Record<PayrollLedgerRoleKey, PayrollLedgerRoleKey>> = {
  registeredPlanLiabilityAccountId: "deductionsLiabilityAccountId",
  unionDuesLiabilityAccountId: "deductionsLiabilityAccountId",
  garnishmentLiabilityAccountId: "deductionsLiabilityAccountId",
  otherDeductionsLiabilityAccountId: "deductionsLiabilityAccountId",
  vacationLiabilityAccountId: "benefitsLiabilityAccountId",
  workSafeLiabilityAccountId: "benefitsLiabilityAccountId",
  ehtLiabilityAccountId: "benefitsLiabilityAccountId",
};
export function payrollRoleAccount(m: Partial<ResolvedPayrollLedger>, role: PayrollLedgerRoleKey): string {
  const fallback = LEGACY_FALLBACK[role];
  const id = m[role] ?? (fallback ? m[fallback] : undefined);
  if (!id) throw new Error(`Choose the ${payrollLedgerRole(role).name.toLowerCase()} account before posting payroll.`);
  return id;
}
export function payrollLinesFromAmounts(amounts: readonly PayrollLedgerAmount[], m: Partial<ResolvedPayrollLedger>): PayrollLedgerLine[] {
  return amounts
    .filter((line) => line.amountCents !== 0)
    .map(({ role, amountCents, side, ...rest }) => ({
      ...rest,
      accountId: payrollRoleAccount(m, role),
      // A negative amount (a correction) posts to the other side.
      amountCents: Math.abs(amountCents),
      side: amountCents < 0 ? (side === "debit" ? "credit" : "debit") : side,
    }));
}

/**
 * The accounts recorded with an earlier journal (its ledger snapshot), checked
 * again before a later entry uses them.
 */
export async function payrollLedgerMappings(
  ctx: PortableQueryCtx,
  societyId: string,
  employer: EmployerSettingsFields,
): Promise<Partial<ResolvedPayrollLedger>> {
  await assertCadBooks(ctx, societyId);
  const result = cleanPayrollLedgerMapping(employer.ledger);
  for (const key of ["wagesExpenseAccountId", "netPayLiabilityAccountId", "deductionsLiabilityAccountId"] as const)
    if (!result[key])
      throw new Error(
        "Map the payroll expense and liability accounts before posting to the ledger.",
      );
  for (const [key, id] of Object.entries(result) as Array<[PayrollLedgerRoleKey, string]>) {
    const account = await getOwned<PayrollRow>(
      ctx,
      "financialAccounts",
      id,
      societyId,
    );
    if (
      account.currency !== "CAD" ||
      account.accountType !== payrollLedgerRole(key).accountType
    )
      throw new Error(
        "Payroll mappings require owned CAD expense and liability accounts.",
      );
  }
  return result;
}
export async function payrollPost(
  ctx: PortableMutationCtx,
  args: {
    societyId: string;
    date: string;
    source: string;
    key: string;
    memo: string;
    basis: "both" | "accrual-only" | "cash-only";
    lines: PayrollLedgerLine[];
  },
) {
  const live = await payrollBounded(
    ctx.db
      .query<PayrollRow>("journalEntries")
      .withIndex("by_society_source_external", (q) =>
        q
          .eq("societyId", args.societyId)
          .eq("source", args.source)
          .eq("sourceExternalId", args.key),
      ),
    10,
    "Payroll journal keys",
  );
  const existing = live.find((e) => e.status === "posted");
  if (existing) return existing._id;
  const lines = args.lines.filter((l) => l.amountCents !== 0);
  if (!lines.length) return undefined;
  let balance = 0;
  for (const line of lines) {
    if (!Number.isSafeInteger(line.amountCents) || line.amountCents < 0)
      throw new Error("Payroll journals require nonnegative integer cents.");
    balance += line.side === "debit" ? line.amountCents : -line.amountCents;
    await getOwned(ctx, "financialAccounts", line.accountId, args.societyId);
    if (line.grantId)
      await getOwned(ctx, "grants", line.grantId, args.societyId);
    if (line.fundRestrictionId)
      await getOwned(
        ctx,
        "fundRestrictions",
        line.fundRestrictionId,
        args.societyId,
      );
  }
  if (balance !== 0)
    throw new Error("Payroll journal does not balance exactly.");
  const period = await assertPayrollBooksOpen(ctx, args.societyId, args.date),
    at = new Date().toISOString(),
    actor = await payrollActor(ctx, args.societyId);
  const id = await ctx.db.insert("journalEntries", {
    societyId: args.societyId,
    date: args.date,
    memo: args.memo,
    source: args.source,
    sourceExternalId: args.key,
    status: "posted",
    basis: args.basis,
    ...(period
      ? { fiscalPeriodId: period._id, fiscalYear: period.fiscalYear }
      : {}),
    createdByUserId: actor,
    postedAtISO: at,
    createdAtISO: at,
    updatedAtISO: at,
  });
  for (const [lineOrder, line] of lines.entries())
    await ctx.db.insert("journalLines", {
      ...line,
      societyId: args.societyId,
      journalEntryId: id,
      lineOrder,
      createdAtISO: at,
      updatedAtISO: at,
    });
  return id;
}
/**
 * What an employee's withholdings are owed to: the CRA (income tax, CPP and
 * EI), the registered plan, the union, the court or agency (support and
 * garnishments) and anything else. Together they equal total deductions.
 */
export function payrollWithholdingAmounts(e: PayrollCalculatedEmployee): Array<{ role: PayrollLedgerRoleKey; amountCents: number; description: string }> {
  const d = e.deductions!,
    input = d.input?.deductions ?? {};
  const cra =
    d.cppEmployeeCents + d.cpp2EmployeeCents + d.eiEmployeeCents + d.incomeTaxCents;
  const registeredPlan =
    (input.registeredPlanCents ?? 0) + (input.bonusRegisteredPlanCents ?? 0);
  const unionDues = input.unionDuesCents ?? 0;
  const garnishments = input.maintenanceCents ?? 0;
  // Whatever's left is "other", so the parts always add up to the total.
  const other =
    d.totalDeductionsCents - cra - registeredPlan - unionDues - garnishments;
  return [
    { role: "deductionsLiabilityAccountId", amountCents: cra, description: "Income tax, CPP and EI withheld" },
    { role: "registeredPlanLiabilityAccountId", amountCents: registeredPlan, description: "RRSP and pension contributions withheld" },
    { role: "unionDuesLiabilityAccountId", amountCents: unionDues, description: "Union dues withheld" },
    { role: "garnishmentLiabilityAccountId", amountCents: garnishments, description: "Support and garnishments withheld" },
    { role: "otherDeductionsLiabilityAccountId", amountCents: other, description: "Other deductions withheld" },
  ];
}

/**
 * One line per account, side, description and grant / fund / program: the
 * run's total, never a person's. Bookkeepers and accountants read the journal
 * but not employee records (shared/payrollPeopleAccess.ts), so a payroll
 * journal names no one and carries no per-person line.
 */
export function mergePayrollLedgerLines<T extends { amountCents: number; side: "debit" | "credit"; description?: string; programCode?: string; grantId?: string; fundRestrictionId?: string; financialTransactionId?: string }>(
  lines: readonly T[],
  account: (line: T) => string,
): T[] {
  const merged = new Map<string, T>();
  for (const line of lines) {
    const key = JSON.stringify([account(line), line.side, line.description ?? "", line.programCode ?? "", line.grantId ?? "", line.fundRestrictionId ?? "", line.financialTransactionId ?? ""]);
    const existing = merged.get(key);
    if (existing) merged.set(key, { ...existing, amountCents: existing.amountCents + line.amountCents });
    else merged.set(key, { ...line });
  }
  return [...merged.values()];
}

/** The accrual journal for a calculated run, one payable per party owed. */
export function payrollAccrualAmounts(result: PayrollCalculationPreview): PayrollLedgerAmount[] {
  const lines: PayrollLedgerAmount[] = [];
  for (const e of result.employees) {
    const d = e.deductions!,
      c = e.employerCosts!;
    for (const allocation of e.allocations ?? []) {
      const {
        cashRemunerationCents,
        vacationLiabilityReleasedCents = 0,
        ...extras
      } = allocation.amounts;
      const dims = {
        ...(allocation.grantId ? { grantId: allocation.grantId } : {}),
        ...(allocation.fundRestrictionId
          ? { fundRestrictionId: allocation.fundRestrictionId }
          : {}),
        ...(allocation.programCode
          ? { programCode: allocation.programCode }
          : {}),
      };
      lines.push(
        {
          role: "wagesExpenseAccountId",
          amountCents: cashRemunerationCents - vacationLiabilityReleasedCents,
          side: "debit",
          description: "Wages",
          ...dims,
        },
        {
          role: "employerExpenseAccountId",
          amountCents: Object.values(extras).reduce((a, b) => a + b, 0),
          side: "debit",
          description: "Employer costs",
          ...dims,
        },
      );
    }
    if (e.priorVacationLiabilityReleasedCents)
      lines.push({
        role: "vacationLiabilityAccountId",
        amountCents: e.priorVacationLiabilityReleasedCents,
        side: "debit",
        description: "Previously accrued vacation liability paid",
      });
    lines.push({
      role: "netPayLiabilityAccountId",
      amountCents: d.netCashCents,
      side: "credit",
      description: "Net wages payable",
    });
    for (const withheld of payrollWithholdingAmounts(e)) {
      if (withheld.role !== "deductionsLiabilityAccountId") {
        lines.push({ ...withheld, side: "credit" });
        continue;
      }
      lines.push({
        role: "deductionsLiabilityAccountId",
        amountCents:
          withheld.amountCents +
          d.cppEmployerCents +
          d.cpp2EmployerCents +
          d.eiEmployerCents,
        side: "credit",
        description: "CRA source deductions and employer CPP/EI payable",
      });
    }
    lines.push(
      { role: "vacationLiabilityAccountId", amountCents: c.vacationAccrualCents, side: "credit", description: "Vacation pay earned" },
      { role: "workSafeLiabilityAccountId", amountCents: c.workSafeCents, side: "credit", description: "WorkSafeBC premium" },
      { role: "ehtLiabilityAccountId", amountCents: c.ehtCents, side: "credit", description: "Employer Health Tax" },
      { role: "benefitsLiabilityAccountId", amountCents: c.benefitsCents + c.pensionCents, side: "credit", description: "Benefits and pension" },
    );
  }
  // Each employee's amounts are added into the run's lines: no name, no per-person line.
  return mergePayrollLedgerLines(lines, (line) => line.role).filter((line) => line.amountCents !== 0);
}

/** Accrual journal lines with accounts (an older five-account mapping lumps the payables as before). */
export function payrollAccrualLines(
  result: PayrollCalculationPreview,
  m: Partial<ResolvedPayrollLedger>,
): PayrollLedgerLine[] {
  return payrollLinesFromAmounts(payrollAccrualAmounts(result), m);
}
export async function payrollMirror(
  ctx: PortableMutationCtx,
  societyId: string,
  id: string,
  date: string,
  key: string,
  memo: string,
) {
  const entry = await getOwned<PayrollRow>(
    ctx,
    "journalEntries",
    id,
    societyId,
  );
  if (entry.status !== "posted")
    throw new Error(
      "An original payroll journal is missing or no longer posted.",
    );
  const originals = await payrollBounded(
    ctx.db
      .query<PayrollRow>("journalLines")
      .withIndex("by_entry", (q) => q.eq("journalEntryId", id)),
    2500,
    "Original payroll journal lines",
  );
  return payrollPost(ctx, {
    societyId,
    date,
    source: "payroll_reversal",
    key,
    memo,
    basis: entry.basis ?? "both",
    lines: originals.map((l) => ({
      accountId: l.accountId,
      amountCents: l.amountCents,
      side: l.side === "debit" ? "credit" : "debit",
      description: memo,
      ...(l.programCode ? { programCode: l.programCode } : {}),
      ...(l.grantId ? { grantId: l.grantId } : {}),
      ...(l.fundRestrictionId
        ? { fundRestrictionId: l.fundRestrictionId }
        : {}),
    })),
  });
}
/** "Payroll net pay paid, Nov 16–30, 2026": the run's period, never its record id. */
async function payrollPaymentMemo(ctx: PortableMutationCtx, societyId: string, payRunId: string) {
  const run = await ctx.db.get(payRunId, "payRuns");
  if (!run || run.societyId !== societyId || typeof run.periodStart !== "string" || typeof run.periodEnd !== "string") return "Payroll net pay paid";
  return `Payroll net pay paid, ${periodLabel(run.periodStart, run.periodEnd)}`;
}

export async function payrollPaymentJournal(
  ctx: PortableMutationCtx,
  args: {
    societyId: string;
    calculationId: string;
    payRunId: string;
    transaction: PayrollRow;
    date: string;
    key: string;
    employees: PayrollCalculatedEmployee[];
    employer: EmployerSettingsFields;
  },
) {
  const m = await payrollLedgerMappings(ctx, args.societyId, args.employer),
    cash = await cashLedgerAccountId(
      ctx,
      args.societyId,
      args.transaction.accountId,
    );
  const account = await getOwned<PayrollRow>(
    ctx,
    "financialAccounts",
    cash,
    args.societyId,
  );
  if (account.currency !== "CAD")
    throw new Error("The linked cash ledger account must be CAD.");
  const associated = await payrollBounded(
    ctx.db
      .query<PayrollRow>("journalLines")
      .withIndex("by_financial_transaction", (q) =>
        q.eq("financialTransactionId", args.transaction._id),
      ),
    100,
    "Existing bank transaction journal lines",
  );
  const entries: PayrollRow[] = [];
  for (const id of new Set(associated.map((l) => l.journalEntryId))) {
    const entry = await getOwned<PayrollRow>(
      ctx,
      "journalEntries",
      id,
      args.societyId,
    );
    if (entry.status === "posted") entries.push(entry);
  }
  const mirrors: string[] = [];
  for (const entry of entries) {
    if (entry.source !== "financialTransactionBackfill")
      throw new Error(
        "The bank payment already belongs to a posted journal. Reconcile it explicitly before linking payroll.",
      );
    const id = await payrollMirror(
      ctx,
      args.societyId,
      entry._id,
      args.date,
      `${args.key}:bank-mirror:${entry._id}`,
      "Release original bank classification for payroll settlement",
    );
    if (id) mirrors.push(id);
  }
  const net = args.employees.reduce(
    (a, e) => a + e.deductions!.netCashCents,
    0,
  );
  const id = await payrollPost(ctx, {
    societyId: args.societyId,
    date: args.date,
    source: "payroll_payment",
    key: args.key,
    memo: await payrollPaymentMemo(ctx, args.societyId, args.payRunId),
    basis: "both",
    lines: [
      {
        accountId: payrollRoleAccount(m, "netPayLiabilityAccountId"),
        amountCents: net,
        side: "debit",
        description: "Payroll liability settled",
      },
      {
        accountId: cash,
        amountCents: net,
        side: "credit",
        financialTransactionId: args.transaction._id,
      },
    ],
  });
  const cashLines: PayrollLedgerLine[] = [];
  for (const e of args.employees) {
    const d = e.deductions!;
    for (const a of e.allocations ?? [])
      cashLines.push({
        accountId: payrollRoleAccount(m, "wagesExpenseAccountId"),
        amountCents: a.amounts.cashRemunerationCents,
        side: "debit",
        description: "Cash wages",
        ...(a.grantId ? { grantId: a.grantId } : {}),
        ...(a.fundRestrictionId
          ? { fundRestrictionId: a.fundRestrictionId }
          : {}),
        ...(a.programCode ? { programCode: a.programCode } : {}),
      });
    cashLines.push({
      accountId: payrollRoleAccount(m, "netPayLiabilityAccountId"),
      amountCents: d.netCashCents,
      side: "credit",
    });
    // The withholdings go to the same payables the accrual used.
    const withheld = new Map<string, number>();
    for (const part of payrollWithholdingAmounts(e)) {
      if (!part.amountCents) continue;
      const accountId = payrollRoleAccount(m, part.role);
      withheld.set(accountId, (withheld.get(accountId) ?? 0) + part.amountCents);
    }
    for (const [accountId, amountCents] of withheld)
      cashLines.push({ accountId, amountCents, side: "credit" });
  }
  const recognized = await payrollPost(ctx, {
    societyId: args.societyId,
    date: args.date,
    source: "payroll_cash_recognition",
    key: `${args.key}:cash`,
    memo: "Cash-basis wages recognized on recorded payment; employer obligations remain unpaid",
    basis: "cash-only",
    // The run's totals by account, as in the accrual: no per-person lines.
    lines: mergePayrollLedgerLines(cashLines, (line) => line.accountId),
  });
  return {
    journalEntryId: id,
    bankMirrorEntryIds: [...mirrors, ...(recognized ? [recognized] : [])],
  };
}
