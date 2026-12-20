import { Trash2 } from "lucide-react";
import { isLocalDataRuntime } from "../lib/staticRuntime";
import { orderedFavoriteRoutes } from "../lib/favoriteProjection";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { createPortal } from "react-dom";
import {
  Building2,
  Users,
  UserCog,
  CalendarCheck,
  FileText,
  FileJson,
  ClipboardList,
  AlertTriangle,
  PiggyBank,
  Shield,
  Settings,
  Search,
  X,
  ChevronDown,
  ChevronUp,
  PanelLeftClose,
  PanelLeftOpen,
  UsersRound,
  Target,
  CalendarClock,
  HelpCircle,
  CreditCard,
  Bell,
  ShieldCheck,
  Eye,
  EyeOff,
  Archive,
  UserCheck,
  Calculator,
  Vote,
  Receipt,
  Gavel,
  PenLine,
  FileCog,
  GitCompare,
  BookOpen,
  Scale,
  Mail,
  Inbox,
  HandHeart,
  BadgeDollarSign,
  Globe,
  Download,
  Database,
  Menu,
  Newspaper,
  ArrowUp,
  ArrowDown,
  Pin,
  PinOff,
  ExternalLink,
  KeyRound,
  History,
  Sliders,
  MonitorPlay,
  Monitor,
  Moon,
  Sun,
  Bot,
  Plug,
  Plus,
  ArchiveRestore,
  Check,
  UserPlus,
  Layers,
  LayoutGrid,
  Keyboard,
} from "lucide-react";
import {
  ComponentType,
  DragEvent as ReactDragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  Suspense,
} from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { DemoBanner } from "./DemoBanner";
import { DeletedWorkspacesBanner, DeletedWorkspacesMenuSection } from "../features/workspaceDeletion/WorkspaceDeletion";
import { DraftMinutesPicker } from "./DraftMinutesPicker";
import { GlobalTaskCreate } from "@/features/tasks/GlobalTaskCreate";
import { GlobalAssetCreate } from "@/features/assets/GlobalAssetCreate";
import { GlobalMeetingCreate } from "@/features/meetings/components/GlobalMeetingCreate";
import { GlobalCommitmentCreate } from "@/features/commitments/GlobalCommitmentCreate";
import { ShortcutHelp } from "./ShortcutHelp";
import { NotificationBell } from "./NotificationBell";
import { openGlobalAiAssistant } from "../features/ai/aiAssistantEvents";
import { RecordingBar } from "../features/meetings/recorder/RecordingBar";
import { ErrorBoundary } from "./ErrorBoundary";
import { setStoredUserId } from "../hooks/useCurrentUser";
import { useSocietySelection } from "../hooks/useSociety";
import { usePermissions } from "../hooks/usePermissions";
import { useLocalWorkspaceReady } from "../hooks/useLocalWorkspaceReady";
import { focusAdjacentTo, getDialogFocusables, useDialogFocus } from "../lib/useDialogFocus";
import { useMediaQuery, useSheetDrag } from "../lib/useSheetDrag";
import { useKeyboardInsetTracking } from "../lib/useVisualViewportBottomInset";
import { backdropDismissProps } from "../lib/floatingLayer";
import { UserPicker } from "./UserPicker";
import { RouteAccessGate } from "./RouteAccessGate";
import { InterfaceModeProvider } from "../hooks/useInterfaceMode";
import { InterfaceModePicker } from "./InterfaceModePicker";
import { InspectorHost, InspectorProvider } from "./InspectorPanel";
import { MenuRow, MenuSectionLabel, Pill, TintedIconTile } from "./ui";
import { isModuleEnabled, type ModuleKey } from "../lib/modules";
import { interfaceRouteReadable } from "../../shared/interfaceRouteAccess";
import { usePaperlessConnected } from "../hooks/usePaperless";
import { getRouteIdentity, routeAllowedForOrganization, routeLabelForOrganization, type IconTone, type LucideIcon } from "../lib/routeIdentity";
import { useStaticCommands } from "../lib/useStaticCommands";
import { useTranslation } from "react-i18next";
import { isStaticDemoRuntime } from "../lib/staticRuntime";
import { useThemePreference } from "../hooks/useThemePreference";
import { useOperationsDeskVisibility } from "../hooks/useOperationsDeskVisibility";
import { useAiChatVisibility } from "../hooks/useAiChatVisibility";
import type { ThemePreference } from "../lib/theme";
import { applyResolvedTheme } from "../lib/theme";
import { mobileMediaQuery, mobileSidebarMediaQuery } from "../lib/breakpoints";
import { DEFAULT_PINNED_ROUTES } from "../lib/navConfig";
import { useUIStore, type PinnedView } from "../lib/store";
import { getDesktopBridge } from "../lib/desktopBridge";
import { createDesktopBackup } from "../lib/desktopBackup";
import { useToast } from "./Toast";

import {
  NotificationBellSafe,
  UserPickerSafe,
  THEME_OPTIONS,
  SidebarThemeToggle,
  CommandPaletteSafe,
  GlobalAiAssistantSafe,
  WorkbenchPageLoader,
  OfflineBellFallback,
  navItem,
  NAV_TREE_ENTRIES,
  ALL_NAV_ITEMS,
  ALL_NAV_ITEM_ROUTES,
  isNavItemActive,
  normalizePinnedRoutes,
  readStoredPinnedRoutes,
  getPinnedNav,
  filterNavTree,
  getInitialOpenParents,
  readStoredSidebarMode,
  writeStoredSidebarMode,
  writeStoredOpenParents,
  COLLAPSE_KEY,
  SPOTLIGHT_COLLAPSED_KEY,
  PINNED_ROUTES_KEY,
  PINNED_COMMAND_IDS_KEY,
  PINNED_FAVORITES_ORDER_KEY,
  favoriteRefKey,
  readStoredPinnedCommandIds,
  readStoredFavoritesOrder,
  SIDEBAR_MENU_WIDTH,
  SIDEBAR_MENU_HEIGHT,
  NAV_ITEM_LABEL_KEYS,
  getSidebarMenuPosition,
  renderNavItem,
  getCount,
  NavCountLoadingPill,
  NavCountPill,
} from "./Layout.internal";
import type {
  NavItem,
  VisibleNavEntry,
  VisibleNavParent,
  SidebarMode,
  FavoriteRef,
  SidebarContextMenu,
} from "./Layout.internal";
import {
  SidebarAreaSwitcher,
  SidebarNavTree,
  SidebarRail,
  SidebarRailAreaButton,
  filterEntriesForArea,
  SidebarThemeCycleButton,
  handleSidebarNavKeyDown,
  type RailFavorite,
} from "./SidebarNav";
import { SetupPill } from "./SetupPill";
import { SetupReturnBanner } from "./SetupReturnBanner";
import { GroupBySpotlight } from "./GroupBySpotlight";
import { Tooltip } from "./Tooltip";
import { HiddenAmountsIndicator, HideAmountsToggle } from "./HideAmountsToggle";
import { ShortcutHint } from "./ShortcutHint";
import { openShortcutHelp } from "./ShortcutHelp";
import { navParentForPath, navRouteForPath } from "../lib/navTree";
import { useGoToShortcuts } from "../hooks/useGoToShortcuts";
import { useAnchorReveal } from "../hooks/useAnchorReveal";
import { useNavAreaShell, useSwitchNavArea } from "../hooks/useNavArea";
import { todayDateOnly } from "../../shared/dateOnly";
import { BottomNavIndicator } from "./BottomNavIndicator";
import { PendingInvitations } from "./PendingInvitations";
import { useAuth } from "../auth/AuthProvider";
import { useOpenWorkspace } from "../auth/useOpenWorkspace";
import { LOCK_REASON_LABEL } from "../auth/WorkspaceList";
import { WorkspaceLogo } from "./WorkspaceLogo";
import { useWorkspaceBrandTheme } from "../hooks/useWorkspaceBrandTheme";
import { useWorkspaceFavicon } from "../hooks/useWorkspaceFavicon";

// Accept an unaccented search for a translated name (e.g. "reunions").
function navSearchText(value: string) {
  return value.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

export function Layout() {
  const auth = useAuth();
  const { society, societies } = useSocietySelection();
  useWorkspaceBrandTheme(society);
  useWorkspaceFavicon(society?.workspaceBrand?.id);
  const { t } = useTranslation();
  const loc = useLocation();
  const navigate = useNavigate();
  const toast = useToast();
  // Switching opens in place, or hands the session to the workspace's own
  // domain (convex mode, mapped origins only; see workspaceOpenRoute).
  const { open: openWorkspace, error: openWorkspaceError } = useOpenWorkspace();
  useEffect(() => {
    if (openWorkspaceError) toast.error(openWorkspaceError);
  }, [openWorkspaceError, toast]);
  const [isMobileNav, setIsMobileNav] = useState(() =>
    window.matchMedia(mobileSidebarMediaQuery).matches,
  );
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  // Phones (<= 768px): "More" is a bottom sheet rather than the tablet's
  // left drawer. It opens at ~85% of the screen and drags up to full height.
  const isPhone = useMediaQuery(mobileMediaQuery);
  const [navSheetExpanded, setNavSheetExpanded] = useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  // Mobile "More" drawer: favorites management is behind an explicit Edit mode
  // (declutters rows), and the 90+-item nav catalog gets a local filter.
  const [favoritesEditing, setFavoritesEditing] = useState(false);
  const [navFilter, setNavFilter] = useState("");
  const navFilterRef = useRef<HTMLInputElement>(null);
  // Tracks a touch on the mobile drawer so a decisive left-swipe can dismiss it.
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);
  // Desktop sidebar: full tree, a 56px icon rail, or hidden (focus mode).
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>(readStoredSidebarMode);
  // Where "show sidebar" returns to after focus mode.
  const lastVisibleModeRef = useRef<Exclude<SidebarMode, "hidden">>(
    sidebarMode === "rail" ? "rail" : "expanded",
  );
  const [spotlightCollapsed, setSpotlightCollapsed] = useState(
    () => !isStaticDemoRuntime() && localStorage.getItem(SPOTLIGHT_COLLAPSED_KEY) === "1",
  );
  const [pinnedRoutes, setPinnedRoutes] = useState(readStoredPinnedRoutes);
  const [pinnedCommandIds, setPinnedCommandIds] = useState(readStoredPinnedCommandIds);
  // Unified favorites order — single source of truth for sidebar ordering.
  // Lazy-initialized from the existing kind arrays the first time the user
  // loads after this feature ships (migration). Subsequent edits write here
  // directly; the kind arrays remain in sync for the existing isPinned
  // checks scattered through the codebase.
  const [favoritesOrder, setFavoritesOrder] = useState<FavoriteRef[]>(() => {
    const stored = readStoredFavoritesOrder();
    if (stored) return stored;
    return readStoredPinnedRoutes()
      .map<FavoriteRef>((id) => ({ kind: "route", id }))
      .concat(readStoredPinnedCommandIds().map<FavoriteRef>((id) => ({ kind: "command", id })));
    // Views aren't included in the initial migration because they live in
    // zustand and need to be appended once that store is read in render.
  });
  // Expanded L1 parents. Desktop remembers the user's choice; the phone
  // drawer starts collapsed so the catalog reads as a short list of sections.
  // Either way the current page's parent is open.
  const [openParents, setOpenParents] = useState<Record<string, boolean>>(() =>
    getInitialOpenParents(window.location.pathname, isMobileNav),
  );
  const railFlyoutRef = useRef<((id: string, focusFirst: boolean) => void) | null>(null);
  useGoToShortcuts();
  // `#id` links and deep links open the fold hiding their target.
  useAnchorReveal();
  const { area: navArea, labels: navAreaLabels } = useNavAreaShell();
  const switchNavArea = useSwitchNavArea();
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [workspaceAnchor, setWorkspaceAnchor] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);
  // Free-text filter for the entity switcher — shown once the list is long
  // enough to be worth narrowing (Corporify's "find any entity instantly").
  const [workspaceFilter, setWorkspaceFilter] = useState("");
  const [navContextMenu, setNavContextMenu] = useState<SidebarContextMenu | null>(null);
  const { hidden: operationsDeskHidden, setHidden: setOperationsDeskHidden } =
    useOperationsDeskVisibility();
  const { hidden: aiChatHidden } = useAiChatVisibility();
  const [operationsDeskMenu, setOperationsDeskMenu] = useState<
    { top: number; left: number } | null
  >(null);
  // Open on phones/tablets, the drawer is a modal dialog: focus moves in,
  // Tab stays inside, Escape closes, and focus goes back to the More tab.
  const sidebarRef = useDialogFocus<HTMLElement>(isMobileNav && mobileSidebarOpen, () => setMobileSidebarOpen(false));
  const brandNameId = useId();
  const mainRef = useRef<HTMLDivElement | null>(null);
  const topbarRef = useRef<HTMLElement | null>(null);
  const workbenchContentRef = useRef<HTMLDivElement | null>(null);
  const workspaceButtonRef = useRef<HTMLButtonElement | null>(null);
  const workspaceTriggerRef = useRef<HTMLButtonElement | null>(null);
  const workspaceMenuRef = useRef<HTMLDivElement | null>(null);
  const navContextMenuRef = useRef<HTMLDivElement | null>(null);
  const operationsDeskMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge) return;
    const cleanupTheme = bridge.onNativeThemeChanged((state) => {
      const preference = localStorage.getItem("societyer:theme");
      if (preference && preference !== "system") return;
      applyResolvedTheme(state.shouldUseDarkColors ? "dark" : "light");
    });
    const cleanupMenu = bridge.onMenuAction((action) => {
      if (action === "create-backup") {
        void createDesktopBackup()
          .then((result) => {
            toast.success("Backup created", {
              description: result.path,
              action: {
                label: "Open",
                onClick: () => {
                  void bridge.openBackupFolder(result.path);
                },
              },
            });
          })
          .catch((error) => {
            toast.error("Backup failed", error instanceof Error ? error.message : undefined);
          });
      } else if (action === "open-settings") {
        navigate("/app/settings");
      } else if (action === "open-workspace") {
        void bridge.openWorkspaceFolder().catch((error) => {
          toast.error("Could not open workspace", error instanceof Error ? error.message : undefined);
        });
      } else if (action === "open-logs") {
        void bridge.openLogFolder().catch((error) => {
          toast.error("Could not open logs", error instanceof Error ? error.message : undefined);
        });
      } else if (action === "check-services") {
        void bridge
          .listServiceStatuses()
          .then((services) => {
            const available = services.filter((service) => service.ok).length;
            toast.info("Service check complete", `${available}/${services.length} optional services available.`);
          })
          .catch((error) => {
            toast.error("Service check failed", error instanceof Error ? error.message : undefined);
          });
      } else if (action === "check-for-updates") {
        void bridge
          .checkForUpdate()
          .then((state) => {
            if (state.status === "available") toast.success("Update available", state.availableVersion);
            else if (state.status === "error") toast.error("Update check failed", state.error);
            else toast.info("Update status checked", state.reason);
          })
          .catch((error) => {
            toast.error("Update check failed", error instanceof Error ? error.message : undefined);
          });
      } else if (action === "export-workspace") {
        import("../lib/localWorkspaceExport")
          .then(async ({ downloadLocalWorkspaceSnapshot }) => {
            await downloadLocalWorkspaceSnapshot(`societyer-workspace-${todayDateOnly()}.json`);
            toast.success("Workspace export started");
          })
          .catch((error) => {
            toast.error("Workspace export failed", error instanceof Error ? error.message : undefined);
        });
      }
    });
    const logError = (message: string, details: Record<string, unknown>) => {
      void bridge.logRendererEvent({ level: "error", message, details }).catch(() => {});
    };
    const handleError = (event: ErrorEvent) => {
      logError("renderer window error", {
        message: event.message,
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno,
        stack: event.error instanceof Error ? event.error.stack : undefined,
      });
    };
    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      logError("renderer unhandled rejection", {
        message: reason instanceof Error ? reason.message : String(reason),
        stack: reason instanceof Error ? reason.stack : undefined,
      });
    };
    window.addEventListener("error", handleError);
    window.addEventListener("unhandledrejection", handleUnhandledRejection);
    return () => {
      cleanupTheme();
      cleanupMenu();
      window.removeEventListener("error", handleError);
      window.removeEventListener("unhandledrejection", handleUnhandledRejection);
    };
  }, [navigate, toast]);

  useEffect(() => {
    writeStoredSidebarMode(sidebarMode);
    if (sidebarMode !== "hidden") lastVisibleModeRef.current = sidebarMode;
  }, [sidebarMode]);

  // Keep the current page's parent open as the user navigates. We only
  // force-open — never auto-close — so user-collapsed parents stay that way.
  useEffect(() => {
    const activeParent = navParentForPath(loc.pathname);
    if (!activeParent) return;
    setOpenParents((prev) => (prev[activeParent.id] ? prev : { ...prev, [activeParent.id]: true }));
  }, [loc.pathname]);

  useEffect(() => {
    if (isStaticDemoRuntime()) return;
    localStorage.setItem(SPOTLIGHT_COLLAPSED_KEY, spotlightCollapsed ? "1" : "0");
  }, [spotlightCollapsed]);

  // Persist + notify only on actual changes. The deduplicating check breaks
  // the ping-pong between sidebar and palette: when the palette writes a new
  // value and dispatches the sync event, the sidebar listener echoes the value
  // into state, which would otherwise re-fire this effect, write the same
  // value again, and dispatch another event — a loop.
  useEffect(() => {
    if (isStaticDemoRuntime()) return;
    const serialized = JSON.stringify(pinnedRoutes);
    if (localStorage.getItem(PINNED_ROUTES_KEY) === serialized) return;
    localStorage.setItem(PINNED_ROUTES_KEY, serialized);
    window.dispatchEvent(new Event("kbar:pinned-changed"));
  }, [pinnedRoutes]);

  useEffect(() => {
    if (isStaticDemoRuntime()) return;
    const serialized = JSON.stringify(pinnedCommandIds);
    if (localStorage.getItem(PINNED_COMMAND_IDS_KEY) === serialized) return;
    localStorage.setItem(PINNED_COMMAND_IDS_KEY, serialized);
    window.dispatchEvent(new Event("kbar:pinned-changed"));
  }, [pinnedCommandIds]);

  useEffect(() => {
    if (isStaticDemoRuntime()) return;
    const serialized = JSON.stringify(favoritesOrder);
    if (localStorage.getItem(PINNED_FAVORITES_ORDER_KEY) === serialized) return;
    localStorage.setItem(PINNED_FAVORITES_ORDER_KEY, serialized);
  }, [favoritesOrder]);

  // Reconcile the unified order whenever any kind store changes. Add new
  // pins (e.g. ones created elsewhere), drop unpins, leave existing order
  // intact. Views are appended on first appearance and removed when they
  // disappear from the zustand store.
  const pinnedViews = useUIStore((s) => s.pinnedViews);
  const unpinView = useUIStore((s) => s.unpinView);
  useEffect(() => {
    setFavoritesOrder((prev) => {
      const seen = new Set(prev.map(favoriteRefKey));
      const filtered = prev.filter((ref) => {
        if (ref.kind === "route") return pinnedRoutes.includes(ref.id);
        if (ref.kind === "command") return pinnedCommandIds.includes(ref.id);
        return pinnedViews.some((v) => v.viewsKey === ref.viewsKey && v.viewId === ref.viewId);
      });
      const additions: FavoriteRef[] = [];
      for (const id of pinnedRoutes) {
        const ref: FavoriteRef = { kind: "route", id };
        if (!seen.has(favoriteRefKey(ref))) additions.push(ref);
      }
      for (const id of pinnedCommandIds) {
        const ref: FavoriteRef = { kind: "command", id };
        if (!seen.has(favoriteRefKey(ref))) additions.push(ref);
      }
      for (const view of pinnedViews) {
        const ref: FavoriteRef = { kind: "view", viewsKey: view.viewsKey, viewId: view.viewId };
        if (!seen.has(favoriteRefKey(ref))) additions.push(ref);
      }
      if (filtered.length === prev.length && additions.length === 0) return prev;
      return [...filtered, ...additions];
    });
  }, [pinnedRoutes, pinnedCommandIds, pinnedViews]);

  // Cross-component sync: if the palette pins/unpins from its own context
  // menu, the new localStorage value triggers a `storage` event in other tabs
  // but NOT in the same tab. We listen for our own custom event so the sidebar
  // reacts immediately. Both routes and commands can be pinned from the palette
  // now, so we re-read both stores on the same event.
  useEffect(() => {
    const onPinChange = () => {
      setPinnedCommandIds(readStoredPinnedCommandIds());
      setPinnedRoutes(readStoredPinnedRoutes());
    };
    window.addEventListener("kbar:pinned-changed", onPinChange);
    return () => window.removeEventListener("kbar:pinned-changed", onPinChange);
  }, []);

  useEffect(() => {
    const media = window.matchMedia(mobileSidebarMediaQuery);
    const onChange = (event: MediaQueryListEvent) => setIsMobileNav(event.matches);
    setIsMobileNav(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Shift turns "\\" into "|" on most layouts; the physical key is the same.
      const isBackslash = e.key === "\\" || e.key === "|" || e.code === "Backslash";
      if ((e.metaKey || e.ctrlKey) && isBackslash) {
        e.preventDefault();
        if (isMobileNav) {
          setMobileSidebarOpen((v) => !v);
        } else if (e.shiftKey) {
          // Focus mode: hide the sidebar entirely, or bring it back as it was.
          setSidebarMode((mode) => (mode === "hidden" ? lastVisibleModeRef.current : "hidden"));
        } else {
          setSidebarMode((mode) => (mode === "expanded" ? "rail" : "expanded"));
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isMobileNav]);

  useEffect(() => {
    // Selecting a match also finishes the search when it is the current page.
    setNavFilter("");
    if (isMobileNav) setMobileSidebarOpen(false);
  }, [isMobileNav, loc.key]);

  // Closing the drawer resets its transient UI (edit mode, nav filter) so it
  // reopens in the clean browse state.
  useEffect(() => {
    if (!mobileSidebarOpen) {
      setFavoritesEditing(false);
      setNavFilter("");
      setNavSheetExpanded(false);
    }
  }, [mobileSidebarOpen]);

  // The page behind the open drawer/sheet leaves the tab order and the AT
  // tree (focus trap, Escape and focus return: useDialogFocus above).
  useEffect(() => {
    if (!isMobileNav || !mobileSidebarOpen) return;
    const main = mainRef.current as (HTMLDivElement & { inert?: boolean }) | null;
    main?.setAttribute("aria-hidden", "true");
    if (main) main.inert = true;
    return () => {
      main?.removeAttribute("aria-hidden");
      if (main) main.inert = false;
    };
  }, [isMobileNav, mobileSidebarOpen]);

  // Phone sheet: pull the grabber or header (or the list, once scrolled to
  // its top) down to dismiss; pull the grabber or header up for full height.
  const isNavSheet = isMobileNav && isPhone;
  useSheetDrag(sidebarRef, {
    enabled: isNavSheet && mobileSidebarOpen,
    onDismiss: () => setMobileSidebarOpen(false),
    expand: {
      expanded: navSheetExpanded,
      onExpandedChange: setNavSheetExpanded,
      handle: ".sheet-grabber, .sidebar__brand",
    },
  });
  // The sheet sits on the on-screen keyboard while the nav filter has focus
  // (--keyboard-inset / --visible-height on <html>).
  useKeyboardInsetTracking(isNavSheet && mobileSidebarOpen);

  // Opening the phone drawer brings the current page's section into view: its
  // heading sits just under the pinned filter, or, in a long section, the
  // current page sits near the bottom of the view. The section is already
  // expanded (openParents follows the route).
  useEffect(() => {
    if (!isMobileNav || !mobileSidebarOpen) return;
    const frame = window.requestAnimationFrame(() => {
      const nav = sidebarRef.current?.querySelector<HTMLElement>(".sidebar__nav");
      const row = nav?.querySelector<HTMLElement>('.sidebar__tree [aria-current="page"]');
      if (!nav) return;
      // A bottom-bar destination may have no tree row. Reopen at the
      // shortcuts instead of keeping the previous page's scroll position.
      if (!row) {
        nav.scrollTop = 0;
        return;
      }
      const navTop = nav.getBoundingClientRect().top;
      const toContent = (el: Element) => el.getBoundingClientRect().top - navTop + nav.scrollTop;
      const pinnedHeight = nav.querySelector<HTMLElement>(".sidebar__drawer-search")?.offsetHeight ?? 0;
      const heading = row.closest(".sidebar__parent")?.querySelector(".sidebar__group-toggle") ?? row;
      const rowBottom = toContent(row) + row.offsetHeight;
      const visibleTop = nav.scrollTop + pinnedHeight;
      const visibleBottom = nav.scrollTop + nav.clientHeight;
      if (toContent(heading) >= visibleTop && rowBottom <= visibleBottom) return;
      let target = toContent(heading) - pinnedHeight - 8;
      if (rowBottom - target > nav.clientHeight) target = rowBottom - nav.clientHeight + 16;
      nav.scrollTop = Math.max(0, target);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isMobileNav, mobileSidebarOpen, sidebarRef]);

  // Keep the persistent mobile top bar out of the tab order + AT tree while a
  // drawer (sidebar or inspector) is open over it — mirrors the main/workbench
  // inert treatment. NotificationBell can't take a tabIndex prop, so inert is
  // the clean way to also cover the bell.
  useEffect(() => {
    const topbar = topbarRef.current as (HTMLElement & { inert?: boolean }) | null;
    if (!topbar) return;
    const hidden = isMobileNav && (mobileSidebarOpen || mobileInspectorOpen);
    if (hidden) topbar.setAttribute("aria-hidden", "true");
    else topbar.removeAttribute("aria-hidden");
    topbar.inert = hidden;
  }, [isMobileNav, mobileSidebarOpen, mobileInspectorOpen]);

  useEffect(() => {
    if (!isMobileNav || !mobileInspectorOpen) return;
    const content = workbenchContentRef.current as (HTMLDivElement & { inert?: boolean }) | null;
    content?.setAttribute("aria-hidden", "true");
    if (content) content.inert = true;
    return () => {
      content?.removeAttribute("aria-hidden");
      if (content) content.inert = false;
    };
  }, [isMobileNav, mobileInspectorOpen]);

  useEffect(() => {
    if (!workspaceOpen) return;
    setWorkspaceFilter("");
    const place = () => {
      const rect = (workspaceTriggerRef.current ?? workspaceButtonRef.current)?.getBoundingClientRect();
      if (!rect) return;
      const margin = 8;
      const gap = 6;
      const width = Math.min(320, window.innerWidth - 16);
      let left = rect.left;
      if (left + width > window.innerWidth - margin) left = window.innerWidth - width - margin;
      if (left < margin) left = margin;
      const spaceBelow = window.innerHeight - rect.bottom - margin - gap;
      const spaceAbove = rect.top - margin - gap;
      const openUpward = spaceBelow < 200 && spaceAbove > spaceBelow;
      if (openUpward) {
        const maxHeight = Math.max(180, Math.min(360, spaceAbove));
        setWorkspaceAnchor({ bottom: window.innerHeight - rect.top + gap, left, width, maxHeight });
      } else {
        const maxHeight = Math.max(180, Math.min(360, spaceBelow));
        setWorkspaceAnchor({ top: rect.bottom + gap, left, width, maxHeight });
      }
    };
    place();
    const onDown = (e: MouseEvent) => {
      if (workspaceMenuRef.current?.contains(e.target as Node)) return;
      if (workspaceButtonRef.current?.contains(e.target as Node)) return;
      if (workspaceTriggerRef.current?.contains(e.target as Node)) return;
      setWorkspaceOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setWorkspaceOpen(false);
      (workspaceTriggerRef.current ?? workspaceButtonRef.current)?.focus();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [workspaceOpen]);

  useEffect(() => {
    if (!workspaceOpen || !workspaceAnchor) return;
    const frame = window.requestAnimationFrame(() => {
      workspaceMenuRef.current?.querySelector<HTMLElement>("input, [role='menuitemradio'][aria-checked='true'], [role='menuitemradio']")?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [workspaceOpen, workspaceAnchor !== null]);

  useEffect(() => {
    if (!navContextMenu) return;
    const onDown = (event: MouseEvent) => {
      if (navContextMenuRef.current?.contains(event.target as Node)) return;
      setNavContextMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setNavContextMenu(null);
    };
    const close = () => setNavContextMenu(null);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [navContextMenu]);

  useEffect(() => {
    if (!operationsDeskMenu) return;
    const onDown = (event: MouseEvent) => {
      if (operationsDeskMenuRef.current?.contains(event.target as Node)) return;
      setOperationsDeskMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOperationsDeskMenu(null);
    };
    const close = () => setOperationsDeskMenu(null);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [operationsDeskMenu]);

  const rawCounts = useQuery(api.dashboard.navCounts, society ? { societyId: society._id } : "skip");
  // Before the local workspace is read back from IndexedDB, queries answer
  // from the bundled seed: a restored workspace's counts read 0 (A5). Treat
  // them as loading until the workspace is ready.
  const localWorkspaceReady = useLocalWorkspaceReady();
  const counts = localWorkspaceReady ? rawCounts : undefined;
  const pinnedRouteSet = useMemo(() => new Set(pinnedRoutes), [pinnedRoutes]);
  const pinnedNav = useMemo(() => getPinnedNav(pinnedRoutes), [pinnedRoutes]);
  const { can, role } = usePermissions();
  const expireLocal = useMutation(api.recycleBin.sweep);
  useEffect(() => {
    if (isLocalDataRuntime() && society && role === "Owner") {
      void expireLocal({societyId: society._id}).catch(error => console.warn("Local recovery sweep failed", error));
    }
  }, [society?._id, role, expireLocal]);
  // The hide-amounts switch is for people who see the books.
  const canSeeFinance = can("financials:read");
  // Paperless is opt-in per workspace: its page joins the menu once it's connected
  // (until then, Integrations has the "Connect Paperless" entry).
  const paperlessConnected = usePaperlessConnected(society?._id, isModuleEnabled(society, "paperless") && can("documents:read"));
  // The firm-wide Portfolio rolls up multiple entities; with a single entity it
  // has nothing to aggregate, so hide its sidebar nav item (the switcher's
  // "All entities" row is gated the same way).
  const isMultiEntity = (societies?.length ?? 0) > 1;
  const navAllowedForEntityCount = (item: NavItem) =>
    item.to !== "/app/portfolio" || isMultiEntity;
  const visiblePinnedNav = useMemo(
    () =>
      pinnedNav.filter(
        (item) =>
          (!item.module || isModuleEnabled(society, item.module)) &&
          routeAllowedForOrganization(item, society) &&
          navAllowedForEntityCount(item) &&
          (!item.permission || can(item.permission)) &&
          interfaceRouteReadable(item.to, can),
      ),
    [pinnedNav, society, isMultiEntity, can],
  );

  const orderedPinnedNav = useMemo(() => orderedFavoriteRoutes(favoritesOrder, visiblePinnedNav), [favoritesOrder, visiblePinnedNav]);

  // Unavailable commands stay removable, rather than silently disappearing.
  const staticCommands = useStaticCommands();
  const visiblePinnedCommands = useMemo(() => {
    const byId = new Map(staticCommands.map((command) => [command.id, command]));
    return pinnedCommandIds
      .map((id) => byId.get(id))
      .filter((command): command is NonNullable<typeof command> => Boolean(command))
      .filter((command) => (!command.module || isModuleEnabled(society, command.module)) && (!command.permission || can(command.permission)));
  }, [staticCommands, pinnedCommandIds, society, can]);
  const unavailableCommandIds = pinnedCommandIds.filter((id) => !staticCommands.some((command) => command.id === id));
  // Keep the complete authorized tree for search, including pinned pages.
  const visibleNavTree = useMemo(
    () =>
      filterNavTree(
        (item) =>
          (!item.module || isModuleEnabled(society, item.module)) &&
          routeAllowedForOrganization(item, society) &&
          navAllowedForEntityCount(item) &&
          (item.to !== "/app/paperless" || paperlessConnected) &&
          (!item.permission || can(item.permission)) &&
          // A row for a page this role can't open (shared/interfaceRouteAccess.ts) isn't offered.
          interfaceRouteReadable(item.to, can),
      ),
    [society, isMultiEntity, can, paperlessConnected],
  );
  const getNavItemLabel = (item: NavItem) => {
    const label = routeLabelForOrganization(item, society as any);
    return t(NAV_ITEM_LABEL_KEYS[label] ?? label, label);
  };
  /** Label for a row inside the tree (e.g. Financials reads "Overview" under Finance). */
  const getTreeItemLabel = (item: NavItem) =>
    item.treeLabel ? t(`nav.tree.${item.treeLabel.toLowerCase()}`, item.treeLabel) : getNavItemLabel(item);
  const getParentLabel = (entry: VisibleNavParent) =>
    entry.i18nKey ? t(entry.i18nKey, entry.label) : entry.label;
  const activeNavRoute = navRouteForPath(loc.pathname);
  const isRail = !isMobileNav && sidebarMode === "rail";
  // In browse mode pinned top-level pages already live in Favorites. Search
  // replaces Favorites and spans all areas, so it must include those pages.
  const navFilterQuery = navSearchText(navFilter).trim();
  const areaNavTree = filterEntriesForArea(
    visibleNavTree.filter((entry) => entry.kind !== "item" || !pinnedRouteSet.has(entry.item.to)),
    navArea,
  );
  // Phones: the bottom bar shows the first four pinned pages, so the More
  // drawer's Favorites leaves them out (they come back while editing, so the
  // order can still be changed).
  const bottomBarRoutes = new Set(isMobileNav ? orderedPinnedNav.slice(0, 4).map((item) => item.to) : []);
  // The Operations desk links Tasks and Deadlines with their counts. In the
  // drawer those pages already sit in the bottom bar, Favorites or the tree
  // with the same counts, so it only repeats them, unless it is carrying the
  // deadlines "Set up" hint.
  const drawerRoutes = new Set(visiblePinnedNav.map((item) => item.to));
  for (const entry of areaNavTree) {
    if (entry.kind === "item") drawerRoutes.add(entry.item.to);
    else for (const child of entry.children) drawerRoutes.add(child.to);
  }
  const deadlinesNeedSetup = Boolean(
    counts && counts.openDeadlines === 0 && society && (!society.incorporationDate || !society.fiscalYearEnd),
  );
  const operationsDeskRepeatsNav =
    isMobileNav && !deadlinesNeedSetup && drawerRoutes.has("/app/tasks") && drawerRoutes.has("/app/deadlines");
  // Terms can span the section and page labels, e.g. "banking reconciliation".
  const terms = navFilterQuery.split(/\s+/);
  const displayedNavTree: VisibleNavEntry[] = navFilterQuery
    ? visibleNavTree.flatMap<VisibleNavEntry>((entry) => {
        const section = entry.kind === "parent" ? getParentLabel(entry) : "";
        const matches = (item: NavItem) => {
          const alias = item.treeLabel ? getTreeItemLabel(item) : "";
          const labels = navSearchText(`${section} ${getNavItemLabel(item)} ${alias}`);
          return terms.every((term) => labels.includes(term));
        };
        if (entry.kind === "item") return matches(entry.item) ? [entry] : [];
        const children = entry.children.filter(matches);
        return children.length > 0 ? [{ ...entry, children }] : [];
      })
    : areaNavTree;
  const matchCount = navFilterQuery
    ? displayedNavTree.reduce((count, entry) => count + (entry.kind === "item" ? 1 : entry.children.length), 0)
    : 0;
  const setParentOpen = (id: string, open: boolean) => {
    setOpenParents((prev) => {
      if (Boolean(prev[id]) === open) return prev;
      const next = { ...prev, [id]: open };
      if (!isMobileNav) writeStoredOpenParents(next);
      return next;
    });
  };
  const isSidebarCollapsed = isMobileNav ? !mobileSidebarOpen : sidebarMode === "hidden";
  const shellClassName = useMemo(() => {
    let value = "app-shell";
    if (isSidebarCollapsed) value += " is-collapsed";
    if (isRail) value += " is-rail";
    if (isMobileNav) value += " is-mobile";
    if (isMobileNav && mobileSidebarOpen) value += " is-mobile-nav-open";
    if (isMobileNav && favoritesEditing) value += " is-favorites-editing";
    return value;
  }, [isMobileNav, isSidebarCollapsed, isRail, mobileSidebarOpen, favoritesEditing]);

  const mobileOverlayOpen = isMobileNav && (mobileSidebarOpen || mobileInspectorOpen);

  const openSidebar = () => {
    if (isMobileNav) {
      setMobileSidebarOpen(true);
    } else {
      setSidebarMode(lastVisibleModeRef.current);
    }
  };

  const toggleSidebar = () => {
    if (isMobileNav) {
      setMobileSidebarOpen((v) => !v);
    } else {
      setSidebarMode((mode) => (mode === "expanded" ? "rail" : "expanded"));
    }
  };

  const togglePinnedFavorite = (ref: FavoriteRef) => {
    if (ref.kind === "route") {
      setPinnedRoutes((prev) => {
        if (prev.includes(ref.id)) return prev.filter((route) => route !== ref.id);
        return normalizePinnedRoutes([...prev, ref.id]);
      });
    } else if (ref.kind === "command") {
      // From this menu we only ever see already-pinned commands (the menu is
      // only triggered from the favorites bar), so this is effectively unpin.
      setPinnedCommandIds((prev) => prev.filter((id) => id !== ref.id));
    } else {
      unpinView(ref.viewsKey, ref.viewId);
    }
    setNavContextMenu(null);
  };

  // Index-based drag for favorites. Items intermingle across kinds; the drop
  // index is the insertion point in the unified `favoritesOrder` array
  // (0 = before the first row, `length` = after the last row).
  const [favoriteDragIndex, setFavoriteDragIndex] = useState<number | null>(null);
  const [favoriteDropIndex, setFavoriteDropIndex] = useState<number | null>(null);

  const updateDropIndex = (targetIndex: number) => {
    if (favoriteDragIndex === null) return;
    // Dropping back into the source slot or the slot immediately after it
    // is a no-op — clear the indicator so the user knows nothing happens.
    if (targetIndex === favoriteDragIndex || targetIndex === favoriteDragIndex + 1) {
      if (favoriteDropIndex !== null) setFavoriteDropIndex(null);
      return;
    }
    if (favoriteDropIndex !== targetIndex) setFavoriteDropIndex(targetIndex);
  };

  const onFavoriteDragStart = (index: number) => (event: ReactDragEvent) => {
    event.dataTransfer.effectAllowed = "move";
    // Required for Firefox to actually start the drag.
    event.dataTransfer.setData("text/plain", String(index));
    setFavoriteDragIndex(index);
  };

  const onFavoriteDragOver = (rowIndex: number) => (event: ReactDragEvent) => {
    if (favoriteDragIndex === null) return;
    event.preventDefault();
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const isTopHalf = event.clientY < rect.top + rect.height / 2;
    updateDropIndex(isTopHalf ? rowIndex : rowIndex + 1);
  };

  const onFavoriteEndZoneDragOver = (event: ReactDragEvent) => {
    if (favoriteDragIndex === null) return;
    event.preventDefault();
    updateDropIndex(favoritesOrder.length);
  };

  const onFavoriteDrop = (event: ReactDragEvent) => {
    event.preventDefault();
    const fromIndex = favoriteDragIndex;
    const dropIndex = favoriteDropIndex;
    setFavoriteDragIndex(null);
    setFavoriteDropIndex(null);
    if (fromIndex === null || dropIndex === null) return;
    setFavoritesOrder((prev) => {
      if (fromIndex < 0 || fromIndex >= prev.length) return prev;
      let toIndex = dropIndex;
      // Splice removes the source first, so any insertion point after it
      // shifts down by one.
      if (fromIndex < toIndex) toIndex -= 1;
      if (fromIndex === toIndex) return prev;
      const next = prev.slice();
      const [moved] = next.splice(fromIndex, 1);
      next.splice(Math.max(0, Math.min(toIndex, next.length)), 0, moved);
      return next;
    });
  };

  const onFavoriteDragEnd = () => {
    setFavoriteDragIndex(null);
    setFavoriteDropIndex(null);
  };

  const moveFavoriteByIndex = (fromIndex: number, direction: -1 | 1) => {
    setFavoritesOrder((prev) => {
      if (fromIndex < 0 || fromIndex >= prev.length) return prev;
      const target = fromIndex + direction;
      if (target < 0 || target >= prev.length) return prev;
      const next = prev.slice();
      const [moved] = next.splice(fromIndex, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  // Move a favorite to an absolute target index (splice out, insert at target).
  // The mobile reorder controls use this to step OVER hidden favorites.
  const moveFavoriteToIndex = (fromIndex: number, toIndex: number) => {
    setFavoritesOrder((prev) => {
      if (
        fromIndex < 0 ||
        fromIndex >= prev.length ||
        toIndex < 0 ||
        toIndex >= prev.length ||
        fromIndex === toIndex
      ) {
        return prev;
      }
      const next = prev.slice();
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
  };

  // A favorite row only renders when its target is currently visible (module /
  // permission / entity gating). Reorder eligibility and the disabled state must
  // be computed against the VISIBLE sequence — otherwise the arrows step onto a
  // hidden row and appear to do nothing.
  const isFavoriteVisible = (ref: FavoriteRef) => {
    if (ref.kind === "route") return visiblePinnedNav.some((nav) => nav.to === ref.id);
    if (ref.kind === "command") return visiblePinnedCommands.some((cmd) => cmd.id === ref.id);
    return pinnedViews.some((view) => view.viewsKey === ref.viewsKey && view.viewId === ref.viewId);
  };

  // The icon rail shows favorites as icons only (no drag, no controls).
  const railFavorites: RailFavorite[] = favoritesOrder.flatMap<RailFavorite>((ref) => {
    if (ref.kind === "route") {
      const item = visiblePinnedNav.find((nav) => nav.to === ref.id);
      if (!item) return [];
      const Icon = item.icon;
      return [{
        key: favoriteRefKey(ref),
        label: getNavItemLabel(item),
        icon: (
          <TintedIconTile tone={item.color} size="sm" className="sidebar__icon-chip">
            <Icon size={14} />
          </TintedIconTile>
        ),
        to: item.to,
        active: isNavItemActive(item, loc.pathname),
      }];
    }
    if (ref.kind === "view") {
      const view = pinnedViews.find((pv) => pv.viewsKey === ref.viewsKey && pv.viewId === ref.viewId);
      if (!view) return [];
      return [{
        key: favoriteRefKey(ref),
        label: view.label,
        icon: (
          <TintedIconTile tone="gray" size="sm" className="sidebar__icon-chip">
            <Pin size={12} />
          </TintedIconTile>
        ),
        to: `${view.to}?view=${view.viewId}`,
        active: loc.pathname === view.to,
      }];
    }
    const command = visiblePinnedCommands.find((cmd) => cmd.id === ref.id);
    if (!command) return [];
    const Icon = command.icon;
    return [{
      key: favoriteRefKey(ref),
      label: command.label,
      icon: (
        <TintedIconTile tone="gray" size="sm" className="sidebar__icon-chip">
          <Icon size={14} />
        </TintedIconTile>
      ),
      run: () => { void command.run(); },
      active: false,
    }];
  });

  // Touch has no drag-reorder or right-click, so each favorite row gets explicit
  // up/down/unpin controls on mobile. These are real <button>s rendered as a
  // SIBLING of the row (see the favorites map), never nested inside the row's
  // link/button — so they stay valid, focusable, independent controls.
  const renderFavoriteControls = (ref: FavoriteRef, index: number) => {
    const visibleIndices = favoritesOrder.reduce<number[]>((acc, favRef, i) => {
      if (isFavoriteVisible(favRef)) acc.push(i);
      return acc;
    }, []);
    const pos = visibleIndices.indexOf(index);
    const canMoveUp = pos > 0;
    const canMoveDown = pos >= 0 && pos < visibleIndices.length - 1;
    return (
      <span className="sidebar__fav-controls">
        <Tooltip content={t("sidebar.moveUp", "Move up")}>
          <button
            type="button"
            className="sidebar__fav-btn"
            aria-label={t("sidebar.moveUp", "Move up")}
            disabled={!canMoveUp}
            onClick={() => moveFavoriteToIndex(index, visibleIndices[pos - 1])}
          >
            <ChevronUp size={14} />
          </button>
        </Tooltip>
        <Tooltip content={t("sidebar.moveDown", "Move down")}>
          <button
            type="button"
            className="sidebar__fav-btn"
            aria-label={t("sidebar.moveDown", "Move down")}
            disabled={!canMoveDown}
            onClick={() => moveFavoriteToIndex(index, visibleIndices[pos + 1])}
          >
            <ChevronDown size={14} />
          </button>
        </Tooltip>
        <Tooltip content={t("sidebar.unpinFromFavorites")}>
          <button
            type="button"
            className="sidebar__fav-btn"
            aria-label={t("sidebar.unpinFromFavorites")}
            onClick={() => togglePinnedFavorite(ref)}
          >
            <PinOff size={14} />
          </button>
        </Tooltip>
      </span>
    );
  };

  const openFavoriteContextMenu = (
    ref: FavoriteRef,
    label: string,
    openInNewTabTarget: string | undefined,
    x: number,
    y: number,
  ) => {
    const position = getSidebarMenuPosition(x, y);
    setNavContextMenu({
      ref,
      label,
      top: position.top,
      left: position.left,
      openInNewTabTarget,
    });
    setWorkspaceOpen(false);
  };

  const isContextMenuKey = (event: ReactKeyboardEvent<HTMLElement>) =>
    event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");

  const handleNavItemContextMenu = (event: ReactMouseEvent<HTMLElement>, item: NavItem) => {
    event.preventDefault();
    event.stopPropagation();
    openFavoriteContextMenu(
      { kind: "route", id: item.to },
      getNavItemLabel(item),
      item.to,
      event.clientX,
      event.clientY,
    );
  };

  const handleNavItemKeyDown = (event: ReactKeyboardEvent<HTMLElement>, item: NavItem) => {
    if (!isContextMenuKey(event)) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    openFavoriteContextMenu(
      { kind: "route", id: item.to },
      getNavItemLabel(item),
      item.to,
      rect.left + 28,
      rect.bottom - 2,
    );
  };

  const handleCommandContextMenu = (
    event: ReactMouseEvent<HTMLElement>,
    commandId: string,
    label: string,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    openFavoriteContextMenu(
      { kind: "command", id: commandId },
      label,
      undefined,
      event.clientX,
      event.clientY,
    );
  };

  const handleCommandKeyDown = (
    event: ReactKeyboardEvent<HTMLElement>,
    commandId: string,
    label: string,
  ) => {
    if (!isContextMenuKey(event)) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    openFavoriteContextMenu(
      { kind: "command", id: commandId },
      label,
      undefined,
      rect.left + 28,
      rect.bottom - 2,
    );
  };

  const handleViewContextMenu = (event: ReactMouseEvent<HTMLElement>, view: PinnedView) => {
    event.preventDefault();
    event.stopPropagation();
    openFavoriteContextMenu(
      { kind: "view", viewsKey: view.viewsKey, viewId: view.viewId },
      view.label,
      `${view.to}?view=${view.viewId}`,
      event.clientX,
      event.clientY,
    );
  };

  const handleViewKeyDown = (event: ReactKeyboardEvent<HTMLElement>, view: PinnedView) => {
    if (!isContextMenuKey(event)) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    openFavoriteContextMenu(
      { kind: "view", viewsKey: view.viewsKey, viewId: view.viewId },
      view.label,
      `${view.to}?view=${view.viewId}`,
      rect.left + 28,
      rect.bottom - 2,
    );
  };

  const handleOperationsDeskContextMenu = (event: ReactMouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setOperationsDeskMenu(getSidebarMenuPosition(event.clientX, event.clientY));
    setWorkspaceOpen(false);
    setNavContextMenu(null);
  };

  // The Operations desk: under the brand on desktop; in the phone drawer it
  // sits under the nav filter (hidden while filtering) so the filter is the
  // first thing in the drawer.
  const operationsDesk =
    !operationsDeskHidden && !isRail && !operationsDeskRepeatsNav ? (
      <div className={`sidebar__spotlight${spotlightCollapsed ? " is-collapsed" : ""}`}>
        <button
          type="button"
          className="sidebar__spotlight-toggle"
          onClick={() => setSpotlightCollapsed((v) => !v)}
          onContextMenu={handleOperationsDeskContextMenu}
          aria-expanded={!spotlightCollapsed}
        >
          <span className="sidebar__spotlight-label">{t("sidebar.operationsDesk")}</span>
          <ChevronDown size={12} className="sidebar__spotlight-chevron" />
        </button>
        {!spotlightCollapsed && (
          <>
            <NavLink
              to="/app/tasks"
              className={({ isActive }) =>
                `sidebar__spotlight-meta sidebar__spotlight-meta--link${isActive ? " is-active" : ""}`
              }
            >
              <span>{t("sidebar.openTasks")}</span>
              {counts ? <NavCountPill to="/app/tasks" count={counts.openTasks} /> : <Pill size="sm"><span aria-label="Loading" className="muted">…</span></Pill>}
            </NavLink>
            <NavLink
              to="/app/deadlines"
              className={({ isActive }) =>
                `sidebar__spotlight-meta sidebar__spotlight-meta--link${isActive ? " is-active" : ""}`
              }
            >
              <span>{t("sidebar.upcomingDeadlines")}</span>
              {/* P20: "0" looked healthy for an unconfigured workspace;
                  say that deadlines are not computed yet instead. */}
              {!counts ? (
                <Pill size="sm"><span aria-label="Loading" className="muted">…</span></Pill>
              ) : counts.openDeadlines === 0 && society && (!society.incorporationDate || !society.fiscalYearEnd) ? (
                <span title="No deadlines are tracked yet. Add the incorporation date and fiscal year end on the organization profile and record held annual meetings to compute statutory deadlines.">
                  <Pill size="sm" tone="warn">Set up</Pill>
                </span>
              ) : (
                <NavCountPill to="/app/deadlines" count={counts.openDeadlines} />
              )}
            </NavLink>
          </>
        )}
      </div>
    ) : null;

  const updateNavFilter = (value: string) => {
    setNavFilter(value);
    const nav = navFilterRef.current?.closest<HTMLElement>(".sidebar__nav");
    if (nav) nav.scrollTop = 0;
  };
  const clearNavFilter = () => {
    updateNavFilter("");
    navFilterRef.current?.focus();
  };
  const navFilterField = (
    <div className="sidebar__nav-filter">
      <Search size={isMobileNav ? 16 : 13} aria-hidden="true" />
      <input
        ref={navFilterRef}
        type="text"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        enterKeyHint={matchCount === 1 ? "go" : "search"}
        value={navFilter}
        onChange={(event) => updateNavFilter(event.target.value)}
        // Phone sheet: typing raises the keyboard, so the sheet takes the
        // full height to keep the matches in view.
        onFocus={isNavSheet ? () => setNavSheetExpanded(true) : undefined}
        placeholder={t("sidebar.filterNav", "Filter navigation…")}
        aria-label={t("sidebar.filterNav", "Filter navigation…")}
      />
      {navFilter && (
        <button
          type="button"
          aria-label={t("common.clear", "Clear")}
          onClick={clearNavFilter}
        >
          <X size={isMobileNav ? 16 : 12} />
        </button>
      )}
    </div>
  );

  return (
    <InterfaceModeProvider>
    <InspectorProvider>
      <CommandPaletteSafe />
      <DraftMinutesPicker />
      <GlobalTaskCreate />
      <GlobalAssetCreate />
      <GlobalMeetingCreate />
      <GlobalCommitmentCreate />
      <ShortcutHelp />
      <a
        className="skip-link"
        href="#main-content"
        aria-hidden={mobileOverlayOpen || undefined}
        tabIndex={mobileOverlayOpen ? -1 : undefined}
      >
        {t("sidebar.skipToMain", "Skip to main content")}
      </a>
      <div className={shellClassName}>
        {/* Phones: the sheet's scrim stays mounted so it can fade out with
          * the sheet (and with the drag). Tablets: the drawer's scrim button. */}
        {isNavSheet ? (
          <div
            className={`sidebar-backdrop sidebar-backdrop--sheet${mobileSidebarOpen ? " is-open" : ""}`}
            {...backdropDismissProps(() => setMobileSidebarOpen(false))}
          />
        ) : isMobileNav && mobileSidebarOpen && (
          <button
            className="sidebar-backdrop"
            onClick={() => setMobileSidebarOpen(false)}
            aria-label={t("sidebar.closeNavigation")}
          />
        )}
        {!isMobileNav && (
          <Tooltip content={<>{t("sidebar.openSidebar")} <ShortcutHint id="hideSidebar" tone="inverse" /></>} placement="right">
            <button
              className="sidebar-peek"
              onClick={openSidebar}
              aria-label={t("sidebar.openSidebar")}
              tabIndex={sidebarMode === "hidden" ? undefined : -1}
            >
              <PanelLeftOpen size={14} />
            </button>
          </Tooltip>
        )}
        <aside
          className={`sidebar${isNavSheet && navSheetExpanded ? " is-expanded" : ""}`}
          ref={sidebarRef}
          role={isMobileNav && mobileSidebarOpen ? "dialog" : undefined}
          aria-modal={isMobileNav && mobileSidebarOpen || undefined}
          // The phone sheet is named after the workspace in its header.
          aria-labelledby={isNavSheet && mobileSidebarOpen && society?.name ? brandNameId : undefined}
          aria-label={isNavSheet && mobileSidebarOpen && society?.name ? undefined : t("sidebar.navigation")}
          tabIndex={isMobileNav && mobileSidebarOpen ? -1 : undefined}
          onTouchStart={isMobileNav && !isNavSheet ? (e) => {
            const touch = e.touches[0];
            swipeStartRef.current = { x: touch.clientX, y: touch.clientY };
          } : undefined}
          onTouchEnd={isMobileNav && !isNavSheet ? (e) => {
            const start = swipeStartRef.current;
            swipeStartRef.current = null;
            if (!start || !mobileSidebarOpen) return;
            const touch = e.changedTouches[0];
            const dx = touch.clientX - start.x;
            const dy = touch.clientY - start.y;
            // A decisive left-swipe (more horizontal than vertical) closes it.
            if (dx < -60 && Math.abs(dx) > Math.abs(dy)) setMobileSidebarOpen(false);
          } : undefined}
        >
          {isNavSheet && <div className="sheet-grabber" aria-hidden="true" />}
          <div className={`sidebar__brand${society?.workspaceBrand ? " sidebar__brand--branded" : ""}`}>
            <button
              ref={workspaceButtonRef}
              className="sidebar__workspace"
              type="button"
              title={society?.name ?? t("sidebar.selectWorkspace")}
              aria-label={society?.name ? `${t("sidebar.selectWorkspace")} — ${society.name}` : t("sidebar.selectWorkspace")}
              aria-haspopup="menu"
              aria-expanded={workspaceOpen}
              onClick={event => { workspaceTriggerRef.current = event.currentTarget; setWorkspaceOpen((v) => !v); }}
            >
              <WorkspaceLogo organization={society} presentation={society?.workspaceBrand && !isRail ? "full" : "compact"} className="sidebar__brand-logo" />
              <span className={`sidebar__brand-name${society?.workspaceBrand ? " sr-only" : ""}`} id={brandNameId}>{society?.name ?? t("sidebar.selectWorkspace")}</span>
              <span className="sidebar__brand-workspace">
                <ChevronDown size={12} />
              </span>
            </button>
            <div className="sidebar__brand-actions">
              {/* On mobile the bell + search live in the persistent top bar; keep
               * them out of the drawer to avoid duplicate controls. */}
              {!isMobileNav && <NotificationBellSafe />}
              {/* Hide dollar amounts for screen sharing (on phones it sits in the top bar). */}
              {!isMobileNav && canSeeFinance && <HideAmountsToggle variant="sidebar" />}
              {/* Opens the AI assistant chat over the page. Not a duplicate of
                * the "AI agents" page (where agents are set up). */}
              {!aiChatHidden && (
                <Tooltip content="AI assistant">
                  <button
                    className="sidebar__icon-btn sidebar__ai-btn"
                    onClick={openGlobalAiAssistant}
                    aria-label="Open AI assistant"
                  >
                    <Bot size={14} />
                  </button>
                </Tooltip>
              )}
              {!isMobileNav && (
                <Tooltip content={<>{t("common.search")} <ShortcutHint id="commandPalette" tone="inverse" /></>} placement="bottom">
                  <button
                    className="sidebar__icon-btn"
                    data-command-palette-trigger=""
                    onClick={() => window.dispatchEvent(new Event("kbar:open"))}
                    aria-label={t("common.search")}
                  >
                    <Search size={14} />
                  </button>
                </Tooltip>
              )}
              {/* When expanded over the keyboard the sheet has almost no
                * exposed backdrop. Keep a visible, reachable way out. */}
              {isNavSheet && (
                <button type="button" className="sidebar__icon-btn"
                  aria-label={t("sidebar.closeNavigation")}
                  onClick={() => setMobileSidebarOpen(false)}>
                  <X size={18} aria-hidden="true" />
                </button>
              )}
              {!isMobileNav && (
                <Tooltip content={<>{t("sidebar.collapse")} {t("sidebar.sidebar")} <ShortcutHint id="toggleSidebar" tone="inverse" /></>} placement="bottom">
                  <button
                    className="sidebar__icon-btn sidebar__toggle"
                    onClick={toggleSidebar}
                    aria-label={`${t("sidebar.collapse")} ${t("sidebar.sidebar")}`}
                  >
                    <PanelLeftClose size={14} />
                  </button>
                </Tooltip>
              )}
            </div>
          </div>
          {/* Phones place the area switcher under the navigation filter. */}
          {!isRail && !isMobileNav && (
            <SidebarAreaSwitcher area={navArea} labels={navAreaLabels} onChange={(area) => {
              if (navFilter) updateNavFilter("");
              switchNavArea(area);
            }} />
          )}
          {!isMobileNav && !isRail && (
            <div className="sidebar__setup">
              <SetupPill variant="sidebar" />
            </div>
          )}
          {!isMobileNav && operationsDesk}

          <nav
            className="sidebar__nav"
            aria-label={t("sidebar.navigation")}
            onKeyDown={(event) => {
              if (event.defaultPrevented || event.nativeEvent.isComposing) return;
              if (event.key === "Escape" && navFilter && !isRail) {
                // Clear first. A second Escape still closes the More sheet.
                event.preventDefault();
                clearNavFilter();
                return;
              }
              handleSidebarNavKeyDown(event, setParentOpen, isRail ? railFlyoutRef.current ?? undefined : undefined);
            }}
          >
            {isRail ? (
              <>
                <div className="sidebar-rail__tools">
                  <SidebarRailAreaButton area={navArea} labels={navAreaLabels} onChange={switchNavArea} />
                  <SetupPill variant="rail" />
                  <Tooltip content={<>{t("common.search")} <ShortcutHint id="commandPalette" tone="inverse" /></>} placement="right" delay={250}>
                    <button
                      type="button"
                      className="sidebar-rail__tool"
                      data-command-palette-trigger=""
                      onClick={() => window.dispatchEvent(new Event("kbar:open"))}
                      aria-label={t("common.search")}
                      data-nav-row=""
                    >
                      <Search size={14} />
                    </button>
                  </Tooltip>
                  {!aiChatHidden && (
                    <Tooltip content="AI assistant" placement="right" delay={250}>
                      <button
                        type="button"
                        className="sidebar-rail__tool"
                        onClick={openGlobalAiAssistant}
                        aria-label="AI assistant"
                        data-nav-row=""
                      >
                        <Bot size={14} />
                      </button>
                    </Tooltip>
                  )}
                  <span className="sidebar-rail__bell"><NotificationBellSafe /></span>
                  {canSeeFinance && <HideAmountsToggle variant="rail" />}
                </div>
                <SidebarRail
                  favorites={railFavorites}
                  entries={areaNavTree}
                  activeRoute={activeNavRoute}
                  getParentLabel={getParentLabel}
                  getItemLabel={getTreeItemLabel}
                  renderCount={(item) => {
                    const count = getCount(item.to, counts);
                    return count != null ? <NavCountPill to={item.to} count={count} /> : null;
                  }}
                  flyoutRef={railFlyoutRef}
                />
              </>
            ) : (
            <>
            <div className="sidebar__drawer-search">{navFilterField}</div>
            {isMobileNav && !navFilterQuery && <SidebarAreaSwitcher area={navArea} labels={navAreaLabels} onChange={switchNavArea} />}
            <div role="status" className={navFilterQuery ? "sidebar__filter-status" : "sr-only"}>
              {navFilterQuery && t("sidebar.navMatches", { count: matchCount })}
            </div>
            {isMobileNav && !navFilterQuery && operationsDesk}
            {!navFilterQuery && (
            <>
            <div className="sidebar__section sidebar__section--compact sidebar__section--favorites">
              <span>{t("nav.favorites")}</span>
              {/* iOS-style list editing: view mode keeps rows clean; Edit
                * reveals the reorder/unpin (and browse pin) controls. Mobile
                * only — desktop manages favorites via drag + context menu. */}
              {isMobileNav && (
                <button
                  type="button"
                  className="sidebar__section-edit"
                  aria-pressed={favoritesEditing}
                  onClick={() => setFavoritesEditing((v) => !v)}
                >
                  {favoritesEditing ? t("common.done", "Done") : t("common.edit", "Edit")}
                </button>
              )}
            </div>
            {unavailableCommandIds.length > 0 && <button type="button" className="btn btn--ghost btn--sm"
              onClick={() => setPinnedCommandIds((ids) => ids.filter((id) => !unavailableCommandIds.includes(id)))}>
              Remove {unavailableCommandIds.length} unavailable favorite{unavailableCommandIds.length === 1 ? "" : "s"}
            </button>}
            {/* Phones browse Favorites as a grid of tiles; Edit
              * mode returns to the list so the reorder controls have room.
              * Desktop: `display: contents`, the rows sit in the nav as before. */}
            <div
              className={`sidebar__favorites${isMobileNav && !favoritesEditing ? " sidebar__favorites--grid" : ""}`}
            >
            {favoritesOrder.map((ref, index) => {
              const isDragging = favoriteDragIndex === index;
              const showDropAbove = favoriteDropIndex === index;
              const dropClass = showDropAbove ? " is-drop-above" : "";
              const dragClass = isDragging ? " is-dragging" : "";

              if (ref.kind === "route") {
                const item = visiblePinnedNav.find((nav) => nav.to === ref.id);
                if (!item) return null;
                if (!favoritesEditing && bottomBarRoutes.has(item.to)) return null;
                const Icon = item.icon;
                const count = getCount(item.to, counts);
                const label = getNavItemLabel(item);
                // Rendered as div, not NavLink — Chrome's native link-drag
                // interferes with our HTML5 drag-to-reorder (it tries to drag
                // the URL as a draggable bookmark, sometimes preventing our
                // dragstart from firing or stamping the wrong drag image).
                const isActive = isNavItemActive(item, loc.pathname);
                return (
                  <div key={favoriteRefKey(ref)} className="sidebar__item-slot">
                    <div
                      role="link"
                      tabIndex={0}
                      aria-current={isActive ? "page" : undefined}
                      className={`sidebar__item${isActive ? " is-active" : ""}${dragClass}${dropClass}`}
                      data-pinned
                      data-nav-row=""
                      draggable
                      onClick={() => navigate(item.to)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          navigate(item.to);
                          return;
                        }
                        handleNavItemKeyDown(event, item);
                      }}
                      onDragStart={onFavoriteDragStart(index)}
                      onDragOver={onFavoriteDragOver(index)}
                      onDrop={onFavoriteDrop}
                      onDragEnd={onFavoriteDragEnd}
                      onContextMenu={(event) => handleNavItemContextMenu(event, item)}
                    >
                      <TintedIconTile tone={item.color} size="sm" className="sidebar__icon-chip">
                        <Icon size={14} />
                      </TintedIconTile>
                      <span className="sidebar__label">{label}</span>
                      {count != null ? <NavCountPill to={item.to} count={count} /> : counts === undefined ? <NavCountLoadingPill to={item.to} /> : null}
                    </div>
                    {renderFavoriteControls(ref, index)}
                  </div>
                );
              }

              if (ref.kind === "view") {
                const view = pinnedViews.find(
                  (pv) => pv.viewsKey === ref.viewsKey && pv.viewId === ref.viewId,
                );
                if (!view) return null;
                const target = `${view.to}?view=${view.viewId}`;
                const isActive =
                  loc.pathname === view.to || loc.pathname.startsWith(`${view.to}/`);
                return (
                  <div key={favoriteRefKey(ref)} className="sidebar__item-slot">
                    <div
                      role="link"
                      tabIndex={0}
                      aria-current={isActive ? "page" : undefined}
                      className={`sidebar__nav-item sidebar__nav-item--view${isActive ? " is-active" : ""}${dragClass}${dropClass}`}
                      data-nav-row=""
                      draggable
                      onClick={() => navigate(target)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          navigate(target);
                          return;
                        }
                        handleViewKeyDown(event, view);
                      }}
                      onDragStart={onFavoriteDragStart(index)}
                      onDragOver={onFavoriteDragOver(index)}
                      onDrop={onFavoriteDrop}
                      onDragEnd={onFavoriteDragEnd}
                      onContextMenu={(event) => handleViewContextMenu(event, view)}
                    >
                      <span className="sidebar__nav-icon" aria-hidden="true">
                        <Pin size={12} />
                      </span>
                      <span className="sidebar__nav-label">{view.label}</span>
                    </div>
                    {renderFavoriteControls(ref, index)}
                  </div>
                );
              }

              const command = visiblePinnedCommands.find((cmd) => cmd.id === ref.id);
              if (!command) return null;
              const Icon = command.icon;
              return (
                <div key={favoriteRefKey(ref)} className="sidebar__item-slot">
                  <div
                    role="button"
                    tabIndex={0}
                    className={`sidebar__item sidebar__item--command${dragClass}${dropClass}`}
                    onClick={() => { void command.run(); }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        void command.run();
                        return;
                      }
                      handleCommandKeyDown(event, command.id, command.label);
                    }}
                    aria-label={command.label}
                    data-nav-row=""
                    draggable
                    onDragStart={onFavoriteDragStart(index)}
                    onDragOver={onFavoriteDragOver(index)}
                    onDrop={onFavoriteDrop}
                    onDragEnd={onFavoriteDragEnd}
                    onContextMenu={(event) => handleCommandContextMenu(event, command.id, command.label)}
                  >
                    <TintedIconTile tone="gray" size="sm" className="sidebar__icon-chip">
                      <Icon size={14} />
                    </TintedIconTile>
                    <span className="sidebar__label">{command.label}</span>
                  </div>
                  {renderFavoriteControls(ref, index)}
                </div>
              );
            })}
            {/* Invisible end-of-favorites drop zone. Lets the user drop after
              * the last row without needing a "below" indicator on a real row.
              * Lights up with the same top hairline when targeted. */}
            {favoritesOrder.length > 0 && (
              <div
                className={`sidebar__favorite-end-zone${
                  favoriteDropIndex === favoritesOrder.length ? " is-drop-above" : ""
                }${favoriteDragIndex !== null ? " is-active" : ""}`}
                onDragOver={onFavoriteEndZoneDragOver}
                onDrop={onFavoriteDrop}
                onDragEnd={onFavoriteDragEnd}
                aria-hidden="true"
              />
            )}
            </div>
            <div className="sidebar__section sidebar__section--compact">
              <span>{navArea === "all" ? t("nav.allRecords") : navAreaLabels[navArea]}</span>
            </div>
            </>
            )}
            <SidebarNavTree
              entries={displayedNavTree}
              openParents={openParents}
              filtering={Boolean(navFilterQuery)}
              activeRoute={activeNavRoute}
              onToggleParent={setParentOpen}
              getParentLabel={getParentLabel}
              renderItem={(item, parentId) =>
                renderNavItem(item, {
                  counts,
                  label: parentId ? getTreeItemLabel(item) : getNavItemLabel(item),
                  isPinned: pinnedRouteSet.has(item.to),
                  isActive: activeNavRoute === item.to,
                  parentId,
                  onContextMenu: handleNavItemContextMenu,
                  onKeyDown: handleNavItemKeyDown,
                  onTogglePin: (navItem) => togglePinnedFavorite({ kind: "route", id: navItem.to }),
                  pinActionLabel: pinnedRouteSet.has(item.to)
                    ? t("sidebar.unpinFromFavorites")
                    : t("sidebar.pinToFavorites"),
                })
              }
            />
            {!navFilterQuery && (
            <>
            <div className="sidebar__section sidebar__section--compact">
              <span>{t("nav.resources")}</span>
            </div>
            <a
              className="sidebar__item"
              href="https://www2.gov.bc.ca/gov/content/employment-business/non-profits-sector/not-for-profit-organizations"
              target="_blank"
              rel="noreferrer"
            >
              <TintedIconTile tone="gray" size="sm" className="sidebar__icon-chip">
                <HelpCircle size={14} />
              </TintedIconTile>
              <span className="sidebar__label">{t("nav.documentation")}</span>
            </a>
            {!isMobileNav && (
              <button
                type="button"
                className="sidebar__item sidebar__item--command"
                onClick={openShortcutHelp}
                data-nav-row=""
              >
                <TintedIconTile tone="gray" size="sm" className="sidebar__icon-chip">
                  <Keyboard size={14} />
                </TintedIconTile>
                <span className="sidebar__label">Keyboard shortcuts</span>
                <ShortcutHint id="help" className="sidebar__shortcut" />
              </button>
            )}
            </>
            )}
            </>
            )}
          </nav>
          {!isRail && <InterfaceModePicker rail={false} />}
          <div className="sidebar__identity">
            {isRail && <InterfaceModePicker rail />}
            <UserPickerSafe compact={isRail} />
            {isRail ? <SidebarThemeCycleButton /> : <SidebarThemeToggle />}
            {isRail && (
              <Tooltip content={<>Expand sidebar <ShortcutHint id="toggleSidebar" tone="inverse" /></>} placement="right" delay={250}>
                <button
                  type="button"
                  className="sidebar-rail__tool"
                  onClick={() => setSidebarMode("expanded")}
                  aria-label={`${t("sidebar.expand")} ${t("sidebar.sidebar")}`}
                >
                  <PanelLeftOpen size={14} />
                </button>
              </Tooltip>
            )}
          </div>
        </aside>

        {workspaceOpen && workspaceAnchor && societies && createPortal(
          <div
            ref={workspaceMenuRef}
            className="workspace-menu"
            role="menu"
            aria-label={t("sidebar.workspaces")}
            onKeyDown={event => {
              // The menu is portalled to the end of <body>: Tab past its last
              // control (or Shift+Tab before its first) closes it and moves on
              // from the trigger, instead of leaving focus on the page body.
              if (event.key === "Tab") {
                const focusables = getDialogFocusables(event.currentTarget);
                const index = focusables.indexOf(document.activeElement as HTMLElement);
                if (event.shiftKey ? index > 0 : index >= 0 && index < focusables.length - 1) return;
                event.preventDefault();
                const trigger = workspaceTriggerRef.current ?? workspaceButtonRef.current;
                setWorkspaceOpen(false);
                if (event.shiftKey) trigger?.focus();
                else focusAdjacentTo(trigger);
                return;
              }
              if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) || event.target instanceof HTMLInputElement) return;
              const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button[role^='menuitem']"));
              if (!options.length) return;
              const current = options.indexOf(document.activeElement as HTMLButtonElement);
              const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : (current + (event.key === "ArrowUp" ? -1 : 1) + options.length) % options.length;
              event.preventDefault(); options[next].focus();
            }}
            style={{
              top: workspaceAnchor.top,
              bottom: workspaceAnchor.bottom,
              left: workspaceAnchor.left,
              width: workspaceAnchor.width,
              maxHeight: workspaceAnchor.maxHeight,
            }}
          >
            <div className="workspace-menu__header">{t("sidebar.workspaces")}</div>
            {societies.length > 7 && (
              <div className="workspace-menu__filter">
                <input
                  type="text"
                  autoFocus
                  className="workspace-menu__filter-input"
                  value={workspaceFilter}
                  onChange={(e) => setWorkspaceFilter(e.target.value)}
                  placeholder={t("sidebar.filterEntities")}
                  aria-label={t("sidebar.filterEntities")}
                />
              </div>
            )}
            <div className="workspace-menu__list">
              {societies.length > 1 && (
                <button
                  type="button"
                  className="workspace-menu__option"
                  role="menuitem"
                  onClick={() => {
                    setWorkspaceOpen(false);
                    navigate("/app/portfolio");
                  }}
                >
                  <span className="workspace-menu__option-icon"><Layers size={15} /></span>
                  <span className="workspace-menu__option-text">
                    <span className="workspace-menu__option-name">{t("sidebar.viewAllEntities")}</span>
                    <span className="workspace-menu__option-meta">{t("sidebar.viewAllEntitiesHint")}</span>
                  </span>
                </button>
              )}
              {(() => {
                const wf = workspaceFilter.trim().toLowerCase();
                const list = wf
                  ? societies.filter(
                      (s: any) =>
                        String(s.name ?? "").toLowerCase().includes(wf) ||
                        String(s.incorporationNumber ?? "").toLowerCase().includes(wf),
                    )
                  : societies;
                if (societies.length > 0 && list.length === 0) {
                  return (
                    <div className="empty-state empty-state--sm empty-state--start">
                      {t("sidebar.noMatchingEntities")}
                    </div>
                  );
                }
                return list.map((s: any) => {
                const active = s._id === society?._id;
                return (
                  <div key={s._id} className={`workspace-menu__row${active ? " is-active" : ""}`}>
                    <button
                      type="button"
                      className="workspace-menu__option"
                      role="menuitemradio"
                      aria-checked={active}
                      onClick={() => {
                        setWorkspaceOpen(false);
                        setMobileSidebarOpen(false);
                        // The record URL belongs to the workspace being left.
                        const canonicalOrigin = auth.memberships?.find((membership) => membership.society._id === s._id)?.canonicalOrigin;
                        void openWorkspace({ societyId: s._id, canonicalOrigin });
                      }}
                    >
                      <WorkspaceLogo organization={s} />
                      <span className="workspace-menu__option-text">
                        <span className="workspace-menu__option-name">{s.name}</span>
                        {s.incorporationNumber && <span className="workspace-menu__option-meta">{s.incorporationNumber}</span>}
                      </span>
                      {active && <Check size={14} className="workspace-menu__check" aria-label={t("sidebar.activeWorkspace")} />}
                    </button>
                    {active && can("society:write") && (
                      <Tooltip content={t("sidebar.workspaceBranding", "Workspace branding")} placement="top" delay={250}>
                        <button
                          type="button"
                          className="workspace-menu__settings"
                          role="menuitem"
                          aria-label={t("sidebar.workspaceBranding", "Workspace branding")}
                          onClick={() => { setWorkspaceOpen(false); setMobileSidebarOpen(false); navigate("/app/settings#workspace-brandkit"); }}
                        >
                          <Settings size={14} />
                        </button>
                      </Tooltip>
                    )}
                  </div>
                );
                });
              })()}
              {auth.lockedWorkspaces.map((workspace) => (
                <div key={workspace.id} className="workspace-menu__row">
                  <button
                    type="button"
                    className="workspace-menu__option"
                    role="menuitem"
                    onClick={() => {
                      setWorkspaceOpen(false);
                      setMobileSidebarOpen(false);
                      // Its lock screen offers the missing sign-in step.
                      void openWorkspace({ societyId: workspace.id, canonicalOrigin: workspace.canonicalOrigin });
                    }}
                  >
                    <WorkspaceLogo organization={{ name: workspace.name, logoUrl: workspace.logoUrl }} />
                    <span className="workspace-menu__option-text">
                      <span className="workspace-menu__option-name">{workspace.name}</span>
                      <span className="workspace-menu__option-meta">{LOCK_REASON_LABEL[workspace.reason ?? "mfa"]}</span>
                    </span>
                  </button>
                </div>
              ))}
              {society && can("society:read") && <button type="button" role="menuitem" className="workspace-menu__option"
                onClick={() => { setWorkspaceOpen(false); setMobileSidebarOpen(false); navigate("/app/recycle-bin"); }}>
                <Trash2 size={15} /> {t("nav.recycleBin")}
              </button>}
              <DeletedWorkspacesMenuSection />
              {(!societies || societies.length === 0) && (
                <div className="empty-state empty-state--sm empty-state--start">
                  {t("sidebar.noSocieties")}
                </div>
              )}
            </div>
            <div className="workspace-menu__footer">
              {auth.mode === "convex" && (
                // Another login's workspaces join this list once the two are
                // linked (docs/shared-workspaces/user-guide.md, "Add another account").
                <button
                  type="button"
                  className="menu__item"
                  role="menuitem"
                  onClick={() => { setWorkspaceOpen(false); setMobileSidebarOpen(false); navigate("/account/link"); }}
                >
                  <span className="menu__item-main"><span className="menu__item-icon"><UserPlus /></span><span className="menu__item-label">{t("sidebar.addAccount")}</span></span>
                </button>
              )}
              <button
                type="button"
                className="menu__item"
                role="menuitem"
                onClick={() => {
                  setWorkspaceOpen(false);
                  navigate("/app/society/new");
                }}
              >
                <span className="menu__item-main"><span className="menu__item-icon"><Plus /></span><span className="menu__item-label">{t("sidebar.addWorkspace")}</span></span>
              </button>
              {auth.mode === "convex" && (
                <button
                  type="button"
                  className="menu__item"
                  role="menuitem"
                  onClick={() => { setWorkspaceOpen(false); setMobileSidebarOpen(false); navigate("/app/society/new?restore=1"); }}
                >
                  <span className="menu__item-main"><span className="menu__item-icon"><ArchiveRestore /></span><span className="menu__item-label">{t("sidebar.startFromBackup")}</span></span>
                </button>
              )}
              {auth.mode === "convex" && (
                <button
                  type="button"
                  className="menu__item"
                  role="menuitem"
                  onClick={() => { setWorkspaceOpen(false); setMobileSidebarOpen(false); navigate("/account/workspaces"); }}
                >
                  <span className="menu__item-main"><span className="menu__item-icon"><LayoutGrid /></span><span className="menu__item-label">{t("sidebar.manageMyWorkspaces")}</span></span>
                </button>
              )}
            </div>
          </div>,
          document.body,
        )}

        {navContextMenu && createPortal(
          (() => {
            const ref = navContextMenu.ref;
            const isPinned =
              ref.kind === "route"
                ? pinnedRouteSet.has(ref.id)
                : ref.kind === "command"
                  ? pinnedCommandIds.includes(ref.id)
                  : pinnedViews.some((v) => v.viewsKey === ref.viewsKey && v.viewId === ref.viewId);
            const orderIndex = favoritesOrder.findIndex(
              (entry) => favoriteRefKey(entry) === favoriteRefKey(ref),
            );
            const canMoveUp = orderIndex > 0;
            const canMoveDown = orderIndex >= 0 && orderIndex < favoritesOrder.length - 1;
            const openTarget = navContextMenu.openInNewTabTarget;

            return (
              <div
                ref={navContextMenuRef}
                className="menu menu--actions sidebar-context-menu"
                role="menu"
                style={{
                  top: navContextMenu.top,
                  left: navContextMenu.left,
                  width: SIDEBAR_MENU_WIDTH,
                }}
              >
                <div className="menu__section">
                  <MenuSectionLabel>{navContextMenu.label}</MenuSectionLabel>
                  <MenuRow
                    role="menuitem"
                    icon={isPinned ? <PinOff size={14} /> : <Pin size={14} />}
                    label={
                      isPinned ? t("sidebar.unpinFromFavorites") : t("sidebar.pinToFavorites")
                    }
                    onClick={() => togglePinnedFavorite(ref)}
                  />
                  {(canMoveUp || canMoveDown) && (
                    <>
                      <div className="menu__separator" />
                      {canMoveUp && (
                        <MenuRow
                          role="menuitem"
                          icon={<ArrowUp size={14} />}
                          label="Move up"
                          onClick={() => {
                            moveFavoriteByIndex(orderIndex, -1);
                            setNavContextMenu(null);
                          }}
                        />
                      )}
                      {canMoveDown && (
                        <MenuRow
                          role="menuitem"
                          icon={<ArrowDown size={14} />}
                          label="Move down"
                          onClick={() => {
                            moveFavoriteByIndex(orderIndex, 1);
                            setNavContextMenu(null);
                          }}
                        />
                      )}
                    </>
                  )}
                  {openTarget && (
                    <>
                      <div className="menu__separator" />
                      <MenuRow
                        role="menuitem"
                        icon={<ExternalLink size={14} />}
                        label={t("sidebar.openInNewTab")}
                        onClick={() => {
                          window.open(openTarget, "_blank", "noopener,noreferrer");
                          setNavContextMenu(null);
                        }}
                      />
                    </>
                  )}
                </div>
              </div>
            );
          })(),
          document.body,
        )}

        {operationsDeskMenu && createPortal(
          <div
            ref={operationsDeskMenuRef}
            className="menu menu--actions sidebar-context-menu"
            role="menu"
            style={{
              top: operationsDeskMenu.top,
              left: operationsDeskMenu.left,
              width: SIDEBAR_MENU_WIDTH,
            }}
          >
            <div className="menu__section">
              <MenuSectionLabel>{t("sidebar.operationsDesk")}</MenuSectionLabel>
              <MenuRow
                role="menuitem"
                icon={<EyeOff size={14} />}
                label={t("sidebar.hideOperationsDesk")}
                onClick={() => {
                  setOperationsDeskHidden(true);
                  setOperationsDeskMenu(null);
                }}
              />
            </div>
          </div>,
          document.body,
        )}

        {isMobileNav && (
          <header ref={topbarRef} className="mobile-topbar">
            <button type="button" className="mobile-topbar__workspace"
              title={society?.name ?? t("sidebar.selectWorkspace")}
              aria-label={society?.name ? `${t("sidebar.selectWorkspace")} — ${society.name}` : t("sidebar.selectWorkspace")}
              aria-haspopup="menu" aria-expanded={workspaceOpen}
              onClick={event => { workspaceTriggerRef.current = event.currentTarget; setWorkspaceOpen(value => !value); }}>
              <WorkspaceLogo organization={society} presentation={society?.workspaceBrand ? "full" : "compact"} />
              <span className={`mobile-topbar__workspace-name${society?.workspaceBrand ? " sr-only" : ""}`}>{society?.name ?? t("sidebar.selectWorkspace")}</span>
              <ChevronDown size={12} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="mobile-topbar__search"
              onClick={() => window.dispatchEvent(new Event("kbar:open"))}
              aria-label={t("common.search")}
            >
              <Search size={18} aria-hidden="true" />
            </button>
            <SetupPill variant="topbar" />
            {canSeeFinance && <HideAmountsToggle variant="topbar" />}
            <NotificationBellSafe />
          </header>
        )}
        <HiddenAmountsIndicator />

        <div className="main" id="main-content" role="main" ref={mainRef} tabIndex={-1}>
          <div className="workbench">
            <div className="workbench__panel">
              <DemoBanner />
              <SetupReturnBanner />
              <DeletedWorkspacesBanner />
              <div className="workbench__body">
                <div className="workbench__content" ref={workbenchContentRef}>
                  <Suspense fallback={<WorkbenchPageLoader />}>
                    <PendingInvitations compact />
                    <RouteAccessGate><Outlet /></RouteAccessGate>
                  </Suspense>
                  <GroupBySpotlight />
                </div>
                <InspectorHost onOpenChange={setMobileInspectorOpen} />
              </div>
            </div>
          </div>
        </div>
        {!aiChatHidden && <GlobalAiAssistantSafe />}
        <RecordingBar />
        {isMobileNav && (
          <nav
            className="bottom-nav"
            aria-label={t("sidebar.navigation")}
            aria-hidden={mobileOverlayOpen || undefined}
          >
            {/* Icon size 16px matches twenty's icon.size.md — the CSS also
             * clamps to 16px, but passing it through to the SVG avoids the
             * initial over-render before styles kick in. */}
            {/* Every slot except "More" follows the user's pinned routes — the
             * same list that drives the sidebar, already filtered by module /
             * permission / entity, in their pin order. Nothing is hardcoded
             * (Dashboard included), so the bar is fully user-controlled. Capped
             * at 4 so it stays <= 5 with "More"; extra pins live in the More
             * drawer. Pinned *commands* are actions, not destinations, so they're
             * excluded from the nav bar. */}
            {/* While the More sheet/drawer is open, More is the active tab. */}
            <BottomNavIndicator activeKey={mobileSidebarOpen ? "more" : loc.pathname} pins={[...bottomBarRoutes].join("|")} />
            {orderedPinnedNav.slice(0, 4).map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  tabIndex={mobileOverlayOpen ? -1 : undefined}
                  className={({ isActive }) => `bottom-nav__item${isActive && !mobileSidebarOpen ? " is-active" : ""}`}
                >
                  <Icon size={16} />
                  <span>{getNavItemLabel(item)}</span>
                </NavLink>
              );
            })}
            <button
              type="button"
              className={`bottom-nav__item${mobileSidebarOpen ? " is-active" : ""}`}
              tabIndex={mobileOverlayOpen ? -1 : undefined}
              aria-haspopup="dialog"
              aria-expanded={mobileSidebarOpen}
              onClick={(event) => {
                // iOS doesn't focus a tapped button; focus it so closing the
                // sheet hands focus back here.
                event.currentTarget.focus({ preventScroll: true });
                openSidebar();
              }}
            >
              <Menu size={16} strokeWidth={2} />
              <span>{t("sidebar.more", "More")}</span>
            </button>
          </nav>
        )}
      </div>
    </InspectorProvider>
    </InterfaceModeProvider>
  );
}
