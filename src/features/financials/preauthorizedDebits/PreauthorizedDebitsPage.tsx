import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "convex/react";
import { useSearchParams } from "react-router-dom";
import { Plus, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { api } from "@/lib/convexApi";
import { useSociety } from "@/hooks/useSociety";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { usePermissionedMutation } from "@/hooks/usePermissionedMutation";
import { FIELD_TYPES, RecordListTable, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import { Drawer, EmptyState } from "@/components/ui";
import { Tabs } from "@/components/primitives";
import { MoreActionsMenu } from "@/components/MoreActionsMenu";
import { Money } from "@/components/Money";
import { StatusPill } from "@/components/StatusPill";
import { useToast } from "@/components/Toast";
import { PageHeader, PageLoading, SeedPrompt } from "@/pages/_helpers";
import { formatDate, pluralize } from "@/lib/format";
import { StatusQuickFilter } from "../components/StatusQuickFilter";
import { AgreementForm } from "./AgreementForm";
import { AgreementPanel } from "./AgreementPanel";
import { DebitPanel } from "./DebitPanel";
import {
  AGREEMENT_STAGE_LABEL,
  AGREEMENT_STAGE_MEANING,
  DEBIT_STATUS_LABEL,
  DEBIT_STATUS_MEANING,
  agreementStage,
  errorText,
  type AgreementStage,
  type PadAgreement,
  type PadDebit,
  type PadWorkspace,
} from "./types";

type Section = "debits" | "agreements";
type DebitFilter = "flagged" | "covered" | "resolved";
const DEBIT_FILTER_LABEL: Record<DebitFilter, string> = { flagged: "Needs checking", covered: "Covered", resolved: "Resolved" };

const DEBIT_TABLE = staticRecordTable({
  id: "pad-debits",
  nameSingular: "padDebit",
  namePlural: "padDebits",
  labelSingular: "Debit",
  labelPlural: "Debits",
  labelIdentifierFieldName: "description",
  viewName: "Debits",
  sorts: [{ field: "date", direction: "desc" }],
  fields: [
    { name: "description", label: "Bank line", fieldType: FIELD_TYPES.TEXT, size: 260, config: { groupable: false }, keepWhenPanelOpen: true },
    { name: "date", label: "Date", fieldType: FIELD_TYPES.DATE, size: 120, keepWhenPanelOpen: true },
    { name: "vendorName", label: "Vendor", fieldType: FIELD_TYPES.TEXT, size: 180 },
    { name: "why", label: "Why", fieldType: FIELD_TYPES.TEXT, size: 260, config: { groupable: false } },
    { name: "amountCents", label: "Amount", fieldType: FIELD_TYPES.CURRENCY, size: 130, config: { isCents: true }, aggregate: "sum", keepWhenPanelOpen: true },
    { name: "disputeBy", label: "Dispute by", fieldType: FIELD_TYPES.DATE, size: 130 },
    { name: "statusLabel", label: "Status", fieldType: FIELD_TYPES.TEXT, size: 150, keepWhenPanelOpen: true },
  ],
});

const AGREEMENT_TABLE = staticRecordTable({
  id: "pad-agreements",
  nameSingular: "padAgreement",
  namePlural: "padAgreements",
  labelSingular: "Agreement",
  labelPlural: "Agreements",
  labelIdentifierFieldName: "vendorName",
  viewName: "All agreements",
  sorts: [{ field: "vendorName", direction: "asc" }],
  fields: [
    { name: "vendorName", label: "Vendor", fieldType: FIELD_TYPES.TEXT, size: 220, config: { groupable: false }, keepWhenPanelOpen: true },
    { name: "bankAccountName", label: "Debits", fieldType: FIELD_TYPES.TEXT, size: 160 },
    { name: "maxAmountCents", label: "Up to (per debit)", fieldType: FIELD_TYPES.CURRENCY, size: 150, config: { isCents: true }, keepWhenPanelOpen: true },
    { name: "frequencyLabel", label: "How often", fieldType: FIELD_TYPES.TEXT, size: 150 },
    { name: "startDate", label: "From", fieldType: FIELD_TYPES.DATE, size: 120 },
    { name: "endDate", label: "Until", fieldType: FIELD_TYPES.DATE, size: 120 },
    { name: "stageLabel", label: "Status", fieldType: FIELD_TYPES.TEXT, size: 170, keepWhenPanelOpen: true },
  ],
});

type DebitRecord = PadDebit & { why: string; disputeBy: string; statusLabel: string };
type AgreementRecord = PadAgreement & { stage: AgreementStage; stageLabel: string };

/**
 * Money out › Pre-authorized debits (opened from Vendors and "Needs you"):
 * the debits the watch flagged (over the agreed maximum, more often than
 * agreed, outside the agreement's dates, or a pre-authorized debit with no
 * agreement on file), with the 90-day dispute window, and each vendor's
 * agreement: its terms, the signed agreement, and its approval.
 */
export function PreauthorizedDebitsPage() {
  const society = useSociety();
  const { canWrite } = useFinancePermissions();
  const data = useQuery(api.padAgreements.workspace, society ? { societyId: society._id } : "skip") as PadWorkspace | undefined;
  const scan = usePermissionedMutation(api.padAgreements.scan, canWrite);
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const section: Section = params.get("tab") === "agreements" ? "agreements" : "debits";
  const filter = (["flagged", "covered", "resolved"].includes(params.get("status") ?? "") ? params.get("status") : "flagged") as DebitFilter;
  const openDebitId = params.get("debit");
  const openAgreementId = params.get("agreement");
  const newFor = params.get("new");
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const scanned = useRef(false);

  const setParam = (changes: Record<string, string | null>, replace = true) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    for (const [key, value] of Object.entries(changes)) {
      if (value == null) next.delete(key);
      else next.set(key, value);
    }
    return next;
  }, { replace });

  // Check recent debits once per visit, so lines that came in without an import are looked at too.
  useEffect(() => {
    if (!society || !canWrite || scanned.current) return;
    scanned.current = true;
    void scan({ societyId: society._id }).catch(() => undefined);
  }, [society, canWrite, scan]);
  useEffect(() => {
    if (newFor && data) setEditing("new");
  }, [newFor, data]);

  const debitRecords = useMemo<DebitRecord[]>(() => {
    const rows = filter === "flagged" ? data?.flagged : filter === "covered" ? data?.covered : data?.resolved;
    return (rows ?? []).map((row) => ({
      ...row,
      why: row.status === "resolved" && row.resolution ? row.resolution.label : row.status === "covered" ? row.agreementLabel ?? "Covered by its agreement" : row.reasonLabels.join("; "),
      disputeBy: row.disputeDeadline,
      statusLabel: DEBIT_STATUS_LABEL[row.status],
    }));
  }, [data, filter]);
  const agreementRecords = useMemo<AgreementRecord[]>(() => (data?.agreements ?? []).map((row) => {
    const stage = agreementStage(row, data?.today ?? "");
    return { ...row, stage, stageLabel: AGREEMENT_STAGE_LABEL[stage] };
  }), [data]);

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const openDebit = openDebitId ? [...(data?.flagged ?? []), ...(data?.covered ?? []), ...(data?.resolved ?? [])].find((row) => row._id === openDebitId) ?? null : null;
  const openAgreement = openAgreementId ? data?.agreements.find((row) => row._id === openAgreementId) ?? null : null;
  const editAgreement = editing && editing !== "new" ? data?.agreements.find((row) => row._id === editing) : undefined;
  const closing = (data?.flagged ?? []).filter((row) => row.disputeClosing).length;
  const awaiting = (data?.agreements ?? []).filter((row) => row.canApprove).length;

  const runScan = async () => {
    setBusy(true);
    try {
      const result = await scan({ societyId: society._id }) as { flagged: number };
      toast.success("Recent debits checked", result.flagged ? `${pluralize(result.flagged, "debit")} ${result.flagged === 1 ? "needs" : "need"} checking.` : "Nothing needs checking.");
    } catch (error) {
      toast.error("Couldn't check the debits", errorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page pad-page">
      <PageHeader
        title="Pre-authorized debits"
        icon={<ShieldAlert size={16} />}
        iconColor="orange"
        subtitle="Vendors allowed to take money from your bank account, and debits to check against what they agreed."
        info={
          <p>
            Record each pre-authorized debit agreement on its vendor: the account it draws on, the most it may take each time,
            how often, and the signed agreement. Recording one or raising its limit is approved like a payment. Withdrawals
            from those vendors are checked as they come in; one over the limit, more often than agreed, outside the
            agreement's dates, or a pre-authorized debit from someone with no agreement, is listed here. You generally have 90
            days from a debit to dispute an unauthorized one with your bank.
          </p>
        }
        actions={
          <>
            {canWrite && <MoreActionsMenu items={[{ id: "scan", label: "Check recent debits", icon: <RefreshCw size={14} />, disabled: busy, onSelect: () => void runScan() }]} />}
            {canWrite && <button type="button" className="btn-action btn-action--primary" disabled={!data} onClick={() => setEditing("new")}><Plus size={12} aria-hidden="true" /> New agreement</button>}
          </>
        }
      />
      {closing > 0 && section === "debits" && (
        <p className="notice notice--warn">{pluralize(closing, "flagged debit")} {closing === 1 ? "is" : "are"} close to the end of the 90-day window to dispute {closing === 1 ? "it" : "them"} with the bank.</p>
      )}
      {awaiting > 0 && section === "debits" && (
        <p className="notice notice--info">{pluralize(awaiting, "agreement")} {awaiting === 1 ? "is" : "are"} waiting for your approval. <button type="button" className="link-button" onClick={() => setParam({ tab: "agreements" })}>Show {awaiting === 1 ? "it" : "them"}</button></p>
      )}

      <div className="pad-page__tabs">
        <Tabs<Section>
          value={section}
          onChange={(next) => setParam({ tab: next === "debits" ? null : next, debit: null, agreement: null })}
          tabRoles
          ariaLabel="Pre-authorized debits"
          items={[
            { id: "debits", label: "Debits to check", count: data ? data.flagged.length : null },
            { id: "agreements", label: "Agreements", count: data ? data.agreements.length : null },
          ]}
        />
      </div>

      {section === "debits" ? (
        <RecordListTable<DebitRecord>
          table={DEBIT_TABLE}
          tableId={`pad-debits-${filter}`}
          label={DEBIT_FILTER_LABEL[filter]}
          icon={<ShieldAlert size={14} />}
          quickFilters={
            <StatusQuickFilter<DebitFilter>
              label="Debit status"
              value={filter}
              onChange={(next) => setParam({ status: next === "flagged" ? null : next })}
              items={(["flagged", "covered", "resolved"] as DebitFilter[]).map((id) => ({ id, label: DEBIT_FILTER_LABEL[id], count: data ? (id === "flagged" ? data.flagged.length : id === "covered" ? data.covered.length : data.resolved.length) : null }))}
            />
          }
          records={debitRecords}
          loading={data === undefined}
          onOpen={(record) => setParam({ debit: record._id }, false)}
          openRecordId={openDebit?._id ?? null}
          renderCell={({ record, field }) => {
            if (field.name === "amountCents") return <Money cents={record.amountCents} tone="out" />;
            if (field.name === "statusLabel") return <StatusPill meaning={DEBIT_STATUS_MEANING[record.status]}>{record.statusLabel}</StatusPill>;
            if (field.name === "disputeBy") return record.status === "flagged" ? <span className={record.disputeClosing ? "pad-closing" : undefined}>{record.disputeClosed ? "Window passed" : formatDate(record.disputeDeadline)}</span> : <span className="muted">—</span>;
            return undefined;
          }}
          renderPhoneCard={(record, { open, selecting }) => (
            <RecordTablePhoneCard
              title={
                <span className="bill-card__head">
                  <span className="bill-card__vendor">{record.vendorName ?? record.description}</span>
                  <Money cents={record.amountCents} tone="out" />
                  <StatusPill meaning={DEBIT_STATUS_MEANING[record.status]}>{record.statusLabel}</StatusPill>
                </span>
              }
              recordName={record.description}
              meta={[formatDate(record.date), record.status === "flagged" ? (record.disputeClosed ? "Dispute window passed" : `Dispute by ${formatDate(record.disputeDeadline)}`) : ""]}
              detail={[record.why]}
              onOpen={open}
              selecting={selecting}
            />
          )}
          emptyState={
            <EmptyState
              icon={<ShieldCheck size={20} />}
              title={filter === "flagged" ? "No debits to check" : filter === "covered" ? "No covered debits yet" : "Nothing resolved yet"}
              description={filter === "flagged" ? "Withdrawals over an agreement's limit, more often than agreed, outside its dates, or pre-authorized debits with no agreement on file show here." : filter === "covered" ? "Withdrawals that match a vendor's agreement show here once they come in." : "Debits cleared by an agreement, a confirmed one-off or a dispute stay here for the record."}
              action={canWrite && filter === "flagged" ? <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void runScan()}><RefreshCw size={12} aria-hidden="true" /> Check recent debits</button> : undefined}
            />
          }
        />
      ) : (
        <RecordListTable<AgreementRecord>
          table={AGREEMENT_TABLE}
          tableId="pad-agreements"
          label="Agreements"
          icon={<ShieldCheck size={14} />}
          records={agreementRecords}
          loading={data === undefined}
          onOpen={(record) => setParam({ agreement: record._id }, false)}
          openRecordId={openAgreement && !editing ? openAgreement._id : null}
          renderCell={({ record, field }) => {
            if (field.name === "maxAmountCents") return <Money cents={record.maxAmountCents} />;
            if (field.name === "stageLabel") return <StatusPill meaning={AGREEMENT_STAGE_MEANING[record.stage]}>{record.stageLabel}</StatusPill>;
            return undefined;
          }}
          renderPhoneCard={(record, { open, selecting }) => (
            <RecordTablePhoneCard
              title={
                <span className="bill-card__head">
                  <span className="bill-card__vendor">{record.vendorName}</span>
                  <Money cents={record.maxAmountCents} />
                  <StatusPill meaning={AGREEMENT_STAGE_MEANING[record.stage]}>{record.stageLabel}</StatusPill>
                </span>
              }
              recordName={`${record.vendorName} agreement`}
              meta={[record.frequencyLabel, record.bankAccountName]}
              detail={[`From ${formatDate(record.startDate)}${record.endDate ? ` until ${formatDate(record.endDate)}` : ""}`]}
              onOpen={open}
              selecting={selecting}
            />
          )}
          emptyState={
            <EmptyState
              icon={<ShieldCheck size={20} />}
              title="No agreements recorded"
              description="Record each vendor allowed to pull money from your account (a utility, insurer, payroll provider, landlord), with the most it may take and how often, so its debits can be checked."
              action={canWrite ? <button type="button" className="btn btn--sm btn--accent" onClick={() => setEditing("new")}><Plus size={12} aria-hidden="true" /> New agreement</button> : undefined}
            />
          }
        />
      )}

      {data && openDebit && section === "debits" && (
        <DebitPanel debit={openDebit} data={data} canWrite={canWrite} onClose={() => setParam({ debit: null })} onRecordAgreement={(vendorId) => setParam({ new: vendorId ?? "", debit: null })} />
      )}
      {data && openAgreement && section === "agreements" && !editing && (
        <AgreementPanel agreement={openAgreement} data={data} canWrite={canWrite} onClose={() => setParam({ agreement: null })} onEdit={() => setEditing(openAgreement._id)} />
      )}
      {data && editing && (
        <Drawer open onClose={() => { setEditing(null); setParam({ new: null }); }} title={editAgreement ? `Change ${editAgreement.vendorName}'s agreement` : "New pre-authorized debit agreement"} className="pad-form-drawer">
          <AgreementForm
            societyId={society._id}
            data={data}
            agreement={editAgreement}
            vendorId={newFor || undefined}
            onClose={() => { setEditing(null); setParam({ new: null }); }}
            onSaved={(id) => { setEditing(null); setParam({ new: null, tab: "agreements", agreement: id }, false); }}
          />
        </Drawer>
      )}
    </div>
  );
}
