import { recordSaveShortcut } from "@/lib/dialogForm";
import { useDirtyCloseGuard } from "@/hooks/useDirtyCloseGuard";
import { accountChoiceLabel, pickableAccounts } from "../../../shared/accountPicker";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Send, Trash2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../convex/_generated/dataModel";
import { usePermissionedMutation } from "../../hooks/usePermissionedMutation";
import { Drawer, Field, InspectorNote } from "../../components/ui";
import { Select } from "../../components/Select";
import { DatePicker } from "../../components/DatePicker";
import { useConfirm } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { SaveAndAddButton, useSaveAndAddShortcut } from "../../components/SaveAndAddAnother";
import { formatDate } from "../../lib/format";
import {
  BILL_TERMS,
  BILL_TERMS_LABEL,
  billDuplicateReasonLabel,
  billDuplicateWarnings,
  billSubmitProblem,
  billTotalCents,
  dueDateForTerms,
  normalizeBillTerms,
  type BillTerms,
} from "../../../shared/bills";
import type { BillDraft } from "../../../shared/receiptDrafts";
import { centsToInput } from "../businessRegisters/formHelpers";
import { BillDocumentDropZone } from "./BillDocumentDropZone";
import { BillDocumentPane, useDocumentSha256 } from "./BillDocumentPane";
import { BillReadingNote } from "./BillReadingNote";
import { useBillReading } from "./useBillReading";
import { BillLinesEditor, hasBadAmount, lineCents, newLine, type LineDraft } from "./BillLinesEditor";
import { useFinanceTags } from "../financials/transactions/useFinanceTags";
import { VendorPicker, type PickerVendor } from "./VendorPicker";
import { errorMessage, type BillRow, type BillsWorkspace } from "./types";

type FormState = {
  vendorId: string;
  billNumber: string;
  billDate: string;
  terms: BillTerms;
  dueDate: string;
  notes: string;
  documentId: string;
  documentTitle: string;
  lines: LineDraft[];
};

/** Where a new bill starts from: a document (from the inbox or an upload) and what was read from it. */
export type BillDrawerSource = {
  documentId: string;
  documentTitle?: string;
  /** The receipt inbox item the bill is made from; it is linked to the bill on save. */
  receiptInboxItemId?: string;
  draft?: BillDraft | null;
  /** The file just uploaded, still in memory: previewed from here instead of fetched back. */
  file?: File;
};

function linesFromDraft(draft: BillDraft): LineDraft[] {
  return draft.lines.map((line) => ({
    ...newLine(line.accountId ?? ""),
    memo: line.memo ?? "",
    amount: centsToInput(line.amountCents),
    taxCode: line.taxCode ?? "",
    taxIncluded: line.taxIncluded !== false,
  }));
}

function initialForm(bill: BillRow | null, today: string, source: BillDrawerSource | null | undefined, vendors: ReadonlyArray<{ _id: string; defaultTerms?: string }>): FormState {
  if (!bill) {
    const draft = source?.draft;
    const billDate = draft?.billDate ?? today;
    const vendorTerms = draft?.vendorId ? vendors.find((vendor) => vendor._id === draft.vendorId)?.defaultTerms : undefined;
    const terms: BillTerms = draft?.terms ?? (vendorTerms ? normalizeBillTerms(vendorTerms) : "net_30");
    const lines = draft ? linesFromDraft(draft) : [];
    return {
      vendorId: draft?.vendorId ?? "",
      billNumber: draft?.billNumber ?? "",
      billDate,
      terms,
      dueDate: draft?.dueDate ?? dueDateForTerms(billDate, terms),
      notes: draft?.notes ?? "",
      documentId: source?.documentId ?? "",
      documentTitle: source?.documentTitle ?? "",
      lines: lines.length ? lines : [newLine()],
    };
  }
  return {
    vendorId: bill.vendorId ?? "",
    billNumber: bill.billNumber ?? "",
    billDate: bill.billDate,
    terms: normalizeBillTerms(bill.terms),
    dueDate: bill.dueDate,
    notes: bill.notes ?? "",
    documentId: bill.documentId ?? "",
    documentTitle: bill.document?.title ?? "",
    lines: bill.lines.length
      ? bill.lines.map((line) => ({ key: line.key, accountId: line.accountId ?? "", memo: line.memo ?? "", fundRestrictionId: line.fundRestrictionId ?? "", amount: centsToInput(line.amountCents), tagIds: line.tagIds ?? [], taxCode: line.taxCode ?? "", taxIncluded: line.taxIncluded !== false, noItc: line.noItc === true, spendBudgetId: line.spendBudgetId ?? "" }))
      : [newLine()],
  };
}

/**
 * Create or edit a bill: vendor (search or create), bill number, dates and
 * terms, lines with the account each cost goes to, notes and the bill file.
 * Save as a draft or send it for approval. A bill made from a document shows
 * the file beside the form (above it, folded, on phones) and what was read
 * from it as suggestions. Possible duplicates (the same file, the same
 * vendor and number, or the same vendor and amount within 14 days) are
 * flagged, and can be saved anyway with one confirmation.
 */
export function BillDrawer({
  open,
  onClose,
  societyId,
  workspace,
  bill,
  canWrite,
  onOpenBill,
  source,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  societyId: string;
  workspace: BillsWorkspace;
  /** null for a new bill. */
  bill: BillRow | null;
  canWrite: boolean;
  onOpenBill: (id: string) => void;
  /** A new bill made from a document. */
  source?: BillDrawerSource | null;
  /** After a save, with the bill's id. */
  onSaved?: (id: string) => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const save = usePermissionedMutation(api.bills.upsert, canWrite);
  const submit = usePermissionedMutation(api.bills.submit, canWrite);
  const remove = usePermissionedMutation(api.bills.remove, canWrite);
  const upsertVendor = usePermissionedMutation(api.bills.upsertVendor, canWrite);
  const tags = useFinanceTags(open ? societyId : undefined);
  const [form, setForm] = useState<FormState>(() => initialForm(bill, workspace.today, source, workspace.vendors));
  const [initial, setInitial] = useState(form);
  const [createdVendor, setCreatedVendor] = useState<PickerVendor | null>(null);
  const [busy, setBusy] = useState(false);
  const [creatingVendor, setCreatingVendor] = useState(false);
  const [tried, setTried] = useState(false);

  useEffect(() => {
    if (!open) return;
    const next = initialForm(bill, workspace.today, source, workspace.vendors);
    setInitial(next);
    setForm(next);
    setCreatedVendor(null);
    setTried(false);
    // Reset only when the drawer opens on another bill or document.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, bill?._id, source?.documentId]);

  // What the document says: the draft a new bill started from, or a reading of a draft's attached file.
  // Only receipts and bills have readings, and only finance editors read them.
  const readable = canWrite && !source?.draft && bill?.lifecycle === "draft" && Boolean(form.documentId) && form.documentId === bill.documentId && ["Receipt", "Bill"].includes(bill.document?.category ?? "");
  const readDraft = useBillReading(societyId, readable ? form.documentId : undefined, workspace);
  const draft = source?.draft ?? readDraft ?? null;
  const documentSha = useDocumentSha256(form.documentId || undefined);

  const vendors = useMemo<PickerVendor[]>(
    () => (createdVendor && !workspace.vendors.some((vendor) => vendor._id === createdVendor._id) ? [...workspace.vendors, createdVendor] : workspace.vendors),
    [workspace.vendors, createdVendor],
  );
  // Archived chart accounts only while a line of this bill still uses one (shared/accountPicker.ts).
  const accountOptions = pickableAccounts(workspace.accounts.expense, form.lines.map((line) => line.accountId)).map((account) => ({ value: account._id, label: accountChoiceLabel(account, account.label) }));
  const fundOptions = workspace.funds.map((fund) => ({ value: fund._id, label: fund.name }));
  const budgetOptions = workspace.spendBudgets
    .filter((budget) => !budget.archived || form.lines.some((line) => line.spendBudgetId === budget._id))
    .map((budget) => ({ value: budget._id, label: budget.archived ? `${budget.name} (archived)` : budget.name }));
  const dueDate = dueDateForTerms(form.billDate, form.terms, form.dueDate);
  const badAmount = hasBadAmount(form.lines);
  const payloadLines = form.lines
    .filter((line) => line.accountId || line.memo.trim() || lineCents(line) || line.tagIds.length)
    .map((line) => ({
      key: line.key,
      accountId: (line.accountId || undefined) as Id<"financialAccounts"> | undefined,
      amountCents: lineCents(line),
      memo: line.memo.trim() || undefined,
      fundRestrictionId: (line.fundRestrictionId || undefined) as Id<"fundRestrictions"> | undefined,
      tagIds: line.tagIds.length ? (line.tagIds as Id<"financeTags">[]) : undefined,
      taxCode: line.taxCode || undefined,
      taxIncluded: line.taxCode && !line.taxIncluded ? false : undefined,
      noItc: line.taxCode && line.noItc ? true : undefined,
      spendBudgetId: (line.spendBudgetId || undefined) as Id<"spendBudgets"> | undefined,
    }));
  const duplicates = billDuplicateWarnings(
    { _id: bill?._id, vendorId: form.vendorId || null, billNumber: form.billNumber, billDate: form.billDate, totalCents: billTotalCents(payloadLines), documentSha256: documentSha ?? bill?.documentSha256 },
    workspace.bills.map((row) => ({ ...row, lifecycle: row.lifecycle })),
  );
  const duplicate = duplicates[0];
  const submitProblem = billSubmitProblem({ vendorId: form.vendorId || null, billDate: form.billDate, dueDate, lines: payloadLines });
  const editable = !bill || bill.lifecycle === "draft" || bill.lifecycle === "awaiting_approval";
  const disabled = !canWrite || !editable || busy;
  const close = useDirtyCloseGuard(canWrite && editable && JSON.stringify(form) !== JSON.stringify(initial), onClose, "bill changes");
  const requestClose = () => { if (!busy) void close(); };

  const chooseVendor = (vendor: PickerVendor | null) => {
    setForm((current) => {
      const next = { ...current, vendorId: vendor?._id ?? "" };
      if (vendor?.defaultTerms && !bill && !draft?.read.terms && !draft?.read.dueDate) {
        next.terms = normalizeBillTerms(vendor.defaultTerms);
        next.dueDate = dueDateForTerms(current.billDate, next.terms);
      }
      // Lines without an account take the vendor's default account.
      if (vendor?.defaultAccountId) next.lines = current.lines.map((line) => (line.accountId ? line : { ...line, accountId: vendor.defaultAccountId! }));
      return next;
    });
  };

  const createVendor = async (name: string, details?: { email?: string; gstNumber?: string }) => {
    try {
      const id = await upsertVendor({
        societyId: societyId as Id<"societies">,
        name,
        ...(details?.email ? { email: details.email } : {}),
        ...(details?.gstNumber ? { taxIdentifier: details.gstNumber } : {}),
      });
      const vendor: PickerVendor = { _id: String(id), name };
      setCreatedVendor(vendor);
      toast.success(`${name} added to vendors`, details?.email || details?.gstNumber ? "The email and GST/HST number on the bill were saved with it." : "Add contact and payment details from Vendors.");
      return vendor;
    } catch (error) {
      toast.error("Couldn't add the vendor", errorMessage(error));
      return undefined;
    }
  };

  const createVendorFromBill = async () => {
    if (!draft?.vendorNameOnBill) return;
    setCreatingVendor(true);
    const vendor = await createVendor(draft.vendorNameOnBill, draft.vendorDetails);
    setCreatingVendor(false);
    if (vendor) chooseVendor(vendor);
  };

  // A new bill typed in by hand can be saved as a draft and followed by the
  // next one: the drawer stays open on a blank bill with the same vendor and date.
  const canAddAnother = canWrite && !bill && !source;
  const persist = async (send: boolean, another = false) => {
    setTried(true);
    if (badAmount) return;
    if (send && submitProblem) return;
    if (duplicate && !(await confirm({
      title: "This looks like a duplicate",
      message: (
        <p>
          {duplicate.bill.vendorName ?? "Another bill"}{duplicate.bill.billNumber ? ` ${duplicate.bill.billNumber}` : ""} ({formatDate(duplicate.bill.billDate)}) has {billDuplicateReasonLabel(duplicate.reason)}. Save this one anyway?
        </p>
      ),
      confirmLabel: "Save anyway",
      tone: "warn",
    }))) return;
    setBusy(true);
    try {
      const result = await save({
        ...(bill ? { id: bill._id as Id<"bills"> } : {}),
        societyId: societyId as Id<"societies">,
        billNumber: form.billNumber.trim() || undefined,
        vendorId: (form.vendorId || undefined) as Id<"accountingCounterparties"> | undefined,
        billDate: form.billDate,
        terms: form.terms,
        dueDate: form.terms === "custom" ? form.dueDate : undefined,
        ...(!bill && draft?.currency ? { currency: draft.currency } : {}),
        lines: payloadLines,
        notes: form.notes.trim() || undefined,
        documentId: (form.documentId || undefined) as Id<"documents"> | undefined,
        ...(!bill && source?.receiptInboxItemId && form.documentId === source.documentId ? { receiptInboxItemId: source.receiptInboxItemId as Id<"receiptInboxItems"> } : {}),
        ...(duplicate ? { duplicateAcknowledged: true } : {}),
      });
      const id = String((result as { id: string }).id);
      onSaved?.(id);
      if (another) {
        toast.success("Draft saved", "Enter the next bill.");
        const vendor = vendors.find((row) => row._id === form.vendorId);
        const next: FormState = {
          ...initialForm(null, workspace.today, null, workspace.vendors),
          vendorId: form.vendorId,
          billDate: form.billDate,
          terms: form.terms,
          dueDate,
          lines: [{ ...newLine(), accountId: vendor?.defaultAccountId ?? "" }],
        };
        setInitial(next);
        setForm(next);
        setTried(false);
        return;
      }
      if (send) {
        const submitted = (await submit({ id: id as Id<"bills"> })) as { requiredApprovals: number };
        toast.success("Sent for approval", `It needs ${submitted.requiredApprovals} approval${submitted.requiredApprovals === 1 ? "" : "s"} under your approval rules.`);
        onOpenBill(id);
      } else {
        toast.success(bill ? "Bill saved" : "Draft saved");
        onClose();
      }
    } catch (error) {
      toast.error(send ? "Couldn't send the bill for approval" : "Couldn't save the bill", errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  useSaveAndAddShortcut({ enabled: open && canAddAnother && !disabled, scope: ".bill-editor", onSaveAndAdd: () => void persist(false, true) });

  const deleteDraft = async () => {
    if (!bill) return;
    const ok = await confirm({ title: "Delete this draft?", message: <p>The draft is removed. An attached file stays in Documents.</p>, confirmLabel: "Delete draft", tone: "danger" });
    if (!ok) return;
    setBusy(true);
    try {
      await remove({ id: bill._id as Id<"bills"> });
      toast.success("Draft deleted");
      onClose();
    } catch (error) {
      toast.error("Couldn't delete the draft", errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const title = bill ? (bill.vendorName ? `${bill.vendorName}${bill.billNumber ? ` · ${bill.billNumber}` : ""}` : bill.source === "upload" ? "Uploaded bill" : "Draft bill") : source ? "New bill from a document" : "New bill";
  const deletable = bill && bill.lifecycle === "draft" && !bill.submittedAtISO;
  const showReading = Boolean(draft) && (bill === null || bill.lifecycle === "draft");

  return (
    <Drawer
      open={open}
      onClose={requestClose}
      title={title}
      size="wide"
      className={`bill-editor${form.documentId ? " bill-editor--with-document" : ""}`}
      footer={
        <>
          {deletable && canWrite && (
            <button type="button" className="btn btn--ghost btn--danger-text" onClick={() => void deleteDraft()} disabled={busy}>
              <Trash2 size={12} aria-hidden="true" /> Delete draft
            </button>
          )}
          <span className="register-drawer__spacer" />
          <button type="button" className="btn" onClick={requestClose} disabled={busy}>{canWrite && editable ? "Cancel" : "Close"}</button>
          {canWrite && editable && (
            <>
              {canAddAnother && <SaveAndAddButton onClick={() => void persist(false, true)} disabled={disabled} title="Save this draft, then start the next bill" />}
              <button type="button" className="btn" {...(bill?.lifecycle !== "awaiting_approval" ? recordSaveShortcut : {})} onClick={() => void persist(false)} disabled={disabled}>{bill?.lifecycle === "awaiting_approval" ? "Save changes" : "Save draft"}</button>
              {bill?.lifecycle !== "awaiting_approval" && (
                <button type="button" className="btn btn--accent" onClick={() => void persist(true)} disabled={disabled} title={submitProblem ?? undefined}>
                  <Send size={12} aria-hidden="true" /> Send for approval
                </button>
              )}
            </>
          )}
        </>
      }
    >
      <div className="bill-editor__host">
      <div className={form.documentId ? "bill-editor__split" : "bill-editor__single"}>
        {form.documentId && <BillDocumentPane documentId={form.documentId} title={form.documentTitle || undefined} file={source?.documentId === form.documentId ? source.file : undefined} />}
        <div className="bill-editor__form">
          {showReading && draft && (
            <BillReadingNote
              draft={draft}
              applied={!bill}
              vendorChosen={Boolean(form.vendorId)}
              onCreateVendor={canWrite ? () => void createVendorFromBill() : undefined}
              onUseVendor={(vendorId) => chooseVendor(vendors.find((vendor) => vendor._id === vendorId) ?? null)}
              creating={creatingVendor}
              disabled={disabled}
            />
          )}
          {!draft && bill?.source === "upload" && bill.lifecycle === "draft" && !bill.vendorId && (
            <InspectorNote title="Fill in the bill">
              {bill.document?.title ?? "The file"} is attached. Nothing could be read from it, so enter the vendor, number, dates and amounts from the file.
            </InspectorNote>
          )}
          {bill?.declinedReason && bill.lifecycle === "draft" && (
            <InspectorNote tone="warn" title={`Declined by ${bill.declinedByName ?? "an approver"}`}>{bill.declinedReason}</InspectorNote>
          )}
          {bill?.lifecycle === "awaiting_approval" && bill.approvals.length > 0 && (
            <InspectorNote tone="warn" title="Saving clears the approvals">Changes to a bill waiting for approval need fresh approvals.</InspectorNote>
          )}
          {duplicates.length > 0 && (
            <InspectorNote tone="warn" title="Possible duplicate">
              <ul className="bill-reading__checks">
                {duplicates.slice(0, 3).map((row) => (
                  <li key={row.bill._id}>
                    {row.bill.vendorName ?? "A bill"}{row.bill.billNumber ? ` ${row.bill.billNumber}` : ""} ({formatDate(row.bill.billDate)}) has {billDuplicateReasonLabel(row.reason)}.{" "}
                    <button type="button" className="link-button" onClick={() => onOpenBill(row.bill._id)}>Open it</button>
                  </li>
                ))}
              </ul>
              <span className="muted">You can still save this bill.</span>
            </InspectorNote>
          )}

          <Field label="Vendor" required error={tried && !form.vendorId ? "Choose the vendor." : undefined}>
            <VendorPicker vendorId={form.vendorId} vendors={vendors} onChange={chooseVendor} onCreate={canWrite ? createVendor : undefined} disabled={disabled} />
          </Field>
          <div className="register-field-row mobile-pair">
            <Field label="Bill #" hint={!bill && draft?.read.billNumber ? "Read from the bill." : "The vendor's invoice number."}>
              <input className="input" value={form.billNumber} onChange={(event) => setForm({ ...form, billNumber: event.target.value })} disabled={disabled} placeholder="e.g. INV-1042" />
            </Field>
            <Field label="Bill date" required hint={!bill && draft?.read.billDate ? "Read from the bill." : undefined}>
              <DatePicker value={form.billDate} clearable={false} disabled={disabled} onChange={(value) => value && setForm({ ...form, billDate: value, dueDate: form.terms === "custom" ? form.dueDate : dueDateForTerms(value, form.terms) })} />
            </Field>
            <Field label="Terms" hint={!bill && draft?.read.terms ? "Read from the bill." : undefined}>
              <Select<BillTerms>
                value={form.terms}
                onChange={(terms) => setForm({ ...form, terms, dueDate: terms === "custom" ? dueDate : dueDateForTerms(form.billDate, terms) })}
                options={BILL_TERMS.map((terms) => ({ value: terms, label: BILL_TERMS_LABEL[terms] }))}
                disabled={disabled}
              />
            </Field>
            <Field label="Due date" required hint={!bill && draft?.read.dueDate ? "Read from the bill." : undefined}>
              <DatePicker value={dueDate} clearable={false} min={form.billDate} disabled={disabled} onChange={(value) => value && setForm({ ...form, terms: "custom", dueDate: value })} />
            </Field>
          </div>

          <section className="bill-lines" aria-labelledby="bill-lines-title">
            <div className="bill-lines__head">
              <h3 id="bill-lines-title" className="claim-drawer__section-title">Lines</h3>
              <span className="muted bill-lines__hint">Each line goes to an expense or asset account; approving posts it against Accounts payable.</span>
            </div>
            <BillLinesEditor
              lines={form.lines}
              onChange={(lines: LineDraft[]) => setForm((current) => ({ ...current, lines }))}
              accountOptions={accountOptions}
              fundOptions={fundOptions}
              budgetOptions={budgetOptions}
              tags={tags}
              newLineAccountId={vendors.find((vendor) => vendor._id === form.vendorId)?.defaultAccountId ?? ""}
              disabled={disabled}
              showErrors={tried}
            />
            {tried && badAmount && <p className="field__error" role="alert">Check the amounts: one of them isn't a number.</p>}
            {tried && !badAmount && submitProblem && <p className="field__error" role="alert">{submitProblem}</p>}
          </section>

          <Field label="Notes">
            <textarea className="input textarea" rows={3} value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} disabled={disabled} placeholder="Anything approvers should know" />
          </Field>

          <section className="claim-drawer__section" aria-labelledby="bill-document-title">
            <h3 id="bill-document-title" className="claim-drawer__section-title">Bill document</h3>
            {form.documentId ? (
              <p className="bill-document">
                <Link to={`/app/documents/${form.documentId}`}>{form.documentTitle || "Bill document"}</Link>
                {!disabled && (
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => setForm({ ...form, documentId: "", documentTitle: "" })}>Remove from bill</button>
                )}
              </p>
            ) : (
              <BillDocumentDropZone
                societyId={societyId}
                label={[vendors.find((vendor) => vendor._id === form.vendorId)?.name, form.billNumber].filter(Boolean).join(" ")}
                disabled={disabled}
                onUploaded={(documentId, documentTitle) => setForm((current) => ({ ...current, documentId, documentTitle }))}
              />
            )}
          </section>
        </div>
      </div>
      </div>
    </Drawer>
  );
}
