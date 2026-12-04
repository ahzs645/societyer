import { useMemo } from "react";
import type { Id } from "../../../../convex/_generated/dataModel";
import { entryCountsForBasis, type AccountingBasis } from "../../../../shared/booksReports";
import { useCompleteBooks, type CompleteBooks } from "../reports/useCompleteBooks";
import { useBooksSettings } from "../settings/booksSettings";
import type { LedgerAccount, LedgerLine } from "./ledgerReports";

/**
 * Posted lines on the books' basis with their entry and account, as
 * `accounting:generalLedger` returned them (every year, sorted by date,
 * account code and line order), made from the shared books snapshot. The
 * snapshot is read once per session in pages and kept fresh, where the old
 * query sent every line with its whole entry and account copied in.
 */
export function ledgerLinesFromBooks(books: CompleteBooks, basis: AccountingBasis): LedgerLine[] {
  const accountById = new Map(books.accounts.map((account) => [String(account._id), account]));
  const counted = new Map(
    books.entries
      .filter((entry) => entry.status === "posted" && entryCountsForBasis(entry, basis))
      .map((entry) => [String(entry._id), entry]),
  );
  const out: LedgerLine[] = [];
  for (const line of books.lines) {
    const entry = counted.get(String(line.journalEntryId));
    if (!entry) continue;
    const account = accountById.get(String(line.accountId));
    out.push({
      _id: String(line._id),
      journalEntryId: String(line.journalEntryId),
      accountId: String(line.accountId),
      amountCents: line.amountCents,
      side: line.side,
      description: line.description ?? undefined,
      lineOrder: line.lineOrder ?? undefined,
      fundRestrictionId: line.fundRestrictionId ?? undefined,
      financialTransactionId: line.financialTransactionId ?? undefined,
      programCode: line.programCode ?? undefined,
      entry: {
        _id: String(entry._id),
        date: entry.date,
        memo: entry.memo ?? undefined,
        entryNumber: entry.entryNumber ?? undefined,
        status: entry.status,
        source: entry.source ?? undefined,
        fiscalYear: (entry as { fiscalYear?: string }).fiscalYear,
      },
      account: account ? ({ _id: String(account._id), code: account.code ?? undefined, name: account.name, accountType: account.accountType, currency: account.currency ?? undefined, normalBalance: account.normalBalance ?? undefined } satisfies LedgerAccount) : null,
    });
  }
  return out.sort((a, b) => `${a.entry.date}:${a.account?.code ?? ""}:${a.lineOrder}`.localeCompare(`${b.entry.date}:${b.account?.code ?? ""}:${b.lineOrder}`));
}

/** The posted ledger for the workbench's cards, from the shared snapshot; undefined while it loads. */
export function usePostedLedgerLines(societyId: Id<"societies"> | string) {
  const { books, progress, error } = useCompleteBooks(String(societyId));
  const settings = useBooksSettings(societyId as Id<"societies">);
  const basis: AccountingBasis | undefined = settings ? (settings.accountingBasis === "cash" ? "cash" : "accrual") : undefined;
  const lines = useMemo(() => (books && basis ? ledgerLinesFromBooks(books, basis) : undefined), [books, basis]);
  return { lines, progress, error };
}
