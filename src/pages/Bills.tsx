import type { PaperlessSelection } from "../features/paperless/pickerClient";
import { DocumentFileInput } from "@/features/paperless/PaperlessPickerContext";
import { useMemo, useRef, useState } from "react";
import { useQuery } from "convex/react";
import { Link, useSearchParams } from "react-router-dom";
import { AlertTriangle, Building2, CalendarClock, FileUp, Plus, ReceiptText, Trash2, Wallet, X } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../convex/_generated/dataModel";
import { ObjectRecordTable, RecordTableEmpty, RecordTablePhoneCard, saveAndAddShortcutSection } from "@/platform/record-engine";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { usePermissionedMutation } from "../hooks/usePermissionedMutation";
import { useSociety } from "../hooks/useSociety";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Tabs } from "../components/primitives";
import { StatStrip, StatTile } from "../components/StatTile";
import { Money } from "../components/Money";
import { useConfirm } from "../components/Modal";
import { useToast } from "../components/Toast";
import { formatDate, pluralize } from "../lib/format";
import { formatMoney } from "../lib/money";
import { billMatchesTab, isOutstandingStatus, type BillTab } from "../../shared/bills";
import { BillDrawer, type BillDrawerSource } from "../features/bills/BillDrawer";
import { BillDetailDrawer } from "../features/bills/BillDetailDrawer";
import { BillStatusPill } from "../features/bills/BillStatusPill";
import { ImportedBadge } from "../components/ImportedBadge";
import { BillsBulkBar } from "../features/bills/BillsBulkBar";
import { useCanUploadBill, useUploadBillDocument } from "../features/bills/BillDocumentDropZone";
import { useReceiptReading } from "../features/financials/receipts/useReceiptReading";
import { draftFromWorkspace } from "../features/bills/useBillReading";
import { errorMessage, type BillRecord, type BillRow, type BillsWorkspace } from "../features/bills/types";

/** The page's tabs: the shared status tabs plus Scheduled (approved bills with a planned payment date). */
const PAGE_TABS = ["drafts", "approval", "open", "scheduled", "overdue", "paid", "all"] as const;
type PageTab = (typeof PAGE_TABS)[number];

/** Quick filters the summary tiles apply on top of a tab. */
const FILTERS = ["outstanding", "due_soon"] as const;
type BillFilter = (typeof FILTERS)[number];

const FILTER_LABEL: Record<BillFilter, string> = {
  outstanding: "Outstanding",
  due_soon: "Due in the next 7 days",
};

const TAB_LABEL: Record<PageTab, string> = {
  drafts: "Drafts",
  approval: "Needs approval",
  open: "Open",
  scheduled: "Scheduled",
  overdue: "Overdue",
  paid: "Paid",
  all: "All",
};

const EMPTY: Record<PageTab, { title: string; description: string }> = {
  drafts: { title: "No drafts", description: "Bills you're still entering stay here until you send them for approval. Upload a bill to start one from its file." },
  approval: { title: "Nothing needs approval", description: "Bills sent for approval wait here until they have the approvals your rules require." },
  open: { title: "Nothing open", description: "Approved bills with a balance appear here until they're paid." },
  scheduled: { title: "No scheduled payments", description: "Approved bills with a planned payment date appear here. Plan a payment from a bill's panel." },
  overdue: { title: "Nothing overdue", description: "No approved bill is past its due date." },
  paid: { title: "No paid bills yet", description: "Bills move here once their balance is zero." },
  all: { title: "No bills yet", description: "Enter a bill from a vendor, or upload the PDF and check the details read from it, then send it for approval and record the payment." },
};

/** Beside an open panel the list keeps who, which bill, when it's due, how much and its status. */
const BILL_KEEP_COLUMNS = ["vendorName", "billNumber", "dueDate", "balanceCents", "status"] as const;
/** The footer totals what the shown bills come to and still owe. */
const BILL_SUM_COLUMNS = ["totalCents", "balanceCents"] as const;
const BILL_FORM_SHORTCUTS = [saveAndAddShortcutSection("bill")];

const ACCEPT = "image/*,application/pdf,.heic,.heif";
const MAX_BYTES = 25 * 1024 * 1024;

function matchesPageTab(bill: BillRow, tab: PageTab): boolean {
  if (tab === "scheduled") return Boolean(bill.scheduledDate) && isOutstandingStatus(bill.status);
  return billMatchesTab(bill.status, tab as BillTab);
}

function matchesFilter(bill: BillRow, filter: BillFilter | null): boolean {
  if (filter === "outstanding") return isOutstandingStatus(bill.status);
  if (filter === "due_soon") return bill.dueSoon;
  return true;
}

function toRecord(bill: BillRow): BillRecord {
  const accounts = [...new Set(bill.lines.map((line) => line.accountLabel).filter((label): label is string => Boolean(label)))];
  return {
    ...bill,
    accountSummary: accounts.length > 1 ? `${accounts[0]} +${accounts.length - 1}` : accounts[0] ?? "",
    approvalSummary: bill.status === "awaiting_approval" ? `${bill.approvals.length} of ${bill.requiredApprovals}` : bill.approvals.length ? `${bill.approvals.length} approved` : "",
    hasDocument: Boolean(bill.document),
  };
}

/**
 * Payables: what the organization owes. Summary tiles that filter the list
 * (outstanding, overdue, due in the next 7 days), tabs from drafts to paid
 * with Scheduled for planned payments, a bills register with search,
 * filters and bulk actions (approve, add to a payment batch, mark paid,
 * cancel, export), the bill editor with an "Upload bill" quick start that
 * reads the file, and the bill panel for approvals, payments and bank
 * matches.
 */
export function BillsPage() {
  const society = useSociety();
  const { canWrite } = useFinancePermissions();
  const workspace = useQuery(api.bills.workspace, society ? { societyId: society._id } : "skip") as BillsWorkspace | undefined;
  const remove = usePermissionedMutation(api.bills.remove, canWrite);
  const canUpload = useCanUploadBill();
  const uploadDocument = useUploadBillDocument(society?._id ?? "");
  const reader = useReceiptReading(society?._id ?? "");
  const confirm = useConfirm();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const rawTab = params.get("tab") as PageTab | null;
  const tab: PageTab = rawTab && PAGE_TABS.includes(rawTab) ? rawTab : "all";
  const rawFilter = params.get("filter") as BillFilter | null;
  const filter: BillFilter | null = rawFilter && FILTERS.includes(rawFilter) ? rawFilter : null;
  const openId = params.get("bill");
  const editId = params.get("edit");
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [source, setSource] = useState<BillDrawerSource | null>(null);

  const setParam = (changes: Record<string, string | null>, replace = true) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [key, value] of Object.entries(changes)) {
        if (value == null) next.delete(key);
        else next.set(key, value);
      }
      return next;
    }, { replace });
  };
  const setTab = (next: PageTab) => setParam({ tab: next === "all" ? null : next, filter: null });
  const showFilter = (next: BillFilter, nextTab: PageTab = "all") => setParam({ tab: nextTab === "all" ? null : nextTab, filter: next });

  const records = useMemo(
    () => (workspace ? workspace.bills.filter((bill) => matchesPageTab(bill, tab) && matchesFilter(bill, filter)).map(toRecord) : []),
    [workspace, tab, filter],
  );
  const counts = useMemo(
    () => Object.fromEntries(PAGE_TABS.map((id) => [id, workspace ? workspace.bills.filter((bill) => matchesPageTab(bill, id)).length : null])) as Record<PageTab, number | null>,
    [workspace],
  );

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const openBill = (id: string) => {
    const bill = workspace?.bills.find((row) => row._id === id);
    setSource(null);
    if (bill?.lifecycle === "draft") setParam({ edit: id, bill: null }, false);
    else setParam({ bill: id, edit: null }, false);
  };
  const closeAll = () => {
    setSource(null);
    setParam({ bill: null, edit: null });
  };
  const openRow = openId ? workspace?.bills.find((row) => row._id === openId) ?? null : null;
  const editRow = editId && editId !== "new" ? workspace?.bills.find((row) => row._id === editId) ?? null : null;

  // Upload, read the file here in the browser, then open the editor with what was read. Nothing is saved until the person saves.
  const startUpload = async (file: File | undefined, item?: PaperlessSelection) => {
    if ((!file && !item) || !workspace) return;
    if (file && file.size > MAX_BYTES) return toast.error("That file is too large", "Upload a scan or PDF under 25 MB.");
    setUploading(true);
    try {
      const linkedTitle = item?.title;
      const documentId = item
        ? await item.link({ category: "Bill", tags: ["bill", "accounts-payable", `paperless:${item.id}`], retentionYears: 7 })
        : (await uploadDocument(file!)).documentId;
      const reading = await (file ? reader.readFile(documentId, file) : reader.readLinked(documentId)).catch(() => null);
      setSource({
        documentId,
        documentTitle: file?.name ?? linkedTitle,
        draft: reading ? draftFromWorkspace(reading, workspace) : null,
      });
      toast.success(
        "Bill file saved to Documents",
        reading ? "Details were read from the file. Check each one, then save." : "Nothing could be read from this file. Fill in the details from it, then save.",
      );
      setParam({ edit: "new", bill: null }, false);
    } catch (error) {
      toast.error("Couldn't upload the bill", errorMessage(error));
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const deleteDraft = async (bill: BillRow) => {
    const ok = await confirm({ title: "Delete this draft?", message: <p>{bill.vendorName ?? "The draft"}{bill.billNumber ? ` ${bill.billNumber}` : ""} is removed. An attached file stays in Documents.</p>, confirmLabel: "Delete draft", tone: "danger" });
    if (!ok) return;
    try {
      await remove({ id: bill._id as Id<"bills"> });
      toast.success("Draft deleted");
    } catch (error) {
      toast.error("Couldn't delete the draft", errorMessage(error));
    }
  };

  const summary = workspace?.summary;
  const listLabel = filter ? FILTER_LABEL[filter] : TAB_LABEL[tab] === "All" ? "All bills" : TAB_LABEL[tab];
  return (
    <div className="page bills-page">
      <PageHeader
        title="Bills"
        icon={<ReceiptText size={16} />}
        iconColor="green"
        subtitle="Bills from vendors: approve them, track what's owed and record payments."
        info={
          <p>
            Enter each vendor bill (or upload the PDF and check the details read from it), send it for approval under your
            expense approval rules, then record payments as they leave the bank. Approving posts the bill to Accounts payable; a
            payment clears it and can be matched to the bank transaction. Societyer records payments; it doesn't send them.
          </p>
        }
        actions={
          <>
            <Link className="btn-action" to="/app/financials/payment-batches">Payment batches</Link>
            <Link className="btn-action" to="/app/bills/vendors">
              <Building2 size={12} aria-hidden="true" /> Vendors
            </Link>
            <DocumentFileInput onPaperlessLinks={async ([item]) => { await startUpload(undefined, item); }} ref={fileInput} type="file" accept={ACCEPT} hidden onChange={(event) => void startUpload(event.target.files?.[0])} />
            <button
              type="button"
              className="btn-action"
              disabled={!canWrite || !canUpload || !workspace || uploading}
              title={!canUpload ? "Uploading bills needs document edit access and file storage." : undefined}
              onClick={() => fileInput.current?.click()}
            >
              <FileUp size={12} aria-hidden="true" /> {uploading ? "Reading…" : "Upload bill"}
            </button>
            <button type="button" className="btn-action btn-action--primary" disabled={!canWrite || !workspace} onClick={() => { setSource(null); setParam({ edit: "new", bill: null }, false); }}>
              <Plus size={12} aria-hidden="true" /> Create bill
            </button>
          </>
        }
      />

      <StatStrip className="stat-grid--3 stat-strip--fit" ariaLabel="Payables summary">
        <StatTile
          label="Total outstanding"
          icon={<Wallet size={14} />}
          value={<Money variant="hero" cents={summary ? summary.outstandingCents : null} />}
          sub={summary ? `${pluralize(summary.outstandingCount, "approved bill")}${summary.awaitingCount ? ` · ${formatMoney(summary.awaitingCents, { trimWholeCents: true })} waiting for approval` : ""}` : undefined}
          onClick={() => showFilter("outstanding")}
          pressed={filter === "outstanding"}
          actionLabel="Show outstanding bills"
        />
        <StatTile
          label="Overdue"
          icon={<AlertTriangle size={14} />}
          value={<Money variant="hero" cents={summary ? summary.overdueCents : null} />}
          tone={summary?.overdueCount ? "danger" : "neutral"}
          sub={summary ? (summary.overdueCount ? `${pluralize(summary.overdueCount, "bill")} past due` : "Nothing past due") : undefined}
          subTone={summary?.overdueCount ? "danger" : undefined}
          onClick={() => setTab("overdue")}
          pressed={tab === "overdue" && !filter}
          actionLabel="Show overdue bills"
        />
        <StatTile
          label="Due in the next 7 days"
          icon={<CalendarClock size={14} />}
          value={<Money variant="hero" cents={summary ? summary.dueSoonCents : null} />}
          tone={summary?.dueSoonCount ? "warn" : "neutral"}
          sub={summary ? (summary.dueSoonCount ? pluralize(summary.dueSoonCount, "bill") : "Nothing due this week") : undefined}
          onClick={() => showFilter("due_soon")}
          pressed={filter === "due_soon"}
          actionLabel="Show bills due in the next 7 days"
        />
      </StatStrip>

      <Tabs<PageTab>
        value={tab}
        onChange={setTab}
        tabRoles
        ariaLabel="Bill views"
        items={PAGE_TABS.map((id) => ({ id, label: TAB_LABEL[id], count: counts[id] }))}
      />
      {filter && (
        <p className="bills-page__filter" role="status">
          Showing {FILTER_LABEL[filter].toLowerCase()} ({pluralize(records.length, "bill")})
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setParam({ filter: null })}>
            <X size={12} aria-hidden="true" /> Clear
          </button>
        </p>
      )}

      <ObjectRecordTable
        societyId={society._id}
        nameSingular="bill"
        tableId={`bills-${tab}${filter ? `-${filter}` : ""}`}
        label={listLabel}
        objectLabel="bill"
        icon={<ReceiptText size={14} />}
        records={records}
        loading={workspace === undefined}
        selectable={tab !== "drafts"}
        onRecordClick={(id) => openBill(id)}
        // Rows open the bill panel (a draft its editor) straight away; ↑/↓ in the panel steps through the rows.
        openRecordId={openRow && !editId ? openRow._id : null}
        keepColumns={BILL_KEEP_COLUMNS}
        sumColumns={BILL_SUM_COLUMNS}
        shortcuts={BILL_FORM_SHORTCUTS}
        renderCell={({ record, field }) => {
          const bill = record as BillRecord;
          if (field.name === "status") return <BillStatusPill status={bill.status} daysOverdue={bill.daysOverdue} />;
          if (field.name === "billNumber") return bill.billNumber ? <span className="num">{bill.billNumber}</span> : <span className="muted">—</span>;
          if (field.name === "vendorName") {
            if (!bill.vendorName) return <span className="muted">No vendor yet</span>;
            if (!bill.provider) return undefined;
            return <span className="bill-vendor-cell">{bill.vendorName} <ImportedBadge provider={bill.provider} posted={!bill.unpostedImport} iconOnly /></span>;
          }
          if (field.name === "balanceCents") return <Money cents={bill.balanceCents} currency={bill.currency} tone={bill.status === "overdue" ? "out" : "auto"} />;
          return undefined;
        }}
        renderPhoneCard={(record: BillRecord) => (
          <RecordTablePhoneCard
            title={
              <span className="bill-card__head">
                <span className="bill-card__vendor">{record.vendorName ?? "No vendor yet"}</span>
                <Money cents={isOutstandingStatus(record.status) ? record.balanceCents : record.totalCents} currency={record.currency} tone={record.status === "overdue" ? "out" : "auto"} />
                <BillStatusPill status={record.status} daysOverdue={record.daysOverdue} />
              </span>
            }
            recordName={`${record.vendorName ?? "Bill"} ${record.billNumber ?? ""}`.trim()}
            meta={[record.billNumber ?? "", record.dueDate ? `Due ${formatDate(record.dueDate)}` : "", record.scheduledDate && isOutstandingStatus(record.status) ? `Pay ${formatDate(record.scheduledDate)}` : ""]}
            onOpen={() => openBill(record._id)}
          />
        )}
        renderRowActions={(record: BillRecord) => (
          <span className="bill-row-actions">
            <button type="button" className="btn btn--ghost btn--sm" onClick={(event) => { event.stopPropagation(); openBill(record._id); }}>
              Review
            </button>
            {canWrite && record.lifecycle === "draft" && !record.submittedAtISO && (
              <button type="button" className="btn btn--ghost btn--sm btn--icon" aria-label={`Delete draft ${record.vendorName ?? ""} ${record.billNumber ?? ""}`.trim()} onClick={(event) => { event.stopPropagation(); void deleteDraft(record); }}>
                <Trash2 size={12} aria-hidden="true" />
              </button>
            )}
          </span>
        )}
        emptyState={
          <RecordTableEmpty
            title={filter ? `Nothing ${FILTER_LABEL[filter].toLowerCase()}` : EMPTY[tab].title}
            description={filter ? "No bill matches this filter. Clear it to see every bill in this tab." : EMPTY[tab].description}
            action={canWrite && !filter && (tab === "all" || tab === "drafts") ? <button className="btn btn--accent btn--sm" onClick={() => { setSource(null); setParam({ edit: "new" }, false); }}><Plus size={12} /> Create bill</button> : undefined}
          />
        }
      >
        {workspace && <BillsBulkBar societyId={society._id} workspace={workspace} canWrite={canWrite} exportName={`Bills - ${listLabel}`} />}
      </ObjectRecordTable>

      {workspace && (editId === "new" || editRow) && (
        <BillDrawer
          open
          onClose={closeAll}
          societyId={society._id}
          workspace={workspace}
          bill={editRow}
          canWrite={canWrite}
          source={editId === "new" ? source : null}
          onOpenBill={(id) => { setSource(null); setParam({ bill: id, edit: null }); }}
        />
      )}
      {workspace && openRow && !editId && (
        <BillDetailDrawer
          bill={openRow}
          workspace={workspace}
          societyId={society._id}
          canWrite={canWrite}
          onClose={closeAll}
          onEdit={() => setParam({ edit: openRow._id, bill: null })}
          onOpenBill={openBill}
        />
      )}
    </div>
  );
}
