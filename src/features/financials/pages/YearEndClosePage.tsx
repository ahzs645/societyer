import { pickableAccounts } from "../../../../shared/accountPicker";
import { useMemo, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useConvex, useMutation, useQuery } from "convex/react";
import { Check, Download, FilePlus2, Plus, Trash2, Undo2, X } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useSociety } from "../../../hooks/useSociety";
import { useFinancePermissions } from "../../../hooks/useFinancePermissions";
import { PageHeader, SeedPrompt } from "../../../pages/_helpers";
import { Badge, Banner, Drawer, Field, SkeletonRows } from "../../../components/ui";
import { Tabs, Segmented } from "../../../components/primitives";
import { Select } from "../../../components/Select";
import { DatePicker } from "../../../components/DatePicker";
import { Money } from "../../../components/Money";
import { useConfirm, usePrompt } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { formatDate, formatDateTime } from "../../../lib/format";
import { parseMoneyInput } from "../../../lib/money";
import { downloadStoredZip } from "../../../lib/zip";
import { GIFI_CODES, T3010_LINES } from "../../../../shared/craCodes";
import { todayDateOnly } from "../../../../shared/dateOnly";
import { BooksNav } from "../components/BooksNav";
import { LedgerChangeItem, type LedgerChangeRow } from "../components/LedgerHistory";
import { booksErrorMessage } from "../settings/booksSettings";
import { yearChangeLogFiles } from "../changeLog/yearChangeLog";
import { InviteAccountantAction } from "../access/FinanceSeatParts";

/* ------------------------------------------------------------- query shapes */

type Fund = { fundRestrictionId?: string; label: string; netCents: number; equityAccountId: string; equityAccountLabel: string };
type PreviewLine = { accountId: string; side: "debit" | "credit"; amountCents: number; fundRestrictionId?: string; description: string; accountLabel: string; fundLabel: string | null };
type Overview = {
  fiscalYear: string;
  years: string[];
  range: { start: string; end: string };
  basis: "accrual" | "cash";
  closeDate: string | null;
  lockedThroughYearEnd: boolean;
  periods: Array<{ _id: string; label: string; startDate: string; endDate: string; status: string }>;
  allPeriodsClosed: boolean;
  equity: { unrestrictedEquityAccountId: string | null; restrictedEquityAccountId: string | null; choices: Array<{ _id: string; label: string }> };
  closing: { _id: string; status: string; journalEntryId: string; netIncomeCents: number; byFund: Fund[]; postedAtISO: string } | null;
  reversedCloses: Array<{ _id: string; reversedAtISO: string | null; reason: string | null }>;
  preview: { revenueCents: number; expenseCents: number; netIncomeCents: number; byFund: Fund[]; lines: PreviewLine[] } | null;
  trialBalanceTotals: { debitCents: number; creditCents: number; accounts: number; unmappedGifi: number };
  adjustments: { proposed: number; approved: number; posted: number };
};
type Adjustment = {
  _id: string;
  date: string;
  memo: string;
  reason: string;
  status: "proposed" | "approved" | "rejected" | "withdrawn" | "posted";
  proposedByName: string;
  proposedAtISO: string;
  proposedByMe: boolean;
  decidedByName: string | null;
  decidedAtISO: string | null;
  decisionNote: string | null;
  postedAtISO: string | null;
  totalCents: number;
  lines: Array<{ accountId: string; accountLabel: string; side: string; amountCents: number; description: string | null; fundLabel: string | null }>;
};
type WorksheetLine = { code: string; label: string; amountCents: number; accounts: string[] };
type Worksheet = { lines: WorksheetLine[]; totals: Array<{ code: string; label: string; amountCents: number }>; notes: string[]; unmapped: string[] };
type CodedAccount = {
  _id: string;
  code: string | null;
  name: string;
  accountType: string;
  gifiCode: string | null;
  gifiLabel: string | null;
  gifiSet: boolean;
  suggestedGifiCode: string | null;
  t3010Line: string | null;
  t3010Label: string | null;
  t3010Set: boolean;
  t1044Line: string | null;
};
type Worksheets = {
  fiscalYear: string;
  range: { start: string; end: string };
  basis: string;
  gifi: { schedule100: Worksheet; schedule125: Worksheet; balanced: boolean };
  t1044: Worksheet;
  t3010: Worksheet | null;
  accounts: CodedAccount[];
};
type HandoffPack = { filename: string; files: Array<{ path: string; content: string }> };

type Section = "close" | "adjustments" | "worksheets" | "history" | "changes";
const SECTIONS: Array<{ id: Section; label: string }> = [
  { id: "close", label: "Close the year" },
  { id: "adjustments", label: "Adjustments" },
  { id: "worksheets", label: "Tax worksheets" },
  { id: "history", label: "Book changes" },
  { id: "changes", label: "Changes after close" },
];

const STATUS_TONE = { proposed: "warn", approved: "info", rejected: "danger", withdrawn: "neutral", posted: "success" } as const;
const STATUS_LABEL: Record<Adjustment["status"], string> = { proposed: "Waiting for approval", approved: "Approved, not posted", rejected: "Rejected", withdrawn: "Withdrawn", posted: "Posted" };

/**
 * Year-end close: the closing entry that moves the year's surplus or deficit
 * into net assets fund by fund, the accountant's adjusting entries (proposed,
 * approved by someone else, then posted), the CRA worksheets pre-filled from
 * the books, the changes made after a period was closed, and the hand-off pack
 * for the outside accountant. See docs/finance/year-end-close.md.
 */
export function YearEndClosePage() {
  const society = useSociety();
  const permissions = useFinancePermissions();
  const [params, setParams] = useSearchParams();
  const section = (SECTIONS.find((item) => item.id === params.get("tab"))?.id ?? "close") as Section;
  const requestedYear = params.get("year") ?? undefined;
  const overview = useQuery(
    api.yearEndClose.overview,
    society && permissions.canRead ? { societyId: society._id, ...(requestedYear ? { fiscalYear: requestedYear } : {}) } : "skip",
  ) as Overview | undefined;
  const convex = useConvex();
  const toast = useToast();
  const [packing, setPacking] = useState(false);

  if (society === undefined) return <div className="page">Loading…</div>;
  if (society === null) return <SeedPrompt />;

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  const downloadPack = async () => {
    if (!overview) return;
    setPacking(true);
    try {
      const pack = (await convex.query(api.yearEndClose.handoffPack, { societyId: society._id, fiscalYear: overview.fiscalYear })) as HandoffPack;
      const changeLog = await yearChangeLogFiles(convex, society._id, overview.range.start);
      downloadStoredZip({ filename: `${pack.filename}.zip`, files: { ...Object.fromEntries(pack.files.map((file) => [file.path, file.content])), ...changeLog } });
      toast.success("Hand-off pack downloaded");
    } catch (error) {
      toast.error("Hand-off pack not downloaded", booksErrorMessage(error));
    } finally {
      setPacking(false);
    }
  };

  return (
    <div className="page page--wide year-end-close">
      <PageHeader
        title="Year-end close"
        subtitle="Close the year into net assets, review the accountant's adjustments, and hand the books over."
        info={
          <>
            <p>The closing entry moves the year's income and expenses into net assets, keeping restricted funds separate. Reports leave it out, so they still show the year's activity.</p>
            <p>Adjustments are proposed by the accountant or bookkeeper and approved by someone else before they reach the books.</p>
            <p>Worksheets follow the CRA guides: GIFI codes (RC4088) for the T2 and T1044, the T1044 guide (T4117) and the T3010 guide (T4033).</p>
          </>
        }
        actions={
          <>
            <InviteAccountantAction className="btn-action" hideWhenNotAllowed />
            {permissions.canExport && (
              <button type="button" className="btn-action btn-action--primary" disabled={!overview || packing} onClick={() => void downloadPack()}>
                <Download size={12} aria-hidden="true" /> {packing ? "Preparing…" : "Hand-off pack"}
              </button>
            )}
          </>
        }
      />
      <BooksNav />

      {!permissions.canRead ? (
        <Banner tone="warn">You need access to the books to see the year-end close.</Banner>
      ) : !overview ? (
        <section className="card"><div className="card__body"><SkeletonRows rows={4} columns={3} /></div></section>
      ) : (
        <>
          <div className="year-end-close__bar">
            <Field label="Fiscal year">
              <Select
                value={overview.fiscalYear}
                onChange={(value) => setParam("year", value)}
                options={overview.years.map((year) => ({ value: year, label: year }))}
              />
            </Field>
            <p className="year-end-close__range">
              {formatDate(overview.range.start)} to {formatDate(overview.range.end)} · {overview.basis === "cash" ? "Cash" : "Accrual"} basis
              {overview.closeDate && <> · Books locked through {formatDate(overview.closeDate)}</>}
            </p>
          </div>
          <Tabs<Section>
            value={section}
            onChange={(id) => setParam("tab", id === "close" ? null : id)}
            items={SECTIONS.map((item) => ({ ...item, count: item.id === "adjustments" ? overview.adjustments.proposed + overview.adjustments.approved || null : null }))}
            ariaLabel="Year-end close sections"
          />
          {section === "close" && <CloseSection societyId={society._id} overview={overview} />}
          {section === "adjustments" && <AdjustmentsSection societyId={society._id} fiscalYear={overview.fiscalYear} range={overview.range} />}
          {section === "worksheets" && <WorksheetsSection societyId={society._id} fiscalYear={overview.fiscalYear} />}
          {section === "history" && <RecentChangesSection societyId={society._id} />}
          {section === "changes" && <ChangesSection societyId={society._id} range={overview.range} />}
        </>
      )}
    </div>
  );
}

/* ---------------------------------------------------------- close the year */

function CloseSection({ societyId, overview }: { societyId: string; overview: Overview }) {
  const { canClose } = useFinancePermissions();
  const postClosing = useMutation(api.yearEndClose.postClosingEntry);
  const reverseClosing = useMutation(api.yearEndClose.reverseClosingEntry);
  const confirm = useConfirm();
  const prompt = usePrompt();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [unrestricted, setUnrestricted] = useState<string>("");
  const [restricted, setRestricted] = useState<string>("");
  const unrestrictedId = unrestricted || overview.equity.unrestrictedEquityAccountId || "";
  const restrictedId = restricted || overview.equity.restrictedEquityAccountId || "";
  const preview = overview.preview;
  const openPeriods = overview.periods.filter((period) => period.status === "open");
  const blocked = !canClose
    ? "Only an Owner, Admin or Treasurer can post the closing entry."
    : overview.range.end >= todayDateOnly()
      ? "Post the closing entry after the fiscal year ends."
    : overview.lockedThroughYearEnd
      ? `The books are locked through ${formatDate(overview.closeDate ?? overview.range.end)}. Move the lock back in Books settings to close this year.`
      : !unrestrictedId
        ? "Add a net assets (equity) account to the chart of accounts first."
        : !preview || preview.lines.length === 0
          ? "There is no income or expense in this year to close."
          : null;

  const post = async () => {
    if (!preview) return;
    const ok = await confirm({
      title: `Close ${overview.fiscalYear}?`,
      message: `Posts one entry dated ${formatDate(overview.range.end)} that moves a ${preview.netIncomeCents >= 0 ? "surplus" : "deficit"} of ${(Math.abs(preview.netIncomeCents) / 100).toLocaleString("en-CA", { style: "currency", currency: "CAD" })} into net assets. Reports still show the year's income and expenses. You can reverse it later.`,
      confirmLabel: "Post closing entry",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await postClosing({
        societyId: societyId as Id<"societies">,
        fiscalYear: overview.fiscalYear,
        ...(unrestrictedId ? { unrestrictedEquityAccountId: unrestrictedId as Id<"financialAccounts"> } : {}),
        ...(restrictedId ? { restrictedEquityAccountId: restrictedId as Id<"financialAccounts"> } : {}),
      });
      toast.success(`Closing entry posted for ${overview.fiscalYear}`);
    } catch (error) {
      toast.error("Closing entry not posted", booksErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const reverse = async () => {
    if (!overview.closing) return;
    const reason = await prompt({
      title: `Reverse the ${overview.fiscalYear} closing entry?`,
      message: "A reversing entry on the same date undoes it. Do this before posting a late adjustment, then close the year again.",
      placeholder: "Why the year is being reopened",
      confirmLabel: "Reverse closing entry",
      required: true,
    });
    if (reason === null || !reason.trim()) return;
    setBusy(true);
    try {
      await reverseClosing({ id: overview.closing._id as Id<"yearEndCloses">, reason: reason.trim() });
      toast.success("Closing entry reversed");
    } catch (error) {
      toast.error("Closing entry not reversed", booksErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const funds = overview.closing?.byFund ?? preview?.byFund ?? [];

  return (
    <div className="year-end-close__grid">
      <section className="card" aria-labelledby="close-status-title">
        <div className="card__head"><h2 className="card__title" id="close-status-title">Before you close</h2></div>
        <div className="card__body">
          <ul className="year-end-close__checklist">
            <li>
              {overview.periods.length === 0 ? (
                <><Badge tone="neutral">No fiscal periods</Badge> <span>Periods are optional. <Link to="/app/financials/accounting">Add them on the workbench</Link> to close months as you go.</span></>
              ) : overview.allPeriodsClosed ? (
                <><Badge tone="success">Periods closed</Badge> <span>All {overview.periods.length} periods in the year are closed.</span></>
              ) : (
                <><Badge tone="warn">{openPeriods.length} open</Badge> <span>{openPeriods.map((period) => period.label).join(", ")} still open. <Link to="/app/financials/accounting#fiscal-periods">{openPeriods.length === 1 ? "Close it" : "Close them"} on the workbench</Link>.</span></>
              )}
            </li>
            <li>
              {overview.adjustments.proposed + overview.adjustments.approved > 0 ? (
                <><Badge tone="warn">Adjustments waiting</Badge> <span>{overview.adjustments.proposed} to approve and {overview.adjustments.approved} to post.</span></>
              ) : (
                <><Badge tone="success">No adjustments waiting</Badge> <span>{overview.adjustments.posted} posted so far.</span></>
              )}
            </li>
            <li>
              {overview.trialBalanceTotals.debitCents === overview.trialBalanceTotals.creditCents ? (
                <><Badge tone="success">Trial balance balances</Badge> <span>{overview.trialBalanceTotals.accounts} accounts with a balance.</span></>
              ) : (
                <><Badge tone="danger">Trial balance is off</Badge> <span>Debits and credits differ. Check the year's entries before closing.</span></>
              )}
            </li>
            <li>
              {overview.trialBalanceTotals.unmappedGifi > 0 ? (
                <><Badge tone="warn">{overview.trialBalanceTotals.unmappedGifi} without a GIFI code</Badge> <span>Set them on the Tax worksheets tab.</span></>
              ) : (
                <><Badge tone="success">GIFI codes set</Badge> <span>Every account with a balance has a code.</span></>
              )}
            </li>
            <li>
              {overview.lockedThroughYearEnd ? (
                <><Badge tone="info">Books locked</Badge> <span>Locked through {formatDate(overview.closeDate ?? "")}.</span></>
              ) : (
                <><Badge tone="neutral">Not locked yet</Badge> <span>After closing, <Link to="/app/financials/books-settings">lock the books</Link> through {formatDate(overview.range.end)}.</span></>
              )}
            </li>
          </ul>
        </div>
      </section>

      <section className="card" aria-labelledby="closing-entry-title">
        <div className="card__head">
          <h2 className="card__title" id="closing-entry-title">Closing entry</h2>
          {overview.closing && <Badge tone="success">Posted {formatDateTime(overview.closing.postedAtISO)}</Badge>}
        </div>
        <div className="card__body">
          {preview && !overview.closing && (
            <dl className="year-end-close__totals">
              <div><dt>Revenue</dt><dd><Money cents={preview.revenueCents} /></dd></div>
              <div><dt>Expenses</dt><dd><Money cents={preview.expenseCents} /></dd></div>
              <div><dt>{preview.netIncomeCents >= 0 ? "Surplus" : "Deficit"}</dt><dd><Money cents={preview.netIncomeCents} /></dd></div>
            </dl>
          )}
          {overview.closing && (
            <dl className="year-end-close__totals">
              <div><dt>{overview.closing.netIncomeCents >= 0 ? "Surplus closed" : "Deficit closed"}</dt><dd><Money cents={overview.closing.netIncomeCents} /></dd></div>
            </dl>
          )}

          {funds.length > 0 && (
            <div className="table-wrap year-end-close__table" role="region" aria-label="Surplus or deficit by fund" tabIndex={0}>
              <table className="table table--report">
                <thead><tr><th scope="col">Fund</th><th scope="col">Goes to</th><th scope="col" className="num">Surplus or deficit</th></tr></thead>
                <tbody>
                  {funds.map((fund) => (
                    <tr key={fund.fundRestrictionId ?? "unrestricted"}>
                      <td>{fund.label}</td>
                      <td>{fund.equityAccountLabel}</td>
                      <td className="num"><Money cents={fund.netCents} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {!overview.closing && overview.equity.choices.length > 0 && (
            <div className="year-end-close__equity">
              <Field label="Unrestricted surplus goes to">
                <Select value={unrestrictedId} onChange={setUnrestricted} options={overview.equity.choices.map((choice) => ({ value: choice._id, label: choice.label }))} placeholder="Choose an account" disabled={!canClose} />
              </Field>
              <Field label="Restricted funds go to">
                <Select value={restrictedId} onChange={setRestricted} options={overview.equity.choices.map((choice) => ({ value: choice._id, label: choice.label }))} placeholder="Same as unrestricted" disabled={!canClose} />
              </Field>
            </div>
          )}

          {preview && preview.lines.length > 0 && !overview.closing && (
            <details className="year-end-close__lines">
              <summary>Lines in the closing entry ({preview.lines.length})</summary>
              <div className="table-wrap year-end-close__table" role="region" aria-label="Closing entry lines" tabIndex={0}>
                <table className="table table--report">
                  <thead><tr><th scope="col">Account</th><th scope="col">Fund</th><th scope="col" className="num">Debit</th><th scope="col" className="num">Credit</th></tr></thead>
                  <tbody>
                    {preview.lines.map((line, index) => (
                      <tr key={`${line.accountId}-${line.fundRestrictionId ?? ""}-${index}`}>
                        <td>{line.accountLabel}</td>
                        <td>{line.fundLabel ?? "Unrestricted"}</td>
                        <td className="num">{line.side === "debit" ? <Money cents={line.amountCents} /> : null}</td>
                        <td className="num">{line.side === "credit" ? <Money cents={line.amountCents} /> : null}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}

          {overview.reversedCloses.length > 0 && (
            <p className="muted">Reversed before: {overview.reversedCloses.map((row) => `${row.reversedAtISO ? formatDate(row.reversedAtISO.slice(0, 10)) : ""}${row.reason ? ` (${row.reason})` : ""}`).join("; ")}</p>
          )}

          <div className="year-end-close__actions">
            {blocked && !overview.closing && <p className="year-end-close__blocked" role="status">{blocked}</p>}
            {overview.closing ? (
              canClose && (
                <button type="button" className="btn" disabled={busy || overview.lockedThroughYearEnd} title={overview.lockedThroughYearEnd ? "Move the books lock back first." : undefined} onClick={() => void reverse()}>
                  <Undo2 size={12} aria-hidden="true" /> Reverse closing entry
                </button>
              )
            ) : (
              <button type="button" className="btn btn--accent" disabled={busy || Boolean(blocked)} onClick={() => void post()}>
                {busy ? "Posting…" : "Post closing entry"}
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

/* ------------------------------------------------------------- adjustments */

type DraftLine = { key: number; accountId: string; side: "debit" | "credit"; amount: string; description: string; fundRestrictionId: string };
const SIDE_ITEMS: Array<{ id: "debit" | "credit"; label: string }> = [
  { id: "debit", label: "Debit" },
  { id: "credit", label: "Credit" },
];

function AdjustmentsSection({ societyId, fiscalYear, range }: { societyId: string; fiscalYear: string; range: { start: string; end: string } }) {
  const { canAdjust, canApprove } = useFinancePermissions();
  const rows = useQuery(api.yearEndClose.adjustments, { societyId: societyId as Id<"societies"> }) as Adjustment[] | undefined;
  const decide = useMutation(api.yearEndClose.decideAdjustment);
  const postAdjustment = useMutation(api.yearEndClose.postAdjustment);
  const withdraw = useMutation(api.yearEndClose.withdrawAdjustment);
  const prompt = usePrompt();
  const confirm = useConfirm();
  const toast = useToast();
  const [proposing, setProposing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const visible = (rows ?? []).filter((row) => showAll || (row.date >= range.start && row.date <= range.end));

  const run = async (id: string, label: string, action: () => Promise<unknown>) => {
    setBusyId(id);
    try {
      await action();
      toast.success(label);
    } catch (error) {
      toast.error("Not saved", booksErrorMessage(error));
    } finally {
      setBusyId(null);
    }
  };

  const approve = (row: Adjustment) => run(row._id, "Adjustment approved", () => decide({ id: row._id as Id<"adjustingEntries">, decision: "approve" }));
  const reject = async (row: Adjustment) => {
    const note = await prompt({ title: "Reject this adjustment?", message: "Say what needs to change, so whoever proposed it can fix it and propose it again.", placeholder: "Reason", confirmLabel: "Reject", required: true });
    if (note === null || !note.trim()) return;
    await run(row._id, "Adjustment rejected", () => decide({ id: row._id as Id<"adjustingEntries">, decision: "reject", note: note.trim() }));
  };
  const post = async (row: Adjustment) => {
    const ok = await confirm({ title: "Post this adjustment to the books?", message: `It is dated ${formatDate(row.date)}. If that period is closed, the change is listed under changes after close.`, confirmLabel: "Post adjustment" });
    if (!ok) return;
    await run(row._id, "Adjustment posted", () => postAdjustment({ id: row._id as Id<"adjustingEntries"> }));
  };
  const pull = (row: Adjustment) => run(row._id, "Adjustment withdrawn", () => withdraw({ id: row._id as Id<"adjustingEntries"> }));

  return (
    <section className="card" aria-labelledby="adjustments-title">
      <div className="card__head">
        <h2 className="card__title" id="adjustments-title">Adjusting entries</h2>
        <label className="year-end-close__toggle">
          <input type="checkbox" checked={showAll} onChange={(event) => setShowAll(event.target.checked)} /> Show every year
        </label>
        {canAdjust && (
          <button type="button" className="btn btn--accent" onClick={() => setProposing(true)}>
            <FilePlus2 size={12} aria-hidden="true" /> Propose adjustment
          </button>
        )}
      </div>
      <div className="card__body">
        <p className="muted">An adjustment reaches the books only after someone other than the person who proposed it approves it, and it is then posted.</p>
        {rows === undefined ? (
          <SkeletonRows rows={3} columns={3} />
        ) : visible.length === 0 ? (
          <p className="muted">No adjustments for {fiscalYear} yet.</p>
        ) : (
          <ul className="year-end-close__adjustments">
            {visible.map((row) => (
              <li key={row._id} className="year-end-close__adjustment">
                <div className="year-end-close__adjustment-head">
                  <strong className="year-end-close__adjustment-title">{row.memo}</strong>
                  <Badge tone={STATUS_TONE[row.status]}>{STATUS_LABEL[row.status]}</Badge>
                </div>
                <p className="year-end-close__adjustment-meta">
                  {formatDate(row.date)} · <Money cents={row.totalCents} /> · Proposed by {row.proposedByName} {formatDateTime(row.proposedAtISO)}
                  {row.decidedByName && <> · {row.status === "rejected" ? "Rejected" : "Approved"} by {row.decidedByName}</>}
                </p>
                <p className="year-end-close__adjustment-reason">Why: {row.reason}</p>
                {row.decisionNote && <p className="year-end-close__adjustment-reason">Note: {row.decisionNote}</p>}
                <div className="table-wrap year-end-close__table" role="region" aria-label={`Lines of ${row.memo}`} tabIndex={0}>
                  <table className="table table--report">
                    <thead><tr><th scope="col">Account</th><th scope="col">Fund</th><th scope="col" className="num">Debit</th><th scope="col" className="num">Credit</th></tr></thead>
                    <tbody>
                      {row.lines.map((line, index) => (
                        <tr key={`${line.accountId}-${index}`}>
                          <td>{line.accountLabel}{line.description && <span className="muted"> · {line.description}</span>}</td>
                          <td>{line.fundLabel ?? "Unrestricted"}</td>
                          <td className="num">{line.side === "debit" ? <Money cents={line.amountCents} /> : null}</td>
                          <td className="num">{line.side === "credit" ? <Money cents={line.amountCents} /> : null}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="year-end-close__actions">
                  {row.status === "proposed" && canApprove && !row.proposedByMe && (
                    <>
                      <button type="button" className="btn" disabled={busyId === row._id} onClick={() => void reject(row)}><X size={12} aria-hidden="true" /> Reject</button>
                      <button type="button" className="btn btn--accent" disabled={busyId === row._id} onClick={() => void approve(row)}><Check size={12} aria-hidden="true" /> Approve</button>
                    </>
                  )}
                  {row.status === "proposed" && canApprove && row.proposedByMe && <p className="year-end-close__blocked">Someone else has to approve your own adjustment.</p>}
                  {row.status === "approved" && canApprove && (
                    <button type="button" className="btn btn--accent" disabled={busyId === row._id} onClick={() => void post(row)}>Post to the books</button>
                  )}
                  {(row.status === "proposed" || row.status === "approved") && (row.proposedByMe || canApprove) && canAdjust && (
                    <button type="button" className="btn" disabled={busyId === row._id} onClick={() => void pull(row)}>Withdraw</button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      {proposing && <ProposeAdjustmentDrawer societyId={societyId} defaultDate={range.end} onClose={() => setProposing(false)} />}
    </section>
  );
}

function ProposeAdjustmentDrawer({ societyId, defaultDate, onClose }: { societyId: string; defaultDate: string; onClose: () => void }) {
  const accounts = useQuery(api.accounting.chartAccounts, { societyId: societyId as Id<"societies"> }) as Array<{ _id: string; code?: string; name: string; isActive?: boolean; archivedAtISO?: string }> | undefined;
  const funds = useQuery(api.accounting.fundRestrictions, { societyId: societyId as Id<"societies"> }) as Array<{ _id: string; name: string; status: string }> | undefined;
  const propose = useMutation(api.yearEndClose.proposeAdjustment);
  const toast = useToast();
  const [date, setDate] = useState(defaultDate);
  const [memo, setMemo] = useState("");
  const [reason, setReason] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([
    { key: 1, accountId: "", side: "debit", amount: "", description: "", fundRestrictionId: "" },
    { key: 2, accountId: "", side: "credit", amount: "", description: "", fundRestrictionId: "" },
  ]);
  const [saving, setSaving] = useState(false);
  const accountOptions = useMemo(
    // Archived chart accounts are not offered for a new adjustment (shared/accountPicker.ts).
    () => pickableAccounts(accounts ?? []).filter((account) => account.isActive !== false).map((account) => ({ value: account._id, label: `${account.code ? `${account.code} ` : ""}${account.name}` })),
    [accounts],
  );
  const fundOptions = useMemo(() => (funds ?? []).filter((fund) => fund.status !== "archived").map((fund) => ({ value: fund._id, label: fund.name })), [funds]);
  const cents = lines.map((line) => parseMoneyInput(line.amount) ?? 0);
  const debit = lines.reduce((sum, line, index) => sum + (line.side === "debit" ? cents[index] : 0), 0);
  const credit = lines.reduce((sum, line, index) => sum + (line.side === "credit" ? cents[index] : 0), 0);
  const ready = Boolean(date && memo.trim() && reason.trim().length >= 3 && lines.length >= 2 && lines.every((line, index) => line.accountId && cents[index] > 0) && debit === credit);

  const setLine = (key: number, patch: Partial<DraftLine>) => setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  const addLine = () => setLines((current) => [...current, { key: Math.max(0, ...current.map((line) => line.key)) + 1, accountId: "", side: debit > credit ? "credit" : "debit", amount: "", description: "", fundRestrictionId: "" }]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setSaving(true);
    try {
      await propose({
        societyId: societyId as Id<"societies">,
        date,
        memo: memo.trim(),
        reason: reason.trim(),
        lines: lines.map((line, index) => ({
          accountId: line.accountId as Id<"financialAccounts">,
          side: line.side,
          amountCents: cents[index],
          ...(line.description.trim() ? { description: line.description.trim() } : {}),
          ...(line.fundRestrictionId ? { fundRestrictionId: line.fundRestrictionId as Id<"fundRestrictions"> } : {}),
        })),
      });
      toast.success("Adjustment proposed", "It now waits for approval.");
      onClose();
    } catch (error) {
      toast.error("Adjustment not proposed", booksErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open
      size="wide"
      onClose={onClose}
      title="Propose an adjustment"
      footer={
        <>
          <span className="year-end-close__balance" role="status">
            {debit === credit ? "Debits equal credits" : `Off by ${((Math.abs(debit - credit)) / 100).toLocaleString("en-CA", { style: "currency", currency: "CAD" })}`}
          </span>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" form="propose-adjustment" className="btn btn--accent" disabled={!ready || saving}>{saving ? "Saving…" : "Propose"}</button>
        </>
      }
    >
      <form id="propose-adjustment" className="year-end-close__form" onSubmit={(event) => void submit(event)}>
        <Field label="Date">
          <DatePicker value={date} onChange={setDate} clearable={false} />
        </Field>
        <Field label="Description">
          <input className="input" value={memo} onChange={(event) => setMemo(event.target.value)} placeholder="For example: Accrue the audit fee" maxLength={300} />
        </Field>
        <Field label="Why it's needed" hint="The approver and the history see this.">
          <textarea className="input" rows={3} value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} />
        </Field>
        <fieldset className="year-end-close__draft-lines">
          <legend>Lines</legend>
          {lines.map((line, index) => (
            <div key={line.key} className="year-end-close__draft-line">
              <Field label={`Account, line ${index + 1}`}>
                <Select value={line.accountId} onChange={(value) => setLine(line.key, { accountId: value })} options={accountOptions} placeholder="Choose an account" searchable />
              </Field>
              <div className="year-end-close__draft-amount">
                <Segmented value={line.side} onChange={(value) => setLine(line.key, { side: value })} items={SIDE_ITEMS} aria-label={`Debit or credit, line ${index + 1}`} />
                <Field label={`Amount, line ${index + 1}`}>
                  <input className="input" inputMode="decimal" value={line.amount} onChange={(event) => setLine(line.key, { amount: event.target.value })} placeholder="0.00" />
                </Field>
              </div>
              {fundOptions.length > 0 && (
                <Field label={`Fund, line ${index + 1}`}>
                  <Select value={line.fundRestrictionId} onChange={(value) => setLine(line.key, { fundRestrictionId: value })} options={fundOptions} placeholder="Unrestricted" clearable />
                </Field>
              )}
              <Field label={`Note, line ${index + 1}`}>
                <input className="input" value={line.description} onChange={(event) => setLine(line.key, { description: event.target.value })} maxLength={300} />
              </Field>
              {lines.length > 2 && (
                <button type="button" className="btn btn--ghost year-end-close__remove" aria-label={`Remove line ${index + 1}`} onClick={() => setLines((current) => current.filter((item) => item.key !== line.key))}>
                  <Trash2 size={14} aria-hidden="true" /> Remove
                </button>
              )}
            </div>
          ))}
          <button type="button" className="btn" onClick={addLine}><Plus size={12} aria-hidden="true" /> Add line</button>
        </fieldset>
      </form>
    </Drawer>
  );
}

/* ---------------------------------------------------------- tax worksheets */

function WorksheetTable({ title, worksheet, codeLabel }: { title: string; worksheet: Worksheet; codeLabel: string }) {
  return (
    <section className="card" aria-label={title}>
      <div className="card__head"><h3 className="card__title">{title}</h3></div>
      <div className="card__body">
        {worksheet.lines.length === 0 ? (
          <p className="muted">Nothing maps to this form yet.</p>
        ) : (
          <div className="table-wrap year-end-close__table" role="region" aria-label={`${title} lines`} tabIndex={0}>
            <table className="table table--report">
              <thead><tr><th scope="col">{codeLabel}</th><th scope="col">Line</th><th scope="col" className="num">Amount</th><th scope="col">From accounts</th></tr></thead>
              <tbody>
                {worksheet.lines.map((line) => (
                  <tr key={line.code}>
                    <td>{line.code}</td>
                    <td>{line.label}</td>
                    <td className="num"><Money cents={line.amountCents} /></td>
                    <td className="year-end-close__accounts">{line.accounts.join(", ")}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                {worksheet.totals.map((total) => (
                  <tr key={total.code}>
                    <th scope="row">{total.code}</th>
                    <th scope="row">{total.label}</th>
                    <td className="num"><Money cents={total.amountCents} /></td>
                    <td />
                  </tr>
                ))}
              </tfoot>
            </table>
          </div>
        )}
        {worksheet.unmapped.length > 0 && <p className="year-end-close__blocked">Not on this form yet: {worksheet.unmapped.join(", ")}.</p>}
        {worksheet.notes.length > 0 && <ul className="year-end-close__notes">{worksheet.notes.map((note) => <li key={note}>{note}</li>)}</ul>}
      </div>
    </section>
  );
}

type Form = "gifi" | "t1044" | "t3010" | "codes";
const FORMS: Array<{ id: Form; label: string }> = [
  { id: "gifi", label: "GIFI (T2)" },
  { id: "t1044", label: "T1044" },
  { id: "t3010", label: "T3010" },
  { id: "codes", label: "Account codes" },
];

function WorksheetsSection({ societyId, fiscalYear }: { societyId: string; fiscalYear: string }) {
  const data = useQuery(api.yearEndClose.worksheets, { societyId: societyId as Id<"societies">, fiscalYear }) as Worksheets | undefined;
  const [form, setForm] = useState<Form>("gifi");
  if (!data) return <section className="card"><div className="card__body"><SkeletonRows rows={4} columns={3} /></div></section>;
  return (
    <div className="year-end-close__worksheets">
      <p className="muted">
        Pre-filled from the books for {formatDate(data.range.start)} to {formatDate(data.range.end)}, before the closing entry. Check every figure before filing, and copy them into the CRA form or tax software. <Link to="/app/filings/prefill">Filing pre-fill</Link> uses the same figures.
      </p>
      <Segmented value={form} onChange={setForm} items={FORMS} aria-label="Worksheet" />
      {form === "gifi" && (
        <>
          {!data.gifi.balanced && <Banner tone="warn">Schedule 100 doesn't balance: total assets differ from liabilities plus equity. Check the codes on equity and suspense accounts.</Banner>}
          <WorksheetTable title="Schedule 100: balance sheet" worksheet={data.gifi.schedule100} codeLabel="GIFI" />
          <WorksheetTable title="Schedule 125: income statement" worksheet={data.gifi.schedule125} codeLabel="GIFI" />
        </>
      )}
      {form === "t1044" && <WorksheetTable title="T1044 non-profit information return" worksheet={data.t1044} codeLabel="Line" />}
      {form === "t3010" && (
        data.t3010
          ? <WorksheetTable title="T3010 Schedule 6" worksheet={data.t3010} codeLabel="Line" />
          : <Banner tone="info">Add evidence of charity registration at the selected fiscal year-end to prepare the T3010 worksheet.</Banner>
      )}
      {form === "codes" && <AccountCodes accounts={data.accounts} />}
    </div>
  );
}

const GIFI_OPTIONS = GIFI_CODES.map((code) => ({ value: code.code, label: `${code.code} ${code.label}`, keywords: code.label }));
const T3010_OPTIONS = T3010_LINES.map((line) => ({ value: line.code, label: `${line.code} ${line.label}`, keywords: line.label }));

function AccountCodes({ accounts }: { accounts: CodedAccount[] }) {
  const { canManage } = useFinancePermissions();
  const setCodes = useMutation(api.yearEndClose.setCraCodes);
  const toast = useToast();
  const [editing, setEditing] = useState<CodedAccount | null>(null);
  const [gifi, setGifi] = useState("");
  const [t3010, setT3010] = useState("");
  const [saving, setSaving] = useState(false);
  const open = (account: CodedAccount) => {
    setEditing(account);
    setGifi(account.gifiSet ? account.gifiCode ?? "" : "");
    setT3010(account.t3010Set ? account.t3010Line ?? "" : "");
  };
  const save = async () => {
    if (!editing) return;
    setSaving(true);
    try {
      await setCodes({ accountId: editing._id as Id<"financialAccounts">, gifiCode: gifi || null, t3010Line: t3010 || null });
      toast.success("Codes saved");
      setEditing(null);
    } catch (error) {
      toast.error("Codes not saved", booksErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="card" aria-label="Account codes">
      <div className="card__body">
        <p className="muted">Codes in grey are suggestions from the account's type and name. Set a code to confirm it; the change shows in the account's history.</p>
        <ul className="year-end-close__codes">
          {accounts.map((account) => (
            <li key={account._id} className="year-end-close__code">
              <div className="year-end-close__code-name">
                <strong>{account.code ? `${account.code} ` : ""}{account.name}</strong>
                <span className="muted">{account.accountType}</span>
              </div>
              <div className="year-end-close__code-values">
                <span className={account.gifiSet ? undefined : "muted"}>GIFI {account.gifiCode ?? "none"}{account.gifiLabel ? ` · ${account.gifiLabel}` : ""}</span>
                <span className={account.t3010Set ? undefined : "muted"}>T3010 {account.t3010Line ?? "none"}{account.t3010Label ? ` · ${account.t3010Label}` : ""}</span>
              </div>
              {canManage && <button type="button" className="btn" onClick={() => open(account)} aria-label={`Edit codes for ${account.name}`}>Edit</button>}
            </li>
          ))}
        </ul>
      </div>
      {editing && (
        <Drawer
          open
          onClose={() => setEditing(null)}
          title={`Codes for ${editing.name}`}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setEditing(null)}>Cancel</button>
              <button type="button" className="btn btn--accent" disabled={saving} onClick={() => void save()}>{saving ? "Saving…" : "Save codes"}</button>
            </>
          }
        >
          <Field label="GIFI code" hint={editing.suggestedGifiCode ? `Suggested: ${editing.suggestedGifiCode}. Leave empty to use the suggestion.` : "Leave empty if none applies."}>
            <Select value={gifi} onChange={setGifi} options={GIFI_OPTIONS} placeholder="Use the suggestion" searchable clearable sheetTitle="GIFI code" />
          </Field>
          <Field label="T3010 line" hint="For registered charities (Schedule 6). Leave empty to use the suggestion.">
            <Select value={t3010} onChange={setT3010} options={T3010_OPTIONS} placeholder="Use the suggestion" searchable clearable sheetTitle="T3010 line" />
          </Field>
        </Drawer>
      )}
    </section>
  );
}

function RecentChangesSection({ societyId }: { societyId: Id<"societies"> }) {
  const rows = useQuery(api.ledgerChanges.recent, { societyId }) as LedgerChangeRow[] | undefined;
  return (
    <section className="card" aria-labelledby="recent-changes-title">
      <div className="card__head">
        <h2 className="card__title" id="recent-changes-title">Recent book changes</h2>
      </div>
      <div className="card__body">
        {rows === undefined ? (
          <SkeletonRows rows={3} columns={2} />
        ) : rows.length === 0 ? (
          <p className="muted">No changes recorded yet.</p>
        ) : (
          <ol className="ledger-history__list">
            {rows.map((change) => <LedgerChangeItem key={change._id} change={change} showRecord />)}
          </ol>
        )}
      </div>
    </section>
  );
}

/* ----------------------------------------------------- changes after close */

function ChangesSection({ societyId, range }: { societyId: string; range: { start: string; end: string } }) {
  const [scope, setScope] = useState<"year" | "all">("year");
  const report = useQuery(api.ledgerChanges.afterClose, { societyId: societyId as Id<"societies"> }) as { total: number; rows: LedgerChangeRow[] } | undefined;
  const rows = (report?.rows ?? []).filter((row) => scope === "all" || row.ledgerDates.some((date) => date >= range.start && date <= range.end));
  return (
    <section className="card" aria-labelledby="changes-title">
      <div className="card__head">
        <h2 className="card__title" id="changes-title">Changes after close</h2>
        <Segmented value={scope} onChange={setScope} items={[{ id: "year", label: "This year" }, { id: "all", label: "Every year" }]} aria-label="Which changes" />
      </div>
      <div className="card__body">
        <p className="muted">Every change to an entry dated in a period that was already closed, locked or reported, with who made it and why. Corrections should be reversing entries, not edits.</p>
        {report === undefined ? (
          <SkeletonRows rows={3} columns={2} />
        ) : rows.length === 0 ? (
          <p className="muted">No changes after close.</p>
        ) : (
          <ol className="ledger-history__list">
            {rows.map((change) => <LedgerChangeItem key={change._id} change={change} showRecord />)}
          </ol>
        )}
      </div>
    </section>
  );
}
