/** Citation previews stay local. Only the explicit source links leave the app. */
import {
  forwardRef,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { BookMarked, Check, Copy, ExternalLink, X } from "lucide-react";
import { citationHighlightUrl, formatCitationLabel, safePublisherUrl, type CitationReference } from "@ahzs645/legalkit/citations";
import { CitationDetails, CitationSourceLink } from "@ahzs645/legalkit/citation-react";
import { floatingLayerProps, swallowFollowingClick } from "../lib/floatingLayer";
import { useFloatingLayerStack } from "../lib/overlayStack";
import { useDialogFocus } from "../lib/useDialogFocus";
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
  maxHeight: number;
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
  pinned: boolean,
): PopoverPosition {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const maxLeft = Math.max(
    VIEWPORT_MARGIN,
    vw - popoverRect.width - VIEWPORT_MARGIN,
  );
  // Hover must never cover the badge and intercept its first click. After
  // activation, allow the panel to use the full height of a short screen.
  const available = Math.max(anchorRect.top, vh - anchorRect.bottom) - TOOLTIP_GAP - VIEWPORT_MARGIN;
  const maxHeight = Math.min(vh - 2 * VIEWPORT_MARGIN, pinned ? vh : available);
  const height = Math.min(popoverRect.height, maxHeight);
  const maxTop = Math.max(VIEWPORT_MARGIN, vh - height - VIEWPORT_MARGIN);

  const centeredLeft =
    anchorRect.left + anchorRect.width / 2 - popoverRect.width / 2;
  const left = clamp(centeredLeft, VIEWPORT_MARGIN, maxLeft);

  const aboveTop = anchorRect.top - height - TOOLTIP_GAP;
  const belowTop = anchorRect.bottom + TOOLTIP_GAP;
  const fitsAbove = aboveTop >= VIEWPORT_MARGIN;
  const fitsBelow =
    belowTop + height <= vh - VIEWPORT_MARGIN;
  const hasMoreRoomAbove = anchorRect.top > vh - anchorRect.bottom;
  const preferredTop =
    fitsAbove || (!fitsBelow && hasMoreRoomAbove) ? aboveTop : belowTop;
  const top = clamp(preferredTop, VIEWPORT_MARGIN, maxTop);

  // Build an invisible "bridge" rectangle between the trigger and the
  // popover so the popover stays open while the cursor crosses the gap.
  const popoverBottom = top + height;
  let bridge: HoverBridge | undefined;
  if (!pinned && (popoverBottom <= anchorRect.top || anchorRect.bottom <= top)) {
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

  return { top, left, bridge, maxHeight };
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

/** Hover previews the source. Activation keeps it open and moves focus inside. */
export function CitationBadge(props: CitationBadgeProps) {
  const legacyCitation = props.citation ?? getRegulatoryCitation(props.citationId);
  const citation = props.reference ?? (legacyCitation && toCitationReference(legacyCitation));
  const [mode, setMode] = useState<"preview" | "pinned" | null>(null);
  const [position, setPosition] = useState<PopoverPosition | null>(null);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const popoverId = useId();
  const open = mode !== null && Boolean(citation);
  const pinned = open && mode === "pinned";
  const { isTop, panel } = useFloatingLayerStack(open);
  const popoverRef = useDialogFocus<HTMLDivElement>(pinned, () => setMode(null));

  const clearCloseTimer = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const preview = (event: ReactPointerEvent) => {
    if (event.pointerType !== "mouse" || pinned || document.querySelector(".citation-popover[data-pinned]")) return;
    clearCloseTimer();
    setMode("preview");
  };

  const scheduleHide = () => {
    clearCloseTimer();
    if (!pinned) {
      closeTimerRef.current = setTimeout(() => setMode((current) => current === "preview" ? null : current), HIDE_DELAY_MS);
    }
  };

  useEffect(() => clearCloseTimer, []);

  useLayoutEffect(() => {
    if (!open) return;
    const anchor = anchorRef.current;
    const popover = popoverRef.current;
    if (!anchor || !popover) return;
    const update = () => {
      setPosition(computePosition(anchor.getBoundingClientRect(), popover.getBoundingClientRect(), pinned));
    };
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || anchor.contains(event.target) || popover.contains(event.target)) return;
      if (pinned && isTop()) swallowFollowingClick({ onlyBackdrops: true });
      setMode(null);
    };
    const escape = (event: KeyboardEvent) => {
      // A preview has no focus of its own. Dismiss it before a parent drawer.
      if (event.key !== "Escape" || !isTop()) return;
      event.preventDefault();
      event.stopPropagation();
      setMode(null);
    };

    update();
    const observer = new ResizeObserver(update);
    observer.observe(popover);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open, pinned, isTop, popoverRef]);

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

  const classes = ["citation-badge"];
  if (props.iconOnly) classes.push("citation-badge--icon-only");
  if (props.className) classes.push(props.className);

  return (
    <>
      <button
        type="button"
        ref={anchorRef}
        className={classes.join(" ")}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label={
          props.iconOnly ? `Citation: ${citation.label ?? citation.instrument}` : undefined
        }
        onPointerEnter={preview}
        onPointerLeave={scheduleHide}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          clearCloseTimer();
          // Safari does not focus a button on tap. Remember the return target.
          event.currentTarget.focus({ preventScroll: true });
          setMode(pinned ? null : "pinned");
        }}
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
            pinned={pinned}
            zIndex={panel?.zIndex}
            onPointerEnter={preview}
            onPointerLeave={scheduleHide}
            onClose={() => setMode(null)}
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
  pinned: boolean;
  zIndex: CSSProperties["zIndex"];
  onPointerEnter: (event: ReactPointerEvent) => void;
  onPointerLeave: () => void;
  onClose: () => void;
}

const CitationPopover = forwardRef<HTMLDivElement, CitationPopoverProps>(
  function CitationPopover(
    { id, citation, position, pinned, zIndex, onPointerEnter, onPointerLeave, onClose },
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
            onPointerEnter={onPointerEnter}
            onPointerLeave={onPointerLeave}
            style={{
              zIndex,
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
          {...floatingLayerProps}
          role="dialog"
          aria-label={`Citation: ${formatCitationLabel(citation)}`}
          tabIndex={-1}
          className="citation-popover"
          data-pinned={pinned || undefined}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onPointerEnter={onPointerEnter}
          onPointerLeave={onPointerLeave}
          style={{
            zIndex,
            top: position?.top ?? 0,
            left: position?.left ?? 0,
            maxHeight: position?.maxHeight,
            visibility: position ? "visible" : "hidden",
          }}
        >
          <button type="button" className="citation-popover__close" aria-label="Close citation" onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </button>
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
