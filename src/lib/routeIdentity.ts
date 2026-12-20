import { organizationVocabulary } from "./organizationVocabulary";
import { hasApplicablePrivacyLaw } from "../../shared/privacyRuleProfiles";
/**
 * Single source of truth for the icon, color, and group every nav route
 * belongs to. Both the sidebar (`Layout.tsx`) and the page-level headers
 * (`PageHeader`, `SettingsShell`) read from here, so a route's visual
 * identity is defined in exactly one place — no more sidebar/page drift.
 *
 * Color rule (Suggestion B): color = nav group identity. Every route in a
 * given group uses that group's tone, so the color tells you which area of
 * the app you're in. Add a new route by appending it to ROUTE_IDENTITY and
 * placing it in NAV_TREE (lib/navConfig.ts); you don't choose a color.
 *
 * If a route legitimately shouldn't follow its group's tone (rare), pass an
 * `iconColor` override to PageHeader/SettingsShell explicitly.
 */
import {
  AlertTriangle,
  Archive,
  Trash2,
  ArrowDownToLine,
  ArrowLeftRight,
  Repeat,
  BadgeDollarSign,
  Bell,
  BookKey,
  BookMarked,
  BookOpen,
  Bot,
  Briefcase,
  Coins,
  Contact,
  Building2,
  HandCoins,
  Calculator,
  Calendar,
  CalendarCheck,
  CalendarClock,
  ClipboardList,
  CreditCard,
  TrendingUp,
  Tags,
  Wallet,
  Database,
  Download,
  Eye,
  FileCheck,
  FileCheck2,
  ShieldAlert,
  FileCog,
  FileJson,
  Sparkles,
  FileText,
  ReceiptText,
  FolderOpen,
  Gavel,
  GitCompare,
  Globe,
  HandHeart,
  History,
  Inbox,
  Gauge,
  Info,
  KeyRound,
  Landmark,
  Layers,
  LayoutDashboard,
  Lightbulb,
  ListOrdered,
  ListTodo,
  Mail,
  MonitorPlay,
  Network,
  Newspaper,
  Package,
  Paperclip,
  PenLine,
  PiggyBank,
  Plug,
  Webhook,
  Receipt,
  Scale,
  ScanSearch,
  Scroll,
  Settings,
  Shield,
  ScrollText,
  FileChartColumn,
  NotebookPen,
  ListTree,
  BookLock,
  ShieldCheck,
  Sliders,
  Target,
  Timer,
  Umbrella,
  UserCheck,
  UserCog,
  Users,
  UsersRound,
  Vote,
  Workflow,
  Hourglass,
  Construction,
  FolderKanban,
  ListChecks,
  FileSignature,
  Zap,
  ClipboardCheck,
  FileSearch,
} from "lucide-react";
import type { ComponentType } from "react";
import type { ModuleKey } from "./modules";
import { organizationRuleScope } from "../../shared/entityRuleScope";
import { organizationKind, type LegalEntityLike } from "../../shared/organizationDomain";
import { normalizeOrganizationIdentity } from "../../shared/organization/normalize";
import type { LegalForm } from "../../shared/organization/types";

export type RouteGroup =
  | "workspace"
  | "people"
  | "work"
  | "meetings"
  | "records"
  | "compliance"
  | "finance"
  | "workflows"
  | "advanced"
  | "administration";

export type IconTone =
  | "blue"
  | "red"
  | "turquoise"
  | "gray"
  | "orange"
  | "purple"
  | "green"
  | "pink"
  | "yellow"
  | "slate";

/** Color-per-group palette. 1:1 so the tone uniquely identifies the area. */
export const GROUP_TONES: Record<RouteGroup, IconTone> = {
  workspace: "blue",
  people: "pink",
  work: "turquoise",
  meetings: "orange",
  records: "purple",
  compliance: "green",
  finance: "yellow",
  workflows: "gray",
  advanced: "slate",
  administration: "red",
};

/**
 * Tone name → CSS color value. The single mapping from our `IconTone` strings
 * to the actual `--{tone}-11` design-token variables. Any component that needs
 * to apply a route's color in a non-class-based way (e.g. setting a CSS
 * custom property inline) should call this so we never duplicate the mapping
 * in SCSS files.
 */
export const TONE_CSS_VAR: Record<IconTone, string> = {
  blue: "var(--blue-11)",
  red: "var(--red-11)",
  turquoise: "var(--turquoise-11)",
  gray: "var(--gray-11)",
  orange: "var(--orange-11)",
  purple: "var(--purple-11)",
  green: "var(--green-11)",
  pink: "var(--pink-11)",
  yellow: "var(--yellow-11)",
  slate: "var(--slate-11)",
};

/** Resolve a route group to the CSS variable expression for its tone. */
export function groupToneCssVar(group: RouteGroup): string {
  return TONE_CSS_VAR[GROUP_TONES[group]];
}

export type LucideIcon = ComponentType<{ size?: number | string }>;

/** Which entity kinds a route applies to. Omit = applies to all kinds. */
export type RouteEntityKind = "society" | "corporation";

export type RouteIdentity = {
  icon: LucideIcon;
  group: RouteGroup;
  /** Default label; sidebar may override via i18n. */
  label: string;
  /**
   * Per-entity-kind label override for routes whose default name reads wrong
   * for one kind (e.g. "Rights ledger" → "Membership classes" for societies).
   * Resolve via `routeLabelForEntityKind`.
   */
  labelByEntityKind?: Partial<Record<RouteEntityKind, string>>;
  /**
   * Label for workspaces whose home jurisdiction is not BC, for routes whose
   * default name cites BC law (e.g. "Privacy (PIPA)" → "Privacy"). Resolve via
   * `routeLabelForOrganization`.
   */
  labelOutsideBc?: string;
  /** Privacy titles resolve from activity facts, independently of incorporation. */
  privacyMode?: "policy" | "training";
  /** Label for a BC company, whose articles replace by-laws (BC Business Corporations Act). */
  labelForBcCompany?: string;
  /** Optional module gate; page is hidden when the module is disabled. */
  module?: ModuleKey;
  /**
   * Optional entity-kind gate. When set, the route is only shown for entities of
   * these kinds (e.g. ["corporation"] for share certificates / dividends, which
   * have no society analog). Omit for routes that apply to every entity.
   */
  entityKinds?: RouteEntityKind[];
  /** Recorded legal forms for shared records such as nonprofit member registers. */
  legalForms?: LegalForm[];
  /**
   * Optional permission gate for technical/admin-only surfaces (raw integration
   * config, automation internals) that a regular board member never needs to see.
   * Sidebar-only convenience, same as entityKinds/module — the server is the real
   * security boundary. Value is a permission string from convex/lib/permissions.ts.
   */
  permission?: string;
};

/** True when a route should be visible for an entity of the given kind. */
export function routeAllowedForEntityKind(
  identity: Pick<RouteIdentity, "entityKinds">,
  kind: RouteEntityKind | "organization" | null | undefined,
): boolean {
  if (!identity.entityKinds || identity.entityKinds.length === 0) return true;
  if (kind === "society" || kind === "corporation") return identity.entityKinds.includes(kind);
  return false;
}

/** Form-aware navigation only; handlers independently enforce authority and action eligibility. */
export function routeAllowedForOrganization(
  route: Pick<RouteIdentity, "entityKinds" | "legalForms">,
  organization: LegalEntityLike | null | undefined,
): boolean {
  if (!route.entityKinds?.length && !route.legalForms?.length) return true;
  if (!organization) return false;
  const identity = normalizeOrganizationIdentity(organization);
  if (identity.status === "conflict" || identity.legalForm === "unknown") return false;
  if (route.legalForms?.length) return route.legalForms.includes(identity.legalForm);
  const kind = identity.legalForm === "society" ? "society" : identity.legalForm === "business_corporation" ? "corporation" : "organization";
  return routeAllowedForEntityKind(route, kind);
}

/** Label for the given entity kind, falling back to the default label. */
export function routeLabelForEntityKind(
  identity: Pick<RouteIdentity, "label" | "labelByEntityKind">,
  kind: RouteEntityKind | "organization" | null | undefined,
): string {
  if (kind === "society" || kind === "corporation") {
    return identity.labelByEntityKind?.[kind] ?? identity.label;
  }
  return identity.label;
}

/**
 * Label for a loaded workspace: the per-kind label, except that routes naming
 * BC law use `labelOutsideBc` when the home jurisdiction is not BC. Before the
 * workspace loads, the default label is shown.
 */
export function routeLabelForOrganization(
  identity: Pick<RouteIdentity, "label" | "labelByEntityKind" | "labelOutsideBc" | "labelForBcCompany" | "privacyMode">,
  organization: LegalEntityLike | null | undefined,
): string {
  if (identity.privacyMode === "policy") return organizationVocabulary(organization).privacyLabel;
  if (identity.privacyMode === "training") return hasApplicablePrivacyLaw(organization, "bc_pipa") ? "PIPA training" : "Privacy training";
  if (!organization) return identity.label;
  const scope = organizationRuleScope(organization);
  if (identity.labelOutsideBc && !scope.isBcHome) return identity.labelOutsideBc;
  if (identity.labelForBcCompany && scope.isCorporation && scope.isBcHome) return identity.labelForBcCompany;
  return routeLabelForEntityKind(identity, organizationKind(organization));
}

/** Path → identity. Add new pages here. Keys are exact router paths. */
export const ROUTE_IDENTITY: Record<string, RouteIdentity> = {
  // ---- Workspace ----
  "/app": { icon: LayoutDashboard, group: "workspace", label: "Dashboard" },
  "/app/portfolio": { icon: Layers, group: "workspace", label: "Portfolio" },
  // A top-level section of its own (navConfig.ts), so it takes the workspace tone, like the dashboard.
  "/app/procurement-review": { icon: FileSearch, group: "workspace", label: "Procurement review", module: "procurementReview" },
  // The page itself is the entity-neutral "Organization profile".
  "/app/society": { icon: Building2, group: "workspace", label: "Organization", labelByEntityKind: { society: "Society", corporation: "Corporation" } },
  "/app/org-history": { icon: Newspaper, group: "workspace", label: "Org history" },
  "/app/timeline": { icon: Hourglass, group: "workspace", label: "Timeline" },

  // ---- People ----
  // Legal member records also serve nonprofit corporations. Statutory guidance
  // remains scoped by its Act; cooperatives retain their own ownership model.
  "/app/members": { icon: Users, group: "people", label: "Members", legalForms: ["society", "nonprofit_corporation", "cooperative", "unincorporated_association"] },
  "/app/directors": { icon: UserCog, group: "people", label: "Directors" },
  "/app/org-chart": { icon: Network, group: "people", label: "Org chart" },
  "/app/role-holders": { icon: UsersRound, group: "people", label: "Role holders" },
  "/app/point-in-time-register": { icon: History, group: "people", label: "Point-in-time register" },
  "/app/source-model-coverage": {icon:FileText,group:"compliance",label:"Source model coverage"},
  "/app/coverage": { icon: ScanSearch, group: "compliance", label: "Coverage & gaps" },
  "/app/people-history": {icon:Contact,group:"people",label:"People and source history"},
  "/app/people-directory": { icon: Contact, group: "people", label: "People directory" },
  "/app/committees": { icon: Network, group: "people", label: "Committees" },
  "/app/volunteers": { icon: HandHeart, group: "people", label: "Volunteers", module: "volunteers" },
  "/app/employees": { icon: Briefcase, group: "people", label: "Employees", module: "employees" },

  // ---- Work ----
  "/app/organization-setup": { icon: ListChecks, group: "work", label: "Setup" },
  "/app/goals": { icon: Target, group: "work", label: "Goals" },
  "/app/tasks": { icon: ListTodo, group: "work", label: "Tasks" },
  "/app/deadlines": { icon: CalendarClock, group: "work", label: "Deadlines" },
  "/app/commitments": { icon: ClipboardList, group: "work", label: "Commitments" },
  "/app/documents": { icon: FolderOpen, group: "work", label: "Documents" },
  "/app/document-catalog": { icon: FileText, group: "work", label: "Document catalog" },
  "/app/post-incorporation": { icon: ListChecks, group: "work", label: "Post-incorporation", entityKinds: ["corporation", "society"] },
  "/app/library": { icon: BookOpen, group: "work", label: "Library" },
  "/app/communications": { icon: Mail, group: "work", label: "Communications", module: "communications" },
  "/app/outbox": { icon: Inbox, group: "work", label: "Outbox" },

  // ---- Meetings & votes ----
  "/app/meetings/offline": { icon: Calendar, group: "meetings", label: "Offline preparation" },
  "/app/meetings": { icon: Calendar, group: "meetings", label: "Meetings" },
  "/app/meeting-templates": { icon: BookMarked, group: "meetings", label: "Meeting templates" },
  "/app/agendas": { icon: ListOrdered, group: "meetings", label: "Agendas" },
  "/app/motions": { icon: Gavel, group: "meetings", label: "Motions" },
  "/app/motions/site-evidence": { icon: ClipboardCheck, group: "meetings", label: "Site evidence" },
  "/app/motion-backlog": { icon: Layers, group: "meetings", label: "Motion backlog" },
  "/app/motion-library": { icon: BookOpen, group: "meetings", label: "Motion library" },
  "/app/minutes": { icon: FileText, group: "meetings", label: "Minutes" },
  "/app/meeting-evidence": { icon: Paperclip, group: "meetings", label: "Meeting evidence" },
  "/app/proposals": { icon: Lightbulb, group: "meetings", label: "Member proposals", module: "voting", entityKinds: ["society"] },
  "/app/elections": { icon: Vote, group: "meetings", label: "Elections", module: "voting" },
  "/app/written-resolutions": { icon: PenLine, group: "meetings", label: "Written resolutions", module: "voting" },
  "/app/proxies": { icon: UserCheck, group: "meetings", label: "Proxies", module: "voting" },

  // ---- Governance records ----
  "/app/conflicts": { icon: AlertTriangle, group: "records", label: "Conflicts of int." },
  "/app/attestations": { icon: ShieldCheck, group: "records", label: "Director attestations", module: "attestations" },
  "/app/auditors": { icon: Calculator, group: "records", label: "Auditors", module: "auditors" },
  "/app/court-orders": { icon: Gavel, group: "records", label: "Court orders", module: "courtOrders" },
  "/app/governance-registers": { icon: Scale, group: "records", label: "Governance registers" },
  // Deliberately NOT gated to corporations: this is the only surface that
  // manages rightsClasses, which societies depend on too — role holders link
  // to them via membershipClassId and votingPower derives voting weight from
  // them. Only the corporate-sounding *name* read wrong for societies, so the
  // label adapts per entity kind (matching the page's own title) instead of
  // hiding the register (see PR #55 review).
  "/app/rights-ledger": {
    icon: BookKey,
    group: "records",
    label: "Rights ledger",
    labelByEntityKind: { society: "Membership classes", corporation: "Share register" },
  },
  "/app/dividends": { icon: Coins, group: "records", label: "Dividends", entityKinds: ["corporation"] },
  "/app/significant-individuals": { icon: ShieldCheck, group: "records", label: "Significant individuals", entityKinds: ["corporation"] },
  "/app/business-records": { icon: Briefcase, group: "records", label: "Business records" },
  "/app/service-providers": { icon: Briefcase, group: "records", label: "Service providers" },
  "/app/research-library": { icon: BookOpen, group: "compliance", label: "Research library" },
  "/app/compliance-settings": { icon: CalendarClock, group: "records", label: "Compliance settings" },
  "/app/corporate-history": { icon: History, group: "records", label: "Corporate history" },
  "/app/annual-filings": { icon: CalendarCheck, group: "records", label: "Annual filings" },
  "/app/certificate-register": { icon: ScrollText, group: "records", label: "Certificate register", entityKinds: ["corporation"] },
  "/app/minute-book": { icon: BookOpen, group: "records", label: "Minute book" },
  "/app/bylaw-rules": { icon: BookMarked, group: "records", label: "Bylaw rules", labelByEntityKind: { corporation: "By-law rules" }, labelForBcCompany: "Governance rules" },
  "/app/bylaw-diff": { icon: GitCompare, group: "records", label: "Bylaw amendments", labelByEntityKind: { corporation: "By-law amendments" }, labelForBcCompany: "Articles alterations" },
  "/app/bylaws-history": { icon: Scroll, group: "records", label: "Bylaws history", labelByEntityKind: { corporation: "By-laws history" }, labelForBcCompany: "Articles history" },

  // ---- Compliance ----
  "/app/filings": { icon: FileCheck, group: "compliance", label: "Filings" },
  "/app/compliance-obligations": { icon: ClipboardList, group: "compliance", label: "Obligations" },
  "/app/filings/prefill": { icon: FileCog, group: "compliance", label: "Filing pre-fill", module: "filingPrefill" },
  "/app/annual-cycle": { icon: CalendarCheck, group: "compliance", label: "Annual cycle" },
  "/app/formation-maintenance": { icon: Construction, group: "compliance", label: "Formation & annual" },
  "/app/policies": { icon: FileText, group: "compliance", label: "Policies" },
  "/app/retention": { icon: Timer, group: "compliance", label: "Records retention", module: "recordsInspection" },
  "/app/records-archive": { icon: Archive, group: "compliance", label: "Records archive" },
  "/app/inspections": { icon: Eye, group: "compliance", label: "Records inspections", module: "recordsInspection" },
  // Privacy labels follow the privacy profile: BC PIPA is presumed for a BC-home
  // workspace until recorded facts displace it; neutral while loading.
  "/app/privacy": { icon: Shield, group: "compliance", label: "Privacy", privacyMode: "policy" },
  "/app/pipa-training": { icon: ShieldCheck, group: "compliance", label: "Privacy training", privacyMode: "training", module: "pipaTraining" },
  "/app/insurance": { icon: Umbrella, group: "compliance", label: "Insurance", module: "insurance" },
  "/app/access-custody": { icon: KeyRound, group: "compliance", label: "Access custody", module: "secrets" },
  "/app/transparency": { icon: Globe, group: "compliance", label: "Public transparency", module: "transparency" },

  // ---- Finance ----
  "/app/financials": { icon: PiggyBank, group: "finance", label: "Financials" },
  // Financials' own views, each at its own address so the sidebar shows where you are
  // (the older ?tab= links move to these).
  // The finance home's second view: the report for one period, as taken to the board (it replaced the Treasurer's report).
  "/app/financials/board-report": { icon: Landmark, group: "finance", label: "Board report" },
  "/app/financials/transactions": { icon: ArrowLeftRight, group: "finance", label: "Transactions" },
  "/app/financials/subscriptions": { icon: Repeat, group: "finance", label: "Subscriptions" },
  "/app/financials/imported": { icon: ArrowDownToLine, group: "finance", label: "Imported data" },
  "/app/financials/accounting": { icon: Calculator, group: "finance", label: "Accounting" },
  "/app/financials/planning": { icon: Gauge, group: "finance", label: "Cost planning" },
  "/app/financials/reports": { icon: FileChartColumn, group: "finance", label: "Financial reports" },
  "/app/financials/online-payments": { icon: CreditCard, group: "finance", label: "Online payments" },
  "/app/financials/payment-batches": { icon: Landmark, group: "finance", label: "Payment batches", module: "bills" },
  "/app/financials/cheques": { icon: FileCheck2, group: "finance", label: "Cheques", module: "bills" },
  "/app/financials/pre-authorized-debits": { icon: ShieldAlert, group: "finance", label: "Pre-authorized debits", module: "bills" },
  "/app/financials/recurring-schedules": { icon: CalendarCheck, group: "finance", label: "Recurring schedules" },
  "/app/financials/journal-entries": { icon: NotebookPen, group: "finance", label: "Journal entries" },
  "/app/financials/chart-of-accounts": { icon: ListTree, group: "finance", label: "Chart of accounts" },
  "/app/financials/sales-tax": { icon: BookLock, group: "finance", label: "Sales tax" },
  "/app/financials/books-settings": { icon: BookLock, group: "finance", label: "Books settings" },
  "/app/financials/budgets": { icon: PiggyBank, group: "finance", label: "Budgets" },
  "/app/financials/year-end-close": { icon: BookLock, group: "finance", label: "Year-end close" },
  "/app/financials/change-log": { icon: BookLock, group: "finance", label: "Change log" },
  "/app/financials/year-end": { icon: CalendarCheck, group: "finance", label: "Year-end reports" },
  "/app/approvals": { icon: ClipboardCheck, group: "finance", label: "Claims and approvals" },
  "/app/financials/accounts": { icon: Landmark, group: "finance", label: "Accounts" },
  // Receipts waiting to be matched to bank lines. /app/financials/receipts
  // redirects here; donation receipts are /app/receipts.
  "/app/financials/receipt-inbox": { icon: Inbox, group: "finance", label: "Receipt inbox" },
  "/app/spend-budgets": { icon: Gauge, group: "finance", label: "Spend budgets" },
  "/app/transaction-rules": { icon: Zap, group: "finance", label: "Transaction rules" },
  "/app/financials/tags": { icon: Tags, group: "finance", label: "Tags" },
  "/app/invoices": { icon: ReceiptText, group: "finance", label: "Invoices" },
  // The Invoices page's Customers section, at its own address.
  "/app/invoices/customers": { icon: Contact, group: "finance", label: "Customers" },
  "/app/bills": { icon: ReceiptText, group: "finance", label: "Bills", module: "bills" },
  "/app/bills/vendors": { icon: Building2, group: "finance", label: "Vendors", module: "bills" },
  "/app/payouts": { icon: HandCoins, group: "finance", label: "Payouts", module: "bills" },
  "/app/payroll": { icon: Wallet, group: "finance", label: "Payroll", module: "payroll" },
  "/app/payroll/calculator": { icon: Calculator, group: "finance", label: "Payroll calculator", module: "payroll" },
  "/app/corporate-cards": { icon: CreditCard, group: "finance", label: "Credit cards", module: "cards" },
  "/app/investments": { icon: TrendingUp, group: "finance", label: "Investments", module: "investments" },
  "/app/assets": { icon: Package, group: "finance", label: "Assets", module: "assets" },
  "/app/inventory": { icon: Package, group: "finance", label: "Inventory", module: "assets" },
  "/app/grants": { icon: BadgeDollarSign, group: "finance", label: "Grants", module: "grants" },
  "/app/agreements": { icon: FileSignature, group: "finance", label: "Agreements", module: "agreements" },
  "/app/agreements/review": { icon: GitCompare, group: "finance", label: "Contract review", module: "agreements" },
  "/app/reconciliation": { icon: Scale, group: "finance", label: "Reconciliation", module: "reconciliation" },
  // Contributions and receipt eligibility depend on registrations and each gift.
  "/app/receipts": { icon: Receipt, group: "finance", label: "Donation receipts", module: "donationReceipts" },
  "/app/membership": { icon: CreditCard, group: "finance", label: "Membership & billing", module: "membershipBilling", legalForms: ["society", "nonprofit_corporation", "cooperative", "unincorporated_association"] },

  // ---- Workflows (kept visible to everyone — plain-language automation a treasurer can use) ----
  "/app/workflows": { icon: Workflow, group: "workflows", label: "Workflows", module: "workflows" },
  "/app/workflow-runs": { icon: History, group: "workflows", label: "Workflow runs", module: "workflows" },
  "/app/calendar-sync": { icon: CalendarClock, group: "workflows", label: "Calendar sync", module: "workflows" },

  // ---- Advanced setup (technical/admin-only — raw integration & automation internals) ----
  "/app/integrations": { icon: Plug, group: "advanced", label: "Integrations", module: "workflows", permission: "settings:manage" },
  "/app/browser-connectors": { icon: MonitorPlay, group: "advanced", label: "Browser apps", module: "browserConnectors", permission: "settings:manage" },
  "/app/agent-tools": { icon: Bot, group: "advanced", label: "Agent tools" },
  "/app/ai-agents": { icon: Bot, group: "advanced", label: "AI agents", module: "aiAgents", permission: "settings:manage" },
  "/app/workflow-packages": { icon: FolderKanban, group: "advanced", label: "Workflow packages", module: "workflows", permission: "settings:manage" },
  "/app/template-engine": { icon: FileCog, group: "advanced", label: "Template engine", permission: "settings:manage" },
  "/app/paperless": { icon: Database, group: "advanced", label: "Paperless-ngx", module: "paperless", permission: "settings:manage" },

  // ---- Administration ----
  "/app/notifications": { icon: Bell, group: "administration", label: "Notifications" },
  "/app/users": { icon: UserCog, group: "administration", label: "Users & access" },
  "/app/custom-fields": { icon: Sliders, group: "administration", label: "Custom fields" },
  "/app/imports": { icon: FileJson, group: "administration", label: "Import sessions" },
  "/app/intake": { icon: Sparkles, group: "administration", label: "AI intake" },
  "/app/recycle-bin": { icon: Trash2, group: "administration", label: "Recycle Bin" },
  "/app/settings": { icon: Settings, group: "administration", label: "Settings" },
  "/app/settings/api-keys": { icon: KeyRound, group: "administration", label: "API keys" },
  "/app/webhooks": { icon: Webhook, group: "administration", label: "Webhooks" },
  "/app/audit": { icon: ShieldCheck, group: "administration", label: "Audit log" },
  "/app/exports": { icon: Download, group: "administration", label: "Data export" },
};

export type ResolvedRouteIdentity = RouteIdentity & { color: IconTone };

/**
 * Look up a route's identity. Returns null for unknown paths so callers can
 * decide whether to fall back to manually-supplied props or skip rendering.
 */
export function getRouteIdentity(path: string): ResolvedRouteIdentity | null {
  const id = ROUTE_IDENTITY[path];
  if (!id) return null;
  return { ...id, color: GROUP_TONES[id.group] };
}

/**
 * Resolve a pathname to its identity, falling back to the nearest registered
 * ancestor route. So `/app/meetings/abc123/edit` resolves to `/app/meetings`
 * — which means detail pages and sub-routes inherit their parent section's
 * icon and color without needing their own registry entry.
 */
export function resolveRouteIdentity(pathname: string): ResolvedRouteIdentity | null {
  const direct = getRouteIdentity(pathname);
  if (direct) return direct;
  const segments = pathname.split("/").filter(Boolean);
  while (segments.length > 0) {
    segments.pop();
    const candidate = "/" + segments.join("/");
    const ancestor = ROUTE_IDENTITY[candidate];
    if (ancestor) return { ...ancestor, color: GROUP_TONES[ancestor.group] };
  }
  return null;
}
