import { useRef, useState, type ReactNode } from "react";
import { formatMoney } from "@/lib/money";
import { accountChoiceLabel, pickableAccounts } from "../../../../shared/accountPicker";
import { DatePicker } from "@/components/DatePicker";
import "./financeWorkflow.css";

/**
 * The shared date picker inside a workflow form that reads its values with
 * FormData: the chosen date travels in a hidden input named `name`.
 */
export function FormDateField({ name, defaultValue, min, max, onChange, required = false, readOnly = false }: {
  name: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  min?: string;
  max?: string;
  required?: boolean;
  readOnly?: boolean;
}) {
  const [value, setValue] = useState(defaultValue ?? "");
  return <>
    <DatePicker value={value} onChange={(date) => { setValue(date); onChange?.(date); }} min={min} max={max} disabled={readOnly} clearable={!required} />
    <input type="hidden" name={name} value={value} />
  </>;
}

export function useFinanceOperation() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean }>();
  async function run(work: () => Promise<unknown>, success?: string) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setMessage(undefined);
    try {
      await work();
      if (success) setMessage({ text: success, error: false });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : "Try again.", error: true });
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { busy, run, feedback: message && <p className={message.error ? "notice notice--error" : "notice notice--info"} role={message.error ? "alert" : "status"}>{message.text}</p> };
}

export function AccountSelect({ label, value, onChange, accounts, placeholder = "Choose an account", required = false, disabled = false }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  accounts: readonly { _id: string; code?: string; name: string; archivedAtISO?: string | null }[];
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
}) {
  return <label>{label}<select required={required} disabled={disabled} value={value} onChange={(event) => onChange(event.target.value)}>
    <option value="">{placeholder}</option>
    {value && !accounts.some((account) => account._id === value) && <option value={value}>Unavailable account</option>}
    {pickableAccounts(accounts, value).map((account) => <option key={account._id} value={account._id}>{accountChoiceLabel(account, [account.code, account.name].filter(Boolean).join(" · "))}</option>)}
  </select></label>;
}

export function FinancePanel({ title, children }: { title: string; children: ReactNode }) {
  return <section className="panel finance-workflow">
    <h2 className="card__title">{title}</h2>
    {children}
  </section>;
}

export function readCents(raw: string): number {
  const value = raw.trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) throw new Error("Enter an amount with up to two decimal places.");
  const [whole, fraction = ""] = value.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents)) throw new Error("The amount is too large.");
  return cents;
}

export const money = (cents: number, currency = "CAD") => formatMoney(cents, { currency });
