import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../convex/_generated/dataModel";
import { usePermissionedMutation } from "../../hooks/usePermissionedMutation";
import { isLocalDataRuntime } from "../../lib/staticRuntime";
import { Field } from "../../components/ui";
import { Select } from "../../components/Select";
import { useToast } from "../../components/Toast";
import { formatDate } from "../../lib/format";
import {
  T4A_PAYMENT_KINDS,
  T4A_PAYMENT_KIND_LABELS,
  taxNumberProblem,
  type T4aAddress,
  type T4aPaymentKind,
  type T4aRecipientType,
} from "../../../shared/t4aSlips";
import { errorMessage, type BillVendor } from "./types";

type Draft = {
  issue: boolean;
  paymentKind: T4aPaymentKind;
  recipientType: T4aRecipientType;
  legalName: string;
  givenName: string;
  surname: string;
  address: T4aAddress;
};

const blankAddress = (): T4aAddress => ({ line1: "", line2: "", city: "", province: "BC", country: "CAN", postalCode: "" });

function draftFor(vendor: BillVendor): Draft {
  const t4a = vendor.t4a;
  return {
    issue: Boolean(t4a),
    paymentKind: t4a?.paymentKind ?? "fees_for_services",
    recipientType: t4a?.recipientType ?? "individual",
    legalName: t4a?.legalName ?? vendor.name,
    givenName: t4a?.givenName ?? "",
    surname: t4a?.surname ?? "",
    address: { ...blankAddress(), ...(t4a?.address ?? {}) },
  };
}

/**
 * The vendor's T4A slip: whether it gets one, for what kind of payment, the
 * name and address printed on it, and its SIN or business number, saved into
 * the encrypted vault and only ever shown masked. The year-end list on the
 * Vendors page totals what each flagged vendor was paid.
 */
export function VendorT4aSection({ societyId, vendor, canWrite }: { societyId: string; vendor: BillVendor; canWrite: boolean }) {
  const toast = useToast();
  const save = usePermissionedMutation(api.bills.saveVendorT4a, canWrite);
  const saveNumber = usePermissionedMutation(api.bills.saveVendorTaxNumber, canWrite);
  const hosted = !isLocalDataRuntime();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Draft>(() => draftFor(vendor));
  const [number, setNumber] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setDraft(draftFor(vendor));
    setEditing(false);
    setNumber("");
    // Reset when another vendor opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vendor._id]);
  const t4a = vendor.t4a;
  const setAddress = (patch: Partial<T4aAddress>) => setDraft((current) => ({ ...current, address: { ...current.address, ...patch } }));
  const numberProblem = number.trim() ? taxNumberProblem(draft.recipientType, number) : null;

  const submit = async (issue: boolean) => {
    setBusy(true);
    try {
      await save({
        societyId: societyId as Id<"societies">,
        id: vendor._id as Id<"accountingCounterparties">,
        issue,
        paymentKind: draft.paymentKind,
        recipientType: draft.recipientType,
        legalName: draft.recipientType === "business" ? draft.legalName : undefined,
        givenName: draft.recipientType === "individual" ? draft.givenName : undefined,
        surname: draft.recipientType === "individual" ? draft.surname : undefined,
        address: draft.address.line1 || draft.address.city || draft.address.postalCode ? draft.address : undefined,
      });
      toast.success(issue ? "T4A details saved" : `${vendor.name} won't get a T4A slip`);
      setEditing(false);
    } catch (error) {
      toast.error("Couldn't save the T4A details", errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const submitNumber = async () => {
    if (numberProblem || !number.trim()) return;
    setBusy(true);
    try {
      const result = await saveNumber({ id: vendor._id as Id<"accountingCounterparties">, recipientType: draft.recipientType, value: number });
      toast.success("Saved to the encrypted vault", `Shown as ${result.masked}.`);
      setNumber("");
    } catch (error) {
      toast.error("Couldn't save the number", errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="claim-drawer__section" aria-labelledby="vendor-t4a">
      <h3 id="vendor-t4a" className="claim-drawer__section-title">T4A slip</h3>
      {!editing ? (
        t4a ? (
          <>
            <dl className="claim-drawer__facts">
              <div><dt>Reports</dt><dd>{T4A_PAYMENT_KIND_LABELS[t4a.paymentKind]}</dd></div>
              <div><dt>Name on the slip</dt><dd>{t4a.recipientType === "business" ? t4a.legalName || vendor.name : [t4a.givenName, t4a.surname].filter(Boolean).join(" ") || <span className="muted">Not set</span>}</dd></div>
              <div><dt>{t4a.recipientType === "business" ? "Business number" : "SIN"}</dt><dd>{t4a.taxNumberMasked ?? <span className="batch-items__warn">Missing</span>}{t4a.taxNumberUpdatedAtISO ? <span className="muted"> · saved {formatDate(t4a.taxNumberUpdatedAtISO)}</span> : null}</dd></div>
              <div><dt>Slip address</dt><dd>{t4a.address?.line1 ? [t4a.address.line1, t4a.address.line2, t4a.address.city, t4a.address.province, t4a.address.postalCode].filter(Boolean).join(", ") : <span className="batch-items__warn">Missing</span>}</dd></div>
            </dl>
            <p className="vendor-t4a__actions">
              {canWrite && <button type="button" className="btn btn--sm" onClick={() => setEditing(true)}>Edit T4A details</button>}
              <Link className="btn btn--ghost btn--sm" to="/app/bills/vendors?tab=t4a">Year-end T4A list</Link>
            </p>
          </>
        ) : (
          <p className="muted">
            {vendor.name} doesn't get a T4A slip. Flag vendors you pay for services or honoraria so the year-end list totals what they were paid.{" "}
            {canWrite && <button type="button" className="link-button" onClick={() => { setDraft({ ...draftFor(vendor), issue: true }); setEditing(true); }}>Issue a T4A</button>}
          </p>
        )
      ) : (
        <div className="vendor-t4a__form">
          <div className="register-field-row">
            <Field label="Kind of payment">
              <Select<T4aPaymentKind> value={draft.paymentKind} onChange={(paymentKind) => setDraft({ ...draft, paymentKind })} options={T4A_PAYMENT_KINDS.map((kind) => ({ value: kind, label: T4A_PAYMENT_KIND_LABELS[kind] }))} disabled={busy} />
            </Field>
            <Field label="Paid to">
              <Select<T4aRecipientType> value={draft.recipientType} onChange={(recipientType) => setDraft({ ...draft, recipientType })} options={[{ value: "individual", label: "A person (SIN)" }, { value: "business", label: "A business (business number)" }]} disabled={busy} />
            </Field>
          </div>
          {draft.recipientType === "individual" ? (
            <div className="register-field-row mobile-pair">
              <Field label="Given name" hint="As on the person's SIN record."><input className="input" value={draft.givenName} maxLength={60} onChange={(event) => setDraft({ ...draft, givenName: event.target.value })} disabled={busy} /></Field>
              <Field label="Surname"><input className="input" value={draft.surname} maxLength={60} onChange={(event) => setDraft({ ...draft, surname: event.target.value })} disabled={busy} /></Field>
            </div>
          ) : (
            <Field label="Legal name"><input className="input" value={draft.legalName} maxLength={120} onChange={(event) => setDraft({ ...draft, legalName: event.target.value })} disabled={busy} /></Field>
          )}
          <Field label="Street address"><input className="input" value={draft.address.line1} maxLength={120} onChange={(event) => setAddress({ line1: event.target.value })} disabled={busy} /></Field>
          <Field label="Address line 2"><input className="input" value={draft.address.line2 ?? ""} maxLength={120} onChange={(event) => setAddress({ line2: event.target.value })} disabled={busy} /></Field>
          <div className="register-field-row">
            <Field label="City"><input className="input" value={draft.address.city} maxLength={60} onChange={(event) => setAddress({ city: event.target.value })} disabled={busy} /></Field>
            <Field label="Province"><input className="input" value={draft.address.province} maxLength={3} onChange={(event) => setAddress({ province: event.target.value.toUpperCase() })} disabled={busy} /></Field>
            <Field label="Postal code"><input className="input" value={draft.address.postalCode} maxLength={10} onChange={(event) => setAddress({ postalCode: event.target.value.toUpperCase() })} disabled={busy} /></Field>
          </div>
          {/* The number has its own Save (it goes to the vault); Save T4A details saves the rest. */}
          <Field
            label={draft.recipientType === "business" ? "Business number (BN15)" : "SIN"}
            hint={hosted ? "Saved to the encrypted vault and only shown masked. Leave empty to keep what's saved." : "Saving a SIN or business number needs a connected workspace, where it is kept encrypted."}
            error={numberProblem ?? undefined}
          >
            <input className="input" type="password" autoComplete="off" inputMode={draft.recipientType === "business" ? "text" : "numeric"} value={number} maxLength={20} placeholder={t4a?.taxNumberMasked ?? (draft.recipientType === "business" ? "123456789 RZ0001" : "Nine digits")} onChange={(event) => setNumber(event.target.value)} disabled={busy || !hosted || !t4a} />
          </Field>
          {hosted && t4a && <p><button type="button" className="btn btn--sm" disabled={busy || !number.trim() || Boolean(numberProblem)} onClick={() => void submitNumber()}>Save {draft.recipientType === "business" ? "business number" : "SIN"}</button></p>}
          {!t4a && <p className="muted">Save the T4A details first, then add the {draft.recipientType === "business" ? "business number" : "SIN"}.</p>}
          <div className="vendor-t4a__actions">
            {t4a && <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void submit(false)}>Stop issuing a T4A</button>}
            <span className="register-drawer__spacer" />
            <button type="button" className="btn btn--sm" disabled={busy} onClick={() => { setDraft(draftFor(vendor)); setEditing(false); }}>Cancel</button>
            <button type="button" className="btn btn--sm btn--accent" disabled={busy} onClick={() => void submit(true)}>Save T4A details</button>
          </div>
        </div>
      )}
    </section>
  );
}
