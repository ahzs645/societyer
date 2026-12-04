/**
 * PORTABLE FUNCTIONS: getting finished pay runs into the ledger.
 *
 * - ledgerStatus: which pay runs are in the books, and whether calculated runs
 *   can post on their own (the workspace chose its core payroll accounts).
 * - ledgerAccounts / saveLedgerAccounts: the payroll account mapping, one
 *   payable per party owed, with defaults created when first needed.
 * - registerRunPosting / postRegisterRun: the journal for a run entered by
 *   hand or imported, built from its totals. Imported runs are never posted
 *   automatically: their bank draw or imported books may already carry them,
 *   so posting one is a deliberate step that checks for both first.
 *
 * Calculated runs post through payrollCalculation (finalize or postToLedger).
 */
import type { PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { getOwned } from "./access";
import { requirePermissionPortable } from "./permissions";
import { payrollBounded, payrollRead, payrollWrite, type PayrollRow } from "./payrollCalculationData";
import {
  employerYearPayrollLedger,
  payrollLinesFromAmounts,
  payrollPost,
  resolvePayrollLedger,
  workspacePayrollLedger,
  type PayrollLedgerAccountState,
} from "./payrollCalculationLedger";
import { booksCurrency } from "./costPlanning";
import {
  cleanPayrollLedgerMapping,
  journalImbalance,
  mergePayrollLedgerMappings,
  PAYROLL_LEDGER_ROLES,
  payrollLedgerRole,
  registerRunLedgerAmounts,
  type PayrollLedgerRoleKey,
  type RegisterRunTotals,
} from "../payrollLedgerAccounts";
import { payRunDifferenceCents, periodLabel } from "../businessRegisters";
import { payrollApprovers } from "./payrollSignoff";
import { pickableAccounts } from "../accountPicker";

export const REGISTER_RUN_SOURCE = "payroll_register_run";
export const CALCULATED_RUN_SOURCE = "payroll_accrual";
export const registerRunKey = (runId: string) => `payroll-run:${runId}`;
const calculationKey = (calculationId: string) => `payroll:${calculationId}:accrual`;
const CORE_ROLES = PAYROLL_LEDGER_ROLES.filter((role) => role.core).map((role) => role.key);
const PAYROLL_SOURCES = new Set([CALCULATED_RUN_SOURCE, REGISTER_RUN_SOURCE, "payroll_payment", "payroll_cash_recognition", "payroll_reversal", "payroll_remittance", "payroll_remittance_cash_recognition"]);

async function settingsRow(ctx: PortableQueryCtx, societyId: string): Promise<PayrollRow | null> {
  const rows = await payrollBounded(
    ctx.db.query<PayrollRow>("payrollSettings").withIndex("by_society", (q) => q.eq("societyId", societyId)),
    10,
    "Payroll settings",
  );
  return rows.sort((a, b) => String(a._id).localeCompare(String(b._id)))[0] ?? null;
}

async function postedEntriesBySource(ctx: PortableQueryCtx, societyId: string, source: string) {
  const entries = await ctx.db
    .query<PayrollRow>("journalEntries")
    .withIndex("by_society_source_external", (q) => q.eq("societyId", societyId).eq("source", source))
    .take(5000);
  return entries.filter((entry) => entry.status === "posted" && typeof entry.sourceExternalId === "string");
}

async function postedBySource(ctx: PortableQueryCtx, societyId: string, source: string) {
  const byKey = new Map<string, string>();
  for (const entry of await postedEntriesBySource(ctx, societyId, source)) byKey.set(String(entry.sourceExternalId), entry._id);
  return byKey;
}

/**
 * The pay date of the earliest pay run posted to the books (calculated,
 * entered or imported), or null before the workspace has posted any. Imported
 * runs from this date on are expected in the books (payRunExpectedInBooks).
 */
export async function payrollPostingStart(ctx: PortableQueryCtx, societyId: string): Promise<string | null> {
  const entries = [
    ...(await postedEntriesBySource(ctx, societyId, REGISTER_RUN_SOURCE)),
    ...(await postedEntriesBySource(ctx, societyId, CALCULATED_RUN_SOURCE)),
  ];
  let start: string | null = null;
  for (const entry of entries) {
    const date = typeof entry.date === "string" ? entry.date : "";
    if (date && (start === null || date < start)) start = date;
  }
  return start;
}

/** Can a calculated run post on its own: CAD books and the four core accounts chosen. */
async function postingReadiness(ctx: PortableQueryCtx, societyId: string, year: number) {
  const books = await booksCurrency(ctx, societyId);
  const mapping = mergePayrollLedgerMappings(await workspacePayrollLedger(ctx, societyId), await employerYearPayrollLedger(ctx, societyId, year));
  const missing = CORE_ROLES.filter((key) => !mapping[key]).map((key) => payrollLedgerRole(key).name);
  return { cadBooks: books.baseCurrency === "CAD", ready: books.baseCurrency === "CAD" && missing.length === 0, missingCore: missing };
}

/**
 * Which pay runs are in the books (by run, and by calculation for calculated
 * runs), and whether a calculated run in `year` posts by default.
 */
export async function ledgerStatusPortable(ctx: PortableQueryCtx, args: { societyId: string; year?: number }) {
  await payrollRead(ctx, args.societyId, false);
  const registered = await postedEntriesBySource(ctx, args.societyId, REGISTER_RUN_SOURCE);
  const calculated = await postedEntriesBySource(ctx, args.societyId, CALCULATED_RUN_SOURCE);
  const runs: Record<string, string> = {};
  const calculations: Record<string, string> = {};
  // The earliest posted run's pay date (payrollPostingStart, from the entries already read).
  let postingStart: string | null = null;
  for (const entry of [...registered, ...calculated]) {
    const key = String(entry.sourceExternalId);
    if (entry.source === REGISTER_RUN_SOURCE && key.startsWith("payroll-run:")) runs[key.slice("payroll-run:".length)] = entry._id;
    const match = entry.source === CALCULATED_RUN_SOURCE ? /^payroll:(.+):accrual$/.exec(key) : null;
    if (match) calculations[match[1]] = entry._id;
    const date = typeof entry.date === "string" ? entry.date : "";
    if (date && (postingStart === null || date < postingStart)) postingStart = date;
  }
  const year = Number.isInteger(args.year) ? Number(args.year) : new Date().getUTCFullYear();
  return { runs, calculations, postingStart, readiness: await postingReadiness(ctx, args.societyId, year) };
}

/* ------------------------------------------------------- account mapping */

/** The payroll accounts: what each role uses now and the accounts that may be chosen. */
export async function ledgerAccountsPortable(ctx: PortableQueryCtx, args: { societyId: string }) {
  await payrollRead(ctx, args.societyId, false);
  const settings = await settingsRow(ctx, args.societyId);
  const chosen = cleanPayrollLedgerMapping(settings?.ledgerAccounts);
  const books = await booksCurrency(ctx, args.societyId);
  const chart = await payrollBounded(
    ctx.db.query<PayrollRow>("financialAccounts").withIndex("by_society", (q) => q.eq("societyId", args.societyId)),
    3000,
    "Chart of accounts",
  );
  // Archived chart accounts are offered only where a role already uses one (shared/accountPicker.ts).
  const options = pickableAccounts(chart, Object.values(chosen))
    .filter((account) => account.currency === "CAD" && (account.accountType === "Expense" || account.accountType === "Liability") && account.isActive !== false)
    .map((account) => ({ _id: account._id, name: String(account.name ?? "Unnamed account"), code: account.code ? String(account.code) : null, accountType: String(account.accountType), ...(account.archivedAtISO ? { archivedAtISO: String(account.archivedAtISO) } : {}) }))
    .sort((a, b) => (a.code ?? "").localeCompare(b.code ?? "") || a.name.localeCompare(b.name));
  let states: PayrollLedgerAccountState[] = [];
  if (books.baseCurrency === "CAD") {
    // A chosen account that no longer fits shows as not chosen rather than failing the page.
    const usable = Object.fromEntries(Object.entries(chosen).filter(([key, id]) => options.some((option) => option._id === id && option.accountType === payrollLedgerRole(key as PayrollLedgerRoleKey).accountType)));
    states = (await resolvePayrollLedger(ctx, args.societyId, usable, PAYROLL_LEDGER_ROLES.map((role) => role.key), false)).states;
  }
  const approvers = await payrollApprovers(ctx, args.societyId);
  return {
    cadBooks: books.baseCurrency === "CAD",
    chosen,
    states,
    options,
    // Shown beside the accounts in Payroll settings: the separate-approver rule.
    allowPayrollSelfApproval: settings?.allowPayrollSelfApproval === true,
    approverCount: approvers.length,
    // The agencies' account numbers, kept together in Payroll settings.
    agencyAccounts: {
      cra: typeof settings?.payrollAccountNumber === "string" ? settings.payrollAccountNumber : null,
      workSafe: typeof settings?.workersCompAccount === "string" ? settings.workersCompAccount : null,
      workSafeBoard: typeof settings?.workersCompProvider === "string" ? settings.workersCompProvider : null,
      eht: typeof settings?.ehtAccountNumber === "string" ? settings.ehtAccountNumber : null,
    },
  };
}

/** The B.C. Employer Health Tax account number (blank clears it). */
export async function saveEhtAccountPortable(ctx: PortableMutationCtx, args: { societyId: string; ehtAccountNumber: string }) {
  await payrollWrite(ctx, args.societyId, false);
  const value = String(args.ehtAccountNumber ?? "").trim();
  if (value.length > 40) throw new Error("Employer Health Tax account: enter at most 40 characters.");
  if (value && !/^[A-Za-z0-9 -]+$/.test(value)) throw new Error("Employer Health Tax account: use letters, numbers, spaces and hyphens only.");
  const existing = await settingsRow(ctx, args.societyId);
  const at = new Date().toISOString();
  if (existing) await ctx.db.patch(existing._id, { ehtAccountNumber: value || undefined, updatedAtISO: at });
  else await ctx.db.insert("payrollSettings", { societyId: args.societyId, remitterType: "regular", ...(value ? { ehtAccountNumber: value } : {}), updatedAtISO: at });
  return null;
}

/** Choose the payroll accounts. Finance managers (owners, admins, treasurers). */
export async function saveLedgerAccountsPortable(ctx: PortableMutationCtx, args: { societyId: string; accounts: Record<string, string | undefined> }) {
  await payrollWrite(ctx, args.societyId, false);
  await requirePermissionPortable(ctx, args.societyId, "financials:manage");
  const mapping = cleanPayrollLedgerMapping(args.accounts);
  for (const [key, id] of Object.entries(mapping) as Array<[PayrollLedgerRoleKey, string]>) {
    const role = payrollLedgerRole(key);
    const account = await getOwned<PayrollRow>(ctx, "financialAccounts", id, args.societyId);
    if (account.currency !== "CAD" || account.accountType !== role.accountType)
      throw new Error(`${role.name}: choose one of this workspace's CAD ${role.accountType === "Expense" ? "expense" : "liability"} accounts.`);
  }
  const existing = await settingsRow(ctx, args.societyId);
  const at = new Date().toISOString();
  if (existing) await ctx.db.patch(existing._id, { ledgerAccounts: mapping, updatedAtISO: at });
  else await ctx.db.insert("payrollSettings", { societyId: args.societyId, remitterType: "regular", ledgerAccounts: mapping, updatedAtISO: at });
  return null;
}

/* ---------------------------------------------------- entered and imported */

type Risk = { kind: "bank_draw_booked" | "books_entry" | "imported"; message: string };

async function registerRunPlan(ctx: PortableQueryCtx, societyId: string, runId: string, create: false): Promise<RegisterPlan>;
async function registerRunPlan(ctx: PortableMutationCtx, societyId: string, runId: string, create: true): Promise<RegisterPlan>;
async function registerRunPlan(ctx: PortableQueryCtx | PortableMutationCtx, societyId: string, runId: string, create: boolean): Promise<RegisterPlan> {
  const run = await getOwned<PayrollRow>(ctx, "payRuns", runId, societyId);
  if (run.calculationId) throw new Error("This run was calculated in Societyer. Post it from its payroll calculation.");
  const existing = (await postedBySource(ctx, societyId, REGISTER_RUN_SOURCE)).get(registerRunKey(runId)) ?? null;
  const settings = await settingsRow(ctx, societyId);
  const imported = run.source === "import";
  let clearingAccount: PayrollRow | null = null;
  if (imported && settings?.clearingAccountId) {
    const account = await ctx.db.get(String(settings.clearingAccountId), "financialAccounts");
    if (account && account.societyId === societyId && account.currency === "CAD") clearingAccount = account as PayrollRow;
  }
  const totals: RegisterRunTotals = {
    grossCents: Number(run.grossCents ?? 0),
    nonCashTaxableCents: run.nonCashTaxableCents,
    nonTaxableCashCents: run.nonTaxableCashCents,
    cppEmployeeCents: Number(run.cppEmployeeCents ?? 0),
    cpp2EmployeeCents: run.cpp2EmployeeCents,
    eiEmployeeCents: Number(run.eiEmployeeCents ?? 0),
    incomeTaxCents: Number(run.incomeTaxCents ?? 0),
    otherDeductionsCents: run.otherDeductionsCents,
    cppEmployerCents: Number(run.cppEmployerCents ?? 0),
    cpp2EmployerCents: run.cpp2EmployerCents,
    eiEmployerCents: Number(run.eiEmployerCents ?? 0),
    netCents: Number(run.netCents ?? 0),
  };
  const { lines, clearing } = registerRunLedgerAmounts(totals, {
    clearingThroughProvider: Boolean(clearingAccount),
    providerRemits: Boolean(run.providerHandles?.remittances),
  });
  const year = Number(String(run.payDate).slice(0, 4));
  const mapping = mergePayrollLedgerMappings(await workspacePayrollLedger(ctx, societyId), await employerYearPayrollLedger(ctx, societyId, year));
  const needed = [...new Set(lines.filter((line) => line.amountCents !== 0).map((line) => line.role))];
  const resolved = create
    ? await resolvePayrollLedger(ctx as PortableMutationCtx, societyId, mapping, needed, true)
    : await resolvePayrollLedger(ctx, societyId, mapping, needed, false);
  const risks: Risk[] = [];
  if (imported)
    risks.push({
      kind: "imported",
      message: `This run was imported${run.providerName ? ` from ${run.providerName}` : ""}. If your books were imported too, or the bank payment was categorized to wages, the run may already be in the books, and posting it again would count the pay twice.`,
    });
  if (run.transactionId) {
    const lines = await ctx.db.query<PayrollRow>("journalLines").withIndex("by_financial_transaction", (q) => q.eq("financialTransactionId", String(run.transactionId))).take(100);
    const accountNames = new Set<string>();
    for (const line of lines) {
      const entry = await ctx.db.get(String(line.journalEntryId), "journalEntries");
      if (!entry || entry.status !== "posted") continue;
      const account = await ctx.db.get(String(line.accountId), "financialAccounts");
      if (account && account.accountType === "Expense") accountNames.add(String(account.name ?? "an expense account"));
    }
    if (accountNames.size)
      risks.push({
        kind: "bank_draw_booked",
        message: `The bank payment linked to this run is already booked to ${[...accountNames].join(", ")}. Posting the run as well would count that pay twice; recategorize the bank payment to the payable first.`,
      });
  }
  // Another entry with wages on the pay date (imported books, or one made by hand).
  const wagesId = resolved.accounts.wagesExpenseAccountId;
  if (wagesId) {
    const nearby = await ctx.db
      .query<PayrollRow>("journalEntries")
      .withIndex("by_society_status_date", (q) => q.eq("societyId", societyId).eq("status", "posted").eq("date", run.payDate))
      .take(50);
    for (const entry of nearby) {
      if (PAYROLL_SOURCES.has(String(entry.source))) continue;
      const entryLines = await ctx.db.query<PayrollRow>("journalLines").withIndex("by_entry", (q) => q.eq("journalEntryId", entry._id)).take(100);
      if (entryLines.some((line) => line.accountId === wagesId)) {
        risks.push({ kind: "books_entry", message: `Your books already have an entry with wages on ${run.payDate}${entry.memo ? ` ("${String(entry.memo).slice(0, 80)}")` : ""}. Check it isn't this pay run before posting.` });
        break;
      }
    }
  }
  const balanced = payRunDifferenceCents(totals) === 0;
  const preview = lines
    .filter((line) => line.amountCents !== 0)
    .map((line) => ({
      role: line.role,
      accountName: resolved.states.find((state) => state.key === line.role)?.accountName ?? payrollLedgerRole(line.role).name,
      newAccount: resolved.states.find((state) => state.key === line.role)?.source === "new",
      side: line.amountCents < 0 ? (line.side === "debit" ? "credit" : "debit") : line.side,
      amountCents: Math.abs(line.amountCents),
    }));
  if (clearing.netCents) preview.push({ role: "netPayLiabilityAccountId", accountName: String(clearingAccount?.name ?? "Payroll clearing"), newAccount: false, side: clearing.netCents < 0 ? "debit" : "credit", amountCents: Math.abs(clearing.netCents) });
  if (clearing.craCents) preview.push({ role: "deductionsLiabilityAccountId", accountName: String(clearingAccount?.name ?? "Payroll clearing"), newAccount: false, side: clearing.craCents < 0 ? "debit" : "credit", amountCents: Math.abs(clearing.craCents) });
  return { run, existing, imported, balanced, lines, clearing, clearingAccount, accounts: resolved.accounts, preview, risks };
}

type RegisterPlan = {
  run: PayrollRow;
  existing: string | null;
  imported: boolean;
  balanced: boolean;
  lines: ReturnType<typeof registerRunLedgerAmounts>["lines"];
  clearing: { netCents: number; craCents: number };
  clearingAccount: PayrollRow | null;
  accounts: Awaited<ReturnType<typeof resolvePayrollLedger>>["accounts"];
  preview: Array<{ role: PayrollLedgerRoleKey; accountName: string; newAccount: boolean; side: "debit" | "credit"; amountCents: number }>;
  risks: Risk[];
};

/** What posting an entered or imported run would do, and what could make it count twice. */
export async function registerRunPostingPortable(ctx: PortableQueryCtx, args: { societyId: string; id: string }) {
  await payrollRead(ctx, args.societyId, false);
  const books = await booksCurrency(ctx, args.societyId);
  if (books.baseCurrency !== "CAD") return { canPost: false, reason: "Payroll posts only to books kept in Canadian dollars.", posted: null, lines: [], risks: [], imported: false };
  const plan = await registerRunPlan(ctx, args.societyId, args.id, false);
  return {
    canPost: !plan.existing && plan.balanced,
    reason: plan.existing ? null : plan.balanced ? null : "The run's amounts don't add up. Fix the gross, deductions and net pay before posting it.",
    posted: plan.existing,
    imported: plan.imported,
    lines: plan.preview,
    risks: plan.risks,
  };
}

/**
 * Post an entered or imported run's journal on its pay date. An imported run,
 * or one whose bank payment or books already show wages, needs the caller to
 * confirm they've checked it isn't in the books already.
 */
export async function postRegisterRunPortable(ctx: PortableMutationCtx, args: { societyId: string; id: string; confirmNotInBooks?: boolean }) {
  await payrollWrite(ctx, args.societyId, false);
  const plan = await registerRunPlan(ctx, args.societyId, args.id, true);
  if (plan.existing) return plan.existing;
  if (!plan.balanced) throw new Error("The run's amounts don't add up. Fix the gross, deductions and net pay before posting it.");
  if (plan.risks.length && !args.confirmNotInBooks)
    throw new Error(`${plan.risks[0].message} Confirm you've checked before posting.`);
  const lines = payrollLinesFromAmounts(plan.lines, plan.accounts);
  if (plan.clearingAccount) {
    for (const amount of [plan.clearing.netCents, plan.clearing.craCents]) {
      if (!amount) continue;
      lines.push({ accountId: plan.clearingAccount._id, amountCents: Math.abs(amount), side: amount < 0 ? "debit" : "credit", description: "Paid through the payroll provider's bank draw" });
    }
  }
  if (journalImbalance(lines) !== 0) throw new Error("This run's journal doesn't balance. Check its amounts before posting.");
  const run = plan.run;
  const id = await payrollPost(ctx, {
    societyId: args.societyId,
    date: run.payDate,
    source: REGISTER_RUN_SOURCE,
    key: registerRunKey(run._id),
    memo: `Payroll ${periodLabel(String(run.periodStart), String(run.periodEnd))}${run.providerName ? ` (${run.providerName})` : ""}`,
    basis: "both",
    lines,
  });
  if (!id) throw new Error("This pay run has no amounts to post.");
  return id;
}
