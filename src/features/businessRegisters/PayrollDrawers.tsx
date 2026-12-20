import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "@/lib/convexApi";
import { usePermissionedMutation } from "../../hooks/usePermissionedMutation";
import { Badge, Drawer, Field, InspectorNote } from "../../components/ui";
import { RecordPanel } from "@/platform/record-engine";
import type { MenuItem } from "../../components/Menu";
import { Trash2 } from "lucide-react";
import { Select } from "../../components/Select";
import { DatePicker } from "../../components/DatePicker";
import { Checkbox } from "../../components/Controls";
import { Money } from "../../components/Money";
import { useToast } from "../../components/Toast";
import { formatDate } from "../../lib/format";
import {
  PAY_RUN_TYPES,
  PAY_RUN_AMOUNT_FIELDS,
  sumPayRunLines,
  type PayRunLine,
  ROE_REASONS,
  ROE_STATUS_LABEL,
  SLIP_STATUS_LABEL,
  SLIP_TYPES,
  SLIP_TYPE_LABEL,
  REMITTANCE_STATUS_LABEL,
  monthEnd,
  monthStart,
  payRunDifferenceCents,
  periodLabel,
  remittableCents,
  slipFilingDeadline,
} from "../../../shared/businessRegisters";
import { centsToInput, FieldRow, inputToCents, MoneyField } from "./formHelpers";
import type { PayRunRow, PayrollEmployee, RemittanceRow, RoeRow, SlipRow } from "./types";
import { ImportedPayStatements } from "./ImportedPayStatements";
import { ImportedPayRunDetails, isProviderImportedRun } from "./ImportedPayRun";
import { PayRunLedgerPanel } from "../payrollCalculation/PayrollLedgerControls";
import { PAY_RUN_STATUS_LABELS, payRunSourceLabel, payRunStatus, payRunTypeLabel, type PayRunStatus } from "../../../shared/payrollLabels";
import { PAYROLL_TOTALS_ONLY_MESSAGE } from "../../../shared/payrollPeopleAccess";
import { StatusPill, type StatusMeaning } from "../../components/StatusPill";

const AMOUNT_FIELDS = [
  ["grossCents", "Taxable gross pay"],
  ["nonCashTaxableCents", "Non-cash taxable benefits"],
  ["nonTaxableCashCents", "Non-taxable cash / reimbursements"],
  ["cppEmployeeCents", "CPP withheld"],
  ["cpp2EmployeeCents", "CPP2 withheld"],
  ["eiEmployeeCents", "EI withheld"],
  ["incomeTaxCents", "Combined income tax withheld"],
  ["federalTaxCents", "Federal tax (if known)"],
  ["provincialTaxCents", "Provincial tax (if known)"],
  ["additionalIncomeTaxCents", "Additional TD1 tax (if known)"],
  ["otherDeductionsCents", "Other deductions"],
  ["netCents", "Net pay"],
  ["cppEmployerCents", "Employer CPP"],
  ["cpp2EmployerCents", "Employer CPP2"],
  ["eiEmployerCents", "Employer EI"],
] as const;

type AmountKey = (typeof AMOUNT_FIELDS)[number][0];
type LineDraft = { employeeId?: string; providerEmployeeId?: string; employeeName: string; amounts: Record<AmountKey, string>; persisted?: boolean };

/** "Remittances and slips handled by Wave" for a provider-handled run. */
function providerHandledLabel(run: Pick<PayRunRow, "providerName" | "providerHandles">) {
  const what = run.providerHandles?.remittances && run.providerHandles?.slips ? "Remittances and slips" : run.providerHandles?.remittances ? "Remittances" : "Slips";
  return `${what} handled by ${run.providerName || "the payroll provider"}`;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message.replace(/^.*Uncaught Error:\s*/, "").split("\n")[0] : "Something went wrong.";
}

/* ------------------------------------------------------------------ pay run */

/** What each pay run status means; its colour comes from StatusPill's one map. */
const PAY_RUN_STATUS_MEANING: Record<PayRunStatus, StatusMeaning> = {
  scheduled: "scheduled",
  recorded: "open",
  finalized: "open",
  partly_paid: "partial",
  paid: "paid",
  reversed: "void",
  reversal: "void",
};

/** A pay run's status as the list, its phone card and its panel show it. */
export function PayRunStatusPill({ status }: { status: PayRunStatus }) {
  return <StatusPill meaning={PAY_RUN_STATUS_MEANING[status]}>{PAY_RUN_STATUS_LABELS[status]}</StatusPill>;
}

export function PayRunDrawer({ open, onClose, societyId, run, runs = [], employees, canWrite, today, clearingAccount }: {
  open: boolean; onClose: () => void; societyId: string; run: PayRunRow | null;
  /** Every pay run, for choosing the one a correction or reversal changes. */
  runs?: readonly PayRunRow[];
  employees: PayrollEmployee[] | null; canWrite: boolean; today: string;
  /** Payroll settings' clearing account, for a provider run's matched entries. */
  clearingAccount?: { _id: string; name: string } | null;
}) {
  const toast = useToast(), save = usePermissionedMutation(api.payroll.savePayRun, canWrite), remove = usePermissionedMutation(api.payroll.removePayRun, canWrite);
  const [period, setPeriod] = useState({ periodStart: "", periodEnd: "", payDate: "" });
  const [amounts, setAmounts] = useState<Record<AmountKey, string>>({} as Record<AmountKey, string>);
  const [byEmployee, setByEmployee] = useState(false), [lines, setLines] = useState<LineDraft[]>([]), [notes, setNotes] = useState(""), [busy, setBusy] = useState(false);
  const [identity, setIdentity] = useState({ providerName: "", providerRunId: "", runType: "regular", correctsRunId: "", correctionOfProviderRunId: "" });
  const [handles, setHandles] = useState({ remittances: false, slips: false });
  const [loadedAt, setLoadedAt] = useState(0);
  const activeEmployees = useMemo(() => (employees || []).filter((employee) => employee.active), [employees]);
  const frozen = !!run?.calculationId, editable = canWrite && !frozen;
  // Without employee access the run comes as totals only (shared/payrollPeopleAccess.ts):
  // its amounts stay as they are; dates, provider details and notes can still change.
  const detailHidden = Boolean(run?.employeeDetailWithheld), amountsEditable = editable && !detailHidden;
  const draftAmounts = (value?: Record<string, unknown>) => Object.fromEntries(AMOUNT_FIELDS.map(([key]) => [key, value ? ["federalTaxCents", "provincialTaxCents", "additionalIncomeTaxCents"].includes(key) && value[key] === undefined ? "" : centsToInput(Number(value[key] || 0)) : ""])) as Record<AmountKey, string>;
  useEffect(() => {
    if (!open) return;
    const start = today.slice(8) > "15" ? `${today.slice(0, 7)}-16` : monthStart(today);
    setPeriod(run ? { periodStart: run.periodStart, periodEnd: run.periodEnd, payDate: run.payDate } : { periodStart: start, periodEnd: start.endsWith("-16") ? monthEnd(today) : `${today.slice(0, 7)}-15`, payDate: today });
    setAmounts(draftAmounts(run as unknown as Record<string, unknown>));
    setByEmployee(run ? run.lines.length > 0 : activeEmployees.length > 0);
    setLines(run ? run.lines.map((line) => ({ employeeId: line.employeeId, providerEmployeeId: line.providerEmployeeId, employeeName: line.employeeName, persisted: true, amounts: draftAmounts(line as unknown as Record<string, unknown>) })) : activeEmployees.map((employee) => ({ employeeId: employee._id, providerEmployeeId: employee.providerEmployeeId || employee.employeeNumber, employeeName: employee.name, amounts: draftAmounts() })));
    setNotes(isProviderImportedRun(run) ? run.registerNote || "" : run?.notes || "");
    setIdentity({ providerName: run?.providerName || "", providerRunId: run?.providerRunId || "", runType: run?.runType || "regular", correctsRunId: run?.correctsRunId || "", correctionOfProviderRunId: run?.correctionOfProviderRunId || "" });
    setHandles({ remittances: !!run?.providerHandles?.remittances, slips: !!run?.providerHandles?.slips });
    setLoadedAt((count) => count + 1);
  }, [open, run, today, activeEmployees]);
  // Unsaved edits: the form as loaded (the render after the reset above) against the form now.
  const formNow = JSON.stringify({ period, amounts, byEmployee, lines, notes, identity, handles });
  const loadedForm = useRef<string | null>(null);
  useEffect(() => {
    loadedForm.current = formNow;
    // Only when the form was (re)loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedAt]);
  const unsaved = loadedForm.current !== null && loadedForm.current !== formNow;
  // Moving to another pay run from the panel would drop the edits: hold it and say so.
  const holdUnsaved = () => {
    if (!unsaved || !canWrite) return false;
    toast.warn("Save or cancel your changes first", { description: "This pay run has changes that aren't saved.", dedupeKey: "pay-run-unsaved" });
    return true;
  };
  const lineTotals = useMemo(() => {
    const parsed = lines.map((line) => ({ employeeId: line.employeeId, providerEmployeeId: line.providerEmployeeId, employeeName: line.employeeName, ...Object.fromEntries(AMOUNT_FIELDS.filter(([key]) => !["federalTaxCents", "provincialTaxCents", "additionalIncomeTaxCents"].includes(key) || line.amounts[key]?.trim()).map(([key]) => [key, inputToCents(line.amounts[key]) || 0])) } as PayRunLine)).filter((line, index) => lines[index].persisted || PAY_RUN_AMOUNT_FIELDS.some((field) => Number(line[field]) !== 0));
    return { ...sumPayRunLines(parsed), lines: parsed };
  }, [lines]);
  const totals = byEmployee ? lineTotals : Object.fromEntries(AMOUNT_FIELDS.filter(([key]) => !["federalTaxCents", "provincialTaxCents", "additionalIncomeTaxCents"].includes(key) || amounts[key]?.trim()).map(([key]) => [key, inputToCents(amounts[key]) || 0])) as Record<AmountKey, number>;
  const updateLine = (index: number, patch: Partial<LineDraft>) => setLines((previous) => previous.map((line, i) => i === index ? { ...line, ...patch } : line));
  const estimateStandard = (index: number) => {
    const line = lines[index], cpp = inputToCents(line.amounts.cppEmployeeCents) || 0, cpp2 = inputToCents(line.amounts.cpp2EmployeeCents) || 0, ei = inputToCents(line.amounts.eiEmployeeCents) || 0;
    const net = (inputToCents(line.amounts.grossCents) || 0) - (inputToCents(line.amounts.nonCashTaxableCents) || 0) + (inputToCents(line.amounts.nonTaxableCashCents) || 0) - cpp - cpp2 - ei - (inputToCents(line.amounts.incomeTaxCents) || 0) - (inputToCents(line.amounts.otherDeductionsCents) || 0);
    updateLine(index, { amounts: { ...line.amounts, cppEmployerCents: centsToInput(cpp), cpp2EmployerCents: centsToInput(cpp2), eiEmployerCents: centsToInput(Math.round(ei * 1.4)), netCents: centsToInput(net) } });
  };
  const submit = async () => {
    if (!canWrite) return;
    setBusy(true);
    try {
      if (isProviderImportedRun(run)) {
        await save({ id: run._id, societyId, periodStart: run.periodStart, periodEnd: run.periodEnd, payDate: run.payDate, registerNote: notes });
        toast.success("Register note saved");
        onClose();
        return;
      }
      const drafts = byEmployee ? lines.map((line) => line.amounts) : [amounts];
      if (!frozen && drafts.some((draft) => AMOUNT_FIELDS.some(([key]) => draft[key]?.trim() && inputToCents(draft[key]) === undefined))) throw new Error("Enter valid monetary amounts before saving.");
      const { correctsRunId, ...providerIdentity } = identity;
      await save({
        ...(run ? { id: run._id } : {}),
        societyId,
        ...period,
        ...(!frozen && {
          ...providerIdentity,
          ...(correctsRunId.trim() && { correctsRunId: correctsRunId.trim() }),
          // Unspecified responsibilities on a new correction inherit from its original run.
          ...(run || handles.remittances || handles.slips ? { providerHandles: handles } : {}),
          ...(detailHidden ? {} : byEmployee ? { lines: lineTotals.lines } : { ...totals, ...(run?.lines.length ? { clearLines: true } : {}) }),
        }),
        notes,
      });
      toast.success(run ? "Pay run saved" : "Pay run added", "Employee detail, remittances and deadlines are up to date."); onClose();
    } catch (error) { toast.error("Couldn't save the pay run", errorMessage(error)); } finally { setBusy(false); }
  };
  const del = async () => {
    if (!run || !editable) return;
    setBusy(true);
    try { await remove({ id: run._id }); toast.success("Pay run removed"); onClose(); } catch (error) { toast.error("Couldn't remove the pay run", errorMessage(error)); } finally { setBusy(false); }
  };
  // A saved run opens in the shared record panel (previous / next through the
  // pay runs list, Copy link); a new one is a plain form drawer.
  const runPanel = (body: ReactNode, primaryAction: ReactNode, menu?: MenuItem[]) => run && open ? (
    <RecordPanel
      recordId={run._id}
      kind="Pay run"
      noun="pay run"
      title={periodLabel(run.periodStart, run.periodEnd)}
      status={<PayRunStatusPill status={payRunStatus(run, today)} />}
      meta={`Pay date ${formatDate(run.payDate)} · ${payRunTypeLabel(run.runType || "regular")} · ${payRunSourceLabel(run)}`}
      onClose={onClose}
      beforeStep={holdUnsaved}
      primaryAction={primaryAction}
      menu={menu}
    >
      {body}
    </RecordPanel>
  ) : null;
  if (isProviderImportedRun(run)) return runPanel(<>
    <ImportedPayRunDetails societyId={societyId} run={run} today={today} clearingAccount={clearingAccount} />
    <PayRunLedgerPanel societyId={societyId} run={run} canWrite={canWrite} />
    {(canWrite || run.registerNote) && <Field label="Register note" hint="Recorded in Societyer alongside the provider’s original figures."><textarea className="textarea" rows={2} maxLength={2000} value={notes} onChange={(event) => setNotes(event.target.value)} readOnly={!canWrite} /></Field>}
  </>, canWrite ? <button className="btn btn--accent" onClick={submit} disabled={busy || notes === (run.registerNote || "")}>Save register note</button> : null);
  const runBody = <>{payRunFormBody()}</>;
  if (run) return runPanel(runBody, canWrite ? <button className="btn btn--accent" onClick={submit} disabled={busy}>Save</button> : null,
    editable ? [{ id: "remove", label: "Remove pay run", icon: <Trash2 size={14} />, destructive: true, disabled: busy, onSelect: () => void del() }] : undefined);
  return <Drawer open={open} onClose={onClose} title="New pay run" size="wide" footer={<>
    <span className="register-drawer__spacer" /><button className="btn" onClick={onClose}>{canWrite ? "Cancel" : "Close"}</button>{canWrite && <button className="btn btn--accent" onClick={submit} disabled={busy}>Save</button>}
  </>}>{payRunFormBody()}</Drawer>;
  function payRunFormBody() {
  return <>
    <InspectorNote title={frozen ? "Finalized calculation" : "Payroll register"}>{frozen ? "Financial fields are frozen. Notes can be updated; corrections use a new calculation linked to this run." : "Enter the dates, gross pay, deductions and net pay from your records. A payroll provider is optional."}</InspectorNote>
    <FieldRow mobilePair>{([['periodStart', 'Period start'], ['periodEnd', 'Period end'], ['payDate', 'Pay date']] as const).map(([key, label]) => <Field key={key} label={label} required><DatePicker value={period[key]} onChange={(value) => setPeriod({ ...period, [key]: value })} disabled={!editable} /></Field>)}</FieldRow>
    <FieldRow><Field label="Payroll provider"><input className="input" value={identity.providerName} onChange={(event) => setIdentity({ ...identity, providerName: event.target.value })} disabled={!editable} /></Field><Field label="Provider run ID"><input className="input" value={identity.providerRunId} onChange={(event) => setIdentity({ ...identity, providerRunId: event.target.value })} disabled={!editable} /></Field><Field label="Run type"><Select value={identity.runType} onChange={(runType) => setIdentity({ ...identity, runType })} options={PAY_RUN_TYPES.map((value) => ({ value, label: payRunTypeLabel(value) }))} disabled={!editable} /></Field></FieldRow>
    {!frozen && (identity.providerName.trim() || handles.remittances || handles.slips) ? <FieldRow>
      <Checkbox checked={handles.remittances} onChange={(remittances) => setHandles({ ...handles, remittances })} label={`${identity.providerName.trim() || "The provider"} remitted the source deductions`} hint="No CRA remittance or deadline is created for this run." disabled={!editable} />
      <Checkbox checked={handles.slips} onChange={(slips) => setHandles({ ...handles, slips })} label={`${identity.providerName.trim() || "The provider"} filed the year-end slips`} hint="No draft T4 or slip deadline is created for this run." disabled={!editable} />
    </FieldRow> : null}
    {['correction', 'reversal'].includes(identity.runType) && <FieldRow><Field label={identity.runType === "reversal" ? "Pay run it reverses" : "Pay run it corrects"}><Select
      value={identity.correctsRunId}
      onChange={(correctsRunId) => setIdentity({ ...identity, correctsRunId })}
      placeholder="Choose the original pay run"
      searchable
      clearable
      disabled={!editable}
      // Chosen by pay date and type, never by record id; a stored id with no matching run still shows as itself.
      options={[
        ...[...runs].filter((row) => row._id !== run?._id && !['correction', 'reversal'].includes(row.runType || "regular")).sort((a, b) => b.payDate.localeCompare(a.payDate)).map((row) => ({ value: row._id, label: `Paid ${formatDate(row.payDate)} · ${payRunTypeLabel(row.runType || "regular")} · ${periodLabel(row.periodStart, row.periodEnd)}` })),
        ...(identity.correctsRunId && !runs.some((row) => row._id === identity.correctsRunId) ? [{ value: identity.correctsRunId, label: "A pay run that is no longer listed" }] : []),
      ]}
    /></Field><Field label="Or the provider's run ID" hint="When the original run came from a payroll provider."><input className="input" value={identity.correctionOfProviderRunId} onChange={(event) => setIdentity({ ...identity, correctionOfProviderRunId: event.target.value })} disabled={!editable} /></Field></FieldRow>}
    {detailHidden ? <InspectorNote title="Totals only">{PAYROLL_TOTALS_ONLY_MESSAGE} This run has amounts for {run?.headcount === 1 ? "one employee" : `${run?.headcount ?? 0} employees`}, so its totals can only be changed by someone who can see them.</InspectorNote>
      : <Checkbox checked={byEmployee} onChange={(value) => { if (!value) setAmounts(draftAmounts(lineTotals)); setByEmployee(value); }} label={run?.lines.length ? "Keep employee detail (turn off to replace it with aggregate totals)" : "Enter amounts by employee"} disabled={!editable} />}
    {byEmployee ? <section className="register-section"><h3 className="register-section__title">By employee</h3>{lines.map((line, index) => <fieldset className="register-employee" key={`${index}-${line.employeeId || line.providerEmployeeId || 'manual'}`}><legend>{line.employeeName || `Employee ${index + 1}`}</legend>
      <FieldRow>{employees?.length ? <Field label="Linked employee"><Select value={line.employeeId || ''} onChange={(employeeId) => updateLine(index, { employeeId: employeeId || undefined, employeeName: employees.find((employee) => employee._id === employeeId)?.name || line.employeeName })} options={employees.map((employee) => ({ value: employee._id, label: employee.name }))} clearable clearLabel="Unlinked provider employee" disabled={!editable} /></Field> : null}<Field label="Employee name"><input className="input" value={line.employeeName} onChange={(event) => updateLine(index, { employeeName: event.target.value })} disabled={!editable} /></Field><Field label="Provider employee ID"><input className="input" value={line.providerEmployeeId || ''} onChange={(event) => updateLine(index, { providerEmployeeId: event.target.value || undefined })} disabled={!editable} /></Field></FieldRow>
      <div className="register-money-grid">{AMOUNT_FIELDS.map(([key, label]) => <MoneyField key={key} label={label} value={line.amounts[key] || ''} onChange={(value) => updateLine(index, { amounts: { ...line.amounts, [key]: value } })} disabled={!editable} />)}</div>
      {editable && <button className="btn btn--sm" onClick={() => estimateStandard(index)}>Fill standard employer shares and net</button>}
      {editable && lines.length > 1 && <button className="btn btn--sm btn--ghost btn--danger-text" onClick={() => setLines((previous) => previous.filter((_, i) => i !== index))}>Remove employee line</button>}
    </fieldset>)}{editable && <button className="btn btn--sm" onClick={() => setLines([...lines, { employeeName: '', amounts: draftAmounts() }])}>Add employee line</button>}<p className="register-hint">Standard shares fill matching CPP/CPP2 and 1.4× EI only when selected. Keep actual provider amounts, including any approved reduced EI multiplier.</p></section>
      : <section className="register-section"><h3 className="register-section__title">Run totals</h3><div className="register-money-grid">{AMOUNT_FIELDS.map(([key, label]) => <MoneyField key={key} label={label} value={amounts[key] || ''} onChange={(value) => setAmounts({ ...amounts, [key]: value })} disabled={!amountsEditable} />)}</div></section>}
    {run?.providerHandles && (run.providerHandles.remittances || run.providerHandles.slips) ? <InspectorNote title={providerHandledLabel(run)}>Kept for the register and employees' year-to-date figures. Societyer does not create {run.providerHandles.remittances && run.providerHandles.slips ? "remittances or slips" : run.providerHandles.remittances ? "remittances" : "slips"} for this run.</InspectorNote> : null}
    <dl className="register-summary"><div><dt>Taxable gross</dt><dd><Money cents={totals.grossCents} /></dd></div><div><dt>Net cash pay</dt><dd><Money cents={totals.netCents} /></dd></div><div><dt>Owed to the CRA, including CPP2</dt><dd><Money cents={remittableCents(totals)} /></dd></div></dl>
    {payRunDifferenceCents(totals) !== 0 && <InspectorNote tone="warn" title="The amounts don't add up">Taxable gross, less non-cash benefits, plus non-taxable cash, less employee deductions differs from the recorded net cash by <Money cents={payRunDifferenceCents(totals)} />.</InspectorNote>}
    {run?.sourceMissingFields?.length ? <p className="register-hint">Import fields explicitly confirmed as zero: {run.sourceMissingFields.join(', ')}.</p> : null}
    {run?.source === "import" && <ImportedPayStatements societyId={societyId} payRunId={run._id} />}
    {run && <PayRunLedgerPanel societyId={societyId} run={run} canWrite={canWrite} />}
    <Field label="Notes"><textarea className="textarea" rows={2} value={notes} onChange={(event) => setNotes(event.target.value)} disabled={!canWrite} /></Field>
    {run?.transactionId && <p className="register-hint">Matched to the net-pay line in the bank feed.</p>}
  </>;
  }
}

/* --------------------------------------------------------------- remittance */

export function RemittanceDrawer({ open, onClose, remittance, defaultPayrollAccount, canWrite, today }: { open: boolean; onClose: () => void; remittance: RemittanceRow | null; defaultPayrollAccount?: string; canWrite: boolean; today: string }) {
  const toast = useToast();
  const record = usePermissionedMutation(api.payroll.recordRemittance, canWrite);
  const [form, setForm] = useState({ paid: "", paidOn: "", payrollAccountNumber: "", confirmationNumber: "", notes: "" });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open || !remittance) return;
    setForm({
      paid: centsToInput(remittance.paidCents ?? remittance.amountDueCents),
      paidOn: remittance.paidOn ?? today,
      payrollAccountNumber: "",
      confirmationNumber: remittance.confirmationNumber ?? "",
      notes: remittance.notes ?? "",
    });
  }, [open, remittance, today]);
  if (!remittance) return null;
  const previousPayment = Boolean(remittance.paidOn || remittance.paidCents);
  const account = remittance.payrollAccountNumber || (previousPayment ? undefined : defaultPayrollAccount);

  const submit = async (clear = false) => {
    setBusy(true);
    try {
      await record(clear ? { id: remittance._id, clear: true } : {
        id: remittance._id,
        paidCents: inputToCents(form.paid) ?? 0,
        paidOn: form.paidOn,
        payrollAccountNumber: form.payrollAccountNumber || account,
        confirmationNumber: form.confirmationNumber || undefined,
        notes: form.notes || undefined,
      });
      toast.success(clear ? "Payment cleared" : "Remittance recorded");
      onClose();
    } catch (error) {
      toast.error("Couldn't record the remittance", errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={`Remittance for ${remittance.period}`}
      footer={
        <>
          {canWrite && remittance.paidOn && <button className="btn btn--ghost" onClick={() => submit(true)} disabled={busy}>Clear payment</button>}
          <span className="register-drawer__spacer" />
          <button className="btn" onClick={onClose}>{canWrite ? "Cancel" : "Close"}</button>
          {canWrite && <button className="btn btn--accent" onClick={() => submit(false)} disabled={busy}>Record payment</button>}
        </>
      }
    >
      <dl className="register-summary">
        <div><dt>Amount due</dt><dd><Money cents={remittance.amountDueCents} /></dd></div>
        <div><dt>Due</dt><dd>{remittance.dueDate ? formatDate(remittance.dueDate) : "Set the schedule"}</dd></div>
        <div><dt>Status</dt><dd>{REMITTANCE_STATUS_LABEL[remittance.status]}</dd></div>
        <div><dt>Pay runs</dt><dd>{remittance.payRunCount}</dd></div>
        {account && <div><dt>CRA payroll account</dt><dd>{account}</dd></div>}
      </dl>
      <InspectorNote title="Pay the CRA outside Societyer">
        Make the payment through your bank or CRA My Business Account, then record it here with the confirmation number.
      </InspectorNote>
      {!account && !previousPayment && <Field label="CRA payroll account for this payment" required hint="Use the RP account on the payment confirmation. This saves it on this remittance only.">
        <input className="input" value={form.payrollAccountNumber} onChange={(event) => setForm({ ...form, payrollAccountNumber: event.target.value })} disabled={!canWrite} />
      </Field>}
      <FieldRow mobilePair>
        <MoneyField label="Amount paid" value={form.paid} onChange={(paid) => setForm({ ...form, paid })} disabled={!canWrite} />
        <Field label="Paid on"><DatePicker value={form.paidOn} onChange={(paidOn) => setForm({ ...form, paidOn })} disabled={!canWrite} /></Field>
      </FieldRow>
      <Field label="Confirmation number"><input className="input" value={form.confirmationNumber} onChange={(event) => setForm({ ...form, confirmationNumber: event.target.value })} disabled={!canWrite} /></Field>
      <Field label="Notes"><textarea className="textarea" rows={2} value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} disabled={!canWrite} /></Field>
      {remittance.transactionId && <p className="register-hint">Matched to the CRA payment in the bank feed.</p>}
    </Drawer>
  );
}

/* --------------------------------------------------------------------- slip */

export function SlipDrawer({
  open,
  onClose,
  societyId,
  slip,
  employees,
  canWrite,
  defaultYear,
}: {
  open: boolean;
  onClose: () => void;
  societyId: string;
  slip: SlipRow | null;
  employees: PayrollEmployee[] | null;
  canWrite: boolean;
  defaultYear: number;
}) {
  const toast = useToast();
  const save = usePermissionedMutation(api.payroll.saveSlip, canWrite);
  const remove = usePermissionedMutation(api.payroll.removeSlip, canWrite);
  const [form, setForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setForm({
      year: String(slip?.year ?? defaultYear),
      slipType: slip?.slipType ?? "T4",
      employeeId: slip?.employeeId ?? "",
      recipientName: slip?.recipientName ?? "",
      income: centsToInput(slip?.employmentIncomeCents),
      cpp: centsToInput(slip?.cppCents),
      cpp2: centsToInput(slip?.cpp2Cents),
      ei: centsToInput(slip?.eiCents),
      tax: centsToInput(slip?.incomeTaxCents),
      status: slip?.status ?? "draft",
      issuedOn: slip?.issuedOn ?? "",
      filedOn: slip?.filedOn ?? "",
      confirmationNumber: slip?.confirmationNumber ?? "",
      notes: slip?.notes ?? "",
    });
  }, [open, slip, defaultYear]);

  const year = Number(form.year) || defaultYear;
  const submit = async () => {
    setBusy(true);
    try {
      const employee = (employees ?? []).find((row) => row._id === form.employeeId);
      await save({
        ...(slip ? { id: slip._id } : {}),
        societyId,
        year,
        slipType: form.slipType,
        employeeId: form.employeeId || undefined,
        recipientName: form.recipientName || employee?.name || "",
        employmentIncomeCents: inputToCents(form.income) ?? 0,
        cppCents: inputToCents(form.cpp) ?? 0,
        cpp2Cents: inputToCents(form.cpp2) ?? 0,
        eiCents: inputToCents(form.ei) ?? 0,
        incomeTaxCents: inputToCents(form.tax) ?? 0,
        status: form.status,
        issuedOn: form.issuedOn || undefined,
        filedOn: form.status === "filed" ? form.filedOn || undefined : undefined,
        confirmationNumber: form.confirmationNumber || undefined,
        notes: form.notes || undefined,
      });
      toast.success(slip ? "Slip saved" : "Slip added");
      onClose();
    } catch (error) {
      toast.error("Couldn't save the slip", errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  const del = async () => {
    if (!slip) return;
    setBusy(true);
    try {
      await remove({ id: slip._id });
      toast.success("Slip removed");
      onClose();
    } catch (error) {
      toast.error("Couldn't remove the slip", errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={slip ? `${slip.slipType} for ${slip.recipientName}` : "New slip"}
      footer={
        <>
          {slip && canWrite && <button className="btn btn--ghost btn--danger-text" onClick={del} disabled={busy}>Remove</button>}
          <span className="register-drawer__spacer" />
          <button className="btn" onClick={onClose}>{canWrite ? "Cancel" : "Close"}</button>
          {canWrite && <button className="btn btn--accent" onClick={submit} disabled={busy}>Save</button>}
        </>
      }
    >
      <InspectorNote title={`Due ${formatDate(slipFilingDeadline(year))}`}>
        Slips and the summary for {year} are due at the end of February {year + 1}, adjusted to the next CRA business day. File them with your payroll provider or the CRA, then mark them filed here.
      </InspectorNote>
      <FieldRow mobilePair>
        <Field label="Tax year"><input className="input" inputMode="numeric" value={form.year ?? ""} onChange={(event) => setForm({ ...form, year: event.target.value.replace(/\D/g, "").slice(0, 4) })} disabled={!canWrite} /></Field>
        <Field label="Slip">
          <Select value={form.slipType ?? "T4"} onChange={(slipType) => setForm({ ...form, slipType })} options={SLIP_TYPES.map((value) => ({ value, label: SLIP_TYPE_LABEL[value] }))} disabled={!canWrite} />
        </Field>
      </FieldRow>
      {employees && employees.length > 0 ? (
        <Field label="Employee">
          <Select
            value={form.employeeId ?? ""}
            onChange={(employeeId) => setForm({ ...form, employeeId, recipientName: employees.find((row) => row._id === employeeId)?.name ?? form.recipientName })}
            options={employees.map((employee) => ({ value: employee._id, label: employee.name }))}
            clearable
            clearLabel="Someone else"
            disabled={!canWrite}
          />
        </Field>
      ) : null}
      {!form.employeeId && (
        <Field label="Recipient" required><input className="input" value={form.recipientName ?? ""} onChange={(event) => setForm({ ...form, recipientName: event.target.value })} disabled={!canWrite} /></Field>
      )}
      <div className="register-money-grid">
        <MoneyField label={form.slipType === "T4A" ? "Income" : "Employment income"} value={form.income ?? ""} onChange={(income) => setForm({ ...form, income })} disabled={!canWrite} />
        <MoneyField label="CPP (T4 box 16)" value={form.cpp ?? ""} onChange={(cpp) => setForm({ ...form, cpp })} disabled={!canWrite} />
        <MoneyField label="CPP2 (T4 box 16A)" value={form.cpp2 ?? ""} onChange={(cpp2) => setForm({ ...form, cpp2 })} disabled={!canWrite} />
        <MoneyField label="EI" value={form.ei ?? ""} onChange={(ei) => setForm({ ...form, ei })} disabled={!canWrite} />
        <MoneyField label="Income tax" value={form.tax ?? ""} onChange={(tax) => setForm({ ...form, tax })} disabled={!canWrite} />
      </div>
      <FieldRow>
        <Field label="Status">
          <Select value={form.status ?? "draft"} onChange={(status) => setForm({ ...form, status })} options={Object.entries(SLIP_STATUS_LABEL).map(([value, label]) => ({ value, label }))} disabled={!canWrite} />
        </Field>
        <Field label="Given to recipient"><DatePicker value={form.issuedOn ?? ""} onChange={(issuedOn) => setForm({ ...form, issuedOn })} disabled={!canWrite} /></Field>
        {form.status === "filed" && <Field label="Filed on"><DatePicker value={form.filedOn ?? ""} onChange={(filedOn) => setForm({ ...form, filedOn })} disabled={!canWrite} /></Field>}
      </FieldRow>
      <Field label="Confirmation number"><input className="input" value={form.confirmationNumber ?? ""} onChange={(event) => setForm({ ...form, confirmationNumber: event.target.value })} disabled={!canWrite} /></Field>
      <Field label="Notes"><textarea className="textarea" rows={2} value={form.notes ?? ""} onChange={(event) => setForm({ ...form, notes: event.target.value })} disabled={!canWrite} /></Field>
    </Drawer>
  );
}

/* --------------------------------------------------------------------- ROE */

export function RoeDrawer({
  open,
  onClose,
  societyId,
  roe,
  employees,
  canWrite,
}: {
  open: boolean;
  onClose: () => void;
  societyId: string;
  roe: RoeRow | null;
  employees: PayrollEmployee[] | null;
  canWrite: boolean;
}) {
  const toast = useToast();
  const save = usePermissionedMutation(api.payroll.saveRoe, canWrite);
  const remove = usePermissionedMutation(api.payroll.removeRoe, canWrite);
  const [form, setForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setForm({
      employeeId: roe?.employeeId ?? "",
      employeeName: roe?.employeeName ?? "",
      reasonCode: roe?.reasonCode ?? "E",
      lastDayPaid: roe?.lastDayPaid ?? "",
      dueDate: roe?.dueDate ?? "",
      status: roe?.status ?? "to_issue",
      issuedOn: roe?.issuedOn ?? "",
      serialNumber: roe?.serialNumber ?? "",
      notes: roe?.notes ?? "",
    });
  }, [open, roe]);

  const submit = async () => {
    setBusy(true);
    try {
      await save({
        ...(roe ? { id: roe._id } : {}),
        societyId,
        employeeId: form.employeeId || undefined,
        employeeName: form.employeeId ? undefined : form.employeeName || undefined,
        reasonCode: form.reasonCode,
        lastDayPaid: form.lastDayPaid,
        dueDate: form.dueDate || undefined,
        status: form.status,
        issuedOn: form.status === "issued" ? form.issuedOn || undefined : undefined,
        serialNumber: form.serialNumber || undefined,
        notes: form.notes || undefined,
      });
      toast.success(roe ? "Record of employment saved" : "Record of employment added");
      onClose();
    } catch (error) {
      toast.error("Couldn't save the record of employment", errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  const del = async () => {
    if (!roe) return;
    setBusy(true);
    try {
      await remove({ id: roe._id });
      toast.success("Record of employment removed");
      onClose();
    } catch (error) {
      toast.error("Couldn't remove it", errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={roe ? `Record of employment: ${roe.employeeName}` : "New record of employment"}
      footer={
        <>
          {roe && canWrite && <button className="btn btn--ghost btn--danger-text" onClick={del} disabled={busy}>Remove</button>}
          <span className="register-drawer__spacer" />
          <button className="btn" onClick={onClose}>{canWrite ? "Cancel" : "Close"}</button>
          {canWrite && <button className="btn btn--accent" onClick={submit} disabled={busy}>Save</button>}
        </>
      }
    >
      <InspectorNote title="Issued through Service Canada">
        Issue the record of employment through ROE Web or your payroll provider. Enter the date it is due so it shows on the Deadlines page.
      </InspectorNote>
      {employees && employees.length > 0 ? (
        <Field label="Employee" required>
          <Select value={form.employeeId ?? ""} onChange={(employeeId) => setForm({ ...form, employeeId })} options={employees.map((employee) => ({ value: employee._id, label: employee.name }))} clearable clearLabel="Someone not listed" disabled={!canWrite} />
        </Field>
      ) : null}
      {!form.employeeId && <Field label="Employee name" required><input className="input" value={form.employeeName ?? ""} onChange={(event) => setForm({ ...form, employeeName: event.target.value })} disabled={!canWrite} /></Field>}
      <Field label="Reason">
        <Select value={form.reasonCode ?? "E"} onChange={(reasonCode) => setForm({ ...form, reasonCode })} options={ROE_REASONS.map((reason) => ({ value: reason.value, label: reason.label }))} disabled={!canWrite} />
      </Field>
      <FieldRow mobilePair>
        <Field label="Last day paid" required><DatePicker value={form.lastDayPaid ?? ""} onChange={(lastDayPaid) => setForm({ ...form, lastDayPaid })} disabled={!canWrite} /></Field>
        <Field label="Due" hint="Goes on the Deadlines page."><DatePicker value={form.dueDate ?? ""} onChange={(dueDate) => setForm({ ...form, dueDate })} disabled={!canWrite} /></Field>
      </FieldRow>
      <FieldRow>
        <Field label="Status">
          <Select value={form.status ?? "to_issue"} onChange={(status) => setForm({ ...form, status })} options={Object.entries(ROE_STATUS_LABEL).map(([value, label]) => ({ value, label }))} disabled={!canWrite} />
        </Field>
        {form.status === "issued" && <Field label="Issued on" required><DatePicker value={form.issuedOn ?? ""} onChange={(issuedOn) => setForm({ ...form, issuedOn })} disabled={!canWrite} /></Field>}
      </FieldRow>
      <Field label="Serial number"><input className="input" value={form.serialNumber ?? ""} onChange={(event) => setForm({ ...form, serialNumber: event.target.value })} disabled={!canWrite} /></Field>
      <Field label="Notes"><textarea className="textarea" rows={2} value={form.notes ?? ""} onChange={(event) => setForm({ ...form, notes: event.target.value })} disabled={!canWrite} /></Field>
    </Drawer>
  );
}

/* ----------------------------------------------------------------- settings */

export { PayrollSettingsDrawer } from "./PayrollSettingsDrawer";

/* ------------------------------------------------------------------ import */

export { PayrollImportDrawer } from "./PayrollImportDrawer";
