import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { useSociety } from "@/hooks/useSociety";
import { isLocalDataRuntime } from "@/lib/staticRuntime";
import { useConfirm } from "@/components/Modal";
import { PageHeader, PageLoading, SeedPrompt } from "@/pages/_helpers";
import { FREQUENCY_LABELS, SCHEDULE_FREQUENCIES, spreadCents } from "../../../../shared/recurrence";
import type { listPortable, SaveScheduleArgs, ScheduleKind } from "../../../../shared/functions/recurringSchedules";
import { AccountSelect, FinancePanel, money, readCents, useFinanceOperation } from "./financeWorkflow";
import { BooksNav } from "../components/BooksNav";

const KINDS: Record<ScheduleKind, string> = { journal: "Journal entry", bill: "Bill", invoice: "Invoice series", prepaid: "Prepaid expense", accrual: "Accrued expense", reimbursement: "Reimbursement" };
type Data = Awaited<ReturnType<typeof listPortable>>;
type Schedule = Data["schedules"][number];

export function RecurringSchedulesPage() {
  const society = useSociety();
  const { canWrite } = useFinancePermissions();
  const data = useQuery(api.recurringSchedules.list, society ? { societyId: society._id } : "skip") as Data | undefined;
  const [editing, setEditing] = useState<string>();
  const [params, setParams] = useSearchParams();
  const newReimbursement = canWrite && params.get("new") === "reimbursement";
  const editorKey = editing ?? (newReimbursement ? "new-reimbursement" : undefined);
  const closeEditor = () => {
    setEditing(undefined);
    if (newReimbursement) setParams((current) => {
      const next = new URLSearchParams(current);
      next.delete("new");
      return next;
    }, { replace: true });
  };
  if (society === undefined || (society && !data)) return <PageLoading />;
  if (!society || !data) return <SeedPrompt />;
  return <div className="page finance-workflow__stack">
    <PageHeader title="Recurring schedules" actions={canWrite && <button className="btn-action btn-action--primary" onClick={() => setEditing("new")}>New schedule</button>} />
    <BooksNav />
    {isLocalDataRuntime() && <p className="notice notice--info">Run due schedules manually in this workspace. Hosted workspaces also run them daily.</p>}
    {editorKey && <ScheduleEditor key={editorKey} societyId={society._id} currency={data.currency} data={data}
      initialKind={editorKey === "new-reimbursement" ? "reimbursement" : "journal"}
      schedule={data.schedules.find((row) => row._id === editorKey)} onClose={closeEditor} />}
    {data.schedules.length ? data.schedules.map((row) => <ScheduleCard key={row._id} row={row} currency={data.currency} canWrite={canWrite} onEdit={() => setEditing(row._id)} />)
      : <FinancePanel title="Schedules"><p className="muted">No recurring schedules yet.</p></FinancePanel>}
  </div>;
}

function ScheduleCard({ row, currency, canWrite, onEdit }: { row: Schedule; currency: string; canWrite: boolean; onEdit: () => void }) {
  const status = useMutation(api.recurringSchedules.setStatus);
  const remove = useMutation(api.recurringSchedules.remove);
  const skip = useMutation(api.recurringSchedules.skipNext);
  const runNow = useMutation(api.recurringSchedules.runNow);
  const confirm = useConfirm();
  const { busy, run, feedback } = useFinanceOperation();
  const [runResult, setRunResult] = useState("");
  return <FinancePanel title={row.name}>
    <p>{KINDS[row.kind]} · {row.frequencyLabel} · {row.status === "active" ? "Active" : row.status === "paused" ? "Paused" : "Ended"}</p>
    {row.nextDate && <p>Next date {row.nextDate}{row.dueNow ? " · Due" : ""}</p>}
    {row.reimbursement && <p>{row.reimbursement.claimantName} · {money(row.reimbursement.amountCents, row.reimbursement.currency)} per charge</p>}
    {row.spread && <p>{money(row.spread.totalCents, currency)} total · {money(row.spread.perPeriodCents, currency)} per period · {money(row.spread.lastPeriodCents, currency)} final period</p>}
    {row.lastError && <p className="notice notice--error" role="status">{row.lastError}</p>}
    {row.kind === "invoice" && <Link to="/app/invoices?tab=recurring">Recurring invoices</Link>}
    {row.recentRuns.length > 0 && <details><summary>Recent entries</summary><ul>{row.recentRuns.map((entry) => <li key={entry._id}>
      {entry.occurrenceDate} · {entry.journalEntryId ? <Link to={`/app/financials/journal-entries?entry=${entry.journalEntryId}`}>Journal entry</Link>
        : entry.billId ? <Link to={`/app/bills?${row.mode === "draft" ? "edit" : "bill"}=${entry.billId}`}>Bill</Link>
          : entry.invoiceId ? <Link to={`/app/invoices?invoice=${entry.invoiceId}`}>Invoice</Link>
            : entry.expenseReportId ? <Link to={`/app/approvals?claim=${encodeURIComponent(entry.expenseReportId)}`}>Expense claim</Link> : entry.status}
    </li>)}</ul></details>}
    {canWrite && <div className="finance-workflow__actions">
      <button className="btn" disabled={busy} onClick={onEdit}>Edit schedule</button>
      {row.dueNow && <button className="btn btn--primary" disabled={busy} onClick={() => void run(async () => {
        setRunResult("");
        const result = await runNow({ id: row._id });
        setRunResult(`${result.made} ${result.made === 1 ? "entry" : "entries"} made.`);
      })}>Run due entries</button>}
      {row.status === "active" && <button className="btn" disabled={busy} onClick={() => void run(() => status({ id: row._id, status: "paused" }), "Schedule paused.")}>Pause</button>}
      {row.status === "paused" && <button className="btn" disabled={busy} onClick={() => void run(() => status({ id: row._id, status: "active" }), "Schedule resumed.")}>Resume</button>}
      {row.nextDate && ["journal", "bill", "reimbursement"].includes(row.kind) && <button className="btn" disabled={busy} onClick={() => void run(async () => {
        if (await confirm({ title: "Skip this occurrence?", message: `No entry will be made for ${row.nextDate}.`, confirmLabel: "Skip occurrence" })) await skip({ id: row._id });
      })}>Skip next date</button>}
      {row.status !== "ended" && <button className="btn" disabled={busy} onClick={() => void run(async () => {
        if (await confirm({ title: "End this schedule?", confirmLabel: "End schedule" })) await status({ id: row._id, status: "ended" });
      })}>End schedule</button>}
      {!row.madeCount && <button className="btn" disabled={busy} onClick={() => void run(async () => {
        if (await confirm({ title: "Remove this schedule?", confirmLabel: "Remove schedule", tone: "danger" })) await remove({ id: row._id });
      })}>Remove schedule</button>}
    </div>}
    {runResult && <p role="status">{runResult}</p>}
    {feedback}
  </FinancePanel>;
}

type Line = { key: number; accountId: string; amount: string; side: "debit" | "credit"; description: string };
const blankLine = (key: number, side: Line["side"] = "debit"): Line => ({ key, accountId: "", amount: "", side, description: "" });

function ScheduleEditor({ societyId, currency, data, schedule, initialKind, onClose }: { societyId: string; currency: string; data: Data; schedule?: Schedule; initialKind: ScheduleKind; onClose: () => void }) {
  const save = useMutation(api.recurringSchedules.save);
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
  return <FinancePanel title={schedule ? `Edit ${schedule.name}` : "New recurring schedule"}>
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
          <label>First date<input type="date" name="start" required defaultValue={schedule?.startDate ?? data.today} readOnly={Boolean(schedule?.madeCount)} /></label>
          {!isSpread && <label>End<select value={end} onChange={(event) => setEnd(event.target.value as Schedule["endKind"])}>
            <option value="never">No end date</option><option value="after_count">After a set number</option><option value="on_date">On a date</option>
          </select></label>}
          {(isSpread || end === "after_count") && <label>Number of periods<input type="number" value={count || ""} onChange={(event) => setCount(Number(event.target.value))} min={1} max={600} required readOnly={spreadLocked} /></label>}
          {!isSpread && end === "on_date" && <label>Last date<input type="date" name="endDate" required defaultValue={schedule?.endDate} /></label>}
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
        <button className="btn btn--primary" disabled={busy}>Save schedule</button>
        <button className="btn" type="button" disabled={busy} onClick={onClose}>Cancel editing</button>
      </div>
      {feedback}
    </form>
  </FinancePanel>;
}
