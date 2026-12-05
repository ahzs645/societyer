import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Repeat } from "lucide-react";
import { api } from "@/lib/convexApi";
import { FIELD_TYPES, RecordListTable, RecordTableEmpty, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import type { EarningCodeFields } from "../../../shared/payrollCalculation";
import {
  PAYROLL_RECURRING_BASE_LABELS,
  PAYROLL_RECURRING_BASE_SHORT,
  PAYROLL_RECURRING_DEDUCTION_TYPE_KEYS,
  PAYROLL_RECURRING_DEDUCTION_TYPES,
  PAYROLL_RECURRING_STATUS_LABELS,
  payrollRecurringBases,
  payrollRecurringPercentLabel,
  type PayrollRecurringBase,
  type PayrollRecurringDeductionType,
  type PayrollRecurringItemFields,
  type PayrollRecurringKind,
  type PayrollRecurringMethod,
  type PayrollRecurringStatus,
} from "../../../shared/payrollRecurring";
import type { PayrollRecurringItemView } from "../../../shared/functions/payrollRecurring";
import { Money } from "../../components/Money";
import { StatusPill, type StatusMeaning } from "../../components/StatusPill";
import { Banner, Drawer, Field } from "../../components/ui";
import { Select } from "../../components/Select";
import { Segmented } from "../../components/primitives";
import { DatePicker } from "../../components/DatePicker";
import { useToast } from "../../components/Toast";
import { centsToDollarInput, formatDate } from "../../lib/format";
import { parseMoneyInput } from "../../lib/money";
import { payrollFailure, payrollFields, PayrollQueryBoundary, usePayrollPages, type PayrollRow } from "./payrollUi";

const STATUS_MEANING: Record<PayrollRecurringStatus, StatusMeaning> = {
  active: "open",
  paused: "waiting",
  not_started: "scheduled",
  ended: "void",
  complete: "paid",
};

export function PayrollRecurringStatusPill({ status }: { status: PayrollRecurringStatus }) {
  return <StatusPill meaning={STATUS_MEANING[status]}>{PAYROLL_RECURRING_STATUS_LABELS[status]}</StatusPill>;
}

/** "Fixed $50.00 a pay" or "5% of gross", from an item's definition. */
export function PayrollRecurringAmount({ fields }: { fields: PayrollRecurringItemFields }) {
  if (fields.method === "fixed")
    return (
      <>
        <Money cents={fields.amountCents ?? 0} currency="CAD" /> a pay
      </>
    );
  return (
    <>
      {payrollRecurringPercentLabel(fields.percentBps ?? 0)} of {PAYROLL_RECURRING_BASE_SHORT[fields.base ?? "gross"]}
    </>
  );
}

/** What kind of item, in plain words: the earning type or the deduction type. */
function typeLabel(item: PayrollRecurringItemView) {
  if (item.fields.kind === "earning") return item.earningCode ? `Earning · ${item.earningCode.name}` : "Earning";
  return item.fields.deductionType ? PAYROLL_RECURRING_DEDUCTION_TYPES[item.fields.deductionType].label : "Deduction";
}

const TABLE = staticRecordTable({
  id: "payroll:recurring-items",
  nameSingular: "payrollRecurringItem",
  namePlural: "payrollRecurringItems",
  labelSingular: "Recurring item",
  labelPlural: "Recurring items",
  labelIdentifierFieldName: "name",
  viewName: "Recurring earnings and deductions",
  openRecordIn: "drawer",
  fields: [
    { name: "name", label: "Item", description: "The name shown on pay statements.", fieldType: FIELD_TYPES.TEXT, size: 200 },
    { name: "type", label: "Type", description: "An earning type, or the kind of deduction.", fieldType: FIELD_TYPES.TEXT, size: 220 },
    { name: "amount", label: "Amount", description: "A fixed amount each pay, or a percentage of a base.", fieldType: FIELD_TYPES.TEXT, size: 160 },
    { name: "takenCents", label: "Taken to date", description: "From finalized pay runs, plus anything taken before it was set up.", fieldType: FIELD_TYPES.CURRENCY, size: 230, config: { isCents: true } },
    { name: "dates", label: "Dates", description: "When it starts and ends.", fieldType: FIELD_TYPES.TEXT, size: 190, isVisible: false },
    { name: "status", label: "Status", description: "Active, paused, not started, ended or complete.", fieldType: FIELD_TYPES.TEXT, size: 130 },
  ],
});

type ItemRecord = {
  _id: string;
  name: string;
  type: string;
  amount: string;
  takenCents: number;
  dates: string;
  status: string;
  item: PayrollRecurringItemView;
};

function datesText(fields: PayrollRecurringItemFields) {
  if (fields.startDate && fields.endDate) return `${formatDate(fields.startDate)} to ${formatDate(fields.endDate)}`;
  if (fields.startDate) return `From ${formatDate(fields.startDate)}`;
  if (fields.endDate) return `Until ${formatDate(fields.endDate)}`;
  return "No end date";
}

function TakenToDate({ item }: { item: PayrollRecurringItemView }) {
  // An item with only a yearly limit: this year against the limit.
  if (item.fields.totalCapCents === undefined && item.fields.annualLimitCents !== undefined)
    return (
      <span className="payroll-recurring__taken">
        <Money cents={item.takenThisYearCents} currency="CAD" />
        <span className="muted">
          {" "}of <Money cents={item.fields.annualLimitCents} currency="CAD" /> in {item.year}
        </span>
      </span>
    );
  return (
    <span className="payroll-recurring__taken">
      <Money cents={item.takenCents} currency="CAD" />
      {item.fields.totalCapCents !== undefined && (
        <span className="muted">
          {" "}of <Money cents={item.fields.totalCapCents} currency="CAD" />
        </span>
      )}
    </span>
  );
}

/**
 * The "Recurring earnings and deductions" card under an employee's payroll
 * profile: each item with its status, amount and taken to date, opening an
 * editor (a bottom sheet on phones) to add, edit, pause, end or delete.
 * A failed load shows in place of the card, with a retry.
 */
export function PayrollRecurringItems(props: { societyId: string; employeeId: string; canWrite: boolean }) {
  const [attempt, setAttempt] = useState(0);
  return (
    <PayrollQueryBoundary key={attempt} label="Recurring earnings and deductions" onRetry={() => setAttempt((old) => old + 1)}>
      <RecurringItemsCard {...props} />
    </PayrollQueryBoundary>
  );
}

function RecurringItemsCard({
  societyId,
  employeeId,
  canWrite,
}: {
  societyId: string;
  employeeId: string;
  canWrite: boolean;
}) {
  const data = useQuery(api.payrollCalculation.recurringItems, { societyId, employeeId }) as
    | { today: string; year: number; items: PayrollRecurringItemView[] }
    | undefined;
  const codes = usePayrollPages<PayrollRow<EarningCodeFields>>({ societyId, collection: "codes" }, "Earning types");
  const [editing, setEditing] = useState<PayrollRecurringItemView | null | undefined>(undefined);
  const records = useMemo<ItemRecord[]>(
    () =>
      (data?.items ?? []).map((item) => ({
        _id: item._id,
        name: item.fields.name,
        type: typeLabel(item),
        amount: item.fields.method === "fixed" ? `${centsToDollarInput(item.fields.amountCents ?? 0)} a pay` : `${payrollRecurringPercentLabel(item.fields.percentBps ?? 0)} of ${PAYROLL_RECURRING_BASE_SHORT[item.fields.base ?? "gross"]}`,
        takenCents: item.takenCents,
        dates: datesText(item.fields),
        status: PAYROLL_RECURRING_STATUS_LABELS[item.status],
        item,
      })),
    [data],
  );
  const open = editing === undefined ? null : editing;
  return (
    <section className="card payroll-calculator__panel payroll-recurring" aria-label="Recurring earnings and deductions">
      <div className="card__head">
        <h3 className="card__title">Recurring earnings and deductions</h3>
        {canWrite && (
          <button type="button" className="btn btn--sm btn--accent" disabled={!data} onClick={() => setEditing(null)}>
            Add recurring item
          </button>
        )}
      </div>
      <div className="card__body">
        {/* Loads the earning types the editor offers. */}
        {codes.loader}
        <p className="muted payroll-recurring__intro">
          Added to every regular, final and replacement pay run while active: earnings first, then deductions that
          lower income tax, then CPP, EI and tax, then deductions from net pay. Bonus and off-cycle runs leave them out.
          Net pay never goes below zero.
        </p>
        {data === undefined ? (
          <p role="status" className="muted">Loading recurring items…</p>
        ) : (
          <RecordListTable<ItemRecord>
            variant="card"
            table={TABLE}
            tableId="payroll-recurring-items"
            label="Recurring earnings and deductions"
            icon={<Repeat size={14} />}
            records={records}
            onOpen={(record) => setEditing(record.item)}
            openRecordId={open?._id ?? null}
            renderCell={({ record, field }) => {
              if (field.name === "status") return <PayrollRecurringStatusPill status={record.item.status} />;
              if (field.name === "amount") return <PayrollRecurringAmount fields={record.item.fields} />;
              if (field.name === "takenCents") return <TakenToDate item={record.item} />;
              return undefined;
            }}
            renderPhoneCard={(record, { open: openCard, selecting }) => (
              <RecordTablePhoneCard
                title={record.name}
                badge={<PayrollRecurringStatusPill status={record.item.status} />}
                meta={[<PayrollRecurringAmount key="amount" fields={record.item.fields} />, <>Taken <TakenToDate key="taken" item={record.item} /></>]}
                detail={[record.type]}
                onOpen={openCard}
                selecting={selecting}
              />
            )}
            emptyState={
              <RecordTableEmpty
                title="No recurring items"
                description="Add an allowance, a stipend or a taxable benefit paid every pay, or a registered plan contribution, union dues or a loan repayment taken every pay."
                action={canWrite ? <button type="button" className="btn btn--accent btn--sm" onClick={() => setEditing(null)}>Add recurring item</button> : undefined}
              />
            }
          />
        )}
      </div>
      <PayrollRecurringItemDrawer
        open={editing !== undefined}
        societyId={societyId}
        employeeId={employeeId}
        item={open}
        today={data?.today ?? ""}
        codes={codes.rows}
        codesError={codes.error}
        canWrite={canWrite}
        onClose={() => setEditing(undefined)}
      />
    </section>
  );
}

type Draft = {
  kind: PayrollRecurringKind;
  name: string;
  earningCodeId: string;
  deductionType: PayrollRecurringDeductionType;
  method: PayrollRecurringMethod;
  amount: string;
  percent: string;
  base: PayrollRecurringBase;
  startDate: string;
  endDate: string;
  cap: string;
  annual: string;
  min: string;
  max: string;
  takenBefore: string;
  takenBeforeYear: string;
  courtOrdered: boolean;
  note: string;
  paused: boolean;
};

function toDraft(item: PayrollRecurringItemView | null, year: number): Draft {
  const f = item?.fields;
  const money = (value?: number) => (value === undefined ? "" : centsToDollarInput(value));
  return {
    kind: f?.kind ?? "deduction",
    name: f?.name ?? "",
    earningCodeId: f?.earningCodeId ?? "",
    deductionType: f?.deductionType ?? "registeredPlanCents",
    method: f?.method ?? "fixed",
    amount: money(f?.amountCents),
    percent: f?.percentBps === undefined ? "" : String(f.percentBps / 100),
    base: f?.base ?? "gross",
    startDate: f?.startDate ?? "",
    endDate: f?.endDate ?? "",
    cap: money(f?.totalCapCents),
    annual: money(f?.annualLimitCents),
    min: money(f?.minPerPayCents),
    max: money(f?.maxPerPayCents),
    takenBefore: money(f?.takenBefore?.totalCents || undefined),
    takenBeforeYear: f?.takenBefore?.year === year ? money(f.takenBefore.yearCents) : "",
    courtOrdered: f?.courtOrdered ?? false,
    note: f?.note ?? "",
    paused: f?.paused ?? false,
  };
}

function cents(value: string, label: string, optional = true): number | undefined {
  if (!value.trim()) {
    if (optional) return undefined;
    throw new Error(`Enter ${label}.`);
  }
  const parsed = parseMoneyInput(value);
  if (parsed === undefined || !Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`Enter ${label} as an amount like 25.00.`);
  return parsed;
}

function fieldsFromDraft(draft: Draft, year: number): PayrollRecurringItemFields {
  const fields: PayrollRecurringItemFields = { kind: draft.kind, name: draft.name.trim(), method: draft.method, paused: draft.paused };
  if (!fields.name) throw new Error("Enter the name shown on pay statements.");
  if (draft.kind === "earning") {
    if (!draft.earningCodeId) throw new Error("Choose the earning type.");
    fields.earningCodeId = draft.earningCodeId;
  } else fields.deductionType = draft.deductionType;
  if (draft.method === "fixed") fields.amountCents = cents(draft.amount, "the amount per pay", false);
  else {
    const percent = Number(draft.percent);
    if (!draft.percent.trim() || !Number.isFinite(percent) || percent <= 0 || percent > 100 || Math.round(percent * 100) !== percent * 100)
      throw new Error("Enter a percentage from 0.01 to 100, with at most two decimals.");
    fields.percentBps = Math.round(percent * 100);
    fields.base = draft.base;
    const min = cents(draft.min, "the minimum per pay"), max = cents(draft.max, "the maximum per pay");
    if (min !== undefined) fields.minPerPayCents = min;
    if (max !== undefined) fields.maxPerPayCents = max;
  }
  if (draft.startDate) fields.startDate = draft.startDate;
  if (draft.endDate) fields.endDate = draft.endDate;
  const cap = cents(draft.cap, "the total cap"), annual = cents(draft.annual, "the yearly limit");
  if (cap !== undefined) fields.totalCapCents = cap;
  if (annual !== undefined) fields.annualLimitCents = annual;
  const before = cents(draft.takenBefore, "the amount already taken") ?? 0;
  const beforeYear = cents(draft.takenBeforeYear, "the amount already taken this year");
  if (before || beforeYear) fields.takenBefore = { totalCents: Math.max(before, beforeYear ?? 0), ...(beforeYear !== undefined ? { year, yearCents: beforeYear } : {}) };
  if (draft.kind === "deduction" && draft.deductionType === "otherCashCents" && draft.courtOrdered) fields.courtOrdered = true;
  if (draft.note.trim()) fields.note = draft.note.trim();
  return fields;
}

function PayrollRecurringItemDrawer({
  open,
  societyId,
  employeeId,
  item,
  today,
  codes,
  codesError,
  canWrite,
  onClose,
}: {
  open: boolean;
  societyId: string;
  employeeId: string;
  item: PayrollRecurringItemView | null;
  today: string;
  codes: PayrollRow<EarningCodeFields>[];
  codesError: string;
  canWrite: boolean;
  onClose: () => void;
}) {
  const year = Number((today || new Date().toISOString()).slice(0, 4));
  const save = useMutation(api.payrollCalculation.saveRecurringItem);
  const change = useMutation(api.payrollCalculation.changeRecurringItem);
  const remove = useMutation(api.payrollCalculation.removeRecurringItem);
  const toast = useToast();
  const [draft, setDraft] = useState<Draft>(() => toDraft(item, year));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    if (open) {
      setDraft(toDraft(item, year));
      setError("");
      setConfirmDelete(false);
    }
    // Reset when the drawer opens or switches item, not on every live update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, item?._id]);
  const set = (patch: Partial<Draft>) => {
    setError("");
    setDraft((current) => {
      const next = { ...current, ...patch };
      const bases = payrollRecurringBases(next.kind, next.kind === "deduction" ? next.deductionType : undefined);
      if (!bases.includes(next.base)) next.base = "gross";
      if (next.kind !== "deduction" || next.deductionType !== "otherCashCents") next.courtOrdered = false;
      return next;
    });
  };
  const applied = Boolean(item && !item.canDelete);
  const liveCodes = codes.filter((row) => {
    const fields = payrollFields(row);
    return fields && fields.paymentKind !== "vacation" && (fields.active || row._id === item?.fields.earningCodeId);
  });
  const chosenCode = payrollFields(codes.find((row) => row._id === draft.earningCodeId));
  const bases = payrollRecurringBases(draft.kind, draft.kind === "deduction" ? draft.deductionType : undefined);
  const run = async (action: () => Promise<unknown>, message: string, close = true) => {
    setBusy(true);
    setError("");
    try {
      await action();
      toast.success(message);
      if (close) onClose();
    } catch (cause) {
      setError(payrollFailure(cause));
    } finally {
      setBusy(false);
    }
  };
  const submit = () => {
    let fields: PayrollRecurringItemFields;
    try {
      fields = fieldsFromDraft(draft, year);
    } catch (cause) {
      setError(payrollFailure(cause));
      return;
    }
    void run(() => save({ societyId, employeeId, ...(item ? { id: item._id } : {}), fields }), item ? "Recurring item saved" : "Recurring item added");
  };
  const readOnly = !canWrite;
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={item ? item.fields.name : "New recurring item"}
      className="payroll-recurring-drawer"
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>{readOnly ? "Close" : "Cancel"}</button>
          {!readOnly && (
            <button className="btn btn--accent" type="button" disabled={busy} onClick={submit}>
              {busy ? "Saving…" : item ? "Save" : "Add item"}
            </button>
          )}
        </>
      }
    >
      <form
        className="payroll-recurring-drawer__form"
        onSubmit={(event) => {
          // This form sits inside the profile form in the page's tree; keep its submit to itself.
          event.preventDefault();
          event.stopPropagation();
          submit();
        }}
        onChange={(event) => event.stopPropagation()}
      >
        {item && (
          <div className="payroll-recurring-drawer__summary">
            <PayrollRecurringStatusPill status={item.status} />
            <span>
              Taken to date <TakenToDate item={item} />
              {item.fields.annualLimitCents !== undefined && item.fields.totalCapCents !== undefined && (
                <>
                  {" "}· {item.year}: <Money cents={item.takenThisYearCents} currency="CAD" /> of <Money cents={item.fields.annualLimitCents} currency="CAD" />
                </>
              )}
            </span>
            <span className="muted">
              {item.runs ? `${item.runs} finalized ${item.runs === 1 ? "run" : "runs"}${item.lastPayDate ? `, last paid ${formatDate(item.lastPayDate)}` : ""}.` : "Not in a finalized run yet."}
            </span>
          </div>
        )}
        {error && <Banner tone="danger">{error}</Banner>}
        <fieldset disabled={readOnly || busy} className="payroll-calculator__form-fieldset">
          <Field label="Earning or deduction">
            <Segmented<PayrollRecurringKind>
              aria-label="Earning or deduction"
              value={draft.kind}
              onChange={(kind) => !applied && set({ kind })}
              items={[{ id: "earning", label: "Earning" }, { id: "deduction", label: "Deduction" }]}
            />
          </Field>
          {applied && <p className="muted payroll-recurring-drawer__hint">Pay runs have used this item, so its type is fixed. End it and add a new one to change the type.</p>}
          {draft.kind === "earning" ? (
            <Field
              label="Earning type"
              hint={chosenCode ? `${chosenCode.classifications.taxable ? "Taxable" : "Not taxable"} · ${chosenCode.classifications.pensionable ? "CPP" : "no CPP"} · ${chosenCode.classifications.insurable ? "EI" : "no EI"} · ${chosenCode.classifications.cash ? "paid in cash" : "a non-cash benefit"}` : "The earning type decides whether it is taxable, and whether CPP and EI apply. Add types under Earning codes."}
            >
              <Select
                value={draft.earningCodeId}
                onChange={(earningCodeId) => !applied && set({ earningCodeId })}
                placeholder={codesError ? "Earning types couldn't load" : "Choose an earning type"}
                searchable
                options={liveCodes.map((row) => ({ value: row._id, label: `${payrollFields(row)!.name} (${payrollFields(row)!.code})` }))}
              />
            </Field>
          ) : (
            <Field label="Kind of deduction" hint={PAYROLL_RECURRING_DEDUCTION_TYPES[draft.deductionType].hint}>
              <Select<PayrollRecurringDeductionType>
                value={draft.deductionType}
                onChange={(deductionType) => !applied && set({ deductionType })}
                options={PAYROLL_RECURRING_DEDUCTION_TYPE_KEYS.map((key) => ({ value: key, label: PAYROLL_RECURRING_DEDUCTION_TYPES[key].label }))}
              />
            </Field>
          )}
          <Field label="Name on pay statements" required hint={draft.kind === "earning" ? "For example, Transit allowance." : "For example, Group RRSP or Laptop loan."}>
            <input className="input" value={draft.name} maxLength={80} onChange={(event) => set({ name: event.target.value })} />
          </Field>
          <Field label="Amount">
            <Segmented<PayrollRecurringMethod>
              aria-label="Fixed amount or percentage"
              value={draft.method}
              onChange={(method) => set({ method })}
              items={[{ id: "fixed", label: "Fixed amount" }, { id: "percent", label: "Percentage" }]}
            />
          </Field>
          {draft.method === "fixed" ? (
            <Field label="Amount each pay" required>
              <input className="input num" inputMode="decimal" placeholder="$0.00" value={draft.amount} onChange={(event) => set({ amount: event.target.value })} />
            </Field>
          ) : (
            <>
              <div className="payroll-recurring-drawer__row">
                <Field label="Percentage" required>
                  <input className="input num" inputMode="decimal" placeholder="5" value={draft.percent} onChange={(event) => set({ percent: event.target.value })} />
                </Field>
                <Field label="Of" hint={draft.kind === "deduction" && PAYROLL_RECURRING_DEDUCTION_TYPES[draft.deductionType].reducesTaxableIncome ? "Not net pay: net pay depends on this deduction." : undefined}>
                  <Select<PayrollRecurringBase>
                    value={draft.base}
                    onChange={(base) => set({ base })}
                    options={bases.map((key) => ({ value: key, label: PAYROLL_RECURRING_BASE_LABELS[key].replace(/^./, (c) => c.toUpperCase()) }))}
                  />
                </Field>
              </div>
              <div className="payroll-recurring-drawer__row">
                <Field label="Minimum each pay" hint="Optional">
                  <input className="input num" inputMode="decimal" placeholder="$0.00" value={draft.min} onChange={(event) => set({ min: event.target.value })} />
                </Field>
                <Field label="Maximum each pay" hint="Optional">
                  <input className="input num" inputMode="decimal" placeholder="$0.00" value={draft.max} onChange={(event) => set({ max: event.target.value })} />
                </Field>
              </div>
            </>
          )}
          <div className="payroll-recurring-drawer__row">
            <Field label="Starts" hint="Optional. Applies to pay dates from this day.">
              <DatePicker value={draft.startDate} onChange={(startDate) => set({ startDate })} />
            </Field>
            <Field label="Ends" hint="Optional. Applies to pay dates up to this day.">
              <DatePicker value={draft.endDate} onChange={(endDate) => set({ endDate })} min={draft.startDate || undefined} />
            </Field>
          </div>
          <div className="payroll-recurring-drawer__row">
            <Field label="Total cap" hint={draft.kind === "deduction" ? "Optional. For a loan or an advance: stops once this much is taken." : "Optional. Stops once this much is paid."}>
              <input className="input num" inputMode="decimal" placeholder="$0.00" value={draft.cap} onChange={(event) => set({ cap: event.target.value })} />
            </Field>
            <Field label="Yearly limit" hint="Optional. Resets each January, for RRSP room or a benefit maximum.">
              <input className="input num" inputMode="decimal" placeholder="$0.00" value={draft.annual} onChange={(event) => set({ annual: event.target.value })} />
            </Field>
          </div>
          {draft.kind === "deduction" && draft.deductionType === "otherCashCents" && (
            <label className="payroll-recurring-drawer__check">
              <input type="checkbox" checked={draft.courtOrdered} onChange={(event) => set({ courtOrdered: event.target.checked })} />{" "}
              Required by a court order or a demand to pay (a garnishment). Taken before other deductions from net pay, and any shortfall is flagged.
            </label>
          )}
          <details className="disclosure payroll-recurring-drawer__before" open={Boolean(draft.takenBefore || draft.takenBeforeYear)}>
            <summary>Already taken before it was set up</summary>
            <p className="muted">
              Pay runs count from when this item is first applied. Earlier amounts, such as those taken as fixed profile
              deductions or by another payroll system, aren't counted unless you enter them here.
            </p>
            <div className="payroll-recurring-drawer__row">
              <Field label="In total">
                <input className="input num" inputMode="decimal" placeholder="$0.00" value={draft.takenBefore} onChange={(event) => set({ takenBefore: event.target.value })} />
              </Field>
              <Field label={`In ${year}`} hint="Counts toward the yearly limit.">
                <input className="input num" inputMode="decimal" placeholder="$0.00" value={draft.takenBeforeYear} onChange={(event) => set({ takenBeforeYear: event.target.value })} />
              </Field>
            </div>
          </details>
          <Field label="Note" hint="Optional. Only payroll staff see it.">
            <textarea className="input" rows={2} maxLength={500} value={draft.note} onChange={(event) => set({ note: event.target.value })} />
          </Field>
        </fieldset>
        {item && canWrite && (
          <div className="payroll-recurring-drawer__actions" aria-label="Item actions">
            {item.status !== "ended" &&
              (item.fields.paused ? (
                <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void run(() => change({ societyId, id: item._id, action: "resume" }), "Recurring item resumed")}>Resume</button>
              ) : (
                <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void run(() => change({ societyId, id: item._id, action: "pause" }), "Recurring item paused")}>Pause</button>
              ))}
            {item.status !== "ended" && (
              <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void run(() => change({ societyId, id: item._id, action: "end" }), `Recurring item ends ${formatDate(today)}`)}>End today</button>
            )}
            {item.canDelete &&
              (confirmDelete ? (
                <span className="payroll-recurring-drawer__confirm">
                  Delete this item?{" "}
                  <button type="button" className="btn btn--sm btn--danger" disabled={busy} onClick={() => void run(() => remove({ societyId, id: item._id }), "Recurring item deleted")}>Delete</button>{" "}
                  <button type="button" className="btn btn--sm btn--ghost" onClick={() => setConfirmDelete(false)}>Keep</button>
                </span>
              ) : (
                <button type="button" className="btn btn--sm btn--ghost" onClick={() => setConfirmDelete(true)}>Delete</button>
              ))}
            {!item.canDelete && <span className="muted">Used in pay runs, so it can be ended but not deleted.</span>}
          </div>
        )}
      </form>
    </Drawer>
  );
}
