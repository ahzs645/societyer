import { useEffect, useMemo, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@/lib/convexApi";
import { Drawer, Field } from "../../../components/ui";
import { Select } from "../../../components/Select";
import { useToast } from "../../../components/Toast";
import { errorMessage, type BankAccountRow } from "./types";

const TOP_LEVEL = "__top";

/**
 * Show an account under another one, the way the Vancity accounts sit under
 * "Vancity Account": for two real accounts at the same bank (a chequing and a
 * savings). Both keep their own transactions and balances; statements roll
 * the sub-account into the account it sits under.
 */
export function GroupAccountDrawer({ account, rows, onClose }: { account: BankAccountRow | null; rows: BankAccountRow[]; onClose: () => void }) {
  const setParent = useMutation(api.bankAccounts.setParent);
  const toast = useToast();
  const [parentId, setParentId] = useState(TOP_LEVEL);
  const [busy, setBusy] = useState(false);
  useEffect(() => setParentId(account?.parentAccountId ?? TOP_LEVEL), [account?._id, account?.parentAccountId]);

  // Credit cards group with credit cards and bank accounts with bank and cash
  // accounts, in the same currency (statements keep liabilities and assets apart).
  const options = useMemo(() => {
    if (!account) return [];
    const family = (row: BankAccountRow) => (row.kind === "credit" ? "credit" : "money");
    return rows
      .filter((row) => row._id !== account._id && !row.archived && !row.mergedInto && !row.parentAccountId)
      .map((row) => {
        const fits = family(row) === family(account) && row.currency === account.currency;
        return { value: row._id, label: row.name, hint: fits ? row.sourceLabel : family(row) !== family(account) ? "Different kind of account" : "Different currency", disabled: !fits };
      });
  }, [account, rows]);

  if (!account) return null;
  const save = async () => {
    setBusy(true);
    try {
      const next = parentId === TOP_LEVEL ? undefined : parentId;
      await setParent({ id: account._id, parentAccountId: next });
      const parent = rows.find((row) => row._id === next);
      toast.success(parent ? `${account.name} is grouped under ${parent.name}` : `${account.name} is on its own again`);
      onClose();
    } catch (error: unknown) {
      toast.error("Could not group the account", errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer
      open
      onClose={onClose}
      title={`Group ${account.name}`}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>Cancel</button>
          <button className="btn btn--accent" type="button" disabled={busy || parentId === (account.parentAccountId ?? TOP_LEVEL)} onClick={() => void save()}>Save</button>
        </>
      }
    >
      <p className="muted bank-account-drawer__intro">
        Show {account.name} under another account, for example a savings account under the chequing account at the same bank. Both keep their own
        transactions and balances. Reports add the grouped account into the one it sits under.
      </p>
      <Field label="Show under">
        <Select
          value={parentId}
          onChange={setParentId}
          searchable
          options={[{ value: TOP_LEVEL, label: "Nothing (its own row)" }, ...options]}
        />
      </Field>
    </Drawer>
  );
}
