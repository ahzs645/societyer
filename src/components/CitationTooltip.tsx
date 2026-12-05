/**
 * CitationTooltip
 * ---------------
 * Hover/focus popover that surfaces a regulatory citation — the rule's
 * source label, the exact quoted text of the section, a caveat where one
 * applies, and a deep link out to the authoritative source (BC Laws,
 * justice.gc.ca, CRA, etc.).
 *
 * Designed to live next to compliance UI like <Flag>, where the surface
 * copy summarises an issue ("No PIPA privacy policy on file.") and the
 * citation chip lets the user jump from "what is wrong" to "here is the
 * rule that says so."
 *
 * Why not reuse <Tooltip>?
 *   The shared <Tooltip> uses `pointer-events: none` so content is read-only
 *   — you can't click a link inside it. This component uses a portal
 *   popover with a close timer, matching the hoverable "Cite" pattern from
 *   the nutrition webapp at /Users/ahmadjalil/Downloads/home-project/webapp.
 */

import {
  forwardRef,
  KeyboardEvent as ReactKeyboardEvent,
  ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { BookMarked, Check, Copy, ExternalLink } from "lucide-react";
import { citationHighlightUrl, formatCitationLabel, safePublisherUrl, type CitationReference } from "@ahzs645/legalkit/citations";
import { CitationDetails, CitationSourceLink } from "@ahzs645/legalkit/citation-react";
import {
  copyTextToClipboard,
  getRegulatoryCitation,
  toCitationReference,
  type RegulatoryCitation,
} from "../lib/regulatoryCitations";

const VIEWPORT_MARGIN = 8;
const TOOLTIP_GAP = 8;
const HIDE_DELAY_MS = 250;

interface PopoverPosition {
  top: number;
  left: number;
  bridge?: HoverBridge;
}

interface HoverBridge {
  top: number;
  left: number;
  width: number;
  height: number;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function computePosition(
  anchorRect: DOMRect,
  popoverRect: DOMRect,
): PopoverPosition {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const maxLeft = Math.max(
    VIEWPORT_MARGIN,
    vw - popoverRect.width - VIEWPORT_MARGIN,
  );
  const maxTop = Math.max(
    VIEWPORT_MARGIN,
    vh - popoverRect.height - VIEWPORT_MARGIN,
  );

  const centeredLeft =
    anchorRect.left + anchorRect.width / 2 - popoverRect.width / 2;
  const left = clamp(centeredLeft, VIEWPORT_MARGIN, maxLeft);

  const aboveTop = anchorRect.top - popoverRect.height - TOOLTIP_GAP;
  const belowTop = anchorRect.bottom + TOOLTIP_GAP;
  const fitsAbove = aboveTop >= VIEWPORT_MARGIN;
  const fitsBelow =
    belowTop + popoverRect.height <= vh - VIEWPORT_MARGIN;
  const hasMoreRoomAbove = anchorRect.top > vh - anchorRect.bottom;
  const preferredTop =
    fitsAbove || (!fitsBelow && hasMoreRoomAbove) ? aboveTop : belowTop;
  const top = clamp(preferredTop, VIEWPORT_MARGIN, maxTop);

  // Build an invisible "bridge" rectangle between the trigger and the
  // popover so the popover stays open while the cursor crosses the gap.
  const popoverBottom = top + popoverRect.height;
  let bridge: HoverBridge | undefined;
  if (popoverBottom <= anchorRect.top || anchorRect.bottom <= top) {
    const gapTop =
      popoverBottom <= anchorRect.top ? popoverBottom : anchorRect.bottom;
    const gapBottom =
      popoverBottom <= anchorRect.top ? anchorRect.top : top;
    const bridgeLeft = clamp(
      Math.min(anchorRect.left, left) - VIEWPORT_MARGIN,
      0,
      vw,
    );
    const bridgeRight = clamp(
      Math.max(anchorRect.right, left + popoverRect.width) + VIEWPORT_MARGIN,
      0,
      vw,
    );
    bridge = {
      top: gapTop,
      left: bridgeLeft,
      width: Math.max(0, bridgeRight - bridgeLeft),
      height: Math.max(0, gapBottom - gapTop),
    };
  }

  return { top, left, bridge };
}

type CitationInput =
  | { citationId: string; citation?: never; reference?: never }
  | { citation: RegulatoryCitation; citationId?: never; reference?: never }
  | { reference: CitationReference; citation?: never; citationId?: never };

type CitationBadgeProps = CitationInput & {
  /** Custom trigger label. Defaults to the section or source label. */
  label?: ReactNode;
  /** Compact mode — icon only. */
  iconOnly?: boolean;
  className?: string;
};

/**
 * Inline badge that reveals a citation popover on hover / focus.
 */
export function CitationBadge(props: CitationBadgeProps) {
  const legacyCitation = props.citation ?? getRegulatoryCitation(props.citationId);
  const citation = props.reference ?? (legacyCitation && toCitationReference(legacyCitation));
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<PopoverPosition | null>(null);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const popoverId = useId();

  const clearCloseTimer = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const show = () => {
    clearCloseTimer();
    if (!open) setPosition(null);
    setOpen(true);
  };

  const scheduleHide = () => {
    clearCloseTimer();
    closeTimerRef.current = setTimeout(() => setOpen(false), HIDE_DELAY_MS);
  };

  useEffect(() => clearCloseTimer, []);

  useLayoutEffect(() => {
    if (!open) return;

    const update = () => {
      if (!anchorRef.current || !popoverRef.current) return;
      setPosition(
        computePosition(
          anchorRef.current.getBoundingClientRect(),
          popoverRef.current.getBoundingClientRect(),
        ),
      );
    };

    const frameId = requestAnimationFrame(update);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);

    return () => {
      cancelAnimationFrame(frameId);
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open, citation?.sourceId]);

  if (!citation) {
    // Unknown id — fail soft with a subtle marker so pages don't break.
    return (
      <span
        className="citation-badge citation-badge--missing"
        title={`Missing citation: ${props.citationId ?? "unknown"}`}
      >
        <BookMarked size={11} aria-hidden="true" />
        <span>citation?</span>
      </span>
    );
  }

  const label = props.label ?? (legacyCitation
    ? formatCitationLabel({ instrument: citation.instrument, provision: citation.provision })
    : formatCitationLabel(citation));

  const onKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Escape") {
      clearCloseTimer();
      setOpen(false);
    }
  };

  const classes = ["citation-badge"];
  if (props.iconOnly) classes.push("citation-badge--icon-only");
  if (props.className) classes.push(props.className);

  return (
    <>
      <button
        type="button"
        ref={anchorRef}
        className={classes.join(" ")}
        aria-describedby={open ? popoverId : undefined}
        aria-label={
          props.iconOnly ? `Citation: ${citation.label ?? citation.instrument}` : undefined
        }
        onMouseEnter={show}
        onMouseLeave={scheduleHide}
        onFocus={show}
        onBlur={scheduleHide}
        onClick={() => {
          const href = citationHighlightUrl(citation);
          if (href) window.open(href, "_blank", "noopener,noreferrer");
          else show();
        }}
        onKeyDown={onKeyDown}
      >
        <BookMarked size={11} aria-hidden="true" />
        {!props.iconOnly && <span>{label}</span>}
      </button>
      {open &&
        createPortal(
          <CitationPopover
            id={popoverId}
            ref={popoverRef}
            citation={citation}
            position={position}
            onMouseEnter={show}
            onMouseLeave={scheduleHide}
          />,
          document.body,
        )}
    </>
  );
}

interface CitationPopoverProps {
  id: string;
  citation: CitationReference;
  position: PopoverPosition | null;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}

const CitationPopover = forwardRef<HTMLDivElement, CitationPopoverProps>(
  function CitationPopover(
    { id, citation, position, onMouseEnter, onMouseLeave },
    ref,
  ) {
    const highlightUrl = citationHighlightUrl(citation);
    const historicalUrl = safePublisherUrl(citation.pointInTimeUrl);
    const [copied, setCopied] = useState(false);
    const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(
      () => () => {
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      },
      [],
    );

    const handleCopy = async () => {
      if (!highlightUrl || !(await copyTextToClipboard(highlightUrl))) return;
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1500);
    };

    return (
      <>
        {position?.bridge &&
        position.bridge.width > 0 &&
        position.bridge.height > 0 ? (
          <div
            aria-hidden="true"
            className="citation-popover__bridge"
            onMouseEnter={onMouseEnter}
            onMouseLeave={onMouseLeave}
            style={{
              top: position.bridge.top,
              left: position.bridge.left,
              width: position.bridge.width,
              height: position.bridge.height,
            }}
          />
        ) : null}
        <div
          id={id}
          ref={ref}
          role="tooltip"
          className="citation-popover"
          onMouseEnter={onMouseEnter}
          onMouseLeave={onMouseLeave}
          style={{
            top: position?.top ?? 0,
            left: position?.left ?? 0,
            visibility: position ? "visible" : "hidden",
          }}
        >
          <CitationDetails
            citation={citation}
            summaryLabel="Rule summary."
            icon={<BookMarked size={12} aria-hidden="true" />}
            classes={{
              source: "citation-popover__source",
              quote: "citation-popover__quote",
              summary: "citation-popover__quote--summary",
              caveat: "citation-popover__caveat",
              meta: "citation-popover__meta",
            }}
          />
          {(highlightUrl || historicalUrl) && (
            <div className="citation-popover__actions">
              {highlightUrl && (
                <>
                  <CitationSourceLink className="citation-popover__copy citation-popover__copy--primary" href={highlightUrl}>
                    Open source
                    <ExternalLink size={11} aria-hidden="true" />
                  </CitationSourceLink>
                  <button
                    type="button"
                    className="citation-popover__copy"
                    onClick={handleCopy}
                    aria-live="polite"
                    aria-label={copied ? "Highlight link copied to clipboard" : "Copy highlight link to clipboard"}
                  >
                    {copied ? <><Check size={11} aria-hidden="true" /> Copied!</> : <><Copy size={11} aria-hidden="true" /> Copy link</>}
                  </button>
                </>
              )}
              {historicalUrl && historicalUrl !== citation.publisherUrl && (
                <CitationSourceLink
                  className="citation-popover__link citation-popover__link--muted"
                  href={historicalUrl}
                >
                  Point-in-time
                  <ExternalLink size={11} aria-hidden="true" />
                </CitationSourceLink>
              )}
            </div>
          )}
        </div>
      </>
    );
  },
);
