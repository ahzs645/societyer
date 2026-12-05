import { useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { FileCheck2, Landmark, Mail, Plus, Send, Settings2, Users } from "lucide-react";
import { RemittancePromptHost } from "../remittance/RemittanceAdvice";
import { RemittanceDefaultSetting } from "../remittance/VendorRemittanceSetting";
import { api } from "@/lib/convexApi";
import { isLocalDataRuntime } from "@/lib/staticRuntime";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { useSociety } from "@/hooks/useSociety";
import { FIELD_TYPES, RecordListTable, RecordTablePhoneCard, staticRecordTable } from "@/platform/record-engine";
import { Badge, Drawer, EmptyState } from "@/components/ui";
import { MoreActionsMenu } from "@/components/MoreActionsMenu";
import { StatusQuickFilter } from "../components/StatusQuickFilter";
import { Money } from "@/components/Money";
import { PageHeader, PageLoading, SeedPrompt } from "@/pages/_helpers";
import { formatDate, pluralize } from "@/lib/format";
import { PAYMENT_BATCH_FORMAT_LABELS } from "../../../../shared/paymentFiles";
import { BatchEditor, BatchSettings, PayeeSetup, type Batch, type BatchWorkspace } from "./PaymentBatchForms";
import { PaymentBatchPanel, STAGE_LABEL, STAGE_MEANING, batchStage, type BatchStage } from "./PaymentBatchPanel";
import { StatusPill } from "@/components/StatusPill";

const TABS = ["all", "draft", "approval", "ready", "sent", "completed", "canceled"] as const;
type BatchTab = (typeof TABS)[number];

const TAB_LABEL: Record<BatchTab, string> = {
  all: "All",
  draft: "Drafts",
  approval: "Needs approval",
  ready: "Ready to send",
  sent: "Waiting for the bank",
  completed: "Paid",
  canceled: "Canceled",
};

const EMPTY: Record<BatchTab, { title: string; description: string }> = {
  all: { title: "No payment batches yet", description: "Pay several approved bills and reimbursements at once: by a bank file, or as a run of e-Transfers and cheques. Each batch is approved before it's sent." },
  draft: { title: "No drafts", description: "Batches you're still putting together stay here until you submit them for approval." },
  approval: { title: "Nothing needs approval", description: "Submitted batches wait here for the approvals your rules require." },
  ready: { title: "Nothing ready to send", description: "Approved batches wait here until you upload the bank file or send the e-Transfers and cheques." },
  sent: { title: "Nothing waiting for the bank", description: "Bank file batches wait here until the bank's debit is matched." },
  completed: { title: "No paid batches yet", description: "Batches move here once they're paid." },
  canceled: { title: "Nothing canceled", description: "Canceled batches stay here for the record." },
};

const BATCH_TABLE = staticRecordTable({
  id: "payment-batches",
  nameSingular: "paymentBatch",
  namePlural: "paymentBatches",
  labelSingular: "Payment batch",
  labelPlural: "Payment batches",
  labelIdentifierFieldName: "number",
  fields: [
    { name: "number", label: "Batch", fieldType: FIELD_TYPES.TEXT, size: 120, config: { groupable: false }, keepWhenPanelOpen: true },
    { name: "paymentDate", label: "Payment date", fieldType: FIELD_TYPES.DATE, size: 130, keepWhenPanelOpen: true },
    {
      name: "stage",
      label: "Status",
      fieldType: FIELD_TYPES.SELECT,
      size: 190,
      keepWhenPanelOpen: true,
      config: { options: (Object.keys(STAGE_LABEL) as BatchStage[]).map((stage) => ({ value: stage, label: STAGE_LABEL[stage], color: "gray" })) },
    },
    { name: "method", label: "Paid by", fieldType: FIELD_TYPES.TEXT, size: 220 },
    { name: "payees", label: "Payees", fieldType: FIELD_TYPES.TEXT, size: 240, config: { groupable: false } },
    { name: "itemCount", label: "Payments", fieldType: FIELD_TYPES.NUMBER, size: 100 },
    { name: "totalCents", label: "Total", fieldType: FIELD_TYPES.CURRENCY, size: 140, config: { isCents: true }, aggregate: "sum", keepWhenPanelOpen: true },
    { name: "approvalSummary", label: "Approvals", fieldType: FIELD_TYPES.TEXT, size: 110 },
    { name: "createdOn", label: "Created", fieldType: FIELD_TYPES.DATE, size: 120, isVisible: false },
  ],
});

type BatchRecord = {
  _id: string;
  number: string;
  paymentDate: string;
  stage: BatchStage;
  method: string;
  payees: string;
  itemCount: number;
  totalCents: number;
  /** The batch's currency, so the footer and selection totals never add currencies together. */
  currency?: string;
  approvalSummary: string;
  createdOn: string;
  batch: Batch;
};

function batchRecord(batch: Batch): BatchRecord {
  const names = [...new Set(batch.items.map((item) => item.payeeName))];
  return {
    _id: batch._id,
    number: batch.number,
    paymentDate: batch.paymentDate,
    stage: batchStage(batch),
    method: PAYMENT_BATCH_FORMAT_LABELS[batch.format] ?? batch.format,
    payees: names.length > 2 ? `${names.slice(0, 2).join(", ")} +${names.length - 2}` : names.join(", "),
    itemCount: batch.itemCount,
    totalCents: batch.totalCents,
    currency: batch.currency,
    approvalSummary: batch.status === "draft" || batch.status === "canceled" ? "" : `${batch.approvals.length} of ${batch.approvalsRequired}`,
    createdOn: batch.createdAtISO.slice(0, 10),
    batch,
  };
}

/**
 * Payment batches: approved bills and reimbursements paid together, by a
 * bank file (EFT) or as a run of e-Transfers and cheques. Tabs by stage, a
 * searchable, sortable list (cards on phones), and a side panel for one
 * batch with its payments, totals, approvals, bank file and history. Payees
 * and the bank file settings open in their own panels.
 */
export function PaymentBatchesPage() {
  const society = useSociety();
  const hosted = !isLocalDataRuntime();
  const { canManageIntegration, canWrite, canExport } = useFinancePermissions();
  const data = useQuery(api.paymentBatches.workspace, society ? { societyId: society._id } : "skip") as BatchWorkspace | undefined;
  const [params, setParams] = useSearchParams();
  const rawTab = params.get("tab") as BatchTab | null;
  const tab: BatchTab = rawTab && TABS.includes(rawTab) ? rawTab : "all";
  const openId = params.get("batch");
  const [editing, setEditing] = useState<string | null>(null);
  const [side, setSide] = useState<"payees" | "settings" | "remittance" | null>(null);
  const navigate = useNavigate();

  const setParam = (changes: Record<string, string | null>, replace = true) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    for (const [key, value] of Object.entries(changes)) {
      if (value == null) next.delete(key);
      else next.set(key, value);
    }
    return next;
  }, { replace });

  const records = useMemo(() => (data?.batches ?? []).map(batchRecord), [data]);
  const visible = useMemo(() => (tab === "all" ? records : records.filter((record) => record.stage === tab)), [records, tab]);
  const counts = useMemo(() => Object.fromEntries(TABS.map((id) => [id, data ? (id === "all" ? records.length : records.filter((record) => record.stage === id).length) : null])) as Record<BatchTab, number | null>, [records, data]);

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const openBatch = openId ? data?.batches.find((batch) => batch._id === openId) ?? null : null;
  const editBatch = editing && editing !== "new" ? data?.batches.find((batch) => batch._id === editing) : undefined;
  const canDownload = hosted && canManageIntegration && canExport;
  const awaitingMe = (data?.batches ?? []).filter((batch) => batch.canApprove).length;

  return (
    <div className="page payment-batches-page">
      <PageHeader
        title="Payment batches"
        icon={<Send size={16} />}
        iconColor="green"
        subtitle="Pay approved bills and reimbursements together, after approval."
        info={
          <p>
            A batch pays several approved bills and reimbursements at once. Pay by a bank file (CPA-005 or a spreadsheet) that
            you upload to your bank, or as a run of e-Transfers and cheques you send yourself. Every batch is approved under your
            approval rules before it's sent, and confirming it sent records each payment on its bill or claim.
          </p>
        }
        actions={
          <>
            <MoreActionsMenu
              items={[
                { id: "payees", label: "Payees", icon: <Users size={14} />, onSelect: () => setSide("payees") },
                { id: "cheques", label: "Cheque register", icon: <FileCheck2 size={14} />, onSelect: () => navigate("/app/financials/cheques") },
                { id: "remittance", label: "Remittance advice", icon: <Mail size={14} />, onSelect: () => setSide("remittance") },
                ...(hosted && canManageIntegration ? [{ id: "settings", label: "Bank file settings", icon: <Settings2 size={14} />, onSelect: () => setSide("settings") }] : []),
              ]}
            />
            {canWrite && <button type="button" className="btn-action btn-action--primary" disabled={!data} onClick={() => setEditing("new")}><Plus size={12} aria-hidden="true" /> New batch</button>}
          </>
        }
      />
      {awaitingMe > 0 && tab !== "approval" && (
        <p className="notice notice--info">{pluralize(awaitingMe, "batch")} {awaitingMe === 1 ? "is" : "are"} waiting for your approval. <button type="button" className="link-button" onClick={() => setParam({ tab: "approval" })}>Show {awaitingMe === 1 ? "it" : "them"}</button></p>
      )}

      <RecordListTable<BatchRecord>
        table={BATCH_TABLE}
        tableId={`payment-batches-${tab}`}
        label={tab === "all" ? "All batches" : TAB_LABEL[tab]}
        icon={<Landmark size={14} />}
        // The batch's stage is a choice inside the toolbar.
        quickFilters={
          <StatusQuickFilter<BatchTab>
            label="Batch stage"
            value={tab}
            onChange={(next) => setParam({ tab: next === "all" ? null : next })}
            items={TABS.map((id) => ({ id, label: TAB_LABEL[id], count: counts[id] }))}
          />
        }
        records={visible}
        loading={data === undefined}
        onOpen={(record) => setParam({ batch: record._id }, false)}
        openRecordId={openBatch && !editing ? openBatch._id : null}
        renderCell={({ record, field }) => {
          if (field.name === "stage") return <StatusPill meaning={STAGE_MEANING[record.stage]}>{STAGE_LABEL[record.stage]}</StatusPill>;
          if (field.name === "totalCents") return <Money cents={record.totalCents} currency={record.batch.currency} />;
          if (field.name === "number") return <span className="num">{record.number}{record.batch.returnedCount ? <span className="muted"> · {record.batch.returnedCount} returned</span> : null}</span>;
          return undefined;
        }}
        renderPhoneCard={(record, { open, selecting }) => (
          <RecordTablePhoneCard
            title={
              <span className="bill-card__head">
                <span className="bill-card__vendor">{record.number}</span>
                <Money cents={record.totalCents} currency={record.batch.currency} />
                <StatusPill meaning={STAGE_MEANING[record.stage]}>{STAGE_LABEL[record.stage]}</StatusPill>
              </span>
            }
            recordName={`Payment batch ${record.number}`}
            meta={[formatDate(record.paymentDate), pluralize(record.itemCount, "payment"), record.approvalSummary ? `${record.approvalSummary} approvals` : ""]}
            detail={[record.payees, record.method]}
            onOpen={open}
            selecting={selecting}
          />
        )}
        emptyState={
          <EmptyState
            icon={<Send size={20} />}
            title={EMPTY[tab].title}
            description={EMPTY[tab].description}
            action={canWrite && (tab === "all" || tab === "draft") ? <button type="button" className="btn btn--sm btn--accent" onClick={() => setEditing("new")}><Plus size={12} aria-hidden="true" /> New batch</button> : undefined}
          />
        }
      />

      {data && openBatch && !editing && (
        <PaymentBatchPanel
          batch={openBatch}
          data={data}
          canWrite={canWrite}
          canDownload={canDownload}
          onClose={() => setParam({ batch: null })}
          onEdit={() => setEditing(openBatch._id)}
        />
      )}
      {data && editing && (
        <Drawer open onClose={() => setEditing(null)} title={editBatch ? `Edit ${editBatch.number}` : "New payment batch"} size="wide" className="batch-editor">
          <BatchEditor key={editing} societyId={society._id} data={data} batch={editBatch} onClose={() => setEditing(null)} onSaved={(id) => setParam({ batch: id, tab: null })} />
        </Drawer>
      )}
      {data && side === "payees" && (
        <Drawer open onClose={() => setSide(null)} title="Payees" className="batch-side">
          <p className="muted">Who batches pay, linked to a vendor, a claimant or an employee. Bank file batches need each payee's bank details, kept encrypted.</p>
          <PayeeSetup societyId={society._id} data={data} canManage={hosted && canManageIntegration} />
        </Drawer>
      )}
      {side === "remittance" && (
        <Drawer open onClose={() => setSide(null)} title="Remittance advice" className="batch-side">
          <RemittanceDefaultSetting societyId={society._id} />
        </Drawer>
      )}
      <RemittancePromptHost />
      {data && side === "settings" && (
        <Drawer open onClose={() => setSide(null)} title="Bank file settings" className="batch-side">
          <BatchSettings societyId={society._id} data={data} />
        </Drawer>
      )}
    </div>
  );
}
