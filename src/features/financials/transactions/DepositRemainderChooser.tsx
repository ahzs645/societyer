import { Money } from "../../../components/Money";
import { Select } from "../../../components/Select";

/** Who the rest of a deposit can be kept for, and the income accounts it can go to (invoices:bankMatch `remainder`). */
export type DepositRemainderOptions = {
  customers: Array<{ key: string; partyKind: string; memberId?: string; counterpartyId?: string; name: string }>;
  suggestedCustomerKey: string | null;
  incomeAllowed: boolean;
  incomeAccounts: Array<{ _id: string; label: string }>;
  defaultIncomeAccountId: string | null;
  creditAccountLabel: string | null;
};

export type RemainderKind = "credit" | "income" | "more";
export type RemainderState = { kind: RemainderKind; customerKey: string; newName: string; accountId: string };

/** The value for "Someone not listed": the person types the customer's name. */
export const NEW_CUSTOMER = "__new";

const PARTY_HINT: Record<string, string> = { member: "Member", organization: "Customer", custom: "One-off" };

/** What matchBankLine takes for the chosen rest, or null when nothing is chosen yet. */
export function remainderRequest(state: RemainderState, options: DepositRemainderOptions) {
  if (state.kind === "income") return { kind: "income" as const, ...(state.accountId ? { accountId: state.accountId } : {}) };
  if (state.kind !== "credit") return null;
  if (state.customerKey === NEW_CUSTOMER) {
    const name = state.newName.trim();
    return name ? { kind: "credit" as const, customer: { partyKind: "custom", name } } : null;
  }
  const customer = options.customers.find((row) => row.key === state.customerKey);
  if (!customer) return null;
  return {
    kind: "credit" as const,
    customer: { partyKind: customer.partyKind, name: customer.name, ...(customer.memberId ? { memberId: customer.memberId } : {}), ...(customer.counterpartyId ? { counterpartyId: customer.counterpartyId } : {}) },
  };
}

/**
 * What happens to the part of a deposit no invoice takes: kept as a
 * customer's credit, recorded as other income (beside invoices), or matched
 * to more invoices. Whatever is chosen, the whole deposit goes into the
 * books; nothing is left unposted.
 */
export function DepositRemainderChooser({ restCents, currency, options, hasInvoices, wholeLine, state, onChange, disabled }: {
  restCents: number;
  currency: string;
  options: DepositRemainderOptions;
  /** Invoices take part of the line (applied or chosen): other income is offered only then. */
  hasInvoices: boolean;
  /** No invoice at all: the whole deposit can be kept as a customer's deposit. */
  wholeLine: boolean;
  state: RemainderState;
  onChange: (next: RemainderState) => void;
  disabled?: boolean;
}) {
  const set = (patch: Partial<RemainderState>) => onChange({ ...state, ...patch });
  const customerOptions = [
    ...options.customers.map((row) => ({ value: row.key, label: row.name, hint: PARTY_HINT[row.partyKind] ?? "Customer" })),
    { value: NEW_CUSTOMER, label: "Someone not listed…" },
  ];
  const incomeOptions = options.incomeAccounts.map((row) => ({ value: row._id, label: row.label }));
  const amount = <Money cents={restCents} currency={currency} />;
  return (
    <fieldset className="bank-match__rest" disabled={disabled}>
      <legend className="bank-match__rest-title">{wholeLine ? <>No invoice takes this deposit. What is it?</> : <>What happens to the {amount} left?</>}</legend>
      <label className="bank-match__rest-option">
        <input type="radio" name="bank-match-rest" checked={state.kind === "credit"} onChange={() => set({ kind: "credit" })} />
        <span className="bank-match__rest-text">
          <strong>{wholeLine ? <>A deposit from a customer, kept as their credit</> : <>Keep {amount} as the customer's credit</>}</strong>
          <span className="muted">It is held for them{options.creditAccountLabel ? ` in ${options.creditAccountLabel}` : " as a liability"} until it pays one of their invoices or is refunded. It isn't income yet.</span>
        </span>
      </label>
      {state.kind === "credit" && (
        <div className="bank-match__rest-field">
          <Select<string>
            value={state.customerKey}
            onChange={(value) => set({ customerKey: value })}
            options={customerOptions}
            placeholder="Choose the customer"
            searchable
            sheetTitle="Keep the credit for"
            aria-label="Customer the credit is kept for"
          />
          {state.customerKey === NEW_CUSTOMER && (
            <input className="input" value={state.newName} maxLength={200} onChange={(event) => set({ newName: event.target.value })} placeholder="Customer's name" aria-label="Customer's name" />
          )}
        </div>
      )}
      {hasInvoices && options.incomeAllowed !== false && (
        <>
          <label className="bank-match__rest-option">
            <input type="radio" name="bank-match-rest" checked={state.kind === "income"} onChange={() => set({ kind: "income" })} />
            <span className="bank-match__rest-text">
              <strong>Record {amount} as other income</strong>
              <span className="muted">For money that isn't owed back, such as a tip or a rounding difference.</span>
            </span>
          </label>
          {state.kind === "income" && (
            <div className="bank-match__rest-field">
              <Select<string>
                value={state.accountId}
                onChange={(value) => set({ accountId: value })}
                options={incomeOptions}
                placeholder={options.defaultIncomeAccountId ? "Choose the account" : "Other income (created when used)"}
                searchable
                sheetTitle="Income account"
                aria-label="Income account for the rest"
                clearable={!options.defaultIncomeAccountId}
                clearLabel="Other income (created when used)"
              />
            </div>
          )}
        </>
      )}
      <label className="bank-match__rest-option">
        <input type="radio" name="bank-match-rest" checked={state.kind === "more"} onChange={() => set({ kind: "more" })} />
        <span className="bank-match__rest-text">
          <strong>{wholeLine ? "Match it to invoices" : "Match more invoices"}</strong>
          <span className="muted">{wholeLine ? "Choose the invoices it pays above." : "Choose them above until nothing is left."}</span>
        </span>
      </label>
    </fieldset>
  );
}
