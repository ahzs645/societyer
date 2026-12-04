import { Link } from "react-router-dom";
import { Landmark } from "lucide-react";
import { Badge, InspectorNote } from "../../components/ui";
import { Money } from "../../components/Money";
import { formatDate } from "../../lib/format";
import { employerCostCents, isScheduledPayRun, periodLabel, remittableCents } from "../../../shared/businessRegisters";
import { ImportedPayStatements } from "./ImportedPayStatements";
import { SourceRecordPanel } from "../../components/SourceRecordPanel";
import { employeeHref } from "./payrollLinks";
import type { PayRunLineRow, PayRunRow } from "./types";
import { PAYROLL_TOTALS_ONLY_MESSAGE } from "../../../shared/payrollPeopleAccess";

/** A run that came from a payroll provider's register: shown read-only. */
export function isProviderImportedRun(run: PayRunRow | null | undefined): run is PayRunRow & { providerName: string } {
  return run?.source === "import" && Boolean(run.providerName?.trim());
}

/** Financials → Transactions with this bank transaction open. */
const transactionHref = (transactionId: string) => `/app/financials?tab=transactions&transaction=${encodeURIComponent(transactionId)}`;
/** The general ledger for one account (the payroll clearing account's entries). */
const accountLedgerHref = (accountId: string) => `/app/financials/reports/general-ledger?account=${encodeURIComponent(accountId)}`;

function deductionsCents(run: Pick<PayRunLineRow, "cppEmployeeCents" | "cpp2EmployeeCents" | "eiEmployeeCents" | "incomeTaxCents" | "otherDeductionsCents">) {
  return run.cppEmployeeCents + (run.cpp2EmployeeCents ?? 0) + run.eiEmployeeCents + run.incomeTaxCents + (run.otherDeductionsCents ?? 0);
}

/**
 * The read-only body of an imported pay run: what the provider handled, the
 * period and totals, each employee's line, their pay statements and the bank
 * draw that paid the run. The amounts belong to the provider's register,
 * so they are corrected there and imported again, never edited here.
 */
export function ImportedPayRunDetails({ societyId, run, today, clearingAccount }: { societyId: string; run: PayRunRow & { providerName: string }; today: string; clearingAccount?: { _id: string; name: string } | null }) {
  const provider = run.providerName.trim();
  const remitted = run.providerHandles?.remittances === true, filed = run.providerHandles?.slips === true;
  const scheduled = Boolean(today) && isScheduledPayRun(run, today);
  return <>
    <InspectorNote title={`Imported from ${provider}`}>
      {provider} ran this payroll, so its amounts are read-only here. To correct one, fix it in {provider} and import the run again.
    </InspectorNote>
    <dl className="register-summary">
      <div><dt>Source deductions</dt><dd>{remitted ? `Remitted by ${provider}` : "Tracked in Societyer"}</dd></div>
      <div><dt>T4 slips</dt><dd>{filed ? `Filed by ${provider}` : "Prepared in Societyer"}</dd></div>
    </dl>
    <dl className="register-summary">
      <div><dt>Period</dt><dd>{periodLabel(run.periodStart, run.periodEnd)}</dd></div>
      <div><dt>Pay date</dt><dd>{formatDate(run.payDate)}{scheduled && <> <Badge tone="info">Scheduled</Badge></>}</dd></div>
      {run.runType && run.runType !== "regular" && <div><dt>Run type</dt><dd>{run.runType.replace(/_/g, " ")}</dd></div>}
      <div><dt>{provider} run ID</dt><dd className="mono">{run.providerRunId || "—"}</dd></div>
      <div><dt>Bank draw</dt><dd>{run.drawCents ? <><Money cents={run.drawCents} />{" "}</> : null}{run.transactionId
        ? <Link to={transactionHref(run.transactionId)}><Landmark size={12} aria-hidden="true" /> View transaction</Link>
        : <span className="muted">{scheduled ? "Not drawn yet" : "Not matched yet"}</span>}</dd></div>
      {clearingAccount && <div><dt>{clearingAccount.name}</dt><dd>{run.clearingEntryCount
        ? <Link to={accountLedgerHref(clearingAccount._id)}>{run.clearingEntryCount === 1 ? "1 entry" : `${run.clearingEntryCount} entries`} for this run</Link>
        : <span className="muted">No entries matched yet</span>}</dd></div>}
    </dl>
    {run.drawCents ? <p className="register-hint">{provider} draws each run from the bank in one debit: the gross pay plus the employer's CPP, CPP2 and EI. It pays employees and remits the deductions from that draw.</p> : null}
    {scheduled && <p className="register-hint">This run is scheduled for {formatDate(run.payDate)}. It isn't counted in paid-to-date payroll figures until then.</p>}
    <section className="register-section">
      <h3 className="register-section__title">Totals</h3>
      <dl className="register-summary">
        <div><dt>Taxable gross</dt><dd><Money cents={run.grossCents} /></dd></div>
        <div><dt>Employee deductions</dt><dd><Money cents={deductionsCents(run)} /></dd></div>
        <div><dt>Net cash pay</dt><dd><Money cents={run.netCents} /></dd></div>
        <div><dt>Employer cost</dt><dd><Money cents={employerCostCents(run)} /></dd></div>
        <div><dt>{remitted ? `Remitted to the CRA by ${provider}` : "Owed to the CRA, including CPP2"}</dt><dd><Money cents={remittableCents(run)} /></dd></div>
      </dl>
      {run.differenceCents !== 0 && <InspectorNote tone="warn" title="The amounts don't add up">Taxable gross, less non-cash benefits, plus non-taxable cash, less employee deductions differs from the recorded net cash by <Money cents={run.differenceCents} />. Check the run in {provider}.</InspectorNote>}
    </section>
    {run.lines.length > 0 && <section className="register-section">
      <h3 className="register-section__title">By employee</h3>
      <div className="register-lines" role="table" aria-label="Employees on this pay run">
        <div className="register-lines__row register-lines__row--head" role="row">
          <span role="columnheader">Employee</span>
          <span role="columnheader" className="num">Taxable gross</span>
          <span role="columnheader" className="num">Deductions</span>
          <span role="columnheader" className="num">Net cash</span>
        </div>
        {run.lines.map((line, index) => <div className="register-lines__row" role="row" key={`${index}-${line.employeeId || line.providerEmployeeId || line.employeeName}`}>
          <span role="cell">{line.employeeId ? <Link to={employeeHref(line.employeeId)}>{line.employeeName}</Link> : line.employeeName}</span>
          <span role="cell" className="num"><Money cents={line.grossCents} /></span>
          <span role="cell" className="num"><Money cents={deductionsCents(line)} /></span>
          <span role="cell" className="num"><Money cents={line.netCents} /></span>
        </div>)}
      </div>
    </section>}
    {run.employeeDetailWithheld && <section className="register-section">
      <h3 className="register-section__title">By employee</h3>
      <p className="register-hint">{PAYROLL_TOTALS_ONLY_MESSAGE}</p>
    </section>}
    {run.sourceMissingFields?.length ? <p className="register-hint">Import fields explicitly confirmed as zero: {run.sourceMissingFields.join(", ")}.</p> : null}
    <ImportedPayStatements societyId={societyId} payRunId={run._id} />
    <SourceRecordPanel societyId={societyId} targetTable="payRuns" targetId={run._id} variant="drawer" />
    {run.notes && <section className="register-section"><h3 className="register-section__title">Notes</h3><p className="register-hint">{run.notes}</p></section>}
  </>;
}
