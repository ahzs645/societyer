/**
 * The one way to show a journal entry's number ("JE-000123") and to link to
 * an entry by it, wherever an entry is named: the journal entries list and
 * panel, the general ledger and its panel, statement drill-downs, the bill,
 * invoice, payroll, transaction and reconciliation screens, the books change
 * log and reversal links (shared/journalNumbers.ts).
 *
 * An entry with no number yet (until the workspace's existing entries are
 * numbered in Books settings) shows its fallback, never a made-up number.
 */
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "convex/react";
import { ReportControl } from "./FinanceReportControls";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useSociety } from "../../../hooks/useSociety";
import { journalNumberOf } from "../../../../shared/journalNumbers";

/** The journal entries page with this entry's panel open. */
export const journalEntryHref = (id: string) => `/app/financials/journal-entries?entry=${encodeURIComponent(id)}`;
/** The journal entries page opening the entry with this number. */
export const journalNumberHref = (number: string) => `/app/financials/journal-entries?number=${encodeURIComponent(number)}`;

/** An entry's number in tabular figures, or nothing while it has none. */
export function JournalNumber({ number, className }: { number?: string | null; className?: string }) {
  const value = journalNumberOf({ entryNumber: number });
  if (!value) return null;
  return <span className={className ? `journal-number ${className}` : "journal-number"}>{value}</span>;
}

/**
 * The numbers of these entries, by id: this workspace's numbered entries only.
 * Undefined while loading; skipped when there is nothing to look up.
 */
export function useJournalEntryNumbers(ids: ReadonlyArray<string | null | undefined>): ReadonlyMap<string, string> | undefined {
  const society = useSociety();
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)).map(String))].sort();
  const rows = useQuery(
    api.accounting.journalEntryNumbers,
    society && wanted.length ? { societyId: society._id, ids: wanted as Id<"journalEntries">[] } : "skip",
  ) as Array<{ entryId: string; entryNumber: string }> | undefined;
  if (!wanted.length) return EMPTY;
  if (!rows) return undefined;
  return new Map(rows.map((row) => [row.entryId, row.entryNumber]));
}

const EMPTY: ReadonlyMap<string, string> = new Map();

/**
 * "Go to an entry by its number" for the general ledger's filters: Enter
 * looks the number up in this workspace and opens the entry; a number with no
 * entry says so under the box.
 */
export function JournalNumberFinder({ onFound }: { onFound: (entryId: string) => void }) {
  const society = useSociety();
  const [text, setText] = useState("");
  const [sought, setSought] = useState<string | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const found = useQuery(
    api.accounting.findJournalEntryByNumber,
    society && sought ? { societyId: society._id, number: sought } : "skip",
  ) as { entryId: string } | null | undefined;
  useEffect(() => {
    if (!sought || found === undefined) return;
    if (found) onFound(found.entryId);
    setMissing(found ? null : sought);
    setSought(null);
  }, [sought, found, onFound]);
  const go = () => {
    const value = text.trim();
    setMissing(null);
    if (value) setSought(value.slice(0, 40));
  };
  return (
    <ReportControl label="Go to entry">
      <input
        className="input journal-number-finder"
        placeholder="JE-000123"
        value={text}
        enterKeyHint="go"
        aria-describedby={missing ? "journal-number-finder-missing" : undefined}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") go();
        }}
      />
      {missing && <span id="journal-number-finder-missing" className="field__error" role="status">No entry {missing} in these books.</span>}
    </ReportControl>
  );
}

/**
 * A link to a journal entry, named by its number ("JE-000123", or "Reverses
 * JE-000100" with a prefix). Pass `number` when the screen has it; otherwise
 * it is looked up. Until a number is known the link reads `fallback`.
 */
export function JournalEntryLink({ entryId, number, prefix, fallback = "Journal entry", className }: {
  entryId: string;
  number?: string | null;
  prefix?: string;
  fallback?: string;
  className?: string;
}) {
  const known = number === undefined ? undefined : journalNumberOf({ entryNumber: number });
  const looked = useJournalEntryNumbers(number === undefined ? [entryId] : []);
  const shown = known ?? looked?.get(entryId) ?? null;
  return (
    <Link className={className} to={journalEntryHref(entryId)} title={shown ? "Open this journal entry" : undefined}>
      {prefix ? `${prefix} ` : ""}{shown ? <span className="journal-number">{shown}</span> : fallback}
    </Link>
  );
}
