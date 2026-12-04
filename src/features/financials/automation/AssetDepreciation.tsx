import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { api } from "@/lib/convexApi";
import { useConfirm } from "@/components/Modal";
import { isLocalDataRuntime } from "@/lib/staticRuntime";
import { DEPRECIATION_METHOD_LABELS, DEPRECIATION_METHODS, depreciationSchedule, type DepreciationFrequency, type DepreciationMethod } from "../../../../shared/depreciation";
import type { workspacePortable } from "../../../../shared/functions/depreciation";
import { AccountSelect, FinancePanel, FormDateField, money, readCents, useFinanceOperation } from "./financeWorkflow";
import { DatePicker } from "@/components/DatePicker";

type Data = Awaited<ReturnType<typeof workspacePortable>>;
type Schedule = Data["schedules"][number];
type Asset = Data["assets"][number];

export function AssetDepreciation({ societyId, assetId, currency: assetCurrency, canWrite }: { societyId: string; assetId: string; currency?: string; canWrite: boolean }) {
  const data = useQuery(api.depreciation.workspace, { societyId }) as Data | undefined;
  const [editing, setEditing] = useState(false);
  const row = data?.schedules.find((schedule) => schedule.assetId === assetId);
  const asset = data?.assets.find((candidate) => candidate._id === assetId);
  const currency = assetCurrency ?? data?.currency ?? "CAD";
  if (!data) return <p role="status">Loading depreciation…</p>;
  if (!row && (!asset?.capitalized || asset.status === "Disposed")) return <FinancePanel title="Depreciation">
    <p>Depreciation schedules are available for active, capitalized assets. Set the capitalization details in the asset editor.</p>
  </FinancePanel>;
  return <div className="finance-workflow__stack">
    {row ? <ScheduleDetails row={row} data={data} currency={currency} canWrite={canWrite} onEdit={() => setEditing(true)} /> : <FinancePanel title="Depreciation">
      <p>No depreciation schedule yet.</p>
      {canWrite && !editing && <div className="finance-workflow__actions"><button className="btn btn--primary" onClick={() => setEditing(true)}>Set up depreciation</button></div>}
    </FinancePanel>}
    {editing && canWrite && <DepreciationEditor societyId={societyId} assetId={assetId} data={data} currency={currency} asset={asset} row={row} onClose={() => setEditing(false)} />}
  </div>;
}

function ScheduleDetails({ row, data, currency, canWrite, onEdit }: { row: Schedule; data: Data; currency: string; canWrite: boolean; onEdit: () => void }) {
  const post = useMutation(api.depreciation.postThrough);
  const remove = useMutation(api.depreciation.removeSchedule);
  const dispose = useMutation(api.depreciation.dispose);
  const confirm = useConfirm();
  const { busy, run, feedback } = useFinanceOperation();
  const [message, setMessage] = useState("");
  const [proceeds, setProceeds] = useState("0.00");
  const [proceedsAccount, setProceedsAccount] = useState("");
  return <FinancePanel title="Depreciation">
    <p>{DEPRECIATION_METHOD_LABELS[row.method]} · {row.frequency === "monthly" ? "Monthly" : "Yearly"} · {row.status === "disposed" ? "Disposed" : row.autoPost ? "Automatic posting" : "Manual posting"}</p>
    <dl className="record-kv">
      <div><dt>Cost</dt><dd>{money(row.costCents, currency)}</dd></div>
      <div><dt>Depreciation posted</dt><dd>{money(row.postedCents, currency)}</dd></div>
      <div><dt>Net book value</dt><dd>{money(row.status === "disposed" ? 0 : row.netBookValueCents, currency)}</dd></div>
      {row.status !== "disposed" && <div><dt>Due</dt><dd>{row.dueCount} periods · {money(row.dueCents, currency)}</dd></div>}
    </dl>
    {row.lastRunNote && <p className="notice notice--info">{row.lastRunNote}</p>}
    <details>
      <summary>View depreciation periods</summary>
      <ul className="finance-workflow__list">{row.periods.map((period) => <li key={period.key}>{period.postingDate} · {money(period.amountCents, currency)} · {period.posted ? "Posted" : "Scheduled"}</li>)}</ul>
    </details>
    {canWrite && row.status !== "disposed" && <>
      <div className="finance-workflow__actions">
        <button className="btn" disabled={busy} onClick={onEdit}>{row.locked ? "Posting options" : "Edit depreciation schedule"}</button>
        {!row.locked && <button className="btn" disabled={busy} onClick={() => void run(async () => {
          if (await confirm({ title: "Remove depreciation schedule?", confirmLabel: "Remove schedule", tone: "danger" })) await remove({ id: row._id });
        })}>Remove schedule</button>}
      </div>
      <form className="finance-workflow__stack" onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const throughDate = String(fields.get("throughDate"));
        const catchUpDate = String(fields.get("catchUpDate"));
        void run(async () => {
          setMessage("");
          const result = await post({ id: row._id, throughDate, ...(catchUpDate && { catchUpDate }) });
          setMessage(`${result.posted.length} periods posted.${result.skipped.length ? ` ${result.skipped.length} skipped.` : ""}`);
        });
      }}>
        <div className="finance-workflow__grid">
          <label>Post through<FormDateField name="throughDate" max={data.today} defaultValue={data.today} required /></label>
          <label>Catch-up date for closed periods<FormDateField name="catchUpDate" max={data.today} /></label>
        </div>
        <div className="finance-workflow__actions"><button className="btn btn--primary" disabled={busy}>Post depreciation</button></div>
      </form>
      <details>
        <summary>Post asset disposal</summary>
        <form className="finance-workflow__stack" onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          const disposalDate = String(fields.get("date"));
          const catchUpDate = String(fields.get("catchUpDate"));
          void run(async () => {
            if (!await confirm({ title: "Post asset disposal?", message: "This posts remaining depreciation, removes the asset from the books, and records gain or loss.", confirmLabel: "Post disposal", tone: "warn" })) return;
            const result = await dispose({ id: row._id, disposalDate, proceedsCents: readCents(proceeds), ...(proceedsAccount && { proceedsAccountId: proceedsAccount }), ...(catchUpDate && { catchUpDate }) });
            setMessage(`Disposal posted · ${result.gainCents < 0 ? "Loss" : "Gain"} ${money(Math.abs(result.gainCents), currency)}.`);
          });
        }}>
          <div className="finance-workflow__grid">
            <label>Disposal date<FormDateField name="date" min={row.inServiceDate} max={data.today} defaultValue={data.today} required /></label>
            <label>Disposal proceeds<input inputMode="decimal" required value={proceeds} onChange={(event) => setProceeds(event.target.value)} /></label>
            <AccountSelect label="Proceeds account" value={proceedsAccount} onChange={setProceedsAccount} accounts={data.accounts.filter((account) => account.accountType === "Bank")} />
            <label>Disposal catch-up date<FormDateField name="catchUpDate" max={data.today} /></label>
          </div>
          <div className="finance-workflow__actions"><button className="btn" disabled={busy}>Post disposal</button></div>
        </form>
      </details>
    </>}
    {message && <p role="status">{message}</p>}
    {row.locked && <Link to="/app/financials/journal-entries">View journal entries</Link>}
    {feedback}
  </FinancePanel>;
}

function DepreciationEditor({ societyId, assetId, data, currency, asset, row, onClose }: { societyId: string; assetId: string; data: Data; currency: string; asset?: Asset; row?: Schedule; onClose: () => void }) {
  const save = useMutation(api.depreciation.saveSchedule);
  const { busy, run, feedback } = useFinanceOperation();
  const locked = Boolean(row?.locked);
  const local = isLocalDataRuntime();
  const [method, setMethod] = useState<DepreciationMethod>(row?.method ?? (asset?.depreciationMethod === "declining_balance" ? "declining_balance" : "straight_line"));
  const [frequency, setFrequency] = useState<DepreciationFrequency>(row?.frequency ?? "monthly");
  const [cost, setCost] = useState(row || asset?.purchaseValueCents != null ? ((row?.costCents ?? asset!.purchaseValueCents!) / 100).toFixed(2) : "");
  const [residual, setResidual] = useState(((row?.residualCents ?? 0) / 100).toFixed(2));
  const [start, setStart] = useState(row?.inServiceDate ?? asset?.purchaseDate ?? data.today);
  const [life, setLife] = useState(row?.usefulLifeMonths ?? asset?.usefulLifeMonths ?? 0);
  const [rate, setRate] = useState(row?.ratePercent ?? 0);
  const [halfYear, setHalfYear] = useState(row?.halfYearRule ?? false);
  const [assetAccount, setAssetAccount] = useState(row?.assetAccountId ?? "");
  const [accumulated, setAccumulated] = useState(row?.accumulatedAccountId ?? "");
  const [expense, setExpense] = useState(row?.expenseAccountId ?? "");
  const [auto, setAuto] = useState(row?.autoPost ?? false);
  const settings = { method, frequency, inServiceDate: start, usefulLifeMonths: life, ratePercent: rate, halfYearRule: halfYear };
  let preview: ReturnType<typeof depreciationSchedule> = [];
  if (!locked) {
    try { preview = depreciationSchedule({ ...settings, costCents: readCents(cost), residualCents: readCents(residual), fiscalYearEnd: data.fiscalYearEnd }); } catch { /* Incomplete amounts. */ }
  }
  return <FinancePanel title={locked ? "Depreciation posting options" : "Depreciation schedule"}>
    <form className="finance-workflow__stack" onSubmit={(event) => {
      event.preventDefault();
      void run(async () => {
        await save({
          societyId, assetId, ...(row && { id: row._id }), ...settings,
          costCents: readCents(cost), residualCents: readCents(residual), assetAccountId: assetAccount,
          ...(accumulated && { accumulatedAccountId: accumulated }), ...(expense && { expenseAccountId: expense }),
          autoPost: auto,
        });
        onClose();
      });
    }}>
      {locked ? <p>Depreciation terms are locked after the first posting.</p> : <>
        <div className="finance-workflow__grid">
          <label>Depreciation method<select value={method} onChange={(event) => setMethod(event.target.value as DepreciationMethod)}>{DEPRECIATION_METHODS.map((value) => <option key={value} value={value}>{DEPRECIATION_METHOD_LABELS[value]}</option>)}</select></label>
          <label>Posting frequency<select value={frequency} onChange={(event) => setFrequency(event.target.value as DepreciationFrequency)}><option value="monthly">Monthly</option><option value="annual">Yearly</option></select></label>
          <label>In-service date<DatePicker value={start} onChange={setStart} clearable={false} /></label>
          <label>Asset cost<input inputMode="decimal" required value={cost} onChange={(event) => setCost(event.target.value)} /></label>
          <label>Residual value<input inputMode="decimal" required value={residual} onChange={(event) => setResidual(event.target.value)} /></label>
          {method === "straight_line" ? <label>Useful life in months<input type="number" min={1} max={720} value={life || ""} onChange={(event) => setLife(Number(event.target.value))} required /></label>
            : <label>Annual rate (%)<input type="number" min={0.01} max={100} step="any" value={rate || ""} onChange={(event) => setRate(Number(event.target.value))} required /></label>}
          <AccountSelect label="Fixed asset account" required accounts={data.accounts.filter((account) => account.accountType === "Asset")} value={assetAccount} onChange={setAssetAccount} />
          <AccountSelect label="Accumulated depreciation account" accounts={data.accounts.filter((account) => account.accountType === "Asset" && account._id !== assetAccount)} value={accumulated} onChange={setAccumulated} placeholder="Use system account" />
          <AccountSelect label="Depreciation expense account" accounts={data.accounts.filter((account) => account.accountType === "Expense")} value={expense} onChange={setExpense} placeholder="Use system account" />
        </div>
        <label className="check-row"><input type="checkbox" checked={halfYear} onChange={(event) => setHalfYear(event.target.checked)} /> Apply half-year convention</label>
        <p className="muted">The schedule uses whole months. Depreciation starts in the in-service month and stops before the disposal month. Enable the half-year convention only if it matches your bookkeeping policy.</p>
        {preview.length > 0 && <p>First posting {preview[0].postingDate} · {money(preview[0].amountCents, currency)}</p>}
      </>}
      {local ? <p className="muted">Post manually in this workspace. Automatic posting runs on hosted workspaces.</p>
        : <label className="check-row"><input type="checkbox" checked={auto} onChange={(event) => setAuto(event.target.checked)} /> Post due depreciation automatically</label>}
      <div className="finance-workflow__actions">
        <button className="btn btn--primary" disabled={busy}>Save depreciation schedule</button>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel editing</button>
      </div>
      {feedback}
    </form>
  </FinancePanel>;
}
