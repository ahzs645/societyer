import { useConvex, useMutation } from "convex/react";
import { MoreHorizontal, Trash2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Menu } from "../../../components/Menu";
import { useConfirm } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { formatDate } from "../../../lib/format";
import { formatMoney } from "../../../lib/money";
import { notifyTransactionsChanged } from "../transactions/transactionSnapshotSync";

type DeletableLine = { _id: string; date: string; description?: string; amountCents: number; currency?: string };
type DeletionCheck = { canDelete: boolean; source?: "statement" | "manual" | "feed"; reason?: string };

/**
 * The transaction panel's "…" menu: Delete transaction, for a line imported
 * from a statement or entered by hand. The server says first whether it can
 * go (a connected feed's line, or a reconciled, matched or closed one,
 * can't) and why; deleting asks for confirmation and is in the books change
 * log.
 */
export function TransactionActionsMenu({ txn, societyId, canWrite, onDeleted }: { txn: DeletableLine; societyId: string; canWrite: boolean; onDeleted?: () => void }) {
  const convex = useConvex();
  const deleteLine = useMutation(api.bankLines.deleteLine);
  const confirm = useConfirm();
  const toast = useToast();

  const remove = async () => {
    let check: DeletionCheck;
    try {
      check = (await convex.query(api.bankLines.lineDeletion, { id: txn._id as Id<"financialTransactions"> })) as DeletionCheck;
    } catch (error) {
      toast.error("Could not check this transaction", error instanceof Error ? error.message : undefined);
      return;
    }
    if (!check.canDelete) {
      toast.warn("This transaction can't be deleted", { description: check.reason ?? "It is held by another record.", duration: 10_000 });
      return;
    }
    const ok = await confirm({
      title: "Delete this transaction?",
      message: `${txn.description ?? "This line"} · ${formatDate(txn.date)} · ${formatMoney(txn.amountCents, { currency: txn.currency })}. It is removed from the account${check.source === "statement" ? " (importing the same statement again would add it back)" : ""}, with its journal entry. The books change log keeps a record.`,
      confirmLabel: "Delete transaction",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await deleteLine({ id: txn._id as Id<"financialTransactions"> });
      // The table re-reads the line, finds it gone and drops the row.
      notifyTransactionsChanged(societyId, [String(txn._id)]);
      toast.success("Transaction deleted");
      onDeleted?.();
    } catch (error) {
      toast.error("Could not delete the transaction", error instanceof Error ? error.message : undefined);
    }
  };

  return (
    <Menu
      align="right"
      label="More actions"
      trigger={
        <button type="button" className="btn btn--sm btn--icon" aria-label="More actions" title="More actions">
          <MoreHorizontal size={14} aria-hidden="true" />
        </button>
      }
      sections={[
        {
          id: "transaction",
          items: [
            { id: "delete", label: "Delete transaction…", icon: <Trash2 size={14} />, destructive: true, disabled: !canWrite, onSelect: () => void remove() },
          ],
        },
      ]}
    />
  );
}
