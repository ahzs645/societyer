import { useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Link, useNavigate } from "react-router-dom";
import { Landmark } from "lucide-react";
import { DatePicker } from "../../components/DatePicker";
import { FIELD_TYPES, RecordListTable, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import { api } from "@/lib/convexApi";
import type {
  CalculationInput,
  PayrollCalculationPreview,
  PayrollCalculationRecord,
  PayrollPaymentMethod,
} from "../../../shared/payrollCalculation";
import { Money } from "../../components/Money";
import { Field } from "../../components/ui";
import { useToast } from "../../components/Toast";
import { Select } from "../../components/Select";
import { formatDate } from "../../lib/format";
import { usePermissions } from "../../hooks/usePermissions";
import { employeeHref, payRunHref } from "../businessRegisters/payrollLinks";
import { PayrollRuleSnapshot } from "./PayrollRuleSnapshot";
import { PayrollPayTable } from "./PayrollPayTable";
import { PayrollStatusBadge, payrollRunTypeLabel } from "./payrollStatus";
import { PayrollEhtReconciliationPanel } from "./PayrollEhtReconciliationPanel";
import { PayrollRunSignoff } from "./PayrollRunSignoff";
import type { PayrollSignoff } from "../../../shared/functions/payrollSignoff";
import type { PayrollRecurringOverride } from "../../../shared/payrollRecurring";
import { PayrollRunStatementsPanel } from "../payrollSelfService/RunStatementActions";
import { PayrollCalculationLedgerStatus, PayrollPostingToggle, usePayrollPostingReadiness } from "./PayrollLedgerControls";
import { PayrollIssueList, payrollFailure, usePayrollPages } from "./payrollUi";
import {
  formCheck,
  formText,
  SelectInput,
  SourceForm,
  TextInput,
} from "./PayrollSourceForms";
import { JournalEntryLink } from "../financials/components/JournalNumber";

const PAYMENT_METHODS: Record<PayrollPaymentMethod, string> = {
  bank_transfer: "Bank transfer",
  direct_deposit: "Direct deposit",
  cheque: "Cheque",
  cash: "Cash",
  other: "Other",
};

type PayrollPayment = NonNullable<PayrollCalculationRecord["payments"]>[number];

const PAYMENTS_TABLE = staticRecordTable({
  id: "payroll:run-payments",
  nameSingular: "payrollRunPayment",
  namePlural: "payrollRunPayments",
  labelSingular: "Payment",
  labelPlural: "Payments",
  labelIdentifierFieldName: "transactionId",
  viewName: "Recorded bank payments",
  fields: [
    { name: "date", label: "Effective date", fieldType: FIELD_TYPES.DATE, size: 130 },
    { name: "forName", label: "For", fieldType: FIELD_TYPES.TEXT, size: 180 },
    { name: "amountCents", label: "Net amount", fieldType: FIELD_TYPES.CURRENCY, size: 130, config: { isCents: true } },
    { name: "reference", label: "Reference", fieldType: FIELD_TYPES.TEXT, size: 160 },
    {
      name: "method",
      label: "Method / destination",
      fieldType: FIELD_TYPES.SELECT,
      size: 200,
      config: { options: Object.entries(PAYMENT_METHODS).map(([value, label]) => ({ value, label, color: "gray" })) },
    },
    { name: "transactionId", label: "Bank transaction", fieldType: FIELD_TYPES.TEXT, size: 200, config: { groupable: false } },
    { name: "journalEntryId", label: "Clearing journal", fieldType: FIELD_TYPES.TEXT, size: 200, config: { groupable: false } },
  ],
});

type PaymentRecord = {
  _id: string;
  date: string;
  /** The employee the payment was for, or "Whole calculation". */
  forName: string;
  employeeId: string | null;
  amountCents: number;
  reference: string;
  method: PayrollPaymentMethod | null;
  payee?: string;
  destinationReference?: string;
  transactionId: string;
  journalEntryId: string | null;
};

function paymentRecord(payment: PayrollPayment, record: PayrollCalculationRecord): PaymentRecord {
  return {
    _id: payment.key,
    date: payment.date,
    forName: payment.employeeId
      ? (record.result.employees.find((employee) => employee.employeeId === payment.employeeId)?.employeeName ?? payment.employeeId)
      : "Whole calculation",
    employeeId: payment.employeeId ?? null,
    amountCents: payment.amountCents,
    reference: payment.reference,
    method: payment.method ?? null,
    payee: payment.payee,
    destinationReference: payment.destinationReference,
    transactionId: payment.transactionId,
    journalEntryId: payment.journalEntryId ?? null,
  };
}

/** Bank transactions as Financials opens them: one payment's, or every one a run paid through. */
const transactionHref = (transactionIds: string | readonly string[]) =>
  `/app/financials?tab=transactions&transaction=${encodeURIComponent(
    typeof transactionIds === "string" ? transactionIds : [...new Set(transactionIds)].join(","),
  )}`;

export function PayrollResultReview({
  societyId,
  result,
  frozen = false,
  onOverride,
}: {
  societyId: string;
  result: PayrollCalculationPreview;
  frozen?: boolean;
  /** In a preview: skip or change a recurring item for this run only. */
  onOverride?: (next: PayrollRecurringOverride[]) => void;
}) {
  const deductionSchedule = result.employees.find(
    (employee) => employee.deductions,
  )?.deductions?.input;
  return (
    <section aria-label="Payroll results">
      {result.ruleEdition && (
        <PayrollRuleSnapshot value={result.ruleEdition} frozen={frozen} />
      )}
      {result.ehtReconciliation && (
        <PayrollEhtReconciliationPanel value={result.ehtReconciliation} />
      )}
      {result.blockers.length > 0 && (
        <div role="alert" className="payroll-calculator__blockers">
          <h2>Fix before approval</h2>
          <PayrollIssueList items={result.blockers} />
        </div>
      )}
      {result.warnings.length > 0 && (
        <div className="payroll-calculator__notice">
          <h2>Check before approval</h2>
          <ul>
            {result.warnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        </div>
      )}
      <section
        className="payroll-calculator__notice"
        aria-label="Pay schedule"
      >
        <strong>Regular pay date this run counts as:</strong>{" "}
        {result.input.regularPayDate
          ? formatDate(result.input.regularPayDate)
          : deductionSchedule
            ? "Taken from the pay schedule"
            : "Not found yet"}
        {deductionSchedule && (
          <p>
            Pay period {deductionSchedule.periodNumber} of{" "}
            {deductionSchedule.payPeriodsPerYear} for tax tables. Paid on{" "}
            {formatDate(result.input.payDate)}.
          </p>
        )}
      </section>
      <PayrollPayTable societyId={societyId} result={result} frozen={frozen} onOverride={onOverride} />
      <details className="payroll-calculator__panel">
        <summary>Rules and sources used for this run</summary>
        <p>
          {result.rules.editions.join(" · ") ||
            "No supported rule edition selected"}
        </p>
        <p className="payroll-calculator__fingerprint">
          {result.sourceFingerprint}
        </p>
        <ul>
          {result.rules.sources.map((source, index) => (
            <li key={index}>
              {/^https:\/\//.test(source) ? (
                <a href={source} target="_blank" rel="noopener noreferrer">
                  {source}
                </a>
              ) : (
                source
              )}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

export function PayrollPreview({
  societyId,
  input,
  draftId,
  canWrite,
  onSaved,
  onOverride,
}: {
  societyId: string;
  input: CalculationInput;
  draftId?: string;
  canWrite: boolean;
  onSaved: (id: string) => void;
  /** Skip or change a recurring item for this run only; the preview recalculates. */
  onOverride?: (next: PayrollRecurringOverride[]) => void;
}) {
  const live = useQuery(api.payrollCalculation.preview, {
      societyId,
      input,
    }) as PayrollCalculationPreview | undefined,
    // While a one-run change recalculates, keep showing the last result.
    last = useRef<PayrollCalculationPreview | undefined>(undefined),
    result = live ?? last.current,
    save = useMutation(api.payrollCalculation.saveDraft),
    toast = useToast(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  if (live) last.current = live;
  return (
    <section aria-label="Live payroll preview" aria-busy={!live}>
      {!live && result && <p role="status" className="muted">Recalculating with this run's change…</p>}
      {!result ? (
        <p role="status">Calculating pay…</p>
      ) : (
        <>
          <PayrollResultReview societyId={societyId} result={result} onOverride={canWrite ? onOverride : undefined} />
          {error && (
            <p role="alert" className="payroll-calculator__blockers">
              {error}
            </p>
          )}
          <button
            type="button"
            className="btn btn--accent"
            disabled={busy || !canWrite}
            onClick={async () => {
              setBusy(true);
              setError("");
              try {
                const id = await save({ societyId, id: draftId, input });
                toast.success("Payroll draft saved", "Check each person's pay, then ask someone who can approve payroll to approve it.");
                onSaved(String(id));
              } catch (cause) {
                setError(payrollFailure(cause));
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Saving payroll draft…" : "Save payroll draft"}
          </button>
          <p className="muted">
            Saving checks the numbers again. A draft can be saved with things
            still to fix; approval needs everything above resolved.
          </p>
        </>
      )}
    </section>
  );
}

type PaymentTransaction = {
  _id: string;
  date: string;
  description: string;
  amountCents: number;
  currency: string | null;
  status: string;
  matchedKind?: string;
  matchedId?: string;
  accountType?: string;
  accountName?: string;
};
function PayrollPaymentForm({
  societyId,
  record,
  today,
  onCancel,
}: {
  societyId: string;
  record: PayrollCalculationRecord;
  today: string;
  onCancel: () => void;
}) {
  const [from, setFrom] = useState(record.input.payDate),
    [to, setTo] = useState(
      today < record.input.payDate ? record.input.payDate : today,
    ),
    [paymentDate, setPaymentDate] = useState(today),
    [transactionId, setTransactionId] = useState(""),
    [method, setMethod] = useState<PayrollPaymentMethod | "">(""),
    transactions = usePayrollPages<PaymentTransaction>(
      /^\d{4}-\d{2}-\d{2}$/.test(from) &&
        /^\d{4}-\d{2}-\d{2}$/.test(to) &&
        from <= to
        ? { societyId, collection: "transactions", from, to }
        : undefined,
      "Recorded payroll bank payments",
    ),
    recordPayment = useMutation(api.payrollCalculation.recordPayment);
  return (
    <SourceForm
      title="Recorded payroll payment"
      onCancel={onCancel}
      onSave={async (data) => {
        if (!transactionId) throw new Error("Select the recorded bank outflow.");
        if (!method) throw new Error("Choose the recorded payment method.");
        await recordPayment({
          societyId,
          id: record._id,
          employeeId: formText(data, "employeeId") || undefined,
          transactionId,
          date: formText(data, "date"),
          reference: formText(data, "reference"),
          method,
          payee: formText(data, "payee") || undefined,
          destinationReference:
            formText(data, "destinationReference") || undefined,
          idempotencyKey: `payroll-payment:${record._id}:${transactionId}:${formText(data, "employeeId") || "all"}`,
          postToLedger: formCheck(data, "postToLedger"),
        });
        onCancel();
      }}
    >
      <p>
        Link an existing posted CAD bank outflow for the exact net amount. This
        records provenance; it does not initiate a deposit.
      </p>
      <div className="payroll-calculator__form-grid">
        <Field label="Bank payment search from">
          <DatePicker value={from} onChange={setFrom} clearable={false} />
        </Field>
        <Field label="Bank payment search through">
          <DatePicker value={to} onChange={setTo} clearable={false} />
        </Field>
      </div>
      {transactions.loader}
      {!transactions.ready && (
        <p role="status">Loading complete bank payment window…</p>
      )}
      <div className="payroll-calculator__form-grid">
        <SelectInput
          label="Payment for"
          name="employeeId"
          value={
            record.payments?.length
              ? record.result.employees.find(
                  (employee) =>
                    !record.payments?.some(
                      (payment) => payment.employeeId === employee.employeeId,
                    ),
                )?.employeeId
              : ""
          }
          choices={[
            ...(!record.payments?.length
              ? [{ value: "", label: "Whole calculation" }]
              : []),
            ...record.result.employees
              .filter(
                (employee) =>
                  !record.payments?.some(
                    (payment) => payment.employeeId === employee.employeeId,
                  ),
              )
              .map((employee) => ({
                value: employee.employeeId,
                label: employee.employeeName,
              })),
          ]}
        />
        <Field label="Recorded bank outflow">
          <Select
            value={transactionId}
            disabled={!transactions.ready}
            onChange={(value) => {
              setTransactionId(value);
              const transaction = transactions.rows.find(
                (row) => row._id === value,
              );
              if (transaction) setPaymentDate(transaction.date);
            }}
            placeholder="Select a posted bank outflow"
            options={transactions.rows
              .filter(
                (row) =>
                  row.amountCents < 0 &&
                  row.currency === "CAD" &&
                  (!row.accountType || row.accountType === "Bank") &&
                  (row.status === "posted" || row.status === "recorded") &&
                  !row.matchedKind &&
                  !row.matchedId,
              )
              .map((row) => ({
                value: row._id,
                label: `${row.date} · ${row.accountName ? `${row.accountName} · ` : ""}${row.description} · ${(-row.amountCents / 100).toFixed(2)} CAD${row.matchedKind ? ` · ${row.matchedKind}` : ""}`,
              }))}
          />
        </Field>
        <Field
          label="Payment effective date"
          hint="Must match the selected bank transaction date."
        >
          <input
            className="input"
            name="date"
            type="date"
            value={paymentDate}
            required
            onChange={(event) => setPaymentDate(event.target.value)}
          />
        </Field>
        <TextInput label="Payment reference" name="reference" required />
        <Field label="Actual payment method">
          <Select
            value={method}
            onChange={setMethod}
            placeholder="Choose the recorded payment method"
            options={(
              Object.keys(PAYMENT_METHODS) as PayrollPaymentMethod[]
            ).map((key) => ({ value: key, label: PAYMENT_METHODS[key] }))}
          />
        </Field>
        <TextInput
          label="Payment payee"
          name="payee"
          hint="Optional descriptive payee name."
        />
        <TextInput
          label="Payment destination reference"
          name="destinationReference"
          hint="A descriptive destination or masked account ending. Keep bank credentials out of this field."
        />
      </div>
      <label>
        <input type="checkbox" name="postToLedger" /> Post clearing journal
        using the saved accrual mappings
      </label>
      <p className="muted">
        With no employee selected, the bank outflow must equal the full run’s
        net pay before any individual settlement. Partial settlements are not
        inferred. The server verifies ownership, date, source currency, and
        prior links.
      </p>
    </SourceForm>
  );
}

export function PayrollSavedReview({
  societyId,
  id,
  today,
  canWrite,
  onEdit,
  onReplacement,
}: {
  societyId: string;
  id: string;
  today: string;
  canWrite: boolean;
  onEdit: (input: CalculationInput, id: string) => void;
  onReplacement: (input: CalculationInput) => void;
}) {
  const response = useQuery(api.payrollCalculation.workspace, {
      societyId,
      collection: "calculation",
      id,
    }) as { detail?: PayrollCalculationRecord | null } | undefined,
    approve = useMutation(api.payrollCalculation.approve),
    finalize = useMutation(api.payrollCalculation.finalize),
    reverse = useMutation(api.payrollCalculation.reverse);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    // null: not chosen, so it follows whether the payroll accounts are set up.
    [post, setPost] = useState<boolean | null>(null),
    [reversing, setReversing] = useState(false),
    [payment, setPayment] = useState(false);
  const navigate = useNavigate();
  const toast = useToast();
  const canReadEmployees = usePermissions().can("employees:read");
  const postingReadiness = usePayrollPostingReadiness(societyId, response?.detail?.input?.payDate);
  // Who may approve this draft (the same query the sign-off card reads).
  const signoff = useQuery(api.payrollCalculation.signoff, response?.detail?.status === "draft" ? { societyId, id } : "skip") as PayrollSignoff | undefined;
  const postToLedger = post ?? Boolean(postingReadiness?.ready);
  async function action(operation: () => Promise<unknown>, message: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await operation();
      setNotice(message);
      toast.success(message.split(". ")[0].replace(/\.$/, ""));
    } catch (cause) {
      setError(payrollFailure(cause));
    } finally {
      setBusy(false);
    }
  }
  if (!response) return <p role="status">Loading pay run…</p>;
  const record = response.detail;
  if (!record)
    return (
      <p role="alert">
        This pay run isn't available. It may have been removed, or it belongs
        to another workspace.
      </p>
    );
  const mutable = record.status === "draft",
    approved = record.status === "approved",
    finalized = record.status === "finalized",
    linkedPayments = record.payments ?? [],
    paidCents = linkedPayments.reduce(
      (sum, payment) => sum + payment.amountCents,
      0,
    );
  return (
    <section aria-label="Saved payroll calculation">
      <div className="payroll-calculator__heading">
        <div>
          <h2>
            {payrollRunTypeLabel(record.input.runType)} paid{" "}
            {formatDate(record.input.payDate)}
          </h2>
          <p className="payroll-calculator__status-line">
            <PayrollStatusBadge status={record.status} /> Version {record.version}
          </p>
        </div>
        {mutable && (
          <button
            type="button"
            className="btn"
            disabled={!canWrite || busy}
            onClick={() => onEdit(record.input, record._id)}
          >
            Edit draft inputs
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="payroll-calculator__blockers">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="payroll-calculator__notice">
          {notice}
        </p>
      )}
      {finalized && <PayrollRunStatementsPanel societyId={societyId} calculationId={record._id} />}
      <PayrollResultReview
        societyId={societyId}
        result={record.result}
        frozen
      />
      {record.reversedDate && (
        <p className="payroll-calculator__notice">
          Reversed effective {formatDate(record.reversedDate)} ·{" "}
          {record.reversalReason}
        </p>
      )}
      <section
        className="card payroll-calculator__panel"
        aria-label="Payroll approval and records"
      >
        <div className="card__head">
          <h3 className="card__title">Approval and records</h3>
        </div>
        <div className="card__body">
          <p className="muted">
            {mutable
              ? "Check each person's pay above. Approving locks these amounts; nothing is paid or recorded yet, and the draft can still be edited until it's approved."
              : approved
                ? "Finalizing records this run in the payroll register and, if you choose, posts its journal to the books. It doesn't send money or file anything with the CRA; you pay people and remit separately."
                : record.status === "reversed"
                  ? "This run was reversed. Its reversal is kept beside it in the payroll register and the books; start a correction draft to pay the right amounts."
                  : "This run is finished. Link the bank payment when people have been paid, and post it to the books if it isn't there yet."}
          </p>
          <PayrollRunSignoff societyId={societyId} calculationId={id} />
          <div className="payroll-calculator__actions">
            {mutable && (
              <button
                type="button"
                className="btn btn--accent"
                // The preparer can't approve while someone else can (the note above says who).
                title={signoff && !signoff.viewer.canApprove ? signoff.viewer.reason ?? "Your role can't approve payroll." : undefined}
                disabled={
                  !canWrite ||
                  busy ||
                  (signoff !== undefined && !signoff.viewer.canApprove) ||
                  record.result.blockers.length > 0 ||
                  record.result.employees.some(
                    (employee) => employee.blockers.length > 0,
                  )
                }
                onClick={() =>
                  void action(
                    () =>
                      approve({ societyId, id, expectedVersion: record.version }),
                    "Calculation approved. Review the saved result before finalization.",
                  )
                }
              >
                Approve calculation
              </button>
            )}
            {approved && (
              <>
                <PayrollPostingToggle checked={postToLedger} onChange={setPost} readiness={postingReadiness} disabled={!canWrite || busy} />
                <button
                  type="button"
                  className="btn btn--accent"
                  disabled={!canWrite || busy}
                  onClick={() =>
                    void action(
                      () =>
                        finalize({
                          societyId,
                          id,
                          idempotencyKey: `payroll-finalize:${id}:v${record.version}`,
                          postToLedger,
                        }),
                      postToLedger
                        ? "Payroll finalized and posted to the ledger. No deposit or external filing was initiated."
                        : "Payroll finalized. It isn't in the books yet; post it to the ledger when you're ready. No deposit or external filing was initiated.",
                    )
                  }
                >
                  Finalize calculation
                </button>
              </>
            )}
            {finalized && (
              <>
                <button
                  type="button"
                  className="btn"
                  disabled={
                    !canWrite ||
                    busy ||
                    paidCents >= record.result.totals.netCents
                  }
                  onClick={() => setPayment(true)}
                >
                  Link recorded bank payment
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={!canWrite || busy}
                  onClick={() => setReversing(true)}
                >
                  Reverse finalized calculation
                </button>
              </>
            )}
            {(finalized || record.status === "reversed") && (
              <button
                type="button"
                className="btn"
                disabled={!canWrite || busy}
                onClick={() =>
                  onReplacement({
                    ...record.input,
                    runType: "correction",
                    correctionOfId: record._id,
                  })
                }
              >
                Create correction draft
              </button>
            )}
          </div>
          {record.payRunId && (
            <p>
              Recorded in the payroll register ·{" "}
              <Link to={payRunHref(record.payRunId)}>Open pay run</Link>
            </p>
          )}
          <PayrollCalculationLedgerStatus societyId={societyId} calculationId={id} status={record.status} journalEntryIds={record.journalEntryIds} hasPayments={linkedPayments.length > 0} canWrite={canWrite} />
          {record.journalEntryIds && record.journalEntryIds.length > 1 ? (
            <div>
              <p className="muted">Other journal entries for this run</p>
              <ul>
                {record.journalEntryIds.slice(1).map((entry, index) => (
                  <li key={entry}>
                    <JournalEntryLink entryId={entry} fallback={`Journal entry ${index + 2}`} />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </section>
      {linkedPayments.length > 0 && (
        <section
          className="card payroll-calculator__panel"
          aria-label="Recorded payroll payments"
        >
          <div className="card__head">
            <h3 className="card__title">Recorded bank payment provenance</h3>
            <Link className="btn btn--sm" to={transactionHref(linkedPayments.map((payment) => payment.transactionId))}>
              Open financial transactions
            </Link>
          </div>
          <div className="card__body">
            <p className="muted">
              Linked net pay <Money cents={paidCents} currency="CAD" /> · Unlinked
              net pay{" "}
              <Money
                cents={Math.max(0, record.result.totals.netCents - paidCents)}
                currency="CAD"
              />
              .
            </p>
            <RecordListTable<PaymentRecord>
              variant="card"
              table={PAYMENTS_TABLE}
              tableId="payroll-run-payments"
              label="Recorded bank payments"
              icon={<Landmark size={14} />}
              records={linkedPayments.map((payment) => paymentRecord(payment, record))}
              onOpen={(payment) => navigate(transactionHref(payment.transactionId))}
              renderCell={({ record: payment, field }) => {
                if (field.name === "forName" && payment.employeeId && canReadEmployees)
                  return <Link to={employeeHref(payment.employeeId)}>{payment.forName}</Link>;
                if (field.name === "amountCents") return <Money cents={payment.amountCents} currency="CAD" />;
                if (field.name === "method")
                  return (
                    <>
                      {payment.method ? PAYMENT_METHODS[payment.method] : "Method unknown"}
                      {payment.payee && <small>{payment.payee}</small>}
                      {payment.destinationReference && <small>{payment.destinationReference}</small>}
                    </>
                  );
                if (field.name === "journalEntryId")
                  return payment.journalEntryId ? <JournalEntryLink entryId={payment.journalEntryId} fallback="Open journal entry" /> : <span className="muted">—</span>;
                // The bank line, not its id.
                if (field.name === "transactionId")
                  return payment.transactionId ? <Link to={transactionHref(payment.transactionId)}>Open bank transaction</Link> : <span className="muted">—</span>;
                return undefined;
              }}
              renderPhoneCard={(payment, { open, selecting }) => (
                <RecordTablePhoneCard
                  title={payment.forName}
                  meta={[<Money key="amount" cents={payment.amountCents} currency="CAD" />, formatDate(payment.date)]}
                  detail={[payment.reference, payment.method ? PAYMENT_METHODS[payment.method] : "Method unknown"]}
                  onOpen={open}
                  selecting={selecting}
                />
              )}
            />
          </div>
        </section>
      )}
      {reversing && finalized && canWrite && (
        <SourceForm
          title="Payroll reversal"
          onCancel={() => setReversing(false)}
          onSave={async (data) => {
            await reverse({
              societyId,
              id,
              date: formText(data, "date"),
              reason: formText(data, "reason"),
              idempotencyKey: `payroll-reverse:${id}:${formText(data, "date")}`,
            });
            setReversing(false);
            setNotice("Dated reversal retained with the original snapshot.");
          }}
        >
          <p>
            The original record remains retained. The server checks open books
            and subsequent employee year-to-date dependencies.
          </p>
          <TextInput
            label="Reversal effective date"
            name="date"
            type="date"
            value={today}
            required
          />
          <TextInput label="Reversal reason" name="reason" required />
        </SourceForm>
      )}
      {payment && finalized && canWrite && (
        <PayrollPaymentForm
          societyId={societyId}
          record={record}
          today={today}
          onCancel={() => setPayment(false)}
        />
      )}
    </section>
  );
}
