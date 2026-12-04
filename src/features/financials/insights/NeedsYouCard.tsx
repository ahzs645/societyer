import { useMemo } from "react";
import { useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { ArrowRight, Banknote, CheckCircle2, ChevronRight, ClipboardCheck, Landmark, ReceiptText, Wallet } from "lucide-react";
import { api } from "@/lib/convexApi";
import { usePermissions } from "../../../hooks/usePermissions";
import { useModuleSettings } from "../../../hooks/useModules";
import type { ModuleKey } from "../../../lib/modules";
import { Money } from "../../../components/Money";
import { visibleNeedsYouLines, type NeedsYouGroup, type NeedsYouResult, type VisibleNeedsYouLine } from "../../../../shared/financeNeedsYou";

const GROUP_ICON: Record<NeedsYouGroup, typeof ClipboardCheck> = {
  approvals: ClipboardCheck,
  banking: Landmark,
  money_in: Banknote,
  money_out: ReceiptText,
  payroll: Wallet,
};

/** The "Needs you" lines this person sees, or undefined while loading. */
export function useNeedsYou(societyId: string | undefined) {
  const { loaded, can, permissions } = usePermissions();
  const allowed = loaded && can("financials:read");
  const modules = useModuleSettings();
  const result = useQuery(api.financeHome.needsYou, societyId && allowed ? { societyId } : "skip") as NeedsYouResult | undefined;
  const lines = useMemo(
    () => {
      if (!result) return undefined;
      const held = new Set(permissions);
      return visibleNeedsYouLines(result.counts, { can: (permission) => held.has(permission), moduleEnabled: (key) => modules[key as ModuleKey] !== false });
    },
    [result, permissions, modules],
  );
  return { allowed, loading: allowed && result === undefined, lines, result };
}

function NeedsYouRow({ item }: { item: VisibleNeedsYouLine }) {
  const Icon = GROUP_ICON[item.line.group];
  const amount = item.value.amounts?.[0];
  return (
    <li>
      <Link className="needs-you__row" to={item.line.href}>
        <span className={`needs-you__icon needs-you__icon--${item.line.group}`} aria-hidden="true"><Icon size={14} /></span>
        <span className="needs-you__text">{item.text}</span>
        {amount && (
          <span className="needs-you__amount">
            <Money cents={amount.cents} currency={amount.currency} trimWholeCents />
            {(item.value.amounts?.length ?? 0) > 1 && <span className="muted"> +{(item.value.amounts?.length ?? 1) - 1}</span>}
          </span>
        )}
        <ChevronRight size={14} className="needs-you__chevron" aria-hidden="true" />
      </Link>
    </li>
  );
}

function NeedsYouSkeleton({ rows }: { rows: number }) {
  return (
    <ul className="needs-you__list" aria-hidden="true">
      {Array.from({ length: rows }).map((_, index) => (
        <li key={index} className="needs-you__row needs-you__row--loading">
          <span className="skeleton skeleton--circle needs-you__icon" />
          <span className="skeleton skeleton--text" style={{ width: `${60 - index * 8}%` }} />
        </li>
      ))}
    </ul>
  );
}

/**
 * Financials › Overview: every finance to-do in one place, each a count and
 * a link to the filtered view that clears it. Lines appear only above zero
 * and only for pages the person may open; with nothing to do it says so.
 */
export function NeedsYouCard({ societyId }: { societyId: string }) {
  const { allowed, loading, lines } = useNeedsYou(societyId);
  if (!allowed) return null;
  return (
    <section className="card needs-you" aria-labelledby="needs-you-title" aria-busy={loading || undefined}>
      <div className="card__head">
        <h2 className="card__title" id="needs-you-title">Needs you</h2>
        {lines && lines.length > 0 && <span className="card__subtitle">{lines.length === 1 ? "1 thing to do" : `${lines.length} things to do`}</span>}
      </div>
      <div className="card__body needs-you__body">
        {loading || !lines ? (
          <NeedsYouSkeleton rows={3} />
        ) : lines.length === 0 ? (
          <p className="needs-you__clear"><CheckCircle2 size={16} aria-hidden="true" /> Nothing needs you right now: no approvals, reviews or overdue items.</p>
        ) : (
          <ul className="needs-you__list">
            {lines.map((item) => <NeedsYouRow key={item.line.key} item={item} />)}
          </ul>
        )}
      </div>
    </section>
  );
}

/** The dashboard's finance card: the first few lines and a link to the rest. */
export function NeedsYouCompact({ societyId, limit = 4 }: { societyId: string; limit?: number }) {
  const { allowed, loading, lines } = useNeedsYou(societyId);
  if (!allowed) return null;
  if (loading || !lines) return <div className="needs-you needs-you--compact" aria-busy="true"><NeedsYouSkeleton rows={2} /></div>;
  return (
    <div className="needs-you needs-you--compact">
      <h3 className="needs-you__heading">Needs you</h3>
      {lines.length === 0 ? (
        <p className="needs-you__clear"><CheckCircle2 size={14} aria-hidden="true" /> Nothing needs you right now.</p>
      ) : (
        <>
          <ul className="needs-you__list">
            {lines.slice(0, limit).map((item) => <NeedsYouRow key={item.line.key} item={item} />)}
          </ul>
          {lines.length > limit && (
            <Link className="needs-you__more" to="/app/financials">
              {lines.length - limit} more on Financials <ArrowRight size={12} aria-hidden="true" />
            </Link>
          )}
        </>
      )}
    </div>
  );
}
