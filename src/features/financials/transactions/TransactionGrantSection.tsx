import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { HandCoins, X } from "lucide-react";
import { api } from "@/lib/convexApi";
import { Select } from "../../../components/Select";
import { Money } from "../../../components/Money";
import { useToast } from "../../../components/Toast";
import { useCurrentUserId } from "../../../hooks/useCurrentUser";

type GrantLink = { _id: string; grantId: string; grantTitle: string; direction: string; amountCents: number; date: string };
type GrantOption = { _id: string; title?: string; funder?: string; status?: string };

/**
 * The transaction panel's "Grant" section: record a deposit as money received
 * from a grant (or a payment as grant spending). It writes the entry to the
 * grant's restricted ledger, linked to this bank line, so the grant's
 * received / spent / remaining figures include it.
 */
export function TransactionGrantSection({ societyId, transaction, canWrite }: {
  societyId: string;
  transaction: { _id: string; date: string; amountCents: number; description?: string; counterparty?: string };
  canWrite: boolean;
}) {
  const links = useQuery(api.grants.linksForTransaction, { id: transaction._id as never }) as GrantLink[] | undefined;
  const grants = useQuery(api.grants.list, { societyId: societyId as never }) as GrantOption[] | undefined;
  const upsert = useMutation(api.grants.upsertTransaction);
  const remove = useMutation(api.grants.removeTransaction);
  const actingUserId = useCurrentUserId() ?? undefined;
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const isIn = transaction.amountCents > 0;
  const linked = links ?? [];
  if (!linked.length && !(grants ?? []).length) return null;

  const link = async (grantId: string) => {
    if (!grantId || busy) return;
    setBusy(true);
    try {
      await upsert({
        societyId: societyId as never,
        grantId: grantId as never,
        financialTransactionId: transaction._id as never,
        date: transaction.date,
        direction: isIn ? "inflow" : "outflow",
        amountCents: Math.abs(transaction.amountCents),
        description: transaction.counterparty || transaction.description || (isIn ? "Grant payment received" : "Grant spending"),
        actingUserId,
      });
      toast.success(isIn ? "Recorded as grant money received" : "Recorded as grant spending");
    } catch (error) {
      toast.error("Could not link the grant", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const unlink = async (entry: GrantLink) => {
    if (busy) return;
    setBusy(true);
    try {
      await remove({ id: entry._id as never, actingUserId });
      toast.info(`Removed from ${entry.grantTitle}`);
    } catch (error) {
      toast.error("Could not unlink the grant", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const linkedIds = new Set(linked.map((entry) => entry.grantId));
  const options = (grants ?? []).filter((grant) => !linkedIds.has(String(grant._id))).map((grant) => ({
    value: String(grant._id),
    label: [grant.title ?? "Grant", grant.funder].filter(Boolean).join(" · "),
  }));

  return (
    <section className="transaction-panel__section" aria-labelledby="txn-panel-grant">
      <h3 className="transaction-panel__heading" id="txn-panel-grant">Grant</h3>
      {linked.map((entry) => (
        <div key={entry._id} className="transaction-grant">
          <HandCoins size={14} aria-hidden="true" />
          <span className="transaction-grant__text">
            {entry.direction === "inflow" ? "Received from " : "Spent from "}
            <Link to={`/app/grants?record=${encodeURIComponent(entry.grantId)}`}>{entry.grantTitle}</Link>
            {" · "}<Money cents={entry.amountCents} />
          </span>
          {canWrite && (
            <button type="button" className="btn btn--ghost btn--sm btn--icon" aria-label={`Remove from ${entry.grantTitle}`} disabled={busy} onClick={() => void unlink(entry)}>
              <X size={12} aria-hidden="true" />
            </button>
          )}
        </div>
      ))}
      {canWrite && options.length > 0 && (
        <Select
          aria-label={isIn ? "Record as money received from a grant" : "Record as spending from a grant"}
          value=""
          placeholder={linked.length ? "Also link another grant…" : isIn ? "Money received from a grant…" : "Spending from a grant…"}
          onChange={(grantId) => void link(grantId)}
          options={options}
          disabled={busy}
        />
      )}
      {!linked.length && !canWrite && <p className="muted">Not linked to a grant.</p>}
    </section>
  );
}
