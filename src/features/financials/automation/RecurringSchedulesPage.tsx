import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "convex/react";
import { CalendarClock, Plus, Repeat, Trash2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { usePermissionedMutation } from "@/hooks/usePermissionedMutation";
import { useSociety } from "@/hooks/useSociety";
import { isLocalDataRuntime } from "@/lib/staticRuntime";
import { useConfirm } from "@/components/Modal";
import { useToast } from "@/components/Toast";
import { Badge, Drawer, EmptyState, InspectorNote, type ToneVariant } from "@/components/ui";
import { RecordPanel } from "@/platform/record-engine";
import { StatusQuickFilter } from "../components/StatusQuickFilter";
import { Money } from "@/components/Money";
import { FIELD_TYPES, RecordListTable, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import { formatDate, pluralize } from "@/lib/format";
import { PageHeader, PageLoading, SeedPrompt } from "@/pages/_helpers";
import { BUSINESS_DAY_RULES, FREQUENCY_LABELS, SCHEDULE_FREQUENCIES, spreadCents, type BusinessDayRule } from "../../../../shared/recurrence";
import type { listPortable, SaveScheduleArgs, ScheduleKind } from "../../../../shared/functions/recurringSchedules";
import { AccountSelect, FormDateField, money, readCents, useFinanceOperation } from "./financeWorkflow";
import { BooksNav } from "../components/BooksNav";
import { JournalEntryLink } from "../components/JournalNumber";

const KINDS: Record<ScheduleKind, string> = { journal: "Journal entry", bill: "Bill", invoice: "Invoice series", prepaid: "Prepaid expense", accrual: "Accrued expense", reimbursement: "Reimbursement" };
const BUSINESS_DAY_LABELS: Record<BusinessDayRule, string> = { none: "Keep the date", next_business_day: "Move to the next business day" };
type Data = Awaited<ReturnType<typeof listPortable>>;
type Schedule = Data["schedules"][number];

const TABS = ["active", "paused", "ended", "all"] as const;
type ScheduleTab = (typeof TABS)[number];
const TAB_LABEL: Record<ScheduleTab, string> = { active: "Active", paused: "Paused", ended: "Ended", all: "All" };
const STATUS_LABEL: Record<Schedule["status"], string> = { active: "Active", paused: "Paused", ended: "Ended" };
const STATUS_TONE: Record<Schedule["status"], ToneVariant> = { active: "success", paused: "warn", ended: "gray" };

const SCHEDULE_TABLE = staticRecordTable({
  id: "recurring-schedules",
  nameSingular: "recurringSchedule",
  namePlural: "recurringSchedules",
  labelSingular: "Recurring schedule",
  labelPlural: "Recurring schedules",
  labelIdentifierFieldName: "name",
  fields: [
    { name: "name", label: "Schedule", fieldType: FIELD_TYPES.TEXT, size: 240, config: { groupable: false } },
    { name: "kindLabel", label: "Makes", fieldType: FIELD_TYPES.TEXT, size: 150 },
    { name: "frequencyLabel", label: "Repeats", fieldType: FIELD_TYPES.TEXT, size: 150 },
    { name: "nextDate", label: "Next date", fieldType: FIELD_TYPES.DATE, size: 140 },
    { name: "amountCents", label: "Amount", fieldType: FIELD_TYPES.CURRENCY, size: 130, config: { isCents: true } },
    { name: "status", label: "Status", fieldType: FIELD_TYPES.SELECT, size: 110, config: { options: [{ value: "active", label: "Active", color: "green" }, { value: "paused", label: "Paused", color: "orange" }, { value: "ended", label: "Ended", color: "gray" }] } },
    { name: "madeCount", label: "Made so far", fieldType: FIELD_TYPES.NUMBER, size: 110 },
    { name: "startDate", label: "First date", fieldType: FIELD_TYPES.DATE, size: 120, isVisible: false },
  ],
});

type ScheduleRecord = { _id: string; name: string; kindLabel: string; frequencyLabel: string; nextDate: string | null; amountCents: number; status: Schedule["status"]; madeCount: number; startDate: string; row: Schedule };

function scheduleRecord(row: Schedule): ScheduleRecord {
  return { _id: row._id, name: row.name, kindLabel: KINDS[row.kind], frequencyLabel: row.frequencyLabel, nextDate: row.nextDate ?? null, amountCents: row.amountCents, status: row.status, madeCount: row.madeCount, startDate: row.startDate, row };
}

/**
 * Recurring schedules: journal entries, bills, invoices, prepaid and accrued
 * spreads and reimbursements made on a schedule (weekly, every two weeks,
 * monthly, every 3 months or yearly, optionally moved off weekends and bank
 * holidays). Tabs by status, a searchable list (cards on phones) and a side
 * panel for one schedule with its next dates, recent entries and actions.
 */
export function RecurringSchedulesPage() {
  const society = useSociety();
  const { canWrite } = useFinancePermissions();
  const data = useQuery(api.recurringSchedules.list, society ? { societyId: society._id } : "skip") as Data | undefined;
  const [editing, setEditing] = useState<string>();
  const [params, setParams] = useSearchParams();
  const rawTab = params.get("tab") as ScheduleTab | null;
  const tab: ScheduleTab = rawTab && TABS.includes(rawTab) ? rawTab : "active";
  const openId = params.get("schedule");
  const newReimbursement = canWrite && params.get("new") === "reimbursement";
  const editorKey = editing ?? (newReimbursement ? "new-reimbursement" : undefined);
  const setParam = (changes: Record<string, string | null>, replace = true) => setParams((current) => {
    const next = new URLSearchParams(current);
    for (const [key, value] of Object.entries(changes)) {
      if (value == null) next.delete(key);
      else next.set(key, value);
    }
    return next;
  }, { replace });
  const closeEditor = () => {
    setEditing(undefined);
    if (newReimbursement) setParam({ new: null });
  };
  const records = useMemo(() => (data?.schedules ?? []).map(scheduleRecord), [data]);
  const visible = useMemo(() => (tab === "all" ? records : records.filter((record) => record.status === tab)), [records, tab]);
  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;
  const counts = Object.fromEntries(TABS.map((id) => [id, data ? (id === "all" ? records.length : records.filter((record) => record.status === id).length) : null])) as Record<ScheduleTab, number | null>;
  const open = openId ? data?.schedules.find((row) => row._id === openId) : undefined;
  const editSchedule = editorKey ? data?.schedules.find((row) => row._id === editorKey) : undefined;
  return <div className="page recurring-schedules-page">
    <PageHeader
      title="Recurring schedules"
      icon={<Repeat size={16} />}
      iconColor="green"
      subtitle="Entries, bills and reimbursements made on a schedule."
      actions={canWrite && <button className="btn-action btn-action--primary" disabled={!data} onClick={() => setEditing("new")}><Plus size={12} aria-hidden="true" /> New schedule</button>}
    />
    <BooksNav />
    <RecordListTable<ScheduleRecord>
      table={SCHEDULE_TABLE}
      tableId={`recurring-schedules-${tab}`}
      label={`${TAB_LABEL[tab]} schedules`}
      icon={<CalendarClock size={14} />}
      // The schedule's state is a choice inside the toolbar.
      quickFilters={<StatusQuickFilter<ScheduleTab> label="Schedule status" value={tab} onChange={(next) => setParam({ tab: next === "active" ? null : next })} items={TABS.map((id) => ({ id, label: TAB_LABEL[id], count: counts[id] }))} />}
      records={visible}
      loading={data === undefined}
      onOpen={(record) => setParam({ schedule: record._id }, false)}
      openRecordId={open && !editorKey ? open._id : null}
      renderCell={({ record, field }) => {
        if (field.name === "status") return <Badge tone={STATUS_TONE[record.status]}>{STATUS_LABEL[record.status]}</Badge>;
        if (field.name === "nextDate") return record.nextDate ? <span className="schedule-next">{formatDate(record.nextDate)}{record.row.dueNow ? <Badge tone="warn">Due</Badge> : null}</span> : <span className="muted">None</span>;
        if (field.name === "amountCents") return <Money cents={record.amountCents} currency={record.row.reimbursement?.currency ?? data?.currency} />;
        if (field.name === "name" && record.row.lastError) return <span>{record.name} <Badge tone="danger">Failed</Badge></span>;
        return undefined;
      }}
      renderPhoneCard={(record, { open: openCard, selecting }) => (
        <RecordTablePhoneCard
          title={<span className="bill-card__head"><span className="bill-card__vendor">{record.name}</span><Money cents={record.amountCents} currency={record.row.reimbursement?.currency ?? data?.currency} /><Badge tone={STATUS_TONE[record.status]}>{STATUS_LABEL[record.status]}</Badge></span>}
          recordName={record.name}
          meta={[record.kindLabel, record.frequencyLabel, record.nextDate ? `Next ${formatDate(record.nextDate)}` : ""]}
          onOpen={openCard}
          selecting={selecting}
        />
      )}
      emptyState={<EmptyState icon={<Repeat size={20} />} title={tab === "all" ? "No schedules yet" : `No ${TAB_LABEL[tab].toLowerCase()} schedules`} description="Repeat a journal entry, a bill, a reimbursement or a prepaid spread weekly, every two weeks, monthly, every 3 months or yearly." action={canWrite && tab !== "ended" ? <button type="button" className="btn btn--sm btn--accent" onClick={() => setEditing("new")}><Plus size={12} aria-hidden="true" /> New schedule</button> : undefined} />}
    />
    {open && !editorKey && <SchedulePanel row={open} currency={data?.currency ?? "CAD"} canWrite={canWrite} onClose={() => setParam({ schedule: null })} onEdit={() => setEditing(open._id)} />}
    {data && editorKey && <Drawer open onClose={closeEditor} title={editSchedule ? `Edit ${editSchedule.name}` : "New recurring schedule"} size="wide" className="schedule-editor">
      <ScheduleEditor key={editorKey} societyId={society._id} currency={data.currency} data={data}
        initialKind={editorKey === "new-reimbursement" ? "reimbursement" : "journal"}
        schedule={editSchedule} onClose={closeEditor} />
    </Drawer>}
  </div>;
}

function SchedulePanel({ row, currency, canWrite, onClose, onEdit }: { row: Schedule; currency: string; canWrite: boolean; onClose: () => void; onEdit: () => void }) {
  const status = usePermissionedMutation(api.recurringSchedules.setStatus, canWrite);
  const remove = usePermissionedMutation(api.recurringSchedules.remove, canWrite);
  const skip = usePermissionedMutation(api.recurringSchedules.skipNext, canWrite);
  const runNow = usePermissionedMutation(api.recurringSchedules.runNow, canWrite);
  const confirm = useConfirm();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const act = async (label: string, work: () => Promise<unknown>, success?: string) => {
    setBusy(true);
    try {
      await work();
      if (success) toast.success(success);
    } catch (error) {
      toast.error(`Couldn't ${label}`, error instanceof Error ? error.message : "Try again.");
    } finally {
      setBusy(false);
    }
  };
  const runDue = () => void act("make the due entries", async () => {
    const result = await runNow({ id: row._id }) as { made: number };
    toast.success(`${pluralize(result.made, "entry", "entries")} made`);
  });
  const menu = canWrite && !row.madeCount ? [{
    id: "remove",
    label: "Remove schedule…",
    icon: <Trash2 size={14} />,
    destructive: true,
    disabled: busy,
    onSelect: () => void act("remove the schedule", async () => {
      if (await confirm({ title: "Remove this schedule?", confirmLabel: "Remove schedule", tone: "danger" })) { await remove({ id: row._id }); onClose(); }
    }),
  }] : [];
  // The footer's one primary action: make what is due, else edit.
  const primaryAction = !canWrite ? null : row.dueNow ? (
    <button type="button" className="btn btn--accent" disabled={busy} onClick={runDue}>Run due entries</button>
  ) : row.status !== "ended" ? (
    <button type="button" className="btn btn--accent" disabled={busy} onClick={onEdit}>Edit</button>
  ) : null;
  const secondaryActions = canWrite ? <>
    {row.status === "active" && <button type="button" className="btn" disabled={busy} onClick={() => void act("pause the schedule", () => status({ id: row._id, status: "paused" }), "Schedule paused")}>Pause</button>}
    {row.status === "paused" && <button type="button" className="btn" disabled={busy} onClick={() => void act("resume the schedule", () => status({ id: row._id, status: "active" }), "Schedule resumed")}>Resume</button>}
    {row.dueNow && row.status !== "ended" && <button type="button" className="btn" disabled={busy} onClick={onEdit}>Edit</button>}
  </> : null;
  return <RecordPanel
    recordId={row._id}
    kind="Recurring schedule"
    noun="schedule"
    title={row.name}
    status={<Badge tone={STATUS_TONE[row.status]}>{STATUS_LABEL[row.status]}</Badge>}
    meta={`${KINDS[row.kind]} · ${row.frequencyLabel}`}
    onClose={onClose}
    menu={menu}
    primaryAction={primaryAction}
    secondaryActions={secondaryActions}
    className="schedule-panel"
  >
    {row.dueNow && isLocalDataRuntime() && <InspectorNote title="Due now">In this workspace, run due entries from here. Hosted workspaces also run them each day.</InspectorNote>}
    <div className="claim-drawer__hero">
      <Money cents={row.amountCents} currency={row.reimbursement?.currency ?? currency} variant="hero" />
    </div>
    <dl className="claim-drawer__facts">
      <div><dt>Makes</dt><dd>{KINDS[row.kind]}{row.mode === "post" ? ", finished" : ", as a draft"}</dd></div>
      <div><dt>Repeats</dt><dd>{row.frequencyLabel}</dd></div>
      <div><dt>Weekends and holidays</dt><dd>{BUSINESS_DAY_LABELS[(row.businessDay ?? "none") as BusinessDayRule] ?? BUSINESS_DAY_LABELS.none}</dd></div>
      <div><dt>First date</dt><dd>{formatDate(row.startDate)}</dd></div>
      <div><dt>Ends</dt><dd>{row.endKind === "never" ? "No end date" : row.endKind === "after_count" ? `After ${pluralize(row.endAfterCount ?? 0, "time")}` : row.endDate ? formatDate(row.endDate) : ""}</dd></div>
      <div><dt>Made so far</dt><dd>{row.madeCount}</dd></div>
      {row.vendorName && <div><dt>Vendor</dt><dd>{row.vendorName}</dd></div>}
      {row.reimbursement && <div><dt>Who paid</dt><dd>{row.reimbursement.claimantName}</dd></div>}
    </dl>
    {row.lastError && <InspectorNote tone="danger" title="The last run failed">{row.lastError}</InspectorNote>}
    {row.spread && <p className="muted">{money(row.spread.totalCents, currency)} in total: {money(row.spread.perPeriodCents, currency)} a period, {money(row.spread.lastPeriodCents, currency)} in the last.</p>}
    {row.kind === "invoice" && <p><Link to="/app/invoices?tab=recurring">Manage this series in Recurring invoices</Link></p>}
    <section className="claim-drawer__section" aria-labelledby="schedule-next-title">
      <h3 id="schedule-next-title" className="claim-drawer__section-title">Next dates</h3>
      {row.upcoming.length ? <ul className="batch-files">{row.upcoming.map((date) => <li key={date}>{formatDate(date)}</li>)}</ul> : <p className="muted">No more dates.</p>}
      {canWrite && row.nextDate && ["journal", "bill", "reimbursement"].includes(row.kind) && <p><button type="button" className="btn btn--sm" disabled={busy} onClick={() => void act("skip the next date", async () => {
        if (await confirm({ title: "Skip this occurrence?", message: `Nothing is made for ${formatDate(row.nextDate)}.`, confirmLabel: "Skip occurrence" })) await skip({ id: row._id });
      })}>Skip {formatDate(row.nextDate)}</button></p>}
    </section>
    <section className="claim-drawer__section" aria-labelledby="schedule-recent-title">
      <h3 id="schedule-recent-title" className="claim-drawer__section-title">Recent entries</h3>
      {row.recentRuns.length ? <ul className="batch-files">{row.recentRuns.map((entry) => <li key={entry._id}>
        {formatDate(entry.occurrenceDate)} · {entry.journalEntryId ? <JournalEntryLink entryId={String(entry.journalEntryId)} />
          : entry.billId ? <Link to={`/app/bills?${row.mode === "draft" ? "edit" : "bill"}=${entry.billId}`}>Bill</Link>
            : entry.invoiceId ? <Link to={`/app/invoices?invoice=${entry.invoiceId}`}>Invoice</Link>
              : entry.expenseReportId ? <Link to={`/app/approvals?claim=${encodeURIComponent(entry.expenseReportId)}`}>Expense claim</Link> : entry.status === "failed" ? "Failed" : "Made"}
      </li>)}</ul> : <p className="muted">Nothing made yet.</p>}
    </section>
    {canWrite && row.status !== "ended" && <p><button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void act("end the schedule", async () => {
      if (await confirm({ title: "End this schedule?", message: "Nothing more is made. Entries already made stay.", confirmLabel: "End schedule" })) await status({ id: row._id, status: "ended" });
    })}>End this schedule</button></p>}
  </RecordPanel>;
}

type Line = { key: number; accountId: string; amount: string; side: "debit" | "credit"; description: string };
const blankLine = (key: number, side: Line["side"] = "debit"): Line => ({ key, accountId: "", amount: "", side, description: "" });

function ScheduleEditor({ societyId, currency, data, schedule, initialKind, onClose }: { societyId: string; currency: string; data: Data; schedule?: Schedule; initialKind: ScheduleKind; onClose: () => void }) {
  const { canWrite } = useFinancePermissions();
  const save = usePermissionedMutation(api.recurringSchedules.save, canWrite);
  const toast = useToast();
  const { busy, run, feedback } = useFinanceOperation();
  const [kind, setKind] = useState<ScheduleKind>(schedule?.kind ?? initialKind);
  const [claimant, setClaimant] = useState({ name: schedule?.reimbursement?.claimantName ?? "", userId: schedule?.reimbursement?.claimantUserId ?? "" });
  const users = useQuery(api.users.list, kind === "reimbursement" ? { societyId } : "skip") as { _id: string; displayName: string }[] | undefined;
  const [end, setEnd] = useState(schedule?.endKind ?? "never");
  const [from, setFrom] = useState(schedule?.spread?.fromAccountId ?? "");
  const [to, setTo] = useState(schedule?.spread?.toAccountId ?? "");
  const [total, setTotal] = useState(schedule?.spread ? (schedule.spread.totalCents / 100).toFixed(2) : "");
  const [count, setCount] = useState(schedule?.endAfterCount ?? 12);
  const [lines, setLines] = useState<Line[]>(() => {
    if (schedule?.bill) return schedule.bill.lines.map((line, key) => ({ key, accountId: line.accountId, amount: (line.amountCents / 100).toFixed(2), side: "debit", description: line.memo ?? "" }));
    if (schedule?.lines.length) return schedule.lines.map((line, key) => ({ ...line, key, amount: (line.amountCents / 100).toFixed(2), description: line.description ?? "" }));
    return [blankLine(0), blankLine(1, "credit")];
  });
  const isSpread = kind === "prepaid" || kind === "accrual";
  const spreadLocked = isSpread && Boolean(schedule?.madeCount);
  let preview: number[] = [];
  if (isSpread && count > 0 && count <= 600 && Number.isInteger(count)) {
    try { preview = spreadCents(readCents(total), count); } catch { /* Incomplete amount. */ }
  }
  const accounts = data.accounts.filter((account) => account.currency === currency);
  return <div className="finance-workflow">
    <form className="finance-workflow__stack" onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const value = (name: string) => String(fields.get(name) ?? "");
      void run(async () => {
        const args: SaveScheduleArgs = { societyId, ...(schedule && { id: schedule._id }), name: value("name"), kind, mode: kind === "reimbursement" ? "draft" : value("mode"), memo: value("memo") };
        if (kind === "invoice") args.invoiceSeriesId = value("series");
        else {
          args.frequency = schedule?.madeCount ? schedule.frequency : value("frequency");
          args.startDate = value("start");
          args.businessDay = value("businessDay") || "none";
          args.endKind = isSpread ? "after_count" : end;
          if (args.endKind === "after_count") args.endAfterCount = count;
          if (args.endKind === "on_date") args.endDate = value("endDate");
          if (kind === "journal") args.lines = lines.map(({ accountId, amount, side, description }) => ({ accountId, side, amountCents: readCents(amount), description }));
          if (kind === "bill") args.bill = {
            ...(value("vendor") && { vendorId: value("vendor") }),
            terms: schedule?.bill?.terms ?? "net_30", currency,
            lines: lines.map(({ accountId, amount, description }) => ({ accountId, amountCents: readCents(amount), memo: description })),
          };
          if (kind === "reimbursement") args.reimbursement = {
            claimantName: claimant.name,
            ...(claimant.userId && { claimantUserId: claimant.userId }),
            category: value("reimbursementCategory"),
            merchant: value("merchant"),
            currency: value("reimbursementCurrency"),
            amountCents: readCents(value("reimbursementAmount")),
          };
          if (isSpread) args.spread = { totalCents: readCents(total), fromAccountId: from, toAccountId: to };
        }
        await save(args);
        toast.success(schedule ? "Schedule saved" : "Schedule created", args.name);
        onClose();
      });
    }}>
      <div className="finance-workflow__grid">
        <label>Schedule name<input name="name" required maxLength={120} defaultValue={schedule?.name} /></label>
        <label>Schedule type<select value={kind} disabled={Boolean(schedule)} onChange={(event) => {
          const next = event.target.value as ScheduleKind;
          setKind(next);
          setLines(next === "bill" ? [blankLine(0)] : [blankLine(0), blankLine(1, "credit")]);
        }}>{Object.entries(KINDS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        {kind !== "reimbursement" && <label>When due<select name="mode" defaultValue={schedule?.mode ?? "draft"}>
          <option value="draft">Create a draft</option>
          <option value="post">{kind === "bill" ? "Submit bill for approval" : kind === "invoice" ? "Issue invoice" : "Post journal entry"}</option>
        </select></label>}
        <label>Memo<input name="memo" maxLength={500} defaultValue={schedule?.memo} /></label>
        {kind === "invoice" ? <label>Invoice series<select required name="series" defaultValue={schedule?.invoiceSeriesId}>
          <option value="">Choose a series</option>
          {data.invoiceSeries.map((series) => <option key={series._id} value={series._id}>{series.name}</option>)}
        </select></label> : <>
          <label>Frequency<select name="frequency" disabled={Boolean(schedule?.madeCount)} defaultValue={schedule?.frequency ?? "monthly"}>{SCHEDULE_FREQUENCIES.map((value) => <option key={value} value={value}>{FREQUENCY_LABELS[value]}</option>)}</select></label>
          <label>First date<FormDateField name="start" required defaultValue={schedule?.startDate ?? data.today} readOnly={Boolean(schedule?.madeCount)} /></label>
          <label>On weekends and holidays<select name="businessDay" defaultValue={schedule?.businessDay ?? "none"}>{BUSINESS_DAY_RULES.map((value) => <option key={value} value={value}>{BUSINESS_DAY_LABELS[value]}</option>)}</select></label>
          {!isSpread && <label>End<select value={end} onChange={(event) => setEnd(event.target.value as Schedule["endKind"])}>
            <option value="never">No end date</option><option value="after_count">After a set number</option><option value="on_date">On a date</option>
          </select></label>}
          {(isSpread || end === "after_count") && <label>Number of periods<input type="number" value={count || ""} onChange={(event) => setCount(Number(event.target.value))} min={1} max={600} required readOnly={spreadLocked} /></label>}
          {!isSpread && end === "on_date" && <label>Last date<FormDateField name="endDate" required defaultValue={schedule?.endDate} /></label>}
        </>}
      </div>
      {kind === "invoice" && <p>Manage timing and templates in <Link to="/app/invoices?tab=recurring">Recurring invoices</Link>.</p>}
      {kind === "reimbursement" && <>
        <p className="muted">Creates a draft expense claim when each charge is due.</p>
        <div className="finance-workflow__grid">
          <label>Who paid<input required value={claimant.name} maxLength={160} onChange={(event) => setClaimant({ name: event.target.value, userId: "" })} /></label>
          <label>Linked user<select value={claimant.userId} onChange={(event) => {
            const user = users?.find((row) => row._id === event.target.value);
            setClaimant({ name: user?.displayName || claimant.name, userId: event.target.value });
          }}>
            <option value="">No linked user</option>
            {(users ?? []).map((user) => <option key={user._id} value={user._id}>{user.displayName}</option>)}
          </select></label>
          <label>Merchant<input name="merchant" maxLength={160} defaultValue={schedule?.reimbursement?.merchant} /></label>
          <label>Expense category<input name="reimbursementCategory" required maxLength={120} defaultValue={schedule?.reimbursement?.category ?? "Software"} /></label>
          <label>Amount per charge<input name="reimbursementAmount" inputMode="decimal" required defaultValue={schedule?.reimbursement ? (schedule.reimbursement.amountCents / 100).toFixed(2) : ""} /></label>
          <label>Currency<input name="reimbursementCurrency" required pattern="[A-Za-z]{3}" maxLength={3} defaultValue={schedule?.reimbursement?.currency ?? currency} /></label>
        </div>
      </>}
      {kind === "bill" && <label>Vendor<select name="vendor" defaultValue={schedule?.bill?.vendorId}>
        <option value="">Choose a vendor</option>
        {data.vendors.map((vendor) => <option key={vendor._id} value={vendor._id}>{vendor.name}</option>)}
      </select></label>}
      {isSpread && <>
        <p>{kind === "prepaid" ? "First record the payment in a prepaid asset account. Each occurrence debits expense and credits the prepaid asset." : "Each occurrence debits expense and credits the accrual liability."}</p>
        <div className="finance-workflow__grid">
          <label>Total amount ({currency})<input inputMode="decimal" required value={total} onChange={(event) => setTotal(event.target.value)} readOnly={spreadLocked} /></label>
          <AccountSelect label={kind === "prepaid" ? "Prepaid asset account (credit)" : "Accrual liability account (credit)"} required value={from} onChange={setFrom} accounts={accounts.filter((account) => account.accountType === (kind === "prepaid" ? "Asset" : "Liability"))} disabled={spreadLocked} />
          <AccountSelect label="Expense account (debit)" required value={to} onChange={setTo} accounts={accounts.filter((account) => account.accountType === "Expense")} disabled={spreadLocked} />
        </div>
        {preview.length > 0 && <p>{money(preview[0], currency)} per period · {money(preview[preview.length - 1], currency)} final period</p>}
      </>}
      {(kind === "journal" || kind === "bill") && <>
        {lines.map((line, index) => {
          const patch = (edits: Partial<Line>) => setLines((current) => current.map((item) => item.key === line.key ? { ...item, ...edits } : item));
          return <div className="finance-workflow__grid" key={line.key}>
            <AccountSelect label={`Account ${index + 1}`} required value={line.accountId} accounts={accounts} onChange={(accountId) => patch({ accountId })} />
            {kind === "journal" && <label>Side {index + 1}<select value={line.side} onChange={(event) => patch({ side: event.target.value as Line["side"] })}><option value="debit">Debit</option><option value="credit">Credit</option></select></label>}
            <label>Amount {index + 1}<input inputMode="decimal" required value={line.amount} onChange={(event) => patch({ amount: event.target.value })} /></label>
            <label>Description {index + 1}<input value={line.description} maxLength={200} onChange={(event) => patch({ description: event.target.value })} /></label>
            {lines.length > (kind === "journal" ? 2 : 1) && <div className="finance-workflow__actions"><button className="btn" type="button" onClick={() => setLines((current) => current.filter((item) => item.key !== line.key))}>Remove line {index + 1}</button></div>}
          </div>;
        })}
        {lines.length < 50 && <div className="finance-workflow__actions"><button className="btn" type="button" onClick={() => setLines((current) => [...current, blankLine(Math.max(...current.map((line) => line.key)) + 1)])}>Add line</button></div>}
      </>}
      <div className="finance-workflow__actions">
        <button className="btn btn--accent" disabled={busy}>Save schedule</button>
        <button className="btn" type="button" disabled={busy} onClick={onClose}>Cancel</button>
      </div>
      {feedback}
    </form>
  </div>;
}
