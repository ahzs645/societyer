import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { api } from "@/lib/convexApi";
import { DatePicker } from "@/components/DatePicker";
import { DocumentPreviewByIdButton } from "@/components/DocumentFilePreview";
import { Money } from "@/components/Money";
import { Segmented } from "@/components/primitives";
import { Select } from "@/components/Select";
import { Drawer, Field } from "@/components/ui";
import { useToast } from "@/components/Toast";
import { formatDate } from "@/lib/format";
import type { ReimbursementHistoryState, ReimbursementImportEntry } from "../../../../shared/reimbursements";

type HistoryPage = { entries: ReimbursementImportEntry[]; nextCursor: string | null };
type ImportResult = { added: number; dismissed: number; existing: number; skipped: number; nextCursor: string | null };
type Choice = { _id: string; displayName: string };
type ClaimChoice = { _id: string; title: string; claimantName: string; status: string; incurredAtISO: string; amountCents: number; currency: string };
const historyTabs = [
  { id: "review", label: "Needs review" },
  { id: "dismissed", label: "Dismissed" },
  { id: "linked", label: "Linked to claims" },
] satisfies { id: ReimbursementHistoryState; label: string }[];

export function ReimbursementHistory({ societyId, users, claims, canWrite, onStartClaim }: {
  societyId: string;
  users: readonly Choice[] | undefined;
  claims: readonly ClaimChoice[] | undefined;
  canWrite: boolean;
  onStartClaim: (entry: ReimbursementImportEntry) => void;
}) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<ReimbursementHistoryState>("review");
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [importing, setImporting] = useState(false);
  const [accountId, setAccountId] = useState("");
  const [claimant, setClaimant] = useState({ name: "", userId: "" });
  const [cutoff, setCutoff] = useState("");
  const [link, setLink] = useState<{ entryId: string; claimId: string }>();
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const history = useQuery(api.expenseReports.history, open ? { societyId, state, cursor: cursors.at(-1) } : "skip") as HistoryPage | undefined;
  const accounts = useQuery(api.bankAccounts.overview, open && importing ? { societyId } : "skip") as { rows: { _id: string; name: string; transactionCount: number }[] } | undefined;
  const importHistory = useMutation(api.expenseReports.importHistory);
  const dismissBefore = useMutation(api.expenseReports.dismissHistoryBefore);
  const updateHistory = useMutation(api.expenseReports.updateHistory);

  const selectState = (next: ReimbursementHistoryState) => {
    setState(next);
    setCursors([null]);
    setLink(undefined);
  };
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The reimbursement history could not be updated.");
    } finally {
      setBusy(false);
    }
  };

  const importTransactions = () => run(async () => {
    const totals = { added: 0, dismissed: 0, existing: 0, skipped: 0 };
    let cursor: string | null = null;
    do {
      const result: ImportResult = await importHistory({ societyId, accountId, claimantName: claimant.name, claimantUserId: claimant.userId || undefined, dismissBefore: cutoff || undefined, cursor });
      totals.added += result.added;
      totals.dismissed += result.dismissed;
      totals.existing += result.existing;
      totals.skipped += result.skipped;
      cursor = result.nextCursor;
    } while (cursor !== null);
    setImporting(false);
    selectState(totals.added > 0 && totals.added === totals.dismissed ? "dismissed" : "review");
    const counts = [`${totals.added} imported`, `${totals.dismissed} dismissed`, `${totals.existing} already imported`];
    if (totals.skipped) counts.push(`${totals.skipped} missing a valid date or amount`);
    toast.success("History imported", counts.join(" · "));
  });

  const dismissOlder = () => run(async () => {
    let count = 0;
    let hasMore: boolean;
    do {
      const result: { count: number; hasMore: boolean } = await dismissBefore({ societyId, date: cutoff });
      count += result.count;
      hasMore = result.hasMore;
    } while (hasMore);
    setCursors([null]);
    toast.success(`${count} ${count === 1 ? "entry" : "entries"} dismissed`, "Restore entries from Dismissed.");
  });

  const updateEntry = (entry: ReimbursementImportEntry, action: "dismiss" | "restore" | "link" | "unlink") => run(async () => {
    await updateHistory({ id: entry._id, action, ...(action === "link" && { claimId: link?.claimId }) });
    setLink(undefined);
  });

  return <>
    <button className="btn btn--ghost btn--sm" type="button" onClick={() => setOpen(true)}>Historical activity</button>
    <Drawer open={open} onClose={() => { if (!busy) setOpen(false); }} title="Reimbursement history" size="wide">
      <div className="finance-workflow__stack">
        {canWrite && <div className="finance-workflow__actions">
          <button type="button" className="btn btn--primary" disabled={busy} onClick={() => setImporting((value) => !value)}>
            {importing ? "Close import form" : "Import historical activity"}
          </button>
        </div>}
        {canWrite && importing && <form className="finance-workflow__stack" onSubmit={(event) => { event.preventDefault(); void importTransactions(); }}>
          <div className="claim-editor__grid">
            <Field label="Source account">
              <Select disabled={busy} value={accountId} onChange={setAccountId} options={[
                { value: "", label: "Choose an account" },
                ...(accounts?.rows ?? []).filter((row) => row.transactionCount > 0).map((row) => ({ value: row._id, label: `${row.name} (${row.transactionCount})` })),
              ]} />
            </Field>
            <Field label="Linked user">
              <Select disabled={busy} value={claimant.userId} onChange={(userId) => {
                const user = users?.find((person) => person._id === userId);
                setClaimant({ userId, name: user?.displayName || claimant.name });
              }} options={[{ value: "", label: "No linked user" }, ...(users ?? []).map((user) => ({ value: user._id, label: user.displayName }))]} />
            </Field>
            <Field label="Who paid"><input className="input" required maxLength={160} disabled={busy} value={claimant.name} onChange={(event) => setClaimant({ name: event.target.value, userId: "" })} /></Field>
            <Field label="Dismiss entries before" hint="Optional cutoff for this import."><DatePicker disabled={busy} value={cutoff} onChange={setCutoff} /></Field>
          </div>
          <div><button className="btn btn--primary" disabled={busy || !accountId || !claimant.name.trim()}>{busy ? "Importing…" : "Import transactions"}</button></div>
        </form>}
        <Segmented value={state} onChange={(next) => { if (!busy) selectState(next); }} items={historyTabs} />
        {state === "review" && canWrite && !importing && <div className="finance-workflow__actions">
          <Field label="Dismiss entries before"><DatePicker disabled={busy} value={cutoff} onChange={setCutoff} /></Field>
          <button type="button" className="btn" disabled={!cutoff || busy} onClick={() => void dismissOlder()}>Dismiss older entries</button>
        </div>}
        {history === undefined ? <p className="muted" role="status">Loading history…</p>
          : history.entries.length === 0 ? <p className="muted">{state === "review" ? "No transactions awaiting review." : state === "dismissed" ? "No dismissed transactions." : "No transactions linked to claims."}</p>
            : <ul className="reimbursement-history__list">
              {history.entries.map((entry) => <li key={entry._id}>
                <div className="reimbursement-history__row">
                  <div>
                    <strong>{entry.description}</strong>
                    <div className="muted">{[formatDate(entry.date), entry.claimantName, entry.accountName, entry.category].filter(Boolean).join(" · ")}</div>
                  </div>
                  <Money cents={entry.amountCents} currency={entry.currency} />
                </div>
                <div className="finance-workflow__actions">
                  {entry.receiptDocumentId && <DocumentPreviewByIdButton documentId={entry.receiptDocumentId} label="View receipt" />}
                  {entry.claimId && <Link to={`/app/approvals?claim=${encodeURIComponent(entry.claimId)}`}>View claim</Link>}
                  {canWrite && state === "review" && <>
                    {entry.amountCents < 0 && <button type="button" className="btn btn--sm" disabled={busy} onClick={() => { setOpen(false); onStartClaim(entry); }}>Start claim</button>}
                    {Boolean(claims?.length) && <button type="button" className="btn btn--sm" disabled={busy} onClick={() => setLink({ entryId: entry._id, claimId: "" })}>Link to claim</button>}
                    <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void updateEntry(entry, "dismiss")}>Dismiss</button>
                  </>}
                  {canWrite && state === "dismissed" && <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void updateEntry(entry, "restore")}>Restore</button>}
                  {canWrite && state === "linked" && <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void updateEntry(entry, "unlink")}>Return to review</button>}
                </div>
                {link?.entryId === entry._id && <div className="finance-workflow__actions">
                  <Field label="Expense report"><Select disabled={busy} value={link.claimId} onChange={(claimId) => setLink({ entryId: entry._id, claimId })} options={[
                    { value: "", label: "Choose an expense report" },
                    ...(claims ?? []).map((claim) => ({ value: claim._id, label: `${claim.title} · ${claim.claimantName} · ${formatDate(claim.incurredAtISO)}` })),
                  ]} /></Field>
                  <button type="button" className="btn btn--primary btn--sm" disabled={!link.claimId || busy} onClick={() => void updateEntry(entry, "link")}>Link transaction</button>
                  <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => setLink(undefined)}>Cancel linking</button>
                </div>}
              </li>)}
            </ul>}
        {history && (history.nextCursor || cursors.length > 1) && <div className="finance-workflow__actions">
          <button type="button" className="btn btn--sm" disabled={busy || cursors.length === 1} onClick={() => { setCursors((prev) => prev.slice(0, -1)); setLink(undefined); }}>Previous</button>
          <button type="button" className="btn btn--sm" disabled={busy || !history.nextCursor} onClick={() => { setCursors((prev) => [...prev, history.nextCursor]); setLink(undefined); }}>Next</button>
        </div>}
      </div>
    </Drawer>
  </>;
}
