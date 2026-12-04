import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "convex/react";
import { Archive, ArchiveRestore, BookOpen, Lock, Trash2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Badge, Drawer, Field } from "../../../components/ui";
import { useConfirm } from "../../../components/Modal";
import { Select } from "../../../components/Select";
import { Money } from "../../../components/Money";
import { useToast } from "../../../components/Toast";
import { pluralize } from "../../../lib/format";
import { accountParentError, accountSection, eligibleParents, type HierarchyAccount } from "../../../../shared/accountHierarchy";
import { accountSubtype, resolveAccountSubtype, subtypesForType } from "../../../../shared/accountSubtypes";
import { booksErrorMessage } from "../settings/booksSettings";
import { accountRefLabel } from "./registerModel";
import type { ChartAccountRecord } from "./registerRecords";

const ACCOUNT_TYPES = ["Asset", "Bank", "Liability", "Credit", "Equity", "Income", "Expense"] as const;
type AccountType = (typeof ACCOUNT_TYPES)[number];
type NormalBalance = "debit" | "credit";

const TYPE_OPTIONS: Array<{ value: AccountType; label: string; hint: string }> = [
  { value: "Asset", label: "Asset", hint: "Assets" },
  { value: "Bank", label: "Bank", hint: "Assets" },
  { value: "Liability", label: "Liability", hint: "Liabilities" },
  { value: "Credit", label: "Credit card", hint: "Liabilities" },
  { value: "Equity", label: "Net assets", hint: "Equity" },
  { value: "Income", label: "Revenue", hint: "Income" },
  { value: "Expense", label: "Expense", hint: "Expenses" },
];

const CREDIT_NORMAL_TYPES: ReadonlySet<string> = new Set(["Liability", "Credit", "Equity", "Income"]);
const CODE_PATTERN = /^[A-Za-z0-9.-]{1,12}$/;
const NEW_ACCOUNT_ID = "__new";

function isAccountType(value: string): value is AccountType {
  return (ACCOUNT_TYPES as readonly string[]).includes(value);
}

function defaultNormalBalance(type: string): NormalBalance {
  return CREDIT_NORMAL_TYPES.has(type) ? "credit" : "debit";
}

type Draft = {
  code: string;
  name: string;
  accountType: AccountType;
  /** A subtype id from the fixed list (shared/accountSubtypes.ts). */
  statementSubtype: string;
  normalBalance: NormalBalance;
  /** The person picked a normal balance, so changing the type leaves it alone. */
  normalBalanceChosen: boolean;
  parentAccountId: string;
};

function initialDraft(account: ChartAccountRecord | null): Draft {
  const accountType = account && isAccountType(account.accountType) ? account.accountType : "Expense";
  return {
    code: account?.code ?? "",
    name: account?.name ?? "",
    accountType,
    statementSubtype: account ? account.subtypeId ?? "" : resolveAccountSubtype({ accountType }).id ?? "",
    normalBalance: account ? (account.creditNormal ? "credit" : "debit") : defaultNormalBalance(accountType),
    normalBalanceChosen: Boolean(account),
    parentAccountId: account?.parentAccountId ? String(account.parentAccountId) : "",
  };
}

type Errors = Partial<Record<"code" | "name" | "accountType" | "statementSubtype" | "parentAccountId", string>>;

/**
 * Add or edit a chart account: code, name, type, subtype, normal balance and
 * parent account. Read-only for people without finance write access. Mount it
 * with a `key` per account so the form starts fresh each time it opens.
 */
export function AccountDrawer({ societyId, account, accounts, canWrite, onClose }: {
  societyId: Id<"societies">;
  /** null for a new account. */
  account: ChartAccountRecord | null;
  accounts: readonly ChartAccountRecord[];
  canWrite: boolean;
  onClose: () => void;
}) {
  const upsert = useMutation(api.accounting.upsertChartAccount);
  const setArchived = useMutation(api.accounting.setChartAccountArchived);
  const remove = useMutation(api.accounting.deleteChartAccount);
  const confirm = useConfirm();
  const toast = useToast();
  const [draft, setDraft] = useState<Draft>(() => initialDraft(account));
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);

  const accountId = account?._id ?? NEW_ACCOUNT_ID;
  const currency = account?.currency ?? accounts.find((row) => row.currency)?.currency ?? "CAD";
  const hasLines = Boolean(account && account.lineCount > 0);
  const originalSection = account ? accountSection(account.accountType) : null;
  const section = accountSection(draft.accountType);

  // The chart as it would be with this draft saved, for the parent rules.
  const chart = useMemo<HierarchyAccount[]>(() => [
    ...accounts
      .filter((row) => row._id !== accountId)
      .map((row) => ({ _id: row._id, code: row.code, name: row.name, accountType: row.accountType, currency: row.currency, parentAccountId: row.parentAccountId ? String(row.parentAccountId) : null })),
    { _id: accountId, code: draft.code.trim() || null, name: draft.name.trim() || "This account", accountType: draft.accountType, currency, parentAccountId: draft.parentAccountId || null },
  ], [accounts, accountId, draft.code, draft.name, draft.accountType, draft.parentAccountId, currency]);

  const parentOptions = useMemo(() => {
    const option = (parent: HierarchyAccount) => ({ value: String(parent._id), label: accountRefLabel({ code: parent.code ?? undefined, name: parent.name }) });
    const archivedIds = new Set(accounts.filter((row) => row.archived).map((row) => row._id));
    const options = eligibleParents(chart, accountId).filter((parent) => !archivedIds.has(String(parent._id))).map(option);
    // Keep a current parent that no longer qualifies visible, with its error below.
    const current = draft.parentAccountId ? chart.find((row) => row._id === draft.parentAccountId) : undefined;
    return current && !options.some((row) => row.value === current._id) ? [option(current), ...options] : options;
  }, [chart, accountId, draft.parentAccountId]);

  const subtypeOptions = useMemo(() => subtypesForType(draft.accountType).map((subtype) => ({ value: subtype.id, label: subtype.label })), [draft.accountType]);
  const pickedSubtype = accountSubtype(draft.statementSubtype);
  const subtypeStillGuessed = Boolean(account?.subtypeGuessed && draft.statementSubtype === (account.subtypeId ?? ""));
  const systemReason = account?.systemReason ?? null;

  const errors: Errors = {};
  const code = draft.code.trim();
  if (!draft.name.trim()) errors.name = "Give the account a name.";
  if (code && !CODE_PATTERN.test(code)) errors.code = "Use up to 12 letters, digits, dots or dashes.";
  else if (code && accounts.some((row) => row.code === code && row._id !== accountId)) errors.code = `Account code ${code} is already used.`;
  if (hasLines && originalSection !== section) {
    errors.accountType = "This account has journal lines, so it stays in its statement section. Create a new account and move the balance with a journal entry.";
  } else if (systemReason && account && account.accountType !== "Bank" && account.accountType !== "Credit" && originalSection !== section) {
    errors.accountType = "The books post to this account automatically, so it stays in its statement section.";
  }
  if (subtypeOptions.length && !subtypeOptions.some((option) => option.value === draft.statementSubtype)) errors.statementSubtype = "Choose a subtype.";
  const parentError = draft.parentAccountId ? accountParentError(chart, accountId, draft.parentAccountId) : null;
  if (parentError) errors.parentAccountId = parentError;
  const hasErrors = Object.keys(errors).length > 0;

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const changeType = (next: AccountType) =>
    setDraft((current) => ({
      ...current,
      accountType: next,
      // A subtype belongs to one statement section; a new type gets its own suggestion.
      statementSubtype: accountSection(next) === accountSection(current.accountType) && next !== "Bank" && next !== "Credit" ? current.statementSubtype : resolveAccountSubtype({ accountType: next }).id ?? "",
      normalBalance: current.normalBalanceChosen ? current.normalBalance : defaultNormalBalance(next),
      // A parent must sit in the same statement section.
      parentAccountId: accountSection(next) === accountSection(current.accountType) ? current.parentAccountId : "",
    }));

  const save = async () => {
    setShowErrors(true);
    if (hasErrors || !canWrite) return;
    setSaving(true);
    try {
      await upsert({
        ...(account ? { id: account._id as Id<"financialAccounts"> } : {}),
        societyId,
        code: code || undefined,
        name: draft.name.trim(),
        accountType: draft.accountType,
        statementSubtype: draft.statementSubtype || undefined,
        normalBalance: draft.normalBalance,
        currency,
        parentAccountId: draft.parentAccountId ? (draft.parentAccountId as Id<"financialAccounts">) : undefined,
      });
      toast.success(account ? "Account saved" : "Account added");
      onClose();
    } catch (error) {
      toast.error("Account not saved", booksErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const shown = (key: keyof Errors) => (showErrors || key === "accountType" || key === "parentAccountId" ? errors[key] : undefined);
  const title = !canWrite ? "Account" : account ? "Edit account" : "New account";
  const label = account ? accountRefLabel({ code: account.code ?? undefined, name: account.name }) : "";
  // Never used: no lines and no sub-accounts. The server also checks settings and bank rows.
  const deletable = Boolean(account && account.lineCount === 0 && account.childCount === 0);
  const archiveBlocked = systemReason ?? (account && account.childCount > 0 && !account.archived ? "Archive or move its sub-accounts first." : null);

  const runArchive = async (archived: boolean) => {
    if (!account) return;
    if (archived) {
      const ok = await confirm({
        title: `Archive ${label}?`,
        message: "It leaves the account pickers, so nothing new is posted to it. Reports keep showing it for periods it has lines in, and you can restore it at any time.",
        confirmLabel: "Archive account",
        tone: "warn",
      });
      if (!ok) return;
    }
    setSaving(true);
    try {
      await setArchived({ id: account._id as Id<"financialAccounts">, archived });
      toast.success(archived ? "Account archived" : "Account restored");
      onClose();
    } catch (error) {
      toast.error(archived ? "Account not archived" : "Account not restored", booksErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const runDelete = async () => {
    if (!account) return;
    const ok = await confirm({
      title: `Delete ${label}?`,
      message: "This account has never been used, so it is removed for good. This can't be undone.",
      confirmLabel: "Delete account",
      tone: "danger",
    });
    if (!ok) return;
    setSaving(true);
    try {
      await remove({ id: account._id as Id<"financialAccounts"> });
      toast.success("Account deleted");
      onClose();
    } catch (error) {
      toast.error("Account not deleted", booksErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open
      onClose={onClose}
      title={title}
      footer={canWrite ? (
        <>
          {account && (account.archived ? (
            <button type="button" className="btn" disabled={saving} onClick={() => void runArchive(false)}>
              <ArchiveRestore size={12} aria-hidden="true" /> Restore
            </button>
          ) : deletable && !systemReason ? (
            <button type="button" className="btn btn--danger-text" disabled={saving} onClick={() => void runDelete()}>
              <Trash2 size={12} aria-hidden="true" /> Delete
            </button>
          ) : (
            <button type="button" className="btn" disabled={saving || Boolean(archiveBlocked)} title={archiveBlocked ?? undefined} onClick={() => void runArchive(true)}>
              <Archive size={12} aria-hidden="true" /> Archive
            </button>
          ))}
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn--accent" disabled={saving || (showErrors && hasErrors)} onClick={() => void save()}>
            {account ? "Save account" : "Add account"}
          </button>
        </>
      ) : (
        <button type="button" className="btn" onClick={onClose}>Close</button>
      )}
    >
      {account && <AccountFacts account={account} />}
      {account?.archived && (
        <p className="notice notice--info books-register__note" role="status">
          Archived. It is hidden from account pickers and still shows in reports for the periods it has lines in.
        </p>
      )}
      {systemReason && (
        <p className="muted books-register__note books-register__system">
          <Lock size={12} aria-hidden="true" /> {systemReason}
        </p>
      )}
      <div className="books-register__form">
        <Field label="Code" error={shown("code")} hint="Optional, e.g. 5210. Up to 12 letters, digits, dots or dashes.">
          <input className="input" value={draft.code} disabled={!canWrite} onChange={(event) => set("code", event.target.value)} />
        </Field>
        <Field label="Name" required error={shown("name")}>
          <input className="input" value={draft.name} disabled={!canWrite} onChange={(event) => set("name", event.target.value)} />
        </Field>
        <Field
          label="Type"
          error={shown("accountType")}
          hint={hasLines && account ? `This account has ${pluralize(account.lineCount, "journal line")}, so its type can only change within its statement section (for example Asset to Bank).` : undefined}
        >
          <Select<AccountType> value={draft.accountType} disabled={!canWrite} onChange={changeType} options={TYPE_OPTIONS} />
        </Field>
        {subtypeOptions.length > 0 && (
          <Field
            label="Subtype"
            error={shown("statementSubtype")}
            hint={subtypeStillGuessed
              ? "Suggested from how this account was set up. Check it and save to confirm."
              : pickedSubtype?.hint ?? "Decides where the account sits on the balance sheet and in the cash flow."}
          >
            <Select value={draft.statementSubtype} disabled={!canWrite} searchable onChange={(next) => set("statementSubtype", next)} options={subtypeOptions} placeholder="Choose a subtype" />
          </Field>
        )}
        {subtypeStillGuessed && <Badge tone="warn">Suggested subtype, not yet confirmed</Badge>}
        <Field label="Normal balance" hint="The side that increases the account. Debit for assets and expenses; credit for liabilities, net assets and revenue.">
          <Select<NormalBalance>
            value={draft.normalBalance}
            disabled={!canWrite}
            onChange={(next) => setDraft((current) => ({ ...current, normalBalance: next, normalBalanceChosen: true }))}
            options={[{ value: "debit", label: "Debit" }, { value: "credit", label: "Credit" }]}
          />
        </Field>
        <Field label="Parent account" error={shown("parentAccountId")} hint={`Sub-accounts roll up into their parent on the statements. Only ${currency} accounts in the same statement section can be the parent.`}>
          <Select
            value={draft.parentAccountId}
            disabled={!canWrite}
            onChange={(next) => set("parentAccountId", next)}
            clearable
            clearLabel="No parent (top level)"
            placeholder="No parent (top level)"
            options={parentOptions}
          />
        </Field>
      </div>
    </Drawer>
  );
}

/** Balance, opening balance and line count of an existing account, with its general-ledger link. */
function AccountFacts({ account }: { account: ChartAccountRecord }) {
  const currency = account.currency ?? undefined;
  return (
    <dl className="books-register__facts">
      <div><dt>Balance</dt><dd><Money cents={account.balanceCents} currency={currency} /></dd></div>
      <div><dt>Opening balance</dt><dd><Money cents={account.openingBalanceCents} currency={currency} /></dd></div>
      <div><dt>Lines</dt><dd>{account.lineCount.toLocaleString()}</dd></div>
      <div className="books-register__facts-link">
        <Link to={`/app/financials/reports/general-ledger?account=${encodeURIComponent(account._id)}`}>
          <BookOpen size={12} aria-hidden="true" /> Open in general ledger
        </Link>
      </div>
    </dl>
  );
}
