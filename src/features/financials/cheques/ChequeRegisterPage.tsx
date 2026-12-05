import { useEffect, useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { createPortal } from "react-dom";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArchiveRestore, Check, FileCheck2, Plus, Printer, Send } from "lucide-react";
import { api } from "@/lib/convexApi";
import { useSociety } from "@/hooks/useSociety";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { usePermissionedMutation } from "@/hooks/usePermissionedMutation";
import { FIELD_TYPES, RecordListTable, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import { Drawer, EmptyState } from "@/components/ui";
import { MoreActionsMenu } from "@/components/MoreActionsMenu";
import { Money } from "@/components/Money";
import { StatusPill } from "@/components/StatusPill";
import { useToast } from "@/components/Toast";
import { PageHeader, PageLoading, SeedPrompt } from "@/pages/_helpers";
import { formatDate, pluralize } from "@/lib/format";
import { CHEQUE_PAYS_LABEL, CHEQUE_STATUS_LABEL, gapLabel, type ChequeDisplayStatus } from "../../../../shared/cheques";
import { StatusQuickFilter } from "../components/StatusQuickFilter";
import { ChequePanel } from "./ChequePanel";
import { ChequeForm } from "./ChequeForm";
import { ChequePrint } from "./ChequePrint";
import { CHEQUE_STATUS_MEANING, errorText, type ChequeRegister, type ChequeRow } from "./types";

const FILTERS = ["all", "issued", "stale", "looks_cleared", "cleared", "void", "stopped"] as const;
type Filter = (typeof FILTERS)[number];
const FILTER_LABEL: Record<Filter, string> = {
  all: "All",
  issued: "Outstanding",
  stale: "Stale-dated",
  looks_cleared: "Looks cleared",
  cleared: "Cleared",
  void: "Void",
  stopped: "Stopped",
};
const EMPTY: Record<Filter, { title: string; description: string }> = {
  all: { title: "No cheques yet", description: "Every cheque written from your bank accounts is listed here: from a bill or claim paid by cheque, a payment run, or one you enter by hand. Record who signed it and see when it clears." },
  issued: { title: "No outstanding cheques", description: "Cheques written but not yet through the bank show here until their withdrawal clears them." },
  stale: { title: "Nothing stale-dated", description: "A cheque not cleared six months after its date is stale-dated: banks may refuse it. Void it and write a new one." },
  looks_cleared: { title: "Nothing to clear", description: "When a bank withdrawal carries a cheque's number and amount, it shows here to clear with one click." },
  cleared: { title: "No cleared cheques yet", description: "Cheques move here once their bank withdrawal is matched." },
  void: { title: "Nothing void", description: "Spoiled, lost and replaced cheques stay here, so their numbers are accounted for." },
  stopped: { title: "No stopped cheques", description: "Cheques you asked the bank to stop payment on stay here for the record." },
};

const CHEQUE_TABLE = staticRecordTable({
  id: "cheque-register",
  nameSingular: "cheque",
  namePlural: "cheques",
  labelSingular: "Cheque",
  labelPlural: "Cheques",
  labelIdentifierFieldName: "number",
  viewName: "All cheques",
  sorts: [{ field: "date", direction: "desc" }],
  fields: [
    { name: "number", label: "Cheque", fieldType: FIELD_TYPES.TEXT, size: 110, config: { groupable: false }, keepWhenPanelOpen: true },
    { name: "date", label: "Date", fieldType: FIELD_TYPES.DATE, size: 120, keepWhenPanelOpen: true },
    { name: "payeeName", label: "Payee", fieldType: FIELD_TYPES.TEXT, size: 200 },
    { name: "paysLabel", label: "Pays", fieldType: FIELD_TYPES.TEXT, size: 240, config: { groupable: false } },
    { name: "bankAccountName", label: "Bank account", fieldType: FIELD_TYPES.TEXT, size: 160 },
    { name: "amountCents", label: "Amount", fieldType: FIELD_TYPES.CURRENCY, size: 130, config: { isCents: true }, aggregate: "sum", keepWhenPanelOpen: true },
    {
      name: "displayStatus",
      label: "Status",
      fieldType: FIELD_TYPES.SELECT,
      size: 140,
      keepWhenPanelOpen: true,
      config: { options: (Object.keys(CHEQUE_STATUS_LABEL) as ChequeDisplayStatus[]).map((status) => ({ value: status, label: CHEQUE_STATUS_LABEL[status], color: "gray" })) },
    },
    { name: "signedBy", label: "Signed by", fieldType: FIELD_TYPES.TEXT, size: 200 },
    { name: "clearedDate", label: "Cleared", fieldType: FIELD_TYPES.DATE, size: 120 },
    { name: "paysKind", label: "Kind", fieldType: FIELD_TYPES.TEXT, size: 120, isVisible: false },
    { name: "memo", label: "Memo", fieldType: FIELD_TYPES.TEXT, size: 200, isVisible: false },
  ],
});

type ChequeRecord = ChequeRow & { signedBy: string; paysKind: string; looksCleared: boolean };

/**
 * Money out › Cheques: every cheque written from the organization's bank
 * accounts. Status as a choice in the toolbar (outstanding, stale-dated,
 * looks cleared, cleared, void, stopped), the next number and missing
 * numbers per account, withdrawals that look like a cheque clearing (one
 * click, or all at once), a record panel per cheque (signers, void and
 * reissue, stop, clear), Excel and CSV from the table, and a printable
 * register.
 */
export function ChequeRegisterPage() {
  const society = useSociety();
  const { canWrite } = useFinancePermissions();
  const data = useQuery(api.cheques.register, society ? { societyId: society._id } : "skip") as ChequeRegister | undefined;
  const [params, setParams] = useSearchParams();
  const rawFilter = params.get("status") as Filter | null;
  const filter: Filter = rawFilter && FILTERS.includes(rawFilter) ? rawFilter : "all";
  const openId = params.get("cheque");
  const [creating, setCreating] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [busy, setBusy] = useState(false);
  const clearMany = usePermissionedMutation(api.cheques.clearMany, canWrite);
  const backfill = usePermissionedMutation(api.cheques.backfill, canWrite);
  const toast = useToast();
  const navigate = useNavigate();

  const setParam = (changes: Record<string, string | null>, replace = true) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    for (const [key, value] of Object.entries(changes)) {
      if (value == null) next.delete(key);
      else next.set(key, value);
    }
    return next;
  }, { replace });

  const matches = useMemo(() => (data?.proposals ?? []).filter((row) => row.kind === "match"), [data]);
  const mismatches = useMemo(() => (data?.proposals ?? []).filter((row) => row.kind === "amount_differs"), [data]);
  const records = useMemo<ChequeRecord[]>(() => (data?.cheques ?? []).map((row) => ({
    ...row,
    signedBy: row.signers.map((signer) => signer.name).join(", "),
    paysKind: CHEQUE_PAYS_LABEL[row.pays] ?? "",
    looksCleared: matches.some((match) => match.chequeId === row._id),
  })), [data, matches]);
  const visible = useMemo(() => {
    if (filter === "all") return records;
    if (filter === "looks_cleared") return records.filter((row) => row.looksCleared);
    return records.filter((row) => row.displayStatus === filter);
  }, [records, filter]);
  const counts = useMemo(() => Object.fromEntries(FILTERS.map((id) => [id, data ? (id === "all" ? records.length : id === "looks_cleared" ? records.filter((row) => row.looksCleared).length : records.filter((row) => row.displayStatus === id).length) : null])) as Record<Filter, number | null>, [records, data]);

  useEffect(() => {
    if (!printing) return;
    const done = () => setPrinting(false);
    window.addEventListener("afterprint", done);
    const timer = window.setTimeout(() => window.print(), 50);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("afterprint", done);
    };
  }, [printing]);

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const openCheque = openId ? data?.cheques.find((row) => row._id === openId) ?? null : null;
  const staleCount = counts.stale ?? 0;
  const gapAccounts = (data?.accounts ?? []).filter((account) => account.gapTotal > 0);

  const clearAll = async (pairs: Array<{ chequeId: string; transactionId: string }>) => {
    if (!pairs.length) return;
    setBusy(true);
    try {
      const result = await clearMany({ societyId: society._id, pairs: pairs.slice(0, 50).map((row) => ({ chequeId: row.chequeId, financialTransactionId: row.transactionId })) }) as { cleared: number };
      toast.success(`${pluralize(result.cleared, "cheque")} cleared`, "Each withdrawal is reconciled against the payment already in the books.");
    } catch (error) {
      toast.error("Couldn't clear the cheques", errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const bringIn = async () => {
    setBusy(true);
    try {
      let result = await backfill({ societyId: society._id, restart: Boolean(data?.backfill?.doneAtISO) }) as { done: boolean; created: number };
      // The local runtimes have no scheduler: keep stepping here (hosted Convex continues on its own).
      for (let guard = 0; !result.done && guard < 200; guard += 1) result = await backfill({ societyId: society._id }) as { done: boolean; created: number };
      toast.success(result.created ? `${pluralize(result.created, "earlier cheque")} brought in` : "No earlier cheque payments to bring in", "Payments recorded with method cheque and a number before the register are listed now. Nothing in the books changed.");
    } catch (error) {
      toast.error("Couldn't bring in earlier cheques", errorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page cheque-register-page">
      <PageHeader
        title="Cheques"
        icon={<FileCheck2 size={16} />}
        iconColor="green"
        subtitle="Every cheque written from your bank accounts, who signed it, and whether it has cleared."
        info={
          <p>
            Cheques are added when a bill, claim or payment run is paid by cheque, or when you enter one by hand. When a bank
            withdrawal carries a cheque's number and amount, clear the cheque with one click: the withdrawal is reconciled
            against the payment already in the books. An outstanding cheque becomes stale-dated six months after its date.
            Void a spoiled or lost cheque instead of skipping its number, so the register has no unexplained gaps.
          </p>
        }
        actions={
          <>
            <MoreActionsMenu
              items={[
                { id: "print", label: "Print register", icon: <Printer size={14} />, disabled: !data, onSelect: () => setPrinting(true) },
                ...(canWrite ? [{ id: "bring-in", label: "Bring in earlier cheque payments", icon: <ArchiveRestore size={14} />, disabled: busy || !data, onSelect: () => void bringIn() }] : []),
                { id: "batches", label: "Payment batches", icon: <Send size={14} />, onSelect: () => navigate("/app/financials/payment-batches") },
              ]}
            />
            {canWrite && <button type="button" className="btn-action btn-action--primary" disabled={!data} onClick={() => setCreating(true)}><Plus size={12} aria-hidden="true" /> New cheque</button>}
          </>
        }
      />

      {matches.length > 0 && filter !== "looks_cleared" && (
        <p className="notice notice--info cheque-notice">
          <span>{matches.length === 1 ? "1 cheque looks cleared" : `${matches.length} cheques look cleared`}: a bank withdrawal carries its number and amount.</span>
          <span className="cheque-notice__actions">
            <button type="button" className="link-button" onClick={() => setParam({ status: "looks_cleared" })}>Review</button>
            {canWrite && <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void clearAll(matches)}><Check size={12} aria-hidden="true" /> Clear {matches.length === 1 ? "it" : "all"}</button>}
          </span>
        </p>
      )}
      {mismatches.length > 0 && (
        <p className="notice notice--warn cheque-notice">
          <span>{mismatches.length === 1 ? "A withdrawal carries" : `${mismatches.length} withdrawals carry`} an outstanding cheque's number for a different amount. They aren't matched: open {mismatches.length === 1 ? "the cheque" : "each cheque"} to compare.</span>
        </p>
      )}
      {staleCount > 0 && filter !== "stale" && (
        <p className="notice notice--warn cheque-notice">
          <span>{pluralize(staleCount, "cheque")} {staleCount === 1 ? "is" : "are"} stale-dated: not cleared six months after {staleCount === 1 ? "its" : "their"} date.</span>
          <button type="button" className="link-button" onClick={() => setParam({ status: "stale" })}>Show {staleCount === 1 ? "it" : "them"}</button>
        </p>
      )}
      {gapAccounts.length > 0 && (
        <details className="cheque-gaps">
          <summary>{gapAccounts.reduce((sum, account) => sum + account.gapTotal, 0) === 1 ? "1 cheque number is" : `${gapAccounts.reduce((sum, account) => sum + account.gapTotal, 0)} cheque numbers are`} missing from the register</summary>
          {gapAccounts.map((account) => (
            <p key={account._id} className="cheque-gaps__account">
              <strong>{account.name}:</strong> {account.gaps.map((gap) => gapLabel(gap, account.numberWidth)).join(", ")}
              {account.gapTotal > account.gaps.reduce((sum, gap) => sum + gap.count, 0) ? ", and more" : ""}
            </p>
          ))}
          <p className="muted cheque-gaps__hint">A missing number is what an auditor asks about. Enter each cheque written under it, or void a spoiled one.</p>
        </details>
      )}
      {data?.truncated && <p className="muted">Showing the newest 1,500 cheques.</p>}

      <RecordListTable<ChequeRecord>
        table={CHEQUE_TABLE}
        tableId={`cheque-register-${filter}`}
        label={filter === "all" ? "All cheques" : FILTER_LABEL[filter]}
        icon={<FileCheck2 size={14} />}
        quickFilters={
          <StatusQuickFilter<Filter>
            label="Cheque status"
            value={filter}
            onChange={(next) => setParam({ status: next === "all" ? null : next })}
            items={FILTERS.filter((id) => id === "all" || id === "issued" || id === "cleared" || (counts[id] ?? 0) > 0 || id === filter).map((id) => ({ id, label: FILTER_LABEL[id], count: counts[id] }))}
          />
        }
        records={visible}
        loading={data === undefined}
        onOpen={(record) => setParam({ cheque: record._id }, false)}
        openRecordId={openCheque && !creating ? openCheque._id : null}
        bulkActions={canWrite ? [{
          id: "clear",
          label: "Clear the matched ones",
          icon: <Check size={14} />,
          onRun: (ids: string[]) => void clearAll(matches.filter((match) => ids.includes(match.chequeId))),
        }] : undefined}
        bulkSummary={(rows) => <Money cents={rows.reduce((sum, row) => sum + row.amountCents, 0)} />}
        renderCell={({ record, field }) => {
          if (field.name === "displayStatus") return <StatusPill meaning={CHEQUE_STATUS_MEANING[record.displayStatus]}>{record.statusLabel}</StatusPill>;
          if (field.name === "amountCents") return <Money cents={record.amountCents} currency={record.currency} />;
          if (field.name === "number") return <span className="num">{record.number}{record.looksCleared ? <span className="cheque-flag"> · looks cleared</span> : null}</span>;
          return undefined;
        }}
        renderPhoneCard={(record, { open, selecting }) => (
          <RecordTablePhoneCard
            title={
              <span className="bill-card__head">
                <span className="bill-card__vendor">{record.number} · {record.payeeName}</span>
                <Money cents={record.amountCents} currency={record.currency} />
                <StatusPill meaning={CHEQUE_STATUS_MEANING[record.displayStatus]}>{record.statusLabel}</StatusPill>
              </span>
            }
            recordName={`Cheque ${record.number} to ${record.payeeName}`}
            meta={[formatDate(record.date), record.bankAccountName, record.looksCleared ? "Looks cleared" : ""]}
            detail={[record.paysLabel, record.signedBy ? `Signed by ${record.signedBy}` : ""]}
            onOpen={open}
            selecting={selecting}
          />
        )}
        emptyState={
          <EmptyState
            icon={<FileCheck2 size={20} />}
            title={EMPTY[filter].title}
            description={EMPTY[filter].description}
            action={canWrite && filter === "all" ? <button type="button" className="btn btn--sm btn--accent" onClick={() => setCreating(true)}><Plus size={12} aria-hidden="true" /> New cheque</button> : undefined}
          />
        }
      />
      {data && data.cheques.length === 0 && canWrite && !data.backfill?.doneAtISO && (
        <p className="muted cheque-bring-in">
          Paid bills or claims by cheque before? <button type="button" className="link-button" disabled={busy} onClick={() => void bringIn()}>Bring in earlier cheque payments</button>
        </p>
      )}
      <p className="muted cheque-footnote">
        Pay several bills or claims at once by cheque from <Link to="/app/financials/payment-batches">Payment batches</Link> (a run of e-Transfers and cheques).
      </p>

      {data && openCheque && !creating && (
        <ChequePanel cheque={openCheque} data={data} societyId={society._id} canWrite={canWrite} onClose={() => setParam({ cheque: null })} onOpen={(id) => setParam({ cheque: id }, false)} />
      )}
      {data && creating && (
        <Drawer open onClose={() => setCreating(false)} title="New cheque" className="cheque-form-drawer">
          <ChequeForm societyId={society._id} data={data} onClose={() => setCreating(false)} onSaved={(id) => { setCreating(false); setParam({ cheque: id, status: null }, false); }} />
        </Drawer>
      )}
      {printing && data && typeof window !== "undefined" && createPortal(
        <div className="cheque-print" aria-hidden="true"><ChequePrint data={data} rows={visible} filterLabel={FILTER_LABEL[filter]} organizationName={society.name} /></div>,
        window.document.body,
      )}
    </div>
  );
}
