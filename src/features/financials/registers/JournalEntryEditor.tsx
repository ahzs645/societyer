import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Field } from "../../../components/ui";
import { SaveAndAddButton, useSaveAndAddShortcut } from "../../../components/SaveAndAddAnother";
import { DatePicker } from "../../../components/DatePicker";
import { Select } from "../../../components/Select";
import { useConfirm } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { GridDrawer, isBlankRow, newRowKey, useBeforeUnloadGuard } from "../../../components/EditableGrid";
import { todayDateOnly } from "../../../../shared/dateOnly";
import { isJournalBasis, type JournalBasis } from "../../../../shared/booksReports";
import { fiscalYearOfDate } from "../../../../shared/fiscalYearWindow";
import { booksErrorMessage, useBooksSettings } from "../settings/booksSettings";
import { formatPeriodRange } from "../reports/reportPeriods";
import { JournalLinesGrid, blankJournalRow, tagColumnKey, useJournalLinesGrid, type JournalGridRow } from "../components/JournalLinesGrid";
import { JournalAttachmentsField } from "./JournalAttachmentsField";
import type { JournalEntryDetail, JournalLineDetail } from "./JournalEntryDrawer";
import type { JournalLinkOptions } from "./useJournalLinkOptions";

/** The account fields the lines grid reads for its account picker. */
export type GridAccount = { _id: string; code?: string | null; name: string; accountType: string; archivedAtISO?: string | null };

type EntryForm = { date: string; memo: string; allowClosed: boolean; basis: JournalBasis; sourceDocumentIds: string[] };

/** Line fields the grid doesn't show, carried through an edit so saving keeps them. */
type LineExtras = Pick<JournalLineDetail, "documentIds" | "financialTransactionId" | "transactionCandidateId">;

export const BASIS_OPTIONS: Array<{ value: JournalBasis; label: string; hint: string }> = [
  { value: "both", label: "Cash and accrual", hint: "Counts in every report. Most entries." },
  { value: "accrual-only", label: "Accrual only", hint: "Accruals and prepaids: left out of cash-basis reports." },
  { value: "cash-only", label: "Cash only", hint: "Counts only in cash-basis reports." },
];

/** The form for an entry being edited, a copy being duplicated, or a new one. */
function formFor(entry: JournalEntryDetail | null, copyOf: JournalEntryDetail | null, today: string): EntryForm {
  const source = entry ?? copyOf;
  const date = entry?.date ?? today;
  const basis = source?.basis;
  return {
    date,
    memo: source?.memo ?? "",
    allowClosed: entry?.source === "adjustment",
    basis: isJournalBasis(basis) ? basis : "both",
    // A copy starts without the original's support; it backs a different entry.
    sourceDocumentIds: entry?.sourceDocumentIds?.map(String) ?? [],
  };
}

function rowFor(line: JournalLineDetail, groupOfTag: (tagId: string) => string | undefined): JournalGridRow {
  // Grid money columns hold cents, the same unit as journal lines.
  const row: JournalGridRow = {
    key: newRowKey("line"),
    accountId: String(line.accountId),
    description: line.description ?? "",
    debit: line.side === "debit" ? line.amountCents : null,
    credit: line.side === "credit" ? line.amountCents : null,
    programCode: line.programCode ?? "",
    fundRestrictionId: line.fundRestrictionId ? String(line.fundRestrictionId) : "",
    counterpartyId: line.counterpartyId ? String(line.counterpartyId) : "",
    grantId: line.grantId ? String(line.grantId) : "",
  };
  for (const tagId of line.tagIds ?? []) {
    const group = groupOfTag(String(tagId));
    if (group) row[tagColumnKey(group)] = String(tagId);
  }
  return row;
}

function sameForm(a: EntryForm, b: EntryForm) {
  return a.date === b.date && a.memo === b.memo && a.allowClosed === b.allowClosed && a.basis === b.basis && a.sourceDocumentIds.join() === b.sourceDocumentIds.join();
}

/**
 * Post a new journal entry, edit a manual one, or post a copy of one, in the
 * spreadsheet lines grid: date (which sets the fiscal year), memo, the accounting basis, the
 * closed-period adjustment switch, attachments and balanced lines with their
 * tags. Stays mounted so the grid keeps one changeset; `open`, `entry` and
 * `copyOf` choose what it shows.
 */
export function JournalEntryEditor({ open, entry, copyOf = null, societyId, accounts, links, canWrite, today, onClose }: {
  open: boolean;
  /** The entry being edited, or null for a new one. */
  entry: JournalEntryDetail | null;
  /** For a new entry: the entry to start from ("Duplicate entry"). */
  copyOf?: JournalEntryDetail | null;
  societyId: Id<"societies">;
  accounts: GridAccount[];
  links: JournalLinkOptions;
  canWrite: boolean;
  /** The organization's today, the date a new or duplicated entry starts on. */
  today?: string;
  onClose: () => void;
}) {
  const upsert = useMutation(api.accounting.upsertJournalEntry);
  const books = useBooksSettings(open ? societyId : undefined);
  const confirm = useConfirm();
  const toast = useToast();
  // Archived accounts leave the picker, unless a line of this entry already uses one.
  const source = entry ?? copyOf;
  const pickable = useMemo(() => {
    const used = new Set((source?.lines ?? []).map((line) => String(line.accountId)));
    return accounts.filter((account) => !account.archivedAtISO || used.has(String(account._id)));
  }, [accounts, source]);
  const grid = useJournalLinesGrid({ accounts: pickable, fundRestrictions: links.fundRestrictions, counterparties: links.counterparties, grants: links.grants, tagGroups: links.tagGroups });
  const startDate = today ?? todayDateOnly();
  const [form, setForm] = useState<EntryForm>(() => formFor(null, null, startDate));
  const [savedForm, setSavedForm] = useState<EntryForm>(() => formFor(null, null, startDate));
  const [saving, setSaving] = useState(false);
  const extras = useRef(new Map<string, LineExtras>());

  // Load the entry (or a copy, or a blank one) each time the editor opens. Only
  // a new open (or a different entry) reloads; live updates don't wipe edits.
  const { rebase } = grid.changeset;
  const sourceRef = useRef({ entry, copyOf, groupOfTag: links.groupOfTag, startDate });
  sourceRef.current = { entry, copyOf, groupOfTag: links.groupOfTag, startDate };
  const openedFor = open ? entry?._id ?? (copyOf ? `copy:${copyOf._id}` : "new") : null;
  useEffect(() => {
    if (openedFor === null) return;
    const current = sourceRef.current;
    const initial = formFor(current.entry, current.copyOf, current.startDate);
    setForm(initial);
    // A copy is unsaved from the start, so closing it asks first.
    setSavedForm(current.copyOf && !current.entry ? formFor(null, null, current.startDate) : initial);
    extras.current = new Map();
    const from = current.entry ?? current.copyOf;
    if (from) {
      const rows = from.lines.map((line) => {
        const row = rowFor(line, current.groupOfTag);
        // Only an edit keeps the links to bank rows and line documents; a copy is a new entry.
        if (current.entry) extras.current.set(row.key, { documentIds: line.documentIds, financialTransactionId: line.financialTransactionId, transactionCandidateId: line.transactionCandidateId });
        return row;
      });
      while (rows.length < 2) rows.push(blankJournalRow());
      rebase(rows);
    } else {
      rebase([blankJournalRow(), blankJournalRow()]);
    }
  }, [openedFor, rebase]);

  const dirty = open && (grid.changeset.dirty || !sameForm(form, savedForm) || Boolean(copyOf && !entry));
  useBeforeUnloadGuard(dirty);

  const close = async () => {
    if (dirty) {
      const discard = await confirm({
        title: entry ? "Discard your changes?" : "Discard this entry?",
        message: entry ? "Your changes to this journal entry have not been saved." : "The lines you entered have not been posted. Closing discards them.",
        confirmLabel: entry ? "Discard changes" : "Discard lines",
        tone: "warn",
      });
      if (!discard) return;
    }
    onClose();
  };

  const blockedReason = !form.date ? "Choose the entry date" : grid.blockedReason;

  // "Save and add another" (new entries only): post, then a blank entry on the same date and basis.
  const canAddAnother = canWrite && !entry;
  const save = async (another = false) => {
    if (!canWrite || saving) return;
    if (blockedReason) {
      toast.warn(entry ? "Journal entry not saved" : "Journal entry not posted", blockedReason);
      return;
    }
    const filled = grid.changeset.rows.filter((row) => !isBlankRow(row, grid.columns));
    const lines = grid.toLines().map((line, index) => {
      const kept = extras.current.get(filled[index]?.key ?? "") ?? {};
      return {
        accountId: line.accountId as Id<"financialAccounts">,
        side: line.side,
        amountCents: line.amountCents,
        description: line.description,
        programCode: line.programCode,
        counterpartyId: line.counterpartyId as Id<"accountingCounterparties"> | undefined,
        fundRestrictionId: line.fundRestrictionId as Id<"fundRestrictions"> | undefined,
        grantId: line.grantId as Id<"grants"> | undefined,
        ...(line.tagIds?.length ? { tagIds: line.tagIds as Id<"financeTags">[] } : {}),
        ...(kept.documentIds?.length ? { documentIds: kept.documentIds as Id<"documents">[] } : {}),
        ...(kept.financialTransactionId ? { financialTransactionId: kept.financialTransactionId as Id<"financialTransactions"> } : {}),
        ...(kept.transactionCandidateId ? { transactionCandidateId: kept.transactionCandidateId as Id<"transactionCandidates"> } : {}),
      };
    });
    setSaving(true);
    try {
      await upsert({
        ...(entry ? { id: entry._id as Id<"journalEntries"> } : {}),
        societyId,
        date: form.date,
        memo: form.memo.trim() || "Manual journal entry",
        source: form.allowClosed ? "adjustment" : "manual",
        status: entry?.status === "draft" ? "draft" : "posted",
        basis: form.basis,
        sourceDocumentIds: form.sourceDocumentIds as Id<"documents">[],
        allowClosedPeriodAdjustment: form.allowClosed,
        lines,
      });
      toast.success(entry ? "Journal entry saved" : "Journal entry posted", another ? "Enter the next one." : undefined);
      if (another) {
        const next = { ...formFor(null, null, startDate), date: form.date, basis: form.basis };
        setForm(next);
        setSavedForm(next);
        extras.current = new Map();
        rebase([blankJournalRow(), blankJournalRow()]);
        return;
      }
      onClose();
    } catch (error) {
      toast.error(entry ? "Journal entry not saved" : "Journal entry not posted", booksErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  useSaveAndAddShortcut({ enabled: open && canAddAnother, scope: ".drawer--grid", onSaveAndAdd: () => void save(true) });

  // The server files the entry in the fiscal year its date falls in; show that year, read-only.
  const fiscalYear = useMemo(
    () => (books && form.date ? fiscalYearOfDate(form.date, { periods: books.fiscalPeriods, fiscalYearEnd: books.fiscalYearEnd }) : null),
    [books, form.date],
  );
  const set = <K extends keyof EntryForm>(key: K, value: EntryForm[K]) => setForm((current) => ({ ...current, [key]: value }));
  const showBlocked = dirty ? blockedReason : null;
  const basisHint = BASIS_OPTIONS.find((option) => option.value === form.basis)?.hint;

  return (
    <GridDrawer
      open={open}
      onClose={() => void close()}
      title={entry ? "Edit journal entry" : copyOf ? "Post a copy" : "Post journal entry"}
      subtitle={entry?.entryNumber ? `Entry ${entry.entryNumber}` : copyOf ? `Copied from ${copyOf.memo || "an earlier entry"}` : undefined}
      footer={
        <>
          {showBlocked && <span className="accounting-lines-blocked" role="status">{showBlocked}</span>}
          <button type="button" className="btn" onClick={() => void close()}>Cancel</button>
          {canAddAnother && <SaveAndAddButton onClick={() => void save(true)} disabled={saving || Boolean(blockedReason)} title="Post this entry, then start the next one" />}
          <button type="button" className="btn btn--accent" disabled={!canWrite || saving || Boolean(blockedReason) || (Boolean(entry) && !dirty)} title={blockedReason ?? undefined} onClick={() => void save()}>
            {entry ? "Save changes" : "Post"}
          </button>
        </>
      }
    >
      <div className="accounting-form-grid">
        <Field label="Date" required><DatePicker value={form.date} onChange={(value) => set("date", value)} disabled={!canWrite} clearable={false} /></Field>
        <Field label="Fiscal year" hint={fiscalYear ? `Set by the date: ${formatPeriodRange(fiscalYear.startDate, fiscalYear.endDate)}` : "Set by the date"}>
          <input className="input" value={fiscalYear?.label ?? ""} placeholder={form.date ? "Loading…" : "Choose a date"} readOnly aria-readonly="true" tabIndex={-1} />
        </Field>
        <Field label="Memo"><input className="input" value={form.memo} placeholder="Manual journal entry" disabled={!canWrite} onChange={(event) => set("memo", event.target.value)} /></Field>
        <Field label="Basis" hint={basisHint}>
          <Select<JournalBasis> value={form.basis} disabled={!canWrite} onChange={(value) => set("basis", value)} options={BASIS_OPTIONS.map(({ value, label }) => ({ value, label }))} />
        </Field>
        <label className="checkbox" title="Post into a closed fiscal period as an adjustment. The books close date still applies.">
          <input type="checkbox" checked={form.allowClosed} disabled={!canWrite} onChange={(event) => set("allowClosed", event.target.checked)} /> Closed-period adjustment
        </label>
      </div>
      <JournalLinesGrid grid={grid} label="Journal lines" readOnly={!canWrite} onSaveShortcut={() => void save()} />
      <div className="journal-editor__attachments">
        <JournalAttachmentsField societyId={societyId} value={form.sourceDocumentIds} onChange={(next) => set("sourceDocumentIds", next)} disabled={!canWrite} memo={form.memo} />
      </div>
    </GridDrawer>
  );
}
