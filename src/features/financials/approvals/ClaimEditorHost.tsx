import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { Receipt } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useCreateIntent } from "../../../hooks/useCreateIntent";
import { useConfirm } from "../../../components/Modal";
import { Money } from "../../../components/Money";
import { ReportTable, type ReportColumn, type ReportRow } from "../../../components/ReportTable";
import { useToast } from "../../../components/Toast";
import { centsToDollarInput } from "../../../lib/format";
import { useIsMobile } from "../../../lib/useIsMobile";
import type { OriginalExpense } from "../../../../shared/expenseCurrency";
import { reimbursementBalances, type ExpenseReportLine, type ReimbursementImportEntry } from "../../../../shared/reimbursements";
import { useDocumentPickerOptions } from "../components/useDocumentPickerOptions";
import { ClaimEditorDrawer, type ClaimEditorDraft } from "./ClaimEditorDrawer";
import { ReimbursementHistory } from "./ReimbursementHistory";
import type { QueueRow } from "./types";

export const EXPENSE_STATUSES = ["Draft", "Submitted", "Approved", "Paid", "Rejected", "Recalled"];
export const EXPENSE_CATEGORIES = ["Program", "Travel", "Meals", "Supplies", "Software", "Facility", "Professional services", "Other"];

/** A claim as `expenseReports.list` returns it: the fields the editor reads back. */
type ExpenseReportRow = {
  _id: string;
  claimantName?: string;
  claimantUserId?: string;
  title?: string;
  category?: string;
  amountCents?: number;
  currency?: string;
  originalExpense?: OriginalExpense;
  lines?: ExpenseReportLine[];
  incurredAtISO?: string;
  submittedAtISO?: string;
  status?: string;
  receiptDocumentId?: string;
  paymentReference?: string;
  notes?: string;
  claimType?: string;
  mileage?: { distanceKm: number; fromLocation?: string; toLocation?: string; tripDescription?: string } | null;
  spendBudgetId?: string;
  taxCode?: string;
  noItc?: boolean;
};

type UserChoice = { _id: string; displayName: string };

function newClaimDraft(today: string): ClaimEditorDraft {
  return {
    claimantName: "", claimantUserId: "", title: "", category: "Program", amountDollars: "", currency: "CAD",
    incurredAtISO: today, submittedAtISO: "", status: "Draft", receiptDocumentId: "", paymentReference: "", notes: "",
  };
}

function draftFromRow(row: ExpenseReportRow, today: string): ClaimEditorDraft {
  return {
    id: row._id,
    claimantName: row.claimantName ?? "",
    claimantUserId: row.claimantUserId ?? "",
    title: row.title ?? "",
    category: row.category ?? "Program",
    amountDollars: centsToDollarInput(row.originalExpense?.amountCents ?? row.amountCents),
    lines: row.lines?.map(({ amountCents, ...line }, index) => ({ ...line, key: `saved-${index}`, amountDollars: centsToDollarInput(amountCents) })),
    currency: row.originalExpense?.currency ?? row.currency ?? "CAD",
    conversion: row.originalExpense ? { currency: row.currency ?? "CAD", rate: row.originalExpense.rate } : undefined,
    incurredAtISO: row.incurredAtISO ?? today,
    submittedAtISO: row.submittedAtISO ?? "",
    status: row.status ?? "Draft",
    receiptDocumentId: row.receiptDocumentId ?? "",
    paymentReference: row.paymentReference ?? "",
    notes: row.notes ?? "",
    claimType: row.claimType === "mileage" ? "mileage" : "expense",
    distanceKm: row.mileage ? String(row.mileage.distanceKm) : "",
    fromLocation: row.mileage?.fromLocation ?? "",
    toLocation: row.mileage?.toLocation ?? "",
    tripDescription: row.mileage?.tripDescription ?? "",
    spendBudgetId: row.spendBudgetId ?? "",
    taxCode: row.taxCode ?? "",
    noItc: row.noItc ?? false,
  };
}

function draftFromHistory(entry: ReimbursementImportEntry, today: string): ClaimEditorDraft {
  const category = EXPENSE_CATEGORIES.find((value) => value.toLowerCase() === entry.category?.toLowerCase()) ?? "Other";
  const amountDollars = centsToDollarInput(Math.abs(entry.amountCents));
  return {
    ...newClaimDraft(today),
    historyEntryId: entry._id,
    claimantName: entry.claimantName,
    claimantUserId: entry.claimantUserId ?? "",
    title: entry.description,
    category,
    amountDollars,
    currency: entry.currency,
    incurredAtISO: entry.date,
    lines: [{ key: entry._id, description: entry.description, merchant: entry.merchant, category, incurredAtISO: entry.date, amountDollars, receiptDocumentId: entry.receiptDocumentId }],
  };
}

/**
 * Creating and editing expense claims on Claims and approvals (moved here
 * from the Treasurer's report): the claim editor with "Save and add another",
 * `?intent=new-claim` from Create and ⌘K, editing a claim from its row, and
 * deleting one after a confirmation. The people, claims and receipt lists
 * the editor needs load only while it is open.
 */
export function useClaimEditor(societyId: Id<"societies"> | undefined, canWrite: boolean, today: string) {
  const [draft, setDraft] = useState<ClaimEditorDraft | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const open = Boolean(draft || editId);
  const users = useQuery(api.users.list, societyId && open ? { societyId } : "skip") as UserChoice[] | undefined;
  const claims = useQuery(api.expenseReports.list, societyId && open ? { societyId } : "skip") as ExpenseReportRow[] | undefined;
  const remove = useMutation(api.expenseReports.remove);
  const confirm = useConfirm();
  const toast = useToast();
  const documents = useDocumentPickerOptions(societyId, Boolean(draft), {
    includeIds: [draft?.receiptDocumentId, ...(draft?.lines ?? []).map((line) => line.receiptDocumentId)],
  });
  useCreateIntent("new-claim", "financials:write", () => setDraft(newClaimDraft(today)), Boolean(societyId));

  // Editing waits for the claim's full record (lines, currency, tax) from the list.
  useEffect(() => {
    if (!editId || !claims) return;
    const row = claims.find((claim) => claim._id === editId);
    setEditId(null);
    if (row) setDraft(draftFromRow(row, today));
    else toast.info("That claim isn't available", "It may have been deleted.");
  }, [claims, editId, today, toast]);

  const deleteClaim = async (row: Pick<QueueRow, "_id" | "title" | "status">) => {
    const approved = await confirm({
      title: "Delete expense claim?",
      message: `"${row.title}" (${row.status}) will be permanently removed with its items and receipt links. Journal entries already posted for it are not removed.`,
      confirmLabel: "Delete claim",
      tone: "danger",
    });
    if (!approved) return false;
    try {
      await remove({ id: row._id as Id<"expenseReports"> });
      toast.success("Expense claim deleted");
      return true;
    } catch (error: unknown) {
      toast.error("Could not delete the claim", error instanceof Error ? error.message : undefined);
      return false;
    }
  };

  const element = societyId ? (
    <ClaimEditorDrawer
      draft={draft}
      onChange={setDraft}
      onClose={() => setDraft(null)}
      societyId={societyId}
      users={users}
      documents={documents}
      claims={claims}
      categories={EXPENSE_CATEGORIES}
      statuses={EXPENSE_STATUSES}
    />
  ) : null;

  return {
    canWrite,
    openNew: () => setDraft(newClaimDraft(today)),
    openFromHistory: (entry: ReimbursementImportEntry) => setDraft(draftFromHistory(entry, today)),
    openEdit: (id: string) => setEditId(id),
    deleteClaim,
    element,
  };
}

/**
 * Reimbursements by person (moved here from the Treasurer's report): for each
 * person and currency, what has been paid back and what is approved and still
 * owed, from the claims in the approvals queue; with the bank history import
 * and recurring reimbursements beside it.
 */
export function ReimbursementsPanel({ societyId, rows, canWrite, onStartClaim }: {
  societyId: Id<"societies">;
  rows: QueueRow[];
  canWrite: boolean;
  onStartClaim: (entry: ReimbursementImportEntry) => void;
}) {
  const isMobile = useIsMobile();
  const users = useQuery(api.users.list, canWrite ? { societyId } : "skip") as UserChoice[] | undefined;
  const balances = useMemo(() => reimbursementBalances(rows), [rows]);
  const currency = balances[0]?.currency ?? "CAD";
  const columns: ReportColumn[] = [
    { id: "owed", label: "Still owed", title: "Approved and not yet paid back", emphasis: true },
    ...(isMobile ? [] : [{ id: "paid", label: "Paid back", title: "Paid back so far" }]),
  ];
  const tableRows = useMemo<ReportRow[]>(() => {
    if (!balances.length) return [];
    const sameCurrency = balances.every((row) => row.currency === currency);
    return [
      ...balances.map((row): ReportRow => ({ id: row.key, kind: "row", label: row.name, note: sameCurrency ? undefined : row.currency, currency: row.currency, values: { owed: row.owedCents, paid: row.paidCents } })),
      ...(sameCurrency && balances.length > 1 ? [{ id: "total", kind: "total" as const, label: "Total", values: { owed: balances.reduce((sum, row) => sum + row.owedCents, 0), paid: balances.reduce((sum, row) => sum + row.paidCents, 0) } }] : []),
    ];
  }, [balances, currency]);
  const owed = balances.filter((row) => row.currency === currency).reduce((sum, row) => sum + row.owedCents, 0);
  return (
    <div className="card approvals-card reimbursements-panel">
      <div className="card__head">
        <div>
          <h2 className="card__title">Reimbursements by person</h2>
          <span className="card__subtitle">
            Approved claims not yet paid back, and what has been paid, for each person. {balances.length ? <>Still owed in total: <Money cents={owed} currency={currency} />.</> : null}
          </span>
        </div>
        <div className="reimbursements-panel__actions">
          <ReimbursementHistory societyId={societyId} users={users} claims={rows} canWrite={canWrite} onStartClaim={onStartClaim} />
          {canWrite && <Link className="btn btn--ghost btn--sm" to="/app/financials/recurring-schedules?new=reimbursement">Recurring reimbursement</Link>}
        </div>
      </div>
      <div className="card__body">
        <ReportTable
          ariaLabel="Reimbursements by person"
          labelHeader="Person"
          columns={columns}
          rows={tableRows}
          currency={currency}
          maxHeight="none"
          zeroAsDash
          empty={<span className="muted"><Receipt size={14} aria-hidden="true" /> Nobody has an approved or paid claim yet.</span>}
        />
      </div>
    </div>
  );
}
