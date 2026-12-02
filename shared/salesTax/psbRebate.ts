/**
 * Public service bodies' rebate (form GST66): who qualifies, the rebate
 * rates, the claim periods and the four-year limit, and the worksheet from
 * the GST/HST paid on purchases that was not claimed back as an input tax
 * credit ("non-creditable tax").
 *
 * Sources:
 * - RC4034 "GST/HST Public Service Bodies' Rebate" (Rev. 25): eligibility,
 *   rebate factor table, claim periods, GST66 lines, GST523-1.
 *   https://www.canada.ca/en/revenue-agency/services/forms-publications/publications/rc4034/rc4034-gst-hst-public-service-bodies-rebate.html
 * - Excise Tax Act s. 259 (qualifying non-profit organization: government
 *   funding of at least 40%; s. 259(5) four-year limit).
 * - Public Service Body Rebate Regulations, SOR/91-37, ss. 2-3 (what
 *   government funding is, who a grantor is, how the percentage is worked out).
 *   https://laws-lois.justice.gc.ca/eng/regulations/SOR-91-37/FullText.html
 *
 * B.C. is not a participating (HST) province, so a B.C. organization's
 * rebate is on the GST (federal part) only; there is no provincial-part
 * rebate and B.C. PST is not recoverable through GST66.
 *
 * Money is integer cents. Pure TypeScript.
 */
import { allocateMoney } from "../invoiceMoney";
import { addYears, periodContaining, type GstFrequency, type TaxPeriod } from "./periods";
import type { TaxFact } from "./returns";

export type RebateBody = "charity" | "qualifying_npo" | "municipality" | "university" | "public_college" | "school_authority" | "hospital";

export const REBATE_BODY_LABEL: Record<RebateBody, string> = {
  charity: "Registered charity",
  qualifying_npo: "Qualifying non-profit organization",
  municipality: "Municipality",
  university: "University",
  public_college: "Public college",
  school_authority: "School authority",
  hospital: "Hospital authority",
};

/** Federal rebate factors in percent for the standard activity of each body (RC4034). */
export const FEDERAL_REBATE_RATES: Record<RebateBody, number> = {
  charity: 50, qualifying_npo: 50, municipality: 100, university: 67,
  public_college: 67, school_authority: 68, hospital: 83,
};

/** GST66 Part D line for the federal part, by body (RC4034, "Completing Form GST66"). */
export const GST66_FEDERAL_LINE: Record<RebateBody, string> = {
  municipality: "300",
  university: "301",
  school_authority: "302",
  public_college: "303",
  hospital: "304",
  charity: "305",
  qualifying_npo: "306",
};

/** Qualifying NPO threshold: government funding of at least 40% (ETA s. 259(1), (2)). */
export const QUALIFYING_FUNDING_PERCENT = 40;

export type FundingYear = {
  /** Government funding received or receivable in the fiscal year (grants from a government, municipality, band or their funding bodies). */
  governmentFundingCents: number;
  /** All revenue, government funding included (SOR/91-37 s. 3). */
  totalRevenueCents: number;
};

/** Government funding ÷ total revenue × 100, or null when there is no revenue. */
export function fundingPercent(year: FundingYear | null | undefined): number | null {
  if (!year || !(year.totalRevenueCents > 0)) return null;
  return (Math.max(0, year.governmentFundingCents) / year.totalRevenueCents) * 100;
}

/**
 * The percentage of government funding for the year: the greater of the
 * current year's figure and the figure for the two fiscal years before it
 * taken together (in the first fiscal year only the current year; in the
 * second, the first year's). SOR/91-37 s. 3; RC4034 "Percentage of
 * government funding" and Form GST523-1 Parts C and D.
 */
export function governmentFundingTest(current: FundingYear | null, previousYears: ReadonlyArray<FundingYear>): { percent: number | null; currentPercent: number | null; previousPercent: number | null; qualifies: boolean } {
  const currentPercent = fundingPercent(current);
  const combined = previousYears.slice(0, 2).reduce<FundingYear | null>((total, year) => ({
    governmentFundingCents: (total?.governmentFundingCents ?? 0) + year.governmentFundingCents,
    totalRevenueCents: (total?.totalRevenueCents ?? 0) + year.totalRevenueCents,
  }), null);
  const previousPercent = fundingPercent(combined);
  const candidates = [currentPercent, previousPercent].filter((value): value is number => value !== null);
  const percent = candidates.length ? Math.max(...candidates) : null;
  return { percent, currentPercent, previousPercent, qualifies: percent !== null && percent >= QUALIFYING_FUNDING_PERCENT };
}

export type EligibilityInput = {
  /** The body type chosen in the sales tax settings. */
  body: "none" | "charity" | "qualifying_npo" | "npo" | "municipality" | "university" | "public_college" | "school_authority" | "hospital";
  /** The workspace's CRA charity registration is on record as registered. */
  registeredCharity: boolean;
  funding?: { current: FundingYear | null; previousYears: FundingYear[] };
};

export type Eligibility = { eligible: boolean; body: RebateBody | null; reason: string; fundingPercent?: number | null };

/**
 * Who can claim (RC4034, "Who can claim the PSB rebate"): a registered
 * charity; a non-profit organization whose government funding is at least
 * 40% (a "qualifying NPO"); a municipality, university, public college,
 * school authority or hospital authority. A non-profit below 40% has no
 * rebate.
 */
export function rebateEligibility(input: EligibilityInput): Eligibility {
  if (input.body === "charity" || (input.registeredCharity && (input.body === "none" || input.body === "npo"))) {
    const reason = "Registered charities can claim 50% of the GST they pay that they can't claim back as input tax credits.";
    return { eligible: true, body: "charity", reason: input.registeredCharity ? reason : `${reason} The charity registration isn't recorded in the organization's tax details yet; check it before claiming.` };
  }
  if (input.body === "npo" || input.body === "qualifying_npo") {
    const test = governmentFundingTest(input.funding?.current ?? null, input.funding?.previousYears ?? []);
    if (test.percent === null) return { eligible: false, body: null, reason: "Enter this year's government funding and total revenue to see if the organization qualifies.", fundingPercent: null };
    return test.qualifies
      ? { eligible: true, body: "qualifying_npo", reason: `Government funding is ${test.percent.toFixed(1)}% of revenue, at least the 40% a qualifying non-profit needs.`, fundingPercent: test.percent }
      : { eligible: false, body: null, reason: `Government funding is ${test.percent.toFixed(1)}% of revenue. A non-profit needs at least 40% to claim the rebate.`, fundingPercent: test.percent };
  }
  if (input.body === "municipality" || input.body === "university" || input.body === "public_college" || input.body === "school_authority" || input.body === "hospital") {
    return { eligible: true, body: input.body, reason: `${REBATE_BODY_LABEL[input.body]}s claim the rebate at their own rates.` };
  }
  return { eligible: false, body: null, reason: "Choose what kind of organization this is in the sales tax settings." };
}

/**
 * Claim periods (RC4034, "Claim periods"): a GST/HST registrant claims for
 * its reporting periods; anyone else claims twice a year, for the first and
 * last six months of the fiscal year.
 */
export function rebateClaimPeriod(date: string, registered: boolean, gstFrequency: GstFrequency, fiscalStartMonth: number): TaxPeriod {
  return registered ? periodContaining(date, gstFrequency, fiscalStartMonth, "gst") : periodContaining(date, "semiannual", fiscalStartMonth, "gst");
}

/**
 * The last day to claim (ETA s. 259(5)): four years after the due date of
 * the return for the claim period for a registrant, otherwise four years
 * after the end of the claim period.
 */
export function rebateDeadline(period: Pick<TaxPeriod, "end" | "dueDate">, registered: boolean): string {
  return addYears(registered ? period.dueDate : period.end, 4);
}

/** GST523-1 is filed for each completed fiscal year a qualifying NPO claims for (RC4034; CRA "Public service bodies' rebate" page). */
export function needsGst523(body: RebateBody | null): boolean {
  return body === "qualifying_npo";
}

export type RebateLine = { line: string; label: string; cents: number; factKeys: string[] };

export type RebateWorksheet = {
  body: RebateBody;
  /** Non-creditable GST and the federal part of HST. */
  federalBaseCents: number;
  federalRebateCents: number;
  lines: RebateLine[];
  /** Each fact's share of the rebate, for the claim's journal entry. */
  shares: Array<{ key: string; accountId?: string; cents: number }>;
};

/**
 * The rebate on purchases whose GST/HST was not claimed back as an input tax
 * credit. Each fact's rebate share is worked out at the rates, then the
 * shares are evened out to the rounded totals.
 */
export function computeRebate(facts: readonly TaxFact[], body: RebateBody, excludedKeys: ReadonlySet<string> = new Set()): RebateWorksheet {
  const rate = FEDERAL_REBATE_RATES[body];
  const eligible = facts.filter((fact) => fact.side === "purchase" && fact.itcCents === 0 && fact.gstCents !== 0 && !excludedKeys.has(fact.key));
  const federalBaseCents = eligible.reduce((total, fact) => total + fact.gstCents, 0);
  const federalRebateCents = Math.max(0, Math.round(federalBaseCents * rate / 100));
  const allocated = allocateMoney(federalRebateCents, eligible.map((fact) => fact.gstCents * rate / 100));
  return {
    body,
    federalBaseCents,
    federalRebateCents,
    lines: [
      { line: GST66_FEDERAL_LINE[body], label: `${REBATE_BODY_LABEL[body]} · ${rate}% of eligible federal tax`, cents: federalRebateCents, factKeys: eligible.map((fact) => fact.key) },
      { line: "A", label: "Total federal part", cents: federalRebateCents, factKeys: [] },
      { line: "B", label: "Provincial part of HST", cents: 0, factKeys: [] },
      { line: "409", label: "Total rebate claimed", cents: federalRebateCents, factKeys: [] },
    ],
    shares: eligible.map((fact, index) => ({ key: fact.key, ...(fact.accountId ? { accountId: fact.accountId } : {}), cents: allocated[index] })).filter((share) => share.cents !== 0),
  };
}

/** Plain guidance on student levies and the 40% government funding test. */
export const STUDENT_LEVY_GUIDANCE = [
  "A student levy is a fee students pay, which the university collects and passes on. It is not government funding, so it does not count toward the 40%.",
  "Government funding means grants, subsidies and forgivable loans from a \"grantor\": a federal, provincial or municipal government, an Indian band, or a government-controlled body whose main purpose is funding charities and non-profits (Public Service Body Rebate Regulations, SOR/91-37 s. 2).",
  "Universities, public colleges, school authorities and hospitals are public service bodies, but they are not grantors. Money from a university counts only when it is passing on a real government grant, and you hold a GST322 certificate showing that.",
  "The levy still counts in total revenue, the bottom of the fraction, so a large levy makes the 40% harder to reach.",
  "CRA has no ruling on student levies specifically; this reading follows RC4034 and SOR/91-37. Ask CRA's GST/HST rulings service if the amount decides whether you qualify.",
];
