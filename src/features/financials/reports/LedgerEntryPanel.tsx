import { useMemo } from "react";
import { useQuery } from "convex/react";
import { useNavigate } from "react-router-dom";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { buildJournalRegister, type BooksAccount, type BooksEntry, type BooksLine } from "../../../../shared/booksReports";
import { JournalEntryDrawer, type AccountLookup } from "../registers/JournalEntryDrawer";
import { toJournalRecords } from "../registers/registerRecords";
import { useJournalLinkOptions } from "../registers/useJournalLinkOptions";
import type { CompleteBooks } from "./useCompleteBooks";

/**
 * A journal entry opened from a report line, in the same side panel the
 * Journal entries page uses, so the report stays where it was. Editing moves
 * to the Journal entries page.
 */
export function LedgerEntryPanel({ societyId, books, accounts: chart, entryId, closeDate, canWrite, onClose }: {
  societyId: Id<"societies">;
  /** The books snapshot when the report was built from it; otherwise the entry is read on its own. */
  books?: CompleteBooks;
  /** The chart, for the entry read on its own. */
  accounts: Array<Pick<BooksAccount, "_id" | "name" | "accountType"> & Partial<BooksAccount>>;
  entryId: string;
  closeDate: string | null;
  canWrite: boolean;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const links = useJournalLinkOptions(societyId);
  // One entry and its lines, read by id, when there is no snapshot to take them from.
  const own = useQuery(api.financeSnapshots.ledgerEntries, books ? "skip" : { societyId, ids: [entryId] }) as { entries: BooksEntry[]; lines: BooksLine[] } | undefined;
  const chartAccounts = useMemo(() => (books ? books.accounts : chart.map((account) => ({ ...account, _id: String(account._id) }) as BooksAccount)), [books, chart]);
  const accounts = useMemo<AccountLookup>(() => new Map(chartAccounts.map((account) => [String(account._id), account])), [chartAccounts]);
  const record = useMemo(() => {
    const source = books ?? own;
    if (!source) return null;
    const entries = source.entries.filter((entry) => String(entry._id) === entryId);
    if (!entries.length) return null;
    const lines = source.lines.filter((line) => String(line.journalEntryId) === entryId);
    return toJournalRecords(buildJournalRegister({ accounts: chartAccounts, entries, lines, closeDate }))[0] ?? null;
  }, [books, own, chartAccounts, entryId, closeDate]);
  if (!record) return null;
  return (
    <JournalEntryDrawer
      key={record._id}
      record={record}
      accounts={accounts}
      links={links}
      canWrite={canWrite}
      closeDate={closeDate}
      onEdit={(entry) => navigate(`/app/financials/journal-entries?entry=${encodeURIComponent(entry._id)}&edit=1`)}
      onClose={onClose}
    />
  );
}
