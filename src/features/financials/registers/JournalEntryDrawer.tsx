import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Ban, Copy, Lock, Pencil, Undo2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Badge, Field, SkeletonRows, type ToneVariant } from "../../../components/ui";
import { RecordPanel } from "@/platform/record-engine";
import { Money } from "../../../components/Money";
import { Modal, usePrompt } from "../../../components/Modal";
import { DatePicker } from "../../../components/DatePicker";
import { useToast } from "../../../components/Toast";
import { formatDate, formatDateTime } from "../../../lib/format";
import { useSociety } from "../../../hooks/useSociety";
import { LedgerHistory } from "../components/LedgerHistory";
import { booksErrorMessage } from "../settings/booksSettings";
import { REVIEW_FLAG_HINT, REVIEW_FLAG_LABEL, accountRefLabel, entryLockReason, humanise, isEditableSource, sourceLabel } from "./registerModel";
import type { JournalRecord } from "./registerRecords";
import type { JournalLinkOptions } from "./useJournalLinkOptions";
import { JournalAttachmentList, JournalAttachmentsField, useDocumentTitles } from "./JournalAttachmentsField";
import { nextPeriodStart } from "../reports/reportPeriods";
import { JournalEntryLink, JournalNumber } from "../components/JournalNumber";

/** One line of `accounting.journalEntry` (the Convex wrapper is typed `any`). */
export type JournalLineDetail = {
  _id: string;
  accountId: string;
  side: "debit" | "credit";
  amountCents: number;
  description?: string;
  programCode?: string;
  fundRestrictionId?: string;
  counterpartyId?: string;
  grantId?: string;
  financialTransactionId?: string;
  transactionCandidateId?: string;
  documentIds?: string[];
  tagIds?: string[];
};

export type JournalEntryDetail = {
  _id: string;
  date: string;
  memo: string;
  status: string;
  source: string;
  fiscalYear?: string;
  entryNumber?: string;
  reference?: string;
  basis?: string;
  createdAtISO?: string;
  postedAtISO?: string;
  voidedAtISO?: string;
  /** Names from `accounting.journalEntry` (null when unknown, as on older entries). */
  createdByName?: string | null;
  postedByName?: string | null;
  sourceDocumentIds?: string[];
  /** Set on a reversing entry, and on the entry it reversed. */
  reversesEntryId?: string;
  reversedByEntryId?: string;
  lines: JournalLineDetail[];
};

export type AccountLookup = ReadonlyMap<string, { code?: string | null; name: string; currency?: string | null }>;

export const STATUS_TONE: Record<string, ToneVariant> = { posted: "success", draft: "warn", void: "neutral" };
const BASIS_LABEL: Record<string, string> = { both: "Cash and accrual", "accrual-only": "Accrual only", "cash-only": "Cash only" };


/**
 * Reverse a posted entry on a chosen date (the first day of the next month
 * by default, the usual accrual reversal) with a reason for the audit trail.
 */
function ReverseEntryDialog({ entryDate, closeDate, busy, onCancel, onReverse }: {
  entryDate: string;
  closeDate: string | null;
  busy: boolean;
  onCancel: () => void;
  onReverse: (date: string, reason: string) => void;
}) {
  const [date, setDate] = useState(() => nextPeriodStart(entryDate));
  const [reason, setReason] = useState("");
  const problem = !date
    ? "Choose the reversal date."
    : date < entryDate
      ? "A reversal can't be dated before the entry it reverses."
      : closeDate && date <= closeDate
        ? `The books are closed through ${formatDate(closeDate)}. Choose a later date.`
        : null;
  return (
    <Modal
      open
      onClose={onCancel}
      title="Reverse this journal entry?"
      size="sm"
      footer={
        <>
          <button type="button" className="btn" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn btn--accent" disabled={busy || Boolean(problem) || reason.trim().length < 3} onClick={() => onReverse(date, reason.trim())}>
            Reverse entry
          </button>
        </>
      }
    >
      <p className="muted books-register__note">
        A new entry on the date you choose swaps every debit and credit, so the two cancel out from then on. The original
        stays as it was. Accruals are usually reversed on the first day of the next period.
      </p>
      <Field label="Reversal date" error={problem ?? undefined} hint={`Suggested: ${formatDate(nextPeriodStart(entryDate))}, the start of the next month.`}>
        <DatePicker value={date} min={entryDate} onChange={setDate} clearable={false} />
      </Field>
      <Field label="Why it's being reversed" required>
        <input className="input" value={reason} placeholder="e.g. Accrual reverses when the bill arrives" onChange={(event) => setReason(event.target.value)} />
      </Field>
    </Modal>
  );
}

/**
 * One journal entry: its header facts (who created and posted it, and when),
 * lines with fund, program, counterparty, grant and reporting tags, totals and
 * attachments. Manual entries and adjustments in open periods can be edited,
 * voided or reversed on a chosen date from here; others say why not. Any entry
 * can be duplicated into a new one.
 */
export function JournalEntryDrawer({ record, accounts, links, canWrite, closeDate, onEdit, onDuplicate, onClose }: {
  record: JournalRecord;
  accounts: AccountLookup;
  links: JournalLinkOptions;
  canWrite: boolean;
  closeDate: string | null;
  onEdit: (entry: JournalEntryDetail) => void;
  /** Start a new entry from this one. */
  onDuplicate?: (entry: JournalEntryDetail) => void;
  onClose: () => void;
}) {
  const entry = useQuery(api.accounting.journalEntry, { id: record.entryId as Id<"journalEntries"> }) as JournalEntryDetail | null | undefined;
  const voidEntry = useMutation(api.accounting.voidJournalEntry);
  const reverseEntry = useMutation(api.accounting.reverseJournalEntry);
  const setAttachments = useMutation(api.accounting.setJournalEntryAttachments);
  const society = useSociety();
  const documents = useDocumentTitles(society?._id);
  const [reverseOpen, setReverseOpen] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const prompt = usePrompt();
  const toast = useToast();
  const [voiding, setVoiding] = useState(false);
  const [reversing, setReversing] = useState(false);

  const lockReason = entryLockReason(record, closeDate ? formatDate(closeDate) : null);
  const blocked = !canWrite ? "You need finance edit access to change journal entries." : lockReason;
  const currency = record.currency ?? undefined;

  const runVoid = async () => {
    const reason = await prompt({
      title: "Void this journal entry?",
      message: "Its lines stop counting in every report. The entry stays in the register, marked void. Add a reason for the audit trail if you like.",
      placeholder: "Reason (optional)",
      confirmLabel: "Void entry",
      required: false,
    });
    if (reason === null) return;
    setVoiding(true);
    try {
      await voidEntry({ id: record.entryId as Id<"journalEntries">, reason: reason.trim() || undefined });
      toast.success("Journal entry voided");
    } catch (error) {
      toast.error("Journal entry not voided", booksErrorMessage(error));
    } finally {
      setVoiding(false);
    }
  };

  // A posted manual entry or adjustment can always be undone by a reversing
  // entry in an open period, even once its own period is closed: that is the
  // correction the change log prefers over editing a closed period.
  const reverseBlocked = !entry
    ? "Loading the entry…"
    : entry.status !== "posted"
      ? "Only a posted entry can be reversed."
      : !isEditableSource(entry.source)
        ? `Posted from ${sourceLabel(entry.source).toLowerCase()}. Undo it where it came from.`
        : entry.reversedByEntryId
          ? "This entry has already been reversed."
          : null;

  const runReverse = async (date: string, reason: string) => {
    setReversing(true);
    try {
      await reverseEntry({ id: record.entryId as Id<"journalEntries">, date, reason });
      toast.success("Reversing entry posted", `Dated ${formatDate(date)}.`);
      setReverseOpen(false);
    } catch (error) {
      toast.error("Entry not reversed", booksErrorMessage(error));
    } finally {
      setReversing(false);
    }
  };

  const saveAttachments = async (next: string[]) => {
    setAttaching(true);
    try {
      await setAttachments({ id: record.entryId as Id<"journalEntries">, sourceDocumentIds: next as Id<"documents">[] });
    } catch (error) {
      toast.error("Attachments not saved", booksErrorMessage(error));
    } finally {
      setAttaching(false);
    }
  };
  const attachmentIds = (entry?.sourceDocumentIds ?? []).map(String);
  const lineDocumentIds = [...new Set((entry?.lines ?? []).flatMap((line) => line.documentIds ?? []).map(String))].filter((id) => !attachmentIds.includes(id));

  const debitTotal = entry ? entry.lines.reduce((sum, line) => sum + (line.side === "debit" ? line.amountCents : 0), 0) : 0;
  const creditTotal = entry ? entry.lines.reduce((sum, line) => sum + (line.side === "credit" ? line.amountCents : 0), 0) : 0;

  return (
    <RecordPanel
      recordId={String(record._id)}
      kind="Journal entry"
      noun="entry"
      title={record.memo}
      titleText={record.entryNumber ? `${record.entryNumber} ${record.memo}` : record.memo}
      status={<Badge tone={STATUS_TONE[record.status] ?? "neutral"}>{humanise(record.status)}</Badge>}
      meta={record.entryNumber ? <><JournalNumber number={record.entryNumber} /> · {formatDate(record.date)}</> : formatDate(record.date)}
      onClose={onClose}
      footerNote={blocked && canWrite ? blocked : undefined}
      primaryAction={canWrite ? (
        <button type="button" className="btn btn--accent" disabled={Boolean(blocked) || !entry} title={blocked ?? undefined} onClick={() => entry && onEdit(entry)}>
          <Pencil size={12} aria-hidden="true" /> Edit
        </button>
      ) : null}
      secondaryActions={canWrite ? (
        <>
          {isEditableSource(record.source) && record.status === "posted" && (
            <button type="button" className="btn" disabled={Boolean(reverseBlocked) || reversing} title={reverseBlocked ?? undefined} onClick={() => setReverseOpen(true)}>
              <Undo2 size={12} aria-hidden="true" /> Reverse
            </button>
          )}
          {onDuplicate && (
            <button type="button" className="btn" disabled={!entry} onClick={() => entry && onDuplicate(entry)}>
              <Copy size={12} aria-hidden="true" /> Duplicate
            </button>
          )}
        </>
      ) : null}
      menu={canWrite ? [
        { id: "void", label: "Void entry…", icon: <Ban size={14} />, destructive: true, disabled: Boolean(blocked) || voiding, onSelect: () => void runVoid() },
      ] : undefined}
    >
      <div className="books-register__badges">
        <Badge>{sourceLabel(record.source)}</Badge>
        {record.locked && <Badge tone="info"><Lock size={10} aria-hidden="true" /> Closed period</Badge>}
        {record.reviewFlags.map((flag) => (
          <span key={flag} title={REVIEW_FLAG_HINT[flag]}><Badge tone="warn">{REVIEW_FLAG_LABEL[flag] ?? humanise(flag)}</Badge></span>
        ))}
      </div>
      <dl className="books-register__facts">
        <div><dt>Date</dt><dd>{formatDate(record.date)}</dd></div>
        <div><dt>Amount</dt><dd><Money cents={record.amountCents} currency={currency} /></dd></div>
        {record.reference && <div><dt>Reference</dt><dd>{record.reference}</dd></div>}
        {entry?.fiscalYear && <div><dt>Fiscal year</dt><dd>{entry.fiscalYear}</dd></div>}
        <div><dt>Basis</dt><dd>{BASIS_LABEL[record.basis] ?? humanise(record.basis)}</dd></div>
        {(entry?.createdAtISO ?? record.createdAtISO) && (
          <div><dt>Created</dt><dd>{entry?.createdByName ? `${entry.createdByName}, ` : ""}{formatDateTime(entry?.createdAtISO ?? record.createdAtISO ?? "")}</dd></div>
        )}
        {entry?.postedAtISO && <div><dt>Posted</dt><dd>{entry.postedByName ? `${entry.postedByName}, ` : ""}{formatDateTime(entry.postedAtISO)}</dd></div>}
        {entry?.voidedAtISO && <div><dt>Voided</dt><dd>{formatDateTime(entry.voidedAtISO)}</dd></div>}
        {entry?.reversedByEntryId && <div><dt>Reversed by</dt><dd><JournalEntryLink entryId={entry.reversedByEntryId} fallback="The reversing entry" /></dd></div>}
        {entry?.reversesEntryId && <div><dt>Reverses</dt><dd><JournalEntryLink entryId={entry.reversesEntryId} fallback="The original entry" /></dd></div>}
      </dl>
      {lockReason && !canWrite && <p className="muted books-register__note">{lockReason}</p>}

      <h3 className="books-register__section-title">Lines</h3>
      {entry === undefined ? (
        <SkeletonRows rows={3} columns={4} />
      ) : entry === null ? (
        <p className="muted">This entry is no longer available.</p>
      ) : (
        <div className="books-register__lines">
          <table className="table table--report">
            <thead>
              <tr>
                <th scope="col">Account</th>
                <th scope="col" className="num">Debit</th>
                <th scope="col" className="num">Credit</th>
              </tr>
            </thead>
            <tbody>
              {entry.lines.map((line) => {
                const account = accounts.get(String(line.accountId));
                return (
                  <tr key={line._id}>
                    <td className="books-register__line-account">
                      <span>{account ? accountRefLabel({ code: account.code ?? undefined, name: account.name }) : <span className="muted">Unknown account</span>}</span>
                      {line.description && <span className="books-register__line-description muted">{line.description}</span>}
                      <LineTags line={line} links={links} />
                    </td>
                    <td className="num">{line.side === "debit" ? <Money cents={line.amountCents} currency={account?.currency ?? currency} /> : null}</td>
                    <td className="num">{line.side === "credit" ? <Money cents={line.amountCents} currency={account?.currency ?? currency} /> : null}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Total</th>
                <td className="num"><Money cents={debitTotal} currency={currency} /></td>
                <td className="num"><Money cents={creditTotal} currency={currency} /></td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <h3 className="books-register__section-title">Attachments</h3>
      {entry && society?._id && canWrite ? (
        <JournalAttachmentsField societyId={society._id} value={attachmentIds} onChange={(next) => void saveAttachments(next)} disabled={attaching} memo={entry.memo} />
      ) : attachmentIds.length === 0 && lineDocumentIds.length === 0 ? (
        <p className="muted books-register__note">No documents attached.</p>
      ) : null}
      {!canWrite && <JournalAttachmentList ids={attachmentIds} titleOf={documents.titleOf} />}
      {lineDocumentIds.length > 0 && (
        <>
          <p className="muted books-register__note">On the lines:</p>
          <JournalAttachmentList ids={lineDocumentIds} titleOf={documents.titleOf} />
        </>
      )}
      {society?._id && <LedgerHistory societyId={society._id} recordTable="journalEntries" recordId={record.entryId} />}
      {reverseOpen && entry && (
        <ReverseEntryDialog entryDate={entry.date} closeDate={closeDate} busy={reversing} onCancel={() => setReverseOpen(false)} onReverse={(date, reason) => void runReverse(date, reason)} />
      )}
    </RecordPanel>
  );
}

function LineTags({ line, links }: { line: JournalLineDetail; links: JournalLinkOptions }) {
  const tags = [
    line.fundRestrictionId ? `Fund: ${links.fundLabel.get(String(line.fundRestrictionId)) ?? "Restricted fund"}` : null,
    line.programCode ? `Program: ${line.programCode}` : null,
    line.counterpartyId ? links.counterpartyLabel.get(String(line.counterpartyId)) ?? "Counterparty" : null,
    line.grantId ? `Grant: ${links.grantLabel.get(String(line.grantId)) ?? "Grant"}` : null,
    ...(line.tagIds ?? []).map((tagId) => links.tagLabel(String(tagId)) ?? "Removed tag"),
  ].filter((tag): tag is string => Boolean(tag));
  if (tags.length === 0) return null;
  return (
    <span className="books-register__tags">
      {tags.map((tag) => <span key={tag} className="books-register__tag" title={tag}><Badge>{tag}</Badge></span>)}
    </span>
  );
}
