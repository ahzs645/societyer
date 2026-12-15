/**
 * Navigation defaults. Kept in config (not hardcoded in Layout.tsx) so the
 * default pinned sidebar items can be tuned per-tenant without touching UI code.
 */
import {
  ArrowDownLeft,
  ArrowUpRight,
  BookMarked,
  BookOpen,
  Building2,
  CalendarCheck,
  Landmark,
  Wallet,
  LayoutGrid,
  Calendar,
  FileCheck,
  FolderOpen,
  ListTodo,
  Package,
  PiggyBank,
  Scale,
  Settings,
  Shield,
  Users,
  Vote,
  Workflow,
} from "lucide-react";
import type { ComponentType } from "react";

export const DEFAULT_PINNED_ROUTES: readonly string[] = [
  "/app",
  "/app/annual-cycle",
  "/app/compliance-obligations",
  "/app/tasks",
  // Finance's home, one click from the default "All" view (its sections sit at the foot of All records).
  // After the phone bottom bar's four, so that bar is unchanged.
  "/app/financials",
  "/app/deadlines",
  "/app/commitments",
  "/app/meetings",
  "/app/documents",
  "/app/assets",
  "/app/integrations",
  "/app/ai-agents",
  "/app/transparency",
];

type NavIcon = ComponentType<{ size?: number | string }>;

/** One child row of a nav parent: a route path, optionally relabelled inside the tree. */
export type NavChildConfig = string | {
  to: string;
  label?: string;
  end?: boolean;
  /**
   * Pages reached as tabs of this one (Subscriptions beside Transactions):
   * they get no row of their own, and this row stays highlighted on them.
   */
  also?: string[];
  /**
   * Address prefixes that are not pages of their own but belong to this row
   * (a fiscal year's page under Year-end reports, Wave records under
   * Imported data): the row stays highlighted there and detail pages' crumbs
   * lead back to it.
   */
  match?: string[];
};

/**
 * The sidebar's two-level structure. Top-level entries are either a single
 * route (`item`) or a parent that folds related pages under one row
 * (`parent`). Every route's icon, colour, label and module/permission/entity
 * gates still come from `ROUTE_IDENTITY`; this file only decides where a page
 * sits. Route paths never change here.
 */
export type NavTreeConfigEntry =
  | { kind: "item"; to: string; end?: boolean }
  | {
      kind: "parent";
      id: string;
      label: string;
      /** i18n key for the parent label; falls back to `label`. */
      i18nKey?: string;
      icon: NavIcon;
      children: NavChildConfig[];
      /** Expanded the first time the desktop sidebar renders. */
      defaultOpen?: boolean;
      /** Workspace area the section belongs to (default: governance). */
      area?: NavArea;
    };

/**
 * Workspace areas for the sidebar's area switcher. "Finance" holds the books
 * (financials, accounting, reconciliation, rules, approvals, invoices, bills,
 * grants, receipts and so on); "Governance" holds everything else. "All"
 * shows both and is the default, so nothing is hidden until someone chooses.
 * The names suit societies and corporations alike.
 */
export type NavArea = "governance" | "finance";
export type NavAreaChoice = NavArea | "all";

export const NAV_AREAS: ReadonlyArray<{
  id: NavAreaChoice;
  label: string;
  i18nKey: string;
  icon: NavIcon;
  /** Where the area's home link (and switching to it) goes. */
  home: string;
}> = [
  { id: "all", label: "All", i18nKey: "navArea.all", icon: LayoutGrid, home: "/app" },
  { id: "governance", label: "Governance", i18nKey: "navArea.governance", icon: Landmark, home: "/app" },
  { id: "finance", label: "Finance", i18nKey: "navArea.finance", icon: PiggyBank, home: "/app/financials" },
];

/**
 * Routes that may not exist in every build. The sidebar skips them quietly
 * instead of failing at load.
 */
export const OPTIONAL_NAV_ROUTES: ReadonlySet<string> = new Set<string>([]);

export const NAV_TREE: readonly NavTreeConfigEntry[] = [
  { kind: "item", to: "/app", end: true },
  { kind: "item", to: "/app/portfolio" },
  {
    kind: "parent",
    id: "organization",
    label: "Organization",
    i18nKey: "nav.organization",
    icon: Building2,
    children: ["/app/society", "/app/corporate-history", "/app/org-history", "/app/timeline"],
  },
  {
    kind: "parent",
    id: "people",
    label: "People",
    i18nKey: "nav.people",
    icon: Users,
    defaultOpen: true,
    children: [
      "/app/members",
      "/app/directors",
      "/app/role-holders",
      "/app/committees",
      "/app/people-directory",
      "/app/org-chart",
      "/app/point-in-time-register",
      "/app/people-history",
      "/app/volunteers",
      "/app/employees",
    ],
  },
  {
    kind: "parent",
    id: "work",
    label: "Work",
    i18nKey: "nav.work",
    icon: ListTodo,
    children: [
      "/app/organization-setup",
      "/app/tasks",
      "/app/goals",
      "/app/deadlines",
      "/app/commitments",
      "/app/post-incorporation",
      "/app/communications",
      "/app/outbox",
    ],
  },
  {
    kind: "parent",
    id: "documents",
    label: "Documents & records",
    i18nKey: "nav.documentsRecords",
    icon: FolderOpen,
    children: [
      "/app/documents",
      "/app/document-catalog",
      "/app/library",
      "/app/minute-book",
      "/app/records-archive",
    ],
  },
  {
    kind: "parent",
    id: "meetings",
    label: "Meetings",
    i18nKey: "nav.meetingsItem",
    icon: Calendar,
    children: [
      "/app/meetings",
      "/app/agendas",
      "/app/minutes",
      "/app/motions",
      "/app/meeting-templates",
      "/app/meeting-evidence",
    ],
  },
  {
    kind: "parent",
    id: "votes",
    label: "Votes & resolutions",
    i18nKey: "nav.votesResolutions",
    icon: Vote,
    children: ["/app/elections", "/app/written-resolutions", "/app/proxies", "/app/proposals"],
  },
  {
    kind: "parent",
    id: "records",
    label: "Governance records",
    i18nKey: "nav.records",
    icon: Scale,
    children: [
      "/app/governance-registers",
      "/app/rights-ledger",
      "/app/certificate-register",
      "/app/significant-individuals",
      "/app/conflicts",
      "/app/attestations",
      "/app/auditors",
      "/app/court-orders",
      "/app/service-providers",
    ],
  },
  {
    kind: "parent",
    id: "rules",
    label: "Governing rules",
    i18nKey: "nav.governingRules",
    icon: BookMarked,
    children: ["/app/bylaw-rules", "/app/bylaw-diff", "/app/bylaws-history"],
  },
  {
    kind: "parent",
    id: "compliance",
    label: "Compliance",
    i18nKey: "nav.compliance",
    icon: FileCheck,
    children: [
      "/app/compliance-obligations",
      "/app/annual-cycle",
      "/app/filings",
      "/app/annual-filings",
      "/app/filings/prefill",
      "/app/formation-maintenance",
      "/app/compliance-settings",
      "/app/coverage",
      "/app/research-library",
    ],
  },
  {
    kind: "parent",
    id: "policies",
    label: "Policies & privacy",
    i18nKey: "nav.policiesPrivacy",
    icon: Shield,
    children: [
      "/app/policies",
      "/app/privacy",
      "/app/pipa-training",
      "/app/retention",
      "/app/inspections",
      "/app/insurance",
      "/app/access-custody",
      "/app/transparency",
    ],
  },
  // Finance, in the order a treasurer works: what needs doing, money coming
  // in, money going out, the bank, the books, the year end and payroll. Each
  // section is a collapsible parent (its open state is remembered) tagged
  // with the Finance area. Every page keeps its own module, permission and
  // organization-kind gates from ROUTE_IDENTITY, so a row shows to exactly
  // the people who could open the page before. A finance page added later
  // without a place here joins the first section (FINANCE_PARENT_ID).
  // `scripts/check-finance-navigation.ts` checks the sections, their sizes
  // and that every finance route can be reached.
  {
    kind: "parent",
    id: "finance",
    label: "Finance",
    i18nKey: "nav.finance",
    icon: PiggyBank,
    area: "finance",
    defaultOpen: true,
    children: [
      // The finance home: the overview and, as its second view, the Board report (which replaced the Treasurer's report).
      { to: "/app/financials", label: "Overview", end: true, also: ["/app/financials/board-report"] },
    ],
  },
  {
    kind: "parent",
    id: "finance-money-in",
    label: "Money in",
    i18nKey: "nav.moneyIn",
    icon: ArrowDownLeft,
    area: "finance",
    children: [
      "/app/invoices",
      "/app/invoices/customers",
      "/app/financials/online-payments",
      "/app/receipts",
      // Grants (with their sources) and funding agreements: money the organization is given.
      "/app/grants",
      "/app/agreements",
      "/app/agreements/review",
      "/app/membership",
    ],
  },
  {
    kind: "parent",
    id: "finance-money-out",
    label: "Money out",
    i18nKey: "nav.moneyOut",
    icon: ArrowUpRight,
    area: "finance",
    children: [
      "/app/bills",
      // Pre-authorized debit agreements belong to vendors; their "Debits to check" view opens from Vendors and Needs you.
      { to: "/app/bills/vendors", also: ["/app/financials/pre-authorized-debits"] },
      "/app/approvals",
      // The cheque register opens from Payment batches (Money out holds at most eight rows).
      { to: "/app/financials/payment-batches", also: ["/app/financials/cheques"] },
      "/app/payouts",
      "/app/spend-budgets",
      "/app/financials/receipt-inbox",
      "/app/dividends",
    ],
  },
  {
    kind: "parent",
    id: "finance-banking",
    label: "Banking",
    i18nKey: "nav.banking",
    icon: Landmark,
    area: "finance",
    children: [
      // Subscriptions and tags are tabs beside Transactions and Rules (FinancialsNav).
      { to: "/app/financials/transactions", also: ["/app/financials/subscriptions"] },
      "/app/financials/accounts",
      "/app/corporate-cards",
      "/app/investments",
      "/app/reconciliation",
      { to: "/app/transaction-rules", also: ["/app/financials/tags"] },
      // Wave records and the old Finance imports address open from Imported data.
      { to: "/app/financials/imported", match: ["/app/financials/wave", "/app/finance-imports"] },
    ],
  },
  {
    kind: "parent",
    id: "finance-books",
    label: "Books",
    i18nKey: "nav.books",
    icon: BookOpen,
    area: "finance",
    children: [
      "/app/financials/reports",
      // Recurring journal, bill and accrual schedules sit beside journal entries (BooksNav).
      { to: "/app/financials/journal-entries", also: ["/app/financials/recurring-schedules"] },
      "/app/financials/chart-of-accounts",
      { to: "/app/financials/budgets", also: ["/app/financials/planning"] },
      "/app/financials/sales-tax",
      "/app/financials/accounting",
      "/app/financials/change-log",
      "/app/financials/books-settings",
    ],
  },
  {
    kind: "parent",
    id: "finance-year-end",
    label: "Year-end",
    i18nKey: "nav.yearEnd",
    icon: CalendarCheck,
    area: "finance",
    children: [
      "/app/financials/year-end-close",
      // A fiscal year's page (FY 2025-2026) opens from the year-end reports.
      { to: "/app/financials/year-end", match: ["/app/financials/fy"] },
    ],
  },
  {
    kind: "parent",
    id: "finance-payroll",
    label: "Payroll",
    i18nKey: "nav.payrollGroup",
    icon: Wallet,
    area: "finance",
    children: ["/app/payroll", "/app/payroll/calculator"],
  },
  {
    kind: "parent",
    id: "assets",
    label: "Assets",
    i18nKey: "nav.assetsGroup",
    icon: Package,
    children: ["/app/assets", "/app/inventory"],
  },
  // Its own section, not a Finance page: one row, and the page's tabs
  // (opportunities, awards, analytics) hold everything related.
  { kind: "item", to: "/app/procurement-review" },
  {
    kind: "parent",
    id: "automation",
    label: "Automation",
    i18nKey: "nav.automation",
    icon: Workflow,
    children: [
      "/app/workflows",
      "/app/workflow-runs",
      "/app/calendar-sync",
      "/app/integrations",
      "/app/browser-connectors",
      "/app/agent-tools",
      "/app/ai-agents",
      "/app/workflow-packages",
      "/app/template-engine",
      "/app/paperless",
    ],
  },
  {
    kind: "parent",
    id: "administration",
    label: "Administration",
    i18nKey: "nav.administration",
    icon: Settings,
    children: [
      "/app/settings",
      "/app/users",
      "/app/notifications",
      "/app/custom-fields",
      "/app/imports",
      "/app/intake",
      "/app/settings/api-keys",
      "/app/webhooks",
      "/app/audit",
      "/app/exports",
    ],
  },
];

/** The parent that collects any registered finance page not placed above. */
export const FINANCE_PARENT_ID = "finance";
