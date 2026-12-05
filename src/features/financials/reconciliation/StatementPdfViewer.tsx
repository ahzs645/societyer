import { useCallback, useEffect, useRef } from "react";
import { FileText } from "lucide-react";
import { PdfPreview, type PdfTextLayerInfo } from "../../../components/PdfPreview";
import { highlightSpans } from "../../intake/highlight";

/** The text a read value came from, to find and highlight in the PDF. */
export type StatementPdfLocator = { page: number; quote: string; key: string };

/**
 * The statement PDF beside the fields it filled in (above them, collapsible,
 * on a phone), with the source of the value being checked highlighted and
 * scrolled into view.
 */
export function StatementPdfViewer({
  blob,
  name,
  locator,
  collapsible,
  open,
  onToggle,
}: {
  blob: Blob;
  name: string;
  locator: StatementPdfLocator | null;
  /** On a phone the PDF sits above the fields and can be folded away. */
  collapsible: boolean;
  open: boolean;
  onToggle: (open: boolean) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const highlight = useCallback((elements: HTMLElement[], text: string[], { focus }: PdfTextLayerInfo) => {
    const first = highlightSpans(elements, text, locator?.quote);
    if (focus) first?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [locator?.quote]);
  // A phone brings the folded PDF back when a value's source is asked for.
  useEffect(() => {
    if (collapsible && locator) host.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [collapsible, locator]);
  const preview = (
    <div className="recon-pdf__preview">
      <PdfPreview blob={blob} pageNumber={locator?.page} focusKey={locator?.key} onTextLayerReady={highlight} testId="statement-pdf-preview" />
    </div>
  );
  if (!collapsible) {
    return (
      <div className="recon-pdf__viewer" role="region" aria-label="Statement PDF" ref={host}>
        {preview}
      </div>
    );
  }
  return (
    <div ref={host}>
      <details className="recon-pdf__viewer recon-pdf__viewer--sheet" open={open} onToggle={(event) => onToggle(event.currentTarget.open)}>
        <summary className="recon-pdf__summary">
          <FileText size={14} aria-hidden="true" />
          <span className="recon-pdf__summary-name">{name}</span>
          <span className="muted recon-pdf__summary-hint">{open ? "Hide PDF" : "Show PDF"}</span>
        </summary>
        {open && preview}
      </details>
    </div>
  );
}
