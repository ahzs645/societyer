import { useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { Link, useSearchParams } from "react-router-dom";
import { AlertTriangle, CheckCircle2, HandCoins, ReceiptText, Wallet } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../convex/_generated/dataModel";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { usePermissionedMutation } from "../hooks/usePermissionedMutation";
import { useSociety } from "../hooks/useSociety";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Tabs } from "../components/primitives";
import { StatStrip, StatTile } from "../components/StatTile";
import { Money } from "../components/Money";
import { useToast } from "../components/Toast";
import { pluralize } from "../lib/format";
import { errorMessage } from "../features/bills/types";
import { PayoutSourcesCard } from "../features/payables/PayoutSourcesCard";
import { PayoutSuggestionRow } from "../features/payables/PayoutSuggestionRow";
import { PayoutLinked, PayoutPeople, PayoutProblems } from "../features/payables/PayoutTables";
import type { PayableItemView, PayableSuggestionView, PayablesWorkspace } from "../features/payables/types";

const TABS = ["check", "problems", "people", "linked"] as const;
type PayoutTab = (typeof TABS)[number];

/**
 * Payouts: what other apps (OTE manager, a spreadsheet export) say the
 * organization owes people, checked against what left the bank. Sources and
 * their imports, suggested bank matches to confirm or reject, problems where
 * the app and the bank disagree, and totals per person and month.
 * docs/payables-connectors/design.md
 */
export function PayoutsPage() {
  const society = useSociety();
  const { canWrite } = useFinancePermissions();
  const workspace = useQuery(api.payables.workspace, society ? { societyId: society._id } : "skip") as PayablesWorkspace | undefined;
  const decide = usePermissionedMutation(api.payables.decideMatch, canWrite);
  const undo = usePermissionedMutation(api.payables.removeMatch, canWrite);
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const rawTab = params.get("tab") as PayoutTab | null;
  const tab: PayoutTab = rawTab && TABS.includes(rawTab) ? rawTab : "check";
  const setTab = (next: PayoutTab) => setParams((prev) => {
    const out = new URLSearchParams(prev);
    if (next === "check") out.delete("tab");
    else out.set("tab", next);
    return out;
  }, { replace: true });
  const [busy, setBusy] = useState<string | null>(null);

  const itemsById = useMemo(() => new Map((workspace?.items ?? []).map((item) => [item._id, item])), [workspace?.items]);

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const decideOne = async (suggestion: PayableSuggestionView, decision: "confirmed" | "rejected") => {
    setBusy(suggestion.key);
    try {
      await decide({
        societyId: society._id,
        transactionId: suggestion.transactionId as Id<"financialTransactions">,
        itemIds: suggestion.itemIds as Id<"payableItems">[],
        decision,
        kind: suggestion.kind,
      });
      if (decision === "confirmed") toast.success("Payment linked");
    } catch (error) {
      toast.error(decision === "confirmed" ? "Couldn't link the payment" : "Couldn't set it aside", errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const sure = (workspace?.suggestions ?? []).filter((suggestion) => suggestion.confidence === "high");
  const confirmAllSure = async () => {
    setBusy("all");
    let linked = 0;
    try {
      for (const suggestion of sure) {
        await decide({
          societyId: society._id,
          transactionId: suggestion.transactionId as Id<"financialTransactions">,
          itemIds: suggestion.itemIds as Id<"payableItems">[],
          decision: "confirmed",
          kind: suggestion.kind,
        });
        linked += 1;
      }
      toast.success(`${pluralize(linked, "payment")} linked`);
    } catch (error) {
      toast.error(`Stopped after ${pluralize(linked, "payment")}`, errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const undoLink = async (id: string) => {
    setBusy(id);
    try {
      await undo({ id: id as Id<"payableMatches"> });
    } catch (error) {
      toast.error("Couldn't undo the link", errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const counts: Record<PayoutTab, number | null> = {
    check: workspace ? workspace.suggestions.length : null,
    problems: workspace ? workspace.issues.length : null,
    people: workspace ? new Set(workspace.rows.map((row) => row.payeeKey)).size : null,
    linked: workspace ? workspace.confirmed.length : null,
  };

  return (
    <div className="page payouts-page">
      <PageHeader
        title="Payouts"
        icon={<HandCoins size={16} />}
        iconColor="green"
        subtitle="What other apps say you owe people, checked against what left the bank."
        info={
          <p>
            Bring in what's owed from the app that tracks it (OTE manager, or any app that exports a spreadsheet). Societyer suggests which bank payments paid which items; confirm the right ones and the rest show up as problems to look at. Nothing here changes your bank lines, bills or books.
          </p>
        }
        actions={
          <Link className="btn-action" to="/app/bills">
            <ReceiptText size={12} aria-hidden="true" /> Bills
          </Link>
        }
      />

      <StatStrip className="stat-grid--3 stat-strip--fit" ariaLabel="Payout summary">
        <StatTile label="Still owed" icon={<Wallet size={14} />} value={<Money variant="hero" cents={workspace ? workspace.totals.openCents : null} />} sub={workspace ? "Balance after linked payments" : undefined} onClick={() => setTab("people")} actionLabel="Show totals by person" />
        <StatTile label="Paid and linked" icon={<CheckCircle2 size={14} />} value={<Money variant="hero" cents={workspace ? workspace.totals.bankPaidCents : null} />} sub={workspace ? pluralize(workspace.confirmed.length, "bank payment") : undefined} onClick={() => setTab("linked")} actionLabel="Show linked payments" />
        <StatTile
          label="To look at"
          icon={<AlertTriangle size={14} />}
          tone={workspace && workspace.issues.length ? "warn" : "neutral"}
          value={workspace ? workspace.suggestions.length + workspace.issues.length : "—"}
          sub={workspace ? `${pluralize(workspace.suggestions.length, "match", "matches")} to check, ${pluralize(workspace.issues.length, "problem")}` : undefined}
          onClick={() => setTab(workspace && !workspace.suggestions.length && workspace.issues.length ? "problems" : "check")}
          actionLabel="Show what needs a look"
        />
      </StatStrip>

      <PayoutSourcesCard societyId={society._id} workspace={workspace} canWrite={canWrite} />

      <Tabs
        value={tab}
        onChange={setTab}
        tabRoles
        ariaLabel="Payout views"
        items={[
          { id: "check", label: "To check", count: counts.check },
          { id: "problems", label: "Problems", count: counts.problems },
          { id: "people", label: "By person", count: counts.people },
          { id: "linked", label: "Linked", count: counts.linked },
        ]}
      />

      {!workspace ? (
        <PageLoading />
      ) : tab === "check" ? (
        <div className="card">
          <div className="card__head">
            <h2 className="card__title">Suggested bank matches</h2>
            {canWrite && sure.length > 1 && (
              <button type="button" className="btn-action btn-action--primary" disabled={busy !== null} onClick={() => void confirmAllSure()}>
                <CheckCircle2 size={12} aria-hidden="true" /> Confirm {sure.length} sure matches
              </button>
            )}
          </div>
          <div className="card__body">
            {workspace.suggestions.length === 0 ? (
              <p className="muted">
                {workspace.items.length === 0
                  ? "Import what's owed from a source above and Societyer will look for the bank payments that paid it."
                  : "No bank payment looks like it paid the items still open. Check that the bank account's recent lines are imported."}
              </p>
            ) : (
              <ul className="payout-matches">
                {workspace.suggestions.map((suggestion) => (
                  <PayoutSuggestionRow
                    key={suggestion.key}
                    suggestion={suggestion}
                    items={suggestion.itemIds.map((id) => itemsById.get(id)).filter((item): item is PayableItemView => Boolean(item))}
                    canWrite={canWrite}
                    busy={busy !== null}
                    onDecide={(decision) => void decideOne(suggestion, decision)}
                  />
                ))}
              </ul>
            )}
            {workspace.rejectedCount > 0 && <p className="muted payout-note">{pluralize(workspace.rejectedCount, "suggestion")} you turned down won't be shown again.</p>}
          </div>
        </div>
      ) : tab === "problems" ? (
        <PayoutProblems workspace={workspace} itemsById={itemsById} />
      ) : tab === "people" ? (
        <PayoutPeople workspace={workspace} />
      ) : (
        <PayoutLinked workspace={workspace} itemsById={itemsById} canWrite={canWrite} busy={busy !== null} onUndo={(id) => void undoLink(id)} />
      )}
    </div>
  );
}
