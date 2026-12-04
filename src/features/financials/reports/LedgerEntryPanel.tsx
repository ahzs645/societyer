import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import type { Id } from "../../../../convex/_generated/dataModel";
import { buildJournalRegister } from "../../../../shared/booksReports";
import { JournalEntryDrawer, type AccountLookup } from "../registers/JournalEntryDrawer";
import { toJournalRecords } from "../registers/registerRecords";
import { useJournalLinkOptions } from "../registers/useJournalLinkOptions";
import type { CompleteBooks } from "./useCompleteBooks";

/**
 * A journal entry opened from a report line, in the same side panel the
 * Journal entries page uses, so the report stays where it was. Editing moves
 * to the Journal entries page.
 */
export function LedgerEntryPanel({ societyId, books, entryId, closeDate, canWrite, onClose }: {
  societyId: Id<"societies">;
  books: CompleteBooks;
  entryId: string;
  closeDate: string | null;
  canWrite: boolean;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const links = useJournalLinkOptions(societyId);
  const accounts = useMemo<AccountLookup>(() => new Map(books.accounts.map((account) => [String(account._id), account])), [books.accounts]);
  const record = useMemo(() => {
    const entries = books.entries.filter((entry) => String(entry._id) === entryId);
    if (!entries.length) return null;
    const lines = books.lines.filter((line) => String(line.journalEntryId) === entryId);
    return toJournalRecords(buildJournalRegister({ accounts: books.accounts, entries, lines, closeDate }))[0] ?? null;
  }, [books, entryId, closeDate]);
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
