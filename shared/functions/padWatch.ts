/**
 * The pre-authorized debit watch (shared/padAgreements.ts): checks recent
 * money-out bank lines against the vendors' agreements and stamps each line
 * covered, flagged (with why) or leaves it alone. Called after a statement
 * import or a feed refresh, when an agreement is approved, changed or ended,
 * and from "Check recent debits". Lines someone resolved (agreement recorded,
 * one-off confirmed, disputed) are left as they are.
 *
 * Bounded: it reads at most `WATCH_LINE_LIMIT` lines by date and the
 * workspace's agreements (at most `WATCH_AGREEMENT_LIMIT`).
 */
import type { PortableDoc, PortableMutationCtx, PortableQueryCtx } from "../portable/ctx";
import { looksLikePad, padDebitReasons, payeeMatches, type PadReason } from "../padAgreements";
import { cashLedgerAccountId } from "./bankAccounts";
import { addDays } from "../invoicing";
import { organizationDate } from "./ledgerOps";

const WATCH_LINE_LIMIT = 1500;
const WATCH_AGREEMENT_LIMIT = 300;
/** How far back a watch looks by default. */
export const WATCH_DAYS = 120;

type Agreement = PortableDoc & { societyId: string };

function namesOf(agreement: Agreement): string[] {
  return [agreement.vendorName, agreement.statementName].filter((name): name is string => typeof name === "string" && name.trim().length > 0);
}

/** Check money-out lines dated `from` or later; returns how many lines changed and how many are flagged now. */
export async function watchDebits(ctx: PortableMutationCtx, societyId: string, opts: { from?: string; today?: string } = {}) {
  const today = opts.today ?? await organizationDate(ctx, societyId);
  const from = opts.from ?? addDays(today, -WATCH_DAYS);
  const [agreements, lines] = await Promise.all([
    ctx.db.query("padAgreements").withIndex("by_society", (q) => q.eq("societyId", societyId)).take(WATCH_AGREEMENT_LIMIT),
    // Earlier covered debits (a frequency window back) count for "more often than agreed".
    ctx.db.query("financialTransactions").withIndex("by_society_date", (q) => q.eq("societyId", societyId).gte("date", addDays(from, -400))).order("desc").take(WATCH_LINE_LIMIT).then((rows) => rows.reverse()),
  ]);
  const live = (agreements as Agreement[]).filter((row) => row.status !== "canceled" || row.approvedAtISO);
  const ledgerOf = new Map<string, string>();
  const coveredDates = new Map<string, string[]>();
  let changed = 0;
  let flagged = 0;
  const at = new Date().toISOString();
  for (const line of lines) {
    if (!(Number(line.amountCents) < 0)) continue;
    const accountId = String(line.accountId);
    if (!ledgerOf.has(accountId)) ledgerOf.set(accountId, await cashLedgerAccountId(ctx, societyId, accountId));
    const ledgerId = ledgerOf.get(accountId)!;
    const vendorAgreements = live.filter((agreement) => payeeMatches(namesOf(agreement), { description: line.description, counterparty: line.counterparty, memo: line.memo }));
    // The agreement on this bank account first; an agreement on another account still names the vendor.
    const agreement = vendorAgreements.find((row) => String(row.bankAccountId) === ledgerId && row.status === "active")
      ?? vendorAgreements.find((row) => row.status === "active")
      ?? vendorAgreements.find((row) => row.status === "canceled")
      ?? vendorAgreements[0];
    let status: "covered" | "flagged" | undefined;
    let reasons: PadReason[] = [];
    if (agreement) {
      if (agreement.status === "awaiting_approval" && !agreement.approvedAtISO) reasons = ["not_approved"];
      else {
        const terms = { maxAmountCents: Number(agreement.maxAmountCents), frequency: String(agreement.frequency), startDate: String(agreement.startDate), endDate: (agreement.canceledAtISO ? String(agreement.endDate ?? String(agreement.canceledAtISO).slice(0, 10)) : agreement.endDate) as string | undefined };
        reasons = padDebitReasons(terms, { date: String(line.date), amountCents: Number(line.amountCents) }, coveredDates.get(String(agreement._id)) ?? []);
      }
      status = reasons.length ? "flagged" : "covered";
      if (status === "covered") coveredDates.set(String(agreement._id), [...(coveredDates.get(String(agreement._id)) ?? []), String(line.date)]);
    } else if (looksLikePad(line.description, line.method, line.counterparty, line.memo)) {
      status = "flagged";
      reasons = ["no_agreement"];
    }
    if (String(line.date) < from) continue;
    if (line.padStatus === "resolved") continue;
    if (status === "flagged") flagged += 1;
    const previous = line.padCheck as { agreementId?: string; reasons?: string[] } | undefined;
    const same = line.padStatus === status && String(previous?.agreementId ?? "") === String(agreement?._id ?? "") && JSON.stringify(previous?.reasons ?? []) === JSON.stringify(reasons);
    if (same) continue;
    if (!status) {
      if (!line.padStatus) continue;
      await ctx.db.patch(String(line._id), { padStatus: undefined, padCheck: undefined });
    } else {
      await ctx.db.patch(String(line._id), {
        padStatus: status,
        padCheck: {
          ...(agreement ? { agreementId: String(agreement._id), vendorId: String(agreement.vendorId), vendorName: String(agreement.vendorName) } : {}),
          reasons,
          checkedAtISO: at,
        },
      });
    }
    changed += 1;
  }
  return { changed, flagged };
}

/** "Needs you": flagged debits, a bounded count through the index. */
export async function padFlaggedCount(ctx: PortableQueryCtx, societyId: string, cap: number): Promise<number> {
  return (await ctx.db.query("financialTransactions").withIndex("by_society_pad_status", (q) => q.eq("societyId", societyId).eq("padStatus", "flagged")).take(cap + 1)).length;
}
