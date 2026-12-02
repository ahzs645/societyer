import { useState } from "react";
import { useAction, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { DatePicker } from "../../components/DatePicker";
import { Select } from "../../components/Select";
import { Field } from "../../components/ui";
import { api } from "../../lib/convexApi";
import { isLocalDataRuntime } from "../../lib/staticRuntime";
import type { PayrollProviderInfo, PayrollProviderOperationInfo, PayrollProviderPage } from "../../../shared/payrollProviderTypes";

type ReadProvider = (args: { provider: string; operation: string; inputs: Record<string, string>; cursor?: string }) => Promise<PayrollProviderPage>;

function ProviderLookup({ provider, operation, read }: { provider: string; operation: PayrollProviderOperationInfo; read: ReadProvider }) {
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [page, setPage] = useState<PayrollProviderPage>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const change = (key: string, value: string) => {
    setInputs((current) => ({ ...current, [key]: value }));
    setPage(undefined);
    setError("");
  };
  const lookup = async (cursor?: string) => {
    setBusy(true);
    setError("");
    if (!cursor) setPage(undefined);
    try {
      setPage(await read({ provider, operation: operation.key, inputs, ...(cursor ? { cursor } : {}) }));
    } catch (cause) {
      setError(cause instanceof ConvexError && typeof cause.data === "string" ? cause.data : "The lookup failed. Check the connection and try again.");
    } finally {
      setBusy(false);
    }
  };
  return <div className="form-stack">
    {operation.inputs.map((input) => <Field key={input.key} label={input.label} required={input.required}>
      {input.type === "date" ? <DatePicker disabled={busy} value={inputs[input.key] ?? ""} onChange={(value) => change(input.key, value)} />
        : <input className="input" disabled={busy} maxLength={500} value={inputs[input.key] ?? ""} onChange={(event) => change(input.key, event.target.value)} />}
    </Field>)}
    <div className="btn-row"><button className="btn btn--sm" type="button" disabled={busy || operation.inputs.some((input) => input.required && !inputs[input.key]?.trim())} onClick={() => void lookup()}>{operation.label}</button></div>
    {busy && <p className="register-hint" role="status">Contacting the provider…</p>}
    {error && <p className="field__error" role="alert">{error}</p>}
    {page && <div aria-live="polite">
      <p className="register-hint">{page.rows.length ? `Provider returned ${page.rows.length} ${page.rows.length === 1 ? "record" : "records"} on this page.` : "Connection verified. The provider returned no records for this lookup."}</p>
      {page.rows.length > 0 && <ul>{page.rows.map((row, index) => <li key={index}>{row.label}{row.detail && ` · ${row.detail}`}</li>)}</ul>}
      {page.nextCursor && <button className="btn btn--sm" type="button" disabled={busy} onClick={() => void lookup(page.nextCursor)}>Next page</button>}
    </div>}
  </div>;
}

export function PayrollProviderOptions({ providers, canWrite, read }: { providers: PayrollProviderInfo[]; canWrite: boolean; read: ReadProvider }) {
  const [choice, setChoice] = useState("");
  const provider = providers.find((entry) => entry.key === choice) ?? providers[0];
  if (!provider) return <p className="register-hint">No provider adapters are installed.</p>;
  return <div className="form-stack">
    {providers.length > 1 && <Field label="Provider connection"><Select value={provider.key} options={providers.map(({ key, name }) => ({ value: key, label: name }))} onChange={setChoice} /></Field>}
    <p className="register-hint"><strong>{provider.name}</strong> · {provider.status === "configured" ? `Credentials configured (${provider.environment === "sandbox" ? "sandbox" : "production"})`
      : provider.status === "unconfigured" ? "No connection assigned to this workspace" : "Connection configuration needs attention"}. <a className="text-link" href={provider.documentation} target="_blank" rel="noreferrer">Provider documentation</a></p>
    {provider.status === "configured" && (canWrite ? provider.operations.map((operation) =>
      <ProviderLookup key={`${provider.key}-${provider.environment}-${operation.key}`} provider={provider.key} operation={operation} read={read} />)
      : <p className="register-hint">Finance edit access is required to run provider lookups.</p>)}
    {provider.status !== "configured" && <p className="register-hint">A deployment administrator can assign this workspace a licensed account and server credential.</p>}
  </div>;
}

export function PayrollProviderPanel({ societyId, canWrite }: { societyId: string; canWrite: boolean }) {
  const local = isLocalDataRuntime();
  const [expanded, setExpanded] = useState(false);
  const providers = useQuery(api.payroll.providerCatalog, expanded && !local ? { societyId } : "skip") as PayrollProviderInfo[] | undefined;
  const read = useAction(api.payroll.readProvider);
  return <details className="disclosure" onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary>Licensed provider connection (optional)</summary>
    {expanded && <div className="form-stack">
      {local ? <p className="register-hint">Manual entry and CSV import are available in this workspace. Provider lookups use a licensed connection in a hosted workspace.</p>
        : providers ? <PayrollProviderOptions providers={providers} canWrite={canWrite} read={(args) => read({ ...args, societyId })} />
        : <p className="register-hint" role="status">Loading provider connections…</p>}
      <a className="text-link" href="https://github.com/ahzs645/societyer/blob/main/docs/payroll-provider-setup.md" target="_blank" rel="noreferrer">Payroll setup and provider guide</a>
    </div>}
  </details>;
}
