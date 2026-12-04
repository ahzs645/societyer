import { Money } from "../../../components/Money";
import type { ReconPeriod, StatementBooks } from "./types";

/**
 * Phones: the two differences that decide whether a statement can be
 * completed, pinned to the top of the page while the lists scroll under it.
 * Hidden on wider screens, where the banner and the books summary sit side
 * by side with the lists.
 */
export function StatementStickySummary({ period, books }: { period: ReconPeriod; books: StatementBooks | null }) {
  const statementOff = period.differenceCents !== 0;
  const booksOff = Boolean(books && books.differenceCents !== 0);
  return (
    <div className="recon-sticky" role="status" aria-label="Reconciliation differences">
      <div className={`recon-sticky__figure${statementOff ? " is-off" : " is-zero"}`}>
        <span className="recon-sticky__label">Ticked off</span>
        <Money cents={period.differenceCents} signDisplay="exceptZero" />
      </div>
      {books && (
        <div className={`recon-sticky__figure${booksOff ? " is-off" : " is-zero"}`}>
          <span className="recon-sticky__label">Books</span>
          <Money cents={books.differenceCents} signDisplay="exceptZero" />
        </div>
      )}
      <span className="recon-sticky__hint">
        {period.effectiveStatus === "out_of_balance" ? "Completed, no longer matches" : period.status !== "in_progress" ? "Completed" :statementOff || booksOff ? (books ? "Both must be $0.00 to complete" : "Must be $0.00 to complete") : "Ready to complete"}
      </span>
    </div>
  );
}
