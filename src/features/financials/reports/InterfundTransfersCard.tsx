import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { ArrowRight, PlusCircle } from "lucide-react";
import { api } from "@/lib/convexApi";
import { Badge, Drawer, Field } from "../../../components/ui";
import { Select } from "../../../components/Select";
import { DatePicker } from "../../../components/DatePicker";
import { Money } from "../../../components/Money";
import { useToast } from "../../../components/Toast";
import { useConfirm } from "../../../components/Modal";
import { formatDate } from "../../../lib/format";
import { parseMoneyInput } from "../../../lib/money";
import { todayDateOnly } from "../../../../shared/dateOnly";
import { FUND_CLASS_LABELS, fundClassOf } from "../../../../shared/fundStatements";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import type { ReportContext } from "./types";

type Transfer = {
  _id: string;
  date: string;
  fromFundId?: string;
  toFundId?: string;
  amountCents: number;
  reason: string;
  fromAccountId: string;
  toAccountId: string;
  status: "draft" | "approved" | "posted" | "void";
  approvalLabel: string | null;
};
type Defaults = { equityAccounts: Array<{ _id: string; code: string | null; name: string }>; unrestrictedAccountId: string | null; restrictedAccountId: string | null };
type Motion = { _id: string; title?: string; text: string; outcome?: string };
type Resolution = { _id: string; title: string; completedAtISO?: string };

const UNRESTRICTED = "unrestricted";
const STATUS_TONE = { draft: "neutral", approved: "info", posted: "success", void: "gray" } as const;
const STATUS_LABEL = { draft: "Waiting for approval", approved: "Approved", posted: "Posted", void: "Void" } as const;

function errorText(error: unknown) {
  if (error && typeof error === "object" && "data" in error && typeof (error as { data?: unknown }).data === "string") return (error as { data: string }).data;
  return error instanceof Error ? error.message.replace(/^.*Uncaught Error: /, "").split("\n")[0] : "Try again.";
}

/** Transfers of net assets between funds: drafted, approved by the board, then posted to the books. */
export function InterfundTransfersCard({ context }: { context: ReportContext }) {
  const { canWrite } = useFinancePermissions();
  const transfers = useQuery(api.fundAccounting.interfundTransfers, { societyId: context.societyId }) as Transfer[] | undefined;
  const defaults = useQuery(api.fundAccounting.interfundDefaults, { societyId: context.societyId }) as Defaults | undefined;
  const post = useMutation(api.fundAccounting.postInterfundTransfer);
  const voidTransfer = useMutation(api.fundAccounting.voidInterfundTransfer);
  const toast = useToast();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<Transfer | "new" | null>(null);
  const [approving, setApproving] = useState<Transfer | null>(null);
  const fundName = (id?: string) => (id ? context.fundNames.get(id) ?? "Removed fund" : "Unrestricted");

  const run = async (label: string, action: () => Promise<unknown>) => {
    try {
      await action();
      toast.success(label);
    } catch (error) {
      toast.error("That didn't work", errorText(error));
    }
  };

  return (
    <section className="card fund-transfers" aria-labelledby="fund-transfers-title">
      <div className="card__head">
        <h2 className="card__title" id="fund-transfers-title">Transfers between funds</h2>
        {canWrite && (
          <button type="button" className="btn-action" onClick={() => setEditing("new")}>
            <PlusCircle size={12} /> New transfer
          </button>
        )}
      </div>
      <div className="card__body">
        <p className="muted fund-transfers__intro">
          Moving money between funds needs the board's approval. Record the approval, then post the transfer; it shows in the statement of changes in net assets.
        </p>
        {transfers === undefined ? (
          <p className="muted">Loading transfers…</p>
        ) : transfers.length === 0 ? (
          <p className="muted">No transfers between funds yet.</p>
        ) : (
          <ul className="fund-transfers__list">
            {transfers.map((transfer) => (
              <li key={transfer._id} className="fund-transfers__item">
                <div className="fund-transfers__main">
                  <span className="fund-transfers__route">
                    <span>{fundName(transfer.fromFundId)}</span>
                    <ArrowRight size={12} aria-label="to" />
                    <span>{fundName(transfer.toFundId)}</span>
                  </span>
                  <span className="fund-transfers__meta">{formatDate(transfer.date)} · {transfer.reason}</span>
                  {transfer.approvalLabel && <span className="fund-transfers__meta">Approved by {transfer.approvalLabel}</span>}
                </div>
                <Money cents={transfer.amountCents} currency="CAD" className="fund-transfers__amount" />
                <Badge tone={STATUS_TONE[transfer.status]}>{STATUS_LABEL[transfer.status]}</Badge>
                {canWrite && transfer.status !== "void" && (
                  <div className="fund-transfers__actions">
                    {transfer.status === "draft" && <button type="button" className="btn btn--sm" onClick={() => setEditing(transfer)}>Edit</button>}
                    {(transfer.status === "draft" || transfer.status === "approved") && <button type="button" className="btn btn--sm" onClick={() => setApproving(transfer)}>{transfer.status === "approved" ? "Change approval" : "Record approval"}</button>}
                    {transfer.status === "approved" && (
                      <button type="button" className="btn btn--sm btn--accent" onClick={() => void run("Transfer posted", () => post({ societyId: context.societyId, id: transfer._id }))}>Post</button>
                    )}
                    <button
                      type="button"
                      className="btn btn--sm btn--ghost"
                      onClick={async () => {
                        const ok = await confirm({ title: "Void this transfer?", message: transfer.status === "posted" ? "Its journal entry is voided too, so the money is back in the original fund." : "The transfer is kept on record as void.", confirmLabel: "Void transfer", tone: "danger" });
                        if (ok) await run("Transfer voided", () => voidTransfer({ societyId: context.societyId, id: transfer._id }));
                      }}
                    >
                      Void
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <TransferDrawer open={editing !== null} transfer={editing === "new" ? null : editing} context={context} defaults={defaults} onClose={() => setEditing(null)} />
      <ApprovalDrawer transfer={approving} context={context} onClose={() => setApproving(null)} />
    </section>
  );
}

function TransferDrawer({ open, transfer, context, defaults, onClose }: { open: boolean; transfer: Transfer | null; context: ReportContext; defaults: Defaults | undefined; onClose: () => void }) {
  const save = useMutation(api.fundAccounting.saveInterfundTransfer);
  const toast = useToast();
  const [draft, setDraft] = useState({ date: todayDateOnly(), from: UNRESTRICTED, to: "", amount: "", reason: "", fromAccountId: "", toAccountId: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const accountFor = (fund: string) => (fund === UNRESTRICTED ? defaults?.unrestrictedAccountId : defaults?.restrictedAccountId) ?? defaults?.equityAccounts[0]?._id ?? "";
  useEffect(() => {
    if (!open) return;
    setError(null);
    setDraft(transfer
      ? { date: transfer.date, from: transfer.fromFundId ?? UNRESTRICTED, to: transfer.toFundId ?? UNRESTRICTED, amount: (transfer.amountCents / 100).toFixed(2), reason: transfer.reason, fromAccountId: transfer.fromAccountId, toAccountId: transfer.toAccountId }
      : { date: todayDateOnly(), from: UNRESTRICTED, to: "", amount: "", reason: "", fromAccountId: accountFor(UNRESTRICTED), toAccountId: "" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, transfer?._id]);
  const fundOptions = useMemo(() => [
    { value: UNRESTRICTED, label: "Unrestricted" },
    ...context.funds.filter((fund) => (fund.status ?? "active") === "active").map((fund) => ({ value: String(fund._id), label: `${fund.name} (${FUND_CLASS_LABELS[fundClassOf({ _id: String(fund._id), name: fund.name, fundClass: fund.fundClass })].toLowerCase()})` })),
  ], [context.funds]);
  const accountOptions = (defaults?.equityAccounts ?? []).map((account) => ({ value: account._id, label: `${account.code ? `${account.code} ` : ""}${account.name}` }));
  const fromFund = context.funds.find((fund) => String(fund._id) === draft.from);
  const endowmentOut = fromFund && fundClassOf({ _id: String(fromFund._id), name: fromFund.name, fundClass: fromFund.fundClass }) === "endowment";
  const submit = async () => {
    const amountCents = parseMoneyInput(draft.amount);
    if (!draft.to) return setError("Choose the fund the money goes to.");
    if (!amountCents || amountCents <= 0) return setError("Enter the amount to transfer.");
    if (!draft.reason.trim()) return setError("Say why the money is moving.");
    if (!draft.fromAccountId || !draft.toAccountId) return setError("Choose the net-asset accounts. Add an equity account to the chart of accounts if there is none.");
    setBusy(true);
    try {
      await save({
        societyId: context.societyId,
        id: transfer?._id,
        date: draft.date,
        fromFundId: draft.from === UNRESTRICTED ? undefined : draft.from,
        toFundId: draft.to === UNRESTRICTED ? undefined : draft.to,
        amountCents,
        reason: draft.reason,
        fromAccountId: draft.fromAccountId,
        toAccountId: draft.toAccountId,
      });
      toast.success(transfer ? "Transfer updated" : "Transfer saved", "Record the board's approval next.");
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={transfer ? "Edit transfer between funds" : "New transfer between funds"}
      className="fund-transfer-drawer"
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn btn--accent" disabled={busy} onClick={() => void submit()}>{transfer ? "Save" : "Save transfer"}</button></>}
    >
      <Field label="Date" required><DatePicker value={draft.date} clearable={false} onChange={(date) => setDraft({ ...draft, date })} /></Field>
      <Field label="From fund" required>
        <Select value={draft.from} onChange={(from) => setDraft({ ...draft, from, fromAccountId: accountFor(from) })} options={fundOptions} aria-label="From fund" />
      </Field>
      <Field label="To fund" required>
        <Select value={draft.to} placeholder="Choose a fund" onChange={(to) => setDraft({ ...draft, to, toAccountId: accountFor(to) })} options={fundOptions.filter((option) => option.value !== draft.from)} aria-label="To fund" />
      </Field>
      {endowmentOut && <p className="books-report__note books-report__note--warn">Endowment money is usually kept permanently. Check the donor's terms before moving it out.</p>}
      <Field label="Amount" required><input className="input" inputMode="decimal" placeholder="$0.00" value={draft.amount} onChange={(event) => setDraft({ ...draft, amount: event.target.value })} /></Field>
      <Field label="Reason" required hint="Shown on the journal entry and the statement notes.">
        <textarea className="input" rows={2} value={draft.reason} onChange={(event) => setDraft({ ...draft, reason: event.target.value })} />
      </Field>
      <details className="fund-transfer-drawer__accounts">
        <summary>Net-asset accounts</summary>
        <Field label="Taken from account"><Select value={draft.fromAccountId} onChange={(fromAccountId) => setDraft({ ...draft, fromAccountId })} options={accountOptions} aria-label="Taken from account" /></Field>
        <Field label="Added to account"><Select value={draft.toAccountId} onChange={(toAccountId) => setDraft({ ...draft, toAccountId })} options={accountOptions} aria-label="Added to account" /></Field>
      </details>
      {error && <p className="field__error" role="alert">{error}</p>}
    </Drawer>
  );
}

function ApprovalDrawer({ transfer, context, onClose }: { transfer: Transfer | null; context: ReportContext; onClose: () => void }) {
  const approve = useMutation(api.fundAccounting.approveInterfundTransfer);
  const motions = useQuery(api.motions.list, transfer ? { societyId: context.societyId } : "skip") as Motion[] | undefined;
  const resolutions = useQuery(api.writtenResolutions.list, transfer ? { societyId: context.societyId } : "skip") as Resolution[] | undefined;
  const toast = useToast();
  const [choice, setChoice] = useState({ motionId: "", resolutionId: "", note: "" });
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setChoice({ motionId: "", resolutionId: "", note: "" });
    setError(null);
  }, [transfer?._id]);
  const carried = (motions ?? []).filter((motion) => motion.outcome === "Carried");
  const completed = (resolutions ?? []).filter((resolution) => resolution.completedAtISO);
  const submit = async () => {
    if (!transfer) return;
    try {
      await approve({ societyId: context.societyId, id: transfer._id, motionId: choice.motionId || undefined, resolutionId: choice.resolutionId || undefined, note: choice.note || undefined });
      toast.success("Approval recorded", "You can post the transfer now.");
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    }
  };
  return (
    <Drawer
      open={transfer !== null}
      onClose={onClose}
      title="Record the board's approval"
      className="fund-transfer-drawer"
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn btn--accent" onClick={() => void submit()}>Record approval</button></>}
    >
      <p className="muted">Link the motion the board passed or the written resolution directors signed. If the approval isn't in Societyer, note where it was made.</p>
      <Field label="Motion" hint={carried.length ? "Motions that carried." : "No carried motions yet."}>
        <Select value={choice.motionId} clearable clearLabel="No motion" placeholder="Choose a motion" searchable onChange={(motionId) => setChoice({ ...choice, motionId })} options={carried.map((motion) => ({ value: motion._id, label: motion.title || motion.text.slice(0, 90) }))} aria-label="Motion" />
      </Field>
      <Field label="Written resolution" hint={completed.length ? "Completed written resolutions." : "No completed written resolutions yet."}>
        <Select value={choice.resolutionId} clearable clearLabel="No resolution" placeholder="Choose a resolution" searchable onChange={(resolutionId) => setChoice({ ...choice, resolutionId })} options={completed.map((resolution) => ({ value: resolution._id, label: resolution.title }))} aria-label="Written resolution" />
      </Field>
      <Field label="Note" hint="For example: Approved at the board meeting of June 12, minute 7.">
        <input className="input" value={choice.note} onChange={(event) => setChoice({ ...choice, note: event.target.value })} />
      </Field>
      {error && <p className="field__error" role="alert">{error}</p>}
    </Drawer>
  );
}
