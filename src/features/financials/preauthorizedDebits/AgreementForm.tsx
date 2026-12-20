import { FinanceFormDrawer } from "../components/FinanceFormDrawer";
import { useState } from "react";
import { api } from "@/lib/convexApi";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { usePermissionedMutation } from "@/hooks/usePermissionedMutation";
import { Field } from "@/components/ui";
import { Select } from "@/components/Select";
import { DatePicker } from "@/components/DatePicker";
import { useToast } from "@/components/Toast";
import { parseMoneyInput } from "@/lib/money";
import { PAD_FREQUENCIES, PAD_FREQUENCY_LABEL, raisesTerms, type PadFrequency } from "../../../../shared/padAgreements";
import { useDocumentPickerOptions } from "../components/useDocumentPickerOptions";
import { errorText, type PadAgreement, type PadWorkspace } from "./types";

/**
 * Record or change a vendor's pre-authorized debit agreement: the bank
 * account it draws on, the most it may take each time (and the usual
 * amount), how often, its dates, how it reads on statements, and the signed
 * agreement. Saying when a change will need approval again.
 */
export function AgreementForm({ societyId, data, agreement, vendorId, onClose, onSaved }: {
  societyId: string;
  data: PadWorkspace;
  agreement?: PadAgreement;
  vendorId?: string;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const { canWrite } = useFinancePermissions();
  const save = usePermissionedMutation(api.padAgreements.save, canWrite);
  const toast = useToast();
  const base = agreement?.pending ?? agreement;
  const [vendor, setVendor] = useState(agreement?.vendorId ?? (vendorId && data.vendors.some((row) => row._id === vendorId) ? vendorId : ""));
  const [bankAccountId, setBankAccountId] = useState(base?.bankAccountId ?? data.bankAccounts[0]?._id ?? "");
  const [max, setMax] = useState(base ? (base.maxAmountCents / 100).toFixed(2) : "");
  const [expected, setExpected] = useState(base?.expectedAmountCents ? (base.expectedAmountCents / 100).toFixed(2) : "");
  const [frequency, setFrequency] = useState<PadFrequency>((base?.frequency as PadFrequency) ?? "monthly");
  const [startDate, setStartDate] = useState(base?.startDate ?? data.today);
  const [endDate, setEndDate] = useState(base?.endDate ?? "");
  const [statementName, setStatementName] = useState(agreement?.statementName ?? "");
  const [documentId, setDocumentId] = useState(agreement?.documentId ?? "");
  const [notes, setNotes] = useState(agreement?.notes ?? "");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const documents = useDocumentPickerOptions(societyId, true, { includeIds: [documentId] });

  const maxCents = parseMoneyInput(max) ?? 0;
  const expectedCents = expected.trim() ? parseMoneyInput(expected) ?? -1 : undefined;
  const problems: Record<string, string | null> = {
    vendor: vendor ? null : "Choose the vendor.",
    bank: bankAccountId ? null : "Choose the bank account it draws on.",
    max: maxCents > 0 ? null : "Enter the most it may take in one debit.",
    expected: expectedCents === undefined ? null : expectedCents <= 0 ? "Enter the usual amount, or leave it blank." : expectedCents > maxCents ? "The usual amount can't be more than the maximum." : null,
    end: endDate && endDate < startDate ? "The end date is on or after the start date." : null,
  };
  const show = (key: string) => (tried ? problems[key] ?? undefined : undefined);
  const raise = agreement && agreement.status === "active" ? raisesTerms(
    { bankAccountId: agreement.bankAccountId, maxAmountCents: agreement.maxAmountCents, frequency: agreement.frequency, startDate: agreement.startDate, endDate: agreement.endDate },
    { bankAccountId, maxAmountCents: maxCents, frequency, startDate, endDate: endDate || undefined },
  ) : false;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (Object.values(problems).some(Boolean)) return;
    setBusy(true);
    try {
      const id = await save({
        societyId,
        ...(agreement ? { id: agreement._id } : {}),
        vendorId: vendor,
        bankAccountId,
        maxAmountCents: maxCents,
        ...(expectedCents ? { expectedAmountCents: expectedCents } : {}),
        frequency,
        startDate,
        ...(endDate ? { endDate } : {}),
        ...(statementName.trim() ? { statementName: statementName.trim() } : {}),
        ...(documentId ? { documentId } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      }) as string;
      toast.success(agreement ? (raise ? "Raise sent for approval" : "Agreement changed") : "Agreement recorded", agreement && !raise ? undefined : "Someone other than you approves it under your approval rules before it's in force.");
      onSaved(id);
    } catch (error) {
      toast.error("Couldn't save the agreement", errorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <FinanceFormDrawer
      title={agreement ? `Change ${agreement.vendorName}'s agreement` : "New pre-authorized debit agreement"}
      formLabel="Pre-authorized debit agreement" className="pad-form-drawer"
      draft={{ vendor, bankAccountId, max, expected, frequency, startDate, endDate, statementName, documentId, notes }}
      formClassName="cheque-form" onClose={onClose} onSubmit={submit}
      busy={busy} disabled={!canWrite} submitLabel={agreement ? (raise ? "Send for approval" : "Save changes") : "Record agreement"}
    >
      <div className="cheque-form__grid">
        <Field label="Vendor" error={show("vendor")} hint={data.vendors.length ? undefined : "Add the vendor under Vendors first."}>
          <Select value={vendor} onChange={setVendor} searchable placeholder="Choose the vendor" disabled={Boolean(agreement)} options={data.vendors.map((row) => ({ value: row._id, label: row.name }))} />
        </Field>
        <Field label="Draws on" error={show("bank")}>
          <Select value={bankAccountId} onChange={setBankAccountId} placeholder="Choose the bank account" options={data.bankAccounts.map((row) => ({ value: row._id, label: row.name }))} />
        </Field>
        <Field label="Most it may take each time" error={show("max")}>
          <input className="input input--money" inputMode="decimal" value={max} onChange={(event) => setMax(event.target.value)} />
        </Field>
        <Field label="Usual amount (optional)" error={show("expected")} hint="For a fixed amount, enter it here and as the maximum.">
          <input className="input input--money" inputMode="decimal" value={expected} onChange={(event) => setExpected(event.target.value)} />
        </Field>
        <Field label="How often">
          <Select<PadFrequency> value={frequency} onChange={setFrequency} options={PAD_FREQUENCIES.map((value) => ({ value, label: PAD_FREQUENCY_LABEL[value] }))} />
        </Field>
        <Field label="Starts" hint="The date on the signed agreement. Debits before it are flagged.">
          <DatePicker value={startDate} clearable={false} onChange={(value) => value && setStartDate(value)} />
        </Field>
        <Field label="Ends (optional)" error={show("end")}>
          <DatePicker value={endDate} onChange={(value) => setEndDate(value ?? "")} />
        </Field>
        <Field label="On the bank statement as (optional)" hint="When the debits don't show the vendor's name, for example BC HYDRO.">
          <input className="input" value={statementName} maxLength={120} onChange={(event) => setStatementName(event.target.value)} />
        </Field>
      </div>
      <Field label="Signed agreement (optional)" hint="Upload it under Documents first, then choose it here.">
        <Select value={documentId} onChange={setDocumentId} searchable clearable clearLabel="None" placeholder={documents === undefined ? "Loading documents…" : "Choose a document"} options={(documents ?? []).map((row) => ({ value: row._id, label: row.title }))} />
      </Field>
      <Field label="Notes (optional)">
        <textarea className="input" rows={2} value={notes} maxLength={1000} onChange={(event) => setNotes(event.target.value)} />
      </Field>
      {!agreement && <p className="muted">A new agreement is approved like a payment, by someone other than you, before its debits count as covered.</p>}
      {raise && <p className="notice notice--info">This gives the vendor more room (a higher limit, more often, longer or another account), so it needs approval again. The current terms stay in force until then.</p>}
    </FinanceFormDrawer>
  );
}
