import { ContextHelp } from "@/components/ContextHelp";
import { useEffect, useMemo, useState } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { Download, Pencil, Plus, Trash2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import { Badge, Drawer, Field } from "../../../components/ui";
import { Select } from "../../../components/Select";
import { Segmented } from "../../../components/primitives";
import { DatePicker } from "../../../components/DatePicker";
import { Money } from "../../../components/Money";
import { useConfirm } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { usePermissions } from "../../../hooks/usePermissions";
import { formatDate } from "../../../lib/format";
import { formatMoney, parseMoneyInput } from "../../../lib/money";
import { downloadDelimitedText, exportFileName, toDelimitedText } from "../../../lib/tableExport";
import { todayDateOnly } from "../../../../shared/dateOnly";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { buildCsjClaim, DeferralPosition, GrantBudgetLineResult, GrantBudgetReport, GrantTransaction } from "../../../../shared/grantFinance";
import { PAYROLL_RECORD_PERMISSION } from "../../../../shared/functions/payrollRecordAccess";

type OverviewAccount = { _id: string; code: string | null; name: string; accountType: string; subtype: string | null };
type OverviewBudgetLine = { _id: string; label: string; budgetCents: number; accountIds: string[]; eligible: boolean; notes: string | null };
type OverviewRelease = { _id: string; throughDate: string; adjustmentCents: number; receivedCents: number; eligibleSpentCents: number; status: string; note?: string; postedAtISO: string; journalEntryId?: string };
type GrantOverview = {
  grant: { _id: string; title: string; funder: string; program: string | null; startDate: string | null; endDate: string | null; amountAwardedCents: number | null; useOfFunds: Array<{ label: string; amountCents?: number; notes?: string }> };
  throughDate: string;
  funds: Array<{ _id: string; name: string; fundClass: string; status: string }>;
  budgetLines: OverviewBudgetLine[];
  report: GrantBudgetReport;
  settings: { method: string; deferredAccountId: string | null; revenueAccountId: string | null } | null;
  suggested: { deferredAccountId: string | null; revenueAccountId: string | null };
  deferral: DeferralPosition | null;
  releases: OverviewRelease[];
  accounts: OverviewAccount[];
  lineCount: number;
};
type CsjClaim = ReturnType<typeof buildCsjClaim> & {
  grant: { title: string; funder: string; program: string | null; startDate: string | null; endDate: string | null };
};
type Method = "on_receipt" | "deferral";

const dollars = (cents: number) => (cents / 100).toFixed(2);
const accountLabel = (account: OverviewAccount) => `${account.code ? `${account.code} ` : ""}${account.name}`;
const errorText = (error: unknown) => (error instanceof Error ? error.message.replace(/^.*Uncaught Error: /, "").split("\n")[0] : "Try again.");
const isCsjGrant = (grant: GrantOverview["grant"]) => /summer jobs|\bcsj\b/i.test(`${grant.funder} ${grant.program ?? ""} ${grant.title}`);

/**
 * The grant page's money section: budget lines against spending (with the
 * transactions behind each line), money received ahead of spending under the
 * deferral method with a reviewed release, and funder report downloads.
 */
export function GrantMoneyPanel({ societyId, grantId, canWrite }: { societyId: Id<"societies">; grantId: string; canWrite: boolean }) {
  const today = todayDateOnly();
  const [throughDate, setThroughDate] = useState(today);
  const overview = useQuery(api.fundAccounting.grantOverview, { societyId, grantId: grantId as Id<"grants">, throughDate }) as GrantOverview | undefined;
  const convex = useConvex();
  const toast = useToast();
  const { loaded, can } = usePermissions();
  const canReadPayroll = loaded && can("financials:read") && can("employees:read") && can(PAYROLL_RECORD_PERMISSION);
  const [editingLines, setEditingLines] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  if (overview === undefined) {
    return (
      <section className="card grant-money" aria-label="Grant budget and spending">
        <div className="card__head"><h2 className="card__title">Budget and spending</h2></div>
        <div className="card__body"><div className="record-table__loading">{Array.from({ length: 3 }).map((_, i) => <div key={i} className="record-table__loading-row" />)}</div></div>
      </section>
    );
  }
  const { report } = overview;
  const accountsById = new Map(overview.accounts.map((account) => [account._id, account]));
  const lines: GrantBudgetLineResult[] = report.unbudgeted.spentCents ? [...report.lines, report.unbudgeted] : report.lines;

  const downloadFunderReport = () => {
    const rows: string[][] = [
      [overview.grant.title],
      [`Funder: ${overview.grant.funder}${overview.grant.program ? ` (${overview.grant.program})` : ""}`],
      [`Through ${overview.throughDate}`],
      [],
      ["Budget line", "Budget", "Spent", "Remaining", "Used"],
      ...lines.map((line) => [line.label, dollars(line.budgetCents), dollars(line.spentCents), dollars(line.remainingCents), line.usedRatio == null ? "" : `${Math.round(line.usedRatio * 100)}%`]),
      ["Total", dollars(report.totals.budgetCents), dollars(report.totals.spentCents), dollars(report.totals.remainingCents), ""],
      ["Money received", dollars(report.receivedCents)],
      [],
      ["Budget line", "Date", "Description", "Account", "Amount"],
      ...lines.flatMap((line) => line.transactions.map((tx) => [line.label, tx.date, tx.description, tx.accountName, dollars(tx.amountCents)])),
    ];
    const fileName = exportFileName(`${overview.grant.title} funder report ${overview.throughDate}`, "csv");
    downloadDelimitedText(fileName, toDelimitedText(rows, "csv"), "csv");
  };

  const downloadCsjWorksheet = async () => {
    try {
      const claim = (await convex.query(api.fundAccounting.grantCsjClaim, { societyId, grantId: grantId as Id<"grants"> })) as CsjClaim;
      const rows: string[][] = [
        [`Canada Summer Jobs payroll worksheet: ${claim.grant.title}`],
        [`Agreement dates: ${claim.grant.startDate ?? "?"} to ${claim.grant.endDate ?? "?"}`],
        ["Review dates, wages and mandatory employer costs against the signed agreement before claiming."],
        [],
        ["Participant", "Job title", "Start", "End", "Weeks", "Funded hours a week", "Funded hourly wage", "Planned wages", "Hours in full periods", "Gross wages in full periods", "Wage estimate for review", "Recorded employer costs", "Full-period statements", "Partial-period statements to review"],
        ...claim.rows.map((row) => [row.employeeName, row.role, row.startDate, row.endDate, String(row.weeks), String(row.hoursPerWeek), dollars(row.hourlyWageCents), dollars(row.plannedWagesCents), String(row.hoursWorked), dollars(row.grossWagesCents), row.wageEstimateCents == null ? "" : dollars(row.wageEstimateCents), dollars(row.employerContributionsCents), String(row.payStatementCount), String(row.boundaryStatementCount)]),
        ["Total", "", "", "", "", "", "", dollars(claim.totals.plannedWagesCents), "", dollars(claim.totals.grossWagesCents), "", dollars(claim.totals.employerContributionsCents), "", String(claim.totals.boundaryStatementCount)],
        [],
        ["Contribution awarded", claim.totals.awardCents == null ? "" : dollars(claim.totals.awardCents)],
      ];
      if (!claim.rows.length) toast.warn("No funded participants yet", "Link employees to this grant to include them in the worksheet.");
      downloadDelimitedText(exportFileName(`${claim.grant.title} CSJ payroll worksheet`, "csv"), toDelimitedText(rows, "csv"), "csv");
    } catch (error) {
      toast.error("Could not build the payroll worksheet", errorText(error));
    }
  };

  return (
    <section className="card grant-money" aria-label="Grant budget and spending">
      <div className="card__head grant-money__head">
        <h2 className="card__title">Budget and spending</h2>
        <div className="grant-money__tools">
          <label className="grant-money__through">
            <span>Through</span>
            <DatePicker value={throughDate} max={today} clearable={false} size="sm" onChange={(value) => setThroughDate(value || today)} />
          </label>
          <button type="button" className="btn btn--sm" onClick={downloadFunderReport}><Download size={12} aria-hidden="true" /> Funder report</button>
          {canReadPayroll && isCsjGrant(overview.grant) && <button type="button" className="btn btn--sm" onClick={() => void downloadCsjWorksheet()}><Download size={12} aria-hidden="true" /> CSJ payroll worksheet</button>}
        </div>
      </div>
      <div className="card__body">
        <dl className="grant-money__totals">
          <div><dt>Budget</dt><dd><Money cents={report.totals.budgetCents} currency="CAD" /></dd></div>
          <div><dt>Spent</dt><dd><Money cents={report.totals.spentCents} currency="CAD" /></dd></div>
          <div><dt>Remaining</dt><dd><Money cents={report.totals.remainingCents} currency="CAD" /></dd></div>
          <div><dt>Received</dt><dd><Money cents={report.receivedCents} currency="CAD" /></dd></div>
        </dl>

        <div className="grant-money__section-head">
          <h3>Budget lines</h3>
          <button type="button" className="btn btn--sm" disabled={!canWrite} onClick={() => setEditingLines(true)}><Pencil size={12} aria-hidden="true" /> {overview.budgetLines.length ? "Edit lines" : "Set up the budget"}</button>
        </div>
        {lines.length === 0 ? (
          <p className="muted grant-money__empty">
            No budget lines yet. Add a line for each part of the funder's budget and choose the expense accounts it's spent from.
            {overview.lineCount === 0 && <> Spending shows here once journal lines are tagged with this grant.</>}
          </p>
        ) : (
          <ul className="grant-money__lines">
            {lines.map((line) => {
              const ratio = line.usedRatio ?? (line.spentCents ? 1 : 0);
              const over = line.budgetCents > 0 && line.spentCents > line.budgetCents;
              const expanded = open === line.id;
              return (
                <li key={line.id} className={`grant-money__line${over ? " grant-money__line--over" : ""}`}>
                  <button type="button" className="grant-money__line-main" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : line.id)}>
                    <span className="grant-money__line-label">
                      <strong>{line.label}</strong>
                      {!line.eligible && <Badge tone="neutral">Not counted for revenue</Badge>}
                      {line.id === report.unbudgeted.id && <Badge tone="warn">Not in the budget</Badge>}
                    </span>
                    <span className="grant-money__bar" aria-hidden="true"><span style={{ width: `${Math.min(100, Math.round(ratio * 100))}%` }} /></span>
                    <span className="grant-money__line-figures">
                      <span><span className="muted">Spent </span><Money cents={line.spentCents} currency="CAD" /></span>
                      <span><span className="muted">of </span><Money cents={line.budgetCents} currency="CAD" /></span>
                      <span className={over ? "grant-money__over" : "muted"}>{over ? `${formatMoney(line.spentCents - line.budgetCents, { currency: "CAD" })} over` : `${formatMoney(line.remainingCents, { currency: "CAD" })} left`}</span>
                    </span>
                  </button>
                  {expanded && <TransactionList transactions={line.transactions} />}
                </li>
              );
            })}
          </ul>
        )}

        <DeferralSection overview={overview} societyId={societyId} grantId={grantId} canWrite={canWrite} throughDate={throughDate} today={today} accountsById={accountsById} />
      </div>
      <GrantBudgetLinesDrawer open={editingLines} onClose={() => setEditingLines(false)} overview={overview} societyId={societyId} grantId={grantId} />
    </section>
  );
}

function TransactionList({ transactions }: { transactions: GrantTransaction[] }) {
  if (!transactions.length) return <p className="muted grant-money__tx-empty">Nothing spent on this line yet.</p>;
  return (
    <ul className="grant-money__tx">
      {transactions.map((tx) => (
        <li key={tx.lineId}>
          <span className="grant-money__tx-date">{formatDate(tx.date)}</span>
          <span className="grant-money__tx-desc">
            <Link to={`/app/financials/journal-entries?entry=${tx.entryId}`}>{tx.description || "Journal entry"}</Link>
            <span className="muted">{tx.accountName}</span>
          </span>
          <Money cents={tx.amountCents} currency="CAD" />
        </li>
      ))}
    </ul>
  );
}

function DeferralSection({ overview, societyId, grantId, canWrite, throughDate, today, accountsById }: {
  overview: GrantOverview;
  societyId: Id<"societies">;
  grantId: string;
  canWrite: boolean;
  throughDate: string;
  today: string;
  accountsById: Map<string, OverviewAccount>;
}) {
  const saveSettings = useMutation(api.fundAccounting.saveGrantDeferralSettings);
  const postRelease = useMutation(api.fundAccounting.postGrantDeferral);
  const undoRelease = useMutation(api.fundAccounting.undoGrantDeferral);
  const confirm = useConfirm();
  const toast = useToast();
  const current: Method = overview.settings?.method === "deferral" ? "deferral" : "on_receipt";
  const [method, setMethod] = useState<Method>(current);
  const [deferredAccountId, setDeferredAccountId] = useState(overview.settings?.deferredAccountId ?? overview.suggested.deferredAccountId ?? "");
  const [revenueAccountId, setRevenueAccountId] = useState(overview.settings?.revenueAccountId ?? overview.suggested.revenueAccountId ?? "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setMethod(current);
    setDeferredAccountId(overview.settings?.deferredAccountId ?? overview.suggested.deferredAccountId ?? "");
    setRevenueAccountId(overview.settings?.revenueAccountId ?? overview.suggested.revenueAccountId ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overview.settings?.method, overview.settings?.deferredAccountId, overview.settings?.revenueAccountId]);
  const dirty = method !== current || (method === "deferral" && (deferredAccountId !== (overview.settings?.deferredAccountId ?? "") || revenueAccountId !== (overview.settings?.revenueAccountId ?? "")));
  const liabilityOptions = overview.accounts.filter((account) => account.accountType === "Liability").map((account) => ({ value: account._id, label: accountLabel(account) }));
  const incomeOptions = overview.accounts.filter((account) => account.accountType === "Income").map((account) => ({ value: account._id, label: accountLabel(account) }));
  const deferral = overview.deferral;

  const save = async () => {
    setBusy(true);
    try {
      await saveSettings({
        societyId,
        grantId: grantId as Id<"grants">,
        method,
        deferredAccountId: method === "deferral" && deferredAccountId ? (deferredAccountId as Id<"financialAccounts">) : undefined,
        revenueAccountId: method === "deferral" && revenueAccountId ? (revenueAccountId as Id<"financialAccounts">) : undefined,
      });
      toast.success("Revenue method saved");
    } catch (error) {
      toast.error("Could not save", errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const post = async () => {
    if (!deferral) return;
    const release = deferral.adjustmentCents > 0;
    const amount = formatMoney(Math.abs(deferral.adjustmentCents), { currency: "CAD" });
    const ok = await confirm({
      title: release ? "Release to revenue?" : "Move back to deferred?",
      message: release
        ? `${amount} moves from ${accountsById.get(overview.settings?.deferredAccountId ?? "")?.name ?? "deferred contributions"} to ${accountsById.get(overview.settings?.revenueAccountId ?? "")?.name ?? "grant revenue"}, dated ${formatDate(throughDate)}.`
        : `${amount} of revenue recognized ahead of spending moves back to deferred contributions, dated ${formatDate(throughDate)}.`,
      confirmLabel: release ? "Post release" : "Post adjustment",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await postRelease({ societyId, grantId: grantId as Id<"grants">, throughDate, expectedAdjustmentCents: deferral.adjustmentCents, note: note.trim() || undefined });
      setNote("");
      toast.success(release ? "Release posted" : "Adjustment posted", "A journal entry was added to the books.");
    } catch (error) {
      toast.error("Nothing was posted", errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const undo = async (release: OverviewRelease) => {
    const ok = await confirm({ title: "Undo this release?", message: `The journal entry for ${formatMoney(Math.abs(release.adjustmentCents), { currency: "CAD" })} through ${formatDate(release.throughDate)} will be voided.`, confirmLabel: "Undo release", tone: "danger" });
    if (!ok) return;
    try {
      await undoRelease({ societyId, id: release._id as Id<"grantDeferralReleases"> });
      toast.success("Release undone");
    } catch (error) {
      toast.error("Could not undo", errorText(error));
    }
  };

  return (
    <div className="grant-money__deferral">
      <div className="grant-money__section-head">
        <h3>Money received ahead of spending</h3>
        <span className="muted">
          <ContextHelp label="How grant revenue is recognized">
            Deferral keeps restricted funds in a liability account until eligible spending releases them to revenue.
            Revenue when received counts the full grant as revenue on arrival.
          </ContextHelp>
        </span>
      </div>
      <Segmented<Method>
        aria-label="How the grant counts as revenue"
        value={method}
        onChange={setMethod}
        items={[{ id: "on_receipt", label: "Revenue when received" }, { id: "deferral", label: "Deferral method" }]}
      />
      {method === "deferral" && (
        <div className="grant-money__accounts">
          <Field label="Held in (liability)" hint="Often called deferred contributions.">
            <Select value={deferredAccountId} placeholder="Choose an account" onChange={setDeferredAccountId} options={liabilityOptions} aria-label="Deferred contributions account" />
          </Field>
          <Field label="Released to (income)">
            <Select value={revenueAccountId} placeholder="Choose an account" onChange={setRevenueAccountId} options={incomeOptions} aria-label="Grant revenue account" />
          </Field>
        </div>
      )}
      {dirty && <button type="button" className="btn btn--sm btn--accent grant-money__save" disabled={!canWrite || busy} onClick={() => void save()}>Save method</button>}

      {!dirty && deferral && (
        <div className="grant-money__review" aria-label="Release review">
          <dl>
            <div><dt>Received</dt><dd><Money cents={deferral.receivedCents} currency="CAD" /></dd></div>
            <div><dt>Eligible spending</dt><dd><Money cents={deferral.eligibleSpentCents} currency="CAD" /></dd></div>
            <div><dt>Revenue so far</dt><dd><Money cents={deferral.recognizedCents} currency="CAD" /></dd></div>
            <div><dt>Revenue should be</dt><dd><Money cents={deferral.targetRecognizedCents} currency="CAD" /></dd></div>
            <div><dt>Still deferred after</dt><dd><Money cents={deferral.deferredBalanceAfterCents} currency="CAD" /></dd></div>
          </dl>
          {deferral.notes.map((text) => <p key={text} className="books-report__note books-report__note--warn">{text}</p>)}
          {deferral.adjustmentCents === 0 ? (
            <p className="grant-money__settled">Revenue matches eligible spending through {formatDate(throughDate)}. Nothing to release.</p>
          ) : (
            <div className="grant-money__post">
              <p>
                <strong>{deferral.adjustmentCents > 0 ? "Release " : "Move back "}<Money cents={Math.abs(deferral.adjustmentCents)} currency="CAD" /></strong>
                {deferral.adjustmentCents > 0 ? " to revenue" : " to deferred contributions"} through {formatDate(throughDate)}.
              </p>
              <Field label="Note (optional)">
                <input className="input" value={note} onChange={(event) => setNote(event.target.value)} placeholder="e.g. Q2 report to funder" />
              </Field>
              <button type="button" className="btn btn--accent" disabled={!canWrite || busy || throughDate > today} onClick={() => void post()}>
                {deferral.adjustmentCents > 0 ? "Post release" : "Post adjustment"}
              </button>
            </div>
          )}
        </div>
      )}

      {overview.releases.length > 0 && (
        <ul className="grant-money__releases" aria-label="Past releases">
          {overview.releases.map((release) => (
            <li key={release._id}>
              <span>
                <strong>{formatDate(release.throughDate)}</strong>
                {release.note && <span className="muted"> · {release.note}</span>}
              </span>
              <Money cents={release.adjustmentCents} currency="CAD" />
              {release.status === "undone" ? <Badge tone="neutral">Undone</Badge> : (
                <button type="button" className="btn btn--sm btn--ghost" disabled={!canWrite} onClick={() => void undo(release)}>Undo</button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type LineDraft = { key: string; label: string; amount: string; accountId: string; extraAccountIds: string[]; eligible: boolean };
let draftKey = 0;
const nextKey = () => `line-${++draftKey}`;

function GrantBudgetLinesDrawer({ open, onClose, overview, societyId, grantId }: { open: boolean; onClose: () => void; overview: GrantOverview; societyId: Id<"societies">; grantId: string }) {
  const save = useMutation(api.fundAccounting.saveGrantBudgetLines);
  const toast = useToast();
  const [rows, setRows] = useState<LineDraft[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fromSaved = useMemo(() => overview.budgetLines.map((line) => ({
    key: nextKey(),
    label: line.label,
    amount: dollars(line.budgetCents),
    accountId: line.accountIds[0] ?? "",
    extraAccountIds: line.accountIds.slice(1),
    eligible: line.eligible,
  })), [overview.budgetLines]);
  useEffect(() => {
    if (open) {
      setRows(fromSaved.length ? fromSaved : [{ key: nextKey(), label: "", amount: "", accountId: "", extraAccountIds: [], eligible: true }]);
      setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const expenseOptions = overview.accounts.filter((account) => account.accountType === "Expense").map((account) => ({ value: account._id, label: accountLabel(account) }));
  const update = (key: string, patch: Partial<LineDraft>) => setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const total = rows.reduce((acc, row) => acc + (parseMoneyInput(row.amount) ?? 0), 0);
  const copyUseOfFunds = () => setRows(overview.grant.useOfFunds.map((item) => ({ key: nextKey(), label: item.label, amount: item.amountCents != null ? dollars(item.amountCents) : "", accountId: "", extraAccountIds: [], eligible: true })));

  const submit = async () => {
    const kept = rows.filter((row) => row.label.trim() || row.amount.trim());
    for (const row of kept) {
      if (!row.label.trim()) return setError("Give every line a name.");
      if (parseMoneyInput(row.amount) == null) return setError(`Enter an amount for "${row.label.trim()}".`);
    }
    setBusy(true);
    try {
      await save({
        societyId,
        grantId: grantId as Id<"grants">,
        lines: kept.map((row) => ({
          label: row.label.trim(),
          budgetCents: parseMoneyInput(row.amount) ?? 0,
          accountIds: [row.accountId, ...row.extraAccountIds].filter(Boolean) as Id<"financialAccounts">[],
          eligible: row.eligible,
        })),
      });
      toast.success("Grant budget saved");
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Grant budget lines"
      className="grant-budget-drawer"
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn btn--accent" disabled={busy} onClick={() => void submit()}>Save budget</button></>}
    >
      <p className="muted">
        Add one line per approved budget item.{" "}
        <ContextHelp label="How spending counts toward a budget line">
          Spending on the selected accounts counts against this line when tagged with the grant or its fund.
        </ContextHelp>
      </p>
      {overview.grant.useOfFunds.length > 0 && (
        <button type="button" className="btn btn--sm" onClick={copyUseOfFunds}>Copy from the grant's use of funds</button>
      )}
      <ol className="grant-budget-drawer__rows">
        {rows.map((row, index) => (
          <li key={row.key} className="grant-budget-drawer__row">
            <div className="grant-budget-drawer__row-head">
              <span className="muted">Line {index + 1}</span>
              <button type="button" className="btn btn--sm btn--ghost btn--icon" aria-label={`Remove line ${index + 1}`} onClick={() => setRows((current) => current.filter((candidate) => candidate.key !== row.key))}><Trash2 size={14} aria-hidden="true" /></button>
            </div>
            <div className="grant-budget-drawer__fields">
              <Field label="Name"><input className="input" value={row.label} onChange={(event) => update(row.key, { label: event.target.value })} placeholder="e.g. Wages" /></Field>
              <Field label="Budget"><input className="input" inputMode="decimal" value={row.amount} onChange={(event) => update(row.key, { amount: event.target.value })} placeholder="$0.00" /></Field>
            </div>
            <Field label="Spent from" hint={row.extraAccountIds.length ? `Also counts ${row.extraAccountIds.length} other account${row.extraAccountIds.length === 1 ? "" : "s"}.` : undefined}>
              <Select value={row.accountId} clearable clearLabel="No account yet" placeholder="Choose an expense account" searchable onChange={(accountId) => update(row.key, { accountId })} options={expenseOptions} aria-label={`Line ${index + 1} expense account`} />
            </Field>
            <label className="grant-budget-drawer__check">
              <input type="checkbox" checked={row.eligible} onChange={(event) => update(row.key, { eligible: event.target.checked })} />
              <span>Counts toward releasing the grant to revenue</span>
            </label>
          </li>
        ))}
      </ol>
      <button type="button" className="btn btn--sm" onClick={() => setRows((current) => [...current, { key: nextKey(), label: "", amount: "", accountId: "", extraAccountIds: [], eligible: true }])}><Plus size={12} aria-hidden="true" /> Add line</button>
      <p className="grant-budget-drawer__total">
        Total <Money cents={total} currency="CAD" />
        {overview.grant.amountAwardedCents != null && total !== overview.grant.amountAwardedCents && <span className="muted"> · awarded {formatMoney(overview.grant.amountAwardedCents, { currency: "CAD" })}</span>}
      </p>
      {error && <p className="field__error" role="alert">{error}</p>}
    </Drawer>
  );
}
