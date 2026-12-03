import { useId, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@/lib/convexApi";
import { useRecordTableStoreHandle } from "@/platform/record-engine";
import { getViewGroupBy, withViewGroupBy } from "@/platform/record-engine/record-table/utils/groupRecords";
import { staticFieldId } from "../../../../shared/listViewState";
import { Modal } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { Field } from "../../../components/ui";
import { errorMessage, type BankAccountRow } from "./types";

export function AccountGroupDialog({ societyId, accounts, groupNames, onClose }: {
  societyId: string;
  accounts: BankAccountRow[];
  groupNames: string[];
  onClose: () => void;
}) {
  const formId = useId();
  const setGroup = useMutation(api.bankAccounts.setGroup);
  const table = useRecordTableStoreHandle();
  const toast = useToast();
  const currentGroup = accounts[0].groupName;
  const [draft, setDraft] = useState(() => accounts.every((account) => account.groupName === currentGroup) ? currentGroup ?? "" : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const name = draft.trim().replace(/\s+/g, " ");
  const groupName = groupNames.find((group) => group.toLowerCase() === name.toLowerCase()) ?? name;
  const changed = accounts.some((account) => (account.groupName ?? "") !== groupName);

  const save = async () => {
    if (busy || !changed) return;
    setBusy(true);
    setError(undefined);
    try {
      await setGroup({ societyId, accountIds: accounts.map((account) => account._id), groupName: groupName || null });
      const state = table.get();
      if (groupName) {
        const fieldMetadataId = staticFieldId("bank-accounts", "groupName");
        if (getViewGroupBy(state.viewGroups)?.fieldMetadataId !== fieldMetadataId) {
          state.setViewGroups(withViewGroupBy(state.viewGroups, { fieldMetadataId }));
        }
        const expanded = new Set(state.collapsedGroupKeys);
        expanded.delete(groupName.toLowerCase());
        state.setCollapsedGroupKeys(expanded);
      }
      state.clearSelection();
      toast.success(groupName ? `Accounts grouped under ${groupName}` : "Accounts removed from their groups");
      onClose();
    } catch (failure) {
      setError(errorMessage(failure) ?? "Could not save the account group.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={() => { if (!busy) onClose(); }}
      title="Group accounts"
      footer={<>
        <button className="btn" type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="btn btn--accent" type="submit" form={formId} disabled={busy || !changed}>{busy ? "Saving…" : "Save group"}</button>
      </>}
    >
      <p className="muted bank-account-drawer__intro">Show these accounts together. Each keeps its own balance, transactions, and ledger account.</p>
      <ul>
        {accounts.map((account) => <li key={account._id}>{account.name}</li>)}
      </ul>
      <form id={formId} onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <Field label="Group name" error={error} hint={accounts.some((account) => account.groupName) ? "Clear the name to remove these accounts from their groups." : undefined}>
          <input className="input" data-autofocus="" value={draft} maxLength={80} list={`${formId}-groups`} onChange={(event) => setDraft(event.target.value)} />
        </Field>
        <datalist id={`${formId}-groups`}>
          {groupNames.map((group) => <option key={group} value={group} />)}
        </datalist>
      </form>
    </Modal>
  );
}
