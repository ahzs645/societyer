import { usePermissions } from "../hooks/usePermissions";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useConvex, useQuery } from "convex/react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  LayoutDashboard,
  Building2,
  Users,
  UserCog,
  Calendar,
  CalendarCheck,
  FileText,
  FileJson,
  ClipboardList,
  FolderOpen,
  AlertTriangle,
  PiggyBank,
  Shield,
  Settings,
  Sparkles,
  UsersRound,
  Target,
  ListTodo,
  CalendarClock,
  Mail,
  HandHeart,
  BadgeDollarSign,
  Globe,
  Archive,
  BookOpen,
  Calculator,
  CreditCard,
  Download,
  Database,
  Eye,
  FileCog,
  FileCheck2,
  Gavel,
  PenLine,
  Receipt,
  ShieldCheck,
  UserCheck,
  Vote,
  Newspaper,
  KeyRound,
  Clock,
  Inbox,
  Workflow,
  Plug,
  Pin,
  FileSignature,
  NotebookPen,
} from "lucide-react";
import { looksLikeJournalNumber } from "../../shared/journalNumbers";
import { api } from "../lib/convexApi";
import { useSociety, useSocieties, setStoredSocietyId } from "../hooks/useSociety";
import { organizationLabel } from "../../shared/organizationDomain";
import { isModuleEnabled, type ModuleKey } from "../lib/modules";
import { useUIStore } from "../lib/store";
import { useRegisteredCommands } from "../lib/commands";
import { ASK_FILTER_COMMAND_PREFIX, getAskFilterTarget } from "../lib/nlFilter/bridge";
import { useStaticCommands } from "../lib/useStaticCommands";
import { CREATE_COMMAND_IDS, useCreateCommands } from "../lib/createCommands";
import { formatDate, formatDueDate } from "../lib/format";
import { useDialogFocus } from "../lib/useDialogFocus";
import { useKeyboardInsetTracking } from "../lib/useVisualViewportBottomInset";
import { ROUTE_IDENTITY, groupToneCssVar, resolveRouteIdentity, routeAllowedForOrganization, routeLabelForOrganization, type RouteGroup } from "../lib/routeIdentity";
import type { CSSProperties } from "react";
import { navParentForRoute, NAV_TREE_ROUTES } from "../lib/navTree";
import { canPinFavorite } from "../lib/favoriteProjection";
import { ROUTE_SHORTCUTS, type Shortcut } from "../lib/shortcutsRegistry";
import { ShortcutHint } from "./ShortcutHint";

type CommandCategory =
  | "Recent"
  | "Across entities"
  | "Entities"
  | "Navigation"
  | "Governance"
  | "Finance"
  | "Compliance"
  | "System"
  | "Actions"
  | "This table";

type CommandItem = {
  id: string;
  label: string;
  icon: any;
  category: CommandCategory;
  module?: ModuleKey;
  /** For navigation commands. */
  to?: string;
  /** For action commands; returns a Promise when work is async. */
  run?: () => void | Promise<void>;
  /** Optional keyboard hint shown as a <kbd>. */
  shortcut?: string;
  /** Registry shortcut (platform-aware keys), e.g. "G then D" for the dashboard. */
  shortcutKeys?: Shortcut;
  /** Sidebar section a nav result lives under ("Finance" for Reconciliation). */
  path?: string;
  /** Registry group — drives the per-row icon tint. */
  group?: RouteGroup;
  /** Extra search terms. Lets "logo" surface Settings, etc. */
  keywords?: string[];
  /** Right-hand context (record type, date) shown instead of "Navigate". */
  hint?: string;
};

/** How global-search hits are labelled in the palette (see shared/functions/firm.ts searchPortable). */
const SEARCH_KIND_PRESENTATION: Record<string, { label: string; icon: any }> = {
  deadline: { label: "Deadline", icon: CalendarClock },
  document: { label: "Document", icon: FileText },
  person: { label: "Person", icon: Users },
  member: { label: "Member", icon: UserCheck },
  meeting: { label: "Meeting", icon: Calendar },
  minutes: { label: "Minutes", icon: BookOpen },
  motion: { label: "Motion", icon: Gavel },
  task: { label: "Task", icon: ListTodo },
  committee: { label: "Committee", icon: UsersRound },
  grant: { label: "Grant", icon: BadgeDollarSign },
  policy: { label: "Policy", icon: Shield },
  insurance: { label: "Insurance", icon: Shield },
  filing: { label: "Filing", icon: FileCog },
  agreement: { label: "Agreement", icon: FileSignature },
};

/**
 * Map registry route groups to the palette's coarser categories. Several
 * registry groups collapse into one palette category (workspace/people/work
 * all become "Navigation"), so we don't end up with a 9-section dropdown.
 */
const GROUP_TO_CATEGORY: Record<RouteGroup, CommandCategory> = {
  workspace: "Navigation",
  people: "Navigation",
  work: "Navigation",
  meetings: "Governance",
  records: "Governance",
  finance: "Finance",
  compliance: "Compliance",
  workflows: "System",
  advanced: "System",
  administration: "System",
};

/**
 * Extra search terms keyed by route path. Lets the user reach a page by what
 * they want to *do* there ("logo" → Settings) rather than the page name. Kept
 * separate from `ROUTE_IDENTITY` so adding aliases doesn't churn the
 * sidebar/header registry.
 */
const ROUTE_KEYWORDS: Record<string, string[]> = {
  "/app/recycle-bin": ["deleted records", "restore", "trash", "recover", "undo"],
  "/app/settings": [
    "logo", "change logo", "organization logo", "letterhead",
    "branding", "theme", "dark mode", "appearance", "customize",
    "language", "locale", "translation",
    "modules", "feature flags", "preferences",
    "api keys", "api key",
    "notifications retention", "ai chat", "sidebar",
  ],
  "/app/users": ["roles", "permissions", "invite", "access", "team"],
  "/app/notifications": ["alerts", "inbox", "badges"],
  "/app/integrations": ["connections", "webhooks", "third party"],
  "/app/audit": ["log", "activity", "history"],
  "/app/exports": ["download", "backup", "csv"],
  "/app/society": ["organization", "org"],
  "/app/financials": ["money", "accounting", "budget", "needs you", "finance overview"],
  "/app/financials/transactions": ["bank lines", "bank transactions", "categorize", "review transactions", "uncategorized"],
  "/app/financials/subscriptions": ["recurring charges", "subscriptions"],
  "/app/financials/imported": ["finance imports", "imported statements", "wave", "statements to verify"],
  "/app/financials/receipt-inbox": ["receipts to match", "expense receipts", "scan receipt", "match receipts"],
  "/app/receipts": ["tax receipts", "donations", "official receipts", "charitable receipts"],
  "/app/financials/board-report": ["treasurer", "treasurer's report", "treasurer dashboard", "board report", "board meeting", "funding mix", "funding sources", "budget variance", "monthly report"],
  "/app/approvals": ["expense claims", "reimbursements", "approve bills", "approvals", "approval rules"],
  "/app/financials/cheques": ["cheque register", "cheque book", "write a cheque", "outstanding cheques", "void cheque", "stale cheques"],
  "/app/financials/pre-authorized-debits": ["pad", "pre-authorized debit", "preauthorized debit", "automatic withdrawals", "debit agreements", "debits to check"],
  "/app/invoices/customers": ["clients", "customer statements", "who owes"],
  "/app/reconciliation": ["bank reconciliation", "reconcile statement", "outstanding cheques"],
  "/app/financials/tags": ["tag groups", "program", "grant", "event", "dimensions", "class"],
  "/app/financials/reports": ["balance sheet", "profit and loss", "p&l", "statement of operations", "income statement", "cash flow", "general ledger", "monthly report", "budget vs actual", "fund statements", "restricted funds", "changes in net assets"],
  "/app/financials/budgets": ["budget", "monthly budget", "phasing", "program budget", "fund budget", "grant budget"],
  "/app/financials/journal-entries": ["journal", "journal entry", "adjusting entry", "ledger entries"],
  "/app/financials/chart-of-accounts": ["chart of accounts", "ledger accounts", "gl codes", "account codes"],
  "/app/financials/sales-tax": ["GST", "GST34", "PST", "FIN 400", "GST66", "rebate", "input tax credits"],
  "/app/financials/books-settings": ["close books", "lock date", "close date", "cash basis", "accrual basis", "books start date"],
  "/app/financials/year-end-close": ["closing entry", "accountant", "adjustments", "GIFI", "T1044", "T3010"],
  "/app/financials/change-log": ["audit trail", "books history", "who changed", "changes after close", "auditor export"],
  "/app/financials/year-end": ["year end", "annual report", "actuals", "budget", "gaming grant", "restricted funds", "financial statement"],
  "/app/members": ["people", "contacts", "roster"],
  // Sidebar shows this route as "Membership classes" (society) / "Share
  // register" (corporation) via labelByEntityKind; make all names searchable.
  "/app/rights-ledger": ["membership classes", "share register", "voting classes", "share classes"],
  "/app/meetings": ["agm", "sgm", "board meeting", "gathering"],
  "/app/procurement-review": ["bc bid", "bids", "tenders", "rfp", "procurement", "opportunities", "awards", "buyers", "suppliers", "market analysis", "analytics", "zoer"],
};

/**
 * Nav commands are derived from the same `ROUTE_IDENTITY` registry the sidebar
 * and PageHeader use, so the icon and label here always match what the user
 * sees in the sidebar — searching the visible sidebar label always finds the
 * matching nav entry.
 */
const NAV_ITEMS: CommandItem[] = Object.entries(ROUTE_IDENTITY).map(([path, identity]) => {
  const item: CommandItem = {
    id: `nav:${path}`,
    label: identity.label,
    icon: identity.icon,
    category: GROUP_TO_CATEGORY[identity.group],
    group: identity.group,
    to: path,
  };
  if (identity.module) item.module = identity.module;
  // Show where the page sits in the sidebar ("Finance › Reconciliation") and
  // let the section name find its pages.
  const parent = navParentForRoute(path);
  const keywords = [...(ROUTE_KEYWORDS[path] ?? []), ...(parent ? [parent.label] : [])];
  if (keywords.length) item.keywords = keywords;
  if (parent) item.path = parent.label;
  if (ROUTE_SHORTCUTS[path]) item.shortcutKeys = ROUTE_SHORTCUTS[path];
  return item;
});

const CATEGORY_ORDER: CommandCategory[] = [
  "Recent",
  "Entities",
  "Actions",
  "Navigation",
  "Governance",
  "Finance",
  "Compliance",
  "System",
];

const ASK_QUERY_SUFFIX = ":query";
/**
 * "Filter this table by checked out", "filter by overdue", "show me unpaid":
 * the Ask row already names the table, so the lead-in is dropped before the
 * text is parsed and echoed back.
 */
const ASK_LEAD_IN = /^(?:please\s+)?(?:filter|show(?:\s+me)?|find)\s+(?:(?:this|the)\s+(?:table|list|view)\s+)?(?:(?:by|for|where|with)\s+)?/i;
function stripAskLeadIn(text: string): string {
  const stripped = text.replace(ASK_LEAD_IN, "").trim();
  return stripped || text.trim();
}
/** Search hits carry raw status enums and ISO days; show them as people read them. */
function humanizeSearchHint(text: string): string {
  return text
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, (day) => formatDueDate(day))
    .replace(/\b([A-Z][a-z]+)([A-Z][a-z]+)\b/g, (_match, head: string, tail: string) => `${head} ${tail.toLowerCase()}`)
    .replace(/\bTodo\b/g, "To do");
}
const ENABLE_METADATA_COMMANDS = import.meta.env.VITE_ENABLE_METADATA_COMMANDS === "true";
const RECENTS_KEY = "societyer.kbar.recents";
const RECENTS_MAX = 5;

function readRecents(): string[] {
  try {
    const raw = localStorage.getItem(RECENTS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}

function pushRecent(id: string) {
  try {
    const next = [id, ...readRecents().filter((r) => r !== id)].slice(0, RECENTS_MAX);
    localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch {
    /* ignore quota */
  }
}

/**
 * Returns 1..99 when every character of `q` appears in order inside `text`
 * (typo-tolerant subsequence match). Higher score = tighter cluster + earlier
 * start. Returns null when the subsequence doesn't fit.
 */
function subsequenceScore(q: string, text: string): number | null {
  if (q.length === 0 || q.length > text.length) return null;
  let qi = 0;
  let first = -1;
  let last = -1;
  for (let ti = 0; ti < text.length && qi < q.length; ti++) {
    if (text[ti] === q[qi]) {
      if (first === -1) first = ti;
      last = ti;
      qi++;
    }
  }
  if (qi < q.length) return null;
  const density = q.length / (last - first + 1);
  const startPenalty = first / text.length;
  return Math.round(density * 80 * (1 - startPenalty * 0.3)) + 1;
}

/**
 * Score a candidate against the query. Returns null when nothing matches.
 *
 * Tiers (higher beats lower across the whole list, so e.g. a label-prefix
 * always wins over a keyword-substring):
 *   1000  exact label
 *    800  label starts with query
 *    600  a word in the label starts with query
 *    400  label contains query
 *    300  exact keyword
 *    200  keyword starts with query
 *    100  keyword contains query
 *   1..99 subsequence (typo-tolerant) against label or keywords
 */
function scoreMatch(q: string, label: string, keywords?: string[]): number | null {
  const l = label.toLowerCase();
  if (l === q) return 1000;
  if (l.startsWith(q)) return 800;
  if (l.split(/[\s\-_/]+/).some((w) => w && w.startsWith(q))) return 600;
  if (l.includes(q)) return 400;
  if (keywords?.length) {
    let best = 0;
    for (const raw of keywords) {
      const k = raw.toLowerCase();
      if (k === q) { best = Math.max(best, 300); continue; }
      if (k.startsWith(q)) { best = Math.max(best, 200); continue; }
      if (k.includes(q)) { best = Math.max(best, 100); }
    }
    if (best > 0) return best;
  }
  const labelSub = subsequenceScore(q, l);
  if (labelSub !== null) return labelSub;
  if (keywords?.length) {
    let best: number | null = null;
    for (const raw of keywords) {
      const s = subsequenceScore(q, raw.toLowerCase());
      if (s !== null && (best === null || s > best)) best = s;
    }
    if (best !== null) return best;
  }
  return null;
}

const COMMAND_ICONS: Record<string, any> = {
  LayoutDashboard,
  Building2,
  Users,
  UserCog,
  Calendar,
  CalendarCheck,
  FileText,
  FileJson,
  ClipboardList,
  FolderOpen,
  AlertTriangle,
  PiggyBank,
  Shield,
  Settings,
  Sparkles,
  UsersRound,
  Target,
  ListTodo,
  CalendarClock,
  Mail,
  HandHeart,
  BadgeDollarSign,
  Globe,
  Archive,
  BookOpen,
  Calculator,
  CreditCard,
  Download,
  Database,
  Eye,
  FileCog,
  FileCheck2,
  Gavel,
  PenLine,
  Receipt,
  ShieldCheck,
  UserCheck,
  Vote,
  Newspaper,
  KeyRound,
  Clock,
  Inbox,
  Workflow,
};

function commandFromMetadata(row: any, navigate: ReturnType<typeof useNavigate>): CommandItem | null {
  const payload = parseCommandPayload(row.payloadJson);
  const Icon = row.iconName ? COMMAND_ICONS[row.iconName] : undefined;
  const icon = Icon ?? Settings;
  const category = normalizeCommandCategory(row.category);
  const id = `metadata-command:${row._id}`;

  if (row.commandKey === "navigate") {
    const to = typeof payload.to === "string" ? payload.to : row.pagePath;
    if (!to) return null;
    return { id, label: row.label, icon, category, to };
  }

  if (row.commandKey === "open-url") {
    const href = typeof payload.href === "string" ? payload.href : "";
    if (!href) return null;
    return {
      id,
      label: row.label,
      icon,
      category,
      run: () => {
        window.open(href, "_blank", "noopener,noreferrer");
      },
    };
  }

  if (row.commandKey === "dispatch-event") {
    const eventName = typeof payload.eventName === "string" ? payload.eventName : "";
    if (!eventName) return null;
    return {
      id,
      label: row.label,
      icon,
      category,
      run: () => {
        window.dispatchEvent(new CustomEvent(eventName, { detail: payload.detail }));
      },
    };
  }

  if (row.pagePath) {
    return { id, label: row.label, icon, category, to: row.pagePath };
  }

  return null;
}

function parseCommandPayload(raw: unknown): Record<string, any> {
  if (!raw || typeof raw !== "string") return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function normalizeCommandCategory(value: unknown): CommandCategory {
  return CATEGORY_ORDER.includes(value as CommandCategory) ? (value as CommandCategory) : "Actions";
}

function MetadataCommandsLoader({
  societyId,
  pagePath,
  onLoad,
}: {
  societyId: string;
  pagePath: string;
  onLoad: (rows: any[]) => void;
}) {
  const convex = useConvex();

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        const rows = await convex.query(api.commandMenuItems.listForScope, {
          societyId,
          scopeType: "page",
          pagePath,
        });
        if (!cancelled) onLoad(Array.isArray(rows) ? rows : []);
      } catch {
        if (!cancelled) onLoad([]);
      }
    };

    load();
    return () => {
      cancelled = true;
    };
  }, [convex, onLoad, pagePath, societyId]);

  return null;
}

const PINNED_COMMAND_IDS_KEY = "societyer.sidebar.pinnedCommandIds";
const PINNED_ROUTES_KEY = "societyer.sidebar.pinnedRoutes";

function readStringArray(key: string): string[] {
  try {
    const stored = localStorage.getItem(key);
    if (!stored) return [];
    const parsed = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed.filter((value: unknown): value is string => typeof value === "string") : [];
  } catch {
    return [];
  }
}

function writeStringArray(key: string, value: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    // Sync the sidebar in the same tab — `storage` events only fire across tabs.
    window.dispatchEvent(new Event("kbar:pinned-changed"));
  } catch {
    /* ignore quota */
  }
}

export function CommandPalette({ initiallyOpen = false, initialQuery = "" }: {
  initiallyOpen?: boolean;
  /** Text typed into the loading placeholder before this chunk arrived. */
  initialQuery?: string;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const dialogRef = useDialogFocus<HTMLDivElement>(open, () => setOpen(false), ".kbar__input");
  // The result list fits the area above the on-screen keyboard.
  useKeyboardInsetTracking(open);
  const [q, setQ] = useState(initiallyOpen ? initialQuery : "");
  // Consumed by the first open only; later opens start empty.
  const pendingQueryRef = useRef(initiallyOpen ? initialQuery : "");
  const [active, setActive] = useState(0);
  const [recents, setRecents] = useState<string[]>(() => readRecents());
  const [metadataCommands, setMetadataCommands] = useState<any[]>([]);
  const [pinnedCommandIds, setPinnedCommandIds] = useState<string[]>(() => readStringArray(PINNED_COMMAND_IDS_KEY));
  const [pinnedRoutes, setPinnedRoutes] = useState<string[]>(() => readStringArray(PINNED_ROUTES_KEY));
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const listId = useId();
  const navigate = useNavigate();
  const location = useLocation();
  const society = useSociety();
  const { can } = usePermissions();
  const societies = useSocieties();
  const staticCommands = useStaticCommands();
  const searchTerm = q.trim();
  // Cross-entity search (records, meetings, minutes, people, ... across every
  // entity). Reactive: streams in as the user types; skipped under 2 chars.
  const crossEntityResults = useQuery(
    api.firm.search,
    open && can("society:read") && searchTerm.length >= 2 ? { query: searchTerm } : "skip",
  ) as Array<{ kind: string; id: string; title: string; subtitle?: string; societyId: string | null; societyName: string | null; to: string }> | undefined;
  // "JE-000123" (or "JE-123", "#123") goes straight to that journal entry.
  const journalHit = useQuery(
    api.accounting.findJournalEntryByNumber,
    open && society && can("financials:read") && looksLikeJournalNumber(searchTerm) ? { societyId: society._id, number: searchTerm } : "skip",
  ) as { entryId: string; entryNumber: string | null; date: string; memo: string } | null | undefined;

  const createCommands = useCreateCommands();
  const actions = useMemo<CommandItem[]>(
    () =>
      [...createCommands, ...staticCommands.filter((command) => !CREATE_COMMAND_IDS.has(command.id) && (!command.permission || can(command.permission)))].map((command: { id: string; label: string; icon: CommandItem["icon"]; module?: ModuleKey; keywords?: string[]; run: () => void | Promise<void> }) => ({
        id: command.id,
        label: command.label,
        icon: command.icon,
        category: "Actions" as const,
        ...(command.module ? { module: command.module } : {}),
        ...(command.keywords ? { keywords: command.keywords } : {}),
        run: command.run,
      })),
    [createCommands, staticCommands, can],
  );

  const pinnedCommandSet = useMemo(() => new Set(pinnedCommandIds), [pinnedCommandIds]);
  const pinnedRouteSet = useMemo(() => new Set(pinnedRoutes), [pinnedRoutes]);

  // Only stable pages and static commands have a durable sidebar resolver.
  // Record/search results and session-bound actions must not offer a false pin.
  const pinnableRoutes = useMemo(() => new Set(NAV_TREE_ROUTES), []);
  const pinnableCommands = useMemo(() => new Set(staticCommands.map((command) => command.id)), [staticCommands]);
  const canPinItem = (item: CommandItem): boolean =>
    !item.id.endsWith(ASK_QUERY_SUFFIX) && canPinFavorite(item, pinnableRoutes, pinnableCommands);

  const isItemPinned = (item: CommandItem): boolean => {
    if (item.to) return pinnedRouteSet.has(item.to);
    return pinnedCommandSet.has(item.id);
  };

  const togglePinned = (item: CommandItem) => {
    if (!canPinItem(item)) return;
    if (item.to) {
      setPinnedRoutes((prev) => {
        const next = prev.includes(item.to!) ? prev.filter((route) => route !== item.to) : [...prev, item.to!];
        writeStringArray(PINNED_ROUTES_KEY, next);
        return next;
      });
    } else {
      setPinnedCommandIds((prev) => {
        const next = prev.includes(item.id)
          ? prev.filter((id) => id !== item.id)
          : [...prev, item.id];
        writeStringArray(PINNED_COMMAND_IDS_KEY, next);
        return next;
      });
    }
  };

  // When pinning happens elsewhere (the sidebar's own context menu, another
  // tab, etc.), pull the new values back into our state so the menu label
  // and isPinned check stay accurate.
  useEffect(() => {
    const onPinChange = () => {
      setPinnedCommandIds(readStringArray(PINNED_COMMAND_IDS_KEY));
      setPinnedRoutes(readStringArray(PINNED_ROUTES_KEY));
    };
    window.addEventListener("kbar:pinned-changed", onPinChange);
    return () => window.removeEventListener("kbar:pinned-changed", onPinChange);
  }, []);

  // Layout effect, not a passive one: when the palette replaces its loading
  // stand-in, an Escape pressed before a passive effect ran would reach
  // neither of them and leave the palette open.
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
        return;
      }
      if (e.key === "Escape") {
        setOpen(false);
        return;
      }
      // `/` opens the palette without modifiers — GitHub/Linear/Slack convention.
      // Skip when the user is typing in any text-entry surface so they can still
      // type literal slashes in agenda items, meeting titles, etc.
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
        if (target?.isContentEditable) return;
        e.preventDefault();
        setOpen(true);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("kbar:open", onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("kbar:open", onOpen);
    };
  }, []);

  useEffect(() => {
    if (open) {
      setQ(pendingQueryRef.current);
      pendingQueryRef.current = "";
      setActive(0);
      setMetadataCommands([]);
      setRecents(readRecents());
    }
  }, [open]);

  const recentRecords = useUIStore((s) => s.recentRecords);
  const registeredCommands = useRegisteredCommands();

  const { flat, groups } = useMemo(() => {
    const dynamicActions: CommandItem[] = registeredCommands.map((a) => ({
      id: a.id,
      label: a.label,
      icon: a.icon,
      category: a.category ?? "Actions",
      run: a.run,
      shortcut: a.shortcut,
    }));
    const metadataActions: CommandItem[] = (metadataCommands ?? [])
      .map((row: any) => commandFromMetadata(row, navigate))
      .filter((item): item is CommandItem => Boolean(item));
    const enabledActions = actions.filter((item) => !item.module || isModuleEnabled(society, item.module));
    // Match the sidebar: hide routes gated to another entity kind (e.g. the
    // society member register for a corporation) and use the per-kind label.
    const navItems = NAV_ITEMS.flatMap((item) => {
      const identity = item.to ? ROUTE_IDENTITY[item.to] : undefined;
      if (!identity) return [item];
      if (!routeAllowedForOrganization(identity, society)) return [];
      const label = routeLabelForOrganization(identity, society as any);
      return [label === item.label ? item : { ...item, label, keywords: [...(item.keywords ?? []), item.label] }];
    });
    const all = [
      ...navItems.filter((item) => !item.module || isModuleEnabled(society, item.module)),
      ...enabledActions,
      ...metadataActions,
      ...dynamicActions,
    ];
    const recordItems: CommandItem[] = recentRecords.map((r) => ({
      id: `recent-record:${r.entityType}:${r.id}`,
      label: r.label,
      icon: Clock,
      category: "Recent" as const,
      to: r.to,
    }));
    // One jump-to row per entity (Corporify's "find any entity instantly").
    // Keyed by incorporation number too, so typing a number lands the company.
    // Search-only (not folded into `all`) so the idle palette isn't a wall of
    // entities; the current entity is dropped since switching to it is a no-op.
    const entityItems: CommandItem[] = (societies ?? [])
      .filter((s: any) => s._id !== society?._id)
      .map((s: any) => ({
        id: `entity:${s._id}`,
        label: organizationLabel(s) || s.name || "Untitled entity",
        icon: Building2,
        category: "Entities" as const,
        keywords: [s.incorporationNumber, s.name].filter((k): k is string => Boolean(k)),
        run: () => {
          setStoredSocietyId(s._id);
          navigate("/app");
        },
      }));
    const ql = q.trim().toLowerCase();
    const searchable = [...all, ...entityItems, ...recordItems];
    let matches: CommandItem[];
    if (ql) {
      const scored: Array<{ item: CommandItem; score: number; order: number }> = [];
      for (let i = 0; i < searchable.length; i++) {
        const item = searchable[i];
        const score = scoreMatch(ql, item.label, item.keywords);
        if (score !== null) scored.push({ item, score, order: i });
      }
      // Sort by score desc, then by original order so ties stay stable.
      scored.sort((a, b) => (b.score - a.score) || (a.order - b.order));
      matches = scored.map((s) => s.item);
    } else {
      matches = all;
    }

    // When idle (no query), promote the last-used items into a "Recent" group.
    const recentItems: CommandItem[] = [];
    if (!ql) {
      for (const rec of recordItems) recentItems.push(rec);
      for (const id of recents) {
        if (recentItems.some((i) => i.id === id)) continue;
        const found = all.find((item) => item.id === id);
        if (found) recentItems.push({ ...found, category: "Recent" });
      }
    }

    // Bucket the remaining matches by category, preserving NAV_ITEMS order.
    const buckets = new Map<CommandCategory, CommandItem[]>();
    for (const cat of CATEGORY_ORDER) buckets.set(cat, []);
    if (recentItems.length > 0) buckets.set("Recent", recentItems);
    for (const item of matches) {
      // Don't duplicate recent entries in their original category when idle.
      if (!ql && recents.includes(item.id)) continue;
      buckets.get(item.category)?.push(item);
    }
    if (ql && journalHit) {
      buckets.get("Finance")?.unshift({
        id: `journal-entry:${journalHit.entryId}`,
        label: `${journalHit.entryNumber ?? "Journal entry"} ${journalHit.memo}`.trim(),
        icon: NotebookPen,
        category: "Finance",
        hint: `Journal entry · ${formatDate(journalHit.date)}`,
        run: () => navigate(`/app/financials/journal-entries?entry=${encodeURIComponent(journalHit.entryId)}`),
      });
    }

    // Cross-entity search hits come pre-matched by the server, so they bypass
    // the local scoreMatch and lead the list as their own group while searching.
    const multipleOrganizations = (societies?.length ?? 0) > 1;
    const crossEntityItems: CommandItem[] = (crossEntityResults ?? [])
      .filter((r) => {
        // Hits in a disabled module stay hidden, like that module's navigation.
        const module = resolveRouteIdentity(r.to.split("?")[0])?.module;
        if (!module) return true;
        const owner = (societies ?? []).find((row: any) => String(row._id) === r.societyId) ?? society;
        return isModuleEnabled(owner, module);
      })
      .map((r) => {
        const kind = SEARCH_KIND_PRESENTATION[r.kind] ?? { label: "Record", icon: CalendarClock };
        return {
          id: `search:${r.kind}:${r.id}`,
          // The organization name only tells hits apart when there is more than one.
          label: r.societyName && multipleOrganizations ? `${r.title} · ${r.societyName}` : r.title,
          icon: kind.icon,
          category: "Across entities" as const,
          hint: humanizeSearchHint([kind.label, r.subtitle].filter(Boolean).join(" · ")),
          run: () => {
            if (r.societyId) setStoredSocietyId(r.societyId as any);
            navigate(r.to);
          },
        };
      });

    const flat: CommandItem[] = [];
    const groups: Array<{ category: CommandCategory; items: CommandItem[] }> = [];
    if (ql && crossEntityItems.length > 0) {
      groups.push({ category: "Across entities", items: crossEntityItems });
      flat.push(...crossEntityItems);
    }
    for (const cat of CATEGORY_ORDER) {
      const items = buckets.get(cat) ?? [];
      if (items.length === 0) continue;
      groups.push({ category: cat, items });
      flat.push(...items);
    }
    // "Filter <table> by: <typed text>" for each mounted RecordTable. It leads
    // the list when the text reads as a filter, and trails it otherwise.
    if (ql) {
      const askItems = registeredCommands
        .filter((command) => command.id.startsWith(ASK_FILTER_COMMAND_PREFIX))
        .flatMap((command) => {
          const target = getAskFilterTarget(command.id);
          if (!target) return [];
          const text = stripAskLeadIn(q);
          const status = target.preview(text);
          return [{
            item: {
              id: `${command.id}${ASK_QUERY_SUFFIX}`,
              label: `Filter ${target.label} by: ${text}`,
              icon: command.icon,
              category: "This table" as const,
              hint: status === "ok" ? "Apply filter" : "Preview filter",
              run: () => target.run(text),
            },
            understood: status === "ok" || status === "partial",
          }];
        });
      const lead = askItems.filter((entry) => entry.understood).map((entry) => entry.item);
      const trail = askItems.filter((entry) => !entry.understood).map((entry) => entry.item);
      if (lead.length) {
        groups.unshift({ category: "This table", items: lead });
        flat.unshift(...lead);
      }
      if (trail.length) {
        groups.push({ category: "This table", items: trail });
        flat.push(...trail);
      }
    }
    return { flat, groups };
  }, [q, society, societies, crossEntityResults, journalHit, actions, recents, recentRecords, registeredCommands, metadataCommands, navigate]);

  if (!open) return null;

  const run = async (item: CommandItem) => {
    pushRecent(item.id);
    if (item.run) {
      await item.run();
    } else if (item.to) {
      navigate(item.to);
    }
    setOpen(false);
  };

  const clampActive = (next: number) =>
    flat.length === 0 ? 0 : Math.max(0, Math.min(next, flat.length - 1));

  return (
    <div className="kbar-backdrop" onClick={() => setOpen(false)}>
      {ENABLE_METADATA_COMMANDS && can("settings:read") && society && (
        <MetadataCommandsLoader
          societyId={society._id}
          pagePath={location.pathname}
          onLoad={setMetadataCommands}
        />
      )}
      <div
        className="kbar"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={titleId} className="sr-only">Command palette</h2>
        <input
          ref={inputRef}
          className="kbar__input"
          placeholder="Type a command or search…"
          aria-label="Command palette search"
          role="combobox"
          aria-controls={listId}
          aria-expanded
          aria-activedescendant={flat[active] ? `${listId}-${active}` : undefined}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => clampActive(a + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => clampActive(a - 1));
            } else if (e.key === "Enter" && flat[active]) {
              e.preventDefault();
              run(flat[active]);
            }
          }}
        />
        <div className="kbar__list" id={listId} role="listbox" aria-label="Commands">
          {groups.length === 0 && (
            <div className="kbar__empty">No matches</div>
          )}
          {(() => {
            let runningIndex = 0;
            return groups.map((group) => (
              <div key={group.category} role="group" aria-label={group.category}>
                <div className="kbar__group-label">
                  {group.category === "Recent" ? (
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                      <Clock size={10} /> Recent
                    </span>
                  ) : (
                    group.category
                  )}
                </div>
                {group.items.map((item) => {
                  const idx = runningIndex++;
                  const Icon = item.icon;
                  // Pull the tone straight from the registry — no per-group CSS
                  // class to keep in sync. Action/Recent items leave it unset
                  // and fall back to the muted default in the SCSS.
                  const itemStyle: CSSProperties | undefined = item.group
                    ? ({ "--kbar-item-tone": groupToneCssVar(item.group) } as CSSProperties)
                    : undefined;
                  // Pinnable when the row is something the user can run —
                  // navigation entries, action entries, and Recent rows
                  // (which preserve the underlying `to`/`run`).
                  const canPin = canPinItem(item);
                  const pinned = canPin && isItemPinned(item);
                  return (
                    <div className="kbar__row" key={item.id}>
                      <button
                        type="button"
                        id={`${listId}-${idx}`}
                        role="option"
                        aria-selected={idx === active}
                        aria-label={item.path ? `${item.label}, in ${item.path}` : undefined}
                        className={`kbar__item${idx === active ? " is-active" : ""}`}
                        style={itemStyle}
                        onMouseEnter={() => setActive(idx)}
                        onClick={() => run(item)}
                      >
                        <Icon />
                        <span className="kbar__label">
                          {item.path && <span className="kbar__path">{item.path} › </span>}
                          {item.label}
                        </span>
                        {item.shortcut ? (
                          <span className="kbar__hint kbar__hint--keys">
                            <span className="kbar__kbd">{item.shortcut}</span>
                          </span>
                        ) : item.shortcutKeys ? (
                          <span className="kbar__hint kbar__hint--keys">
                            <ShortcutHint keys={item.shortcutKeys.keys} sequence={item.shortcutKeys.sequence} />
                          </span>
                        ) : (
                          <span className={`kbar__hint${item.hint ? "" : " kbar__hint--generic"}`}>{item.hint ?? (item.run ? "Action" : "Navigate")}</span>
                        )}
                      </button>
                      {canPin && (
                        <button
                          type="button"
                          tabIndex={-1}
                          className={`kbar__pin${pinned ? " is-pinned" : ""}`}
                          aria-label={pinned ? "Unpin from Favorites" : "Pin to Favorites"}
                          aria-pressed={pinned}
                          title={pinned ? "Unpin from Favorites" : "Pin to Favorites"}
                          onClick={(event) => {
                            event.stopPropagation();
                            togglePinned(item);
                          }}
                        >
                          <Pin />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            ));
          })()}
        </div>
        <div className="kbar__footer">
          <span><kbd>↑</kbd><kbd>↓</kbd> to navigate</span>
          <span><kbd>↵</kbd> to run</span>
          <span><kbd>esc</kbd> to close</span>
          <span style={{ marginLeft: "auto" }}><ShortcutHint id="inspector" /> inspector</span>
          <span><ShortcutHint id="help" /> shortcuts</span>
        </div>
      </div>
    </div>
  );
}
