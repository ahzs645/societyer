/**
 * Fixed account subtypes for Canadian not-for-profit and small-business
 * books, chosen per account from a picker. A subtype decides where an asset
 * or liability sits on the balance sheet (current or capital assets, current
 * or long-term liabilities) and which cash-flow activity its other side is
 * (operating, investing, financing).
 *
 * The chosen subtype is stored in `financialAccounts.statementSubtype`. The
 * older free-text `subtype` stays as it is: code finds system accounts by it
 * ("receivable", "sales_tax_payable" and so on), so it is never rewritten.
 *
 * Accounts nobody has confirmed yet keep classifying exactly as before, by
 * the old guess on the free-text subtype (`legacyBalanceSheetGroup`); the
 * guessed subtype shown for them always agrees with that guess, so the
 * statements don't move until someone picks a subtype.
 *
 * Pure TypeScript, shared by shared/booksReports.ts, the chart-of-accounts
 * functions and the screens.
 */
import { accountSection } from "./accountHierarchy";

export type BalanceSheetGroup = "current_assets" | "capital_assets" | "current_liabilities" | "long_term_liabilities" | "net_assets";
export type CashFlowActivity = "operating" | "investing" | "financing";
export type StatementSection = "assets" | "liabilities" | "equity" | "income" | "expenses";

export type AccountSubtype = {
  id: string;
  label: string;
  section: StatementSection;
  /** Balance-sheet group, for assets, liabilities and net assets. */
  group?: BalanceSheetGroup;
  /** Cash-flow activity of this account's movements (the other side of cash). */
  cashFlow: CashFlowActivity;
  /** Counted as cash in the cash-flow statement (asset accounts that aren't of the Bank type). */
  cash?: boolean;
  hint?: string;
};

const asset = (id: string, label: string, group: "current_assets" | "capital_assets", cashFlow: CashFlowActivity, extra: Partial<AccountSubtype> = {}): AccountSubtype => ({ id, label, section: "assets", group, cashFlow, ...extra });
const liability = (id: string, label: string, group: "current_liabilities" | "long_term_liabilities", cashFlow: CashFlowActivity, extra: Partial<AccountSubtype> = {}): AccountSubtype => ({ id, label, section: "liabilities", group, cashFlow, ...extra });
const equity = (id: string, label: string, hint?: string): AccountSubtype => ({ id, label, section: "equity", group: "net_assets", cashFlow: "financing", hint });
const income = (id: string, label: string, hint?: string): AccountSubtype => ({ id, label, section: "income", cashFlow: "operating", hint });
const expense = (id: string, label: string, hint?: string): AccountSubtype => ({ id, label, section: "expenses", cashFlow: "operating", hint });

export const ACCOUNT_SUBTYPES: readonly AccountSubtype[] = [
  // Assets
  asset("cash", "Cash and bank", "current_assets", "operating", { cash: true, hint: "Bank accounts, petty cash and money in transit counted as cash." }),
  asset("short_term_investments", "Short-term investments", "current_assets", "investing", { hint: "GICs and term deposits maturing within a year." }),
  asset("accounts_receivable", "Accounts receivable", "current_assets", "operating", { hint: "What customers owe on invoices." }),
  asset("grants_receivable", "Grants and pledges receivable", "current_assets", "operating"),
  asset("sales_tax_recoverable", "Sales tax recoverable", "current_assets", "operating", { hint: "GST/HST input tax credits and rebates to claim back." }),
  asset("prepaid_expenses", "Prepaid expenses and deposits", "current_assets", "operating"),
  asset("inventory", "Inventory", "current_assets", "operating"),
  asset("other_current_assets", "Other current assets", "current_assets", "operating"),
  asset("long_term_investments", "Long-term investments", "capital_assets", "investing", { hint: "Investments held for more than a year, such as a two-year GIC or an endowment portfolio." }),
  asset("capital_assets", "Capital assets", "capital_assets", "investing", { hint: "Equipment, furniture, vehicles, buildings and land." }),
  asset("accumulated_amortization", "Accumulated amortization", "capital_assets", "investing", { hint: "The amortization written off capital assets so far." }),
  asset("other_long_term_assets", "Other long-term assets", "capital_assets", "investing"),
  // Liabilities
  liability("accounts_payable", "Accounts payable and accrued liabilities", "current_liabilities", "operating", { hint: "Bills owed to vendors and expenses accrued but not yet billed." }),
  liability("credit_card", "Credit card", "current_liabilities", "operating"),
  liability("payroll_liabilities", "Payroll liabilities", "current_liabilities", "operating", { hint: "Source deductions to remit, wages payable and vacation pay owed." }),
  liability("sales_tax_payable", "Sales tax payable", "current_liabilities", "operating", { hint: "GST/HST and PST collected and not yet remitted." }),
  liability("deferred_revenue", "Deferred revenue", "current_liabilities", "operating", { hint: "Fees and dues received for a later period." }),
  liability("deferred_contributions", "Deferred contributions", "current_liabilities", "operating", { hint: "Restricted grants and donations received but not yet spent on their purpose." }),
  liability("current_debt", "Current debt", "current_liabilities", "financing", { hint: "Loans and lines of credit due within a year, including the current part of long-term debt." }),
  liability("other_current_liabilities", "Other current liabilities", "current_liabilities", "operating"),
  liability("long_term_debt", "Long-term debt", "long_term_liabilities", "financing", { hint: "Loans and mortgages due after more than a year." }),
  liability("deferred_capital_contributions", "Deferred capital contributions", "long_term_liabilities", "financing", { hint: "Contributions for capital assets, brought into revenue as the assets are amortized." }),
  liability("other_long_term_liabilities", "Other long-term liabilities", "long_term_liabilities", "financing"),
  // Net assets and equity
  equity("unrestricted_net_assets", "Unrestricted net assets"),
  equity("internally_restricted_net_assets", "Internally restricted net assets", "Set aside by the board; the board can release it."),
  equity("externally_restricted_net_assets", "Externally restricted net assets", "Restricted by a donor or funder."),
  equity("endowment_net_assets", "Endowment net assets", "Contributions that must be kept permanently."),
  equity("invested_in_capital_assets", "Invested in capital assets"),
  equity("share_capital", "Share capital", "For corporations: shares issued."),
  equity("retained_earnings", "Retained earnings", "For corporations: earnings kept in the business."),
  equity("opening_balance_equity", "Opening balance equity", "The offset for opening balances entered when the books started."),
  equity("other_equity", "Other net assets or equity"),
  // Revenue
  income("donations", "Donations and fundraising"),
  income("grants_contributions", "Grants and contributions"),
  income("government_funding", "Government funding"),
  income("membership_dues", "Membership dues"),
  income("program_revenue", "Program and service fees"),
  income("sales", "Sales"),
  income("investment_income", "Investment income", "Interest, dividends and gains on investments."),
  income("other_income", "Other income"),
  // Expenses
  expense("cost_of_sales", "Cost of sales"),
  expense("program_expenses", "Program delivery"),
  expense("salaries_benefits", "Salaries, wages and benefits"),
  expense("occupancy", "Rent, facilities and utilities"),
  expense("professional_fees", "Professional fees", "Audit, accounting, legal and consulting."),
  expense("office_admin", "Office and administration"),
  expense("fundraising_expenses", "Fundraising"),
  expense("travel_meetings", "Travel and meetings"),
  expense("insurance", "Insurance"),
  expense("amortization", "Amortization"),
  expense("interest_bank_charges", "Interest and bank charges"),
  expense("grants_paid", "Grants paid to others"),
  expense("other_expenses", "Other expenses"),
];

const BY_ID = new Map(ACCOUNT_SUBTYPES.map((subtype) => [subtype.id, subtype]));

export function accountSubtype(id: string | null | undefined): AccountSubtype | undefined {
  return id ? BY_ID.get(id) : undefined;
}

/** The subtypes an account of `accountType` can take. */
export function subtypesForType(accountType: string): AccountSubtype[] {
  const section = accountSection(accountType);
  return ACCOUNT_SUBTYPES.filter((subtype) => subtype.section === section);
}

/** Whether `id` is a known subtype for an account of `accountType`. */
export function isSubtypeForType(id: string | null | undefined, accountType: string) {
  const subtype = accountSubtype(id);
  return Boolean(subtype && subtype.section === accountSection(accountType));
}

/* -------------------------------------------- the old guess, kept as is */

const CAPITAL_ASSET_SUBTYPE = /fixed|capital|equipment|property|vehicle|building|furniture|investment_long|long_term/i;
const LONG_TERM_LIABILITY_SUBTYPE = /loan|mortgage|long_term|long-term|note_payable/i;

/** How the balance sheet grouped an account before subtypes were picked: a guess on the free-text subtype. */
export function legacyBalanceSheetGroup(account: { accountType: string; subtype?: string | null }): BalanceSheetGroup | null {
  switch (accountSection(account.accountType)) {
    case "assets": return CAPITAL_ASSET_SUBTYPE.test(String(account.subtype ?? "")) ? "capital_assets" : "current_assets";
    case "liabilities": return LONG_TERM_LIABILITY_SUBTYPE.test(String(account.subtype ?? "")) ? "long_term_liabilities" : "current_liabilities";
    case "equity": return "net_assets";
    default: return null;
  }
}

/** Free-text subtypes written by templates, imports and system accounts, and the fixed subtype each means. */
const LEGACY_ALIASES: Record<string, string> = {
  cash: "cash", chequing: "cash", checking: "cash", savings: "cash", bank: "cash", undeposited_funds: "cash", restricted_cash: "cash", petty_cash: "cash",
  stripe_clearing: "other_current_assets",
  receivable: "accounts_receivable", accounts_receivable: "accounts_receivable", grants_receivable: "grants_receivable", pledges_receivable: "grants_receivable",
  sales_tax_itc_receivable: "sales_tax_recoverable", sales_tax_rebate_receivable: "sales_tax_recoverable", withholding_tax_receivable: "other_current_assets",
  prepaid: "prepaid_expenses", prepaid_expenses: "prepaid_expenses", deposits: "prepaid_expenses", inventory: "inventory",
  investment: "short_term_investments", investments: "short_term_investments", short_term_investment: "short_term_investments", investment_long: "long_term_investments", long_term_investment: "long_term_investments",
  fixed_asset: "capital_assets", fixed_assets: "capital_assets", capital_asset: "capital_assets", equipment: "capital_assets", property: "capital_assets", vehicle: "capital_assets", building: "capital_assets", furniture: "capital_assets",
  accumulated_depreciation: "accumulated_amortization", accumulated_amortization: "accumulated_amortization",
  payable: "accounts_payable", accounts_payable: "accounts_payable", accrued_liabilities: "accounts_payable", payments_clearing: "other_current_liabilities", customer_deposits: "other_current_liabilities",
  credit_card: "credit_card", payroll_liabilities: "payroll_liabilities", payroll_payable: "payroll_liabilities", source_deductions: "payroll_liabilities",
  sales_tax_payable: "sales_tax_payable", pst_payable: "sales_tax_payable", gst_payable: "sales_tax_payable",
  deferred_revenue: "deferred_revenue", restricted_fund: "deferred_contributions", deferred_contributions: "deferred_contributions",
  loan: "long_term_debt", mortgage: "long_term_debt", long_term_debt: "long_term_debt", note_payable: "long_term_debt",
  net_assets: "unrestricted_net_assets", unrestricted_net_assets: "unrestricted_net_assets", restricted_net_assets: "externally_restricted_net_assets",
  internally_restricted_net_assets: "internally_restricted_net_assets", endowment: "endowment_net_assets", retained_earnings: "retained_earnings", share_capital: "share_capital", opening_balance_equity: "opening_balance_equity",
  donations: "donations", fundraising_revenue: "donations", grants: "grants_contributions", government_funding: "government_funding", dues: "membership_dues", membership_dues: "membership_dues",
  program_revenue: "program_revenue", sales: "sales", shipping_revenue: "sales", investment_income: "investment_income", interest_income: "investment_income",
  other_income: "other_income", pst_commission: "other_income", fx_realized_gain: "other_income", fx_unrealized_gain: "other_income", disposal_gain_loss: "other_income",
  cost_of_sales: "cost_of_sales", cogs: "cost_of_sales", program: "program_expenses", program_expense: "program_expenses", payroll: "salaries_benefits", wages: "salaries_benefits",
  facilities: "occupancy", rent: "occupancy", utilities: "occupancy", professional_fees: "professional_fees", office: "office_admin", advertising: "office_admin",
  fundraising: "fundraising_expenses", travel: "travel_meetings", insurance: "insurance", depreciation: "amortization", amortization: "amortization",
  bank_fees: "interest_bank_charges", payment_processing_fees: "interest_bank_charges", interest: "interest_bank_charges",
  bad_debt: "other_expenses", sales_tax_adjustment: "other_expenses", fx_realized_loss: "other_expenses", fx_unrealized_loss: "other_expenses",
};

/** The catch-all subtype for an account the guess can't place more closely. */
function fallbackSubtype(account: { accountType: string }, group: BalanceSheetGroup | null): string | null {
  switch (accountSection(account.accountType)) {
    case "assets":
      if (group === "capital_assets") return "capital_assets";
      return account.accountType === "Bank" ? "cash" : "other_current_assets";
    case "liabilities":
      if (group === "long_term_liabilities") return "long_term_debt";
      return account.accountType === "Credit" ? "credit_card" : "other_current_liabilities";
    case "equity": return "unrestricted_net_assets";
    case "income": return "other_income";
    case "expenses": return "other_expenses";
    default: return null;
  }
}

export type ResolvedSubtype = {
  /** A fixed subtype id, or null for an account type with none. */
  id: string | null;
  /** True until someone picks or confirms the subtype. */
  guessed: boolean;
};

/**
 * An account's subtype: the one picked (`statementSubtype`), else a guess
 * from the free-text subtype that never contradicts how the statements
 * classify the account today. Bank accounts guess Cash and credit cards
 * guess Credit card.
 */
export function resolveAccountSubtype(account: { accountType: string; subtype?: string | null; statementSubtype?: string | null }): ResolvedSubtype {
  if (isSubtypeForType(account.statementSubtype, account.accountType)) return { id: String(account.statementSubtype), guessed: false };
  const group = legacyBalanceSheetGroup(account);
  const key = String(account.subtype ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  const alias = LEGACY_ALIASES[key];
  const candidate = accountSubtype(alias);
  if (candidate && candidate.section === accountSection(account.accountType) && (!candidate.group || candidate.group === group)) return { id: candidate.id, guessed: true };
  return { id: fallbackSubtype(account, group), guessed: true };
}

/** Balance-sheet group: the picked subtype's, else the old guess. */
export function subtypeBalanceSheetGroup(account: { accountType: string; subtype?: string | null; statementSubtype?: string | null }): BalanceSheetGroup | null {
  if (isSubtypeForType(account.statementSubtype, account.accountType)) return accountSubtype(account.statementSubtype)?.group ?? legacyBalanceSheetGroup(account);
  return legacyBalanceSheetGroup(account);
}

/** Cash-flow activity from a picked subtype, or null to fall back to the group rule. */
export function subtypeCashFlowActivity(account: { accountType: string; statementSubtype?: string | null }): CashFlowActivity | null {
  return isSubtypeForType(account.statementSubtype, account.accountType) ? accountSubtype(account.statementSubtype)?.cashFlow ?? null : null;
}

/* --------------------------------------------- accounts the system uses */

/**
 * Free-text subtypes the software finds accounts by when it posts (invoices,
 * bills, sales tax, payments, amortization, foreign exchange, imports). Such
 * an account can't be archived, deleted or moved to another section.
 */
export const SYSTEM_ACCOUNT_SUBTYPES: ReadonlySet<string> = new Set([
  "receivable", "payable", "sales_tax_payable", "sales_tax_itc_receivable", "sales_tax_rebate_receivable", "pst_payable", "pst_commission", "sales_tax_adjustment",
  "withholding_tax_receivable", "shipping_revenue", "bad_debt", "fx_realized_gain", "fx_realized_loss", "fx_unrealized_gain", "fx_unrealized_loss",
  "undeposited_funds", "stripe_clearing", "payment_processing_fees", "payments_clearing", "accumulated_depreciation", "depreciation", "disposal_gain_loss",
  "prepaid", "accrued_liabilities", "suspense", "deferred_revenue", "restricted_fund", "restricted_net_assets", "net_assets",
  // Customer credits and deposits received in advance (shared/customerCredits.ts).
  "customer_deposits",
]);

/** Why an account can't be archived or deleted, or null when it can. */
export function systemAccountReason(account: { accountType: string; subtype?: string | null; name?: string | null }): string | null {
  if (account.accountType === "Bank" || account.accountType === "Credit") return "Bank and card accounts are archived or merged on the Accounts page, which also handles their bank feed.";
  if (account.subtype && SYSTEM_ACCOUNT_SUBTYPES.has(account.subtype)) return "The books post to this account automatically (invoices, bills, sales tax, payments or year-end), so it can't be archived, deleted or moved to another section.";
  if (/^opening balance equity$/i.test(String(account.name ?? "").trim())) return "The books use this account as the offset when recording opening balances.";
  return null;
}
