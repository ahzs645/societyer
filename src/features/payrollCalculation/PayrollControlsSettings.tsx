import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { Field, InspectorNote } from "../../components/ui";
import { Select } from "../../components/Select";
import { useToast } from "../../components/Toast";
import { usePermissions } from "../../hooks/usePermissions";
import { PAYROLL_LEDGER_ROLES, type PayrollLedgerRoleKey } from "../../../shared/payrollLedgerAccounts";
import "./payroll-controls.scss";
import { accountChoiceLabel } from "../../../shared/accountPicker";

type AccountsResponse = {
  cadBooks: boolean;
  chosen: Partial<Record<PayrollLedgerRoleKey, string>>;
  states: Array<{ key: PayrollLedgerRoleKey; accountId: string | null; accountName: string; source: "chosen" | "found" | "new" }>;
  options: Array<{ _id: string; name: string; code: string | null; accountType: string; archivedAtISO?: string }>;
  allowPayrollSelfApproval: boolean;
  approverCount: number;
  agencyAccounts: { cra: string | null; workSafe: string | null; workSafeBoard: string | null; eht: string | null };
};

/** "•••• 0001": enough to recognize an account number without showing it all. */
export function maskAccountNumber(value: string) {
  const compact = value.replace(/\s+/g, "");
  return compact.length <= 4 ? "••••" : `•••• ${compact.slice(-4)}`;
}

function errorText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n")[0].replace(/^.*Uncaught Error:\s*/, "").replace(/^\[CONVEX[^\]]*\]\s*/, "");
}

/**
 * Payroll settings sections for the controls: who may approve a pay run, and
 * which account each part of a payroll journal posts to. Mounted at the end
 * of the Payroll settings drawer; each section saves on its own.
 */
export function PayrollControlsSettings({ societyId, open }: { societyId: string; open: boolean }) {
  const data = useQuery(api.payroll.ledgerAccounts, open ? { societyId } : "skip") as AccountsResponse | undefined;
  if (!open) return null;
  return (
    <>
      <AgencyAccountsSection societyId={societyId} data={data} />
      <PayRunApprovalSection societyId={societyId} data={data} />
      <PayrollAccountsSection societyId={societyId} data={data} />
    </>
  );
}

function AccountNumberRow({ label, value, note }: { label: string; value: string | null; note?: string }) {
  const toast = useToast();
  const [shown, setShown] = useState(false);
  const copy = async () => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied`);
    } catch {
      toast.error("Couldn't copy", "Your browser didn't allow it. Show the number and copy it by hand.");
    }
  };
  return (
    <div className="agency-accounts__row">
      <dt>{label}</dt>
      <dd>
        {value ? (
          <>
            <span className="num agency-accounts__value">{shown ? value : maskAccountNumber(value)}</span>
            <span className="agency-accounts__buttons">
              <button type="button" className="btn btn--sm btn--ghost" onClick={() => setShown((was) => !was)} aria-pressed={shown}>{shown ? "Hide" : "Show"}</button>
              <button type="button" className="btn btn--sm btn--ghost" onClick={() => void copy()}>Copy</button>
            </span>
          </>
        ) : (
          <span className="muted">{note ?? "Not entered"}</span>
        )}
      </dd>
    </div>
  );
}

/** The CRA, WorkSafeBC and Employer Health Tax account numbers in one place, masked. */
function AgencyAccountsSection({ societyId, data }: { societyId: string; data: AccountsResponse | undefined }) {
  const toast = useToast();
  const permissions = usePermissions();
  const canWrite = permissions.loaded && permissions.can("financials:write");
  const save = useMutation(api.payroll.saveEhtAccount);
  const [editing, setEditing] = useState(false);
  const [eht, setEht] = useState("");
  const [busy, setBusy] = useState(false);
  const accounts = data?.agencyAccounts;
  const submit = async () => {
    setBusy(true);
    try {
      await save({ societyId, ehtAccountNumber: eht });
      toast.success("Employer Health Tax account saved");
      setEditing(false);
    } catch (cause) {
      toast.error("Couldn't save the account number", errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="register-section" aria-labelledby="agency-accounts-title">
      <h3 className="register-section__title" id="agency-accounts-title">Agency account numbers</h3>
      {accounts === undefined ? (
        <p className="muted" role="status">Loading account numbers…</p>
      ) : (
        <dl className="agency-accounts">
          <AccountNumberRow label="CRA payroll account (RP)" value={accounts.cra} note="Not entered. Add it under CRA remittances above." />
          <AccountNumberRow label={`${accounts.workSafeBoard && accounts.workSafeBoard !== "Other" ? accounts.workSafeBoard : "WorkSafeBC"} account`} value={accounts.workSafe} note="Not entered. Add it under Workers' compensation above." />
          <AccountNumberRow label="B.C. Employer Health Tax account" value={accounts.eht} />
        </dl>
      )}
      {accounts && canWrite && !editing && (
        <button type="button" className="btn btn--sm" onClick={() => { setEht(accounts.eht ?? ""); setEditing(true); }}>
          {accounts.eht ? "Change the Employer Health Tax account" : "Add the Employer Health Tax account"}
        </button>
      )}
      {editing && (
        <div className="agency-accounts__edit">
          <Field label="B.C. Employer Health Tax account" hint="From your EHT registration with B.C.'s Ministry of Finance. Leave blank to remove it.">
            <input className="input" value={eht} maxLength={40} autoComplete="off" onChange={(event) => setEht(event.target.value)} />
          </Field>
          <div className="payroll-posting__actions">
            <button type="button" className="btn" onClick={() => setEditing(false)} disabled={busy}>Cancel</button>
            <button type="button" className="btn btn--accent" onClick={() => void submit()} disabled={busy}>{busy ? "Saving…" : "Save"}</button>
          </div>
        </div>
      )}
    </section>
  );
}

function PayRunApprovalSection({ societyId, data }: { societyId: string; data: AccountsResponse | undefined }) {
  const toast = useToast();
  const permissions = usePermissions();
  const isOwner = permissions.loaded && permissions.can("settings:manage");
  const save = useMutation(api.payroll.saveSelfApproval);
  const [busy, setBusy] = useState(false);
  const allowed = data?.allowPayrollSelfApproval ?? false;
  const toggle = async (next: boolean) => {
    setBusy(true);
    try {
      await save({ societyId, allowPayrollSelfApproval: next });
      toast.success(next ? "Preparers can approve their own pay runs" : "Someone else approves each pay run");
    } catch (cause) {
      toast.error("Couldn't change the approval rule", errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="register-section" aria-labelledby="payroll-approval-title">
      <h3 className="register-section__title" id="payroll-approval-title">Pay run approval</h3>
      <p className="register-hint">
        The person who prepares a calculated pay run can't also approve it while someone else here can approve payroll (owners, admins and treasurers).
        In a one-person office they can, and the run shows it was approved by the preparer.
      </p>
      {/* The switch is the owner's; everyone else sees how it is set. */}
      {isOwner ? (
        <label className="payroll-posting__toggle">
          <input type="checkbox" checked={allowed} disabled={busy || data === undefined} onChange={(event) => void toggle(event.target.checked)} />
          <span>Let the preparer approve their own pay runs</span>
        </label>
      ) : data ? (
        <p className="register-hint">
          <strong>{allowed ? "Preparers may approve their own pay runs here." : "Someone other than the preparer approves each pay run."}</strong> Only an owner can change this.
        </p>
      ) : null}
      {data && <p className="register-hint">{data.approverCount === 1 ? "1 person" : `${data.approverCount} people`} in this workspace can approve payroll.</p>}
    </section>
  );
}

function PayrollAccountsSection({ societyId, data }: { societyId: string; data: AccountsResponse | undefined }) {
  const toast = useToast();
  const permissions = usePermissions();
  const canManage = permissions.loaded && permissions.can("financials:manage");
  const save = useMutation(api.payroll.saveLedgerAccounts);
  const [draft, setDraft] = useState<Partial<Record<PayrollLedgerRoleKey, string>>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (data) setDraft(data.chosen);
  }, [data]);
  const changed = useMemo(() => JSON.stringify(draft) !== JSON.stringify(data?.chosen ?? {}), [draft, data]);
  const submit = async () => {
    setBusy(true);
    try {
      const accounts = Object.fromEntries(Object.entries(draft).filter(([, id]) => Boolean(id)));
      await save({ societyId, accounts });
      toast.success("Payroll accounts saved", "New payroll journals use them. Journals already posted stay as they are.");
    } catch (cause) {
      toast.error("Couldn't save the payroll accounts", errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="register-section" aria-labelledby="payroll-accounts-title">
      <h3 className="register-section__title" id="payroll-accounts-title">Payroll accounts</h3>
      <p className="register-hint">
        Where payroll journals post. Each amount owed has its own payable, so paying the CRA clears only what's owed to the CRA, and union dues, RRSP
        contributions, vacation pay, WorkSafeBC and the Employer Health Tax can each be reconciled. An account you don't choose is added to your chart of
        accounts the first time a journal needs it. Changes apply to new journals only.
      </p>
      {data === undefined ? (
        <p className="muted" role="status">Loading payroll accounts…</p>
      ) : !data.cadBooks ? (
        <InspectorNote tone="warn" title="Books aren't in Canadian dollars">Payroll posts only to books kept in Canadian dollars.</InspectorNote>
      ) : (
        <>
          <div className="payroll-accounts">
            {PAYROLL_LEDGER_ROLES.map((role) => {
              const state = data.states.find((item) => item.key === role.key);
              const options = data.options.filter((option) => option.accountType === role.accountType).map((option) => ({ value: option._id, label: accountChoiceLabel(option, option.code ? `${option.code} · ${option.name}` : option.name) }));
              const fallback = state?.source === "found" ? `Using ${state.accountName}` : `New account: ${role.name}`;
              return (
                <Field key={role.key} label={role.name} hint={role.core ? `${role.hint} Needed to post calculated runs automatically.` : role.hint}>
                  <Select
                    value={draft[role.key] ?? ""}
                    onChange={(value) => setDraft((previous) => ({ ...previous, [role.key]: value || undefined }))}
                    options={options}
                    placeholder={fallback}
                    clearable
                    clearLabel={fallback}
                    disabled={!canManage || busy}
                  />
                </Field>
              );
            })}
          </div>
          {canManage ? (
            <div className="payroll-posting__actions">
              <button type="button" className="btn btn--accent" disabled={!changed || busy} onClick={() => void submit()}>
                {busy ? "Saving…" : "Save payroll accounts"}
              </button>
            </div>
          ) : (
            <p className="register-hint">Owners, admins and treasurers choose the payroll accounts.</p>
          )}
        </>
      )}
    </section>
  );
}
