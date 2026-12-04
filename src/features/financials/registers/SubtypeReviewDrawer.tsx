import { useMemo, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Drawer, EmptyState } from "../../../components/ui";
import { Select } from "../../../components/Select";
import { useToast } from "../../../components/Toast";
import { pluralize } from "../../../lib/format";
import { subtypesForType } from "../../../../shared/accountSubtypes";
import { booksErrorMessage } from "../settings/booksSettings";
import { accountRefLabel } from "./registerModel";
import type { ChartAccountRecord } from "./registerRecords";

/** At most this many accounts are confirmed in one save (the server's limit). */
const BATCH = 300;

/**
 * Accounts whose subtype is still a guess from their old free-text subtype:
 * check each suggestion, change any that are wrong, and confirm them together.
 * Until then the statements keep classifying them as they always have.
 */
export function SubtypeReviewDrawer({ societyId, accounts, onClose }: { societyId: Id<"societies">; accounts: readonly ChartAccountRecord[]; onClose: () => void }) {
  const confirmSubtypes = useMutation(api.accounting.confirmAccountSubtypes);
  const toast = useToast();
  const guessed = useMemo(() => accounts.filter((account) => account.subtypeGuessed && account.subtypeId && !account.archived).slice(0, BATCH), [accounts]);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const choiceOf = (account: ChartAccountRecord) => choices[account._id] ?? account.subtypeId ?? "";

  const save = async () => {
    setSaving(true);
    try {
      const changed = await confirmSubtypes({
        societyId,
        items: guessed.map((account) => ({ id: account._id as Id<"financialAccounts">, statementSubtype: choiceOf(account) })),
      });
      toast.success("Subtypes confirmed", typeof changed === "number" ? pluralize(changed, "account") : undefined);
      onClose();
    } catch (error) {
      toast.error("Subtypes not confirmed", booksErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open
      onClose={onClose}
      title="Confirm account subtypes"
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn--accent" disabled={saving || guessed.length === 0} onClick={() => void save()}>
            Confirm {guessed.length ? pluralize(guessed.length, "subtype") : "subtypes"}
          </button>
        </>
      }
    >
      <p className="muted books-register__note">
        These subtypes were suggested from how each account was set up. They decide where an account sits on the balance
        sheet (current or long-term) and in the cash flow. The statements already use them, so confirming changes nothing
        unless you pick a different subtype.
      </p>
      {guessed.length === 0 ? (
        <EmptyState size="sm" title="Every subtype is confirmed" description="New accounts get their subtype when they are added." />
      ) : (
        <ul className="subtype-review">
          {guessed.map((account) => (
            <li key={account._id} className="subtype-review__row">
              <span className="subtype-review__account">{accountRefLabel({ code: account.code ?? undefined, name: account.name })}</span>
              <Select
                value={choiceOf(account)}
                searchable
                aria-label={`Subtype for ${account.name}`}
                onChange={(next) => setChoices((current) => ({ ...current, [account._id]: next }))}
                options={subtypesForType(account.accountType).map((subtype) => ({ value: subtype.id, label: subtype.label }))}
              />
            </li>
          ))}
        </ul>
      )}
    </Drawer>
  );
}
