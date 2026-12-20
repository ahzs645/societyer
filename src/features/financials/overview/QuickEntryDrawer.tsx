import { useDirtyCloseGuard } from "@/hooks/useDirtyCloseGuard";
import { Segmented } from "@/components/primitives";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { DatePicker } from "../../../components/DatePicker";
import { Select } from "../../../components/Select";
import { useToast } from "../../../components/Toast";
import { Drawer, Field } from "../../../components/ui";
import { dollarInputToCents } from "../../../lib/format";

// Quick entry posts straight to the ledger without asking the user to think in
// debits and credits: each category maps to the matching account in the
// standard chart of accounts (SOCIETY_COA_TEMPLATE in shared/functions/accounting.ts,
// matched by subtype), so the right account follows from a plain-language choice.
const INCOME_CATEGORIES = [
  { value: "donations", label: "Donations and fundraising" },
  { value: "grants", label: "Grant revenue" },
  { value: "dues", label: "Membership dues" },
  { value: "program_revenue", label: "Program fees" },
];

const EXPENSE_CATEGORIES = [
  { value: "program", label: "Program supplies" },
  { value: "payroll", label: "Wages and benefits" },
  { value: "facilities", label: "Facilities and utilities" },
  { value: "insurance", label: "Insurance" },
  { value: "professional_fees", label: "Professional fees" },
];

type LedgerAccount = { _id: Id<"financialAccounts">; name: string; subtype?: string | null };
type Draft = { type: "income" | "expense"; date: string; amountDollars: string; category: string; description: string; cashAccountId: string };

/**
 * Quick entry (moved here from the Treasurer's report): record money in or
 * out as a balanced two-line journal entry, picking a plain-language category
 * and the cash account instead of debits and credits. The chart of accounts
 * loads only while the drawer is open.
 */
export function QuickEntryDrawer({ open, onClose, societyId, today, canWrite }: { open: boolean; onClose: () => void; societyId: Id<"societies">; today: string; canWrite: boolean }) {
  const accounts = useQuery(api.financialHub.accounts, open ? { societyId } : "skip") as LedgerAccount[] | undefined;
  const upsertJournalEntry = useMutation(api.accounting.upsertJournalEntry);
  const toast = useToast();
  const navigate = useNavigate();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  // Cash and bank ledger accounts only: other asset accounts (receivables, prepaid, capital assets) don't belong here.
  const cashAccounts = (accounts ?? []).filter((account) => account.subtype === "cash");
  const initial: Draft = { type: "expense", date: today, amountDollars: "", category: EXPENSE_CATEGORIES[0].value, description: "", cashAccountId: cashAccounts[0]?._id ?? "" };
  const current = draft ?? initial;
  const update = (patch: Partial<Draft>) => setDraft({ ...current, ...patch });
  const close = () => {
    setDraft(null);
    onClose();
  };

  const discard = useDirtyCloseGuard(!!draft && JSON.stringify(draft) !== JSON.stringify(initial), close, "journal entry");
  const requestClose = () => { if (!busy) void discard(); };

  const save = async () => {
    if (!canWrite || busy) return;
    const amountCents = dollarInputToCents(current.amountDollars);
    if (!amountCents || amountCents <= 0) {
      toast.warn("Enter an amount greater than zero.");
      return;
    }
    const cashAccount = cashAccounts.find((account) => account._id === current.cashAccountId);
    if (!cashAccount) {
      toast.warn("Choose the cash or bank account. With none in the list, set up your chart of accounts first.");
      return;
    }
    const categoryAccount = (accounts ?? []).find((account) => account.subtype === current.category);
    if (!categoryAccount) {
      toast.warn("No ledger account matches that category. Set up your chart of accounts first.");
      return;
    }
    const options = current.type === "income" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
    const categoryLabel = options.find((option) => option.value === current.category)?.label ?? current.category;
    const isIncome = current.type === "income";
    setBusy(true);
    try {
      await upsertJournalEntry({
        societyId,
        date: current.date,
        memo: current.description.trim() || categoryLabel,
        source: "manual",
        status: "posted",
        lines: [
          { accountId: cashAccount._id, side: isIncome ? "debit" : "credit", amountCents },
          { accountId: categoryAccount._id, side: isIncome ? "credit" : "debit", amountCents },
        ],
      });
      toast.success("Recorded in the books");
      close();
    } catch (error: unknown) {
      toast.error("Couldn't record that entry", error instanceof Error ? error.message : undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={requestClose}
      title="Quick entry"
      footer={
        <>
          <button className="btn" type="button" disabled={busy} onClick={requestClose}>Cancel</button>
          <button className="btn btn--accent" type="button" disabled={!canWrite || busy || accounts === undefined} onClick={() => void save()}>Record</button>
        </>
      }
    >
      {open && (
        <div className="col" style={{ gap: 12 }}>
          <p className="muted">
            This posts a balanced entry to your books. For more than two lines, use{" "}
            <Link to="/app/financials/journal-entries?intent=new-journal" onClick={async (event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              if (!busy && await discard()) navigate("/app/financials/journal-entries?intent=new-journal");
            }}>a journal entry</Link>.
          </p>
          <Field label="Type">
            <Segmented<Draft["type"]>
              aria-label="Entry type"
              value={current.type}
              onChange={(type) => {
                if (type !== current.type) update({ type, category: type === "income" ? INCOME_CATEGORIES[0].value : EXPENSE_CATEGORIES[0].value });
              }}
              items={[
                { id: "expense", label: "Money out", title: "Expense" },
                { id: "income", label: "Money in", title: "Income" },
              ]}
            />
          </Field>
          <Field label="Date">
            <DatePicker value={current.date} onChange={(value) => update({ date: value })} />
          </Field>
          <Field label="Amount" required>
            <input className="input" type="number" inputMode="decimal" min="0" step="0.01" value={current.amountDollars} onChange={(event) => update({ amountDollars: event.target.value })} placeholder="0.00" />
          </Field>
          <Field label="Category">
            <Select value={current.category} onChange={(value) => update({ category: value })} options={current.type === "income" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES} />
          </Field>
          <Field label="Cash or bank account" required>
            <Select
              value={current.cashAccountId}
              onChange={(value) => update({ cashAccountId: value })}
              options={[
                { value: "", label: accounts === undefined ? "Loading accounts…" : cashAccounts.length ? "Choose account…" : "No cash accounts: set up your chart of accounts first" },
                ...cashAccounts.map((account) => ({ value: account._id, label: account.name })),
              ]}
            />
          </Field>
          <Field label="Description" hint="Optional. Defaults to the category name.">
            <input className="input" value={current.description} onChange={(event) => update({ description: event.target.value })} placeholder="e.g. Venue deposit for spring fundraiser" />
          </Field>
        </div>
      )}
    </Drawer>
  );
}
