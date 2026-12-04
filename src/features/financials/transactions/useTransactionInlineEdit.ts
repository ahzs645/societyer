import { useMemo } from "react";
import { useMutation, useQuery } from "convex/react";
import { notifyTransactionsChanged } from "./transactionSnapshotSync";
import { api } from "@/lib/convexApi";
import type { InlineEditRecord, RecordTableCellEdit, RecordTableInlineEdit } from "@/platform/record-engine";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { GridOption } from "../../../components/EditableGrid/types";
import { isSplitTransaction, transactionLines, type TransactionLine } from "../../../../shared/transactionLines";
import { categoryAccountOptions, transactionRowLock, type InlineEditAccount, type InlineEditFund, type TransactionRow } from "./transactionInlineEditRules";
import { NEW_ACCOUNT_OPTION, NEW_ACCOUNT_SELECT_OPTION, type CreatedLedgerAccount, type LedgerType } from "../rules/NewLedgerAccountDialog";
import { usePickableAccounts } from "../usePickableAccounts";

/**
 * Spreadsheet editing for the Financials transactions table (RecordTable grid
 * mode): Date, Description, Notes, Category (a chart account) and Fund. Tags
 * stay in the panel. Rows that are split, reconciled or inside the books close
 * date are read-only. Every edit goes through the existing update paths:
 * date, description and notes through `financialHub.updateTransaction`;
 * category and fund through `transactionLines.save` on the single line, which
 * stamps manual provenance on a recode and re-posts the journal entry, and a
 * category change then offers the "create or update a rule?" prompt.
 */
export function useTransactionInlineEdit({
  societyId,
  canWrite,
  transactions,
  accounts,
  funds,
  onCategorised,
  onCreateAccount,
}: {
  societyId: string | undefined;
  canWrite: boolean;
  transactions: readonly TransactionRow[] | undefined;
  accounts: readonly InlineEditAccount[];
  funds: readonly InlineEditFund[];
  /** The rule prompt after a manual category change. */
  onCategorised: (previous: TransactionRow, category: string) => void;
  /** "+ New account" in the category picker: adds a ledger account and resolves with it (null when cancelled). */
  onCreateAccount?: (initialName?: string, type?: LedgerType) => Promise<CreatedLedgerAccount | null>;
}) {
  const updateTransaction = useMutation(api.financialHub.updateTransaction);
  const saveLines = useMutation(api.transactionLines.save);
  const settings = useQuery(api.accounting.booksSettings, societyId ? { societyId: societyId as Id<"societies"> } : "skip") as { closeDate: string | null } | undefined;
  const closeDate = settings?.closeDate ?? null;

  // Labels cover every account (a line on an archived account still reads its name);
  // the picker offers only accounts not archived (shared/accountPicker.ts).
  const categoryOptions = useMemo(() => categoryAccountOptions(accounts), [accounts]);
  const pickable = usePickableAccounts(accounts);
  const categoryChoices = useMemo<GridOption[]>(() => {
    const choices = categoryAccountOptions(pickable);
    return onCreateAccount ? [...choices, { value: NEW_ACCOUNT_OPTION, label: NEW_ACCOUNT_SELECT_OPTION.label, hint: NEW_ACCOUNT_SELECT_OPTION.hint }] : choices;
  }, [pickable, onCreateAccount]);
  const fundOptions = useMemo<GridOption[]>(() => funds.map((fund) => ({ value: fund._id, label: fund.name, hint: fund.purpose })), [funds]);
  /** Account name for a category cell showing an account id while its save settles. */
  const accountLabels = useMemo(() => new Map(categoryOptions.map((option) => [option.value, option.label])), [categoryOptions]);

  const inlineEdit = useMemo<RecordTableInlineEdit | undefined>(() => {
    if (!canWrite) return undefined;
    const readOnly = (record: InlineEditRecord) => transactionRowLock(record as TransactionRow, closeDate) !== null;
    const saveSingleLine = async (row: TransactionRow, patch: Partial<TransactionLine>) => {
      if (isSplitTransaction(row)) throw new Error("This transaction is split. Change its lines in the transaction panel.");
      const [line] = transactionLines(row);
      const next = { ...line, ...patch };
      await saveLines({
        id: row._id as Id<"financialTransactions">,
        lines: [{
          id: next.id,
          amountCents: next.amountCents,
          ...(next.category ? { category: next.category } : {}),
          ...(next.accountingAccountId ? { accountingAccountId: next.accountingAccountId as Id<"financialAccounts"> } : {}),
          ...(next.fundRestrictionId ? { fundRestrictionId: next.fundRestrictionId as Id<"fundRestrictions"> } : {}),
          ...(next.memo ? { memo: next.memo } : {}),
          ...(next.tagIds?.length ? { tagIds: next.tagIds as Id<"financeTags">[] } : {}),
        }],
      });
      // The table re-reads the line (category, fund, provenance) at once.
      notifyTransactionsChanged(societyId, [String(row._id)]);
    };
    return {
      columns: {
        date: {
          editor: "date",
          required: true,
          readOnly,
          validate: (value) => (closeDate && typeof value === "string" && value <= closeDate ? `The books are closed through ${closeDate}. Choose a later date.` : null),
        },
        description: { editor: "text", required: true, readOnly },
        memo: { editor: "text", readOnly, placeholder: "Add a note" },
        category: { editor: "relation", options: categoryChoices, readOnly, placeholder: "Choose a ledger account" },
        fundRestrictionId: { editor: "relation", options: fundOptions, readOnly, placeholder: "Unrestricted" },
      },
      onCommit: async ({ recordId, fieldName, value }: RecordTableCellEdit) => {
        const row = (transactions ?? []).find((candidate) => String(candidate._id) === String(recordId));
        if (!row) throw new Error("This transaction is no longer in the list.");
        const lock = transactionRowLock(row, closeDate);
        if (lock) throw new Error(lock);
        const text = typeof value === "string" ? value : "";
        // An account just added from the panel's picker (not in `accounts` until the list refreshes).
        if (fieldName === "category" && typeof value === "object" && value !== null && "_id" in value && "name" in value) {
          const created = value as CreatedLedgerAccount;
          await saveSingleLine(row, { category: created.name, accountingAccountId: created._id });
          onCategorised(row, created.name);
          return;
        }
        if (fieldName === "category") {
          if (text === NEW_ACCOUNT_OPTION && onCreateAccount) {
            const created = await onCreateAccount("", row.amountCents > 0 ? "Income" : "Expense");
            if (!created) throw new Error("No account was added, so the category didn't change.");
            await saveSingleLine(row, { category: created.name, accountingAccountId: created._id });
            onCategorised(row, created.name);
            return;
          }
          const account = accounts.find((candidate) => candidate._id === text);
          if (text && !account) throw new Error("Choose a ledger account from the list.");
          await saveSingleLine(row, { category: account?.name, accountingAccountId: account?._id });
          if (account) onCategorised(row, account.name);
          return;
        }
        if (fieldName === "fundRestrictionId") {
          await saveSingleLine(row, { fundRestrictionId: text || undefined });
          return;
        }
        if (fieldName === "date" || fieldName === "description" || fieldName === "memo") {
          await updateTransaction({ id: row._id as Id<"financialTransactions">, patch: { [fieldName]: text } });
          notifyTransactionsChanged(societyId, [String(row._id)]);
          return;
        }
        throw new Error("This column can't be edited here.");
      },
    };
  }, [accounts, canWrite, categoryChoices, closeDate, fundOptions, onCategorised, onCreateAccount, saveLines, societyId, transactions, updateTransaction]);

  return { inlineEdit, closeDate, accountLabels };
}
