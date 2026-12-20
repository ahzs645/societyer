import { FinanceFormDrawer } from "../components/FinanceFormDrawer";
import { useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { usePermissionedMutation } from "@/hooks/usePermissionedMutation";
import { Field } from "@/components/ui";
import { Select } from "@/components/Select";
import { DatePicker } from "@/components/DatePicker";
import { Money } from "@/components/Money";
import { Segmented } from "@/components/primitives";
import { useToast } from "@/components/Toast";
import { formatDate } from "@/lib/format";
import { formatMoney, parseMoneyInput } from "@/lib/money";
import { chequeNumberProblem } from "../../../../shared/cheques";
import { errorText, type ChequePayOptions, type ChequeRegister } from "./types";

type Pays = "bill" | "claim" | "payout" | "other";
const PAYS_LABEL: Record<Pays, string> = { bill: "A bill", claim: "A claim", payout: "A payout", other: "Something else" };

/**
 * Enter a cheque by hand: the bank account and number (the next number is
 * suggested and a used one refused), the date, what it pays (one or more
 * bills of one vendor, an approved claim, a payout, or something else charged
 * to an account), the memo and the two signers. Paying a bill or a claim
 * records that payment, as paying it from the bill or claim would.
 */
export function ChequeForm({ societyId, data, onClose, onSaved }: { societyId: string; data: ChequeRegister; onClose: () => void; onSaved: (id: string) => void }) {
  const { canWrite } = useFinancePermissions();
  const create = usePermissionedMutation(api.cheques.create, canWrite);
  const options = useQuery(api.cheques.payOptions, { societyId }) as ChequePayOptions | undefined;
  const toast = useToast();
  const bankAccounts = data.accounts;
  const [bankAccountId, setBankAccountId] = useState(bankAccounts[0]?._id ?? "");
  const account = bankAccounts.find((row) => row._id === bankAccountId);
  const [number, setNumber] = useState(account?.nextNumber ?? "");
  const [numberTouched, setNumberTouched] = useState(false);
  const [date, setDate] = useState(data.today);
  const [pays, setPays] = useState<Pays>("bill");
  const [billIds, setBillIds] = useState<string[]>([]);
  const [claimId, setClaimId] = useState("");
  const [payoutId, setPayoutId] = useState("");
  const [accountId, setAccountId] = useState("");
  const [payeeName, setPayeeName] = useState("");
  const [vendorId, setVendorId] = useState("");
  const [amount, setAmount] = useState("");
  const [memo, setMemo] = useState("");
  const [signers, setSigners] = useState<[string, string]>(["", ""]);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const check = useQuery(api.cheques.nextNumber, bankAccountId && number && !chequeNumberProblem(number) ? { societyId, bankAccountId, number } : "skip") as { nextNumber: string; taken: { number: string; payeeName: string; date: string } | null } | undefined;

  const firstBill = options?.bills.find((bill) => bill._id === billIds[0]);
  const sameVendor = useMemo(() => (firstBill ? (options?.bills ?? []).filter((bill) => bill._id !== firstBill._id && (bill.vendorId ? bill.vendorId === firstBill.vendorId : bill.vendorName === firstBill.vendorName)) : []), [firstBill, options]);
  const chosenBills = (options?.bills ?? []).filter((bill) => billIds.includes(bill._id));
  const claim = options?.claims.find((row) => row._id === claimId);
  const payout = options?.payouts.find((row) => row._id === payoutId);
  const amountCents = pays === "bill" ? chosenBills.reduce((sum, bill) => sum + bill.balanceCents, 0) : pays === "claim" ? claim?.amountCents ?? 0 : pays === "payout" && !amount ? payout?.amountCents ?? 0 : parseMoneyInput(amount) ?? 0;
  const accountOptions = (options?.expenseAccounts ?? []).map((row) => ({ value: row._id, label: row.code ? `${row.code} · ${row.name}` : row.name }));

  const numberProblem = chequeNumberProblem(number) ?? (check?.taken ? `Cheque ${check.taken.number} is already in the register (${check.taken.payeeName}, ${formatDate(check.taken.date)}).` : null);
  const problems: Record<string, string | null> = {
    bank: bankAccountId ? null : "Choose the bank account.",
    number: numberProblem,
    bill: pays === "bill" && !chosenBills.length ? "Choose the bill this cheque pays." : null,
    claim: pays === "claim" && !claim ? "Choose the claim." : null,
    payout: pays === "payout" && !payout ? "Choose the payout." : null,
    account: (pays === "claim" || pays === "payout" || pays === "other") && !accountId ? "Choose the account." : null,
    payee: pays === "other" && !payeeName.trim() ? "Enter who the cheque is payable to." : null,
    amount: amountCents > 0 ? null : "Enter the amount.",
  };
  const show = (key: string) => (tried ? problems[key] ?? undefined : undefined);
  const signerOptions = data.signerOptions.map((signer) => ({ value: signer.name, label: signer.title ? `${signer.name} · ${signer.title}` : signer.name }));

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (Object.values(problems).some(Boolean)) return;
    setBusy(true);
    try {
      const chosenSigners = signers.filter(Boolean).map((name) => {
        const known = data.signerOptions.find((signer) => signer.name === name);
        return { name, ...(known?.userId ? { userId: known.userId } : {}), ...(known?.title ? { title: known.title } : {}) };
      });
      const id = await create({
        societyId,
        bankAccountId,
        number: number.trim(),
        date,
        pays,
        ...(pays === "bill" ? { billIds } : {}),
        ...(pays === "claim" ? { expenseReportId: claimId, expenseAccountId: accountId } : {}),
        ...(pays === "payout" ? { payableItemId: payoutId, accountId, payeeName: payout?.payeeName, amountCents } : {}),
        ...(pays === "other" ? { accountId, payeeName: payeeName.trim(), amountCents, ...(vendorId ? { vendorId } : {}) } : {}),
        ...(memo.trim() ? { memo: memo.trim() } : {}),
        ...(chosenSigners.length ? { signers: chosenSigners } : {}),
      }) as string;
      toast.success(`Cheque ${number.trim()} recorded`, pays === "bill" ? "The bill payment is recorded too." : pays === "claim" ? "The claim is marked paid." : "It's in the books as an outstanding payment until it clears.");
      onSaved(id);
    } catch (error) {
      toast.error("Couldn't record the cheque", errorText(error));
    } finally {
      setBusy(false);
    }
  };

  if (!bankAccounts.length) {
    return <p className="muted">Add a bank account under Accounts first; cheques are drawn on a bank account.</p>;
  }

  return (
    <FinanceFormDrawer
      title="New cheque" className="cheque-form-drawer"
      draft={{ bankAccountId, number, date, pays, billIds, claimId, payoutId, accountId, payeeName, vendorId, amount, memo, signers }}
      summary={amountCents > 0 ? <span className="cheque-form__total">Cheque for <Money cents={amountCents} /></span> : null}
      formClassName="cheque-form" onClose={onClose} onSubmit={submit}
      busy={busy} disabled={!canWrite} submitLabel="Record cheque"
    >
      <div className="cheque-form__grid">
        <Field label="Bank account" error={show("bank")}>
          <Select value={bankAccountId} onChange={(value) => { setBankAccountId(value); if (!numberTouched) setNumber(bankAccounts.find((row) => row._id === value)?.nextNumber ?? ""); }} options={bankAccounts.map((row) => ({ value: row._id, label: row.name }))} placeholder="Choose account" />
        </Field>
        <Field label="Cheque number" hint={account?.nextNumber ? `Next on ${account.name}: ${account.nextNumber}` : "The number printed on the cheque."} error={tried ? problems.number ?? undefined : check?.taken ? problems.number ?? undefined : undefined}>
          <input className="input" inputMode="numeric" value={number} maxLength={12} onChange={(event) => { setNumber(event.target.value); setNumberTouched(true); }} />
        </Field>
        <Field label="Cheque date">
          <DatePicker value={date} clearable={false} onChange={(value) => value && setDate(value)} />
        </Field>
      </div>

      <Field label="What it pays">
        <Segmented<Pays> value={pays} onChange={(next) => { setPays(next); setAccountId(""); }} items={(Object.keys(PAYS_LABEL) as Pays[]).map((id) => ({ id, label: PAYS_LABEL[id] }))} aria-label="What the cheque pays" />
      </Field>

      {options === undefined ? <p className="muted">Loading what's open to pay…</p> : null}
      {options && pays === "bill" && (
        <>
          <Field label="Bill" error={show("bill")} hint={options.bills.length ? undefined : "No approved bill is waiting to be paid."}>
            <Select value={billIds[0] ?? ""} onChange={(value) => setBillIds(value ? [value] : [])} searchable placeholder="Choose a bill"
              options={options.bills.map((bill) => ({ value: bill._id, label: `${bill.vendorName}${bill.billNumber ? ` · ${bill.billNumber}` : ""} · ${formatMoney(bill.balanceCents)} · due ${formatDate(bill.dueDate)}` }))} />
          </Field>
          {sameVendor.length > 0 && (
            <fieldset className="cheque-form__more">
              <legend>Also pay on this cheque</legend>
              {sameVendor.map((bill) => (
                <label key={bill._id} className="check-row cheque-form__bill">
                  <input type="checkbox" checked={billIds.includes(bill._id)} onChange={(event) => setBillIds(event.target.checked ? [...billIds, bill._id] : billIds.filter((id) => id !== bill._id))} />
                  <span className="cheque-form__bill-name">{bill.billNumber ? `Bill ${bill.billNumber}` : "Bill"} · due {formatDate(bill.dueDate)}</span>
                  <Money cents={bill.balanceCents} currency={bill.currency} />
                </label>
              ))}
            </fieldset>
          )}
        </>
      )}
      {options && pays === "claim" && (
        <div className="cheque-form__grid">
          <Field label="Claim" error={show("claim")} hint={options.claims.length ? undefined : "No approved claim is waiting to be paid."}>
            <Select value={claimId} onChange={setClaimId} searchable placeholder="Choose a claim" options={options.claims.map((row) => ({ value: row._id, label: `${row.claimantName} · ${row.title} · ${formatMoney(row.amountCents)}` }))} />
          </Field>
          <Field label="Expense account" error={show("account")}>
            <Select value={accountId} onChange={setAccountId} searchable placeholder="Choose account" options={accountOptions} />
          </Field>
        </div>
      )}
      {options && pays === "payout" && (
        <div className="cheque-form__grid">
          <Field label="Payout" error={show("payout")} hint={options.payouts.length ? undefined : "No payout is waiting to be paid."}>
            <Select value={payoutId} onChange={setPayoutId} searchable placeholder="Choose a payout" options={options.payouts.map((row) => ({ value: row._id, label: `${row.payeeName} · ${row.description} · ${formatMoney(row.amountCents)}` }))} />
          </Field>
          <Field label="Charged to" error={show("account")}>
            <Select value={accountId} onChange={setAccountId} searchable placeholder="Choose account" options={accountOptions} />
          </Field>
        </div>
      )}
      {options && pays === "other" && (
        <div className="cheque-form__grid">
          <Field label="Payable to" error={show("payee")}>
            <input className="input" value={payeeName} maxLength={160} onChange={(event) => setPayeeName(event.target.value)} />
          </Field>
          <Field label="Amount" error={show("amount")}>
            <input className="input input--money" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />
          </Field>
          <Field label="Charged to" error={show("account")}>
            <Select value={accountId} onChange={setAccountId} searchable placeholder="Choose account" options={accountOptions} />
          </Field>
          <Field label="Vendor (optional)">
            <Select value={vendorId} onChange={setVendorId} searchable clearable clearLabel="None" placeholder="None" options={options.vendors.map((row) => ({ value: row._id, label: row.name }))} />
          </Field>
        </div>
      )}

      <div className="cheque-form__grid">
        <Field label="Memo (optional)">
          <input className="input" value={memo} maxLength={300} onChange={(event) => setMemo(event.target.value)} placeholder="What the memo line says" />
        </Field>
        {[0, 1].map((slot) => (
          <Field key={slot} label={slot === 0 ? "First signer" : "Second signer"} hint={slot === 1 && !signerOptions.length ? "Add officers to the approval rules or signing authorities to choose them here." : undefined}>
            <Select value={signers[slot]} onChange={(value) => setSigners(slot === 0 ? [value, signers[1]] : [signers[0], value])} clearable clearLabel="Nobody" placeholder="Choose a signing officer"
              options={signerOptions.filter((option) => option.value !== signers[slot === 0 ? 1 : 0])} aria-label={slot === 0 ? "First signer" : "Second signer"} />
          </Field>
        ))}
      </div>

    </FinanceFormDrawer>
  );
}
