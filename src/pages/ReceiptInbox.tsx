import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery } from "convex/react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, Inbox, Mail, Wand2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { useSociety } from "../hooks/useSociety";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { useUrlTab } from "../hooks/useUrlTab";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { EmptyState } from "../components/ui";
import { Tabs } from "../components/primitives";
import { useConfirm } from "../components/Modal";
import { useToast } from "../components/Toast";
import { centsToDollarInput, pluralize } from "../lib/format";
import { receiptTaxNote } from "../../shared/receiptDrafts";
import { ClaimEditorDrawer, type ClaimEditorDraft } from "../features/financials/approvals/ClaimEditorDrawer";
import { AddBankTransactionDrawer } from "../features/financials/reconciliation/AddBankTransactionDrawer";
import { ReceiptBulkUpload } from "../features/financials/receipts/ReceiptBulkUpload";
import { ReceiptInboxItem } from "../features/financials/receipts/ReceiptInboxItem";
import { errorMessage } from "../features/financials/banking/types";
import type { InboxItem, InboxView, ReceiptCaptureSettings, ReceiptInboxData } from "../features/financials/receipts/types";
import { ReceiptCaptureDrawer } from "../features/financials/receipts/ReceiptCaptureDrawer";
import { FinancialsNav } from "../features/financials/components/FinancialsNav";
import { BillDrawer } from "../features/bills/BillDrawer";
import { draftFromWorkspace } from "../features/bills/useBillReading";
import type { BillsWorkspace } from "../features/bills/types";
import { isLocalDataRuntime } from "../lib/staticRuntime";

const INBOX_TABS = ["unmatched", "matched", "discarded"] as const;
type InboxTab = (typeof INBOX_TABS)[number];

const EMPTY: Record<InboxTab, { title: string; description: string }> = {
  unmatched: { title: "No receipts waiting", description: "Drop a receipt above, then link it to a reimbursement claim or a company payment." },
  matched: { title: "Nothing linked yet", description: "Receipts linked to transactions or reimbursement claims appear here." },
  discarded: { title: "Nothing discarded", description: "Receipts you discard stay in Documents and can be restored." },
};

const CLAIM_CATEGORIES = ["Program", "Travel", "Meals", "Supplies", "Software", "Facility", "Professional services", "Other"];

/** The suggested category when it is one of the claim categories, otherwise Other. */
function claimCategoryFor(item: InboxItem): string {
  const suggested = item.reading?.suggestion?.category?.trim().toLowerCase();
  return CLAIM_CATEGORIES.find((category) => category.toLowerCase() === suggested) ?? "Other";
}

function claimReceiptNote(item: InboxItem): string {
  const values = item.reading?.values;
  return [values?.invoiceNumber ? `Receipt number ${values.invoiceNumber}.` : "", receiptTaxNote(values, item.currency)].filter(Boolean).join(" ");
}

/**
 * Receipt inbox: upload receipts in bulk, correct each one's merchant, amount
 * and date, and attach it to the bank transaction it belongs to, one at a
 * time or every high-confidence match at once.
 */
function InboxLoading() {
  return <div className="card"><div className="card__body"><div className="record-table__loading">{Array.from({ length: 4 }).map((_, i) => <div key={i} className="record-table__loading-row" />)}</div></div></div>;
}

/** Linked or discarded receipts, newest first, a page at a time ("Show more" reads the next page). */
function InboxHistory({ societyId, view, renderItem }: { societyId: string; view: Exclude<InboxView, "unmatched">; renderItem: (item: InboxItem) => ReactNode }) {
  const [cursors, setCursors] = useState<Array<string | null>>([null]);
  useEffect(() => setCursors([null]), [view, societyId]);
  return (
    <ul className="receipt-inbox__list">
      {cursors.map((cursor, index) => (
        <InboxHistoryPage
          key={`${view}:${cursor ?? "first"}`}
          societyId={societyId}
          view={view}
          cursor={cursor}
          first={index === 0}
          last={index === cursors.length - 1}
          renderItem={renderItem}
          onMore={(next) => setCursors((current) => (current.includes(next) ? current : [...current, next]))}
        />
      ))}
    </ul>
  );
}

function InboxHistoryPage({ societyId, view, cursor, first, last, renderItem, onMore }: {
  societyId: string;
  view: Exclude<InboxView, "unmatched">;
  cursor: string | null;
  first: boolean;
  last: boolean;
  renderItem: (item: InboxItem) => ReactNode;
  onMore: (cursor: string) => void;
}) {
  const data = useQuery(api.receiptInbox.list, { societyId, view, cursor }) as ReceiptInboxData | undefined;
  if (data === undefined) return <li className="receipt-inbox__page-loading"><InboxLoading /></li>;
  if (first && data.rows.length === 0 && data.page.isDone) {
    return <li><div className="card"><div className="card__body"><EmptyState icon={<Inbox size={20} />} title={EMPTY[view].title} description={EMPTY[view].description} /></div></div></li>;
  }
  return (
    <>
      {data.rows.map(renderItem)}
      {last && !data.page.isDone && (
        <li className="receipt-inbox__more-row">
          <button type="button" className="btn-action" onClick={() => onMore(data.page.continueCursor)}>Show more</button>
        </li>
      )}
    </>
  );
}

export function ReceiptInboxPage() {
  const society = useSociety();
  const me = useCurrentUser();
  const { canWrite } = useFinancePermissions();
  // The receipts to match (with the tab count and the high-confidence count) are always read; linked and
  // discarded receipts are read a page at a time, only on their tab.
  const data = useQuery(api.receiptInbox.list, society ? { societyId: society._id, view: "unmatched" } : "skip") as ReceiptInboxData | undefined;
  const matchAll = useMutation(api.receiptInbox.matchAllHighConfidence);
  const setAllowedSenders = useMutation(api.receiptCapture.setAllowedSenders);
  const navigate = useNavigate();
  const captureSettings = useQuery(api.receiptCapture.settings, society ? { societyId: society._id } : "skip") as ReceiptCaptureSettings | undefined;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const confirm = useConfirm();
  const toast = useToast();
  const [tab, setTab] = useUrlTab<InboxTab>(INBOX_TABS, "unmatched");
  const [busy, setBusy] = useState(false);
  const [claim, setClaim] = useState<ClaimEditorDraft | null>(null);
  const [cardReceipt, setCardReceipt] = useState<InboxItem | null>(null);
  const [billFrom, setBillFrom] = useState<InboxItem | null>(null);
  const billsWorkspace = useQuery(api.bills.workspace, billFrom && society ? { societyId: society._id } : "skip") as BillsWorkspace | undefined;
  const users = useQuery(api.users.list, claim && society ? { societyId: society._id } : "skip");
  const claims = useQuery(api.expenseReports.list, claim && society ? { societyId: society._id } : "skip");

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const rows: InboxItem[] = data?.rows ?? [];
  const canTrustSenders = Boolean(captureSettings?.canManage) && !isLocalDataRuntime();

  const trustSender = async (email: string) => {
    const current = captureSettings?.allowedSenders ?? [];
    if (current.includes(email)) return;
    if (!current.length) {
      const ok = await confirm({
        title: `Trust ${email}?`,
        message: "This starts your trusted senders list. Once the list has a sender, email from anyone not on it is turned away instead of landing in the inbox. You can change the list under Email and reading.",
        confirmLabel: "Trust this sender",
      });
      if (!ok) return;
    }
    await setAllowedSenders({ societyId: society._id, senders: [...current, email] });
    toast.success(`${email} is now a trusted sender`);
  };

  // "Make a bill": an emailed document from someone not on the trusted list asks first whether to trust them for next time.
  const makeBill = async (item: InboxItem) => {
    if (item.sender && !item.sender.trusted && canTrustSenders) {
      const trust = await confirm({
        title: "Do you know this sender?",
        message: (
          <p>
            This bill came from {item.sender.email}, which isn't on your trusted senders list.
            {!item.sender.verified ? " The email couldn't be verified, so it may not be from who it claims to be." : ""} Trust this
            address for bills and receipts sent from now on? Either way, you check the bill before saving it.
          </p>
        ),
        confirmLabel: "Trust and continue",
        cancelLabel: "Not now",
        tone: item.sender.verified ? undefined : "warn",
      });
      if (trust) {
        try {
          await trustSender(item.sender.email);
        } catch (error: unknown) {
          toast.error("Could not trust the sender", errorMessage(error));
        }
      }
    }
    setBillFrom(item);
  };
  const highConfidence = data?.highConfidenceCount ?? 0;

  const runMatchAll = async () => {
    const ok = await confirm({
      title: `Match ${pluralize(highConfidence, "receipt")}?`,
      message: "Each receipt whose amount matches a transaction exactly, close to its date and well ahead of any other candidate is attached to it. You can unmatch any of them afterwards.",
      confirmLabel: "Match all",
    });
    if (!ok) return;
    setBusy(true);
    try {
      const result = await matchAll({ societyId: society._id });
      toast.success(`${pluralize(result.matched, "receipt")} attached`, result.remaining ? `${pluralize(result.remaining, "receipt")} still to match by hand.` : undefined);
    } catch (error: unknown) {
      toast.error("Could not match the receipts", errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const renderItem = (item: InboxItem) => (
    <ReceiptInboxItem key={item._id} item={item} societyId={society._id} canWrite={canWrite} aiReadingEnabled={Boolean(captureSettings?.aiReadingEnabled) && !society.demoMode && !isLocalDataRuntime()}
      canTrustSenders={canTrustSenders} onTrustSender={trustSender} onBill={() => void makeBill(item)} onCard={() => setCardReceipt(item)} onClaim={() => setClaim({
      claimantName: me?.displayName ?? "", claimantUserId: me?._id ?? "", title: item.merchant ? `${item.merchant} expense` : "", category: claimCategoryFor(item),
      amountDollars: centsToDollarInput(item.amountCents), currency: item.currency ?? "CAD", incurredAtISO: item.date ?? "",
      submittedAtISO: "", status: "Draft", receiptDocumentId: item.documentId, receiptInboxItemId: item._id, paymentReference: "", notes: claimReceiptNote(item),
    })} />
  );

  return (
    <div className="page receipt-inbox">
      <PageHeader
        title="Receipt inbox"
        icon={<Inbox size={16} />}
        iconColor="green"
        subtitle="Keep receipts with company payments or personal card reimbursements."
        info={
          <>
            <p>
              Receipts are saved to Documents. The vendor, date, taxes and total are read from PDFs, forwarded emails and
              Paperless, and marked Clear, Check or Guess; confirm or fix them. The inbox suggests transactions by amount
              (exact first, then close), how near the dates are, and how alike the merchant and payee names are, and a category
              from your rules and earlier payments to the same vendor.
            </p>
            <p>Receipts can also be forwarded to the workspace's private email address (see Email and reading).</p>
          </>
        }
        actions={
          <>
            <Link className="btn-action" to="/app/financials?tab=transactions"><ArrowLeft size={12} aria-hidden="true" /> Transactions</Link>
            <button type="button" className="btn-action" onClick={() => setSettingsOpen(true)}><Mail size={12} aria-hidden="true" /> Email and reading</button>
            <button type="button" className="btn-action btn-action--primary" disabled={!canWrite || busy || highConfidence === 0} onClick={() => void runMatchAll()}>
              <Wand2 size={12} aria-hidden="true" /> Match all high-confidence{highConfidence ? ` (${highConfidence})` : ""}
            </button>
          </>
        }
      />
      <FinancialsNav current="receipts" />

      <ReceiptBulkUpload societyId={society._id} canWrite={canWrite} />

      <Tabs<InboxTab>
        value={tab}
        onChange={setTab}
        tabRoles
        ariaLabel="Receipt inbox"
        items={[
          { id: "unmatched", label: "To match", count: data?.counts.unmatched ?? null },
          { id: "matched", label: "Linked" },
          { id: "discarded", label: "Discarded" },
        ]}
      />

      {tab !== "unmatched" ? (
        <InboxHistory societyId={society._id} view={tab} renderItem={renderItem} />
      ) : data === undefined ? (
        <InboxLoading />
      ) : rows.length === 0 ? (
        <div className="card"><div className="card__body"><EmptyState icon={<Inbox size={20} />} title={EMPTY[tab].title} description={EMPTY[tab].description} /></div></div>
      ) : (
        <>
          <ul className="receipt-inbox__list">{rows.map(renderItem)}</ul>
          {data.counts.unmatchedMore && (
            <p className="muted receipt-inbox__more">
              Showing the {rows.length.toLocaleString()} newest receipts to match. Match or discard some to see older ones.
            </p>
          )}
        </>
      )}
      {claim && <ClaimEditorDrawer draft={claim} onChange={setClaim} onClose={() => setClaim(null)} onSaved={() => setTab("matched")} societyId={society._id}
        users={users} claims={claims} documents={undefined} categories={CLAIM_CATEGORIES} statuses={["Draft", "Submitted"]} />}
      {settingsOpen && <ReceiptCaptureDrawer societyId={society._id} canWrite={canWrite} settings={captureSettings} demo={Boolean(society.demoMode)} onClose={() => setSettingsOpen(false)} />}
      {billFrom && billsWorkspace && (
        <BillDrawer
          open
          onClose={() => setBillFrom(null)}
          societyId={society._id}
          workspace={billsWorkspace}
          bill={null}
          canWrite={canWrite}
          source={{
            documentId: billFrom.documentId,
            documentTitle: billFrom.document?.title ?? billFrom.fileName,
            receiptInboxItemId: billFrom._id,
            draft: draftFromWorkspace(
              billFrom.reading && billFrom.reading.status !== "no_text"
                ? billFrom.reading
                : { values: { vendor: billFrom.merchant, totalCents: billFrom.amountCents, date: billFrom.date, currency: billFrom.currency }, suggestion: null, taxIncluded: false },
              billsWorkspace,
            ),
          }}
          onSaved={() => setTab("matched")}
          onOpenBill={(id) => { setBillFrom(null); navigate(`/app/bills?bill=${encodeURIComponent(id)}`); }}
        />
      )}
      {cardReceipt && <AddBankTransactionDrawer open expense receipt={cardReceipt} canWrite={canWrite} societyId={society._id} onClose={() => setCardReceipt(null)} onSaved={() => setTab("matched")} />}
    </div>
  );
}
