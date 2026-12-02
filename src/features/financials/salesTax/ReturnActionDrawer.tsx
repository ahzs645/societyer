import { useState } from "react";
import { api } from "@/lib/convexApi";
import { Drawer, Field } from "../../../components/ui";
import { DatePicker } from "../../../components/DatePicker";
import { Select } from "../../../components/Select";
import { Money } from "../../../components/Money";
import { useToast } from "../../../components/Toast";
import { usePermissionedMutation } from "../../../hooks/usePermissionedMutation";
import type { ReturnAdjustment } from "../../../../shared/salesTax/returns";
import { booksErrorMessage } from "../settings/booksSettings";
import type { SalesTaxOverview, SalesTaxWorksheet } from "./useSalesTax";

export type ReturnAction = "file" | "payment" | "reopen";

export function ReturnActionDrawer({ action, worksheet, overview, amount, societyId, adjustments, claimCommission, excludedRebateKeys, canFile, canReopen, onClose }: {
  action: ReturnAction;
  worksheet: SalesTaxWorksheet;
  overview: SalesTaxOverview;
  amount: number;
  societyId: string;
  adjustments: ReturnAdjustment[];
  claimCommission: boolean;
  excludedRebateKeys: string[];
  canFile: boolean;
  canReopen: boolean;
  onClose: () => void;
}) {
  const [date, setDate] = useState(overview.today);
  const [account, setAccount] = useState("");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [recordClaim, setRecordClaim] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const file = usePermissionedMutation(api.salesTax.markFiled, canFile);
  const reopen = usePermissionedMutation(api.salesTax.reopen, canReopen);
  const pay = usePermissionedMutation(api.salesTax.recordPayment, canFile);
  const toast = useToast();
  const filed = worksheet.filed;
  const title = action === "file" ? "Mark as filed" : action === "reopen" ? "Reopen worksheet" : amount < 0 ? "Record refund" : "Record payment";

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (action === "file") {
        await file({
          societyId, kind: worksheet.kind, periodStart: worksheet.period.start, periodEnd: worksheet.period.end,
          adjustments, claimCommission, excludedRebateKeys, filedDate: date, reference, notes, recordClaim,
        });
        toast.success("Filing recorded");
      } else if (action === "reopen" && filed) {
        await reopen({ id: filed._id, reason: notes });
        toast.success("Worksheet reopened");
      } else if (action === "payment" && filed) {
        await pay({ id: filed._id, date, accountId: account, reference });
        toast.success(amount < 0 ? "Refund recorded" : "Payment recorded");
      }
      onClose();
    } catch (failure) {
      setError(booksErrorMessage(failure) ?? "The change could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  const disabled = busy || (action === "reopen" ? !notes.trim() : !date || (action === "payment" && !account));
  return (
    <Drawer open onClose={() => !busy && onClose()} title={title}>
      <form className="sales-tax-action-form" onSubmit={(event) => void submit(event)}>
        {action === "file" && <p>Record the figures you already filed with {worksheet.kind === "bc_pst" ? "B.C." : "the CRA"}.</p>}
        {action === "payment" && <p>This posts <Money cents={Math.abs(amount)} /> to your books. Use it for money already {amount < 0 ? "received" : "paid"}.</p>}
        {action !== "reopen" && (
          <>
            <Field label={action === "file" ? "Filing date" : "Settlement date"}>
              <DatePicker value={date} onChange={setDate} disabled={busy} />
            </Field>
            {action === "payment" && (
              <Field label="Bank account">
                <Select value={account} onChange={setAccount} options={overview.bankAccounts.map((row) => ({ value: row._id, label: row.label }))} aria-label="Bank account" placeholder="Select bank account" disabled={busy} />
                {overview.bankAccounts.length === 0 && <p className="muted">Add a bank account to your chart of accounts first.</p>}
              </Field>
            )}
            <Field label="Reference">
              <input className="input" value={reference} onChange={(event) => setReference(event.target.value)} maxLength={100} disabled={busy} />
            </Field>
          </>
        )}
        {action !== "payment" && (
          <Field label={action === "reopen" ? "Reason for reopening" : "Notes"}>
            <textarea className="input" value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={action === "reopen" ? 500 : 2000} disabled={busy} />
          </Field>
        )}
        {action === "file" && worksheet.kind === "psb_rebate" && amount > 0 && (
          <label className="sales-tax-check">
            <input type="checkbox" checked={recordClaim} disabled={busy} onChange={(event) => setRecordClaim(event.target.checked)} />
            Post the GST/HST rebate receivable to the books
          </label>
        )}
        {action === "reopen" && filed?.claimRecorded && <p>The original claim journal entry will be voided. Review any payments or offsets before continuing.</p>}
        {error && <p className="field__error" role="alert">{error}</p>}
        <div className="sales-tax-actions">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn--accent" disabled={disabled}>{busy ? "Saving…" : title}</button>
        </div>
      </form>
    </Drawer>
  );
}
