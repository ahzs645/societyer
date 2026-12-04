import { AlertTriangle, Plus, Sparkles } from "lucide-react";
import { InspectorNote } from "../../components/ui";
import type { BillDraft } from "../../../shared/receiptDrafts";

const READ_LABELS: Array<[keyof BillDraft["read"], string]> = [
  ["vendor", "vendor"],
  ["billNumber", "bill number"],
  ["billDate", "bill date"],
  ["dueDate", "due date"],
  ["terms", "terms"],
  ["lines", "amounts"],
  ["tax", "tax codes"],
  ["account", "account"],
];

/**
 * What was read from the bill's document: the fields filled in, the vendor
 * match and why, the account and why, and any amounts that don't add up.
 * Every value is a suggestion in the form below; nothing is saved until the
 * person saves.
 */
export function BillReadingNote({
  draft,
  applied,
  vendorChosen,
  onCreateVendor,
  onUseVendor,
  creating,
  disabled,
}: {
  draft: BillDraft;
  /** The draft filled in the form (a new bill); otherwise it is shown for comparison. */
  applied: boolean;
  vendorChosen: boolean;
  onCreateVendor?: () => void;
  onUseVendor?: (vendorId: string) => void;
  creating?: boolean;
  disabled?: boolean;
}) {
  const filled = READ_LABELS.filter(([key]) => draft.read[key]).map(([, label]) => label);
  const match = draft.vendorMatch;
  return (
    <>
      {draft.checks.length > 0 && (
        <InspectorNote tone="warn" title="The amounts on the bill don't add up">
          <ul className="bill-reading__checks">
            {draft.checks.map((check) => (
              <li key={check.kind + check.message}><AlertTriangle size={12} aria-hidden="true" /> {check.message}</li>
            ))}
          </ul>
        </InspectorNote>
      )}
      <InspectorNote title={applied ? "Filled in from the bill" : "Read from the bill"}>
        <div className="bill-reading">
          <p className="bill-reading__line">
            <Sparkles size={12} aria-hidden="true" />{" "}
            {filled.length
              ? `${applied ? "Suggested" : "Read"}: ${filled.join(", ")}. Check each one against the bill and change anything that's wrong.`
              : "Nothing could be read from this file. Fill in the details from the bill."}
          </p>
          {match && match.strength === "strong" && (
            <p className="bill-reading__line">Vendor: {match.vendorName}, matched on {match.reasons.join(", ")}.</p>
          )}
          {match && match.strength === "partial" && !vendorChosen && (
            <p className="bill-reading__line">
              Possible vendor: {match.vendorName}, based only on {match.reasons.join(", ")}.{" "}
              {onUseVendor && <button type="button" className="link-button" disabled={disabled} onClick={() => onUseVendor(match.vendorId)}>Use {match.vendorName}</button>}
            </p>
          )}
          {draft.vendorNameOnBill && !vendorChosen && onCreateVendor && (
            <p className="bill-reading__line">
              {draft.vendorNameOnBill} isn't one of your vendors yet.{" "}
              <button type="button" className="btn btn--sm" disabled={disabled || creating} onClick={onCreateVendor}>
                <Plus size={12} aria-hidden="true" /> {creating ? "Adding…" : `Add ${draft.vendorNameOnBill} as a vendor`}
              </button>
            </p>
          )}
          {draft.accountReason && <p className="bill-reading__line muted">Account: {draft.accountReason}</p>}
          {applied && <p className="bill-reading__line muted">Nothing is saved until you choose Save draft or Send for approval.</p>}
        </div>
      </InspectorNote>
    </>
  );
}
