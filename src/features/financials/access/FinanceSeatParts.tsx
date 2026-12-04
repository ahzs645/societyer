import { useState } from "react";
import { Link } from "react-router-dom";
import { useConvex } from "convex/react";
import { Download, UserPlus } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Field } from "../../../components/ui";
import { DatePicker } from "../../../components/DatePicker";
import { useToast } from "../../../components/Toast";
import { usePermissions } from "../../../hooks/usePermissions";
import { todayDateOnly } from "../../../../shared/dateOnly";
import { isFinanceSeat } from "../../../../shared/financeAccessWindow";
import { downloadCsvText } from "../changeLog/serverCsvExport";

/** What each finance seat can and can't do, in plain words (shared/financeRoles.ts is the policy). */
const SEAT_SCOPE: Record<string, { can: string[]; cannot: string[] }> = {
  Accountant: {
    can: [
      "Read the books, reports and reconciliations",
      "Open the receipts, bills and statements behind them",
      "See payroll as totals for each pay run and period",
      "Propose adjusting entries for the treasurer to approve",
      "Download the year-end hand-off pack",
    ],
    cannot: [
      "Change transactions, approve anything or close the books",
      "See people records, meetings or governance documents",
      "See what any one person is paid, their pay statements or year-end slips",
    ],
  },
  Bookkeeper: {
    can: [
      "Enter and categorize transactions, bills and invoices",
      "Open the receipts, bills and statements behind them",
      "See payroll as totals for each pay run and period",
      "Propose adjusting entries and export the books",
    ],
    cannot: [
      "Approve items, close periods or change finance settings",
      "See people records, meetings or governance documents",
      "See what any one person is paid, their pay statements or year-end slips",
    ],
  },
  Treasurer: {
    can: [
      "Keep the books: edit, approve, close periods and set up finance",
      "Read the workspace as a director does",
    ],
    cannot: ["Manage users or workspace settings"],
  },
};

/** A short can / can't list for a finance seat, shown when inviting or changing someone. */
export function FinanceSeatScope({ role }: { role: string }) {
  const scope = SEAT_SCOPE[role];
  if (!scope) return null;
  // "An accountant", "A bookkeeper".
  const someone = `${/^[aeiou]/i.test(role) ? "An" : "A"} ${role.toLowerCase()}`;
  return (
    <div className="finance-seat-scope" aria-label={`What the ${role} role can do`}>
      <div>
        <p className="finance-seat-scope__title">{someone} can</p>
        <ul>{scope.can.map((line) => <li key={line}>{line}</li>)}</ul>
      </div>
      <div>
        <p className="finance-seat-scope__title">{someone} can&apos;t</p>
        <ul>{scope.cannot.map((line) => <li key={line}>{line}</li>)}</ul>
      </div>
    </div>
  );
}

/** "Access ends on" for a finance seat; nothing for other roles. */
export function AccessEndsOnField({ role, value, onChange }: { role: string; value: string; onChange: (value: string) => void }) {
  if (!isFinanceSeat(role)) return null;
  return (
    <Field label="Access ends on (optional)" hint="They can sign in until the end of this day. Owners get a reminder a week before.">
      <DatePicker value={value} onChange={onChange} min={todayDateOnly()} />
    </Field>
  );
}

export const INVITE_ACCOUNTANT_HREF = "/app/users?intent=invite&inviteRole=Accountant";

/**
 * "Invite your accountant": opens the invite form on the Users page with the
 * Accountant role chosen. People who can't invite are told who can.
 */
export function InviteAccountantAction({ className = "btn btn--sm", hideWhenNotAllowed = false }: { className?: string; hideWhenNotAllowed?: boolean }) {
  const { loaded, can } = usePermissions();
  if (!loaded) return null;
  if (!can("users:write")) return hideWhenNotAllowed ? null : <span className="muted finance-seat-hint">Ask an owner or admin to invite your accountant.</span>;
  return (
    <Link className={className} to={INVITE_ACCOUNTANT_HREF}>
      <UserPlus size={12} aria-hidden="true" /> Invite your accountant
    </Link>
  );
}

/** Download the access review: who holds finance access, since when, granted by whom, until when, last active. */
export function AccessReviewButton({ societyId, className = "btn btn--sm" }: { societyId: Id<"societies">; className?: string }) {
  const convex = useConvex();
  const toast = useToast();
  const { loaded, can } = usePermissions();
  const [busy, setBusy] = useState(false);
  if (!loaded || !can("users:write")) return null;
  return (
    <button
      type="button"
      className={className}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const review = (await convex.query(api.users.accessReview, { societyId })) as { csv: string; rows: unknown[] };
          downloadCsvText(review.csv, `finance-access-review-${todayDateOnly()}.csv`);
          toast.success("Access review downloaded", `${review.rows.length} ${review.rows.length === 1 ? "person holds" : "people hold"} finance access.`);
        } catch (error: unknown) {
          toast.error("Access review not downloaded", error instanceof Error ? error.message : undefined);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Download size={12} aria-hidden="true" /> {busy ? "Preparing…" : "Access review (CSV)"}
    </button>
  );
}
