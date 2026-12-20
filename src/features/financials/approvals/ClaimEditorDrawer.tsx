import { recordSaveShortcut } from "@/lib/dialogForm";
import { useDirtyCloseGuard } from "@/hooks/useDirtyCloseGuard";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { useNavigate } from "react-router-dom";
import { api } from "@/lib/convexApi";
import { Drawer, Field } from "../../../components/ui";
import { Select } from "../../../components/Select";
import { DatePicker } from "../../../components/DatePicker";
import { MarkdownEditor } from "../../../components/MarkdownEditor";
import { useToast } from "../../../components/Toast";
import { SaveAndAddButton, useSaveAndAddShortcut } from "../../../components/SaveAndAddAnother";
import { todayDateOnly } from "../../../../shared/dateOnly";
import {
  claimPartyKey,
  claimSubmissionDecision,
  evaluateClaimPolicy,
  findLikelyDuplicate,
} from "../../../../shared/expensePolicy";
import { DuplicateNotice, ExceptionRequest } from "./ClaimChecks";
import { ReceiptDropZone } from "./ReceiptDropZone";
import { Segmented } from "../../../components/primitives";
import { mileageAmountCents, type ClaimType } from "../../../../shared/expensePolicy";
import { ClaimBudgetField, ClaimMileageFields, parseDistance } from "./ClaimMileageAndBudget";
import { convertExpense, expenseCurrency, parseExpenseAmount, type ExpenseConversion } from "../../../../shared/expenseCurrency";
import { formatMoney } from "../../../lib/money";
import { DocumentPreviewByIdButton } from "../../../components/DocumentFilePreview";
import { TaxCodeControls } from "../salesTax/TaxCodeControls";
import { claimReceiptId, cleanExpenseReportLines, MAX_EXPENSE_REPORT_LINES, type ExpenseReportLine } from "../../../../shared/reimbursements";

type ClaimItemDraft = Omit<ExpenseReportLine, "amountCents"> & { key: string; amountDollars: string };

/** The next claim after "Save and add another": who, what kind, when, currency and status stay; the rest is blank. */
function nextClaimDraft(previous: ClaimEditorDraft): ClaimEditorDraft {
  return {
    claimantName: previous.claimantName,
    claimantUserId: previous.claimantUserId,
    claimType: previous.claimType,
    category: previous.category,
    incurredAtISO: previous.incurredAtISO,
    submittedAtISO: previous.submittedAtISO,
    status: previous.status,
    currency: previous.currency,
    title: "",
    amountDollars: "",
    receiptDocumentId: "",
    paymentReference: "",
    notes: "",
    ...(previous.lines ? { lines: [] } : {}),
    ...(previous.claimType === "mileage" ? { distanceKm: "", fromLocation: "", toLocation: "", tripDescription: "" } : {}),
  };
}

export type ClaimEditorDraft = {
  id?: string;
  claimantName: string;
  claimantUserId: string;
  title: string;
  category: string;
  amountDollars: string;
  currency: string;
  conversion?: ExpenseConversion;
  incurredAtISO: string;
  submittedAtISO: string;
  status: string;
  receiptDocumentId: string;
  receiptInboxItemId?: string;
  historyEntryId?: string;
  lines?: ClaimItemDraft[];
  paymentReference: string;
  notes: string;
  /** Mileage claims are priced at the policy's rate per kilometre. */
  claimType?: ClaimType;
  distanceKm?: string;
  fromLocation?: string;
  toLocation?: string;
  tripDescription?: string;
  spendBudgetId?: string;
  /** Sales tax on the receipt ("" for none); the amount includes it. Canadian-dollar expenses only. */
  taxCode?: string;
  noItc?: boolean;
};

/**
 * The expense-claim editor (Claims and approvals, the receipt inbox): claim details, a receipt
 * drop zone, and — when the claim is being submitted — the claim policy
 * (with "Request an exception") and the soft duplicate check.
 */
export function ClaimEditorDrawer({
  draft,
  onChange,
  onClose,
  societyId,
  users,
  documents,
  claims,
  categories,
  statuses,
  onSaved,
}: {
  draft: ClaimEditorDraft | null;
  onChange: (draft: ClaimEditorDraft) => void;
  onClose: () => void;
  societyId: string;
  users: readonly any[] | undefined;
  documents: readonly any[] | undefined;
  /** Every claim (expenseReports.list), for the duplicate check. */
  claims: readonly any[] | undefined;
  categories: readonly string[];
  statuses: readonly string[];
  onSaved?: (id: string) => void;
}) {
  const upsert = useMutation(api.expenseReports.upsert);
  const queue = useQuery(api.expenseReports.approvalQueue, draft ? { societyId: societyId as any } : "skip") as any;
  const toast = useToast();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [exceptionReason, setExceptionReason] = useState("");
  const [submitTried, setSubmitTried] = useState(false);
  const [duplicatePrompt, setDuplicatePrompt] = useState(false);
  const [duplicateAcknowledged, setDuplicateAcknowledged] = useState(false);
  const open = Boolean(draft);
  const [initial, setInitial] = useState(draft);
  const close = useDirtyCloseGuard(
    !!draft && (JSON.stringify(draft) !== JSON.stringify(initial) || !!exceptionReason),
    onClose,
    "claim changes",
  );
  const requestClose = () => { if (!busy) void close(); };
  useEffect(() => {
    setInitial(draft);
    setExceptionReason("");
    setSubmitTried(false);
    setDuplicatePrompt(false);
    setDuplicateAcknowledged(false);
    // Only reset the snapshot when another claim opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, draft?.id]);

  const set = (patch: Partial<ClaimEditorDraft>) => {
    if (!draft) return;
    onChange({ ...draft, ...patch });
  };

  const isMileage = draft?.claimType === "mileage";
  const items = isMileage ? [] : draft?.lines ?? [];
  const itemized = items.length > 0;
  const lines = items.map(({ key: _key, amountDollars, ...line }) => ({ ...line, amountCents: parseExpenseAmount(amountDollars) ?? 0 }));
  const incurredAtISO = itemized ? items.map((item) => item.incurredAtISO).sort()[0] : draft?.incurredAtISO ?? "";
  const receiptDocumentId = claimReceiptId({ receiptDocumentId: draft?.receiptDocumentId, lines });
  const mileageRate = queue?.claimPolicy?.mileageRateCentsPerKm as number | null | undefined;
  const distance = parseDistance(draft?.distanceKm);
  const sourceAmount = isMileage
    ? (distance && mileageRate ? mileageAmountCents(distance, mileageRate) : 0)
    : itemized ? lines.reduce((sum, line) => sum + line.amountCents, 0) : parseExpenseAmount(draft?.amountDollars ?? "");
  let conversionPreview: ReturnType<typeof convertExpense> | undefined;
  let moneyError: string | undefined;
  try {
    if (draft) expenseCurrency(draft.currency);
    if (draft?.conversion && !isMileage && sourceAmount) conversionPreview = convertExpense(sourceAmount, draft.currency, draft.conversion);
  } catch (error) {
    moneyError = error instanceof Error ? error.message : "Check the amount and currency.";
  }
  const amountCents = conversionPreview?.amountCents ?? sourceAmount ?? 0;
  const storedStatus = draft?.id ? (claims ?? []).find((claim: any) => claim._id === draft.id)?.status : undefined;
  const submitting = Boolean(draft && draft.status === "Submitted" && storedStatus !== "Submitted");
  const policy = queue?.claimPolicy;
  const issues = useMemo(
    () => (draft && submitting && policy
      ? evaluateClaimPolicy(policy, { claimType: draft.claimType, amountCents, receiptDocumentId, notes: draft.notes, incurredAtISO }, todayDateOnly())
      : []),
    [draft, submitting, policy, amountCents, incurredAtISO, receiptDocumentId],
  );
  const duplicate = useMemo(() => {
    if (!draft || !(draft.claimantName || draft.claimantUserId)) return null;
    const candidates = (claims ?? [])
      .filter((claim: any) => !["Rejected", "Recalled"].includes(claim.status))
      .map((claim: any) => ({ _id: String(claim._id), partyKey: claimPartyKey(claim), amountCents: claim.amountCents ?? 0, date: String(claim.incurredAtISO ?? ""), title: String(claim.title ?? "") }));
    return findLikelyDuplicate(
      { _id: draft.id, partyKey: claimPartyKey({ claimantUserId: draft.claimantUserId || null, claimantName: draft.claimantName }), amountCents, date: incurredAtISO },
      candidates,
    );
  }, [draft, claims, amountCents, incurredAtISO]);

  // A new claim typed in by hand (not from a receipt or history) can be
  // followed by the next: same claimant, type, date and currency, the rest blank.
  const canSave = !busy && !!draft?.title.trim() && !!draft.claimantName.trim();
  const canAddAnother = Boolean(draft && !draft.id && !draft.receiptInboxItemId && !draft.historyEntryId);
  const save = async (duplicateOk = duplicateAcknowledged, another = false) => {
    if (!draft || !canSave) return;
    if (moneyError || (draft.amountDollars && !isMileage && sourceAmount === undefined) || (draft.receiptInboxItemId && (!sourceAmount || !incurredAtISO)) || (draft.conversion && !isMileage && !conversionPreview)) {
      toast.error(moneyError ?? "Enter a positive expense amount and its incurred date.");
      return;
    }
    let savedLines: ExpenseReportLine[];
    try {
      savedLines = cleanExpenseReportLines(lines);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Check the expense items.");
      return;
    }
    if (submitting) {
      setSubmitTried(true);
      if (policy && !claimSubmissionDecision(policy, issues, exceptionReason).allowed) return;
      if (duplicate && !duplicateOk) {
        setDuplicatePrompt(true);
        return;
      }
    }
    setBusy(true);
    try {
      const id: string = await upsert({
        id: draft.id as any,
        societyId: societyId as any,
        claimantName: draft.claimantName,
        claimantUserId: (draft.claimantUserId || undefined) as any,
        title: draft.title,
        category: draft.category,
        amountCents: sourceAmount ?? 0,
        lines: draft.lines ? savedLines as Parameters<typeof upsert>[0]["lines"] : undefined,
        currency: draft.currency || "CAD",
        conversion: isMileage ? null : draft.conversion ?? null,
        incurredAtISO,
        submittedAtISO: draft.submittedAtISO || undefined,
        status: draft.status,
        receiptDocumentId: (draft.receiptDocumentId || undefined) as any,
        receiptInboxItemId: draft.receiptInboxItemId,
        historyEntryId: draft.historyEntryId as any,
        paymentReference: draft.paymentReference || undefined,
        notes: draft.notes || undefined,
        policyExceptionReason: submitting && exceptionReason.trim() ? exceptionReason.trim() : undefined,
        claimType: isMileage ? "mileage" : undefined,
        mileage: isMileage
          ? { distanceKm: distance ?? 0, fromLocation: draft.fromLocation || undefined, toLocation: draft.toLocation || undefined, tripDescription: draft.tripDescription || undefined }
          : undefined,
        spendBudgetId: draft.spendBudgetId || undefined,
        // "" clears it: mileage and foreign-currency claims carry no sales tax code.
        taxCode: !isMileage && (draft.currency || "CAD") === "CAD" && !draft.conversion ? draft.taxCode ?? "" : "",
        noItc: draft.noItc ?? false,
      });
      toast.success(
        submitting ? "Claim submitted for approval" : "Expense report saved",
        submitting && issues.length ? (exceptionReason.trim() ? "Approvers will see your exception request." : "Approvers will see that it misses the claim policy.") : another ? "Enter the next one." : undefined,
      );
      if (another) {
        const next = nextClaimDraft(draft);
        setInitial(next);
        onChange(next);
        setSubmitTried(false);
        setDuplicatePrompt(false);
        setDuplicateAcknowledged(false);
        setExceptionReason("");
        return;
      }
      onClose();
      onSaved?.(id);
    } catch (error: any) {
      toast.error("Could not save the claim", error?.message);
    } finally {
      setBusy(false);
    }
  };

  useSaveAndAddShortcut({ enabled: open && canAddAnother && canSave, scope: ".claim-editor", onSaveAndAdd: () => void save(duplicateAcknowledged, true) });

  return (
    <Drawer
      open={open}
      onClose={requestClose}
      title={draft?.id ? "Edit expense report" : draft?.receiptInboxItemId ? "New reimbursement claim" : "New expense report"}
      className="claim-editor"
      footer={
        <>
          <button className="btn" type="button" onClick={requestClose} disabled={busy}>Cancel</button>
          {canAddAnother && <SaveAndAddButton onClick={() => void save(duplicateAcknowledged, true)} disabled={!canSave} title={submitting ? "Submit this claim, then start the next" : "Save this claim, then start the next"} />}
          <button className="btn btn--accent" type="button" {...(draft?.status === "Draft" ? recordSaveShortcut : {})} disabled={!canSave} onClick={() => void save()}>
            {submitting ? "Submit" : "Save"}
          </button>
        </>
      }
    >
      {draft && (
        <div className="claim-editor__body">
          {!draft.receiptInboxItemId && !draft.historyEntryId && <Field label="Claim type">
            <Segmented<ClaimType>
              value={draft.claimType ?? "expense"}
              onChange={(claimType) => set(claimType === "mileage" && !draft.title ? { claimType, category: categories.includes("Travel") ? "Travel" : draft.category, title: "Mileage" } : { claimType })}
              items={[{ id: "expense", label: "Expense" }, { id: "mileage", label: "Mileage" }]}
            />
          </Field>}
          {draft.receiptInboxItemId && <DocumentPreviewByIdButton documentId={draft.receiptDocumentId} label="Preview receipt" />}
          {draft.historyEntryId && <p className="muted">Enter the unpaid amount after checking refunds and any repayments.</p>}
          <Field label="Claim title" required>
            <input className="input" value={draft.title} onChange={(e) => set({ title: e.target.value })} />
          </Field>
          <div className="claim-editor__grid">
            <Field label="Claimant" required>
              <input className="input" value={draft.claimantName} onChange={(e) => set({ claimantName: e.target.value })} />
            </Field>
            <Field label="Linked user">
              <Select
                value={draft.claimantUserId ?? ""}
                onChange={(value) => {
                  const selected = (users ?? []).find((user: any) => user._id === value);
                  set({ claimantUserId: value, claimantName: selected?.displayName || draft.claimantName });
                }}
                options={[{ value: "", label: "No linked user" }, ...(users ?? []).map((user: any) => ({ value: user._id, label: user.displayName }))]}
              />
            </Field>
          </div>
          <div className="claim-editor__grid mobile-pair">
            {!itemized && <Field label="Category">
              <Select value={draft.category} onChange={(category) => set({ category })} options={categories.map((value) => ({ value, label: value }))} />
            </Field>}
            <Field label="Status">
              <Select value={draft.status} onChange={(status) => set({ status })} options={statuses.map((value) => ({ value, label: value }))} />
            </Field>
          </div>
          {isMileage ? (
            <>
              <Field label="Trip date">
                <DatePicker value={draft.incurredAtISO} onChange={(incurredAtISO) => set({ incurredAtISO })} />
              </Field>
              <ClaimMileageFields
                value={{ distanceKm: draft.distanceKm ?? "", fromLocation: draft.fromLocation ?? "", toLocation: draft.toLocation ?? "", tripDescription: draft.tripDescription ?? "" }}
                rateCentsPerKm={mileageRate}
                onChange={set}
              />
            </>
          ) : (
            <div className="claim-editor__grid mobile-pair">
              {!itemized && <Field label="Amount">
                <input className="input" inputMode="decimal" value={draft.amountDollars} onChange={(e) => set({ amountDollars: e.target.value })} />
              </Field>}
              <Field label="Original currency" hint="Three-letter code">
                <input className="input" maxLength={3} autoCapitalize="characters" value={draft.currency} onChange={(event) => set({ currency: event.target.value.toUpperCase() })} />
              </Field>
              {!itemized && <Field label="Incurred date">
                <DatePicker value={draft.incurredAtISO} onChange={(incurredAtISO) => set({ incurredAtISO })} />
              </Field>}
            </div>
          )}
          {!isMileage && <>
            {items.map((item, index) => (
              <ExpenseItemFields key={item.key} item={item} index={index} categories={categories} documents={documents} paid={storedStatus === "Paid"}
                onChange={(patch) => set({ lines: items.map((row) => row.key === item.key ? { ...row, ...patch } : row) })}
                onRemove={() => set(items.length === 1
                  ? { lines: [], amountDollars: item.amountDollars, incurredAtISO: item.incurredAtISO, category: item.category, receiptDocumentId: draft.receiptDocumentId || item.receiptDocumentId || "" }
                  : { lines: items.filter((row) => row.key !== item.key) })} />
            ))}
            {itemized && <p><strong>Expense total</strong> {formatMoney(sourceAmount ?? 0, { currency: /^[A-Z]{3}$/.test(draft.currency) ? draft.currency : "CAD" })}</p>}
            {storedStatus !== "Paid" && items.length < MAX_EXPENSE_REPORT_LINES && <div>
              <button className="btn" type="button" onClick={() => set({ lines: [...items, {
                key: crypto.randomUUID(),
                description: itemized ? "" : draft.title,
                category: categories.includes(draft.category) ? draft.category : categories[0] ?? "Other",
                incurredAtISO: draft.incurredAtISO,
                amountDollars: itemized ? "" : draft.amountDollars,
              }] })}>Add line item</button>
            </div>}
          </>}
          {!isMileage && (draft.currency || "CAD") === "CAD" && !draft.conversion && (
            <Field label="Sales tax on the receipt" hint="Eligible commercial purchases can generate GST/HST input tax credits. PST stays part of the cost.">
              <TaxCodeControls
                side="purchase"
                taxCode={draft.taxCode ?? ""}
                noItc={draft.noItc ?? false}
                taxIncluded
                showIncluded={false}
                amountCents={sourceAmount ?? 0}
                label="Sales tax on the receipt"
                disabled={draft.status === "Paid" && Boolean(draft.id)}
                onChange={(patch) => set(patch)}
              />
            </Field>
          )}
          {!isMileage && <label className="field__label">
            <input type="checkbox" checked={Boolean(draft.conversion)} onChange={(event) => set({ conversion: event.target.checked ? { currency: draft.currency === "CAD" ? "" : "CAD", rate: "" } : undefined })} /> Convert reimbursement to another currency
          </label>}
          {!isMileage && draft.conversion && <>
            <div className="claim-editor__grid">
              <Field label="Reimbursement currency">
                <input className="input" maxLength={3} value={draft.conversion.currency} onChange={(event) => set({ conversion: { ...draft.conversion!, currency: event.target.value.toUpperCase() } })} />
              </Field>
              <Field label="Exchange rate" hint={`1 ${draft.currency || "original unit"} = this many ${draft.conversion.currency || "reimbursement units"}`}>
                <input className="input" inputMode="decimal" value={draft.conversion.rate} onChange={(event) => set({ conversion: { ...draft.conversion!, rate: event.target.value } })} />
              </Field>
            </div>
            {conversionPreview && <p className="muted" role="status">Reimbursement: {formatMoney(conversionPreview.amountCents, { currency: conversionPreview.currency })} {conversionPreview.currency}</p>}
          </>}
          <ClaimBudgetField
            societyId={societyId}
            claimantUserId={draft.claimantUserId || undefined}
            incurredAtISO={incurredAtISO}
            amountCents={amountCents}
            claimId={draft.id}
            value={draft.spendBudgetId ?? ""}
            onChange={(spendBudgetId) => set({ spendBudgetId })}
          />
          {!draft.receiptInboxItemId && <Field label="Receipt document" hint={isMileage ? "Optional: mileage claims don't need a receipt." : "Link a document you already have, or upload the receipt below."}>
            <Select
              value={draft.receiptDocumentId ?? ""}
              onChange={(receiptDocumentId) => set({ receiptDocumentId })}
              options={[{ value: "", label: "No receipt linked" }, ...(documents ?? []).map((document: any) => ({ value: document._id, label: document.title }))]}
            />
          </Field>}
          {!draft.receiptDocumentId && !isMileage && (
            <ReceiptDropZone
              societyId={societyId}
              claimTitle={draft.title}
              onUploaded={(receiptDocumentId) => {
                set({ receiptDocumentId });
                toast.success("Receipt uploaded", "It's linked to this claim and saved in Documents.");
              }}
            />
          )}
          <div className="claim-editor__grid">
            <Field label="Submitted date">
              <DatePicker value={draft.submittedAtISO ?? ""} onChange={(submittedAtISO) => set({ submittedAtISO })} />
            </Field>
            <Field label="Payment reference">
              <input className="input" value={draft.paymentReference ?? ""} onChange={(e) => set({ paymentReference: e.target.value })} />
            </Field>
          </div>
          <Field label="Notes">
            <MarkdownEditor rows={4} value={draft.notes ?? ""} onChange={(notes) => set({ notes })} />
          </Field>

          {submitting && policy && (
            <ExceptionRequest issues={issues} enforcement={policy.enforcement} value={exceptionReason} onChange={setExceptionReason} showError={submitTried} />
          )}
          {duplicate && !duplicateAcknowledged && (
            <DuplicateNotice
              duplicate={duplicate}
              onView={async () => {
                if (busy || !(await close())) return;
                navigate(`/app/approvals?claim=${encodeURIComponent(duplicate._id)}`);
              }}
              onContinue={duplicatePrompt ? () => { setDuplicateAcknowledged(true); setDuplicatePrompt(false); void save(true); } : undefined}
              continueLabel="Submit anyway"
            />
          )}
        </div>
      )}
    </Drawer>
  );
}

function ExpenseItemFields({ item, index, categories, documents, paid, onChange, onRemove }: {
  item: ClaimItemDraft;
  index: number;
  categories: readonly string[];
  documents: readonly any[] | undefined;
  paid: boolean;
  onChange: (patch: Partial<ClaimItemDraft>) => void;
  onRemove: () => void;
}) {
  const categoryOptions = [...new Set([...categories, item.category])].map((value) => ({ value, label: value }));
  return <fieldset className="claim-editor__item" disabled={paid}>
    <legend>Item {index + 1}</legend>
    <div className="claim-editor__grid">
      <Field label="Description"><input className="input" maxLength={240} value={item.description} onChange={(e) => onChange({ description: e.target.value })} /></Field>
      <Field label="Merchant"><input className="input" maxLength={160} value={item.merchant ?? ""} onChange={(e) => onChange({ merchant: e.target.value })} /></Field>
      <Field label="Category"><Select value={item.category} onChange={(category) => onChange({ category })} options={categoryOptions} disabled={paid} /></Field>
      <Field label="Purchase date"><DatePicker value={item.incurredAtISO} onChange={(incurredAtISO) => onChange({ incurredAtISO })} disabled={paid} /></Field>
      <Field label="Amount"><input className="input" inputMode="decimal" value={item.amountDollars} onChange={(e) => onChange({ amountDollars: e.target.value })} /></Field>
      <Field label="Receipt document">
        <Select value={item.receiptDocumentId ?? ""} onChange={(receiptDocumentId) => onChange({ receiptDocumentId })} disabled={paid}
          options={[{ value: "", label: "No receipt linked" }, ...(documents ?? []).map((doc: any) => ({ value: doc._id, label: doc.title }))]} />
      </Field>
    </div>
    {item.receiptDocumentId && !paid && <DocumentPreviewByIdButton documentId={item.receiptDocumentId} label={`Preview receipt for item ${index + 1}`} />}
    {!paid && <button className="btn btn--ghost btn--sm" type="button" onClick={onRemove}>Remove item {index + 1}</button>}
  </fieldset>;
}
