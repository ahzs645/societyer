/**
 * Matching a bank line from the transaction side (the transaction panel's
 * "Match to…" section): which records a line is applied to, how much of it
 * is left, and which open documents it could settle.
 *
 * A money-in line can be applied to several invoices (one e-Transfer paying
 * two members' dues). Each application is an ordinary invoice payment linked
 * to the line, recorded through the same payment path as "Record payment" on
 * the invoice. The line keeps `matchedKind`/`matchedId` naming the first
 * document, so older readers still work, and `matchAllocations` lists every
 * application. A line with only the old fields reads as an allocation of one.
 *
 * A money-out line settles one record (a bill, a payment batch, an expense
 * claim); bills take a payment of exactly the line's amount.
 */
import { scoreBankMatch, type MatchableDocument } from "./invoicing";

/** Records a bank line can be matched to from the transaction panel. */
export const BANK_MATCH_KINDS = ["invoice", "bill", "payment_batch", "claim", "payroll", "payroll_remittance"] as const;
export type BankMatchKind = (typeof BANK_MATCH_KINDS)[number];

export const BANK_MATCH_KIND_LABEL: Record<BankMatchKind, string> = {
  invoice: "Invoice",
  bill: "Bill",
  payment_batch: "Payment batch",
  claim: "Expense claim",
  payroll: "Pay run",
  payroll_remittance: "Payroll remittance",
};

/** Kinds that can be matched in place from the panel (the others open their own page). */
export const MATCHABLE_IN_PANEL: ReadonlySet<string> = new Set(["invoice", "bill", "payment_batch", "claim"]);

export type MatchAllocation = { kind: string; id: string; paymentKey?: string; amountCents: number };

type AllocatedLine = {
  amountCents: number;
  matchedKind?: string | null;
  matchedId?: string | null;
  matchAllocations?: ReadonlyArray<MatchAllocation> | null;
};

export function isBankMatchKind(kind: string | null | undefined): kind is BankMatchKind {
  return (BANK_MATCH_KINDS as readonly string[]).includes(String(kind));
}

/**
 * The applications stored on a line. A line matched the old way (only
 * `matchedKind`/`matchedId`) reads as one application of the whole line.
 */
export function storedAllocations(line: AllocatedLine): MatchAllocation[] {
  if (line.matchAllocations?.length) return line.matchAllocations.map((row) => ({ ...row }));
  if (line.matchedId && isBankMatchKind(line.matchedKind)) return [{ kind: line.matchedKind, id: String(line.matchedId), amountCents: Math.abs(line.amountCents) }];
  return [];
}

/** How much of a line is applied and what is left, never below zero. */
export function allocationTotals(lineCents: number, allocations: ReadonlyArray<Pick<MatchAllocation, "amountCents">>) {
  const lineAbs = Math.abs(lineCents);
  const allocatedCents = allocations.reduce((sum, row) => sum + Math.max(0, row.amountCents), 0);
  return { lineCents: lineAbs, allocatedCents, remainingCents: Math.max(0, lineAbs - allocatedCents) };
}

export type AllocationRequest = { kind: string; id: string; amountCents: number };

/**
 * Refuse a match plan that can't be recorded: nothing chosen, a record twice,
 * an amount that isn't positive whole cents, more than the line has left, or
 * a money-out line split across records (bills and batches take the line's
 * full amount). Returns the plan's total.
 */
export function validateAllocationPlan(input: { lineCents: number; allocatedCents: number; plan: ReadonlyArray<AllocationRequest> }): number {
  const { plan } = input;
  if (!plan.length) throw new Error("Choose at least one record to match.");
  if (plan.length > 10) throw new Error("Match up to 10 records at a time.");
  const seen = new Set<string>();
  let total = 0;
  for (const row of plan) {
    if (!isBankMatchKind(row.kind)) throw new Error("That kind of record can't be matched here.");
    const key = `${row.kind}:${row.id}`;
    if (seen.has(key)) throw new Error("Each record can be chosen once.");
    seen.add(key);
    if (!Number.isSafeInteger(row.amountCents) || row.amountCents <= 0) throw new Error("Enter an amount above zero for each record.");
    total += row.amountCents;
  }
  const lineAbs = Math.abs(input.lineCents);
  const remaining = Math.max(0, lineAbs - input.allocatedCents);
  if (total > remaining) throw new Error(`That applies ${centsText(total)}, more than the ${centsText(remaining)} left on this bank line.`);
  if (input.lineCents > 0 && plan.some((row) => row.kind !== "invoice")) throw new Error("Money in can be matched to invoices.");
  if (input.lineCents < 0) {
    if (plan.some((row) => row.kind === "invoice")) throw new Error("Money out can't pay an invoice.");
    if (plan.length > 1 || input.allocatedCents > 0) throw new Error("A withdrawal can be matched to one bill, batch or claim.");
  }
  return total;
}

function centsText(cents: number) {
  return `$${(cents / 100).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** An open record the panel can offer, before ranking. */
export type MatchCandidateInput = MatchableDocument & {
  kind: BankMatchKind;
  id: string;
  /** "INV-0042 · Westside Yoga" */
  label: string;
  /** Second line: due date, status. */
  detail?: string;
  /** Whether it can be matched in place, or only opened. */
  matchable: boolean;
  /** Why it can only be opened. */
  note?: string;
};

export type RankedMatchCandidate = MatchCandidateInput & {
  score: number;
  exact: boolean;
  reasons: string[];
  /** What a match would apply by default: the record's balance, capped at what is left on the line. */
  suggestedCents: number;
  /** Another candidate that, with this one, adds up to what is left on the line. */
  pairsWithId?: string;
};

/**
 * Rank open records for a bank line: each scored against what is left on the
 * line (exact amount, then closeness of amount and date, the name, and the
 * document number quoted in the bank text), with the reasons shown to the
 * person matching. When two invoices together add up exactly to the line,
 * both are lifted and say so. Records that can't plausibly be this payment
 * are left out unless `includeWeak` asks for the full list (the search).
 */
export function rankMatchCandidates(
  line: { amountCents: number; date: string; description?: string; counterparty?: string; memo?: string },
  remainingCents: number,
  candidates: ReadonlyArray<MatchCandidateInput>,
  options: { limit?: number; includeWeak?: boolean } = {},
): RankedMatchCandidate[] {
  const limit = options.limit ?? 8;
  if (!(remainingCents > 0)) return [];
  const probe = { amountCents: remainingCents, date: line.date, description: line.description, counterparty: line.counterparty, memo: line.memo };
  const scored: RankedMatchCandidate[] = [];
  for (const candidate of candidates) {
    let result: { score: number; exact: boolean; reasons: string[] } | null;
    if (candidate.balanceCents < remainingCents && candidate.kind === "invoice") {
      // The line pays this invoice in full with some left for another (one deposit, several invoices).
      const covered = scoreBankMatch({ ...probe, amountCents: candidate.balanceCents }, { ...candidate, totalCents: undefined });
      result = covered ? { score: covered.score - 55, exact: false, reasons: [`Pays it in full, ${centsText(remainingCents - candidate.balanceCents)} left on the deposit`, ...covered.reasons.filter((reason) => reason !== "Exact amount")] } : null;
    } else result = scoreBankMatch(probe, candidate);
    if (!result && !options.includeWeak) continue;
    scored.push({
      ...candidate,
      score: result?.score ?? 0,
      exact: result?.exact ?? false,
      reasons: result?.reasons ?? [],
      suggestedCents: Math.min(candidate.balanceCents, remainingCents),
    });
  }
  // Two invoices that together settle the line exactly (a family paying two dues invoices).
  const smaller = scored.filter((row) => row.kind === "invoice" && row.balanceCents < remainingCents).slice(0, 40);
  for (let i = 0; i < smaller.length; i++) {
    for (let j = i + 1; j < smaller.length; j++) {
      if (smaller[i].balanceCents + smaller[j].balanceCents !== remainingCents) continue;
      for (const [row, other] of [[smaller[i], smaller[j]], [smaller[j], smaller[i]]] as const) {
        if (row.pairsWithId) continue;
        row.pairsWithId = other.id;
        row.score += 30;
        row.reasons = [`With ${other.number ?? other.label}, adds up to the deposit`, ...row.reasons.filter((reason) => !reason.startsWith("Pays it in full"))];
      }
    }
  }
  const threshold = options.includeWeak ? -1 : 30;
  return scored
    .filter((row) => row.score >= threshold)
    .sort((a, b) => b.score - a.score || Number(b.exact) - Number(a.exact) || a.dueDate.localeCompare(b.dueDate))
    .slice(0, limit);
}

/**
 * The method an invoice payment records for a bank line, from the line's
 * method or description (an Interac e-Transfer, a cheque deposit…).
 */
export function paymentMethodForLine(line: { method?: string | null; description?: string | null }): string {
  const text = `${line.method ?? ""} ${line.description ?? ""}`.toLowerCase();
  if (/e-?transfer|interac|etfr/.test(text)) return "e_transfer";
  if (/cheque|check|chq/.test(text)) return "cheque";
  if (/stripe|card|visa|mastercard/.test(text)) return "card";
  if (/direct deposit|eft|pad|pre-?authorized/.test(text)) return "direct_deposit";
  if (/cash/.test(text)) return "cash";
  return "other";
}
