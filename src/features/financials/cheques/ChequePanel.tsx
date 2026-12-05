// The payment list styles (.batch-items) shared with payment batches.
import "../automation/financeWorkflow.css";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Ban, Check, OctagonX, Undo2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import { usePermissionedMutation } from "@/hooks/usePermissionedMutation";
import { RecordPanel } from "@/platform/record-engine";
import { Field, InspectorNote } from "@/components/ui";
import { Select } from "@/components/Select";
import { DatePicker } from "@/components/DatePicker";
import { Money } from "@/components/Money";
import { Modal } from "@/components/Modal";
import { StatusPill } from "@/components/StatusPill";
import { useToast } from "@/components/Toast";
import { formatDate, formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { chequeNumberProblem } from "../../../../shared/cheques";
import { financeRecordHref } from "../financeRecordLinks";
import { CHEQUE_STATUS_MEANING, errorText, type ChequeRegister, type ChequeRow } from "./types";
import { JournalEntryLink } from "../components/JournalNumber";

const SOURCE_LABEL: Record<string, string> = {
  bill_payment: "From a bill payment",
  payment_run: "From a payment run",
  claim: "From a claim reimbursement",
  manual: "Entered by hand",
  backfill: "Brought in from an earlier payment",
};

/** Where what a cheque pays opens. */
function applicationHref(app: ChequeRow["applications"][number]): string | null {
  if (app.billId) return financeRecordHref("bills", app.billId);
  if (app.expenseReportId) return financeRecordHref("expenseReports", app.expenseReportId);
  if (app.batchId) return financeRecordHref("paymentBatches", app.batchId);
  if (app.payableItemId) return "/app/payouts";
  return null;
}

/**
 * One cheque in the record panel: amount, number, payee, what it pays (each
 * linked), who signed it (two signing officers, chosen from the approval
 * rules' officers and the signing-authority register), its status, the
 * withdrawals that look like it clearing, and void, reissue, stop payment
 * and undo clearing.
 */
export function ChequePanel({ cheque, data, societyId, canWrite, onClose, onOpen }: {
  cheque: ChequeRow;
  data: ChequeRegister;
  societyId: string;
  canWrite: boolean;
  onClose: () => void;
  onOpen: (id: string) => void;
}) {
  const update = usePermissionedMutation(api.cheques.update, canWrite);
  const clear = usePermissionedMutation(api.cheques.clear, canWrite);
  const unclear = usePermissionedMutation(api.cheques.unclear, canWrite);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [ending, setEnding] = useState<null | "void" | "reissue" | "stop">(null);
  const [signers, setSigners] = useState<[string, string]>(["", ""]);
  const [memo, setMemo] = useState(cheque.memo ?? "");
  useEffect(() => {
    setSigners([cheque.signers[0]?.name ?? "", cheque.signers[1]?.name ?? ""]);
    setMemo(cheque.memo ?? "");
  }, [cheque._id, cheque.signers, cheque.memo]);

  const proposals = data.proposals.filter((row) => row.chequeId === cheque._id);
  const match = proposals.find((row) => row.kind === "match");
  const mismatch = proposals.find((row) => row.kind === "amount_differs");
  const outstanding = cheque.status === "issued";
  const options = data.signerOptions.map((signer) => ({ value: signer.name, label: signer.title ? `${signer.name} · ${signer.title}` : signer.name }));
  // A signer recorded earlier who no longer appears in the lists still shows.
  for (const signer of cheque.signers) if (!options.some((option) => option.value === signer.name)) options.push({ value: signer.name, label: signer.title ? `${signer.name} · ${signer.title}` : signer.name });
  const signersChanged = signers[0] !== (cheque.signers[0]?.name ?? "") || signers[1] !== (cheque.signers[1]?.name ?? "");

  const run = async (label: string, work: () => Promise<unknown>, success: string, description?: string) => {
    setBusy(true);
    try {
      await work();
      toast.success(success, description);
      return true;
    } catch (error) {
      toast.error(`Couldn't ${label}`, errorText(error));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveSigners = () => run("save the signers", () => update({
    id: cheque._id,
    signers: signers.filter(Boolean).map((name) => {
      const known = data.signerOptions.find((option) => option.name === name) ?? cheque.signers.find((signer) => signer.name === name);
      return { name, ...(known?.userId ? { userId: known.userId } : {}), ...(known?.title ? { title: known.title } : {}) };
    }),
  }), "Signers saved");

  const primaryAction = !canWrite ? null : outstanding && match ? (
    <button type="button" className="btn btn--accent" disabled={busy} onClick={() => void run("clear the cheque", () => clear({ id: cheque._id, financialTransactionId: match.transactionId }), `Cheque ${cheque.number} cleared`, "The withdrawal is reconciled against the payment already in the books.")}>
      <Check size={12} aria-hidden="true" /> Clear
    </button>
  ) : outstanding && cheque.displayStatus === "stale" ? (
    <button type="button" className="btn btn--accent" disabled={busy} onClick={() => setEnding("reissue")}>Void and reissue</button>
  ) : null;
  const secondaryActions = canWrite ? (
    <>
      {outstanding && cheque.displayStatus !== "stale" && <button type="button" className="btn" disabled={busy} onClick={() => setEnding("void")}><Ban size={12} aria-hidden="true" /> Void</button>}
      {cheque.status === "cleared" && <button type="button" className="btn" disabled={busy} onClick={() => void run("undo the clearing", () => unclear({ id: cheque._id }), "Outstanding again")}><Undo2 size={12} aria-hidden="true" /> Undo clearing</button>}
    </>
  ) : null;
  const menu = canWrite && outstanding ? [
    { id: "reissue", label: "Void and reissue…", disabled: busy, onSelect: () => setEnding("reissue") },
    { id: "stop", label: "Stop payment…", icon: <OctagonX size={14} />, destructive: true, disabled: busy, onSelect: () => setEnding("stop") },
  ] : [];

  return (
    <RecordPanel
      recordId={cheque._id}
      kind="Cheque"
      noun="cheque"
      title={`Cheque ${cheque.number}`}
      status={<StatusPill meaning={CHEQUE_STATUS_MEANING[cheque.displayStatus]}>{cheque.statusLabel}</StatusPill>}
      meta={`${cheque.payeeName} · ${formatDate(cheque.date)}`}
      onClose={onClose}
      menu={menu}
      primaryAction={primaryAction}
      secondaryActions={secondaryActions}
      className="cheque-panel"
    >
      <div className="claim-drawer__hero">
        <Money cents={cheque.amountCents} currency={cheque.currency} variant="hero" />
      </div>
      <dl className="claim-drawer__facts">
        <div><dt>Payable to</dt><dd>{cheque.payeeName}</dd></div>
        <div><dt>Cheque date</dt><dd>{formatDate(cheque.date)}</dd></div>
        <div><dt>Drawn on</dt><dd>{cheque.bankAccountName}</dd></div>
        {cheque.memo && <div><dt>Memo</dt><dd>{cheque.memo}</dd></div>}
        {cheque.clearedDate && <div><dt>Cleared</dt><dd>{formatDate(cheque.clearedDate)}{cheque.clearedTransactionId ? <> · <Link to={financeRecordHref("financialTransactions", cheque.clearedTransactionId) ?? "#"}>bank line</Link></> : null}</dd></div>}
        {outstanding && <div><dt>Stale-dated on</dt><dd>{formatDate(cheque.staleOn)}</dd></div>}
        {cheque.reissueOfId && <div><dt>Replaces</dt><dd><button type="button" className="link-button" onClick={() => onOpen(cheque.reissueOfId!)}>Cheque {cheque.reissueOfNumber ?? ""}</button></dd></div>}
        {cheque.reissuedAsId && <div><dt>Reissued as</dt><dd><button type="button" className="link-button" onClick={() => onOpen(cheque.reissuedAsId!)}>Cheque {cheque.reissuedAsNumber ?? ""}</button></dd></div>}
        <div><dt>Recorded</dt><dd>{SOURCE_LABEL[cheque.source] ?? "Recorded"}{cheque.createdByName && cheque.source !== "backfill" ? ` by ${cheque.createdByName}` : ""}</dd></div>
      </dl>

      {cheque.displayStatus === "stale" && (
        <InspectorNote tone="warn" title="Stale-dated">
          This cheque wasn't cleared within six months of its date, so the bank may refuse it. If the payee still has it, ask them
          to return it; then void it and write a new one ("Void and reissue"), which reopens what it paid and pays it again.
        </InspectorNote>
      )}
      {(cheque.status === "void" || cheque.status === "stopped") && (
        <InspectorNote tone="warn" title={cheque.status === "void" ? "Void" : "Payment stopped"}>
          {cheque.voidReason}{cheque.voidDate ? ` · ${formatDate(cheque.voidDate)}` : ""}{cheque.voidedByName ? ` · ${cheque.voidedByName}` : ""}
        </InspectorNote>
      )}
      {outstanding && match && (
        <InspectorNote title="Looks cleared">
          The bank withdrawal of {formatDate(match.date)} (“{match.description}”) carries this cheque's number and amount. Clear it to
          reconcile the withdrawal against this payment; nothing new is posted.
        </InspectorNote>
      )}
      {outstanding && mismatch && (
        <InspectorNote tone="warn" title="Same number, different amount">
          The withdrawal of {formatDate(mismatch.date)} (“{mismatch.description}”) carries this cheque's number but is for {formatMoney(mismatch.bankCents)},
          not {formatMoney(cheque.amountCents)}. It isn't matched. Check the cheque and the bank's image of it before going further.
        </InspectorNote>
      )}
      {outstanding && !cheque.inBooks && (
        <InspectorNote title="Not in the books">This cheque's payment wasn't posted to the books, so it won't show as an outstanding payment when reconciling.</InspectorNote>
      )}

      <section className="claim-drawer__section" aria-labelledby="cheque-pays-title">
        <h3 id="cheque-pays-title" className="claim-drawer__section-title">What it pays</h3>
        <ul className="batch-items">
          {cheque.applications.map((app, index) => {
            const href = applicationHref(app);
            return (
              <li key={`${app.billId ?? app.expenseReportId ?? app.itemKey ?? app.accountId ?? "app"}-${index}`} className="batch-items__item">
                <div className="batch-items__head">
                  <span className="batch-items__payee">{href ? <Link to={href}>{app.label ?? "Payment"}</Link> : app.label ?? "Payment"}</span>
                  <Money cents={app.amountCents} currency={cheque.currency} />
                </div>
                {app.batchId && <div className="batch-items__meta muted"><Link to={financeRecordHref("paymentBatches", app.batchId) ?? "#"}>Open the payment run</Link></div>}
              </li>
            );
          })}
        </ul>
        {(cheque.postedEntryId || cheque.voidEntryId) && (
          <p className="batch-items__meta muted">
            {cheque.postedEntryId ? <>In the books as <JournalEntryLink entryId={cheque.postedEntryId} fallback="its journal entry" /></> : null}
            {cheque.postedEntryId && cheque.voidEntryId ? " · " : null}
            {cheque.voidEntryId ? <>Voided by <JournalEntryLink entryId={cheque.voidEntryId} fallback="a reversing entry" /></> : null}
          </p>
        )}
      </section>

      <section className="claim-drawer__section" aria-labelledby="cheque-signers-title">
        <h3 id="cheque-signers-title" className="claim-drawer__section-title">Signed by</h3>
        {canWrite && cheque.status !== "void" ? (
          <div className="cheque-signers">
            {[0, 1].map((slot) => (
              <Field key={slot} label={slot === 0 ? "First signer" : "Second signer"}>
                <Select
                  value={signers[slot]}
                  onChange={(value) => setSigners(slot === 0 ? [value, signers[1]] : [signers[0], value])}
                  options={options.filter((option) => option.value !== signers[slot === 0 ? 1 : 0])}
                  placeholder="Choose a signing officer"
                  clearable
                  clearLabel="Nobody"
                  searchable={options.length > 8}
                  aria-label={slot === 0 ? "First signer" : "Second signer"}
                />
              </Field>
            ))}
            {signersChanged && <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void saveSigners()}>Save signers</button>}
            {!data.signerOptions.length && <p className="muted">Add officers to the approval rules or the signing-authority register to choose signers here.</p>}
          </div>
        ) : cheque.signers.length ? (
          <ul className="claim-drawer__votes">{cheque.signers.map((signer) => <li key={signer.name}>{signer.name}{signer.title ? <span className="muted"> · {signer.title}</span> : null}</li>)}</ul>
        ) : (
          <p className="muted">Not recorded.</p>
        )}
        <p className="claim-drawer__rule muted">Records who signed. Who may sign is set by your approval rules and signing authorities.</p>
      </section>

      {canWrite && cheque.status !== "void" && (
        <section className="claim-drawer__section" aria-labelledby="cheque-memo-title">
          <h3 id="cheque-memo-title" className="claim-drawer__section-title">Memo</h3>
          <div className="cheque-memo">
            <input className="input" value={memo} maxLength={300} onChange={(event) => setMemo(event.target.value)} aria-label="Memo" placeholder="What the cheque's memo line says" />
            {memo !== (cheque.memo ?? "") && <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void run("save the memo", () => update({ id: cheque._id, memo }), "Memo saved")}>Save</button>}
          </div>
        </section>
      )}

      <section className="claim-drawer__section" aria-labelledby="cheque-history-title">
        <h3 id="cheque-history-title" className="claim-drawer__section-title">History</h3>
        <ol className="claim-trail">
          {[...cheque.timeline].reverse().map((entry, index) => (
            <li key={`${entry.atISO}-${index}`} className={`claim-trail__item claim-trail__item--${entry.kind}`}>
              <span className="claim-trail__dot" aria-hidden="true" />
              <span>
                {entry.label}{entry.actorName ? <span className="muted"> · {entry.actorName}</span> : null}
                <span className="claim-trail__time muted"> · {formatDateTime(entry.atISO)}</span>
              </span>
            </li>
          ))}
        </ol>
      </section>

      {ending && <EndChequeDialog cheque={cheque} data={data} mode={ending} canWrite={canWrite} societyId={societyId} onClose={() => setEnding(null)} onDone={(newId) => { setEnding(null); if (newId) onOpen(newId); }} />}
    </RecordPanel>
  );
}

/** Void (optionally reissue) or stop payment: why, on what date, and the new cheque's number. */
function EndChequeDialog({ cheque, data, mode, canWrite, onClose, onDone }: {
  cheque: ChequeRow;
  data: ChequeRegister;
  mode: "void" | "reissue" | "stop";
  canWrite: boolean;
  societyId: string;
  onClose: () => void;
  onDone: (newId: string | null) => void;
}) {
  const voidCheque = usePermissionedMutation(api.cheques.voidCheque, canWrite);
  const stop = usePermissionedMutation(api.cheques.stop, canWrite);
  const toast = useToast();
  const account = data.accounts.find((row) => row._id === cheque.bankAccountId);
  const [reason, setReason] = useState(mode === "reissue" && cheque.displayStatus === "stale" ? "Stale-dated" : "");
  const [date, setDate] = useState(data.today);
  const [reissue, setReissue] = useState(mode === "reissue");
  const [number, setNumber] = useState(account?.nextNumber ?? "");
  const [newDate, setNewDate] = useState(data.today);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const numberProblem = reissue ? chequeNumberProblem(number) : null;
  const stopping = mode === "stop";
  const opens = cheque.applications.some((app) => app.billId || app.expenseReportId) ? " The bill or claim it paid is owed again." : " Its entry in the books is reversed.";

  const submit = async () => {
    setTried(true);
    if (!reason.trim() || numberProblem) return;
    setBusy(true);
    try {
      const result = stopping
        ? await stop({ id: cheque._id, reason: reason.trim(), date })
        : await voidCheque({ id: cheque._id, reason: reason.trim(), date, ...(reissue ? { reissueNumber: number.trim(), reissueDate: newDate } : {}) });
      toast.success(stopping ? "Payment stopped" : reissue ? `Cheque ${cheque.number} void, reissued as ${number.trim()}` : `Cheque ${cheque.number} void`);
      onDone(typeof result === "string" ? result : null);
    } catch (error) {
      toast.error(stopping ? "Couldn't stop payment" : "Couldn't void the cheque", errorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={stopping ? `Stop payment on cheque ${cheque.number}?` : reissue ? `Void and reissue cheque ${cheque.number}` : `Void cheque ${cheque.number}?`}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className={`btn ${stopping ? "btn--danger" : "btn--accent"}`} disabled={busy} onClick={() => void submit()}>
            {stopping ? "Stop payment" : reissue ? "Void and reissue" : "Void cheque"}
          </button>
        </>
      }
    >
      <p className="muted">
        {stopping ? "Record a stop-payment order you placed with the bank (banks usually charge a fee)." : "Void a cheque that was spoiled, lost or never sent, so its number stays accounted for."}
        {opens}
      </p>
      <div className="cheque-end-form">
        <Field label="Why" error={tried && !reason.trim() ? "Say why." : undefined}>
          <input className="input" value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} placeholder={stopping ? "Lost in the mail" : "Written for the wrong amount"} />
        </Field>
        <Field label={stopping ? "Stopped on" : "Void as of"}>
          <DatePicker value={date} clearable={false} onChange={(value) => value && setDate(value)} />
        </Field>
        {!stopping && (
          <label className="check-row">
            <input type="checkbox" checked={reissue} onChange={(event) => setReissue(event.target.checked)} /> Write a new cheque for the same payment
          </label>
        )}
        {!stopping && reissue && (
          <>
            <Field label="New cheque number" hint={account?.nextNumber ? `The next number on ${account.name} is ${account.nextNumber}.` : undefined} error={tried ? numberProblem ?? undefined : undefined}>
              <input className="input" inputMode="numeric" value={number} maxLength={12} onChange={(event) => setNumber(event.target.value)} />
            </Field>
            <Field label="New cheque date">
              <DatePicker value={newDate} clearable={false} onChange={(value) => value && setNewDate(value)} />
            </Field>
          </>
        )}
      </div>
    </Modal>
  );
}
