import { useState } from "react";
import { useAction, useMutation } from "convex/react";
import { useNavigate } from "react-router-dom";
import { Archive, ArchiveRestore, FileUp, FolderTree, GitMerge, Link2, PanelRightOpen, Pencil, RefreshCw, Scale, Undo2, UserRound } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { MenuSection } from "../../../components/Menu";
import { useConfirm, usePrompt } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { pluralize } from "../../../lib/format";
import { errorMessage, type BankAccountRow } from "./types";

/**
 * The actions menu for an account on the Accounts page: open, rename, last
 * four digits, personal card, ledger link, group, merge, CSV import, sync,
 * reconcile, archive. A merged-away account only opens or undoes its merge.
 * Also returns `undoMerge`, shared with the side panel.
 */
export function useAccountMenu({
  canWrite,
  onOpen,
  onLink,
  onImport,
  onMerge,
  onGroup,
}: {
  canWrite: boolean;
  onOpen: (row: BankAccountRow) => void;
  onLink: (row: BankAccountRow) => void;
  onImport: (row: BankAccountRow) => void;
  onMerge: (row: BankAccountRow) => void;
  onGroup: (row: BankAccountRow) => void;
}) {
  const updateAccount = useMutation(api.bankAccounts.updateAccount);
  const setArchived = useMutation(api.bankAccounts.setArchived);
  const undoMergeMutation = useMutation(api.bankAccounts.undoMerge);
  const sync = useAction(api.financialHub.sync);
  const prompt = usePrompt();
  const confirm = useConfirm();
  const toast = useToast();
  const navigate = useNavigate();
  const [syncing, setSyncing] = useState(false);

  const rename = async (row: BankAccountRow) => {
    const name = await prompt({ title: "Rename account", message: "The name shown in lists, reconciliations and statements.", defaultValue: row.name, confirmLabel: "Rename", required: true });
    if (!name || name.trim() === row.name) return;
    try {
      await updateAccount({ id: row._id, name: name.trim() });
      toast.success("Account renamed");
    } catch (error: unknown) {
      toast.error("Could not rename the account", errorMessage(error));
    }
  };

  const editLastFour = async (row: BankAccountRow) => {
    const value = await prompt({ title: "Account details", message: "The last four digits of the account or card number, shown beside its name.", defaultValue: row.lastFour ?? "", placeholder: "1234", confirmLabel: "Save" });
    if (value == null) return;
    try {
      await updateAccount({ id: row._id, lastFour: value.trim() });
      toast.success("Account details saved");
    } catch (error: unknown) {
      toast.error("Could not save the details", errorMessage(error));
    }
  };

  const editPaidBy = async (row: BankAccountRow) => {
    const value = await prompt({
      title: row.paidByName ? "Personal card or account" : "Mark as a personal card",
      message: "For a card or account that belongs to a person, not the organization, that they used to pay its expenses. What it spent is owed back to them. Leave empty if the organization owns it.",
      defaultValue: row.paidByName ?? "",
      placeholder: "Whose card is it?",
      confirmLabel: "Save",
    });
    if (value == null) return;
    try {
      await updateAccount({ id: row._id, paidByName: value.trim() });
      toast.success(value.trim() ? `Marked as ${value.trim()}'s personal card` : "No longer marked as personal");
    } catch (error: unknown) {
      toast.error("Could not save the details", errorMessage(error));
    }
  };

  const setAccountArchived = async (row: BankAccountRow, archived: boolean) => {
    if (archived) {
      const ok = await confirm({
        title: `Archive ${row.name}?`,
        message: "The account moves to Archived in Societyer. Its transactions, statements, and ledger history stay available.",
        confirmLabel: "Archive",
        tone: "warn",
      });
      if (!ok) return;
    }
    try {
      await setArchived({ id: row._id, archived });
      toast.success(archived ? "Account archived" : "Account restored");
    } catch (error: unknown) {
      toast.error(archived ? "Could not archive the account" : "Could not restore the account", errorMessage(error));
    }
  };

  const undoMerge = async (mergeId: string, sourceName: string, survivorName: string) => {
    const ok = await confirm({
      title: `Undo merging ${sourceName} into ${survivorName}?`,
      message: `${sourceName} comes back as its own account with its transactions, including any that later imports added to ${survivorName} for it.`,
      confirmLabel: "Undo merge",
      tone: "warn",
    });
    if (!ok) return;
    try {
      const result = await undoMergeMutation({ mergeId });
      if (result.done) toast.success(`${sourceName} is its own account again`, `${pluralize(result.transactionCount, "transaction")} moved back.`);
      else toast.success(`Moving ${sourceName}'s transactions back`, "This runs in the background. A busy account can take a minute.");
    } catch (error: unknown) {
      toast.error("Could not undo the merge", errorMessage(error));
    }
  };

  const syncNow = async (connectionId: string) => {
    setSyncing(true);
    try {
      await sync({ connectionId });
      toast.success("Wave refresh started", "This refresh updates balances and invoice data.");
    } catch (error: unknown) {
      toast.error("Could not sync", errorMessage(error));
    } finally {
      setSyncing(false);
    }
  };

  const menuFor = (row: BankAccountRow): MenuSection[] => {
    const open = { id: "open", items: [{ id: "open", label: "Open", icon: <PanelRightOpen size={14} />, onSelect: () => onOpen(row) }] };
    if (row.mergedInto) {
      const merged = row.mergedInto;
      return [
        open,
        {
          id: "merge",
          items: merged.mergeId
            ? [{ id: "undo-merge", label: "Undo merge", icon: <Undo2 size={14} />, disabled: !canWrite, onSelect: () => void undoMerge(merged.mergeId!, row.name, merged.name) }]
            : [],
        },
      ];
    }
    return [
      open,
      {
        id: "edit",
        items: [
          { id: "rename", label: "Rename", icon: <Pencil size={14} />, disabled: !canWrite, onSelect: () => void rename(row) },
          { id: "details", label: "Edit last four digits", icon: <Pencil size={14} />, disabled: !canWrite, onSelect: () => void editLastFour(row) },
          { id: "personal", label: row.paidByName ? "Personal card…" : "Mark as a personal card…", icon: <UserRound size={14} />, disabled: !canWrite, onSelect: () => void editPaidBy(row) },
          { id: "ledger", label: "Link to ledger account", icon: <Link2 size={14} />, disabled: !canWrite, onSelect: () => onLink(row) },
        ],
      },
      {
        id: "combine",
        items: [
          { id: "group", label: row.parentAccountId ? "Change group…" : "Group under another account…", icon: <FolderTree size={14} />, disabled: !canWrite || row.archived, onSelect: () => onGroup(row) },
          { id: "merge", label: "Merge into another account…", icon: <GitMerge size={14} />, disabled: !canWrite || row.archived, onSelect: () => onMerge(row) },
        ],
      },
      {
        id: "feed",
        items: [
          { id: "import", label: "Import statement", icon: <FileUp size={14} />, disabled: !canWrite || row.archived, onSelect: () => onImport(row) },
          ...(row.canSync && row.connectionId
            ? row.connectionStatus === "connected"
              ? [{ id: "sync", label: "Refresh Wave", icon: <RefreshCw size={14} />, disabled: !canWrite || syncing, onSelect: () => void syncNow(row.connectionId!) }]
              : [{ id: "reconnect", label: "Reconnect Wave", icon: <RefreshCw size={14} />, disabled: !canWrite, onSelect: () => navigate("/app/financials") }]
            : []),
          { id: "reconcile", label: "Reconcile", icon: <Scale size={14} />, onSelect: () => navigate(`/app/reconciliation?account=${encodeURIComponent(row._id)}`) },
        ],
      },
      {
        id: "archive",
        items: [
          row.archived
            ? { id: "restore", label: "Restore account", icon: <ArchiveRestore size={14} />, disabled: !canWrite, onSelect: () => void setAccountArchived(row, false) }
            : { id: "archive", label: "Archive account…", icon: <Archive size={14} />, destructive: true, disabled: !canWrite, onSelect: () => void setAccountArchived(row, true) },
        ],
      },
    ];
  };

  return { menuFor, undoMerge, setAccountArchived };
}
