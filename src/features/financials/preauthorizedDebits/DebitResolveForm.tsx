import { useState } from "react";
import { api } from "@/lib/convexApi";
import { usePermissionedMutation } from "@/hooks/usePermissionedMutation";
import { Field } from "@/components/ui";
import { Select } from "@/components/Select";
import { Segmented } from "@/components/primitives";
import { useToast } from "@/components/Toast";
import { PAD_RESOLUTION_LABEL, type PadResolution } from "../../../../shared/padAgreements";
import { errorText } from "./types";

const CHOICES: Array<{ id: PadResolution; label: string }> = [
  { id: "one_off", label: "Authorized one-off" },
  { id: "agreement", label: "Agreement on file" },
  { id: "disputed", label: "Disputed" },
];

const NOTE_HINT: Record<PadResolution, string> = {
  one_off: "Who authorized it and why, for example the insurer's annual premium taken once.",
  agreement: "Which agreement covers it and anything unusual about this debit.",
  disputed: "When you disputed it with the bank and what they said.",
};

/**
 * Clearing a flagged debit: an authorized one-off, an agreement now on file
 * (chosen, or recorded first), or disputed with the bank; always with a note.
 */
export function DebitResolveForm({ debit, agreements, canWrite, onRecordAgreement, onDone }: {
  debit: { _id: string };
  agreements: Array<{ _id: string; label: string }>;
  canWrite: boolean;
  onRecordAgreement?: () => void;
  onDone?: () => void;
}) {
  const resolve = usePermissionedMutation(api.padAgreements.resolve, canWrite);
  const toast = useToast();
  const [kind, setKind] = useState<PadResolution>("one_off");
  const [agreementId, setAgreementId] = useState(agreements[0]?._id ?? "");
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setTried(true);
    if (!note.trim() || (kind === "agreement" && !agreementId)) return;
    setBusy(true);
    try {
      await resolve({ id: debit._id, kind, note: note.trim(), ...(kind === "agreement" ? { agreementId } : {}) });
      toast.success(PAD_RESOLUTION_LABEL[kind]);
      onDone?.();
    } catch (error) {
      toast.error("Couldn't clear the flag", errorText(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="pad-resolve">
      <Segmented<PadResolution> value={kind} onChange={setKind} items={CHOICES} aria-label="How the debit is resolved" />
      {kind === "agreement" && (
        agreements.length ? (
          <Field label="Agreement" error={tried && !agreementId ? "Choose the agreement." : undefined}>
            <Select value={agreementId} onChange={setAgreementId} options={agreements.map((row) => ({ value: row._id, label: row.label }))} placeholder="Choose the agreement" />
          </Field>
        ) : (
          <p className="muted">No approved agreement is on file yet. {onRecordAgreement ? <button type="button" className="link-button" onClick={onRecordAgreement}>Record the agreement</button> : "Record it from Pre-authorized debits"}; once approved, debits it covers are cleared on their own.</p>
        )
      )}
      <Field label="Note" hint={NOTE_HINT[kind]} error={tried && !note.trim() ? "Add a note for the record." : undefined}>
        <textarea className="input" rows={2} value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} />
      </Field>
      <button type="button" className="btn btn--sm btn--accent pad-resolve__submit" disabled={busy || !canWrite} onClick={() => void submit()}>{kind === "disputed" ? "Record the dispute" : "Clear the flag"}</button>
    </div>
  );
}
