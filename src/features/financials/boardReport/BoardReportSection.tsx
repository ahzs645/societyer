import { createContext, useContext, useEffect, useId, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useIsMobile } from "../../../lib/useIsMobile";

/** True while the browser prints: every section opens so the printout is complete. */
const PrintingContext = createContext(false);

export function BoardReportPrintProvider({ children }: { children: ReactNode }) {
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    const before = () => setPrinting(true);
    const after = () => setPrinting(false);
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
    };
  }, []);
  return <PrintingContext.Provider value={printing}>{children}</PrintingContext.Provider>;
}

/**
 * One section of the board report: a heading that opens and closes it, a
 * line saying what it covers (period and basis), the section's own actions,
 * and its body. Every section starts open on wider screens; on phones the
 * first `openOnPhone` sections start open and the rest show their one-line
 * summary until opened. Printing opens them all.
 */
export function BoardReportSection({
  id,
  title,
  basis,
  summary,
  actions,
  openOnPhone = false,
  children,
}: {
  id: string;
  title: string;
  /** What the figures cover: "Apr 1 – Nov 30, 2026 · posted entries, accrual basis". */
  basis: ReactNode;
  /** One line shown while the section is closed. */
  summary?: ReactNode;
  actions?: ReactNode;
  openOnPhone?: boolean;
  children: ReactNode;
}) {
  const isMobile = useIsMobile();
  const printing = useContext(PrintingContext);
  const [choice, setChoice] = useState<boolean | null>(null);
  const open = printing || (choice ?? (!isMobile || openOnPhone));
  const bodyId = useId();
  return (
    <section className={`card board-section${open ? " is-open" : ""}`} aria-labelledby={`${id}-title`} id={id}>
      <div className="card__head board-section__head">
        <div className="board-section__titles">
          <h2 className="card__title board-section__title" id={`${id}-title`}>
            <button type="button" className="board-section__toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => setChoice(!open)}>
              <ChevronDown size={16} className="board-section__chevron" aria-hidden="true" />
              {title}
            </button>
          </h2>
          <span className="card__subtitle board-section__basis">{basis}</span>
          {!open && summary && <span className="board-section__summary">{summary}</span>}
        </div>
        {open && actions && <div className="board-section__actions">{actions}</div>}
      </div>
      <div className="card__body board-section__body" id={bodyId} hidden={!open}>
        {open && children}
      </div>
    </section>
  );
}
