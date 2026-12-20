import { recordSaveShortcut } from "@/lib/dialogForm";
import { useId, useState } from "react";
import { useDirtyCloseGuard } from "@/hooks/useDirtyCloseGuard";
import { Drawer } from "@/components/ui";
import { useMutation } from "convex/react";
import { api } from "@/lib/convexApi";
import { MANUAL_PAYMENT_METHODS, MANUAL_PAYMENT_METHOD_LABELS, PAYMENT_BATCH_FORMATS, PAYMENT_BATCH_FORMAT_LABELS } from "../../../../shared/paymentFiles";
import type { ItemInput, workspacePortable } from "../../../../shared/functions/paymentBatches";
import { AccountSelect, FinancePanel, FormDateField, readCents, useFinanceOperation } from "./financeWorkflow";
import { Money } from "@/components/Money";
import { formatDate } from "@/lib/format";
import { isLocalDataRuntime } from "@/lib/staticRuntime";

export type BatchWorkspace = Awaited<ReturnType<typeof workspacePortable>>;
export type Batch = BatchWorkspace["batches"][number];
const payeeKinds = { vendor: "Vendor", person: "Person", employee: "Employee", other: "Other" };

export function BatchSettings({ societyId, data }: { societyId: string; data: BatchWorkspace }) {
  const save = useMutation(api.paymentBatches.saveSettings);
  const settings = data.settings;
  const [funding, setFunding] = useState(settings.fundingAccountId ?? "");
  const { busy, run, feedback } = useFinanceOperation();
  return <FinancePanel title="Bank file settings">
    <p>CPA-005 exports use the Central 1 PaymentStream AFT file upload profile.</p>
    <form className="finance-workflow__stack" onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      void run(() => save({
        societyId,
        originatorId: String(fields.get("originatorId")),
        destinationDataCentre: String(fields.get("dataCentre")),
        originatorShortName: String(fields.get("shortName")),
        originatorLongName: String(fields.get("longName")),
        nextFileCreationNumber: Number(fields.get("nextNumber")),
        defaultFormat: String(fields.get("format")),
        fundingAccountId: funding || null,
      }), "Bank file settings saved.");
    }}>
      <div className="finance-workflow__grid">
        <label>Originator ID<input name="originatorId" maxLength={10} defaultValue={settings.originatorId} /></label>
        <label>Destination data centre<input name="dataCentre" inputMode="numeric" maxLength={5} defaultValue={settings.destinationDataCentre} /></label>
        <label>Originator short name<input name="shortName" maxLength={15} defaultValue={settings.originatorShortName} /></label>
        <label>Originator full name<input name="longName" maxLength={30} defaultValue={settings.originatorLongName} /></label>
        <label>Next file number<input name="nextNumber" type="number" min={1} max={9999} required defaultValue={settings.nextFileCreationNumber} /></label>
        <AccountSelect label="Funding bank account" accounts={data.bankAccounts} value={funding} onChange={setFunding} />
        <label>New batches are paid by<select name="format" defaultValue={settings.defaultFormat}>
          {PAYMENT_BATCH_FORMATS.map((format) => <option key={format} value={format}>{PAYMENT_BATCH_FORMAT_LABELS[format]}</option>)}
        </select></label>
      </div>
      <div className="finance-workflow__actions"><button className="btn btn--accent" disabled={busy}>Save bank file settings</button></div>
      {feedback}
    </form>
    <BankingForm societyId={societyId} title="Account for returned payments" banking={settings.returnBanking} />
  </FinancePanel>;
}

export function BankingForm({ societyId, payeeId, title, banking, updatedAtISO, needsCheck }: {
  societyId: string;
  payeeId?: string;
  title: string;
  banking?: { institution: string; transitMasked: string; accountMasked: string };
  /** When the bank details were last saved. */
  updatedAtISO?: string;
  /** A payment to this payee came back. */
  needsCheck?: boolean;
}) {
  const savePayee = useMutation(api.paymentBatches.savePayeeBanking);
  const saveReturn = useMutation(api.paymentBatches.saveReturnBanking);
  const { busy, run, feedback } = useFinanceOperation();
  return <details>
    <summary>
      {title}{banking ? ` · ${banking.institution} / ${banking.transitMasked} / ${banking.accountMasked}` : " · No details saved"}
      {updatedAtISO ? ` · changed ${formatDate(updatedAtISO)}` : ""}
      {needsCheck && <span className="batch-items__warn"> · A payment came back: check these details</span>}
    </summary>
    <form className="finance-workflow__stack" autoComplete="off" onSubmit={(event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const fields = new FormData(form);
      const details = { institution: String(fields.get("institution")), transit: String(fields.get("transit")), account: String(fields.get("account")) };
      void run(async () => {
        if (payeeId) await savePayee({ id: payeeId, ...details });
        else await saveReturn({ societyId, ...details });
        form.reset();
      }, "Bank details saved to the encrypted vault.");
    }}>
      <div className="finance-workflow__grid">
        <label>Institution number<input name="institution" inputMode="numeric" pattern="[0-9]{3}" maxLength={3} required /></label>
        <label>Transit number<input name="transit" inputMode="numeric" pattern="[0-9]{5}" maxLength={5} required /></label>
        <label>Account number<input name="account" type="password" inputMode="numeric" pattern="[0-9]{1,12}" maxLength={12} autoComplete="new-password" required /></label>
      </div>
      <div className="finance-workflow__actions"><button className="btn" disabled={busy}>Save bank details</button></div>
      {feedback}
    </form>
  </details>;
}

export function PayeeSetup({ societyId, data, canManage }: { societyId: string; data: BatchWorkspace; canManage: boolean }) {
  const save = useMutation(api.paymentBatches.savePayee);
  const { busy, run, feedback } = useFinanceOperation();
  const [source, setSource] = useState("");
  const sourceOptions = new Map<string, { name: string; kind: string }>();
  data.candidates.bills.forEach((bill) => { if (bill.counterpartyId) sourceOptions.set(`vendor:${bill.counterpartyId}`, { name: bill.payeeName, kind: "vendor" }); });
  data.candidates.claims.forEach((claim) => { if (claim.claimantUserId) sourceOptions.set(`person:${claim.claimantUserId}`, { name: claim.payeeName, kind: "person" }); });
  data.candidates.payroll.forEach((payroll) => payroll.employees.forEach((employee) => sourceOptions.set(`employee:${employee.employeeId}`, { name: employee.name, kind: "employee" })));
  return <FinancePanel title="Payees">
    {canManage && <form className="finance-workflow__stack" onSubmit={(event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const fields = new FormData(form);
      const [kind, id] = source.split(":");
      const selected = sourceOptions.get(source);
      void run(async () => {
        await save({
          societyId,
          name: selected?.name ?? String(fields.get("name")),
          kind: selected?.kind ?? String(fields.get("kind")),
          ...(kind === "vendor" && { counterpartyId: id }),
          ...(kind === "person" && { userId: id }),
          ...(kind === "employee" && { employeeId: id }),
        });
        form.reset();
        setSource("");
      }, "Payee added. Enter its bank details below.");
    }}>
      {sourceOptions.size > 0 && <label>Link to a vendor, claimant, or employee<select value={source} onChange={(event) => setSource(event.target.value)}>
        <option value="">Enter a payee manually</option>
        {[...sourceOptions].map(([key, option]) => <option key={key} value={key}>{option.name} · {payeeKinds[option.kind as keyof typeof payeeKinds]}</option>)}
      </select></label>}
      {!source && <div className="finance-workflow__grid">
        <label>Payee name<input name="name" required maxLength={120} /></label>
        <label>Payee type<select name="kind" defaultValue="vendor">{Object.entries(payeeKinds).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}</select></label>
      </div>}
      <div className="finance-workflow__actions"><button className="btn" disabled={busy}>Add payee</button></div>
      {feedback}
    </form>}
    {data.payees.length === 0 && <p className="muted">No payees saved.</p>}
    {data.payees.map((payee) => canManage && payee.status === "active"
      ? <BankingForm key={payee._id} societyId={societyId} payeeId={payee._id} title={payee.name} banking={payee.banking} updatedAtISO={payee.bankingUpdatedAtISO} needsCheck={Boolean(payee.bankingNeedsCheckAtISO)} />
      : <p key={payee._id}>{payee.name} · {payee.status === "archived" ? "Archived" : payee.hasBanking ? "Bank details on file" : "Bank details needed"}</p>)}
  </FinancePanel>;
}

export function BatchEditor({ societyId, data, batch, onClose, onSaved }: { societyId: string; data: BatchWorkspace; batch?: Batch; onClose: () => void; onSaved?: (id: string) => void }) {
  const formId = useId();
  const [dirty, setDirty] = useState(false);
  const close = useDirtyCloseGuard(dirty, onClose, "batch changes");
  const create = useMutation(api.paymentBatches.createBatch);
  const update = useMutation(api.paymentBatches.updateBatch);
  const [selection, setSelection] = useState<Record<string, boolean>>({});
  const [payroll, setPayroll] = useState("");
  // Without a hosted workspace a bank file can't be made, so a new batch starts as a run of e-Transfers and cheques.
  const [format, setFormat] = useState<string>(batch?.format ?? (isLocalDataRuntime() ? "manual" : data.settings.defaultFormat));
  const [fundingAccountId, setFundingAccountId] = useState(batch?.fundingAccountId ?? data.settings.fundingAccountId ?? data.bankAccounts[0]?._id ?? "");
  const manual = format === "manual";
  const { busy, run, feedback } = useFinanceOperation();
  const candidates = [...data.candidates.bills, ...data.candidates.claims];
  const payrollRun = data.candidates.payroll.find((candidate) => candidate.payrollCalculationId === payroll);
  const payees = data.payees.filter((payee) => payee.status === "active");
  const rows = batch ? batch.items.map((item) => ({
    item, key: item.key, title: item.payeeName, amountCents: item.amountCents,
  })) : payrollRun ? payrollRun.employees.map((employee) => ({
    key: employee.employeeId, title: employee.name, amountCents: employee.amountCents,
    item: { kind: "payroll" as const, payrollCalculationId: payroll, employeeId: employee.employeeId, payeeId: employee.payeeId },
  })) : candidates.map((candidate) => ({
    key: candidate.kind === "bill" ? candidate.billId : candidate.expenseReportId,
    title: candidate.label, amountCents: candidate.amountCents, item: candidate,
  }));
  const chooseAll = Boolean(batch || payrollRun);
  const requestClose = () => { if (!busy) void close(); };
  return <Drawer open size="wide" className="batch-editor" title={batch ? `Edit ${batch.number}` : "New payment batch"} onClose={requestClose}
    footer={<>
      <button className="btn" type="button" disabled={busy} onClick={requestClose}>Cancel</button>
      <button className="btn btn--accent" type="submit" form={formId} {...recordSaveShortcut}
        disabled={busy || !rows.some(({ key }) => chooseAll || selection[key])}>Save draft batch</button>
    </>}>
    <form id={formId} className="finance-workflow finance-workflow__stack" onChange={() => setDirty(true)} onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      void run(async () => {
        const items: ItemInput[] = rows.filter(({ key }) => chooseAll || selection[key]).map(({ item, key }) => ({
          kind: item.kind,
          ...(item.kind === "bill" && { billId: item.billId, amountCents: readCents(String(fields.get(`amount-${key}`))) }),
          ...(item.kind === "expense_claim" && { expenseReportId: item.expenseReportId, expenseAccountId: String(fields.get(`expense-${key}`)) }),
          ...(item.kind === "payroll" && { payrollCalculationId: item.payrollCalculationId, employeeId: item.employeeId }),
          ...(fields.get(`payee-${key}`) && { payeeId: String(fields.get(`payee-${key}`)) }),
        }));
        const paymentDate = String(fields.get("date"));
        const paymentMethod = manual ? String(fields.get("method")) : undefined;
        const funding = manual && fundingAccountId ? { fundingAccountId } : {};
        if (batch) {
          await update({ id: batch._id, paymentDate, format, items, ...(paymentMethod ? { paymentMethod } : {}), ...funding });
          onSaved?.(batch._id);
        } else {
          const id = await create({ societyId, paymentDate, format, items, ...(paymentMethod ? { paymentMethod } : {}), ...funding });
          onSaved?.(String(id));
        }
        onClose();
      });
    }}>
      <div className="finance-workflow__grid">
        <label>Payment date<FormDateField name="date" required defaultValue={batch?.paymentDate ?? data.today} onChange={() => setDirty(true)} /></label>
        <label>How it's paid<select name="format" value={format} onChange={(event) => { setFormat(event.target.value); if (event.target.value === "manual") setPayroll(""); }}>{PAYMENT_BATCH_FORMATS.map((option) => <option key={option} value={option}>{PAYMENT_BATCH_FORMAT_LABELS[option]}</option>)}</select></label>
        {manual && <label>Usually sent by<select name="method" defaultValue={batch?.items[0]?.method ?? "e_transfer"}>{MANUAL_PAYMENT_METHODS.map((method) => <option key={method} value={method}>{MANUAL_PAYMENT_METHOD_LABELS[method]}</option>)}</select></label>}
        {manual && <AccountSelect label="Paid from" accounts={data.bankAccounts} value={fundingAccountId} onChange={setFundingAccountId} required />}
        {!batch && !manual && data.candidates.payroll.length > 0 && <label>Payment sources<select value={payroll} onChange={(event) => setPayroll(event.target.value)}>
          <option value="">Approved bills and expense claims</option>
          {data.candidates.payroll.map((run) => <option key={run.payrollCalculationId} value={run.payrollCalculationId}>{run.label}</option>)}
        </select></label>}
      </div>
      {/* Said here, where the way of paying is chosen, rather than as a permanent notice on the page. */}
      {!manual && isLocalDataRuntime() && <p className="notice notice--info">Bank files need a hosted workspace, where bank details are kept encrypted. Here, pay by a run of e-Transfers and cheques.</p>}
      {rows.length === 0 && <p>No approved payments are available for this batch.</p>}
      <ul className="finance-workflow__list">
        {rows.map(({ item, key, title, amountCents }) => {
          const selected = chooseAll || Boolean(selection[key]);
          return <li key={key} className="finance-workflow__stack">
            {/* The payee and reference wrap on a phone; the amount stays whole at the right. */}
            {chooseAll ? <strong className="batch-choice"><span className="batch-choice__title">{title}</span><Money cents={amountCents} currency={data.currency} /></strong> : <label className="check-row batch-choice">
              <input type="checkbox" checked={selected} onChange={(event) => setSelection({ ...selection, [key]: event.target.checked })} /> <span className="batch-choice__title">{title}</span><Money cents={amountCents} currency={data.currency} />
            </label>}
            {selected && <div className="finance-workflow__grid">
              <label>Payee for {title}<select name={`payee-${key}`} defaultValue={item.payeeId ?? ""}>
                <option value="">{manual ? "No payee needed" : "Choose before submitting"}</option>
                {/* A bill is paid only to a payee linked to its vendor (checked on the server too). */}
                {payees.filter((payee) => item.kind !== "bill" || !("counterpartyId" in item) || !item.counterpartyId || payee.counterpartyId === item.counterpartyId).map((payee) => <option key={payee._id} value={payee._id}>{payee.name}{payee.hasBanking ? "" : " · Bank details needed"}</option>)}
              </select></label>
              {item.kind === "bill" && <label>Payment amount<input name={`amount-${key}`} inputMode="decimal" required defaultValue={(amountCents / 100).toFixed(2)} /></label>}
              {item.kind === "expense_claim" && <label>Expense account<select name={`expense-${key}`} defaultValue={"expenseAccountId" in item ? item.expenseAccountId : ""} required>
                <option value="">Choose an expense account</option>
                {data.expenseAccounts.map((account) => <option key={account._id} value={account._id}>{account.name}</option>)}
              </select></label>}
            </div>}
          </li>;
        })}
      </ul>
      {feedback}
    </form>
  </Drawer>;
}
