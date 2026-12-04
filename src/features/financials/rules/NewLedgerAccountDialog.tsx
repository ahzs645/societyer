import { useCallback, useEffect, useId, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Modal } from "../../../components/Modal";
import { Field } from "../../../components/ui";
import { Select } from "../../../components/Select";
import { useToast } from "../../../components/Toast";
import { ledgerAccountsOf } from "../../../../shared/transactionRules";
import { accountChoiceLabel, pickableAccounts, sameNamedAccount, type ArchivableAccount } from "../../../../shared/accountPicker";

/** The ledger account types a category can be (bank and card accounts hold the money instead). */
const TYPE_OPTIONS = [
  { value: "Expense", label: "Expense", hint: "Money spent" },
  { value: "Income", label: "Revenue", hint: "Money received" },
  { value: "Asset", label: "Asset", hint: "Something owned, such as equipment or a deposit" },
  { value: "Liability", label: "Liability", hint: "Something owed" },
  { value: "Equity", label: "Net assets", hint: "Equity" },
] as const;
export type LedgerType = (typeof TYPE_OPTIONS)[number]["value"];

const SUBTYPE_SUGGESTIONS: Record<LedgerType, string[]> = {
  Expense: ["Program", "Facilities", "Office", "Professional fees", "Insurance", "Payroll", "Fundraising", "Bank fees"],
  Income: ["Donations", "Grants", "Program revenue", "Memberships", "Interest"],
  Asset: ["Prepaid expenses", "Equipment", "Receivable", "Deposits"],
  Liability: ["Payable", "Deferred revenue", "Taxes owing"],
  Equity: ["Unrestricted", "Restricted"],
};

export type CreatedLedgerAccount = { _id: string; name: string; code?: string; accountType: string };

/**
 * "+ New account" from a category picker (the transactions table, the
 * transaction panel and the rule editor): a name, a type and an optional
 * subtype, saved to the chart of accounts through the chart's own function
 * (`accounting:upsertChartAccount`), then picked. Only for people who can
 * edit the books; the server checks again.
 */
export function NewLedgerAccountDialog({
  open,
  societyId,
  initialName = "",
  defaultType = "Expense",
  existingAccounts,
  onUseExisting,
  onClose,
  onCreated,
}: {
  open: boolean;
  societyId: string;
  initialName?: string;
  /** Money in suggests a revenue account, money out an expense account. */
  defaultType?: LedgerType;
  /** The chart's accounts, to point out one with the same name (an archived one says so). */
  existingAccounts?: readonly (ArchivableAccount & { name: string; code?: string; accountType?: string })[];
  /** Pick the same-named account instead of adding a twin. */
  onUseExisting?: (accountId: string) => void;
  onClose: () => void;
  onCreated: (account: CreatedLedgerAccount) => void;
}) {
  const upsert = useMutation(api.accounting.upsertChartAccount);
  const toast = useToast();
  const subtypeListId = useId();
  const [name, setName] = useState(initialName);
  const [accountType, setAccountType] = useState<LedgerType>(defaultType);
  const [subtype, setSubtype] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const twin = existingAccounts ? sameNamedAccount(ledgerAccountsOf(existingAccounts), name) : null;

  useEffect(() => {
    if (!open) return;
    setName(initialName);
    setAccountType(defaultType);
    setSubtype("");
    setCode("");
    setError(null);
  }, [open, initialName, defaultType]);

  const save = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Give the account a name, for example “Volunteer appreciation”.");
      return;
    }
    if (code.trim() && !/^[A-Za-z0-9.-]{1,12}$/.test(code.trim())) {
      setError("Use up to 12 letters, digits, dots or dashes for the code.");
      return;
    }
    setSaving(true);
    try {
      const id = String(await upsert({
        societyId: societyId as Id<"societies">,
        name: trimmed,
        accountType,
        ...(subtype.trim() ? { subtype: subtype.trim() } : {}),
        ...(code.trim() ? { code: code.trim() } : {}),
      }));
      toast.success(`Added ${trimmed} to the chart of accounts`);
      onCreated({ _id: id, name: trimmed, ...(code.trim() ? { code: code.trim() } : {}), accountType });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not add the account.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      title="New ledger account"
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn--accent" disabled={saving} onClick={() => void save()}>
            Add account
          </button>
        </>
      }
    >
      <form
        className="new-ledger-account"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Field label="Name" required error={error ?? undefined}>
          <input className="input" value={name} autoFocus maxLength={120} placeholder="e.g. Volunteer appreciation" onChange={(event) => setName(event.target.value)} />
        </Field>
        {twin && (
          <p className="new-ledger-account__twin" role="status">
            {twin.archived ? (
              <>{accountChoiceLabel(twin.account)} is in the chart of accounts but archived. Restore it on Chart of accounts, or give this account another name.</>
            ) : (
              <>
                There is already an account named {accountChoiceLabel(twin.account)}.{" "}
                {onUseExisting && (
                  <button type="button" className="btn btn--sm btn--ghost" onClick={() => { onUseExisting(twin.account._id); onClose(); }}>
                    Use it
                  </button>
                )}
              </>
            )}
          </p>
        )}
        <Field label="Type">
          <Select
            value={accountType}
            onChange={(value) => setAccountType(value as LedgerType)}
            options={TYPE_OPTIONS.map((option) => ({ value: option.value, label: option.label, hint: option.hint }))}
          />
        </Field>
        <Field label="Subtype" hint="Optional. Groups the account on reports.">
          <input className="input" list={subtypeListId} value={subtype} maxLength={60} onChange={(event) => setSubtype(event.target.value)} />
          <datalist id={subtypeListId}>
            {SUBTYPE_SUGGESTIONS[accountType].map((option) => <option key={option} value={option} />)}
          </datalist>
        </Field>
        <Field label="Code" hint="Optional, for example 5250.">
          <input className="input" value={code} maxLength={12} inputMode="numeric" onChange={(event) => setCode(event.target.value)} />
        </Field>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Modal>
  );
}

/** "+ New account" as the last choice of an account Select: pick it to open the dialog. */
export const NEW_ACCOUNT_OPTION = "__new_ledger_account__";

/** The "+ New account" choice for a Select of ledger accounts. */
export const NEW_ACCOUNT_SELECT_OPTION = { value: NEW_ACCOUNT_OPTION, label: "+ New account…", hint: "Add it to the chart of accounts" };

/**
 * Ask for a new ledger account from anywhere on the page: `prompt()` opens the
 * dialog and resolves with the account, or null when the person cancels.
 * Render `element` once.
 */
export function useNewAccountPrompt(
  societyId: string | undefined,
  /** The chart's accounts, so a same-named one is pointed out instead of duplicated. */
  existingAccounts?: readonly (ArchivableAccount & { name: string; code?: string; accountType?: string })[],
) {
  const [request, setRequest] = useState<{ initialName: string; defaultType: LedgerType; resolve: (account: CreatedLedgerAccount | null) => void } | null>(null);
  const prompt = useCallback(
    (initialName = "", defaultType: LedgerType = "Expense") =>
      new Promise<CreatedLedgerAccount | null>((resolve) => setRequest({ initialName, defaultType, resolve })),
    [],
  );
  const element = societyId ? (
    <NewLedgerAccountDialog
      open={request !== null}
      societyId={societyId}
      initialName={request?.initialName}
      defaultType={request?.defaultType}
      existingAccounts={existingAccounts}
      onUseExisting={(accountId) => {
        const account = existingAccounts?.find((row) => row._id === accountId);
        if (account) request?.resolve({ _id: account._id, name: account.name, ...(account.code ? { code: account.code } : {}), accountType: account.accountType ?? "Expense" });
      }}
      onClose={() => {
        request?.resolve(null);
        setRequest(null);
      }}
      onCreated={(account) => {
        request?.resolve(account);
        setRequest(null);
      }}
    />
  ) : null;
  return { prompt, element };
}

/**
 * A ledger-account Select with "+ New account" for people who can edit the
 * books: picking it opens the dialog and selects the new account.
 */
export function LedgerAccountSelect({
  societyId,
  value,
  accounts,
  canCreate,
  onChange,
  placeholder = "Choose a ledger account",
  size = "md",
  clearable,
  clearLabel,
  defaultType,
  className,
  disabled,
  "aria-label": ariaLabel,
}: {
  societyId: string;
  value: string;
  accounts: readonly { _id: string; name: string; code?: string; accountType?: string; archivedAtISO?: string | null }[];
  canCreate: boolean;
  onChange: (accountId: string, created?: CreatedLedgerAccount) => void;
  placeholder?: string;
  size?: "md" | "sm";
  clearable?: boolean;
  clearLabel?: string;
  defaultType?: LedgerType;
  className?: string;
  disabled?: boolean;
  "aria-label"?: string;
}) {
  const [creating, setCreating] = useState(false);
  // Archived chart accounts are not offered, unless this record already uses one.
  const options = [
    ...pickableAccounts(ledgerAccountsOf(accounts), value).map((account) => ({ value: account._id, label: accountChoiceLabel(account), hint: account.accountType })),
    ...(canCreate ? [NEW_ACCOUNT_SELECT_OPTION] : []),
  ];
  return (
    <>
      <Select
        size={size}
        className={className}
        aria-label={ariaLabel}
        value={value}
        disabled={disabled}
        clearable={clearable}
        clearLabel={clearLabel}
        placeholder={placeholder}
        searchable
        onChange={(next) => {
          if (next === NEW_ACCOUNT_OPTION) setCreating(true);
          else onChange(next);
        }}
        options={options}
      />
      <NewLedgerAccountDialog
        open={creating}
        societyId={societyId}
        defaultType={defaultType}
        existingAccounts={accounts}
        onUseExisting={(accountId) => onChange(accountId)}
        onClose={() => setCreating(false)}
        onCreated={(account) => onChange(account._id, account)}
      />
    </>
  );
}
