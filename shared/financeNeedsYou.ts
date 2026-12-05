/**
 * "Needs you": the finance to-dos gathered on Financials › Overview and the
 * dashboard's finance card. Each line is a count, a plain sentence and a link
 * to the exact filtered view that clears it.
 *
 * The server (shared/functions/financeHome.ts) fills `NeedsYouCounts` with
 * bounded, indexed reads, capping each count (`NEEDS_YOU_CAP`) instead of
 * scanning a table. This file decides what a person sees: a line shows only
 * when its count is above zero and the person may open the page it links to.
 *
 * Adding a source: add its key to `NEEDS_YOU_KEYS`, a line to
 * `NEEDS_YOU_LINES` (with the route's module and the permission its page
 * needs) and a counter in `shared/functions/financeHome.ts`.
 */

/** Counts stop here and show as "99+". */
export const NEEDS_YOU_CAP = 99;

export const NEEDS_YOU_KEYS = [
  "claimsToApprove",
  "billsToApprove",
  "batchesToApprove",
  "transactionsToReview",
  "transactionsUncategorized",
  "suggestionsToAccept",
  "receiptsUnmatched",
  "invoicesOverdue",
  "creditForOverdue",
  "billsOverdue",
  "billsDueSoon",
  "debitsToCheck",
  "accountsUnreconciled",
  "cardPaymentsToReview",
  "payrollDrafts",
  "payrollToPost",
  "payrollNotInBooks",
  "payrollRemittancesDue",
  "employeeRequests",
] as const;

export type NeedsYouKey = (typeof NEEDS_YOU_KEYS)[number];

export type NeedsYouAmount = { currency: string; cents: number };

export type NeedsYouCount = {
  /** At most `NEEDS_YOU_CAP + 1`; read `capped` to know whether there are more. */
  count: number;
  /** True when the real count is above the cap (shown as "99+"). */
  capped: boolean;
  /** Money behind the count, per currency (overdue invoices and bills). */
  amounts?: NeedsYouAmount[];
  /** True when the amounts were summed from a bounded read and may be short. */
  amountsPartial?: boolean;
};

export type NeedsYouCounts = Partial<Record<NeedsYouKey, NeedsYouCount>>;

export type NeedsYouResult = {
  /** The organization's local date the counts were taken against. */
  today: string;
  counts: NeedsYouCounts;
  /**
   * Money owed to the organization on sent invoices (not a to-do; the
   * dashboard's finance card shows it beside the overdue part).
   */
  receivables?: { outstanding: NeedsYouAmount[]; outstandingCount: number; overdue: NeedsYouAmount[]; overdueCount: number; partial: boolean };
  /**
   * Money the organization owes on approved and scheduled bills (not a to-do;
   * the Financials overview shows it beside the overdue and due-soon parts).
   */
  payables?: { outstanding: NeedsYouAmount[]; outstandingCount: number; partial: boolean };
};

export type NeedsYouGroup = "approvals" | "banking" | "money_in" | "money_out" | "payroll";

export type NeedsYouLine = {
  key: NeedsYouKey;
  group: NeedsYouGroup;
  /** The page the link opens, for the access check (its ROUTE_IDENTITY path). */
  route: string;
  /** The link, with the filter that shows exactly these items. */
  href: string;
  /** Workspace module the page belongs to (src/lib/modules.ts), when it has one. */
  module?: string;
  /** Every permission the page needs to show these items. */
  permissions: readonly string[];
  /** "3 claims are waiting for your approval": count already formatted ("99+"). */
  sentence: (count: string, plural: boolean) => string;
};

const are = (plural: boolean) => (plural ? "are" : "is");
const noun = (plural: boolean, one: string, many: string) => (plural ? many : one);

export const NEEDS_YOU_LINES: readonly NeedsYouLine[] = [
  {
    key: "claimsToApprove",
    group: "approvals",
    route: "/app/approvals",
    href: "/app/approvals",
    permissions: ["financials:read"],
    sentence: (n, p) => `${n} expense ${noun(p, "claim", "claims")} ${are(p)} waiting for your approval`,
  },
  {
    key: "billsToApprove",
    group: "approvals",
    route: "/app/approvals",
    href: "/app/approvals?tab=bills",
    module: "bills",
    permissions: ["financials:read"],
    sentence: (n, p) => `${n} ${noun(p, "bill", "bills")} ${are(p)} waiting for your approval`,
  },
  {
    key: "batchesToApprove",
    group: "approvals",
    route: "/app/financials/payment-batches",
    href: "/app/financials/payment-batches",
    module: "bills",
    permissions: ["financials:read"],
    sentence: (n, p) => `${n} payment ${noun(p, "batch", "batches")} ${are(p)} waiting for your approval`,
  },
  {
    key: "transactionsToReview",
    group: "banking",
    route: "/app/financials/transactions",
    href: "/app/financials/transactions",
    permissions: ["financials:read"],
    sentence: (n, p) => `${n} bank ${noun(p, "transaction", "transactions")} to review`,
  },
  {
    key: "transactionsUncategorized",
    group: "banking",
    route: "/app/financials/transactions",
    href: "/app/financials/transactions?review=all&method=uncategorised",
    permissions: ["financials:read"],
    sentence: (n, p) => `${n} bank ${noun(p, "transaction has", "transactions have")} no category`,
  },
  {
    // Learned suggestions (shared/categorySuggestions.ts) waiting for Accept in the Category column.
    key: "suggestionsToAccept",
    group: "banking",
    route: "/app/financials/transactions",
    href: "/app/financials/transactions?review=all&method=uncategorised",
    permissions: ["financials:read"],
    sentence: (n, p) => `${n} suggested ${noun(p, "category", "categories")} to accept`,
  },
  {
    key: "receiptsUnmatched",
    group: "banking",
    route: "/app/financials/receipt-inbox",
    href: "/app/financials/receipt-inbox",
    permissions: ["financials:read"],
    sentence: (n, p) => `${n} ${noun(p, "receipt", "receipts")} not yet matched to a transaction`,
  },
  {
    key: "accountsUnreconciled",
    group: "banking",
    route: "/app/reconciliation",
    href: "/app/reconciliation",
    module: "reconciliation",
    permissions: ["financials:read"],
    sentence: (n, p) => `${n} bank ${noun(p, "account has", "accounts have")} months not reconciled`,
  },
  {
    key: "invoicesOverdue",
    group: "money_in",
    route: "/app/invoices",
    href: "/app/invoices?tab=overdue",
    permissions: ["financials:read"],
    sentence: (n, p) => `${n} ${noun(p, "invoice", "invoices")} overdue`,
  },
  {
    // Customers holding unused credit (shared/customerCredits.ts) while one of their invoices is overdue.
    key: "creditForOverdue",
    group: "money_in",
    route: "/app/invoices",
    href: "/app/invoices?tab=overdue",
    permissions: ["financials:read"],
    sentence: (n, p) => `${n} ${noun(p, "customer has", "customers have")} credit that could pay an overdue invoice`,
  },
  {
    key: "cardPaymentsToReview",
    group: "money_in",
    route: "/app/financials/online-payments",
    href: "/app/financials/online-payments",
    permissions: ["financials:read"],
    sentence: (n, p) => `${n} card ${noun(p, "payment needs", "payments need")} review`,
  },
  {
    key: "billsOverdue",
    group: "money_out",
    route: "/app/bills",
    href: "/app/bills?tab=overdue",
    module: "bills",
    permissions: ["financials:read"],
    sentence: (n, p) => `${n} ${noun(p, "bill", "bills")} overdue`,
  },
  {
    key: "billsDueSoon",
    group: "money_out",
    route: "/app/bills",
    href: "/app/bills?filter=due_soon",
    module: "bills",
    permissions: ["financials:read"],
    sentence: (n, p) => `${n} ${noun(p, "bill", "bills")} due in the next 7 days`,
  },
  {
    // Withdrawals the pre-authorized debit watch flagged (shared/padAgreements.ts).
    key: "debitsToCheck",
    group: "money_out",
    route: "/app/financials/pre-authorized-debits",
    href: "/app/financials/pre-authorized-debits",
    module: "bills",
    permissions: ["financials:read"],
    sentence: (n, p) => `${n} pre-authorized ${noun(p, "debit needs", "debits need")} checking`,
  },
  // The payroll lines say what the payroll home's to-do list says
  // (PayrollHomePanel): the same counts, from the same rules.
  {
    // Drafts this person may approve: the preparer waits for someone else.
    key: "payrollDrafts",
    group: "payroll",
    route: "/app/payroll/calculator",
    href: "/app/payroll/calculator?tab=records",
    module: "payroll",
    permissions: ["financials:read", "employees:read"],
    sentence: (n, p) => `${n} draft pay ${noun(p, "run is", "runs are")} waiting for your approval`,
  },
  {
    key: "payrollToPost",
    group: "payroll",
    route: "/app/payroll/calculator",
    href: "/app/payroll/calculator?tab=records",
    module: "payroll",
    permissions: ["financials:read", "employees:read"],
    sentence: (n, p) => `${n} approved pay ${noun(p, "run", "runs")} not finalized yet`,
  },
  {
    // Finished runs the pay runs list marks "Not posted" (payRunBooksState),
    // opened on the list filtered to them.
    key: "payrollNotInBooks",
    group: "payroll",
    route: "/app/payroll",
    href: "/app/payroll?tab=runs&filter=unposted",
    module: "payroll",
    permissions: ["financials:read", "employees:read"],
    sentence: (n, p) => `${n} finished pay ${noun(p, "run", "runs")} not posted to the books`,
  },
  {
    key: "payrollRemittancesDue",
    group: "payroll",
    route: "/app/payroll",
    href: "/app/payroll?tab=remittances",
    module: "payroll",
    permissions: ["financials:read", "employees:read"],
    sentence: (n, p) => `${n} payroll ${noun(p, "remittance", "remittances")} due within 7 days`,
  },
  {
    // TD1, address and bank detail changes sent from the employee pay page.
    // Only people who may open payroll records (employees:write) are counted.
    key: "employeeRequests",
    group: "payroll",
    route: "/app/employees",
    href: "/app/employees",
    module: "employees",
    permissions: ["financials:read", "employees:read", "employees:write"],
    sentence: (n, p) => `${n} ${noun(p, "request", "requests")} from employees waiting for review`,
  },
];

/** A count read with `take(cap + 1)`: the number shown and whether there are more. */
export function cappedCount(found: number, cap = NEEDS_YOU_CAP): NeedsYouCount {
  const count = Math.max(0, Math.floor(found));
  return count > cap ? { count: cap + 1, capped: true } : { count, capped: false };
}

/** "99+" above the cap, else the number. */
export function formatNeedsYouCount(value: Pick<NeedsYouCount, "count" | "capped">, cap = NEEDS_YOU_CAP): string {
  return value.capped || value.count > cap ? `${cap}+` : String(value.count);
}

export type NeedsYouAccess = {
  /** Whether the person holds a permission (usePermissions().can). */
  can: (permission: string) => boolean;
  /** Whether a workspace module is turned on (isModuleEnabled). */
  moduleEnabled: (module: string) => boolean;
};

export type VisibleNeedsYouLine = {
  line: NeedsYouLine;
  value: NeedsYouCount;
  /** The count as shown ("99+"). */
  label: string;
  text: string;
};

/** Whether the person may open the line's page. */
export function canOpenNeedsYouLine(line: NeedsYouLine, access: NeedsYouAccess): boolean {
  if (line.module && !access.moduleEnabled(line.module)) return false;
  return line.permissions.every((permission) => access.can(permission));
}

/**
 * The lines a person sees, in `NEEDS_YOU_LINES` order: a count above zero
 * and a page they may open. An empty result means everything is clear.
 */
export function visibleNeedsYouLines(counts: NeedsYouCounts | undefined, access: NeedsYouAccess, lines: readonly NeedsYouLine[] = NEEDS_YOU_LINES): VisibleNeedsYouLine[] {
  if (!counts) return [];
  const out: VisibleNeedsYouLine[] = [];
  for (const line of lines) {
    const value = counts[line.key];
    if (!value || value.count <= 0) continue;
    if (!canOpenNeedsYouLine(line, access)) continue;
    const label = formatNeedsYouCount(value);
    out.push({ line, value, label, text: line.sentence(label, value.capped || value.count !== 1) });
  }
  return out;
}

/** Adds `cents` in `currency` to a per-currency list (kept sorted by currency). */
export function addNeedsYouAmount(amounts: NeedsYouAmount[], currency: string | undefined, cents: number): NeedsYouAmount[] {
  const code = (currency || "CAD").toUpperCase();
  const existing = amounts.find((row) => row.currency === code);
  if (existing) existing.cents += cents;
  else amounts.push({ currency: code, cents });
  amounts.sort((a, b) => a.currency.localeCompare(b.currency));
  return amounts;
}

/** The date `days` after an ISO date (YYYY-MM-DD), in calendar days. */
export function addCalendarDays(iso: string, days: number): string {
  const [year, month, day] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(year, (month || 1) - 1, day || 1));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The last day of the month before the one holding `iso`. */
export function endOfPreviousMonth(iso: string): string {
  const [year, month] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(year, (month || 1) - 1, 1));
  date.setUTCDate(0);
  return date.toISOString().slice(0, 10);
}

export type ReconcileAccountInput = {
  accountId: string;
  /** Last statement end date reconciled (completed or auto-reconciled), if any. */
  reconciledThrough?: string | null;
  /** Whether the account has any bank lines after `reconciledThrough` up to the end of last month. */
  hasActivityToReconcile: boolean;
};

/**
 * Accounts with whole months not yet reconciled: activity exists after the
 * last reconciled statement and before this month began. The current month
 * is never counted (its statement does not exist yet).
 */
export function accountsBehindOnReconciliation(accounts: readonly ReconcileAccountInput[], today: string): string[] {
  const lastMonthEnd = endOfPreviousMonth(today);
  return accounts
    .filter((account) => account.hasActivityToReconcile && (!account.reconciledThrough || account.reconciledThrough < lastMonthEnd))
    .map((account) => account.accountId);
}
