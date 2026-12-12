import { Sparkles } from "lucide-react";
import { InfoPopover } from "../components/InfoPopover";
import { ReactNode, useState, createElement, useLayoutEffect, useRef } from "react";
import { Link, useLocation } from "react-router-dom";
import { EmptyState, TintedIconTile } from "../components/ui";
import { useToast } from "../components/Toast";
import { setStoredSocietyId, useSociety } from "../hooks/useSociety";
import { canSeedDemoData, maintenanceErrorMessage, seedDemoSociety } from "../lib/maintenanceApi";
import { getRouteIdentity, resolveRouteIdentity, type IconTone } from "../lib/routeIdentity";
import { isStaticDemoRuntime } from "../lib/staticRuntime";
import { getRuntimeMode } from "../lib/runtimeMode";
import { useTranslation } from "react-i18next";
import { translateNavLabel } from "../i18n/navLabels";
import { useDocumentTitle } from "../lib/documentTitle";
import { mobileCardMediaQuery } from "../lib/breakpoints";
import { PageSkeleton, type PageSkeletonVariant } from "../components/PageSkeleton";
import { Breadcrumbs, useRouteBreadcrumbs, type Crumb } from "../components/Breadcrumbs";

// The society-loading placeholder shown while `useSociety()` is undefined.
// Extracted so the ~86 page guards share one element instead of hand-rolling
// `<div className="page">Loading…</div>` (previously split between "…" and "...").
// It draws the page's outline (header, stats, rows) rather than bare text and
// announces "Loading <page>…" once to assistive tech.
export function PageLoading({ variant = "table", label }: { variant?: PageSkeletonVariant; label?: string } = {}) {
  const location = useLocation();
  const { t } = useTranslation();
  const identity = resolveRouteIdentity(location.pathname);
  const pageName = label ?? (identity ? translateNavLabel(t, identity.label) : null);
  return (
    <div className="page">
      <PageSkeleton variant={variant} label={pageName ? `Loading ${pageName}…` : "Loading…"} />
    </div>
  );
}

export function SeedPrompt() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const showDemoSeed = (isStaticDemoRuntime() || getRuntimeMode() === "local-indexeddb") && canSeedDemoData();
  return (
    <div className="page">
      <EmptyState
        icon={<Sparkles size={20} />}
        title="No society yet"
        action={
          showDemoSeed ? (
            <button
              className="btn btn--accent"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const result = await seedDemoSociety();
                  setStoredSocietyId(result.societyId);
                  toast.success("Demo society seeded");
                } catch (error) {
                  toast.error(maintenanceErrorMessage(error));
                } finally {
                  setBusy(false);
                }
              }}
            >
              <Sparkles size={14} /> {busy ? "Seeding..." : "Seed demo society"}
            </button>
          ) : (
            <Link className="btn btn--accent" to="/app/society/new">
              Create society
            </Link>
          )
        }
      >
        {showDemoSeed ? (
          <>
            Click below to load <strong>Riverside Community Society</strong>, a fictional BC
            non-profit used to showcase the app. You can wipe it any time.
          </>
        ) : (
          <>Create a local society workspace to start storing records and documents.</>
        )}
      </EmptyState>
    </div>
  );
}

export function PageHeader({
  title,
  subtitle,
  icon,
  iconColor,
  routeKey,
  actions,
  info,
  breadcrumbs,
  eyebrow,
  leading,
  status,
}: {
  /**
   * Breadcrumb trail. Omit to derive it from the route (detail pages get
   * "Section › List › Record"); pass `false` to suppress it, or an explicit
   * list to override.
   */
  breadcrumbs?: Crumb[] | false;
  title: ReactNode;
  subtitle?: ReactNode;
  /** Background that would otherwise be a paragraph under the header; shown from an ⓘ beside the title. */
  info?: ReactNode;
  /** Fallback icon when the registry has no entry for this route. */
  icon?: ReactNode;
  /** Fallback color when the registry has no entry for this route. */
  iconColor?: IconTone;
  /** Override the auto-detected route. Usually omit — the current pathname is used. */
  routeKey?: string;
  actions?: ReactNode;
  /** A small label over the title naming what kind of record it is ("Buyer"). */
  eyebrow?: ReactNode;
  /** A control before the title, on its row, such as a detail page's Back arrow on phones. */
  leading?: ReactNode;
  /** A small indicator after the title (and its ⓘ), on the same line, such as how fresh the page's data is. */
  status?: ReactNode;
}) {
  // Auto-resolve from the current location so every page reads its identity
  // from the registry, even ones that haven't been migrated. Registry wins
  // over manual `icon`/`iconColor` whenever the route is registered — so the
  // sidebar and the page header can never disagree.
  const location = useLocation();
  const identity = routeKey
    ? getRouteIdentity(routeKey)
    : resolveRouteIdentity(location.pathname);

  const { t } = useTranslation();
  // A page titled with its sidebar label shows the same translated words as
  // the sidebar; record names and other free text are left as written.
  const displayTitle = typeof title === "string" ? translateNavLabel(t, title) : title;
  const organization = useSociety();
  useDocumentTitle(
    typeof displayTitle === "string"
      ? displayTitle
      : identity
        ? translateNavLabel(t, identity.label)
        : null,
    organization?.name,
  );

  const resolvedIcon = identity
    ? createElement(identity.icon, { size: 16 })
    : icon;
  const headerRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  usePhoneHeaderActionsFit(headerRef, actionsRef, Boolean(actions));
  const resolvedTone: IconTone = identity?.color ?? iconColor ?? "blue";
  // Detail pages (a path below a registered list route) get a derived trail;
  // an explicit routeKey marks a page as its own destination.
  const derivedCrumbs = useRouteBreadcrumbs(location.pathname, displayTitle, organization);
  const crumbs = breadcrumbs === false ? null : breadcrumbs ?? (routeKey ? null : derivedCrumbs);

  return (
    <div className={`page__header${crumbs ? " page__header--with-crumbs" : ""}`} ref={headerRef}>
      <div className="page__header-main">
        {leading && <div className="page__leading">{leading}</div>}
        <div className="page__intro">
          {crumbs && crumbs.length > 0 && <Breadcrumbs items={crumbs} />}
          {eyebrow && <p className="page__eyebrow">{eyebrow}</p>}
          {info || status ? (
            // The ⓘ and any status sit beside the heading, not inside it, so
            // the heading's accessible name stays the page title.
            <div className="page__title-row">
              <h1 className="page__title">
              {resolvedIcon && (
                <TintedIconTile tone={resolvedTone} size="md" className="page__icon">
                  {resolvedIcon}
                </TintedIconTile>
              )}
              <span className="page__title-text">{displayTitle}</span>
            </h1>
              {info && <InfoPopover label={`About ${typeof displayTitle === "string" ? displayTitle : "this page"}`}>{info}</InfoPopover>}
              {status && <span className="page__status">{status}</span>}
            </div>
          ) : (
            <h1 className="page__title">
            {resolvedIcon && (
              <TintedIconTile tone={resolvedTone} size="md" className="page__icon">
                {resolvedIcon}
              </TintedIconTile>
            )}
            <span className="page__title-text">{displayTitle}</span>
          </h1>
          )}
          {subtitle && <p className="page__subtitle">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="page__actions" ref={actionsRef}>{actions}</div>}
    </div>
  );
}

/** Room the title keeps beside inline actions (icon tile + a short name). */
const PHONE_HEADER_MIN_TITLE = 140;
/**
 * Width the title row needs so its longest word never breaks mid-word
 * ("Communica-tions"): icon tile + gap + longest word (+ the ⓘ beside it).
 */
function titleWordRoom(header: HTMLElement): number {
  const text = header.querySelector<HTMLElement>(".page__title-text");
  if (!text) return 0;
  const words = (text.textContent ?? "").split(/\s+/).filter(Boolean);
  if (words.length === 0) return 0;
  const canvas = (titleWordRoom as { canvas?: HTMLCanvasElement }).canvas ??= document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) return 0;
  const style = getComputedStyle(text);
  context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const longest = Math.max(...words.map((word) => context.measureText(word).width));
  const title = header.querySelector<HTMLElement>(".page__title");
  const icon = header.querySelector<HTMLElement>(".page__icon");
  const gap = title ? parseFloat(getComputedStyle(title).columnGap) || 0 : 0;
  const info = header.querySelector<HTMLElement>(".page__title-row > .info-popover__trigger, .page__title-row > * > .info-popover__trigger");
  return Math.ceil(longest + (icon ? icon.offsetWidth + gap : 0) + (info ? info.offsetWidth + 6 : 0)) + 2;
}

/** Past this many, bare icons stop being recognisable — keep labels and wrap. */
const PHONE_HEADER_MAX_ICON_ACTIONS = 3;

/**
 * Phones: put the page actions on the title's row, right-aligned. If they
 * don't fit at full size, icon buttons drop their text ("+ New member" →
 * "+", label kept for assistive tech) — at most three of them, since a
 * longer row of bare icons stops being readable; otherwise, or if even that
 * doesn't fit, they wrap under the title as before. Sets `data-actions-fit` on the
 * header ("inline" | "compact" | "wrap") before paint, and re-measures when
 * the header is resized or the actions change.
 */
function usePhoneHeaderActionsFit(
  headerRef: React.RefObject<HTMLDivElement | null>,
  actionsRef: React.RefObject<HTMLDivElement | null>,
  hasActions: boolean,
) {
  useLayoutEffect(() => {
    const header = headerRef.current;
    const actions = actionsRef.current;
    if (!header || !actions || !hasActions) return;
    const media = window.matchMedia(mobileCardMediaQuery);
    let lastWidth = -1;
    const measure = (force = false) => {
      if (!media.matches) {
        delete header.dataset.actionsFit;
        lastWidth = -1;
        return;
      }
      const style = getComputedStyle(header);
      const width = header.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      if (!force && width === lastWidth) return;
      lastWidth = width;
      // Reserve room for the title: at least its longest word (so it never
      // breaks mid-word) and, for long titles, about two lines beside the
      // actions. Otherwise the actions compact or wrap under the title.
      const titleText = header.querySelector<HTMLElement>(".page__title-text");
      let titleRoom = Math.max(PHONE_HEADER_MIN_TITLE, titleWordRoom(header));
      // A detail page with a Back arrow before its title reads like an app bar:
      // the arrow and the actions frame the title, which wraps between them and
      // keeps most of the row, so the actions drop their words before they
      // would wrap below it.
      const leading = header.querySelector<HTMLElement>(".page__leading");
      if (leading) {
        const main = header.querySelector<HTMLElement>(".page__header-main");
        titleRoom = Math.max(titleRoom, width * 0.6) + leading.offsetWidth + (main ? parseFloat(getComputedStyle(main).columnGap) || 0 : 0);
      } else if (titleText) {
        const previous = titleText.style.whiteSpace;
        titleText.style.whiteSpace = "nowrap";
        const natural = titleText.getBoundingClientRect().width;
        titleText.style.whiteSpace = previous;
        const icon = header.querySelector<HTMLElement>(".page__icon")?.getBoundingClientRect().width ?? 0;
        titleRoom = Math.max(titleRoom, Math.min(natural, natural / 2 + 24) + icon + 8);
      }
      // Right-aligned controls can spill left of a shrinking flex box.
      // Measure the entire group and check the actual title lines as well.
      const fits = () => {
        const bounds = actions.getBoundingClientRect();
        const start = Array.from(actions.children).reduce((left, child) => {
          const box = child.getBoundingClientRect();
          return box.width ? Math.min(left, box.left) : left;
        }, bounds.left);
        if (Math.max(actions.scrollWidth, bounds.right - start) + 8 + titleRoom > width) return false;
        if (!titleText) return true;
        const range = document.createRange();
        range.selectNodeContents(titleText);
        return Array.from(range.getClientRects()).every((line) => line.right + 4 <= start);
      };
      header.dataset.actionsFit = "inline";
      if (fits()) return;
      const iconActions = actions.querySelectorAll(":is(.btn, .btn-action):has(> svg)").length;
      if (iconActions <= PHONE_HEADER_MAX_ICON_ACTIONS) {
        header.dataset.actionsFit = "compact";
        if (fits()) return;
      }
      header.dataset.actionsFit = "wrap";
    };
    measure(true);
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => measure());
    resize?.observe(header);
    // Buttons appear/disappear or relabel, and record titles arrive, as data loads.
    const mutations = new MutationObserver(() => measure(true));
    mutations.observe(header, { childList: true, subtree: true, characterData: true });
    const onMedia = () => measure(true);
    media.addEventListener("change", onMedia);
    document.fonts?.addEventListener("loadingdone", onMedia);
    return () => {
      document.fonts?.removeEventListener("loadingdone", onMedia);
      resize?.disconnect();
      mutations.disconnect();
      media.removeEventListener("change", onMedia);
      delete header.dataset.actionsFit;
    };
  }, [headerRef, actionsRef, hasActions]);
}
