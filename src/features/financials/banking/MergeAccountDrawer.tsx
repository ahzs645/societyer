import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { AlertTriangle, GitMerge } from "lucide-react";
import { api } from "@/lib/convexApi";
import { Drawer, Field } from "../../../components/ui";
import { Select } from "../../../components/Select";
import { Checkbox } from "../../../components/Controls";
import { Money } from "../../../components/Money";
import { useToast } from "../../../components/Toast";
import { formatDate, pluralize } from "../../../lib/format";
import { bankAccountMergeError } from "../../../../shared/bankAccounts";
import { errorMessage, type BankAccountMergePreview, type BankAccountRow } from "./types";

/**
 * Merge a duplicate account into the one to keep: for the same real account
 * that arrived twice (from Wave and from a bank download, say). Shows what
 * would move and refuses accounts that aren't the same kind or currency.
 * Two different accounts at one bank (a chequing and a savings) should be
 * grouped instead, which keeps them apart.
 */
export function MergeAccountDrawer({
  account,
  rows,
  onClose,
  onGroupInstead,
  onMerged,
}: {
  account: BankAccountRow | null;
  /** Every account on the page, to choose the one to keep. */
  rows: BankAccountRow[];
  onClose: () => void;
  onGroupInstead: (row: BankAccountRow) => void;
  onMerged: (survivorId: string) => void;
}) {
  const merge = useMutation(api.bankAccounts.mergeAccounts);
  const toast = useToast();
  const [targetId, setTargetId] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setTargetId("");
    setConfirmed(false);
  }, [account?._id]);

  const candidates = useMemo(
    () => (account ? rows.filter((row) => row._id !== account._id && !row.archived && !row.mergedInto) : []),
    [account, rows],
  );
  const preview = useQuery(api.bankAccounts.mergePreview, account && targetId ? { sourceId: account._id, targetId } : "skip") as BankAccountMergePreview | undefined;
  useEffect(() => setConfirmed(false), [targetId]);

  if (!account) return null;
  const target = candidates.find((row) => row._id === targetId);

  const save = async () => {
    if (!target) return;
    setBusy(true);
    try {
      const result = await merge({ sourceId: account._id, targetId: target._id });
      // A large account moves in the background on the server (bankAccounts.ts runs the merge in steps).
      if (result.done) toast.success(`Merged into ${target.name}`, `${pluralize(result.transactionCount, "transaction")} moved. You can undo this from ${target.name}'s panel.`);
      else toast.success(`Merging into ${target.name}`, "The transactions are moving in the background. A busy account can take a minute.");
      onMerged(target._id);
    } catch (error: unknown) {
      toast.error("Could not merge the accounts", errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer
      open
      onClose={onClose}
      title={`Merge ${account.name}`}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>Cancel</button>
          <button className="btn btn--accent" type="button" disabled={busy || !target || !preview || Boolean(preview.error) || !confirmed} onClick={() => void save()}>
            <GitMerge size={12} aria-hidden="true" /> Merge
          </button>
        </>
      }
    >
      <p className="muted bank-account-drawer__intro">
        Use this when the same real account shows up twice, for example once from Wave and once from a bank download. Its transactions move to the
        account you keep, and it is archived. If a later import brings it in again, its transactions go to the account you keep.
      </p>
      <p className="muted bank-account-drawer__intro">
        Two different accounts at the same bank, like a chequing and a savings account, aren't duplicates.{" "}
        <button type="button" className="link-button" onClick={() => onGroupInstead(account)}>Group them instead</button> to show them together and keep them apart.
      </p>
      <Field label="Keep this account" hint="It keeps its name, balance and ledger account.">
        <Select
          value={targetId}
          onChange={setTargetId}
          searchable
          placeholder="Choose the account to keep"
          options={candidates.map((row) => {
            const blocked = bankAccountMergeError({ ...account, mergedIntoAccountId: null }, { ...row, mergedIntoAccountId: null });
            return { value: row._id, label: row.name, hint: blocked ? "Different kind or currency" : `${row.sourceLabel} · ${pluralize(row.transactionCount, "transaction")}`, disabled: Boolean(blocked) };
          })}
        />
      </Field>
      {target && preview === undefined && <p className="muted">Checking what would move…</p>}
      {target && preview && preview.error && (
        <div className="callout callout--warn bank-account-merge__callout" role="alert">
          <AlertTriangle size={16} aria-hidden="true" />
          <div className="callout__body"><div className="callout__note">{preview.error}</div></div>
        </div>
      )}
      {target && preview && !preview.error && (
        <>
          <ul className="bank-account-merge__summary">
            <li>
              {pluralize(preview.transactionCount, "transaction")} move from {account.name} to {target.name}
              {preview.dateRange ? ` (${formatDate(preview.dateRange.from)} to ${formatDate(preview.dateRange.to)})` : ""}.
            </li>
            {preview.journalLineCount > 0 && <li>{pluralize(preview.journalLineCount, "posted ledger line")} move with them.</li>}
            {preview.statementCount > 0 && <li>{pluralize(preview.statementCount, "reconciled statement")} move with them.</li>}
            {preview.subAccountCount > 0 && <li>{pluralize(preview.subAccountCount, "sub-account")} move under {target.name}.</li>}
            <li>
              {target.name} keeps its balance of <Money cents={target.balanceCents} currency={target.currency} />. {account.name}'s balance of{" "}
              <Money cents={account.balanceCents} currency={account.currency} /> is no longer counted, so the same money isn't counted twice.
            </li>
          </ul>
          {preview.likelyDuplicates > 0 && (
            <div className="callout callout--warn bank-account-merge__callout">
              <AlertTriangle size={16} aria-hidden="true" />
              <div className="callout__body">
                <div className="callout__note">
                  {pluralize(preview.likelyDuplicates, "transaction")} in {account.name} {preview.likelyDuplicates === 1 ? "has" : "have"} the same date and amount as one already in {target.name}.
                  They are probably the same bank line from two sources. After merging, review them in {target.name} and delete the extra copies.
                </div>
              </div>
            </div>
          )}
          <div className="bank-account-merge__confirm">
            <Checkbox checked={confirmed} onChange={setConfirmed} label={`${account.name} and ${target.name} are the same real account.`} />
          </div>
          <p className="muted bank-account-merge__undo">You can undo the merge later from {target.name}'s panel.</p>
        </>
      )}
    </Drawer>
  );
}
